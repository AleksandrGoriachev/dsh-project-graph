/**
 * Задание 0777: generic install standard, library/installed-record lifecycle
 * и additive folder/uid для source=library/manual (Structure 1.1.0).
 *
 * Тест изолирован: фикстуры и host-состояние в памяти, временный каталог
 * только os.tmpdir() (удаляется), сеть и живой store не используются.
 * Проверяются:
 * - installed-record 1.1.0 additive: folder/uid необязательны для library/manual
 *   и обязательны для exchange/package; абсолютные пути/пустой uid отклоняются;
 * - install/update/remove/rollback-installed-record, install-card/install-note
 *   с installNoteId, artifact/template/contract hashes, baseline.sha256,
 *   overrides + provenance, workspaceRequirements/needs-peer, doctor, consentId;
 * - update сохраняет overrides/provenance и пересчитывает installNoteId;
 * - host consent/actorContext и owner approval не обходятся; actor separation,
 *   TTL, consent recheck, idempotency, approval-used/stale, downgrade;
 * - collision/ownership/class confusion, duplicate uid, folder collision,
 *   path normalization, override drift, atomic commit и rollback/restore;
 * - host-side лимиты объёма/частоты inventory/библиотечного списка (request
 *   limits игнорируются) без частичной выдачи и без утечки prompt;
 * - audit whitelist, отсутствие prompt/absolute path/credentials, compat 1.0.0.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateSchemaValue, packageContentSha256 } from '../tools/contract-gate.mjs';
import {
  artifactSha256,
  baselineSha256,
  buildNodeInventory,
  canonicalJson,
  nodeRefFromNode,
  sha256Hex,
  templateSha256,
} from '../lib/node-inventory.js';
import { NODE_CLASSES } from '../lib/node-classes.js';
import {
  INSTALL_ERRORS,
  analyzeInstalledRecord,
  buildInstallNote,
  compareSemver,
  contractSha256,
  createNodeInstallService,
  effectiveNodeConfigs,
  installNoteIdOf,
  normalizeFolder,
  normalizeUid,
  validateInstalledRecord,
} from '../lib/node-install.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const PACKAGE = path.join(ROOT, 'contracts', 'structure-integration');
const ARCHIVE = path.join(ROOT, 'contracts', 'archive', 'structure-integration-1.0.0');
const WORKSPACE = 'example-workspace';
const OTHER_WORKSPACE = 'other-workspace';
const DEPARTMENT = 'example-department';
const OTHER_DEPARTMENT = 'other-department';
const VERSION = ['1', '2', '0'].join('.');
const NEXT_VERSION = ['1', '3', '0'].join('.');
const CONTRACT_RELEASE = ['1', '1', '0'].join('.');
const NOW = '2026-12-23T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const PROMPT = 'Analyze the workspace read-only.';
const TEMPLATE = {
  nodes: [
    {
      id: 'orchestrator',
      classId: 'coordinator',
      role: 'coordinator',
      prompt: 'Coordinate the department and delegate analysis.',
      model: 'deepseek-v4.1-flash',
      provider: 'deepseek',
      agentPreset: 'standard',
    },
    {
      id: 'analyst',
      classId: 'analyst',
      role: 'analyst',
      prompt: PROMPT,
      model: 'deepseek-v4.1-flash',
      provider: 'deepseek',
      agentPreset: 'readOnly',
    },
  ],
  edges: [],
};
const ARTIFACT = Buffer.from('artifact-bytes', 'utf8');
const ARTIFACT_TWO = Buffer.from('artifact-bytes-v2', 'utf8');
const CATALOG = [{ id: 'deepseek', models: ['deepseek-v4.1-flash'] }];
const REQUIREMENTS = {
  curator: { required: true, peer: true, autoCreate: false },
  skillCritic: { external: true, autoCreate: false },
  auditor: { external: true, autoCreate: false },
};
const FULL_PEERS = { curator: true, skillCritic: true, auditor: true };
const FT = { actorId: 'ft-proposer', kind: 'ft', sessionId: 'ft-session', resolvedBy: 'host' };
const OWNER = { actorId: 'owner-1', kind: 'owner', sessionId: 'owner-session', resolvedBy: 'host' };
const STRUCTURE = { actorId: 'structure-1', kind: 'structure', sessionId: 'structure-session', resolvedBy: 'host' };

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

let keySeq = 0;
function key(prefix = 'idem') {
  keySeq += 1;
  return prefix + '-' + keySeq;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function schemaErrors(schemaName, value) {
  const schema = readJson(path.join(PACKAGE, 'schemas', schemaName));
  return validateSchemaValue(schema, value);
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
    requires: { 'dsh-project-graph': '>=' + CONTRACT_RELEASE + ' <2.0.0', dsh: '>=0.2.2-rc.5 <0.4.0' },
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
    by: 'owner-1',
    expiresAt: '2026-12-24T10:00:00.000Z',
    reason: 'install consent',
    idempotencyKey: 'consent-idem-1',
    ...rest,
  };
}

function makeWorld(options = {}) {
  const world = {
    now: NOW_MS,
    records: options.records ? [...options.records] : [],
    library: options.library || [department()],
    consents: options.consents || [consent()],
    catalog: options.catalog || CATALOG,
    peers: options.peers || { ...FULL_PEERS },
    actor: options.actor || FT,
  };
  world.as = (actor) => { world.actor = actor; };
  world.advance = (ms) => { world.now += ms; };
  world.service = createNodeInstallService({
    now: () => world.now,
    installedRecords: world.records,
    library: () => world.library,
    catalog: () => world.catalog,
    consents: () => world.consents,
    resolveActor: () => world.actor,
    getWorkspacePeers: () => world.peers,
    limits: options.limits,
    rate: options.rate,
    audit: options.audit,
    commitInstalledRecord: options.commitInstalledRecord
      ? (meta) => options.commitInstalledRecord(meta, world)
      : undefined,
  });
  return world;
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

function removeRequest(overrides = {}) {
  return { operation: 'remove', workspace: WORKSPACE, uid: 'inst-1', ...overrides };
}

function rollbackRequest(changeId, overrides = {}) {
  return { operation: 'rollback', workspace: WORKSPACE, changeId, ...overrides };
}

async function prepare(world, request) {
  world.as(FT);
  const planned = await world.service.plan(request);
  assert.equal(planned.ok, true, 'plan ожидался успешным: ' + planned.code + ' ' + JSON.stringify(planned.errors || ''));
  world.as(OWNER);
  const approved = await world.service.approve({
    planId: planned.plan.planId,
    idempotencyKey: key('apr'),
  });
  assert.equal(approved.ok, true, 'approve ожидался успешным: ' + approved.code);
  return { plan: planned.plan, approval: approved.approval };
}

async function apply(world, method, prepared, extra = {}) {
  world.as(STRUCTURE);
  return world.service[method]({
    planId: prepared.plan.planId,
    approvalId: prepared.approval.approvalId,
    idempotencyKey: key('exec'),
    ...extra,
  });
}

async function installFlow(world, request = installRequest()) {
  const prepared = await prepare(world, request);
  const result = await apply(world, 'install', prepared);
  return { ...prepared, result };
}

function flattenLibrary(departments) {
  const out = [];
  for (const item of departments) {
    for (const node of item.template.nodes) {
      out.push({
        departmentId: item.departmentId,
        departmentVersion: item.departmentVersion,
        nodeId: node.id,
        id: node.id,
        classId: node.classId,
        role: node.role,
        prompt: node.prompt,
        model: node.model,
        ...(node.provider ? { provider: node.provider } : {}),
        agentPreset: node.agentPreset,
        template: item.template,
        templateSha256: templateSha256(item.template),
        artifactSha256: artifactSha256(item.artifact),
        artifact: item.artifact,
      });
    }
  }
  return out;
}

function codes(result) {
  return (result.problems || []).map((problem) => problem.code);
}

/* ------------------------------------------------------------------ */
/* 1. Контрактная additive-правка и mustPass/mustFail                  */
/* ------------------------------------------------------------------ */

