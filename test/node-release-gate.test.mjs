/**
 * Задание 0780: release/acceptance gate, release-rule 1.1.0 (owner
 * approval/standing), autoPublish-запреты, contractGate/checks, scope.version,
 * mapping 0770/1.0.139 — 0780/1.1.0, rollback/upgrade через lifecycle 0777,
 * guard 0778, consent re-check 0773, audit/PII/retention и compat 1.0.0.
 *
 * Тест изолирован: состояние в памяти, временный каталог только
 * os.tmpdir()/pg-0780-worker-* (удаляется в finally), сеть и живой store не
 * используются. Проверяются:
 * - release-rule 1.1.0 согласован со схемой и всеми mustPass/mustFail;
 * - нет implicit approval: правило только из host, per-release без approval
 *   или с чужим/просроченным/отозванным approval отклоняется, standing —
 *   явное разрешение владельца, autoPublish только при standing;
 * - contractGate: только verify, полные mustPass/mustFail/checks и compat
 *   1.0.0; неполный/проваленный gate — отказ; checks обязательны и все ok;
 * - scope.version и breaking; никакого downgrade; mapping без алиасов;
 * - publish/rollback перепроверяют rule/report/checks/current/consent прямо
 *   перед единственным commit; TOCTOU, concurrent release, commit failure
 *   не дают частичной публикации;
 * - rollback возвращает предыдущий принятый installed record/артефакт и
 *   версию; overrides/consent/audit сохраняются, отзыв consent не
 *   откатывается, 0777 rollback обязателен, guard 0778 не обходится;
 * - audit — whitelist без prompt/raw/credentials, retention и копии;
 * - upgrade/rollback и регресс формы release-rule.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateSchemaValue } from '../tools/contract-gate.mjs';
import { artifactSha256, canonicalJson, sha256Hex } from '../lib/node-inventory.js';
import { createNodeInstallService, validateInstalledRecord } from '../lib/node-install.js';
import {
  RELEASE_ERRORS,
  RELEASE_TASK_MAP,
  createReleaseAuditLog,
  createReleaseGate,
  releaseSnapshotSha,
  releaseTaskMappingProblem,
  validateReleaseRule,
  validateReleaseSnapshot,
} from '../lib/node-release-gate.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PACKAGE = path.join(ROOT, 'contracts', 'structure-integration');
const WORKSPACE = 'example-workspace';
const DEPARTMENT = 'example-department';
const VERSION = ['1', '2', '0'].join('.');
const NEXT_VERSION = ['1', '3', '0'].join('.');
const PACKAGE_RELEASE = ['1', '1', '0'].join('.');
const NOW = '2026-12-23T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const PROMPT = 'Analyze the workspace read-only.';
const OVERRIDE_PROMPT = 'Local override prompt.';
const LEAK = 'PII-LEAK-0780';
const ARTIFACT = Buffer.from('artifact-bytes', 'utf8');
const ARTIFACT_TWO = Buffer.from('artifact-bytes-v2', 'utf8');
const CATALOG = [{ id: 'deepseek', models: ['deepseek-v4.1-flash'] }];
const TEMPLATE = {
  nodes: [
    {
      id: 'orchestrator', classId: 'coordinator', role: 'coordinator',
      prompt: 'Coordinate the department and delegate analysis.',
      model: 'deepseek-v4.1-flash', provider: 'deepseek', agentPreset: 'standard',
    },
    {
      id: 'analyst', classId: 'analyst', role: 'analyst', prompt: PROMPT,
      model: 'deepseek-v4.1-flash', provider: 'deepseek', agentPreset: 'readOnly',
    },
  ],
  edges: [],
};
const REQUIREMENTS = {
  curator: { required: true, peer: true, autoCreate: false },
  skillCritic: { external: true, autoCreate: false },
  auditor: { external: true, autoCreate: false },
};
const FULL_PEERS = { curator: true, skillCritic: true, auditor: true };
const OWNER = { actorId: 'owner', kind: 'owner', sessionId: 'owner-session', resolvedBy: 'host' };
const OTHER_OWNER = { actorId: 'owner-2', kind: 'owner', sessionId: 'owner-2-session', resolvedBy: 'host' };
const STRUCTURE = { actorId: 'structure-1', kind: 'structure', sessionId: 'structure-session', resolvedBy: 'host' };
const HOST = { actorId: 'host-1', kind: 'host', sessionId: 'host-session', resolvedBy: 'host' };
const FT = { actorId: 'ft-1', kind: 'ft', sessionId: 'ft-session', resolvedBy: 'host' };

let passed = 0;
let total = 0;
const failures = [];
async function test(name, body) {
  total += 1;
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

let keySeq = 0;
function key(prefix = 'idem') {
  keySeq += 1;
  return prefix + '-' + keySeq;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function schemaErrors(schemaFile, value) {
  return validateSchemaValue(readJson(path.join(PACKAGE, 'schemas', schemaFile)), value);
}

function releaseRule(overrides = {}) {
  const base = {
    approvalMode: 'per-release',
    approvalBy: 'owner',
    approvedAt: '2026-12-23T11:00:00.000Z',
    scope: {
      version: VERSION,
      contract: 'structure-integration',
      breaking: false,
      department: DEPARTMENT,
    },
    contractGate: { required: true, report: 'contract-gate-report.json' },
    autoPublish: false,
  };
  return {
    ...base,
    ...overrides,
    scope: { ...base.scope, ...(overrides.scope || {}) },
    contractGate: { ...base.contractGate, ...(overrides.contractGate || {}) },
  };
}

function gateReport(overrides = {}) {
  const base = {
    ok: true,
    contract: 'structure-integration',
    version: PACKAGE_RELEASE,
    apiVersion: 'v1',
    structureContract: 1,
    mode: 'verify',
    modes: ['verify'],
    manifestSha256: '1'.repeat(64),
    packageSha256: '2'.repeat(64),
    checks: [
      { name: 'manifest', ok: true, errors: [] },
      { name: 'sha256', ok: true, errors: [] },
    ],
    mustPass: { total: 20, passed: 20 },
    mustFail: { total: 89, rejected: 89 },
    compat: { ok: true, previousVersion: null, apiVersion: 'v1', breaking: false },
    errors: [],
    checkedAt: NOW,
    tool: 'contract-gate/1.0.0',
  };
  return {
    ...base,
    ...overrides,
    checks: overrides.checks ?? base.checks,
    mustPass: { ...base.mustPass, ...(overrides.mustPass || {}) },
    mustFail: { ...base.mustFail, ...(overrides.mustFail || {}) },
    compat: { ...base.compat, ...(overrides.compat || {}) },
  };
}

function reportSource(name, report) {
  return { reportName: name, report };
}

function department(overrides = {}) {
  return {
    departmentId: DEPARTMENT,
    plugin: DEPARTMENT,
    departmentVersion: VERSION,
    pluginVersion: VERSION,
    template: TEMPLATE,
    artifact: ARTIFACT,
    capabilities: ['template', 'analysis'],
    requires: { 'dsh-project-graph': '>=' + PACKAGE_RELEASE + ' <2.0.0', dsh: '>=0.2.2-rc.5 <0.4.0' },
    workspaceRequirements: REQUIREMENTS,
    artifactUrl: 'https://example.invalid/artifacts/example.tgz',
    lifecycle: { link: 'https://example.invalid/docs/lifecycle' },
    guardedPaths: ['skills/**'],
    ...overrides,
  };
}

function consent(overrides = {}) {
  const { artifact = ARTIFACT, ...rest } = overrides;
  return {
    consentId: 'consent-1',
    departmentId: DEPARTMENT,
    pluginVersion: VERSION,
    artifactSha256: artifactSha256(artifact),
    structureContract: 1,
    scope: {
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
    },
    targets: [{ workspace: WORKSPACE, departmentId: DEPARTMENT }],
    actions: ['read-only-analysis'],
    model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    estimate: { tokens: 10, cost: 0, currency: 'USD' },
    status: 'granted',
    at: '2026-12-23T10:00:00.000Z',
    by: 'owner',
    expiresAt: '2026-12-24T10:00:00.000Z',
    reason: 'install consent',
    idempotencyKey: 'consent-idem-' + (overrides.consentId || '1'),
    ...rest,
  };
}

function guardGuard(overrides = {}) {
  return {
    guardId: 'skills-write',
    protectedPaths: ['skills/**', 'presets/**'],
    writers: ['curator'],
    capabilities: ['writeSkills'],
    requiredCapability: 'writeSkills',
    writeGate: true,
    shellGate: true,
    nonWriterPreset: 'readOnly',
    shellNonWriterPreset: 'readOnly',
    ...overrides,
  };
}

function guardDepartment(overrides = {}) {
  return {
    departmentId: DEPARTMENT,
    name: 'Example department',
    version: VERSION,
    structureContract: 1,
    requires: { 'dsh-project-graph': '>=' + PACKAGE_RELEASE + ' <2.0.0', dsh: '>=0.2.2-rc.5 <0.4.0' },
    capabilities: ['template', 'analysis', 'notice', 'automation'],
    template: {
      nodes: [
        {
          id: 'coordinator', classId: 'coordinator', role: 'coordinator',
          prompt: 'Координатор отдела.', model: 'deepseek-v4.1-flash', agentPreset: 'standard',
        },
        {
          id: 'analyst', classId: 'analyst', role: 'analyst',
          prompt: PROMPT, model: 'deepseek-v4.1-flash', agentPreset: 'readOnly',
        },
        {
          id: 'adviser-1', classId: 'adviser', role: 'adviser',
          prompt: 'Советник без записи.', model: 'deepseek-v4.1-flash', agentPreset: 'readOnly',
        },
      ],
      edges: [],
    },
    scope: { editStructure: false },
    roles: {
      analysis: { readOnly: true, writeTools: false, shellWrite: false, agentPreset: 'readOnly' },
    },
    guards: [guardGuard()],
    workspaceRequirements: REQUIREMENTS,
    notice: { installNoteId: 'a'.repeat(64), singleNotification: true },
    actorContext: {
      sessionId: 'host-session', runId: 'host-run', nodeId: 'coordinator',
      classId: 'coordinator', department: DEPARTMENT, scope: 'workspace', resolvedBy: 'host',
    },
    ui: { slot: 'structure-integration', phase: 2 },
    ...overrides,
  };
}

function guardActorContext(overrides = {}) {
  return {
    sessionId: 'host-session',
    runId: 'host-run',
    nodeId: 'curator-1',
    classId: 'coordinator',
    department: DEPARTMENT,
    scope: 'workspace',
    resolvedBy: 'host',
    ...overrides,
  };
}

function guardContextFor(world, kind = 'curator') {
  if (kind === 'curator') {
    return {
      department: guardDepartment(),
      actorContext: guardActorContext(),
      authority: { role: 'curator', capabilities: ['writeSkills'] },
      workspace: WORKSPACE,
    };
  }
  return {
    department: guardDepartment(),
    actorContext: guardActorContext({ nodeId: 'analyst-1', classId: 'analyst', scope: 'read-only' }),
    authority: { role: 'analyst', capabilities: [] },
    workspace: WORKSPACE,
  };
}

function makeWorld(options = {}) {
  const world = {
    now: options.now ?? NOW_MS,
    actor: FT,
    rule: options.rule === undefined ? releaseRule() : options.rule,
    report: options.report === undefined
      ? reportSource('contract-gate-report.json', gateReport())
      : options.report,
    checks: options.checks,
    contractVersion: options.contractVersion === undefined ? PACKAGE_RELEASE : options.contractVersion,
    library: options.library ? [...options.library] : [department()],
    consents: options.consents ? [...options.consents] : [consent()],
    peers: options.peers ? { ...options.peers } : { ...FULL_PEERS },
    records: options.records ? [...options.records] : [],
    commits: [],
    auditLog: [],
    failCommit: false,
    commitGate: null,
    getGuardContext: options.getGuardContext,
  };
  if (options.currentRelease !== undefined) world.currentRelease = options.currentRelease;
  world.as = (actor) => { world.actor = actor; };
  world.advance = (ms) => { world.now += ms; };
  world.install = createNodeInstallService({
    now: () => world.now,
    installedRecords: world.records,
    library: () => world.library,
    catalog: () => CATALOG,
    consents: () => world.consents,
    resolveActor: () => world.actor,
    getWorkspacePeers: () => world.peers,
  });
  const gateOptions = {
    now: () => world.now,
    resolveActor: () => world.actor,
    getReleaseRule: () => world.rule,
    getContractGateReport: () => world.report,
    getReleaseChecks: () => world.checks,
    contractVersion: world.contractVersion,
    getInstalledRecords: () => world.records,
    installService: world.install,
    getConsents: () => world.consents,
    getWorkspacePeers: () => world.peers,
    getGuardContext: (args) => (typeof world.getGuardContext === 'function' ? world.getGuardContext(args) : undefined),
    audit: (entry) => { world.auditLog.push(entry); },
    auditLimit: options.auditLimit,
    async commitRelease(meta) {
      world.commits.push(meta);
      if (world.failCommit) throw new Error('commit failed');
      if (typeof world.commitGate === 'function') return world.commitGate(meta, world);
      return true;
    },
  };
  if (options.getCurrentRelease === undefined && options.currentRelease !== undefined) {
    gateOptions.getCurrentRelease = () => world.currentRelease;
  } else if (typeof options.getCurrentRelease === 'function') {
    gateOptions.getCurrentRelease = options.getCurrentRelease;
  }
  world.gate = createReleaseGate(gateOptions);
  return world;
}

function installWorld(options = {}) {
  return makeWorld({
    library: [
      department(),
      department({ departmentVersion: NEXT_VERSION, pluginVersion: NEXT_VERSION, artifact: ARTIFACT_TWO }),
    ],
    consents: [
      consent(),
      consent({ consentId: 'consent-2', pluginVersion: NEXT_VERSION, artifact: ARTIFACT_TWO }),
    ],
    ...options,
  });
}

function installRequest(overrides = {}) {
  return {
    operation: 'install',
    workspace: WORKSPACE,
    departmentId: DEPARTMENT,
    departmentVersion: VERSION,
    source: 'library',
    uid: 'inst-1',
    folder: 'departments/example-department',
    consentId: 'consent-1',
    ...overrides,
  };
}

function updateRequest(overrides = {}) {
  return {
    operation: 'update',
    workspace: WORKSPACE,
    departmentId: DEPARTMENT,
    departmentVersion: NEXT_VERSION,
    source: 'library',
    uid: 'inst-1',
    consentId: 'consent-2',
    ...overrides,
  };
}

async function installRun(world, method, request) {
  world.as(FT);
  const planned = await world.install.plan(request);
  assert.equal(planned.ok, true, 'install plan: ' + planned.code + ' ' + JSON.stringify(planned.errors || []));
  world.as(OWNER);
  const approved = await world.install.approve({
    planId: planned.plan.planId,
    idempotencyKey: key('iapr'),
  });
  assert.equal(approved.ok, true, 'install approve: ' + approved.code);
  world.as(STRUCTURE);
  const result = await world.install[method]({
    planId: planned.plan.planId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('iexec'),
  });
  return { plan: planned.plan, approval: approved.approval, result };
}

async function releasePlan(world, request = {}) {
  world.as(STRUCTURE);
  return world.gate.plan({ artifactSha256: artifactSha256(ARTIFACT), ...request });
}

async function approvePlan(world, planId, extra = {}) {
  world.as(OWNER);
  return world.gate.approve({ planId, idempotencyKey: key('apr'), ...extra });
}

async function publishPlan(world, planId, approvalId, extra = {}) {
  world.as(STRUCTURE);
  return world.gate.publish({
    planId,
    ...(approvalId ? { approvalId } : {}),
    idempotencyKey: key('pub'),
    ...extra,
  });
}

async function releaseFlow(world, options = {}) {
  if (options.rule) world.rule = options.rule;
  const planned = await releasePlan(world, options.request || {});
  assert.equal(planned.ok, true, 'release plan: ' + planned.code);
  const approved = await approvePlan(world, planned.plan.planId);
  assert.equal(approved.ok, true, 'release approve: ' + approved.code);
  const published = await publishPlan(world, planned.plan.planId, approved.approval.approvalId);
  assert.equal(published.ok, true, 'release publish: ' + published.code);
  return { plan: planned.plan, approval: approved.approval, published };
}

function auditKeysAllowed() {
  return new Set([
    'at', 'phase', 'operation', 'result', 'code', 'planId', 'approvalId', 'releaseId',
    'contract', 'contractVersion', 'version', 'packageVersion', 'previousVersion',
    'department', 'taskId', 'approvalBy', 'consentId', 'approvedAt', 'approvalMode',
    'planSha256', 'ruleSha256', 'contractGateReportSha256', 'checksSha256',
    'artifactSha256', 'recordSha256', 'targetReleaseSha256', 'autoPublish', 'replayed',
    'idempotent', 'rolledBack', 'contractGateOk', 'checksCount', 'checkNames',
    'actorContext',
  ]);
}

/* ------------------------------------------------------------------ */
/* 1. Release rule 1.1.0                                                */
/* ------------------------------------------------------------------ */

