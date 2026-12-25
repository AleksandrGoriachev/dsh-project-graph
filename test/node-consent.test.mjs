/**
 * Задание 0773: host enforcement consent/actorContext/per-node targets для
 * structure.inventory.v1.
 *
 * Тест изолирован: фикстуры в памяти, временные каталоги только os.tmpdir(),
 * удаляются после проверок; сеть и живой store не используются. Проверяются:
 * default deny; consent по actor/target/action/expiry/revoke; независимые
 * nodeMetadata/nodePrompts/nodeRuns; запрет sessions/rawSessions/credentials/
 * foreignWorkspaces/externalTraining; host-resolved actorContext и игнор
 * actor-полей/consentId из FT; ошибки без утечек; traversal/symlink/alias/
 * duplicate targets; host audit без prompt/raw/credentials; лимиты объёма и
 * частоты per actor/target/provider с retry-after; retries/idempotency без
 * повторных side effects.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  CONSENT_ERRORS,
  DEFAULT_CONSENT_TTL_MS,
  DEFAULT_INVENTORY_LIMITS,
  INVENTORY_OPERATIONS,
  CONSENT_ACTIONS,
  validateConsentRecord,
  createHostConsent,
  consentState,
  normalizeTarget,
  targetMatches,
  selectConsent,
  validateActorContext,
  createInventoryRateLimiter,
  createInventoryAuthorizer,
  createInventoryAuditLog,
  sanitizeInventoryAudit,
  isSafeWorkspaceId,
} from '../lib/node-consent.js';
import {
  INVENTORY_METHODS,
  STRUCTURE_INVENTORY_SERVICE,
  createInventoryService,
  registerInventoryService,
} from '../lib/structure-inventory-service.js';
import {
  artifactSha256,
  templateSha256,
} from '../lib/node-inventory.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const GENERATED_AT = '2026-12-23T12:00:00.000Z';
const NOW = '2026-12-23T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const WORKSPACE = 'example-workspace';
const DEPARTMENT = 'example-department';
const VERSION = ['1', '2', '0'].join('.');
const PROMPT = 'Аналитик: проверь факты.';
const PROMPT_TWO = 'Аналитик два: проверь выводы.';
const PROMPT_OVERRIDE = 'Переопределённый prompt аналитика.';
const TEMPLATE = { nodes: [{ id: 'analyst', classId: 'analyst' }, { id: 'analyst2', classId: 'analyst' }], edges: [] };
const ARTIFACT = Buffer.from('artifact-bytes', 'utf8');
const SHA = 'a'.repeat(64);
const CATALOG = [
  { id: 'deepseek', models: ['deepseek-v4.1-flash'] },
  { id: 'opencode', models: ['glm-5.3-flash'] },
];

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

function actorContext(overrides = {}) {
  return {
    sessionId: 'host-session',
    runId: 'host-run',
    nodeId: 'worker-1',
    classId: 'worker',
    department: DEPARTMENT,
    scope: 'read-only',
    resolvedBy: 'host',
    ...overrides,
  };
}

function baseScope(overrides = {}) {
  return {
    tasks: true,
    workflowArtifacts: true,
    handover: true,
    anchors: true,
    releases: true,
    git: true,
    exchangeLetters: true,
    sessions: false,
    rawSessions: false,
    credentials: false,
    foreignWorkspaces: false,
    externalTraining: false,
    nodeMetadata: true,
    nodePrompts: false,
    nodeRuns: false,
    ...overrides,
  };
}

function consent(overrides = {}, scopeOverrides = {}) {
  const base = {
    consentId: 'consent-1',
    departmentId: DEPARTMENT,
    pluginVersion: '1.1.0',
    artifactSha256: SHA,
    structureContract: 1,
    scope: baseScope(scopeOverrides),
    targets: [{ workspace: WORKSPACE }],
    actions: ['read-only-analysis'],
    model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    estimate: { tokens: 100, cost: 0, currency: 'USD' },
    status: 'granted',
    at: '2026-12-23T10:00:00.000Z',
    by: 'host-session',
    expiresAt: '2026-12-24T10:00:00.000Z',
    reason: 'read-only analysis',
    idempotencyKey: 'idem-consent-1',
  };
  const merged = { ...base, ...overrides };
  if (scopeOverrides && Object.keys(scopeOverrides).length > 0) {
    merged.scope = baseScope(scopeOverrides);
  } else if (overrides.scope) {
    merged.scope = overrides.scope;
  }
  return merged;
}

function libraryEntry(nodeId, prompt, overrides = {}) {
  return {
    departmentId: DEPARTMENT,
    departmentVersion: VERSION,
    nodeId,
    classId: 'analyst',
    role: 'analyst',
    prompt,
    model: 'deepseek-v4.1-flash',
    agentPreset: 'readOnly',
    template: TEMPLATE,
    artifact: ARTIFACT,
    ...overrides,
  };
}

function installedRecord(overrides = {}) {
  const {
    workspace = WORKSPACE,
    version = VERSION,
    baseline = {},
    overrides: nodeOverrides = {},
    ...rest
  } = overrides;
  return {
    workspace,
    version,
    baseline: { departmentId: DEPARTMENT, departmentVersion: version, ...baseline },
    overrides: nodeOverrides,
    templateSha256: templateSha256(TEMPLATE),
    artifactSha256: artifactSha256(ARTIFACT),
    folder: 'departments/example-department',
    uid: 'example-node-1',
    ...rest,
  };
}

function source(overrides = {}) {
  return {
    workspace: WORKSPACE,
    generatedAt: GENERATED_AT,
    library: [libraryEntry('analyst', PROMPT), libraryEntry('analyst2', PROMPT_TWO, { model: 'glm-5.3-flash' })],
    installedRecords: [installedRecord()],
    catalog: CATALOG,
    ...overrides,
  };
}

function makeService(options = {}) {
  const consents = options.consents || [consent()];
  const actor = options.actor === undefined ? actorContext() : options.actor;
  const sourceState = options.source === undefined ? source() : options.source;
  let reads = 0;
  const audit = options.audit || [];
  const settings = {
    now: options.now || (() => new Date(NOW_MS)),
    getConsents: options.getConsents || (() => consents),
    readSource: options.readSource || (() => {
      reads += 1;
      return typeof sourceState === 'function' ? sourceState() : sourceState;
    }),
    audit: (entry) => audit.push(entry),
    limits: options.limits,
    rate: options.rate,
    consentBinding: options.consentBinding === undefined
      ? { pluginVersion: '1.1.0', artifactSha256: SHA }
      : options.consentBinding,
    idempotencyTtlMs: options.idempotencyTtlMs,
    idempotencyLimit: options.idempotencyLimit,
  };
  if (options.resolveActorContext) settings.resolveActorContext = options.resolveActorContext;
  else if (actor !== null) settings.resolveActorContext = () => actor;
  const service = createInventoryService(settings);
  return {
    service,
    audit,
    reads: () => reads,
    consents,
  };
}

/* ------------------------------------------------------------------ */
/* 1. Consent model и валидация                                        */
/* ------------------------------------------------------------------ */