await test('installed-record 1.1.0: folder/uid additive для library/manual, обязательны для exchange/package', () => {
  const schema = readJson(path.join(PACKAGE, 'schemas', 'installed-record.schema.json'));
  assert.equal(schema.required.includes('folder'), false, 'folder не должен быть безусловно обязательным');
  assert.equal(schema.required.includes('uid'), false, 'uid не должен быть безусловно обязательным');
  assert.deepEqual(schema.if.required, ['source']);
  assert.deepEqual(schema.if.properties.source.enum, ['exchange', 'package']);
  assert.deepEqual(schema.then.required, ['folder', 'uid']);
  assert.equal(schema.properties.folder.pattern, '^(?![A-Za-z]:)(?!/).+$');

  const manifest = readJson(path.join(PACKAGE, 'manifest.json'));
  assert.equal(manifest.version, CONTRACT_RELEASE);
  assert.equal(manifest.apiVersion, 'v1');
  assert.equal(manifest.structureContract, 1);
  assert.equal(manifest.compatibility.minReader, CONTRACT_RELEASE);
  assert.equal(manifest.sha256, packageContentSha256(PACKAGE), 'manifest.sha256 не совпадает с содержимым');
  for (const relative of [
    'fixtures/mustPass/installed-record-library-omits-folder-uid.json',
    'fixtures/mustPass/installed-record-manual-omits-folder-uid.json',
    'fixtures/mustPass/installed-record-exchange-with-folder-uid.json',
    'fixtures/mustFail/installed-record-exchange-missing-folder.json',
    'fixtures/mustFail/installed-record-package-missing-uid.json',
    'fixtures/mustFail/installed-record-manual-absolute-folder.json',
    'fixtures/mustFail/installed-record-library-empty-uid.json',
  ]) {
    assert.ok([...manifest.fixtures.mustPass, ...manifest.fixtures.mustFail].includes(relative), 'нет ' + relative);
  }

  for (const relative of manifest.fixtures.mustPass) {
    const fixture = readJson(path.join(PACKAGE, relative));
    if (fixture.schema !== 'schemas/installed-record.schema.json') continue;
    assert.deepEqual(validateSchemaValue(schema, fixture.value), [], relative);
  }
  for (const relative of manifest.fixtures.mustFail) {
    const fixture = readJson(path.join(PACKAGE, relative));
    if (fixture.schema !== 'schemas/installed-record.schema.json') continue;
    const errors = validateSchemaValue(schema, fixture.value);
    assert.ok(errors.some((error) => error.keyword === fixture.expect.keyword
      && error.path === fixture.expect.path), relative + ': ' + JSON.stringify(errors));
  }
  const archive = readJson(path.join(ARCHIVE, 'manifest.json'));
  assert.equal(archive.version, '1.0.0');
  assert.equal(archive.sha256, packageContentSha256(ARCHIVE), 'архив 1.0.0 изменён');
  for (const relative of archive.fixtures.mustFail) {
    const fixture = readJson(path.join(ARCHIVE, relative));
    if (fixture.schema !== 'schemas/installed-record.schema.json') continue;
    const errors = validateSchemaValue(schema, fixture.value);
    assert.ok(errors.length > 0, 'старый mustFail ' + relative + ' неожиданно прошёл');
  }
});

await test('folder/uid: нормализация путей, абсолютные пути и traversal запрещены', () => {
  assert.deepEqual(normalizeFolder('departments//example-department/./slot/'), {
    ok: true,
    folder: 'departments/example-department/slot',
  });
  const driveSlash = ['C:', 'Users', 'slot'].join('/');
  const driveBackslash = ['C:', 'Users', 'slot'].join('\\');
  for (const bad of ['/abs/slot', driveSlash, driveBackslash, '../escape', 'a/../../b', '~user/slot', 'a\\b', '', 'a/\u0000b']) {
    assert.equal(normalizeFolder(bad).ok, false, 'folder должен быть отклонён: ' + JSON.stringify(bad));
  }
  assert.equal(normalizeUid('inst:example-1').ok, true);
  assert.equal(normalizeUid('dept-example_0001').ok, true);
  for (const bad of ['', 'a/b', 'a\\b', '..', '.hidden', 'has space', 'a\u0000b', 'x'.repeat(200)]) {
    assert.equal(normalizeUid(bad).ok, false, 'uid должен быть отклонён: ' + JSON.stringify(bad));
  }
  assert.equal(compareSemver(NEXT_VERSION, VERSION) > 0, true);
  assert.equal(compareSemver(VERSION, VERSION), 0);
  assert.equal(compareSemver(VERSION + '-rc.1', VERSION) < 0, true);
  assert.equal(contractSha256('structure-integration', 1), sha256Hex(canonicalJson({
    contract: 'structure-integration', structureContract: 1,
  })));
});

/* ------------------------------------------------------------------ */
/* 2. Generic install standard: full flow                              */
/* ------------------------------------------------------------------ */