await test('release-rule 1.1.0: схема и валидатор согласованы на всех mustPass/mustFail', () => {
  const manifest = readJson(path.join(PACKAGE, 'manifest.json'));
  const schema = readJson(path.join(PACKAGE, 'schemas', 'release-rule.schema.json'));
  const passFixtures = manifest.fixtures.mustPass.filter((file) => file.includes('release-rule'));
  const failFixtures = manifest.fixtures.mustFail.filter((file) => file.includes('release-rule'));
  assert.ok(passFixtures.length >= 2, 'нет mustPass release-rule');
  assert.ok(failFixtures.length >= 5, 'нет mustFail release-rule');
  for (const rel of passFixtures) {
    const fixture = readJson(path.join(PACKAGE, rel));
    assert.deepEqual(validateSchemaValue(schema, fixture.value), [], rel + ': schema');
    assert.equal(validateReleaseRule(fixture.value).ok, true, rel + ': validator');
  }
  for (const rel of failFixtures) {
    const fixture = readJson(path.join(PACKAGE, rel));
    assert.ok(validateSchemaValue(schema, fixture.value).length > 0, rel + ': schema должен ругаться');
    assert.equal(validateReleaseRule(fixture.value).ok, false, rel + ': validator должен ругаться');
  }
  assert.equal(validateReleaseRule(releaseRule({ autoPublish: true })).ok, false, 'autoPublish per-release запрещён');
  assert.equal(validateReleaseRule(releaseRule({ approvalMode: 'standing', autoPublish: true })).ok, true);
  assert.equal(schemaErrors('release-rule.schema.json', releaseRule()).length, 0);
  assert.equal(schemaErrors('release-rule.schema.json', gateReport()).length > 0, true, 'report не release-rule');
});

