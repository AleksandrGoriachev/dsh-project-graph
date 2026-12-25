/**
 * 0786 — host-wiring сервисов 0777–0780 (FU-0779-1).
 *
 * Проверяется, что проводка на fake ctx/runtime создаёт реальные сервисы
 * install/consent-flow/notice-flow/node-change/release-gate, подключает их к
 * runtime и Cordis, не показывает install-unavailable, а target/restart/
 * authority берёт только из host-источников. Без host-актора/owner/consent —
 * честный default deny; браузерные/FT-поля authority не являются.
 * Сеть и ФС не используются: всё состояние — в памяти теста.
 */
import assert from 'node:assert/strict';

import {
  nodeInstallPanelAction,
  nodeInstallPanelFor,
} from '../lib/api/node-install-panel.js';
import { artifactSha256 } from '../lib/node-inventory.js';
import { NODE_INSTALL_SERVICE } from '../lib/node-install.js';
import { NODE_CHANGE_SERVICE } from '../lib/node-change.js';
import { NODE_RELEASE_SERVICE } from '../lib/node-release-gate.js';
import { registerNodeRuntimeWiring } from '../lib/node-runtime-wiring.js';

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

const WORKSPACE = 'example-workspace';
const DEPARTMENT = 'example-department';
const VERSION = ['1', '2', '0'].join('.');
const NOW = '2026-12-23T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const TEMPLATE = {
  nodes: [
    { id: 'orchestrator', classId: 'coordinator', role: 'coordinator', prompt: 'Coordinate the department.', model: 'deepseek-v4.1-flash', provider: 'deepseek', agentPreset: 'standard' },
    { id: 'analyst', classId: 'analyst', role: 'analyst', prompt: 'Analyze read-only.', model: 'deepseek-v4.1-flash', provider: 'deepseek', agentPreset: 'readOnly' },
  ],
  edges: [],
};
const ARTIFACT = Buffer.from('artifact-bytes-wiring', 'utf8');
const REQUIREMENTS = {
  curator: { required: true, peer: true, autoCreate: false },
  skillCritic: { external: true, autoCreate: false },
  auditor: { external: true, autoCreate: false },
};
const FULL_PEERS = { curator: true, skillCritic: true, auditor: true };
const FT = { actorId: 'ft-proposer', kind: 'ft', sessionId: 'ft-session', resolvedBy: 'host' };
const OWNER = { actorId: 'owner-1', kind: 'owner', sessionId: 'owner-session', resolvedBy: 'host' };
const STRUCTURE = { actorId: 'structure-1', kind: 'structure', sessionId: 'structure-session', resolvedBy: 'host' };
const OWNER_CTX = {
  sessionId: 'owner-session', runId: 'owner-run', nodeId: 'owner-node', classId: 'curator',
  department: DEPARTMENT, scope: 'workspace', resolvedBy: 'host', resolvedAt: NOW,
};
const CATALOG = [{ id: 'deepseek', models: ['deepseek-v4.1-flash'] }];

function department() {
  return {
    departmentId: DEPARTMENT,
    plugin: DEPARTMENT,
    departmentVersion: VERSION,
    pluginVersion: VERSION,
    template: TEMPLATE,
    artifact: ARTIFACT,
    capabilities: ['template', 'analysis'],
    requires: { 'dsh-project-graph': '>=1.1.0 <2.0.0', dsh: '>=0.2.2-rc.5 <0.4.0' },
    workspaceRequirements: REQUIREMENTS,
    artifactUrl: 'https://example.invalid/artifacts/example.tgz',
    lifecycle: { link: 'https://example.invalid/docs/lifecycle' },
    guardedPaths: ['skills/**'],
  };
}