await test('install: plan -> approve -> install, card/note, hashes, baseline+overrides, provenance, nodeRef', async () => {
  const world = makeWorld();
  const flow = await installFlow(world, installRequest({
    overrides: { nodes: { analyst: { prompt: 'Local override prompt.' } } },
  }));
  const record = flow.result.record;
  assert.equal(flow.result.ok, true, 'install должен быть успешным');
  assert.equal(flow.result.committed, true);
  assert.equal(record.status, 'installed');
  assert.equal(record.needsPeer, false);
  assert.equal(record.source, 'library');
  assert.equal(record.folder, 'departments/example-department');
  assert.equal(record.uid, 'inst-1');
  assert.equal(record.contract, 'structure-integration');
  assert.equal(record.structureContract, 1);
  assert.equal(record.artifactSha256, artifactSha256(ARTIFACT));
  assert.equal(record.templateSha256, templateSha256(TEMPLATE));
  assert.equal(record.version, VERSION);
  assert.equal(record.plugin, DEPARTMENT);
  assert.equal(record.workspace, WORKSPACE);
  assert.deepEqual(schemaErrors('installed-record.schema.json', record), []);
  assert.equal(validateInstalledRecord(record).ok, true);

  const { sha256, ...baselineCore } = record.baseline;
  assert.equal(sha256, baselineSha256(baselineCore), 'baseline.sha256 не сходится');
  assert.equal(record.baseline.departmentId, DEPARTMENT);
  assert.equal(record.baseline.departmentVersion, VERSION);
  assert.equal(record.baseline.contractSha256, contractSha256('structure-integration', 1));
  assert.equal(record.baseline.templateSha256, templateSha256(TEMPLATE));
  assert.equal(record.baseline.artifactSha256, artifactSha256(ARTIFACT));
  assert.equal(record.baseline.source, 'library');
  assert.equal(record.baseline.nodes.find((node) => node.id === 'analyst').prompt, PROMPT);
  assert.equal(record.overrides.nodes.analyst.prompt, 'Local override prompt.');
  const provenance = record.overrides.provenance.nodes.analyst.prompt;
  assert.equal(provenance.source, 'local');
  assert.equal(provenance.sha256, sha256Hex(canonicalJson('Local override prompt.')));
  assert.equal(provenance.baselineSha256, record.baseline.sha256);
  assert.equal(provenance.at, NOW);
  assert.equal(provenance.actorId, FT.actorId);

  const effective = effectiveNodeConfigs(record.baseline.nodes, record.overrides);
  assert.equal(effective.find((node) => node.id === 'analyst').prompt, 'Local override prompt.');
  assert.equal(record.baseline.nodes.find((node) => node.id === 'analyst').prompt, PROMPT);

  const expectedNoteId = installNoteIdOf({
    departmentId: DEPARTMENT,
    departmentVersion: VERSION,
    artifactSha256: artifactSha256(ARTIFACT),
    structureContract: 1,
  });
  assert.equal(flow.plan.installNoteId, expectedNoteId);
  assert.equal(flow.result.installNoteId, expectedNoteId);
  assert.equal(flow.result.installNote.installNoteId, expectedNoteId);
  assert.deepEqual(schemaErrors('install-note.schema.json', flow.result.installNote), []);
  assert.deepEqual(schemaErrors('install-card.schema.json', flow.result.installCard), []);
  assert.equal(flow.result.installNote.folder, record.folder);
  assert.equal(flow.result.installNote.uid, record.uid);
  assert.equal(flow.result.installNote.consentId, 'consent-1');
  assert.equal(flow.result.installNote.workspaceRequirements.curator.peer, true);
  assert.equal(flow.result.installCard.artifactSha256, record.artifactSha256);

  const inventory = buildNodeInventory({
    workspace: WORKSPACE,
    generatedAt: NOW,
    library: flattenLibrary(world.library),
    installedRecords: [record],
    catalog: CATALOG,
  });
  const node = inventory.nodes.find((row) => row.nodeId === 'analyst' && row.departmentId === DEPARTMENT);
  assert.ok(node, 'установленный узел должен попасть в inventory');
  assert.equal(node.evaluable, true, 'узел должен быть evaluable: ' + node.skipReason);
  assert.equal(node.prompt, undefined);
  const ref = nodeRefFromNode(node);
  assert.equal(ref.folder, 'departments/example-department');
  assert.equal(ref.uid, 'inst-1');
  assert.equal(ref.model, 'deepseek-v4.1-flash');
  assert.equal(node.classIdDerived, 'analyst');

  assert.equal(world.records.length, 1);
  assert.equal(world.service.auditEntries().length > 0, true);
  assert.equal(world.service.changes().length, 1);
  assert.equal(world.service.changes()[0].operation, 'install');
  assert.equal(world.service.changes()[0].status, 'applied');
});

await test('folder/uid: library/manual могут не иметь, exchange/package обязаны; note только при наличии', async () => {
  const libWorld = makeWorld();
  const libFlow = await installFlow(libWorld, installRequest({ uid: undefined, folder: undefined }));
  assert.equal(libFlow.result.ok, true);
  assert.equal(libFlow.result.record.folder, undefined);
  assert.equal(libFlow.result.record.uid, undefined);
  assert.equal(libFlow.result.installNote, null, 'без folder/uid install-note не строится: schema требует оба поля');
  assert.deepEqual(schemaErrors('installed-record.schema.json', libFlow.result.record), []);
  assert.equal(typeof libFlow.plan.installNoteId, 'string');

  const manualWorld = makeWorld();
  const manualFlow = await installFlow(manualWorld, installRequest({
    source: 'manual', uid: undefined, folder: undefined,
  }));
  assert.equal(manualFlow.result.ok, true);
  assert.equal(manualFlow.result.record.source, 'manual');
  assert.equal(manualFlow.result.record.folder, undefined);
  assert.equal(manualFlow.result.record.uid, undefined);
  assert.deepEqual(schemaErrors('installed-record.schema.json', manualFlow.result.record), []);

  const failures = [
    [{ source: 'exchange', uid: 'inst-1', folder: undefined }, 'folder-required'],
    [{ source: 'exchange', uid: undefined, folder: 'departments/example-department' }, 'uid-required'],
    [{ source: 'package', uid: 'inst-1', folder: undefined }, 'folder-required'],
    [{ source: 'package', uid: undefined, folder: 'departments/example-department' }, 'uid-required'],
    [{ source: 'library', uid: 'inst-1', folder: '/abs/example-department' }, 'folder-invalid'],
    [{ source: 'library', uid: 'inst-1', folder: 'departments/../escape' }, 'folder-invalid'],
    [{ source: 'library', uid: 'inst-1', folder: 'a/../b' }, 'folder-invalid'],
    [{ source: 'library', uid: 'bad uid', folder: 'departments/example-department' }, 'uid-invalid'],
    [{ source: 'library', uid: 'bad/uid', folder: 'departments/example-department' }, 'uid-invalid'],
  ];
  for (const [overrides, expectedCode] of failures) {
    const world = makeWorld();
    world.as(FT);
    const planned = await world.service.plan(installRequest(overrides));
    assert.equal(planned.ok, false, JSON.stringify(overrides));
    assert.equal(planned.code, expectedCode, JSON.stringify(overrides));
  }

  const exchangeWorld = makeWorld();
  const exchangeFlow = await installFlow(exchangeWorld, installRequest({ source: 'exchange' }));
  assert.equal(exchangeFlow.result.ok, true);
  assert.deepEqual(schemaErrors('installed-record.schema.json', exchangeFlow.result.record), []);
  assert.equal(exchangeFlow.result.record.folder, 'departments/example-department');
  assert.equal(exchangeFlow.result.record.uid, 'inst-1');
});