await test('release-state: снимок валидируется, подмена recordSha/версии отклоняется', () => {
  const world = makeWorld();
  return releaseFlow(world).then(async ({ published }) => {
    const snapshot = await world.gate.currentRelease();
    assert.equal(validateReleaseSnapshot(snapshot).ok, true, 'принятый снимок валиден');
    assert.equal(releaseSnapshotSha(snapshot), releaseSnapshotSha(JSON.parse(JSON.stringify(snapshot))));
    const badVersion = validateReleaseSnapshot({ ...snapshot, version: '1.2' });
    assert.equal(badVersion.ok, false);
    assert.ok(badVersion.errors.includes('version'));
    const badRecord = validateReleaseSnapshot({
      ...snapshot,
      installedRecord: { fake: true },
      recordSha256: 'f'.repeat(64),
    });
    assert.equal(badRecord.ok, false);
    assert.ok(badRecord.errors.includes('recordSha256'));
    assert.equal(published.version, VERSION);
  });
});

/* ------------------------------------------------------------------ */
/* 2. contractGate / checks                                             */
/* ------------------------------------------------------------------ */

await test('contractGate: отсутствует, неполный, проваленный, чужой version/name — отказ', async () => {
  const cases = [
    { report: null, code: RELEASE_ERRORS.CONTRACT_GATE_REQUIRED },
    { report: reportSource('contract-gate-report.json', gateReport({ ok: false })), code: RELEASE_ERRORS.CONTRACT_GATE_FAILED },
    { report: reportSource('contract-gate-report.json', gateReport({ mode: 'mustpass', modes: ['mustpass'] })), code: RELEASE_ERRORS.CONTRACT_GATE_INCOMPLETE },
    { report: reportSource('contract-gate-report.json', gateReport({ mustPass: { total: 20, passed: 19 } })), code: RELEASE_ERRORS.CONTRACT_GATE_INCOMPLETE },
    { report: reportSource('contract-gate-report.json', gateReport({ mustFail: { total: 89, rejected: 88 } })), code: RELEASE_ERRORS.CONTRACT_GATE_INCOMPLETE },
    { report: reportSource('contract-gate-report.json', gateReport({ compat: { breaking: true } })), code: RELEASE_ERRORS.CONTRACT_COMPAT_MISMATCH },
    { report: reportSource('contract-gate-report.json', gateReport({ compat: { previousVersion: '1.0.138' } })), code: RELEASE_ERRORS.CONTRACT_COMPAT_MISMATCH },
    { report: reportSource('contract-gate-report.json', gateReport({ version: '1.0.0' })), code: RELEASE_ERRORS.CONTRACT_GATE_INVALID },
    { report: reportSource('other-report.json', gateReport()), code: RELEASE_ERRORS.CONTRACT_GATE_REPORT_MISMATCH },
    { report: reportSource('contract-gate-report.json', { ...gateReport(), checks: [] }), code: RELEASE_ERRORS.CONTRACT_GATE_INVALID },
    { report: reportSource('contract-gate-report.json', gateReport({ ok: 'yes' })), code: RELEASE_ERRORS.CONTRACT_GATE_INVALID },
  ];
  for (const item of cases) {
    const world = makeWorld({ report: item.report });
    const planned = await releasePlan(world);
    assert.equal(planned.ok, false, JSON.stringify(item.code));
    assert.equal(planned.code, item.code, JSON.stringify(item));
  }
  const good = makeWorld({ report: reportSource('contract-gate-report.json', gateReport({ compat: { previousVersion: '1.0.0' } })) });
  const planned = await releasePlan(good);
  assert.equal(planned.ok, true);
  assert.equal(planned.plan.contractGate.ok, true);
  assert.match(planned.plan.contractGate.reportSha256, /^[a-f0-9]{64}$/u);
});

await test('checks: обязательны и все ok; incomplete/failed/duplicate и TOCTOU отклоняются', async () => {
  const many = makeWorld({ checks: [{ name: 'tests', ok: true }, { name: 'dsh-compat', ok: true }] });
  const planned = await releasePlan(many);
  assert.equal(planned.ok, true);
  assert.equal(planned.plan.checks.list.length, 7, '5 выведенных из gate + 2 host');
  assert.ok(planned.plan.checks.list.some((item) => item.name === 'tests' && item.ok === true));
  assert.ok(planned.plan.checks.list.some((item) => item.name === 'contract-compat-1.0.0' && item.ok === true));

  for (const [checks, code] of [
    [[], RELEASE_ERRORS.RELEASE_CHECKS_REQUIRED],
    [[{ name: 'tests', ok: false }], RELEASE_ERRORS.RELEASE_CHECKS_FAILED],
    [[{ name: 'tests', ok: true }, { name: 'tests', ok: true }], RELEASE_ERRORS.RELEASE_CHECKS_INVALID],
    [[{ name: 'tests', ok: 'yes' }], RELEASE_ERRORS.RELEASE_CHECKS_INVALID],
    [[{ name: '', ok: true }], RELEASE_ERRORS.RELEASE_CHECKS_INVALID],
  ]) {
    const world = makeWorld({ checks });
    const result = await releasePlan(world);
    assert.equal(result.ok, false);
    assert.equal(result.code, code);
  }

  const world = makeWorld({ checks: [{ name: 'tests', ok: true }] });
  const first = await releasePlan(world);
  assert.equal(first.ok, true);
  const approved = await approvePlan(world, first.plan.planId);
  assert.equal(approved.ok, true);
  world.checks = [{ name: 'tests', ok: true }, { name: 'extra', ok: true }];
  const published = await publishPlan(world, first.plan.planId, approved.approval.approvalId);
  assert.equal(published.ok, false);
  assert.equal(published.code, RELEASE_ERRORS.RELEASE_CHECKS_CHANGED);
  assert.equal(await world.gate.currentRelease(), null);
});

/* ------------------------------------------------------------------ */
/* 3. Owner approval / standing / autoPublish / implicit approval       */
/* ------------------------------------------------------------------ */

await test('нет implicit approval: правило только host; per-release без approve, чужой owner и self-approval — отказ', async () => {
  const noRule = makeWorld({ rule: null });
  noRule.as(STRUCTURE);
  const forgedRule = releaseRule();
  const noRulePlan = await noRule.gate.plan({
    artifactSha256: artifactSha256(ARTIFACT),
    releaseRule: forgedRule,
    approvalBy: 'owner',
    approved: true,
    approvalMode: 'standing',
  });
  assert.equal(noRulePlan.ok, false);
  assert.equal(noRulePlan.code, RELEASE_ERRORS.RELEASE_RULE_REQUIRED);

  const invalidRule = makeWorld({ rule: releaseRule({ approvalBy: '' }) });
  const invalidPlan = await releasePlan(invalidRule);
  assert.equal(invalidPlan.code, RELEASE_ERRORS.RELEASE_RULE_INVALID);

  const world = makeWorld();
  const planned = await releasePlan(world);
  assert.equal(planned.ok, true);
  const without = await publishPlan(world, planned.plan.planId, null);
  assert.equal(without.ok, false);
  assert.equal(without.code, RELEASE_ERRORS.APPROVAL_REQUIRED);
  assert.equal(await world.gate.currentRelease(), null);
  world.as(STRUCTURE);
  const forgedApproval = await world.gate.publish({
    planId: planned.plan.planId,
    idempotencyKey: key('pub-forged'),
    approved: true,
    standing: true,
    approvalMode: 'standing',
    approvedBy: 'owner',
    approval: { approvalId: 'rap-' + '0'.repeat(16), status: 'approved' },
  });
  assert.equal(forgedApproval.code, RELEASE_ERRORS.APPROVAL_REQUIRED);
  assert.equal(await world.gate.currentRelease(), null);

  world.as(STRUCTURE);
  const structureApprove = await world.gate.approve({ planId: planned.plan.planId, idempotencyKey: key('a') });
  assert.equal(structureApprove.code, RELEASE_ERRORS.ACTOR_FORBIDDEN);
  world.as(OTHER_OWNER);
  const wrongOwner = await world.gate.approve({ planId: planned.plan.planId, idempotencyKey: key('a') });
  assert.equal(wrongOwner.code, RELEASE_ERRORS.APPROVAL_ACTOR_MISMATCH);
  world.as(HOST);
  const hostApprove = await world.gate.approve({ planId: planned.plan.planId, idempotencyKey: key('a') });
  assert.equal(hostApprove.code, RELEASE_ERRORS.ACTOR_FORBIDDEN);

  const selfWorld = makeWorld();
  selfWorld.as(OWNER);
  const ownerPlan = await selfWorld.gate.plan({ artifactSha256: artifactSha256(ARTIFACT) });
  assert.equal(ownerPlan.ok, true);
  const selfApprove = await selfWorld.gate.approve({ planId: ownerPlan.plan.planId, idempotencyKey: key('a') });
  assert.equal(selfApprove.code, RELEASE_ERRORS.ACTOR_FORBIDDEN);

  world.as(FT);
  const ftPlan = await world.gate.plan({ artifactSha256: artifactSha256(ARTIFACT) });
  assert.equal(ftPlan.code, RELEASE_ERRORS.ACTOR_FORBIDDEN);
});