function consent(overrides = {}) {
  return {
    consentId: 'consent-1',
    departmentId: DEPARTMENT,
    pluginVersion: VERSION,
    artifactSha256: artifactSha256(ARTIFACT),
    structureContract: 1,
    scope: {
      tasks: true, workflowArtifacts: true, handover: true, anchors: true, releases: true, git: true,
      exchangeLetters: true, nodeMetadata: true, nodePrompts: false, nodeRuns: true,
      sessions: false, rawSessions: false, credentials: false, foreignWorkspaces: false, externalTraining: false,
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
    ...overrides,
  };
}

function makeCtx(options = {}) {
  const provided = new Map();
  const warns = [];
  const ctx = {
    logger: { warn: (message) => { warns.push(String(message)); } },
    provide(name, service) {
      if (options.failProvide) throw new Error('service already provided');
      if (provided.has(name)) throw new Error('duplicate service');
      provided.set(name, service);
      return () => provided.delete(name);
    },
  };
  if (options.host) ctx.nodeInstallHost = options.host;
  return { ctx, provided, warns };
}

function makeWorld(overrides = {}) {
  const world = {
    now: NOW_MS,
    restart: false,
    owner: true,
    emitted: [],
    notices: [],
    audit: [],
    records: [],
    consents: [consent()],
    library: [department()],
    catalog: CATALOG,
    peers: { ...FULL_PEERS },
    target: { workspace: WORKSPACE, consentId: 'consent-1', source: 'library' },
    ...overrides,
  };
  world.host = {
    now: () => world.now,
    resolveActor: ({ operation }) => {
      if (operation === 'approve') return OWNER;
      if (['install', 'update', 'remove', 'apply', 'publish'].includes(operation)) return STRUCTURE;
      return FT;
    },
    resolveActorContext: () => OWNER_CTX,
    isOwner: () => world.owner,
    consents: world.consents,
    installedRecords: world.records,
    library: () => world.library,
    catalog: () => world.catalog,
    getWorkspacePeers: () => world.peers,
    target: () => world.target,
    restartRequired: () => world.restart,
    requestRestart: async () => {
      world.restart = true;
      return true;
    },
    emitEvent: (event) => { world.emitted.push(event); },
    emitNotice: (notice) => { world.notices.push(notice); },
    audit: (entry) => { world.audit.push(entry); },
    ...overrides.host,
  };
  return world;
}

function wireWorld(world, options = {}) {
  const runtime = options.runtime || {};
  if (!options.noHost && !options.hostOn) runtime.nodeInstallHost = world.host;
  const { ctx, provided, warns } = makeCtx(options.ctx);
  const wiring = registerNodeRuntimeWiring(ctx, runtime, options.config || {}, options.wiring || {});
  return { runtime, wiring, ctx, provided, warns };
}

/* 1. Проводка подключает реальные сервисы к runtime и Cordis. */
await test('проводка: runtime-поля и ctx.provide трёх сервисов', async () => {
  const world = makeWorld();
  const { runtime, wiring, provided } = wireWorld(world);
  assert.equal(typeof runtime.nodeInstallService.plan, 'function');
  assert.equal(typeof runtime.nodeInstallService.inventory, 'function');
  assert.equal(typeof runtime.consentFlow.grant, 'function');
  assert.equal(typeof runtime.consentFlow.revoke, 'function');
  assert.equal(typeof runtime.noticeFlow.notify, 'function');
  assert.equal(typeof runtime.noticeFlow.send, 'function');
  assert.equal(typeof runtime.nodeChangeService.propose, 'function');
  assert.equal(typeof runtime.nodeChangeService.apply, 'function');
  assert.equal(typeof runtime.releaseGate.plan, 'function');
  assert.equal(typeof runtime.releaseGate.publish, 'function');
  assert.equal(typeof runtime.getNodeInstallPanelTarget, 'function');
  assert.equal(typeof runtime.getNodeInstallRestartRequired, 'function');
  assert.equal(typeof runtime.requestNodeInstallRestart, 'function');
  assert.equal(provided.get(NODE_INSTALL_SERVICE), runtime.nodeInstallService);
  assert.equal(provided.get(NODE_CHANGE_SERVICE), runtime.nodeChangeService);
  assert.equal(provided.get(NODE_RELEASE_SERVICE), runtime.releaseGate);
  assert.equal(wiring.services.installService, runtime.nodeInstallService);
  assert.equal(wiring.services.releaseGate, runtime.releaseGate);
  assert.equal(wiring.target().workspace, WORKSPACE);
  assert.equal(wiring.restartRequired(), false);
  /* Неизвестные/чужие ключи не становятся сервисами. */
  assert.equal(provided.has('structure.inventory.v1'), false);
});

/* 2. Панель после проводки не показывает install-unavailable. */
await test('панель: target-not-allowed без target и actor-required без актора', async () => {
  const noTarget = makeWorld({ target: undefined });
  const first = wireWorld(noTarget);
  const deniedTarget = await nodeInstallPanelFor(first.runtime);
  assert.equal(deniedTarget.state, 'error');
  assert.equal(deniedTarget.code, 'target-not-allowed');
  assert.notEqual(deniedTarget.code, 'install-unavailable');

  const noActor = makeWorld({ host: { resolveActor: undefined } });
  const second = wireWorld(noActor);
  assert.equal(typeof second.runtime.nodeInstallService, 'object');
  const deniedActor = await nodeInstallPanelFor(second.runtime);
  assert.equal(deniedActor.state, 'error');
  assert.equal(deniedActor.code, 'actor-required');
  assert.notEqual(deniedActor.code, 'install-unavailable');
});

/* 3. Default deny без host-актора/owner и игнор браузерных authority-полей. */
await test('default deny: без актора/owner и без доверия полям запроса', async () => {
  const world = makeWorld({
    host: { resolveActor: undefined, resolveActorContext: undefined, isOwner: undefined },
  });
  const { runtime } = wireWorld(world);
  const plan = await nodeInstallPanelAction(runtime, {
    action: 'plan', operation: 'install', departmentId: DEPARTMENT, departmentVersion: VERSION,
  });
  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'actor-required');
  const approve = await runtime.nodeInstallService.approve({ planId: 'ipl-missing', idempotencyKey: 'k-1' });
  assert.equal(approve.ok, false);
  assert.equal(approve.code, 'actor-required');
  const change = await runtime.nodeChangeService.propose({});
  assert.equal(change.ok, false);
  assert.equal(change.code, 'actor-required');
  const release = await runtime.releaseGate.plan({});
  assert.equal(release.ok, false);
  assert.equal(release.code, 'actor-required');
  /* Consent-flow без host actorContext/owner — deny. */
  const grant = await runtime.consentFlow.grant({
    departmentId: DEPARTMENT, pluginVersion: VERSION, artifactSha256: artifactSha256(ARTIFACT),
    targets: [{ workspace: WORKSPACE, departmentId: DEPARTMENT }], idempotencyKey: 'grant-denied',
  });
  assert.equal(grant.ok, false);
  assert.equal(grant.code, 'actor-required');
  /* Браузерные/FT-поля authority не спасают. */
  const browser = await nodeInstallPanelAction(runtime, {
    action: 'plan', operation: 'install', departmentId: DEPARTMENT, departmentVersion: VERSION,
    actorContext: OWNER_CTX, actor: OWNER, approval: { approvalId: 'fake' }, consent: consent(),
    approvedBy: OWNER, workspace: 'foreign-workspace', scope: { credentials: true }, expiresAt: '2099-01-01T00:00:00.000Z',
  });
  assert.equal(browser.ok, false);
  assert.equal(browser.code, 'actor-required');
});