await test('installNoteId: стабильная формула, пересчёт версии/артефакта, stale note отклоняется', async () => {
  const artifactA = artifactSha256(ARTIFACT);
  const artifactB = artifactSha256(ARTIFACT_TWO);
  const ids = [
    installNoteIdOf({ departmentId: DEPARTMENT, departmentVersion: VERSION, artifactSha256: artifactA, structureContract: 1 }),
    installNoteIdOf({ departmentId: DEPARTMENT, departmentVersion: VERSION, artifactSha256: artifactB, structureContract: 1 }),
    installNoteIdOf({ departmentId: DEPARTMENT, departmentVersion: NEXT_VERSION, artifactSha256: artifactA, structureContract: 1 }),
    installNoteIdOf({ departmentId: OTHER_DEPARTMENT, departmentVersion: VERSION, artifactSha256: artifactA, structureContract: 1 }),
  ];
  assert.equal(new Set(ids).size, 4, 'каждое поле identity/artifact должно менять installNoteId');
  assert.match(ids[0], /^[a-f0-9]{64}$/u);
  assert.equal(installNoteIdOf({
    departmentId: 'example-department',
    departmentVersion: VERSION,
    artifactSha256: '9859c5a1e1b1f730e98bbad88cc02e0fe9bbf13f4a4349caf90495add777ca0c',
    structureContract: 1,
  }), 'ae8fedcd0fa1e313770710fd9b74508dba0ca6a9e01b0fec8ac560e149b4bf6e');

  const staleNote = buildInstallNote({
    departmentId: DEPARTMENT,
    departmentVersion: NEXT_VERSION,
    pluginVersion: NEXT_VERSION,
    artifactSha256: artifactB,
    templateSha256: templateSha256(TEMPLATE),
    requires: department().requires,
    capabilities: department().capabilities,
    nodes: TEMPLATE.nodes,
    folder: 'departments/example-department',
    uid: 'inst-1',
    orchestrator: 'orchestrator',
    sessions: undefined,
    presets: undefined,
    guardedPaths: ['skills/**'],
    workspaceRequirements: REQUIREMENTS,
    consentId: 'consent-1',
  });
  const world = makeWorld();
  world.as(FT);
  const planned = await world.service.plan(installRequest({ installNote: staleNote }));
  assert.equal(planned.ok, false);
  assert.equal(planned.code, INSTALL_ERRORS.INSTALL_NOTE_INVALID);

  const tampered = buildInstallNote({
    departmentId: DEPARTMENT,
    departmentVersion: VERSION,
    pluginVersion: VERSION,
    artifactSha256: artifactA,
    templateSha256: templateSha256(TEMPLATE),
    requires: department().requires,
    capabilities: department().capabilities,
    nodes: TEMPLATE.nodes,
    folder: 'departments/example-department',
    uid: 'inst-1',
    orchestrator: 'orchestrator',
    presets: ['standard', 'readOnly'],
    guardedPaths: ['skills/**'],
    workspaceRequirements: REQUIREMENTS,
    consentId: 'consent-1',
  });
  tampered.installNoteId = 'f'.repeat(64);
  const worldTwo = makeWorld();
  worldTwo.as(FT);
  const plannedTwo = await worldTwo.service.plan(installRequest({ installNote: tampered }));
  assert.equal(plannedTwo.ok, false);
  assert.equal(plannedTwo.code, INSTALL_ERRORS.INSTALL_NOTE_INVALID);
});

/* ------------------------------------------------------------------ */
/* 3. Consent / actorContext / owner approval authority               */
/* ------------------------------------------------------------------ */

await test('consent не обходится: missing/expired/revoked/target/department/artifact mismatch', async () => {
  const cases = [
    { mutate: (world) => { world.consents.length = 0; }, request: installRequest({ consentId: undefined }), code: 'consent-required' },
    { mutate: (world) => { world.consents[0] = consent({ expiresAt: '2026-12-23T11:00:00.000Z' }); }, request: installRequest(), code: 'consent-expired' },
    { mutate: (world) => { world.consents[0] = consent({ status: 'revoked' }); }, request: installRequest(), code: 'consent-revoked' },
    { mutate: (world) => { world.consents[0] = consent({ targets: [{ workspace: OTHER_WORKSPACE, departmentId: DEPARTMENT }] }); }, request: installRequest(), code: 'target-not-allowed' },
    { mutate: (world) => { world.consents[0] = consent({ departmentId: OTHER_DEPARTMENT }); }, request: installRequest(), code: 'consent-mismatch' },
    { mutate: (world) => { world.consents[0] = consent({ artifact: ARTIFACT_TWO }); }, request: installRequest(), code: 'consent-mismatch' },
    { mutate: (world) => { world.consents[0] = consent({ artifactSha256: 'a'.repeat(64) }); }, request: installRequest(), code: 'consent-mismatch' },
    { mutate: (world) => { world.consents[0] = consent({ pluginVersion: NEXT_VERSION }); }, request: installRequest(), code: 'consent-mismatch' },
    { mutate: () => {}, request: installRequest({ consentId: 'foreign-consent' }), code: 'consent-required' },
  ];
  for (const item of cases) {
    const world = makeWorld();
    item.mutate(world);
    world.as(FT);
    const planned = await world.service.plan(item.request);
    assert.equal(planned.ok, false);
    assert.equal(planned.code, item.code, JSON.stringify(item.request));
    assert.equal(world.records.length, 0, 'отказ plan не должен писать record');
  }
});