await test('standing — явное разрешение владельца; autoPublish запрещён без standing', async () => {
  const standing = makeWorld({
    rule: releaseRule({ approvalMode: 'standing', autoPublish: true }),
  });
  const planned = await releasePlan(standing);
  assert.equal(planned.ok, true);
  const published = await publishPlan(standing, planned.plan.planId, null, { autoPublish: true });
  assert.equal(published.ok, true, published.code);
  assert.equal(published.approvalMode, 'standing');
  assert.equal(published.autoPublish, true);
  assert.equal(published.approvalId, null);

  const standingManual = makeWorld({
    rule: releaseRule({ approvalMode: 'standing', autoPublish: false }),
  });
  const manualPlan = await releasePlan(standingManual);
  assert.equal(manualPlan.ok, true);
  const manualPublished = await publishPlan(standingManual, manualPlan.plan.planId, null);
  assert.equal(manualPublished.ok, true);
  assert.equal(manualPublished.autoPublish, false);

  const perRelease = makeWorld();
  const autoRequest = await releasePlan(perRelease, { autoPublish: true });
  assert.equal(autoRequest.ok, false);
  assert.equal(autoRequest.code, RELEASE_ERRORS.AUTO_PUBLISH_FORBIDDEN);

  const standingFalse = makeWorld({
    rule: releaseRule({ approvalMode: 'standing', autoPublish: false }),
  });
  const askAuto = await releasePlan(standingFalse, { autoPublish: true });
  assert.equal(askAuto.ok, false);
  assert.equal(askAuto.code, RELEASE_ERRORS.AUTO_PUBLISH_FORBIDDEN);

  const perReleaseAutoRule = makeWorld({
    rule: releaseRule({ approvalMode: 'per-release', autoPublish: true }),
  });
  const invalid = await releasePlan(perReleaseAutoRule);
  assert.equal(invalid.code, RELEASE_ERRORS.RELEASE_RULE_INVALID);
});

await test('per-release: owner approval, single use, expiry, revocation, stale и audit', async () => {
  const world = makeWorld();
  const planned = await releasePlan(world);
  assert.equal(planned.ok, true);
  const approved = await approvePlan(world, planned.plan.planId);
  assert.equal(approved.ok, true);
  const published = await publishPlan(world, planned.plan.planId, approved.approval.approvalId);
  assert.equal(published.ok, true);
  assert.equal(published.version, VERSION);
  assert.equal(published.recordSha256, null);
  assert.equal(published.approvalMode, 'per-release');
  const current = await world.gate.currentRelease();
  assert.equal(current.releaseId, published.releaseId);
  assert.equal(world.commits.length, 1);
  assert.equal(world.gate.getApproval(approved.approval.approvalId).status, 'used');

  const audit = world.gate.auditEntries();
  assert.ok(audit.length >= 3);
  const okPhases = audit.filter((entry) => entry.result === 'ok').map((entry) => entry.phase);
  assert.ok(okPhases.includes('plan'));
  assert.ok(okPhases.includes('approve'));
  assert.ok(okPhases.includes('release'));
  const releaseAudit = audit.find((entry) => entry.phase === 'release' && entry.result === 'ok');
  assert.equal(releaseAudit.version, VERSION);
  assert.equal(releaseAudit.artifactSha256, artifactSha256(ARTIFACT));
  assert.equal(releaseAudit.approvalMode, 'per-release');
  assert.equal(releaseAudit.approvalBy, 'owner');
  assert.ok(releaseAudit.planSha256 && releaseAudit.ruleSha256 && releaseAudit.contractGateReportSha256);
  assert.equal(releaseAudit.actorContext.actorId, STRUCTURE.actorId);

  world.as(STRUCTURE);
  const reused = await publishPlan(world, planned.plan.planId, approved.approval.approvalId);
  assert.equal(reused.code, RELEASE_ERRORS.APPROVAL_USED);
  assert.equal(world.commits.length, 1);

  const replayWorld = makeWorld();
  const replayPlan = await releasePlan(replayWorld);
  const replayApproved = await approvePlan(replayWorld, replayPlan.plan.planId);
  replayWorld.as(STRUCTURE);
  const first = await replayWorld.gate.publish({
    planId: replayPlan.plan.planId,
    approvalId: replayApproved.approval.approvalId,
    idempotencyKey: 'same-key',
  });
  assert.equal(first.ok, true);
  const second = await replayWorld.gate.publish({
    planId: replayPlan.plan.planId,
    approvalId: replayApproved.approval.approvalId,
    idempotencyKey: 'same-key',
  });
  assert.equal(second.ok, true);
  assert.equal(second.replayed, true);
  assert.equal(second.releaseId, first.releaseId);
  assert.equal(replayWorld.commits.length, 1);

  const expiredWorld = makeWorld();
  const expiredPlan = await releasePlan(expiredWorld);
  const expiredApproval = await approvePlan(expiredWorld, expiredPlan.plan.planId);
  expiredWorld.advance(31 * 60 * 1000);
  const expiredPublish = await publishPlan(expiredWorld, expiredPlan.plan.planId, expiredApproval.approval.approvalId);
  assert.equal(expiredPublish.code, RELEASE_ERRORS.APPROVAL_EXPIRED);

  const revokedWorld = makeWorld();
  const revokedPlan = await releasePlan(revokedWorld);
  const revokedApproval = await approvePlan(revokedWorld, revokedPlan.plan.planId);
  revokedWorld.as(OWNER);
  const revoked = await revokedWorld.gate.revokeApproval({ approvalId: revokedApproval.approval.approvalId });
  assert.equal(revoked.ok, true);
  const revokedPublish = await publishPlan(revokedWorld, revokedPlan.plan.planId, revokedApproval.approval.approvalId);
  assert.equal(revokedPublish.code, RELEASE_ERRORS.APPROVAL_REVOKED);

  const staleWorld = makeWorld();
  const planA = await releasePlan(staleWorld, { artifactSha256: artifactSha256(ARTIFACT) });
  const approvalA = await approvePlan(staleWorld, planA.plan.planId);
  const planB = await releasePlan(staleWorld, { artifactSha256: artifactSha256(ARTIFACT_TWO) });
  assert.notEqual(planA.plan.planId, planB.plan.planId);
  const stalePublish = await publishPlan(staleWorld, planB.plan.planId, approvalA.approval.approvalId);
  assert.equal(stalePublish.code, RELEASE_ERRORS.APPROVAL_STALE);

  const commitFailWorld = makeWorld();
  commitFailWorld.failCommit = true;
  const failPlan = await releasePlan(commitFailWorld);
  const failApproval = await approvePlan(commitFailWorld, failPlan.plan.planId);
  const failed = await publishPlan(commitFailWorld, failPlan.plan.planId, failApproval.approval.approvalId);
  assert.equal(failed.code, RELEASE_ERRORS.RELEASE_COMMIT_FAILED);
  assert.equal(await commitFailWorld.gate.currentRelease(), null);
  assert.deepEqual(await commitFailWorld.gate.releases(), []);
  assert.equal(commitFailWorld.gate.getApproval(failApproval.approval.approvalId).status, 'approved');
  commitFailWorld.failCommit = false;
  const retried = await publishPlan(commitFailWorld, failPlan.plan.planId, failApproval.approval.approvalId);
  assert.equal(retried.ok, true, retried.code);
  assert.equal(commitFailWorld.commits.length, 2);
});

/* ------------------------------------------------------------------ */
/* 4. TOCTOU / concurrent release                                       */
/* ------------------------------------------------------------------ */

await test('TOCTOU: rule/report/current release меняются после approve — отказ без частичной публикации', async () => {
  const ruleWorld = makeWorld();
  const rulePlan = await releasePlan(ruleWorld);
  const ruleApproval = await approvePlan(ruleWorld, rulePlan.plan.planId);
  ruleWorld.rule = releaseRule({ approvedAt: '2026-12-23T11:30:00.000Z' });
  const rulePublish = await publishPlan(ruleWorld, rulePlan.plan.planId, ruleApproval.approval.approvalId);
  assert.equal(rulePublish.code, RELEASE_ERRORS.RELEASE_RULE_CHANGED);
  assert.equal(await ruleWorld.gate.currentRelease(), null);

  const reportWorld = makeWorld();
  const reportPlan = await releasePlan(reportWorld);
  const reportApproval = await approvePlan(reportWorld, reportPlan.plan.planId);
  reportWorld.report = reportSource('contract-gate-report.json', gateReport({ checkedAt: '2026-12-23T12:30:00.000Z' }));
  const reportPublish = await publishPlan(reportWorld, reportPlan.plan.planId, reportApproval.approval.approvalId);
  assert.equal(reportPublish.code, RELEASE_ERRORS.CONTRACT_GATE_CHANGED);
  assert.equal(await reportWorld.gate.currentRelease(), null);

  const seedWorld = makeWorld();
  const seed = await releaseFlow(seedWorld);
  const seedSnapshot = await seedWorld.gate.currentRelease();
  const staleWorld = makeWorld({
    getCurrentRelease: () => staleWorld.currentRelease,
    rule: releaseRule({ scope: { version: NEXT_VERSION } }),
  });
  staleWorld.currentRelease = seedSnapshot;
  const stalePlan = await releasePlan(staleWorld, { artifactSha256: artifactSha256(ARTIFACT_TWO) });
  assert.equal(stalePlan.ok, true, stalePlan.code);
  const staleApproval = await approvePlan(staleWorld, stalePlan.plan.planId);
  staleWorld.currentRelease = { ...seedSnapshot, releaseId: 'rel-' + 'f'.repeat(16) };
  const stalePublish = await publishPlan(staleWorld, stalePlan.plan.planId, staleApproval.approval.approvalId);
  assert.equal(stalePublish.code, RELEASE_ERRORS.RELEASE_PLAN_STALE);
  assert.equal(seed.published.ok, true);
});