await test('consent: валидная запись 1.1.0 и независимые node-флаги по умолчанию false', () => {
  const record = consent();
  assert.deepEqual(validateConsentRecord(record), { ok: true, errors: [] });
  const legacy = consent();
  delete legacy.targets;
  delete legacy.scope.nodeMetadata;
  delete legacy.scope.nodePrompts;
  delete legacy.scope.nodeRuns;
  assert.equal(validateConsentRecord(legacy).ok, true, 'старая запись без targets/node-флагов валидна');
  const state = selectConsent({ consents: [legacy], actorContext: actorContext(), target: { workspace: WORKSPACE }, now: NOW });
  assert.equal(state.code, 'target-not-allowed', 'без targets default deny');
  assert.equal(state.ok, false);
});

await test('consent: nodeId без departmentId, duplicate и traversal targets отклоняются', () => {
  const nodeWithoutDepartment = consent({ targets: [{ workspace: WORKSPACE, nodeId: 'analyst' }] });
  assert.equal(validateConsentRecord(nodeWithoutDepartment).ok, false);
  const duplicate = consent({ targets: [{ workspace: WORKSPACE }, { workspace: WORKSPACE }] });
  assert.equal(validateConsentRecord(duplicate).ok, false);
  for (const workspace of ['/tmp/not-a-workspace', '../escape', 'C:\\Users\\x', 'a/b', '..']) {
    const bad = consent({ targets: [{ workspace }] });
    assert.equal(validateConsentRecord(bad).ok, false, 'traversal/path target отклонён: ' + workspace);
    assert.equal(isSafeWorkspaceId(workspace), false);
  }
  const extra = consent({ unexpected: 'x' });
  assert.equal(validateConsentRecord(extra).ok, false, 'additionalProperties=false');
  const badDept = consent({ targets: [{ workspace: WORKSPACE, departmentId: '../x' }] });
  assert.equal(validateConsentRecord(badDept).ok, false);
});

await test('consent: запрещённые scope-поля sessions/raw/credentials/foreign/external не открывают данные', () => {
  for (const key of ['sessions', 'rawSessions', 'credentials', 'foreignWorkspaces', 'externalTraining']) {
    const record = consent({}, { [key]: true });
    assert.equal(validateConsentRecord(record).ok, false, key + ' обязателен false для inventory');
  }
  const valid = consent({}, { nodeMetadata: false, nodePrompts: true, nodeRuns: true });
  assert.equal(validateConsentRecord(valid).ok, true, 'узел-флаги независимы');
});

await test('consent: TTL по умолчанию 24 ч, без авто-продления; expiry/revoke проверяются на каждом вызове', () => {
  const created = createHostConsent({
    consentId: 'host-consent-1',
    departmentId: DEPARTMENT,
    pluginVersion: '1.1.0',
    artifactSha256: SHA,
    targets: [{ workspace: WORKSPACE }],
    model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    estimate: { tokens: 1, cost: 0, currency: 'USD' },
    by: 'host-session',
    reason: 'read-only analysis',
    idempotencyKey: 'host-idem-1',
  }, { now: NOW });
  assert.equal(created.ok, true, JSON.stringify(created.errors));
  assert.equal(created.consent.at, NOW);
  assert.equal(Date.parse(created.consent.expiresAt) - Date.parse(created.consent.at), DEFAULT_CONSENT_TTL_MS);
  assert.equal(created.consent.status, 'granted');
  assert.equal(consentState(created.consent, NOW), 'active');
  assert.equal(consentState(created.consent, Date.parse(created.consent.expiresAt) + 1), 'expired');
  assert.equal(created.consent.scope.nodeMetadata, false, 'node-scope по умолчанию false');
  const revoked = consent({ status: 'revoked' });
  assert.equal(consentState(revoked, NOW), 'revoked');
  assert.equal(consentState(consent({ status: 'pending' }), NOW), 'inactive');
  assert.equal(consentState(consent({ expiresAt: '2026-12-23T11:59:59.000Z' }), NOW), 'expired');
});