await test('owner approval: actor separation, ttl, approval-used/stale, consent recheck, idempotent replay', async () => {
  const world = makeWorld();
  world.as(FT);
  const planA = await world.service.plan(installRequest());
  assert.equal(planA.ok, true);
  world.as(FT);
  const planB = await world.service.plan(installRequest({ overrides: { nodes: { analyst: { prompt: 'Другой план.' } } } }));
  assert.equal(planB.ok, true);
  assert.equal((await world.service.approve({ planId: planA.plan.planId, idempotencyKey: key('bad-ft') })).code, 'actor-forbidden');
  world.as({ ...OWNER, actorId: 'ft-proposer' });
  assert.equal((await world.service.approve({ planId: planA.plan.planId, idempotencyKey: key('bad-same') })).code, 'actor-forbidden');
  world.as(OWNER);
  const approved = await world.service.approve({ planId: planA.plan.planId, idempotencyKey: key('approve') });
  assert.equal(approved.ok, true);
  const approvalId = approved.approval.approvalId;
  assert.equal(approved.approval.approvedBy.resolvedBy, 'host');
  assert.equal(approved.approval.planSha256, planA.plan.planSha256);
  assert.ok(Date.parse(approved.approval.expiresAt) > world.now);

  world.as(FT);
  assert.equal((await world.service.install({
    planId: planA.plan.planId, approvalId, idempotencyKey: key('ft-exec'),
  })).code, 'actor-forbidden');
  world.as(OWNER);
  assert.equal((await world.service.install({
    planId: planA.plan.planId, approvalId, idempotencyKey: key('owner-exec'),
  })).code, 'actor-forbidden');
  world.as(STRUCTURE);
  assert.equal((await world.service.install({
    planId: planA.plan.planId, idempotencyKey: key('no-approval'),
  })).code, 'approval-required');
  assert.equal((await world.service.install({
    planId: planA.plan.planId, approvalId: 'iap-' + '0'.repeat(16), idempotencyKey: key('bad-approval'),
  })).code, 'approval-invalid');
  assert.equal((await world.service.install({
    planId: planB.plan.planId, approvalId, idempotencyKey: key('stale-approval'),
  })).code, 'approval-stale');
  assert.equal(world.records.length, 0, 'отказы approval не должны писать record');

  const installKey = key('install');
  const installed = await world.service.install({
    planId: planA.plan.planId, approvalId, idempotencyKey: installKey,
  });
  assert.equal(installed.ok, true);
  assert.equal(installed.replayed, false);
  assert.equal(world.records.length, 1);
  const replay = await world.service.install({
    planId: planA.plan.planId, approvalId, idempotencyKey: installKey,
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.replayed, true);
  assert.equal(replay.changeId, installed.changeId);
  assert.equal(world.records.length, 1, 'replay не должен дублировать record');
  const used = await world.service.install({
    planId: planA.plan.planId, approvalId, idempotencyKey: key('reuse-approval'),
  });
  assert.equal(used.ok, false);
  assert.equal(used.code, 'approval-used');
  assert.equal(world.records.length, 1);

  const expiredWorld = makeWorld();
  const expiredPrepared = await prepare(expiredWorld, installRequest());
  expiredWorld.advance(31 * 60 * 1000);
  const expired = await apply(expiredWorld, 'install', expiredPrepared);
  assert.equal(expired.ok, false);
  assert.equal(expired.code, 'approval-expired');
  assert.equal(expiredWorld.records.length, 0);

  const revokedWorld = makeWorld();
  const revokedPrepared = await prepare(revokedWorld, installRequest());
  revokedWorld.consents[0] = consent({ status: 'revoked' });
  const revoked = await apply(revokedWorld, 'install', revokedPrepared);
  assert.equal(revoked.ok, false);
  assert.equal(revoked.code, 'consent-revoked');
  assert.equal(revokedWorld.records.length, 0);

  const changedWorld = makeWorld();
  const changedPrepared = await prepare(changedWorld, installRequest());
  changedWorld.consents[0] = { ...changedWorld.consents[0], reason: 'consent changed after approval' };
  const changed = await apply(changedWorld, 'install', changedPrepared);
  assert.equal(changed.ok, false);
  assert.equal(changed.code, 'consent-mismatch');
  assert.equal(changedWorld.records.length, 0);
});

await test('owner approval: executor не может быть approver/requester по actorId (host-approver)', async () => {
  const world = makeWorld();
  const hostApprover = {
    actorId: 'host-approver',
    kind: 'host',
    sessionId: 'host-approver-session',
    resolvedBy: 'host',
  };
  world.as(FT);
  const planned = await world.service.plan(installRequest());
  assert.equal(planned.ok, true, planned.code);
  world.as(hostApprover);
  const approved = await world.service.approve({
    planId: planned.plan.planId,
    idempotencyKey: key('host-approve'),
  });
  assert.equal(approved.ok, true, approved.code);
  assert.equal(approved.approval.approvedBy.actorId, hostApprover.actorId);
  world.as({ ...STRUCTURE, actorId: hostApprover.actorId });
  const denied = await world.service.install({
    planId: planned.plan.planId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('same-actor-exec'),
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'actor-forbidden');
  assert.equal(world.records.length, 0, 'actorId approver не исполняет установку');
});

/* ------------------------------------------------------------------ */
/* 4. Update / remove / rollback lifecycle                             */
/* ------------------------------------------------------------------ */

await test('update: сохраняет overrides/provenance, меняет baseline/installNoteId, downgrade запрещён', async () => {
  const world = makeWorld({
    library: [
      department(),
      department({ departmentVersion: NEXT_VERSION, pluginVersion: NEXT_VERSION, artifact: ARTIFACT_TWO }),
    ],
    consents: [
      consent(),
      consent({ consentId: 'consent-2', pluginVersion: NEXT_VERSION, artifact: ARTIFACT_TWO }),
    ],
  });
  const install = await installFlow(world, installRequest({
    overrides: { nodes: { analyst: { prompt: 'Local override prompt.' } } },
  }));
  const installed = install.result.record;
  const installedAt = installed.installedAt;
  const oldBaselineSha = installed.baseline.sha256;
  const oldNoteId = install.result.installNoteId;
  world.advance(60 * 1000);
  const updatePrepared = await prepare(world, updateRequest({
    overrides: { nodes: { analyst: { provider: 'deepseek' } } },
  }));
  assert.equal(updatePrepared.plan.record.baseline.sha256 !== oldBaselineSha, true);
  assert.equal(updatePrepared.plan.installNoteId !== oldNoteId, true);
  const updated = await apply(world, 'update', updatePrepared);
  assert.equal(updated.ok, true, 'update должен быть успешным');
  const record = updated.record;
  assert.deepEqual(schemaErrors('installed-record.schema.json', record), []);
  assert.equal(record.baseline.departmentVersion, NEXT_VERSION);
  assert.equal(record.version, NEXT_VERSION);
  assert.equal(record.artifactSha256, artifactSha256(ARTIFACT_TWO));
  assert.equal(record.templateSha256, templateSha256(TEMPLATE));
  assert.equal(record.baseline.sha256 !== oldBaselineSha, true);
  assert.equal(record.overrides.nodes.analyst.prompt, 'Local override prompt.', 'overrides не должны теряться');
  assert.equal(record.overrides.nodes.analyst.provider, 'deepseek');
  assert.equal(record.overrides.provenance.nodes.analyst.prompt.at, NOW, 'provenance старого поля сохраняется');
  assert.equal(record.overrides.provenance.nodes.analyst.provider.at, new Date(world.now).toISOString());
  assert.equal(record.overrides.provenance.nodes.analyst.provider.baselineSha256, record.baseline.sha256);
  assert.equal(record.installedAt, installedAt, 'installedAt сохраняется');
  assert.equal(record.updatedAt > installedAt, true);
  assert.equal(updated.installNoteId !== oldNoteId, true);
  assert.equal(updated.installNote.installNoteId, updated.installNoteId);
  assert.equal(updated.installNote.departmentVersion, NEXT_VERSION);
  assert.equal(updated.installNote.artifactSha256, artifactSha256(ARTIFACT_TWO));
  assert.deepEqual(schemaErrors('install-note.schema.json', updated.installNote), []);
  assert.equal(world.records.length, 1);

  world.as(FT);
  const downgrade = await world.service.plan(updateRequest({
    departmentVersion: VERSION,
    consentId: 'consent-1',
  }));
  assert.equal(downgrade.ok, false);
  assert.equal(downgrade.code, 'downgrade-forbidden');
  assert.equal(world.records.length, 1);
});

await test('overrides: immutable поля/неизвестный узел отклоняются; drift/provenance/orphan видны doctor-ом', async () => {
  const invalid = [
    { nodes: { analyst: { artifactSha256: 'a'.repeat(64) } } },
    { nodes: { ghost: { model: 'deepseek-v4.1-flash' } } },
    { nodes: { analyst: { prompt: '' } } },
    { unexpected: true },
  ];
  for (const overrides of invalid) {
    const world = makeWorld();
    world.as(FT);
    const planned = await world.service.plan(installRequest({ overrides }));
    assert.equal(planned.ok, false, JSON.stringify(overrides));
    assert.equal(planned.code, 'override-invalid', JSON.stringify(overrides));
  }

  const world = makeWorld();
  const flow = await installFlow(world, installRequest({
    overrides: { nodes: { analyst: { prompt: 'Local override prompt.' } } },
  }));
  assert.equal(flow.result.ok, true);
  const record = world.records[0];
  const healthy = await world.service.doctor({ workspace: WORKSPACE, uid: 'inst-1' });
  assert.equal(healthy.ok, true, JSON.stringify(healthy.problems));

  record.overrides.nodes.analyst.prompt = 'tampered outside service';
  const drifted = await world.service.doctor({ workspace: WORKSPACE, uid: 'inst-1' });
  assert.equal(drifted.ok, false);
  assert.ok(codes(drifted).includes('override-drift'), JSON.stringify(drifted.problems));

  record.overrides.nodes.analyst.prompt = 'Local override prompt.';
  delete record.overrides.provenance.nodes.analyst.prompt;
  const missing = await world.service.doctor({ workspace: WORKSPACE, uid: 'inst-1' });
  assert.ok(codes(missing).includes('override-provenance-missing'), JSON.stringify(missing.problems));

  record.overrides.nodes.ghost = { model: 'deepseek-v4.1-flash' };
  const orphan = await world.service.doctor({ workspace: WORKSPACE, uid: 'inst-1' });
  assert.ok(codes(orphan).includes('override-orphan'), JSON.stringify(orphan.problems));
});

await test('collision/ownership/class: duplicate uid, folder collision, already-installed, чужой workspace, class confusion', async () => {
  const world = makeWorld({
    library: [
      department(),
      department({ departmentId: OTHER_DEPARTMENT, plugin: OTHER_DEPARTMENT }),
    ],
    consents: [
      consent(),
      consent({
        consentId: 'consent-b',
        departmentId: OTHER_DEPARTMENT,
        targets: [{ workspace: WORKSPACE, departmentId: OTHER_DEPARTMENT }],
      }),
    ],
  });
  const installA = await installFlow(world, installRequest());
  assert.equal(installA.result.ok, true);

  world.as(FT);
  const otherRequest = (overrides) => installRequest({
    departmentId: OTHER_DEPARTMENT,
    consentId: 'consent-b',
    ...overrides,
  });
  const duplicateUid = await world.service.plan(otherRequest({ uid: 'inst-1', folder: 'departments/other' }));
  assert.equal(duplicateUid.code, 'uid-duplicate');
  const folderCollision = await world.service.plan(otherRequest({ uid: 'inst-2', folder: 'departments/example-department' }));
  assert.equal(folderCollision.code, 'folder-collision');
  const again = await world.service.plan(installRequest({ uid: 'inst-3', folder: 'departments/another' }));
  assert.equal(again.code, 'already-installed');

  const wrongWorkspaceRemove = await world.service.plan(removeRequest({ workspace: OTHER_WORKSPACE }));
  assert.equal(wrongWorkspaceRemove.code, 'not-owner');
  const wrongWorkspaceUpdate = await world.service.plan(updateRequest({
    workspace: OTHER_WORKSPACE, departmentVersion: VERSION, consentId: 'consent-1',
  }));
  assert.equal(wrongWorkspaceUpdate.code, 'not-owner');
  assert.equal(world.records.length, 1);
  assert.equal(world.records[0].uid, 'inst-1');

  const unknownClass = makeWorld({
    library: [department({ template: { nodes: [{ id: 'ghost-node', classId: 'ghost', role: 'ghost', prompt: 'x', model: 'deepseek-v4.1-flash', agentPreset: 'standard' }], edges: [] } })],
  });
  unknownClass.as(FT);
  assert.equal((await unknownClass.service.plan(installRequest())).code, 'class-unknown');
  const confusedClass = makeWorld({
    library: [department({ template: { nodes: [{ id: 'analyst', classId: 'worker', role: 'analyst', prompt: 'x', model: 'deepseek-v4.1-flash', agentPreset: 'readOnly' }], edges: [] } })],
  });
  confusedClass.as(FT);
  assert.equal((await confusedClass.service.plan(installRequest())).code, 'class-mismatch');
});

await test('remove: status removed, baseline/overrides сохраняются, чужой/повторный remove и reinstall', async () => {
  const world = makeWorld();
  const install = await installFlow(world, installRequest({
    overrides: { nodes: { analyst: { prompt: 'Local override prompt.' } } },
  }));
  const before = install.result.record;
  world.advance(60 * 1000);
  const removePrepared = await prepare(world, removeRequest());
  const removed = await apply(world, 'remove', removePrepared);
  assert.equal(removed.ok, true);
  assert.equal(removed.record.status, 'removed');
  assert.deepEqual(removed.record.baseline, before.baseline);
  assert.deepEqual(removed.record.overrides, before.overrides);
  assert.equal(removed.record.updatedAt > before.updatedAt, true);
  assert.equal(world.records.length, 1);
  assert.equal(world.records[0].status, 'removed');

  world.as(FT);
  const secondRemove = await world.service.plan(removeRequest());
  assert.equal(secondRemove.code, 'install-not-found');
  const reinstall = await installFlow(world, installRequest());
  assert.equal(reinstall.result.ok, true, 'removed запись не должна блокировать reinstall');
  assert.equal(world.records.length, 2);
  assert.equal(world.records.filter((record) => record.status === 'installed').length, 1);

  const noConsentWorld = makeWorld();
  await installFlow(noConsentWorld);
  noConsentWorld.consents.length = 0;
  noConsentWorld.as(FT);
  const blocked = await noConsentWorld.service.plan(removeRequest());
  assert.equal(blocked.code, 'consent-required');
  assert.equal(noConsentWorld.records[0].status, 'installed');
});

await test('rollback-installed-record: возврат previous, удаление install, conflict и downgrade-compat', async () => {
  const world = makeWorld({
    library: [
      department(),
      department({ departmentVersion: NEXT_VERSION, pluginVersion: NEXT_VERSION, artifact: ARTIFACT_TWO }),
    ],
    consents: [
      consent(),
      consent({ consentId: 'consent-2', pluginVersion: NEXT_VERSION, artifact: ARTIFACT_TWO }),
    ],
  });
  const install = await installFlow(world, installRequest({
    overrides: { nodes: { analyst: { prompt: 'Local override prompt.' } } },
  }));
  const oldNoteId = install.result.installNoteId;
  world.advance(60 * 1000);
  const updatePrepared = await prepare(world, updateRequest());
  const updated = await apply(world, 'update', updatePrepared);
  assert.equal(updated.ok, true);
  assert.equal(updated.before.baseline.departmentVersion, VERSION);
  assert.equal(updated.record.baseline.departmentVersion, NEXT_VERSION);

  const rollbackPrepared = await prepare(world, rollbackRequest(updated.changeId, { consentId: 'consent-2' }));
  const rolledBack = await apply(world, 'rollbackInstalledRecord', rollbackPrepared);
  assert.equal(rolledBack.ok, true);
  assert.deepEqual(rolledBack.record, updated.before, 'rollback должен вернуть previous record побайтно');
  assert.equal(rolledBack.record.version, VERSION);
  assert.equal(rolledBack.record.baseline.departmentVersion, VERSION);
  assert.equal(rolledBack.record.overrides.nodes.analyst.prompt, 'Local override prompt.');
  assert.equal(world.records.length, 1);
  assert.equal(world.service.changes().find((change) => change.changeId === updated.changeId).status, 'rolled-back');
  assert.equal(rolledBack.record.artifactSha256 !== artifactSha256(ARTIFACT_TWO), true);
  assert.equal(oldNoteId, install.result.installNoteId);

  world.as(FT);
  const repeat = await world.service.plan(rollbackRequest(updated.changeId, { consentId: 'consent-2' }));
  assert.equal(repeat.code, 'rollback-conflict');

  const installWorld = makeWorld();
  const installFlowResult = await installFlow(installWorld);
  const rollbackInstall = await prepare(installWorld, rollbackRequest(installFlowResult.result.changeId, { consentId: 'consent-1' }));
  const removedByRollback = await apply(installWorld, 'rollbackInstalledRecord', rollbackInstall);
  assert.equal(removedByRollback.ok, true);
  assert.equal(removedByRollback.record, null);
  assert.equal(installWorld.records.length, 0, 'rollback install должен удалить созданную запись');

  const conflictWorld = makeWorld({
    library: [
      department(),
      department({ departmentVersion: NEXT_VERSION, pluginVersion: NEXT_VERSION, artifact: ARTIFACT_TWO }),
    ],
    consents: [
      consent(),
      consent({ consentId: 'consent-2', pluginVersion: NEXT_VERSION, artifact: ARTIFACT_TWO }),
    ],
  });
  await installFlow(conflictWorld);
  const conflictUpdate = await prepare(conflictWorld, updateRequest());
  const conflictUpdated = await apply(conflictWorld, 'update', conflictUpdate);
  assert.equal(conflictUpdated.ok, true);
  const conflictPrepared = await prepare(conflictWorld, rollbackRequest(conflictUpdated.changeId, { consentId: 'consent-2' }));
  conflictWorld.records[0] = { ...conflictWorld.records[0], updatedAt: '2027-01-01T00:00:00.000Z' };
  const conflicted = await apply(conflictWorld, 'rollbackInstalledRecord', conflictPrepared);
  assert.equal(conflicted.ok, false);
  assert.equal(conflicted.code, 'rollback-conflict');
  assert.equal(conflictWorld.service.getApproval(conflictPrepared.approval.approvalId).status, 'approved');
});

/* ------------------------------------------------------------------ */
/* 5. needs-peer / doctor / host limits                                */
/* ------------------------------------------------------------------ */

await test('needs-peer/doctor: pending при отсутствии peer, update поднимает до installed; doctor видит consent', async () => {
  const world = makeWorld({ peers: {} });
  const install = await installFlow(world);
  assert.equal(install.result.ok, false);
  assert.equal(install.result.code, 'needs-peer');
  assert.equal(install.result.committed, true);
  assert.equal(install.result.record.status, 'pending');
  assert.equal(install.result.record.needsPeer, true);
  assert.equal(world.records.length, 1);
  const doctorPending = await world.service.doctor({ workspace: WORKSPACE, uid: 'inst-1' });
  assert.equal(doctorPending.ok, false);
  assert.equal(doctorPending.status, 'needs-peer');
  assert.equal(doctorPending.needsPeer, true);
  assert.deepEqual([...doctorPending.missingPeers].sort(), ['auditor', 'curator', 'skillCritic']);

  world.peers = { ...FULL_PEERS };
  const promote = await prepare(world, updateRequest({ departmentVersion: VERSION, consentId: 'consent-1' }));
  const promoted = await apply(world, 'update', promote);
  assert.equal(promoted.ok, true);
  assert.equal(promoted.record.status, 'installed');
  assert.equal(promoted.record.needsPeer, false);
  const healthy = await world.service.doctor({ workspace: WORKSPACE, uid: 'inst-1' });
  assert.equal(healthy.ok, true, JSON.stringify(healthy.problems));
  assert.equal(healthy.status, 'ready');

  world.consents[0] = consent({ expiresAt: '2026-12-23T11:00:00.000Z' });
  const expired = await world.service.doctor({ workspace: WORKSPACE, uid: 'inst-1' });
  assert.equal(expired.ok, false);
  assert.equal(expired.consentActive, false);
  assert.ok(codes(expired).includes('consent-expired'), JSON.stringify(expired.problems));
});

await test('host-side лимиты объёма/частоты: inventory-limit-exceeded/rate-limited без частичной выдачи', async () => {
  const threeDepartments = [
    department(),
    department({ departmentId: OTHER_DEPARTMENT, plugin: OTHER_DEPARTMENT }),
    department({ departmentId: 'third-department', plugin: 'third-department' }),
  ];
  const volumeWorld = makeWorld({
    library: threeDepartments,
    limits: { maxLibraryEntries: 2, maxNodes: 100, maxElements: 100, burst: 100, windowMs: 60000 },
  });
  volumeWorld.as(FT);
  const overRequest = await volumeWorld.service.listLibrary({
    workspace: WORKSPACE,
    limits: { maxLibraryEntries: 9999, maxNodes: 9999, maxElements: 9999 },
  });
  assert.equal(overRequest.ok, false);
  assert.equal(overRequest.code, 'inventory-limit-exceeded');
  assert.equal(overRequest.entries, undefined, 'отказ не должен отдавать частичный список');
  assert.equal(JSON.stringify(overRequest).includes('orchestrator'), false);

  const rateWorld = makeWorld({
    library: [department()],
    limits: { maxLibraryEntries: 10, maxElements: 10, burst: 1, windowMs: 60000 },
  });
  rateWorld.as(FT);
  const first = await rateWorld.service.listLibrary({ workspace: WORKSPACE });
  assert.equal(first.ok, true);
  assert.equal(first.entries.length, 2);
  const second = await rateWorld.service.listLibrary({ workspace: WORKSPACE });
  assert.equal(second.ok, false);
  assert.equal(second.code, 'rate-limited');
  assert.ok(second.retryAfterMs > 0);
  assert.equal(second.entries, undefined);
  rateWorld.advance(60 * 1000);
  const third = await rateWorld.service.listLibrary({ workspace: WORKSPACE });
  assert.equal(third.ok, true);

  const nodeWorld = makeWorld({
    library: [department()],
    limits: { maxLibraryEntries: 10, maxNodes: 10, maxElements: 1, burst: 100, windowMs: 60000 },
  });
  nodeWorld.as(FT);
  const inventory = await nodeWorld.service.inventory({
    workspace: WORKSPACE,
    limits: { maxNodes: 9999, maxElements: 9999, maxLibraryEntries: 9999 },
  });
  assert.equal(inventory.ok, false);
  assert.equal(inventory.code, 'inventory-limit-exceeded');
  assert.equal(inventory.inventory, undefined);
  assert.equal(JSON.stringify(inventory).includes(PROMPT), false);
});

/* ------------------------------------------------------------------ */
/* 6. Audit, atomicity, idempotency                                    */
/* ------------------------------------------------------------------ */

await test('audit: whitelist без prompt/absolute path/credentials; JSONL sink во временном каталоге', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0777-'));
  const file = path.join(directory, 'audit.jsonl');
  try {
    const world = makeWorld({
      audit: {
        write(entry) {
          fs.appendFileSync(file, JSON.stringify(entry) + '\n');
        },
      },
    });
    const flow = await installFlow(world, installRequest({
      overrides: { nodes: { analyst: { prompt: 'SECRET-PROMPT-OVERRIDE' } } },
    }));
    assert.equal(flow.result.ok, true);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.trim().split('\n').length >= 3, 'должны быть plan/approve/apply audit-записи');
    assert.equal(text.includes('SECRET-PROMPT-OVERRIDE'), false, 'prompt-содержимое не должно попадать в audit');
    assert.equal(text.includes(PROMPT), false);
    assert.equal(text.includes('synthetic-user:'), false);
    assert.equal(text.includes('artifact-bytes'), false);
    assert.equal(text.includes('credentials'), false);
    const lines = text.trim().split('\n').map((line) => JSON.parse(line));
    assert.ok(lines.some((line) => line.phase === 'plan' && line.result === 'ok'));
    assert.ok(lines.some((line) => line.phase === 'install' && line.result === 'ok' && line.changeId));
    const installLine = lines.find((line) => line.phase === 'install');
    assert.equal(installLine.workspace, WORKSPACE);
    assert.equal(installLine.departmentId, DEPARTMENT);
    assert.equal(installLine.uid, 'inst-1');
    assert.equal(installLine.folder, 'departments/example-department');
    assert.equal(installLine.consentId, 'consent-1');
    assert.equal(typeof installLine.after.baselineSha256, 'string');
    assert.equal(installLine.after.status, 'installed');
    assert.equal(JSON.stringify(world.service.auditEntries()).includes('SECRET-PROMPT-OVERRIDE'), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

await test('atomic commit: сбой не оставляет следа/не расходует approval; retry, replay, conflict', async () => {
  let failNext = true;
  const world = makeWorld({
    commitInstalledRecord: (meta, state) => {
      if (failNext) {
        failNext = false;
        return false;
      }
      const { previous, next } = meta;
      if (next === null) {
        const index = state.records.indexOf(previous);
        if (index < 0) throw new Error('record not found');
        state.records.splice(index, 1);
        return;
      }
      if (previous === null) {
        state.records.push(next);
        return;
      }
      const index = state.records.indexOf(previous);
      if (index < 0) throw new Error('record not found');
      state.records[index] = next;
    },
  });
  const prepared = await prepare(world, installRequest());
  world.as(STRUCTURE);
  const failed = await world.service.install({
    planId: prepared.plan.planId,
    approvalId: prepared.approval.approvalId,
    idempotencyKey: 'atomic-install-1',
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'commit-failed');
  assert.equal(world.records.length, 0, 'частичной записи после сбоя commit нет');
  assert.equal(world.service.getApproval(prepared.approval.approvalId).status, 'approved');
  const retried = await world.service.install({
    planId: prepared.plan.planId,
    approvalId: prepared.approval.approvalId,
    idempotencyKey: 'atomic-install-2',
  });
  assert.equal(retried.ok, true);
  assert.equal(world.records.length, 1);
  const replayed = await world.service.install({
    planId: prepared.plan.planId,
    approvalId: prepared.approval.approvalId,
    idempotencyKey: 'atomic-install-2',
  });
  assert.equal(replayed.replayed, true);
  assert.equal(replayed.changeId, retried.changeId);
  assert.equal(world.records.length, 1);

  const updatePrepared = await prepare(world, updateRequest({ departmentVersion: VERSION, consentId: 'consent-1' }));
  failNext = true;
  const failedUpdate = await apply(world, 'update', updatePrepared);
  assert.equal(failedUpdate.ok, false);
  assert.equal(failedUpdate.code, 'commit-failed');
  assert.equal(world.records.length, 1);
  assert.equal(world.records[0].updatedAt, retried.record.updatedAt);
  const retriedUpdate = await apply(world, 'update', updatePrepared);
  assert.equal(retriedUpdate.ok, true);
  assert.equal(world.records.length, 1);

  const conflict = await world.service.update({
    planId: updatePrepared.plan.planId,
    approvalId: updatePrepared.approval.approvalId,
    idempotencyKey: 'atomic-install-2',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, 'idempotency-conflict');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('NODE INSTALL TEST FAILED: ' + passed + '/' + (passed + failures.length));
  process.exitCode = 1;
} else {
  console.log('NODE INSTALL TEST OK: ' + passed + ' passed');
}