await test('concurrent release: второй publish во время commit получает release-in-progress', async () => {
  const world = makeWorld();
  let enterCommit;
  let allowCommit;
  const commitEntered = new Promise((resolve) => { enterCommit = resolve; });
  const commitGate = new Promise((resolve) => { allowCommit = resolve; });
  world.commitGate = async () => {
    enterCommit();
    await commitGate;
    return true;
  };
  const planned = await releasePlan(world);
  const approved = await approvePlan(world, planned.plan.planId);
  world.as(STRUCTURE);
  const firstPromise = world.gate.publish({
    planId: planned.plan.planId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: 'concurrent-a',
  });
  await commitEntered;
  const second = await world.gate.publish({
    planId: planned.plan.planId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: 'concurrent-b',
  });
  assert.equal(second.ok, false);
  assert.equal(second.code, RELEASE_ERRORS.RELEASE_IN_PROGRESS);
  allowCommit();
  const first = await firstPromise;
  assert.equal(first.ok, true);
  assert.equal(world.commits.length, 1);
  assert.equal((await world.gate.currentRelease()).releaseId, first.releaseId);
});

/* ------------------------------------------------------------------ */
/* 5. scope.version / breaking / mapping                                */
/* ------------------------------------------------------------------ */

await test('scope.version и breaking: downgrade и ложный major запрещены; compat 1.0.0 сохраняется', async () => {
  assert.equal(releaseTaskMappingProblem({ taskId: '0770', packageVersion: '1.0.139', contractVersion: '1.0.0' }), null);
  assert.equal(releaseTaskMappingProblem({ taskId: '0770', packageVersion: PACKAGE_RELEASE, contractVersion: PACKAGE_RELEASE }), RELEASE_ERRORS.VERSION_ALIAS_CONFLICT);
  assert.equal(releaseTaskMappingProblem({ taskId: '0780', packageVersion: '1.0.139', contractVersion: '1.0.0' }), RELEASE_ERRORS.VERSION_ALIAS_CONFLICT);
  assert.equal(releaseTaskMappingProblem({ packageVersion: '1.0.139', contractVersion: PACKAGE_RELEASE }), RELEASE_ERRORS.VERSION_ALIAS_CONFLICT);
  assert.equal(releaseTaskMappingProblem({ taskId: '0780', packageVersion: PACKAGE_RELEASE, contractVersion: '1.0.0' }), RELEASE_ERRORS.VERSION_ALIAS_CONFLICT);
  assert.equal(RELEASE_TASK_MAP['0770'].packageVersion, '1.0.139');
  assert.equal(RELEASE_TASK_MAP['0780'].packageVersion, PACKAGE_RELEASE);

  const first = makeWorld({ rule: releaseRule({ scope: { version: VERSION, breaking: true } }) });
  const breakingInitial = await releasePlan(first);
  assert.equal(breakingInitial.code, RELEASE_ERRORS.COMPAT_BREAKING_MISMATCH);

  const mismatched = makeWorld();
  const mismatch = await releasePlan(mismatched, { version: '9.9.9' });
  assert.equal(mismatch.code, RELEASE_ERRORS.SCOPE_VERSION_MISMATCH);

  const invalidRule = makeWorld({ rule: releaseRule({ scope: { version: '1.2' } }) });
  const invalidPlan = await releasePlan(invalidRule);
  assert.equal(invalidPlan.code, RELEASE_ERRORS.RELEASE_RULE_INVALID);

  const world = makeWorld();
  const published = await releaseFlow(world);
  assert.equal(published.published.version, VERSION);
  assert.equal(world.rule.scope.version, VERSION);
  const same = await releasePlan(world);
  assert.equal(same.code, RELEASE_ERRORS.RELEASE_DOWNGRADE);

  world.rule = releaseRule({ scope: { version: '1.3.0', breaking: true } });
  const falseMajor = await releasePlan(world, { artifactSha256: artifactSha256(ARTIFACT_TWO) });
  assert.equal(falseMajor.code, RELEASE_ERRORS.COMPAT_BREAKING_MISMATCH);

  world.rule = releaseRule({ scope: { version: '1.3.0', breaking: false } });
  const upgrade = await releasePlan(world, { artifactSha256: artifactSha256(ARTIFACT_TWO) });
  assert.equal(upgrade.ok, true, upgrade.code);

  const majorWorld = makeWorld({ rule: releaseRule({ scope: { version: '2.0.0', breaking: true } }) });
  const majorPlan = await releasePlan(majorWorld);
  assert.equal(majorPlan.ok, true, majorPlan.code);
});

await test('mapping 0770→1.0.139 (contract 1.0.0) и 0780→1.1.0 (contract 1.1.0) без алиасов', async () => {
  const task0780 = makeWorld({
    rule: releaseRule({ scope: { version: VERSION } }),
  });
  const plan780 = await releasePlan(task0780, {
    taskId: '0780', packageVersion: PACKAGE_RELEASE, contractVersion: PACKAGE_RELEASE,
  });
  assert.equal(plan780.ok, true, plan780.code);
  assert.equal(plan780.plan.taskId, '0780');
  assert.equal(plan780.plan.packageVersion, PACKAGE_RELEASE);
  assert.equal(plan780.plan.contractVersion, PACKAGE_RELEASE);
  const alias780 = await releasePlan(task0780, { taskId: '0770', packageVersion: '1.0.139' });
  assert.equal(alias780.code, RELEASE_ERRORS.VERSION_ALIAS_CONFLICT);
  const aliasPackage = await releasePlan(task0780, { packageVersion: '1.0.139' });
  assert.equal(aliasPackage.code, RELEASE_ERRORS.VERSION_ALIAS_CONFLICT);

  const task0770 = makeWorld({
    contractVersion: '1.0.0',
    report: reportSource('contract-gate-report.json', gateReport({
      version: '1.0.0',
      compat: { ok: true, previousVersion: null, apiVersion: 'v1', breaking: false },
    })),
    rule: releaseRule({ scope: { version: '1.0.139' } }),
  });
  const plan770 = await releasePlan(task0770, {
    taskId: '0770', packageVersion: '1.0.139', contractVersion: '1.0.0',
  });
  assert.equal(plan770.ok, true, plan770.code);
  assert.equal(plan770.plan.contractVersion, '1.0.0');
  assert.equal(plan770.plan.packageVersion, '1.0.139');
  const published770 = await releaseFlow(task0770, {
    request: { taskId: '0770', packageVersion: '1.0.139', contractVersion: '1.0.0' },
  });
  assert.equal(published770.published.version, '1.0.139');
  const alias770 = await releasePlan(task0770, { taskId: '0780', packageVersion: PACKAGE_RELEASE });
  assert.equal(alias770.code, RELEASE_ERRORS.VERSION_ALIAS_CONFLICT);
  const wrongContract = await releasePlan(task0770, { taskId: '0770', packageVersion: '1.0.139', contractVersion: PACKAGE_RELEASE });
  assert.equal(wrongContract.code, RELEASE_ERRORS.REQUEST_INVALID);
});

await test('compat 1.0.0: минор 1.0.0→1.1.0 допустим, 2.0.0 требует breaking=true', async () => {
  const world = makeWorld({ rule: releaseRule({ scope: { version: '1.0.0' } }) });
  const base = await releaseFlow(world);
  assert.equal(base.published.version, '1.0.0');

  world.rule = releaseRule({ scope: { version: PACKAGE_RELEASE, breaking: false } });
  const minorPlan = await releasePlan(world, { artifactSha256: artifactSha256(ARTIFACT_TWO) });
  assert.equal(minorPlan.ok, true, minorPlan.code);
  const minorApproved = await approvePlan(world, minorPlan.plan.planId);
  const minor = await publishPlan(world, minorPlan.plan.planId, minorApproved.approval.approvalId);
  assert.equal(minor.ok, true, minor.code);
  assert.equal(minor.version, PACKAGE_RELEASE);

  world.rule = releaseRule({ scope: { version: '2.0.0', breaking: false } });
  const majorFalse = await releasePlan(world);
  assert.equal(majorFalse.code, RELEASE_ERRORS.COMPAT_BREAKING_MISMATCH);
  world.rule = releaseRule({ scope: { version: '2.0.0', breaking: true } });
  const majorTrue = await releasePlan(world);
  assert.equal(majorTrue.ok, true, majorTrue.code);
});

/* ------------------------------------------------------------------ */
/* 6. Installed record / consent / rollback / guard                     */
/* ------------------------------------------------------------------ */