/* 4. End-to-end: grant -> plan -> owner approve -> apply -> panel/restart/notice/revoke. */
await test('end-to-end: consent grant → plan → owner approve → install/apply → panel/restart/notice/revoke', async () => {
  const world = makeWorld();
  const { runtime } = wireWorld(world);

  const granted = await runtime.consentFlow.grant({
    consentId: 'consent-2',
    departmentId: DEPARTMENT,
    pluginVersion: VERSION,
    artifactSha256: artifactSha256(ARTIFACT),
    structureContract: 1,
    scope: consent().scope,
    targets: [{ workspace: WORKSPACE, departmentId: DEPARTMENT }],
    actions: ['read-only-analysis'],
    model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    estimate: { tokens: 10, cost: 0, currency: 'USD' },
    reason: 'wiring consent',
    idempotencyKey: 'grant-consent-2',
  });
  assert.equal(granted.ok, true, 'grant: ' + granted.code);
  assert.equal(granted.consentId, 'consent-2');
  assert.equal(world.consents.length, 2);
  assert.equal(world.emitted.length, 1);
  assert.equal(world.emitted[0].type, 'consent-granted');

  world.target.consentId = 'consent-2';
  const planned = await nodeInstallPanelAction(runtime, {
    action: 'plan', operation: 'install', departmentId: DEPARTMENT, departmentVersion: VERSION,
    /* попытка подменить цель/authority из браузера должна быть проигнорирована */
    workspace: 'foreign-workspace', target: { workspace: 'foreign-workspace', consentId: 'consent-1' },
    actorContext: OWNER_CTX, actor: OWNER, consent: consent(), approval: { approvalId: 'fake' },
    scope: { credentials: true }, expiresAt: '2099-01-01T00:00:00.000Z',
  });
  assert.equal(planned.ok, true, 'plan: ' + planned.code);
  assert.equal(planned.plan.workspace, WORKSPACE);
  assert.equal(planned.plan.operation, 'install');
  assert.equal(planned.plan.consentId, 'consent-2');
  assert.equal(planned.plan.afterSha256 !== null, true);
  assert.equal(JSON.stringify(planned).includes('foreign-workspace'), false);

  const notified = await runtime.noticeFlow.notify({
    installNoteId: planned.plan.installNoteId,
    consentId: planned.plan.consentId,
    departmentId: DEPARTMENT,
  });
  assert.equal(notified.ok, true, 'notify: ' + notified.code);
  const before = await nodeInstallPanelFor(runtime);
  assert.equal(before.state, 'ok');
  assert.equal(before.notices[0].status, 'pending-confirmation');
  assert.equal(before.installed.length, 0);
  assert.equal(before.restartRequired, undefined);

  const approved = await nodeInstallPanelAction(runtime, { action: 'approve', planId: planned.plan.planId });
  assert.equal(approved.ok, true, 'approve: ' + approved.code);
  assert.equal(approved.approval.approvedBy.kind, 'owner');
  assert.equal(approved.approval.approvedBy.actorId, 'owner-1');

  const applied = await nodeInstallPanelAction(runtime, {
    action: 'apply', operation: 'install', planId: planned.plan.planId, approvalId: approved.approval.approvalId,
  });
  assert.equal(applied.ok, true, 'apply: ' + applied.code);
  assert.equal(applied.committed, true);
  assert.equal(world.records.length, 1);

  /* Restart — только host-хук; панель сама его не вызывает. */
  assert.equal(runtime.getNodeInstallRestartRequired(), false);
  const restarted = await runtime.requestNodeInstallRestart({ workspace: WORKSPACE });
  assert.equal(restarted, true);
  assert.equal(world.restart, true);
  assert.equal(runtime.getNodeInstallRestartRequired(), true);

  const after = await nodeInstallPanelFor(runtime);
  assert.equal(after.state, 'ok');
  assert.equal(after.restartRequired, true);
  const analyst = after.installed.find((item) => item.nodeId === 'analyst');
  assert.ok(analyst, 'нет установленного analyst');
  assert.equal(analyst.status, 'ready');
  assert.equal(analyst.consent.status, 'active');
  assert.equal(after.notices[0].status, 'pending-confirmation');

  const sent = await nodeInstallPanelAction(runtime, { action: 'notice-send', installNoteId: planned.plan.installNoteId });
  assert.equal(sent.ok, true, 'notice-send: ' + sent.code);
  assert.equal(world.notices.length, 1);
  const afterSend = await nodeInstallPanelFor(runtime);
  assert.equal(afterSend.notices[0].status, 'sent');

  const revoked = await nodeInstallPanelAction(runtime, { action: 'consent-revoke', consentId: 'consent-2' });
  assert.equal(revoked.ok, true, 'consent-revoke: ' + revoked.code);
  assert.equal(world.consents.find((item) => item.consentId === 'consent-2').status, 'revoked');
  const degraded = await nodeInstallPanelFor(runtime);
  const degradedAnalyst = degraded.installed.find((item) => item.nodeId === 'analyst');
  assert.equal(degradedAnalyst.consent.status, 'revoked');
  assert.equal(degradedAnalyst.status, 'degraded');
  assert.equal(degraded.state, 'ok');
  assert.equal(degraded.code, undefined);
});