await test('consent: actor (by), action, target и specificity выбираются host-side', () => {
  const actor = actorContext();
  const workspaceOnly = consent({ consentId: 'c-ws', targets: [{ workspace: WORKSPACE }] });
  const nodeOnly = consent({ consentId: 'c-node', targets: [{ workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' }] });
  const byNode = consent({ consentId: 'c-nodeid', by: 'worker-1', targets: [{ workspace: WORKSPACE }] });
  assert.equal(selectConsent({ consents: [workspaceOnly], actorContext: actor, target: { workspace: WORKSPACE }, now: NOW }).consentId, 'c-ws');
  assert.equal(selectConsent({ consents: [workspaceOnly, nodeOnly], actorContext: actor, target: { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' }, now: NOW }).consentId, 'c-node', 'самый конкретный target');
  assert.equal(selectConsent({ consents: [byNode], actorContext: actor, target: { workspace: WORKSPACE }, now: NOW }).consentId, 'c-nodeid', 'by может быть nodeId agent');
  const wrongActor = consent({ by: 'other-session' });
  assert.equal(selectConsent({ consents: [wrongActor], actorContext: actor, target: { workspace: WORKSPACE }, now: NOW }).code, 'consent-required');
  const otherTarget = selectConsent({ consents: [workspaceOnly], actorContext: actor, target: { workspace: 'other-workspace' }, now: NOW });
  assert.equal(otherTarget.code, 'target-not-allowed');
  assert.equal(targetMatches({ workspace: WORKSPACE, departmentId: DEPARTMENT }, { workspace: WORKSPACE }), false, 'узкий consent не покрывает широкий запрос');
  assert.equal(targetMatches({ workspace: WORKSPACE }, { workspace: WORKSPACE, departmentId: DEPARTMENT }), true);
  assert.equal(targetMatches({ workspace: WORKSPACE.toUpperCase() }, { workspace: WORKSPACE }), false, 'alias/регистр не совпадает');
  assert.equal(normalizeTarget({ workspace: WORKSPACE, nodeId: 'analyst' }).ok, false);
});

await test('consent: version/digest binding (pluginVersion/artifactSha256) проверяются host-side', async () => {
  const target = { workspace: WORKSPACE };
  const wrongVersion = makeService({
    consents: [consent()],
    consentBinding: { pluginVersion: '1.1.1', artifactSha256: SHA },
  });
  const versionDenied = await wrongVersion.service.inventoryNodes({ target });
  assert.equal(versionDenied.ok, false);
  assert.equal(versionDenied.code, 'consent-required');
  assert.equal(wrongVersion.reads(), 0, 'несовпадение version не читает источник');

  const wrongDigest = makeService({
    consents: [consent()],
    consentBinding: { pluginVersion: '1.1.0', artifactSha256: 'b'.repeat(64) },
  });
  const digestDenied = await wrongDigest.service.inventoryNodes({ target });
  assert.equal(digestDenied.ok, false);
  assert.equal(digestDenied.code, 'consent-required');
  assert.equal(wrongDigest.reads(), 0);

  const matching = await makeService({ consents: [consent()] }).service.inventoryNodes({ target });
  assert.equal(matching.ok, true, 'совпадающие version/digest допускают вызов');
});

/* ------------------------------------------------------------------ */
/* 2. Host actorContext и default deny                                  */
/* ------------------------------------------------------------------ */

await test('actorContext: только host-resolved; forged request-поля и consentId не доверяются', async () => {
  const forged = actorContext({ sessionId: 'forged-session', nodeId: 'forged-node', resolvedBy: 'host' });
  assert.equal(validateActorContext(forged).ok, true);
  assert.equal(validateActorContext({ ...forged, resolvedBy: 'plugin' }).ok, false, 'resolvedBy только host');
  assert.equal(validateActorContext({ ...forged, extra: 'x' }).ok, false);
  const { service, reads, audit } = makeService({ consents: [consent()], actor: actorContext() });
  const request = {
    target: { workspace: WORKSPACE },
    actorContext: forged,
    consentId: 'forged-consent',
    sessionId: 'forged-session',
    runId: 'forged-run',
  };
  const answer = await service.inventoryNodes(request);
  assert.equal(answer.ok, true);
  assert.equal(answer.inventory.workspace, WORKSPACE, 'использован host-target, не forged');
  assert.equal(reads(), 1);
  assert.equal(audit.at(-1).consentId, 'consent-1', 'audit пишет host-selected consentId');
  assert.equal(audit.at(-1).actorContext.sessionId, 'host-session', 'audit пишет host actorContext');
});

await test('default deny: без consent данные не читаются, forged consent/actor не открывают доступ', async () => {
  const { service, reads, audit } = makeService({ consents: [], actor: actorContext() });
  const requests = [
    undefined, null, {},
    {
      target: { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' },
      actorContext: actorContext(),
      consentId: 'forged-consent',
    },
  ];
  for (const method of INVENTORY_METHODS) {
    for (const request of requests) {
      const answer = await service[method](request);
      assert.deepEqual(answer, { ok: false, code: 'consent-required', error: 'consent-required' },
        method + ' default deny');
      assert.equal(Object.hasOwn(answer, 'inventory'), false);
      assert.equal(Object.hasOwn(answer, 'targets'), false);
      assert.equal(Object.hasOwn(answer, 'node'), false);
      assert.equal(Object.hasOwn(answer, 'context'), false);
      assert.equal(JSON.stringify(answer).includes(PROMPT), false);
      assert.equal(JSON.stringify(answer).includes(WORKSPACE), false);
    }
  }
  assert.equal(reads(), 0, 'до consent источник не читается');
  assert.ok(audit.length >= INVENTORY_METHODS.length * requests.length, 'audit пишется и на отказ');
  assert.ok(audit.every((entry) => entry.result === 'denied' && entry.code === 'consent-required'));
});

await test('actor context обязателен при наличии consent: без host-контекста — отказ без данных', async () => {
  const { service, reads, audit } = makeService({
    consents: [consent()],
    actor: null,
  });
  const answer = await service.inventoryNodes({
    target: { workspace: WORKSPACE },
    actorContext: actorContext({ sessionId: 'forged-session' }),
  });
  assert.deepEqual(answer, { ok: false, code: 'consent-required', error: 'consent-required' });
  assert.equal(reads(), 0);
  assert.equal(audit.at(-1).code, 'consent-required');
});

/* ------------------------------------------------------------------ */
/* 3. Сервис: consent, targets, флаги и ошибки без утечек               */
/* ------------------------------------------------------------------ */

await test('сервис: consent на target фильтрует выдачу и не раскрывает соседние targets', async () => {
  const onlyAnalyst = consent({ targets: [{ workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' }] });
  const { service } = makeService({ consents: [onlyAnalyst] });
  const target = { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' };
  const list = await service.listTargets({ target });
  assert.equal(list.ok, true);
  assert.deepEqual(list.targets, [{ workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' }]);
  const inventory = await service.inventoryNodes({ target });
  assert.equal(inventory.ok, true);
  assert.equal(inventory.inventory.nodes.length, 1, 'выдан только разрешённый узел');
  assert.equal(inventory.inventory.libraryEntries.length, 1);
  const broader = await service.inventoryNodes({ target: { workspace: WORKSPACE } });
  assert.deepEqual(broader, { ok: false, code: 'target-not-allowed', error: 'target-not-allowed' });
  const otherNode = await service.snapshotNode({
    target: { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst2' },
  });
  assert.deepEqual(otherNode, { ok: false, code: 'target-not-allowed', error: 'target-not-allowed' });
});

await test('сервис: nodeMetadata/nodePrompts/nodeRuns независимы; prompt только с nodePrompts', async () => {
  const metadataOnly = makeService({ consents: [consent({}, { nodeMetadata: true, nodePrompts: false, nodeRuns: false })] });
  const target = { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' };
  assert.equal((await metadataOnly.service.inventoryNodes({ target })).ok, true);
  const promptDenied = await metadataOnly.service.snapshotNode({ target, includePrompt: true });
  assert.deepEqual(promptDenied, { ok: false, code: 'prompt-consent-required', error: 'prompt-consent-required' });
  const contextDenied = await metadataOnly.service.getNodeEvaluationContext({ target });
  assert.deepEqual(contextDenied, { ok: false, code: 'node-run-consent-required', error: 'node-run-consent-required' });
  assert.equal(metadataOnly.reads(), 1, 'отказ по scope не читает источник');

  const withPrompts = makeService({ consents: [consent({}, { nodeMetadata: true, nodePrompts: true, nodeRuns: false })] });
  const promptAnswer = await withPrompts.service.snapshotNode({ target, includePrompt: true });
  assert.equal(promptAnswer.ok, true);
  assert.equal(promptAnswer.prompt, PROMPT);
  assert.equal(promptAnswer.node.prompt, undefined, 'node остаётся без prompt-содержимого');
  assert.equal(promptAnswer.node.promptSha256.length, 64);
  assert.equal(withPrompts.reads(), 1);

  const withRuns = makeService({ consents: [consent({}, { nodeMetadata: true, nodePrompts: false, nodeRuns: true })] });
  const contextAnswer = await withRuns.service.getNodeEvaluationContext({ target });
  assert.equal(contextAnswer.ok, true);
  assert.equal(contextAnswer.context.evaluable, true);
  assert.equal(contextAnswer.context.nodeRef.configSha256.length, 64);

  const noMetadata = makeService({ consents: [consent({}, { nodeMetadata: false, nodePrompts: true, nodeRuns: true })] });
  assert.deepEqual(await noMetadata.service.listTargets({ target }), {
    ok: false, code: 'consent-required', error: 'consent-required',
  });
  const noMetadataInventory = await noMetadata.service.inventoryNodes({ target });
  assert.equal(noMetadataInventory.ok, false);
  assert.equal(noMetadataInventory.code, 'consent-required');
  assert.equal(noMetadata.reads(), 0);
});

await test('сервис: non-evaluable узел не отдаёт evaluation context; prompt override берётся из host-состояния', async () => {
  const unresolved = makeService({
    consents: [consent({}, { nodeMetadata: true, nodeRuns: true })],
    source: source({ catalog: [] }),
  });
  const target = { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' };
  const inventory = await unresolved.service.inventoryNodes({ target });
  assert.equal(inventory.ok, true);
  assert.equal(inventory.inventory.nodes[0].evaluable, false);
  const denied = await unresolved.service.getNodeEvaluationContext({ target });
  assert.deepEqual(denied, { ok: false, code: 'node-not-evaluable', error: 'node-not-evaluable' });

  const overridden = makeService({
    consents: [consent({}, { nodeMetadata: true, nodePrompts: true })],
    source: source({ installedRecords: [installedRecord({ overrides: { nodes: { analyst: { prompt: PROMPT_OVERRIDE } } } })] }),
  });
  const answer = await overridden.service.snapshotNode({ target, includePrompt: true });
  assert.equal(answer.ok, true);
  assert.equal(answer.prompt, PROMPT_OVERRIDE, 'effective prompt = overrides');
});

await test('ошибки не раскрывают чужие данные, пути, prompt или credentials', async () => {
  const { service } = makeService({ consents: [consent()] });
  const secretTarget = {
    target: { workspace: '/tmp/secret-user-workspace' },
    prompt: 'SECRET_PROMPT_TEXT',
    rawSessions: 'SECRET_RAW_SESSION',
    credentials: 'SECRET_CREDENTIAL',
  };
  const wrongTarget = await service.inventoryNodes({ target: { workspace: 'other-workspace' } });
  assert.deepEqual(wrongTarget, { ok: false, code: 'target-not-allowed', error: 'target-not-allowed' });
  const pathTarget = await service.inventoryNodes({ target: { workspace: '/tmp/secret-user-workspace' } });
  assert.equal(pathTarget.ok, false);
  assert.equal(pathTarget.code, 'target-not-allowed');
  const pathWithoutSlash = await service.inventoryNodes(secretTarget);
  assert.equal(pathWithoutSlash.ok, false);
  for (const answer of [wrongTarget, pathTarget, pathWithoutSlash]) {
    const text = JSON.stringify(answer);
    for (const secret of ['other-workspace', '/tmp/', 'SECRET_PROMPT_TEXT', 'SECRET_RAW_SESSION', 'SECRET_CREDENTIAL']) {
      assert.equal(text.includes(secret), false, 'утечка ' + secret + ': ' + text);
    }
  }
});

await test('targets: traversal/symlink/alias/duplicate не обходят allowlist', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-consent-'));
  try {
    const real = path.join(dir, 'workspace');
    const link = path.join(dir, 'link');
    fs.mkdirSync(real);
    fs.symlinkSync(real, link, 'dir');
    const actor = actorContext();
    const record = consent();
    for (const workspace of [link, real, WORKSPACE.toUpperCase(), '../' + WORKSPACE, WORKSPACE + '/..', WORKSPACE + '\\x']) {
      const selected = selectConsent({
        consents: [record], actorContext: actor, target: { workspace }, now: NOW,
      });
      assert.equal(selected.ok, false, 'symlink/alias/path не разрешён: ' + workspace);
    }
    const badRequest = consent({ targets: [{ workspace: WORKSPACE, departmentId: '../' + DEPARTMENT }] });
    assert.equal(validateConsentRecord(badRequest).ok, false);
    const duplicateConsent = consent({ targets: [{ workspace: WORKSPACE, departmentId: DEPARTMENT }, { workspace: WORKSPACE, departmentId: DEPARTMENT }] });
    assert.equal(validateConsentRecord(duplicateConsent).ok, false, 'duplicate targets запрещены');
    const { service } = makeService({ consents: [consent()] });
    const nodeWithoutDept = await service.snapshotNode({ target: { workspace: WORKSPACE, nodeId: 'analyst' } });
    assert.equal(nodeWithoutDept.code, 'target-not-allowed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* 4. Host audit                                                        */
/* ------------------------------------------------------------------ */

await test('audit: host-side запись каждого вызова без prompt/raw/credentials', async () => {
  const audit = [];
  const { service } = makeService({
    consents: [consent({}, { nodeMetadata: true, nodePrompts: true, nodeRuns: true })],
    audit,
  });
  const target = { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' };
  await service.listTargets({ target });
  await service.inventoryNodes({ target });
  await service.snapshotNode({ target, includePrompt: true, prompt: 'SECRET_REQUEST_PROMPT' });
  await service.getNodeEvaluationContext({ target });
  await service.inventoryNodes({ target: { workspace: 'other-workspace' }, rawSessions: 'SECRET_RAW' });
  assert.equal(audit.length, 5, 'audit на каждый вызов, включая отказ');
  const snapshotEntry = audit.find((entry) => entry.operation === 'snapshotNode');
  assert.ok(snapshotEntry.nodeRef, 'audit содержит nodeRef');
  assert.equal(snapshotEntry.configSha256.length, 64);
  assert.equal(snapshotEntry.promptLength, PROMPT.length);
  assert.equal(snapshotEntry.actorContext.sessionId, 'host-session');
  assert.equal(snapshotEntry.consentId, 'consent-1');
  assert.deepEqual(snapshotEntry.target, target);
  const contextEntry = audit.find((entry) => entry.operation === 'getNodeEvaluationContext');
  assert.ok(contextEntry.nodeRef);
  assert.equal(contextEntry.result, 'ok');
  for (const entry of audit) {
    const text = JSON.stringify(entry);
    for (const secret of [PROMPT, PROMPT_TWO, 'SECRET_REQUEST_PROMPT', 'SECRET_RAW', 'credentials', 'rawSessions', 'folder']) {
      assert.equal(text.includes(secret), false, 'audit не содержит ' + secret + ': ' + text);
    }
    assert.ok(entry.at, 'audit имеет at');
    assert.equal(typeof entry.operation, 'string');
    assert.ok(entry.result === 'ok' || entry.result === 'denied');
  }
  const denied = audit.at(-1);
  assert.equal(denied.result, 'denied');
  assert.equal(denied.code, 'target-not-allowed');
  assert.equal(service.methods.length, INVENTORY_METHODS.length);
  assert.equal(Object.hasOwn(service, 'auditLog'), false, 'audit не выставлен FT-поверхности сервиса');
  assert.deepEqual(Object.keys(service).sort(), ['methods', 'name', 'version',
    'listTargets', 'inventoryNodes', 'snapshotNode', 'getNodeEvaluationContext'].sort());
});

await test('audit: redaction и ограниченная retention; host sink получает безопасные записи', () => {
  const log = createInventoryAuditLog({ limit: 2 });
  const first = log.write({
    at: NOW,
    actorContext: actorContext(),
    consentId: 'c-1',
    target: { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' },
    operation: 'snapshotNode',
    result: 'ok',
    code: null,
    nodeRef: {
      workspace: WORKSPACE, departmentId: DEPARTMENT, departmentVersion: VERSION, nodeId: 'analyst',
      classId: 'analyst', provider: 'deepseek', model: 'deepseek-v4.1-flash', agentPreset: 'readOnly',
      promptSha256: SHA, templateSha256: SHA, artifactSha256: SHA, configSha256: SHA,
      folder: '/tmp/secret-folder', uid: 'secret-uid',
    },
    configSha256: SHA,
    prompt: 'SECRET_PROMPT',
    rawSessions: 'SECRET_RAW',
    credentials: { token: 'SECRET_TOKEN' },
    unexpected: 'SECRET_EXTRA',
  });
  assert.equal(first.nodeRef.folder, undefined, 'folder не попадает в audit nodeRef');
  assert.equal(first.nodeRef.uid, undefined);
  const text = JSON.stringify(first);
  for (const secret of ['SECRET_PROMPT', 'SECRET_RAW', 'SECRET_TOKEN', 'SECRET_EXTRA', '/tmp/secret-folder']) {
    assert.equal(text.includes(secret), false);
  }
  log.write({ at: NOW, operation: 'listTargets', result: 'ok' });
  log.write({ at: NOW, operation: 'inventoryNodes', result: 'ok' });
  assert.equal(log.length(), 2, 'retention ограничена');
  assert.deepEqual(log.entries().map((entry) => entry.operation), ['listTargets', 'inventoryNodes']);
  const copy = log.entries();
  copy[0].operation = 'mutated';
  assert.equal(log.entries()[0].operation, 'listTargets', 'entries() отдаёт копии');
  const direct = sanitizeInventoryAudit({ prompt: 'SECRET', actorContext: { sessionId: 'x' }, target: { workspace: '/tmp/x' } });
  assert.equal(JSON.stringify(direct).includes('SECRET'), false);
  assert.equal(direct.actorContext, undefined, 'невалидный actorContext выброшен');
  assert.equal(direct.target, undefined, 'path target выброшен');
  assert.equal(sanitizeInventoryAudit({ code: 'consent-revoked' }).code, 'consent-revoked',
    'канонический код остаётся в audit');
  assert.equal(sanitizeInventoryAudit({ code: 'inventory-unavailable' }).code, 'inventory-unavailable');
  assert.equal(sanitizeInventoryAudit({ code: 'node-not-found' }).code, 'node-not-found');
  assert.equal(sanitizeInventoryAudit({ code: 'SECRET_PROMPT_AS_CODE' }).code, undefined,
    'чужой/произвольный код не попадает в audit');
  assert.equal(sanitizeInventoryAudit({ code: 'free text from foreign source' }).code, undefined);
});

/* ------------------------------------------------------------------ */
/* 5. Rate limits per actor/target/provider: burst/window/retry-after  */
/* ------------------------------------------------------------------ */

await test('rate limiter: burst/window/retry-after, fairness независимых actor/target/provider', () => {
  let clock = 1000;
  const limiter = createInventoryRateLimiter({ burst: 2, windowMs: 1000, now: () => clock });
  const keysA = ['actor:a', 'target:t', 'provider:p'];
  assert.equal(limiter.consume(keysA).ok, true);
  assert.equal(limiter.consume(keysA).ok, true);
  const denied = limiter.consume(keysA);
  assert.equal(denied.ok, false);
  assert.equal(denied.code, CONSENT_ERRORS.RATE_LIMITED);
  assert.equal(denied.retryAfterMs, 1000);
  assert.equal(denied.retryAfter, 1);
  assert.equal(limiter.snapshot().find((row) => row.key === 'actor:a').count, 2, 'отказ не расходует квоту');
  const fair = limiter.consume(['actor:b', 'target:t2', 'provider:p2']);
  assert.equal(fair.ok, true, 'истощённый actor/target/provider не блокирует другие');
  const sharedProvider = limiter.consume(['actor:b', 'target:t2', 'provider:p']);
  assert.equal(sharedProvider.ok, false, 'provider bucket общий');
  clock += 999;
  assert.equal(limiter.consume(keysA).ok, false, 'до конца окна отказ');
  clock += 1;
  assert.equal(limiter.consume(keysA).ok, true, 'после окна снова можно');
  limiter.reset();
  assert.equal(limiter.snapshot().length, 0);
});

await test('rate limiter: bucket sweep удаляет устаревшие ключи без повторного consume того же ключа', () => {
  let clock = 1000;
  const limiter = createInventoryRateLimiter({ burst: 2, windowMs: 1000, now: () => clock });
  assert.equal(limiter.consume(['actor:stale', 'target:t1']).ok, true);
  assert.equal(limiter.snapshot().some((row) => row.key === 'actor:stale'), true);
  clock += 1001;
  /* Ключ actor:stale больше не потребляется; sweep при consume другого ключа
     обязан удалить его bucket, иначе Map растёт неограниченно. */
  assert.equal(limiter.consume(['actor:fresh', 'target:t2']).ok, true);
  const keys = limiter.snapshot().map((row) => row.key);
  assert.equal(keys.includes('actor:stale'), false, 'устаревший bucket удалён sweep');
  assert.equal(keys.includes('target:t1'), false, 'устаревший target bucket удалён sweep');
  assert.equal(keys.includes('actor:fresh'), true);
  assert.equal(keys.includes('target:t2'), true);
});

await test('сервис: частота per actor/target/provider даёт rate-limited с retry-after без данных', async () => {
  let clock = NOW_MS;
  const audit = [];
  const { service } = makeService({
    consents: [consent()],
    audit,
    now: () => new Date(clock),
    rate: { burst: 2, windowMs: 60000 },
  });
  const target = { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' };
  assert.equal((await service.inventoryNodes({ target })).ok, true);
  assert.equal((await service.inventoryNodes({ target })).ok, true);
  const limited = await service.inventoryNodes({ target });
  assert.equal(limited.ok, false);
  assert.equal(limited.code, 'rate-limited');
  assert.ok(limited.retryAfterMs > 0);
  assert.ok(limited.retryAfter >= 1);
  assert.equal(Object.hasOwn(limited, 'inventory'), false, 'нет частичной выдачи');
  assert.equal(audit.at(-1).code, 'rate-limited');
  clock += 60000;
  assert.equal((await service.inventoryNodes({ target })).ok, true, 'окно прошло — снова можно');
});

await test('сервис: provider bucket ограничивает разных actor на одном provider (fairness)', async () => {
  const actorA = actorContext({ sessionId: 'session-a', nodeId: 'agent-a' });
  const actorB = actorContext({ sessionId: 'session-b', nodeId: 'agent-b' });
  const consentA = consent({ consentId: 'consent-a', by: 'session-a' });
  const consentB = consent({ consentId: 'consent-b', by: 'session-b' });
  let current = actorA;
  let clock = NOW_MS;
  const { service } = makeService({
    consents: [consentA, consentB],
    resolveActorContext: () => current,
    now: () => new Date(clock),
    rate: { burst: 1, windowMs: 60000 },
    source: source({
      library: [libraryEntry('analyst', PROMPT), libraryEntry('analyst2', PROMPT_TWO)],
    }),
  });
  const targetA = { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' };
  const targetB = { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst2' };
  assert.equal((await service.snapshotNode({ target: targetA })).ok, true);
  current = actorB;
  const shared = await service.snapshotNode({ target: targetB });
  assert.equal(shared.ok, false);
  assert.equal(shared.code, 'rate-limited', 'provider deepseek уже израсходован actor A');
  clock += 60000;
  const freshTarget = await service.snapshotNode({ target: targetB });
  assert.equal(freshTarget.ok, true, 'после окна новый actor допущен');
});

/* ------------------------------------------------------------------ */
/* 6. Лимиты объёма inventory                                           */
/* ------------------------------------------------------------------ */

await test('сервис: inventory-limit-exceeded по числу узлов/элементов/targets без частичной выдачи', async () => {
  const audit = [];
  const { service } = makeService({
    consents: [consent()],
    audit,
    limits: { maxNodes: 1, maxTargets: 1, maxElements: 2 },
  });
  const broad = { target: { workspace: WORKSPACE } };
  const tooManyNodes = await service.inventoryNodes(broad);
  assert.deepEqual(tooManyNodes, { ok: false, code: 'inventory-limit-exceeded', error: 'inventory-limit-exceeded' });
  assert.equal(Object.hasOwn(tooManyNodes, 'inventory'), false);
  assert.equal(audit.at(-1).code, 'inventory-limit-exceeded');
  const tooManyTargets = await service.listTargets(broad);
  assert.equal(tooManyTargets.ok, false);
  assert.equal(tooManyTargets.code, 'inventory-limit-exceeded');
  assert.equal(Object.hasOwn(tooManyTargets, 'targets'), false);
  const oneNode = await service.inventoryNodes({ target: { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' } });
  assert.equal(oneNode.ok, true, 'в пределах лимита узел выдаётся');
  assert.equal(oneNode.inventory.nodes.length, 1);
  const snapshot = await service.snapshotNode({ target: { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' } });
  assert.equal(snapshot.ok, true, 'snapshot одного узла не упирается в лимит списка');
  assert.ok(DEFAULT_INVENTORY_LIMITS.maxNodes >= 1);
});

/* ------------------------------------------------------------------ */
/* 7. Retries/idempotency без повторных side effects                    */
/* ------------------------------------------------------------------ */

await test('idempotency: повтор с тем же ключом не перечитывает источник и не тратит квоту', async () => {
  const audit = [];
  const consents = [consent()];
  const { service, reads } = makeService({
    consents,
    audit,
    limits: { burst: 1, windowMs: 60000 },
  });
  const request = {
    target: { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' },
    idempotencyKey: 'retry-key-1',
  };
  const first = await service.inventoryNodes(request);
  assert.equal(first.ok, true);
  assert.equal(reads(), 1);
  const second = await service.inventoryNodes(request);
  assert.equal(second.ok, true);
  assert.equal(reads(), 1, 'повтор не читает источник');
  assert.ok(audit.length >= 2);
  assert.equal(audit.at(-1).replayed, true);
  assert.equal(audit.filter((entry) => entry.operation === 'inventoryNodes').length, 2, 'audit остаётся на каждый вызов');
  const third = await service.inventoryNodes(request);
  assert.equal(third.ok, true, 'повтор не расходует burst');
  consents[0].status = 'revoked';
  const revoked = await service.inventoryNodes(request);
  assert.equal(revoked.ok, false, 'revoke действует со следующего вызова даже при idempotency key');
  assert.equal(revoked.code, 'consent-revoked');
});

await test('idempotency: смена consent-флагов не отдаёт закэшированный prompt в другом режиме', async () => {
  const consents = [consent({}, { nodeMetadata: true, nodePrompts: true, nodeRuns: false })];
  const audit = [];
  const { service } = makeService({ consents, audit });
  const target = { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' };
  const first = await service.snapshotNode({ target, includePrompt: true, idempotencyKey: 'prompt-key' });
  assert.equal(first.ok, true);
  assert.equal(first.prompt, PROMPT);
  consents[0].scope.nodePrompts = false;
  const second = await service.snapshotNode({ target, includePrompt: false, idempotencyKey: 'prompt-key' });
  assert.equal(second.ok, true);
  assert.equal(Object.hasOwn(second, 'prompt'), false, 'кэш не отдаёт prompt без nodePrompts');
  const third = await service.snapshotNode({ target, includePrompt: true, idempotencyKey: 'prompt-key' });
  assert.deepEqual(third, { ok: false, code: 'prompt-consent-required', error: 'prompt-consent-required' });
  assert.ok(audit.some((entry) => entry.operation === 'snapshotNode' && entry.result === 'ok'));
});

/* ------------------------------------------------------------------ */
/* 8. Проводка registerInventoryService + runtime host-источники        */
/* ------------------------------------------------------------------ */

await test('регистрация: runtime-источники consent/actor/limits/audit и методы контракта', async () => {
  const audit = [];
  const runtime = {
    getInventorySource: () => source(),
    getInventoryConsents: () => [consent()],
    getInventoryActorContext: () => actorContext(),
    getInventoryConsentBinding: () => ({ pluginVersion: '1.1.0', artifactSha256: SHA }),
    getInventoryLimits: () => ({ maxNodes: 10, maxTargets: 10, maxElements: 20, burst: 10, windowMs: 60000 }),
    recordInventoryAudit: (entry) => audit.push(entry),
  };
  let registered = null;
  const ctx = { provide(name, value) { registered = value; return () => {}; } };
  const result = registerInventoryService(ctx, runtime, {}, { now: () => new Date(NOW_MS) });
  assert.ok(result);
  assert.equal(result.service, registered);
  assert.deepEqual(registered.methods, [...INVENTORY_OPERATIONS]);
  assert.equal(STRUCTURE_INVENTORY_SERVICE, 'structure.inventory.v1');
  assert.equal(JSON.stringify(registered.methods), JSON.stringify([...INVENTORY_METHODS]));
  assert.equal(CONSENT_ACTIONS.length, 1);
  const answer = await registered.inventoryNodes({
    target: { workspace: WORKSPACE },
    actorContext: actorContext({ sessionId: 'forged-session' }),
  });
  assert.equal(answer.ok, true);
  assert.equal(answer.inventory.nodes.length, 2);
  assert.ok(audit.length >= 1);
  const denied = await registered.inventoryNodes({ target: { workspace: 'other-workspace' } });
  assert.equal(denied.code, 'target-not-allowed');
});

await test('authorizer: direct API проверяет consent и возвращает scope/admit', async () => {
  const authorizer = createInventoryAuthorizer({
    now: () => new Date(NOW_MS),
    getConsents: () => [consent({}, { nodeMetadata: true, nodePrompts: true })],
    resolveActorContext: () => actorContext(),
    limits: { maxNodes: 1 },
  });
  const grant = await authorizer({ operation: 'snapshotNode', request: { target: { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' }, includePrompt: true } });
  assert.equal(grant.ok, true);
  assert.equal(grant.scope.nodePrompts, true);
  assert.equal(grant.consentId, 'consent-1');
  assert.equal(typeof grant.admit, 'function');
  assert.equal(authorizer.limits.maxNodes, 1);
  assert.ok(authorizer.rateLimiter);
  const missingPrompt = await authorizer({ operation: 'snapshotNode', request: { target: { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' } } });
  assert.equal(missingPrompt.ok, true, 'без includePrompt nodePrompts не требуется');
});

/* ------------------------------------------------------------------ */

const total = passed + failures.length;
if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(String(failure.error && failure.error.stack ? failure.error.stack : failure.error));
  }
  console.error('NODE CONSENT TEST FAILED: ' + failures.length + ' из ' + total);
  process.exit(1);
}
console.log('NODE CONSENT TEST OK: ' + passed + '/' + total);