await test('installed record: release принимает только запись из применённого 0777 изменения', async () => {
  const world = installWorld();
  const installed = await installRun(world, 'install', installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  assert.equal(installed.result.ok, true, JSON.stringify(installed.result));
  const record = installed.result.record;
  const planned = await releasePlan(world, { installChangeId: installed.result.changeId });
  assert.equal(planned.ok, true, planned.code);
  assert.equal(planned.plan.installChangeId, installed.result.changeId);
  assert.deepEqual(planned.plan.installedRecord, record);
  assert.equal(planned.plan.recordSha256, sha256Hex(canonicalJson(record)));
  assert.equal(validateInstalledRecord(planned.plan.installedRecord).ok, true);
  assert.equal(planned.plan.installedRecord.overrides.nodes.analyst.prompt, OVERRIDE_PROMPT);
  const approved = await approvePlan(world, planned.plan.planId);
  const published = await publishPlan(world, planned.plan.planId, approved.approval.approvalId);
  assert.equal(published.ok, true, published.code);
  assert.equal(published.installChangeId, installed.result.changeId);
  assert.deepEqual(published.installedRecord, record);
  assert.equal(published.record.overrides.nodes.analyst.prompt, OVERRIDE_PROMPT);

  const fakeWorld = makeWorld({
    library: [department(), department({ departmentVersion: NEXT_VERSION, pluginVersion: NEXT_VERSION, artifact: ARTIFACT_TWO })],
    consents: [consent(), consent({ consentId: 'consent-2', pluginVersion: NEXT_VERSION, artifact: ARTIFACT_TWO })],
    records: [record],
  });
  const fake = await releasePlan(fakeWorld, { installedRecord: record });
  assert.equal(fake.ok, false);
  assert.equal(fake.code, RELEASE_ERRORS.INSTALL_CHANGE_NOT_FOUND);

  const pendingWorld = installWorld({ peers: {} });
  const pending = await installRun(pendingWorld, 'install', installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  assert.equal(pending.result.code, 'needs-peer');
  const pendingPlan = await releasePlan(pendingWorld, { installChangeId: pending.result.changeId });
  assert.equal(pendingPlan.ok, false);
  assert.equal(pendingPlan.code, RELEASE_ERRORS.INSTALL_RECORD_PENDING);

  const versionWorld = installWorld();
  const v1 = await installRun(versionWorld, 'install', installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  versionWorld.rule = releaseRule({ scope: { version: NEXT_VERSION } });
  const wrongVersion = await releasePlan(versionWorld, {
    artifactSha256: artifactSha256(ARTIFACT_TWO), installChangeId: v1.result.changeId,
  });
  assert.equal(wrongVersion.code, RELEASE_ERRORS.SCOPE_VERSION_MISMATCH);
});

await test('consent re-check: отзыв/истечение между plan/approve и publish — отказ, без частичной публикации', async () => {
  const world = installWorld();
  const installed = await installRun(world, 'install', installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  const planned = await releasePlan(world, { installChangeId: installed.result.changeId });
  assert.equal(planned.ok, true, planned.code);
  const approved = await approvePlan(world, planned.plan.planId);
  assert.equal(approved.ok, true, approved.code);
  world.consents[0].status = 'revoked';
  const revokedPublish = await publishPlan(world, planned.plan.planId, approved.approval.approvalId);
  assert.equal(revokedPublish.code, RELEASE_ERRORS.CONSENT_REVOKED);
  assert.equal(await world.gate.currentRelease(), null);
  assert.equal(world.consents[0].status, 'revoked');
  world.consents[0].status = 'granted';
  const retried = await publishPlan(world, planned.plan.planId, approved.approval.approvalId);
  assert.equal(retried.ok, true, retried.code);

  const approveWorld = installWorld();
  const approveInstall = await installRun(approveWorld, 'install', installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  const approvePlanResult = await releasePlan(approveWorld, { installChangeId: approveInstall.result.changeId });
  assert.equal(approvePlanResult.ok, true);
  approveWorld.consents[0].status = 'revoked';
  approveWorld.as(OWNER);
  const blockedApprove = await approveWorld.gate.approve({
    planId: approvePlanResult.plan.planId, idempotencyKey: key('apr'),
  });
  assert.equal(blockedApprove.code, RELEASE_ERRORS.CONSENT_REVOKED);

  const expireWorld = installWorld({
    rule: releaseRule({ approvalMode: 'standing', autoPublish: true }),
  });
  const expireInstall = await installRun(expireWorld, 'install', installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  const expirePlan = await releasePlan(expireWorld, { installChangeId: expireInstall.result.changeId });
  assert.equal(expirePlan.ok, true, expirePlan.code);
  expireWorld.advance(24 * 60 * 60 * 1000 + 60 * 1000);
  const expiredPublish = await publishPlan(expireWorld, expirePlan.plan.planId, null);
  assert.equal(expiredPublish.code, RELEASE_ERRORS.CONSENT_EXPIRED);
  assert.equal(await expireWorld.gate.currentRelease(), null);
});

await test('executor separation: publish/rollback от actor с actorId approver — ACTOR_FORBIDDEN', async () => {
  const world = makeWorld();
  world.as(STRUCTURE);
  const planned = await world.gate.plan({ artifactSha256: artifactSha256(ARTIFACT) });
  assert.equal(planned.ok, true, planned.code);
  world.as(OWNER);
  const approved = await world.gate.approve({
    planId: planned.plan.planId,
    idempotencyKey: key('apr-exec'),
  });
  assert.equal(approved.ok, true, approved.code);
  world.as({ ...STRUCTURE, actorId: OWNER.actorId });
  const publishDenied = await world.gate.publish({
    planId: planned.plan.planId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('pub-exec'),
  });
  assert.equal(publishDenied.ok, false);
  assert.equal(publishDenied.code, RELEASE_ERRORS.ACTOR_FORBIDDEN);
  assert.equal(await world.gate.currentRelease(), null);
  assert.equal(world.commits.length, 0, 'publish не дошёл до commit');
  assert.equal(world.gate.getApproval(approved.approval.approvalId).status, 'approved',
    'approval не израсходован');

  const rollbackWorld = installWorld();
  const v1 = await installRun(rollbackWorld, 'install', installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  await releaseFlow(rollbackWorld, { request: { installChangeId: v1.result.changeId } });
  rollbackWorld.rule = releaseRule({ scope: { version: NEXT_VERSION } });
  const v2 = await installRun(rollbackWorld, 'update', updateRequest());
  await releaseFlow(rollbackWorld, {
    request: { installChangeId: v2.result.changeId, artifactSha256: artifactSha256(ARTIFACT_TWO) },
  });
  rollbackWorld.rule = releaseRule({ scope: { version: VERSION } });
  rollbackWorld.as(STRUCTURE);
  const rollbackPlanned = await rollbackWorld.gate.plan({ kind: 'rollback' });
  assert.equal(rollbackPlanned.ok, true, rollbackPlanned.code);
  rollbackWorld.as(OWNER);
  const rollbackApproved = await rollbackWorld.gate.approve({
    planId: rollbackPlanned.plan.planId,
    idempotencyKey: key('rb-apr-exec'),
  });
  assert.equal(rollbackApproved.ok, true, rollbackApproved.code);
  const commitsBefore = rollbackWorld.commits.length;
  const recordsBefore = JSON.parse(JSON.stringify(rollbackWorld.records));
  rollbackWorld.as({ ...HOST, actorId: OWNER.actorId });
  const rollbackDenied = await rollbackWorld.gate.rollback({
    planId: rollbackPlanned.plan.planId,
    approvalId: rollbackApproved.approval.approvalId,
    idempotencyKey: key('rb-exec'),
  });
  assert.equal(rollbackDenied.ok, false);
  assert.equal(rollbackDenied.code, RELEASE_ERRORS.ACTOR_FORBIDDEN);
  assert.equal(rollbackWorld.commits.length, commitsBefore, 'rollback не дошёл до commit');
  assert.deepEqual(rollbackWorld.records, recordsBefore);
  assert.equal(rollbackWorld.gate.getApproval(rollbackApproved.approval.approvalId).status, 'approved');
});

await test('consent-sha: мутация non-status поля consent после approve — CONSENT_MISMATCH без публикации', async () => {
  const world = installWorld();
  const installed = await installRun(world, 'install', installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  const planned = await releasePlan(world, { installChangeId: installed.result.changeId });
  assert.equal(planned.ok, true, planned.code);
  const approved = await approvePlan(world, planned.plan.planId);
  assert.equal(approved.ok, true, approved.code);
  world.consents[0].reason = 'mutated non-status field after approval';
  const denied = await publishPlan(world, planned.plan.planId, approved.approval.approvalId);
  assert.equal(denied.ok, false);
  assert.equal(denied.code, RELEASE_ERRORS.CONSENT_MISMATCH);
  assert.equal(await world.gate.currentRelease(), null);
  assert.equal(world.commits.length, 0, 'подменённый consent не публикует релиз');
  assert.equal(world.gate.getApproval(approved.approval.approvalId).status, 'approved');
});

await test('rollback/upgrade: 0777 lifecycle, overrides/consent/audit сохранены, без частичной публикации', async () => {
  const world = installWorld();
  const v1 = await installRun(world, 'install', installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  assert.equal(v1.result.ok, true);
  const v1Record = v1.result.record;
  const release1 = await releaseFlow(world, { request: { installChangeId: v1.result.changeId } });
  assert.equal(release1.published.version, VERSION);
  const release1Id = release1.published.releaseId;

  world.rule = releaseRule({ scope: { version: NEXT_VERSION } });
  const v2 = await installRun(world, 'update', updateRequest());
  assert.equal(v2.result.ok, true, v2.result.code);
  const v2Record = v2.result.record;
  assert.equal(v2Record.version, NEXT_VERSION);
  assert.equal(v2Record.overrides.nodes.analyst.prompt, OVERRIDE_PROMPT);
  const release2 = await releaseFlow(world, {
    request: { installChangeId: v2.result.changeId, artifactSha256: artifactSha256(ARTIFACT_TWO) },
  });
  assert.equal(release2.published.version, NEXT_VERSION);
  assert.equal(release2.published.installChangeId, v2.result.changeId);
  assert.equal(world.commits.length, 2);

  const consentBefore = JSON.stringify(world.consents);
  const auditBefore = world.gate.auditEntries();

  world.rule = releaseRule({ scope: { version: VERSION } });
  world.as(STRUCTURE);
  const rollbackPlanned = await world.gate.plan({ kind: 'rollback' });
  assert.equal(rollbackPlanned.ok, true, rollbackPlanned.code);
  assert.equal(rollbackPlanned.plan.version, VERSION);
  assert.equal(rollbackPlanned.plan.target.releaseId, release1Id);
  assert.equal(rollbackPlanned.plan.installedRecord, null);
  assert.match(rollbackPlanned.plan.installRollbackPlanId, /^ipl-[a-f0-9]{16}$/u,
    '0777 rollback plan создан на этапе plan');
  const rollbackApproved = await approvePlan(world, rollbackPlanned.plan.planId);
  assert.equal(rollbackApproved.ok, true, rollbackApproved.code);
  assert.match(rollbackApproved.approval.installRollbackApprovalId, /^iap-[a-f0-9]{16}$/u,
    'owner approval создаёт и approval 0777 rollback');
  const installApprovalId = rollbackApproved.approval.installRollbackApprovalId;
  assert.equal(world.install.getApproval(installApprovalId).status, 'approved');
  assert.equal(
    world.install.getApproval(installApprovalId).planId,
    rollbackPlanned.plan.installRollbackPlanId,
  );

  const tooEarly = await publishPlan(world, rollbackPlanned.plan.planId, rollbackApproved.approval.approvalId);
  // publish — не rollback; метод publish отклоняет план rollback.
  assert.equal(tooEarly.code, RELEASE_ERRORS.REQUEST_INVALID);
  assert.deepEqual(world.records, [v2Record]);

  // rollback исполняет host (plan requested structure, approval owner): 0777
  // требует, чтобы requester/approver/executor были разными.
  world.as(HOST);
  const rolledBack = await world.gate.rollback({
    planId: rollbackPlanned.plan.planId,
    approvalId: rollbackApproved.approval.approvalId,
    idempotencyKey: 'rollback-1',
  });
  assert.equal(rolledBack.ok, true, rolledBack.code);
  assert.equal(rolledBack.rolledBack, true);
  assert.equal(rolledBack.version, VERSION);
  assert.equal(rolledBack.previousVersion, NEXT_VERSION);
  assert.equal(rolledBack.artifactSha256, artifactSha256(ARTIFACT));
  assert.deepEqual(rolledBack.record, v1Record);
  assert.equal(rolledBack.record.overrides.nodes.analyst.prompt, OVERRIDE_PROMPT);
  assert.deepEqual(world.records, [v1Record], '0777 rollback вернул previous record');
  const installChanges = world.install.changes();
  assert.equal(
    installChanges.find((change) => change.changeId === v2.result.changeId).status,
    'rolled-back',
  );
  const appliedRollback = installChanges.find((change) => change.rollbackOf === v2.result.changeId);
  assert.ok(appliedRollback, '0777 rollback change записан');
  assert.equal(appliedRollback.status, 'applied');
  assert.deepEqual(appliedRollback.next, v1Record);
  assert.equal((await world.gate.currentRelease()).releaseId, release1Id);
  assert.equal(JSON.stringify(world.consents), consentBefore, 'consent не откатывается/не мутирует');
  const auditAfter = world.gate.auditEntries();
  assert.ok(auditAfter.length > auditBefore.length);
  for (const entry of auditBefore) {
    assert.ok(auditAfter.some((item) => JSON.stringify(item) === JSON.stringify(entry)), 'прежний audit сохраняется');
  }
  assert.equal(world.commits.length, 3);
  const rollbackAudit = auditAfter.find((entry) => entry.phase === 'rollback' && entry.result === 'ok');
  assert.equal(rollbackAudit.version, VERSION);
  assert.equal(rollbackAudit.previousVersion, NEXT_VERSION);
  assert.equal(rollbackAudit.rolledBack, true);
  assert.ok(rollbackAudit.targetReleaseSha256);

  world.as(HOST);
  const replay = await world.gate.rollback({
    planId: rollbackPlanned.plan.planId,
    approvalId: rollbackApproved.approval.approvalId,
    idempotencyKey: 'rollback-1',
  });
  assert.equal(replay.replayed, true);
  assert.equal(replay.releaseId, release1Id);
  assert.equal(world.commits.length, 3);

  const noTarget = await world.gate.plan({ kind: 'rollback' });
  assert.equal(noTarget.ok, false);
  assert.equal(noTarget.code, RELEASE_ERRORS.ROLLBACK_TARGET_MISSING);
});

await test('rollback: отзыв consent сохраняется (не откатывается), target conflict отклоняется', async () => {
  const world = installWorld();
  const v1 = await installRun(world, 'install', installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  await releaseFlow(world, { request: { installChangeId: v1.result.changeId } });
  world.rule = releaseRule({ scope: { version: NEXT_VERSION } });
  const v2 = await installRun(world, 'update', updateRequest());
  const release2 = await releaseFlow(world, {
    request: { installChangeId: v2.result.changeId, artifactSha256: artifactSha256(ARTIFACT_TWO) },
  });

  world.rule = releaseRule({ scope: { version: NEXT_VERSION } });
  world.as(STRUCTURE);
  const conflictPlan = await world.gate.plan({ kind: 'rollback', toReleaseId: release2.published.releaseId });
  assert.equal(conflictPlan.ok, false);
  assert.equal(conflictPlan.code, RELEASE_ERRORS.ROLLBACK_CONFLICT);

  world.rule = releaseRule({ scope: { version: VERSION } });
  world.as(STRUCTURE);
  const planned = await world.gate.plan({ kind: 'rollback' });
  assert.equal(planned.ok, true, planned.code);
  const approved = await approvePlan(world, planned.plan.planId);
  world.consents[0].status = 'revoked';
  world.as(HOST);
  const denied = await world.gate.rollback({
    planId: planned.plan.planId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: 'rollback-consent',
  });
  assert.equal(denied.code, RELEASE_ERRORS.CONSENT_REVOKED);
  assert.equal((await world.gate.currentRelease()).version, NEXT_VERSION);
  assert.equal(world.consents[0].status, 'revoked');
  assert.deepEqual(world.records, [v2.result.record], 'отказ не откатывает installed record частично');
  assert.equal(
    world.install.changes().some((change) => change.operation === 'rollback'),
    false,
  );
});

await test('rollback: сбой 0777 rollback после commit компенсирует release, частичного состояния нет', async () => {
  const world = installWorld();
  const v1 = await installRun(world, 'install', installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  await releaseFlow(world, { request: { installChangeId: v1.result.changeId } });
  world.rule = releaseRule({ scope: { version: NEXT_VERSION } });
  const v2 = await installRun(world, 'update', updateRequest());
  await releaseFlow(world, {
    request: { installChangeId: v2.result.changeId, artifactSha256: artifactSha256(ARTIFACT_TWO) },
  });
  world.rule = releaseRule({ scope: { version: VERSION } });
  world.as(STRUCTURE);
  const planned = await world.gate.plan({ kind: 'rollback' });
  assert.equal(planned.ok, true, planned.code);
  const approved = await approvePlan(world, planned.plan.planId);
  assert.equal(approved.ok, true, approved.code);

  let revokedInCommit = false;
  world.commitGate = (meta, currentWorld) => {
    if (meta.operation === 'rollback' && !revokedInCommit) {
      revokedInCommit = true;
      currentWorld.consents[1].status = 'revoked';
    }
    return true;
  };
  world.as(HOST);
  const denied = await world.gate.rollback({
    planId: planned.plan.planId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: 'rollback-compensate',
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, RELEASE_ERRORS.CONSENT_REVOKED);
  assert.equal(denied.compensated, true);
  assert.equal(world.consents[1].status, 'revoked');
  assert.equal((await world.gate.currentRelease()).version, NEXT_VERSION);
  assert.deepEqual(world.records, [v2.result.record], 'installed record не изменён');
  assert.equal(world.commits.filter((meta) => meta.operation === 'rollback').length, 1);
  assert.equal(world.commits.filter((meta) => meta.operation === 'rollback-compensate').length, 1);
  const deniedAudit = world.gate.auditEntries().find(
    (entry) => entry.phase === 'rollback' && entry.result === 'denied',
  );
  assert.equal(deniedAudit.code, RELEASE_ERRORS.CONSENT_REVOKED);
});

await test('standing rollback: standing release не заменяет owner approval 0777 rollback', async () => {
  const standingRule = (version) => releaseRule({
    approvalMode: 'standing', autoPublish: true, scope: { version },
  });
  const world = installWorld({ rule: standingRule(VERSION) });
  const v1 = await installRun(world, 'install', installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  await releaseFlow(world, { request: { installChangeId: v1.result.changeId } });
  world.rule = standingRule(NEXT_VERSION);
  const v2 = await installRun(world, 'update', updateRequest());
  await releaseFlow(world, {
    request: { installChangeId: v2.result.changeId, artifactSha256: artifactSha256(ARTIFACT_TWO) },
  });
  world.rule = standingRule(VERSION);
  world.as(STRUCTURE);
  const planned = await world.gate.plan({ kind: 'rollback' });
  assert.equal(planned.ok, true, planned.code);
  assert.match(planned.plan.installRollbackPlanId, /^ipl-[a-f0-9]{16}$/u);

  world.as(HOST);
  const missingApproval = await world.gate.rollback({
    planId: planned.plan.planId,
    idempotencyKey: 'standing-no-install-approval',
  });
  assert.equal(missingApproval.code, RELEASE_ERRORS.INSTALL_APPROVAL_REQUIRED);
  assert.equal((await world.gate.currentRelease()).version, NEXT_VERSION);
  assert.deepEqual(world.records, [v2.result.record]);

  world.as(OWNER);
  const installApproved = await world.install.approve({
    planId: planned.plan.installRollbackPlanId,
    idempotencyKey: key('iapr'),
  });
  assert.equal(installApproved.ok, true, installApproved.code);
  world.as(HOST);
  const rolledBack = await world.gate.rollback({
    planId: planned.plan.planId,
    installApprovalId: installApproved.approval.approvalId,
    idempotencyKey: 'standing-rollback',
  });
  assert.equal(rolledBack.ok, true, rolledBack.code);
  assert.equal(rolledBack.version, VERSION);
  assert.deepEqual(rolledBack.record, v1.result.record);
  assert.deepEqual(world.records, [v1.result.record]);
});

await test('guard 0778: rollback с restorePath проверяет write-guard, отказ не коммитит', async () => {
  const world = makeWorld();
  await releaseFlow(world);
  world.rule = releaseRule({ scope: { version: NEXT_VERSION } });
  await releaseFlow(world, { request: { artifactSha256: artifactSha256(ARTIFACT_TWO) } });
  assert.equal((await world.gate.currentRelease()).version, NEXT_VERSION);

  world.rule = releaseRule({ scope: { version: VERSION } });
  world.getGuardContext = () => guardContextFor(world, 'curator');
  world.as(STRUCTURE);
  const planned = await world.gate.plan({ kind: 'rollback', restorePath: 'skills/generated/SKILL.md' });
  assert.equal(planned.ok, true, planned.code);
  assert.equal(planned.plan.restorePath, 'skills/generated/SKILL.md');
  const approved = await approvePlan(world, planned.plan.planId);
  assert.equal(approved.ok, true, approved.code);

  world.getGuardContext = () => guardContextFor(world, 'analyst');
  world.as(STRUCTURE);
  const analystDenied = await world.gate.rollback({
    planId: planned.plan.planId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: 'guard-analyst',
  });
  assert.equal(analystDenied.ok, false);
  assert.ok(['read-only-role', 'write-forbidden', 'capability-required'].includes(analystDenied.code), analystDenied.code);
  assert.equal((await world.gate.currentRelease()).version, NEXT_VERSION);
  assert.equal(world.commits.length, 2);

  world.getGuardContext = () => guardContextFor(world, 'curator');
  world.as(STRUCTURE);
  const allowed = await world.gate.rollback({
    planId: planned.plan.planId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: 'guard-curator',
  });
  assert.equal(allowed.ok, true, allowed.code);
  assert.equal((await world.gate.currentRelease()).version, VERSION);

  // structure/** запрещён даже куратору; план остаётся неизменным, проверка на выполнении.
  world.rule = releaseRule({ scope: { version: NEXT_VERSION } });
  await releaseFlow(world, { request: { artifactSha256: artifactSha256(ARTIFACT_TWO) } });
  world.rule = releaseRule({ scope: { version: VERSION } });
  world.as(STRUCTURE);
  const structurePlan = await world.gate.plan({ kind: 'rollback', restorePath: 'structure/graph.json' });
  assert.equal(structurePlan.ok, true, structurePlan.code);
  const structureApproved = await approvePlan(world, structurePlan.plan.planId);
  world.getGuardContext = () => guardContextFor(world, 'curator');
  world.as(STRUCTURE);
  const structureDenied = await world.gate.rollback({
    planId: structurePlan.plan.planId,
    approvalId: structureApproved.approval.approvalId,
    idempotencyKey: 'guard-structure',
  });
  assert.equal(structureDenied.code, 'edit-structure-forbidden');
  assert.equal((await world.gate.currentRelease()).version, NEXT_VERSION);

  const noCtxWorld = makeWorld();
  await releaseFlow(noCtxWorld);
  noCtxWorld.rule = releaseRule({ scope: { version: NEXT_VERSION } });
  await releaseFlow(noCtxWorld, { request: { artifactSha256: artifactSha256(ARTIFACT_TWO) } });
  noCtxWorld.rule = releaseRule({ scope: { version: VERSION } });
  noCtxWorld.as(STRUCTURE);
  const noCtxPlan = await noCtxWorld.gate.plan({ kind: 'rollback', restorePath: 'skills/generated/SKILL.md' });
  assert.equal(noCtxPlan.ok, true, noCtxPlan.code);
  const noCtxApproved = await approvePlan(noCtxWorld, noCtxPlan.plan.planId);
  noCtxWorld.as(STRUCTURE);
  const noCtxDenied = await noCtxWorld.gate.rollback({
    planId: noCtxPlan.plan.planId,
    approvalId: noCtxApproved.approval.approvalId,
    idempotencyKey: 'guard-none',
  });
  assert.equal(noCtxDenied.code, RELEASE_ERRORS.GUARD_CONTEXT_REQUIRED);
  assert.equal((await noCtxWorld.gate.currentRelease()).version, NEXT_VERSION);
});

/* ------------------------------------------------------------------ */
/* 7. Audit: whitelist, PII, retention, copies, temp JSONL             */
/* ------------------------------------------------------------------ */

await test('audit: whitelist без prompt/raw/credentials, retention, копии и temp JSONL', async () => {
  const world = installWorld();
  const installed = await installRun(world, 'install', installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  world.as(STRUCTURE);
  const planned = await world.gate.plan({
    artifactSha256: artifactSha256(ARTIFACT),
    installChangeId: installed.result.changeId,
    prompt: LEAK,
    rawSessions: [LEAK],
    credentials: { token: LEAK },
    actorContext: { sessionId: LEAK, resolvedBy: 'host' },
    approval: { approved: true },
  });
  assert.equal(planned.ok, true, planned.code);
  const approved = await approvePlan(world, planned.plan.planId, {
    prompt: LEAK, raw: LEAK, credentials: LEAK,
  });
  const published = await publishPlan(world, planned.plan.planId, approved.approval.approvalId, {
    prompt: LEAK, raw: [LEAK],
  });
  assert.equal(published.ok, true, published.code);

  const allowed = auditKeysAllowed();
  const entries = world.gate.auditEntries();
  assert.ok(entries.length >= 3);
  for (const entry of entries) {
    for (const keyName of Object.keys(entry)) {
      assert.equal(allowed.has(keyName), true, 'лишнее поле audit: ' + keyName);
    }
    const text = JSON.stringify(entry);
    assert.equal(text.includes(LEAK), false, 'PII/prompt/raw/credentials не должны попасть в audit');
    assert.equal(text.includes(OVERRIDE_PROMPT), false, 'prompt override не должен попасть в audit');
    assert.equal(/"(prompt|rawSessions|credentials|overrides|sessions)"/u.test(text), false);
  }
  const releaseAudit = entries.find((entry) => entry.phase === 'release' && entry.result === 'ok');
  assert.equal(releaseAudit.recordSha256, sha256Hex(canonicalJson(installed.result.record)));
  assert.equal(releaseAudit.artifactSha256, artifactSha256(ARTIFACT));
  assert.ok(releaseAudit.actorContext && releaseAudit.actorContext.resolvedBy === 'host');
  const planAudit = entries.find((entry) => entry.phase === 'plan' && entry.result === 'ok');
  assert.ok(planAudit.checkNames.length >= 5);

  const copies = world.gate.auditEntries();
  copies[0].result = 'mutated';
  assert.notEqual(world.gate.auditEntries()[0].result, 'mutated');

  const small = createReleaseAuditLog({ limit: 3 });
  for (let index = 0; index < 6; index += 1) {
    small.write({ phase: 'x' + index, result: 'ok', version: VERSION, prompt: LEAK });
  }
  assert.equal(small.length(), 3);
  assert.equal(small.entries().some((entry) => 'prompt' in entry), false);
  assert.equal(small.entries()[0].phase, 'x3');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0780-worker-'));
  try {
    const file = path.join(dir, 'release-audit.jsonl');
    fs.writeFileSync(file, entries.map((entry) => JSON.stringify(entry)).join('\n') + '\n', 'utf8');
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(lines.length, entries.length);
    assert.equal(fs.readFileSync(file, 'utf8').includes(LEAK), false);
    assert.equal(lines.every((entry) => allowed.has('phase') && entry.phase), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* Итог                                                                 */
/* ------------------------------------------------------------------ */

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('NODE RELEASE GATE TEST FAILED: ' + (total - failures.length) + '/' + total);
  process.exit(1);
}
console.log('NODE RELEASE GATE TEST OK: ' + passed + '/' + total);
process.exit(0);