/* 5. Повторная проводка и отказ provide не роняют apply. */
await test('повторный вызов и отказ provide: без дубля и без падения', async () => {
  const world = makeWorld();
  const { ctx, warns } = makeCtx({ failProvide: true });
  const runtime = { nodeInstallHost: world.host };
  const first = registerNodeRuntimeWiring(ctx, runtime, {});
  const second = registerNodeRuntimeWiring(ctx, runtime, {});
  assert.equal(second, first);
  assert.equal(second.services.installService, first.services.installService);
  assert.equal(runtime.nodeInstallService, first.services.installService);
  assert.equal(runtime.consentFlow, first.services.consentFlow);
  assert.equal(runtime.noticeFlow, first.services.noticeFlow);
  assert.equal(runtime.nodeChangeService, first.services.nodeChangeService);
  assert.equal(runtime.releaseGate, first.services.releaseGate);
  assert.ok(warns.length >= 3, 'ожидались предупреждения о трёх сервисах');
  assert.ok(warns.some((line) => line.includes(NODE_INSTALL_SERVICE)));
  assert.ok(warns.some((line) => line.includes(NODE_CHANGE_SERVICE)));
  assert.ok(warns.some((line) => line.includes(NODE_RELEASE_SERVICE)));
});

/* 6. Host-источники из config и ctx также подключаются. */
await test('config target/restart и ctx host-источники', async () => {
  const world = makeWorld();
  const { ctx } = makeCtx({
    host: {
      resolveActor: () => FT,
      installedRecords: world.records,
      library: () => world.library,
      catalog: () => world.catalog,
      consents: world.consents,
      getWorkspacePeers: () => world.peers,
    },
  });
  const runtime = {};
  const config = {
    nodeInstallPanelTarget: { workspace: WORKSPACE, consentId: 'consent-1', source: 'library' },
    nodeInstallRestartRequired: false,
  };
  const wiring = registerNodeRuntimeWiring(ctx, runtime, config);
  assert.equal(wiring.target().workspace, WORKSPACE);
  assert.equal(runtime.getNodeInstallPanelTarget().workspace, WORKSPACE);
  assert.equal(runtime.getNodeInstallRestartRequired(), false);
  const snapshot = await nodeInstallPanelFor(runtime);
  assert.notEqual(snapshot.code, 'target-not-allowed');
  assert.notEqual(snapshot.code, 'install-unavailable');
  assert.equal(snapshot.state, 'ok');
});

/* 7. Отсутствие restart-хука: панель не выдумывает перезапуск. */
await test('restart: без host-хука — restart-unavailable, а не синтез', async () => {
  const world = makeWorld({ host: { requestRestart: undefined, requestNodeInstallRestart: undefined } });
  const { runtime } = wireWorld(world);
  assert.equal(runtime.requestNodeInstallRestart, undefined);
  const answer = await nodeInstallPanelAction(runtime, { action: 'restart' });
  assert.equal(answer.ok, false);
  assert.equal(answer.code, 'restart-unavailable');
  assert.equal(runtime.getNodeInstallRestartRequired(), false);
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('NODE RUNTIME WIRING TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
