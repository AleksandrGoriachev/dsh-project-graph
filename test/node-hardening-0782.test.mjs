#!/usr/bin/env node
/**
 * Задание 0782: hardening follow-up 0773/0774/0777/0778/0779/0780.
 *
 * Поведенческий тест каждого пункта: rate-limiter bucket sweep и whitelist
 * кодов audit; replay-null-guard approve и повторная сверка consent/current
 * state перед commitRecord; runtime-запрет traversal в folder; executor !=
 * approver по actorId; redaction sanitizer'ов без маскировки retention;
 * readOnly-authority для write/shell; enforcer без getActorAuthority
 * fail-closed; повторная доставка consent-granted при сбое emit после commit;
 * изоляция throw install-моста в router-panel; батч/кэш снимка install-панели;
 * executor-separation и consent-sha release-гейта.
 *
 * Изолирован: состояние в памяти, временные каталоги только
 * os.tmpdir()/pg-0782-* (удаляются в finally), сеть и живой store не
 * используются.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { API_PREFIX, createGraphRuntime, createWebHandler } from '../lib/api.js';
import {
  createHostConsent,
  createInventoryRateLimiter,
  sanitizeInventoryAudit,
} from '../lib/node-consent.js';
import {
  CHANGE_ERRORS,
  createNodeChangeService,
  fieldValueSha256,
} from '../lib/node-change.js';
import {
  artifactSha256,
  buildNodeInventory,
  nodeRefFromNode,
  templateSha256,
} from '../lib/node-inventory.js';
import {
  createNodeInstallService,
  normalizeFolder,
} from '../lib/node-install.js';
import {
  GUARD_ERRORS,
  createGuardAuditLog,
  createGuardEnforcer,
  evaluateShellRequest,
  evaluateWriteRequest,
  sanitizeGuardAudit,
} from '../lib/node-guards.js';
import {
  createNoticeAuditLog,
  sanitizeNoticeAudit,
} from '../lib/node-notice.js';
import {
  CONSENT_FLOW_ERRORS,
  createConsentFlow,
  createConsentFlowAuditLog,
  sanitizeConsentFlowAudit,
} from '../lib/node-consent-flow.js';
import {
  RELEASE_ERRORS,
  createReleaseGate,
} from '../lib/node-release-gate.js';

const WORKSPACE = 'example-workspace';
const DEPARTMENT = 'example-department';
const VERSION = ['1', '2', '0'].join('.');
const NEXT_VERSION = ['1', '3', '0'].join('.');
const NODE = 'analyst';
const NOW = '2026-12-23T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const PROMPT = 'Analyze the workspace read-only.';
const OVERRIDE_PROMPT = 'Local override prompt.';
const LEAK = 'LEAK-0782';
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
const ARTIFACT = Buffer.from('artifact-bytes', 'utf8');
const ARTIFACT_TWO = Buffer.from('artifact-bytes-v2', 'utf8');
const CATALOG = [{ id: 'deepseek', models: ['deepseek-v4.1-flash', 'glm-5.3-flash'] }];
const REQUIREMENTS = {
  curator: { required: true, peer: true, autoCreate: false },
  skillCritic: { external: true, autoCreate: false },
  auditor: { external: true, autoCreate: false },
};
const FULL_PEERS = { curator: true, skillCritic: true, auditor: true };
const FT = { actorId: 'ft-proposer', kind: 'ft', sessionId: 'ft-session', resolvedBy: 'host' };
const OWNER = { actorId: 'owner-1', kind: 'owner', sessionId: 'owner-session', resolvedBy: 'host' };
const STRUCTURE = { actorId: 'structure-1', kind: 'structure', sessionId: 'structure-session', resolvedBy: 'host' };
const HOST = { actorId: 'host-1', kind: 'host', sessionId: 'host-session', resolvedBy: 'host' };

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

function department(overrides = {}) {
  const { artifact = ARTIFACT, ...rest } = overrides;
  return {
    departmentId: DEPARTMENT,
    plugin: DEPARTMENT,
    departmentVersion: VERSION,
    pluginVersion: VERSION,
    template: TEMPLATE,
    artifact,
    capabilities: ['template', 'analysis'],
    requires: { 'dsh-project-graph': '>=1.1.0 <2.0.0', dsh: '>=0.2.2-rc.5 <0.4.0' },
    workspaceRequirements: REQUIREMENTS,
    artifactUrl: 'https://example.invalid/artifacts/example.tgz',
    lifecycle: { link: 'https://example.invalid/docs/lifecycle' },
    guardedPaths: ['skills/**'],
    ...rest,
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
    scope: baseScope(),
    targets: [{ workspace: WORKSPACE, departmentId: DEPARTMENT }],
    actions: ['read-only-analysis'],
    model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    estimate: { tokens: 10, cost: 0, currency: 'USD' },
    status: 'granted',
    at: '2026-12-23T10:00:00.000Z',
    by: 'owner-1',
    expiresAt: '2026-12-24T10:00:00.000Z',
    reason: 'install consent',
    idempotencyKey: 'consent-idem-' + (rest.consentId || '1'),
    ...rest,
  };
}

function makeInstallWorld(options = {}) {
  const world = {
    now: NOW_MS,
    actor: FT,
    records: options.records ? [...options.records] : [],
    library: options.library || [
      department(),
      department({ departmentVersion: NEXT_VERSION, pluginVersion: NEXT_VERSION, artifact: ARTIFACT_TWO }),
    ],
    consents: options.consents || [
      consent(),
      consent({ consentId: 'consent-2', pluginVersion: NEXT_VERSION, artifact: ARTIFACT_TWO }),
    ],
  };
  world.as = (actor) => { world.actor = actor; };
  world.service = createNodeInstallService({
    now: () => world.now,
    installedRecords: world.records,
    library: () => world.library,
    catalog: () => CATALOG,
    consents: () => world.consents,
    resolveActor: () => world.actor,
    getWorkspacePeers: () => FULL_PEERS,
    audit: options.audit,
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

async function installRun(world, request = installRequest()) {
  world.as(FT);
  const planned = await world.service.plan(request);
  assert.equal(planned.ok, true, 'install plan: ' + planned.code);
  world.as(OWNER);
  const approved = await world.service.approve({
    planId: planned.plan.planId,
    idempotencyKey: key('iapr'),
  });
  assert.equal(approved.ok, true, 'install approve: ' + approved.code);
  world.as(STRUCTURE);
  const result = await world.service.install({
    planId: planned.plan.planId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('iexec'),
  });
  return { plan: planned.plan, approval: approved.approval, result };
}

function releaseRule(overrides = {}) {
  return {
    approvalMode: 'per-release',
    approvalBy: OWNER.actorId,
    approvedAt: '2026-12-23T11:00:00.000Z',
    scope: {
      version: VERSION,
      contract: 'structure-integration',
      breaking: false,
      department: DEPARTMENT,
    },
    contractGate: { required: true, report: 'contract-gate-report.json' },
    autoPublish: false,
    ...overrides,
    scope: {
      version: VERSION,
      contract: 'structure-integration',
      breaking: false,
      department: DEPARTMENT,
      ...(overrides.scope || {}),
    },
    contractGate: {
      required: true,
      report: 'contract-gate-report.json',
      ...(overrides.contractGate || {}),
    },
  };
}

function gateReport() {
  return {
    ok: true,
    contract: 'structure-integration',
    version: '1.1.0',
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
}

function makeRelease(world, options = {}) {
  const state = { rule: releaseRule(options.rule) };
  const report = gateReport();
  const commits = [];
  const gate = createReleaseGate({
    now: () => world.now,
    resolveActor: () => world.actor,
    getReleaseRule: () => state.rule,
    getContractGateReport: () => ({ reportName: 'contract-gate-report.json', report }),
    getInstalledRecords: () => world.records,
    installService: world.service,
    getConsents: () => world.consents,
    getWorkspacePeers: () => FULL_PEERS,
    commitRelease: async (meta) => { commits.push(meta); return true; },
    audit: () => {},
  });
  return { gate, commits, state };
}

/* ------------------------------------------------------------------ */
/* 0773 R2/R4: bucket sweep и whitelist audit-кодов                     */
/* ------------------------------------------------------------------ */

await test('0773 R2: prune/sweep удаляет bucket устаревшего ключа без consume того же ключа', () => {
  let clock = 1000;
  const limiter = createInventoryRateLimiter({ burst: 2, windowMs: 1000, now: () => clock });
  assert.equal(limiter.consume(['actor:stale-node-1', 'target:t1']).ok, true);
  assert.equal(limiter.snapshot().some((row) => row.key === 'actor:stale-node-1'), true);
  clock += 1001;
  assert.equal(limiter.consume(['actor:fresh-node-2']).ok, true);
  const keys = limiter.snapshot().map((row) => row.key);
  assert.equal(keys.includes('actor:stale-node-1'), false, 'устаревший actor bucket удалён');
  assert.equal(keys.includes('target:t1'), false, 'устаревший target bucket удалён');
  assert.deepEqual(keys, ['actor:fresh-node-2']);
});

await test('0773 R4: sanitizeInventoryAudit пропускает code только из whitelist', () => {
  for (const code of ['consent-required', 'consent-revoked', 'rate-limited',
    'inventory-limit-exceeded', 'node-not-found', 'inventory-unavailable']) {
    assert.equal(sanitizeInventoryAudit({ code }).code, code, 'канонический код ' + code);
  }
  assert.equal(sanitizeInventoryAudit({ code: LEAK + ' prompt text' }).code, undefined);
  assert.equal(sanitizeInventoryAudit({ code: 'foreign-internal-error' }).code, undefined);
  assert.equal(sanitizeInventoryAudit({ prompt: LEAK, code: LEAK }).prompt, undefined);
});

/* ------------------------------------------------------------------ */
/* 0774 R3/R4: replay null-guard и TOCTOU recheck перед commit          */
/* ------------------------------------------------------------------ */

function changeLibraryEntry() {
  return {
    departmentId: DEPARTMENT,
    departmentVersion: VERSION,
    nodeId: NODE,
    classId: 'analyst',
    role: 'analyst',
    prompt: PROMPT,
    provider: 'deepseek',
    model: 'deepseek-v4.1-flash',
    agentPreset: 'readOnly',
    template: { nodes: [{ id: NODE, classId: 'analyst' }], edges: [] },
    artifact: ARTIFACT,
  };
}

function changeRecord() {
  return {
    plugin: 'example-plugin',
    version: VERSION,
    artifactSha256: artifactSha256(ARTIFACT),
    templateSha256: templateSha256({ nodes: [{ id: NODE, classId: 'analyst' }], edges: [] }),
    contract: 'structure-integration',
    structureContract: 1,
    baseline: { departmentId: DEPARTMENT, departmentVersion: VERSION },
    overrides: {},
    consentId: 'consent-1',
    status: 'installed',
    needsPeer: false,
    workspaceRequirements: REQUIREMENTS,
    workspace: WORKSPACE,
    folder: 'departments/example-department',
    uid: 'example-node-1',
    source: 'library',
    installedAt: NOW,
    updatedAt: NOW,
  };
}

function makeChangeService(options = {}) {
  const records = options.records || [changeRecord()];
  const consents = options.consents || [consent({
    pluginVersion: '1.1.0',
    targets: [{ workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: NODE }],
  })];
  const service = createNodeChangeService({
    now: () => NOW_MS,
    resolveActor: options.resolveActor || (({ operation }) => ({
      propose: FT, preview: FT, approve: OWNER, apply: STRUCTURE, rollback: STRUCTURE, revoke: OWNER,
    }[operation] || null)),
    installedRecords: options.getInstalledRecords || records,
    library: [changeLibraryEntry()],
    catalog: CATALOG,
    ...(options.getConsents ? { getConsents: options.getConsents } : { consents }),
    audit: options.audit || (() => {}),
    ...(options.commitInstalledRecord ? { commitInstalledRecord: options.commitInstalledRecord } : {}),
  });
  return { service, records, consents };
}

function changeRef(record) {
  const inventory = buildNodeInventory({
    workspace: WORKSPACE,
    generatedAt: NOW,
    library: [changeLibraryEntry()],
    installedRecords: [record],
    catalog: CATALOG,
  });
  const node = inventory.nodes.find((row) => row.nodeId === NODE
    && row.departmentId === DEPARTMENT && row.departmentVersion === VERSION);
  return nodeRefFromNode(node);
}

async function proposeModelChange(service) {
  const ref = changeRef(changeRecord());
  const change = {
    field: 'model',
    fromSha256: fieldValueSha256(ref.model),
    toSha256: fieldValueSha256('glm-5.3-flash'),
    to: 'glm-5.3-flash',
  };
  const proposed = await service.propose({
    idempotencyKey: key('propose'),
    nodeRef: ref,
    changes: [change],
    reason: 'change installed node config',
    evidenceRefs: ['evidence-1'],
  });
  assert.equal(proposed.ok, true, 'propose: ' + proposed.code);
  return proposed.proposal;
}

await test('0774 R3: approve replay при отсутствующем approval — idempotency-conflict, не TypeError', async () => {
  const { service } = makeChangeService();
  const proposal = await proposeModelChange(service);
  const approved = await service.approve({
    proposalId: proposal.proposalId,
    consentId: 'consent-1',
    idempotencyKey: 'approve-replay-guard',
  });
  assert.equal(approved.ok, true, approved.code);
  const hiddenId = approved.approval.approvalId;
  const originalGet = Map.prototype.get;
  Map.prototype.get = function patchedGet(mapKey) {
    if (mapKey === hiddenId) return undefined;
    return originalGet.call(this, mapKey);
  };
  let replay;
  try {
    replay = await service.approve({
      proposalId: proposal.proposalId,
      consentId: 'consent-1',
      idempotencyKey: 'approve-replay-guard',
    });
  } finally {
    Map.prototype.get = originalGet;
  }
  assert.equal(replay.ok, false);
  assert.equal(replay.code, CHANGE_ERRORS.IDEMPOTENCY_CONFLICT);
});

await test('0774 R4: мутация consent/current state после первичных проверок — отказ без commit', async () => {
  let armed = false;
  let consentReads = 0;
  let commits = 0;
  const consents = [consent({
    pluginVersion: '1.1.0',
    targets: [{ workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: NODE }],
  })];
  const records = [changeRecord()];
  const { service } = makeChangeService({
    getConsents: async () => {
      if (armed) {
        consentReads += 1;
        if (consentReads >= 2) return [{ ...consents[0], status: 'revoked' }];
      }
      return consents;
    },
    commitInstalledRecord: async ({ next }) => { commits += 1; records[0] = next; },
  });
  const proposal = await proposeModelChange(service);
  const approved = await service.approve({
    proposalId: proposal.proposalId,
    consentId: 'consent-1',
    idempotencyKey: key('approve-toctou'),
  });
  assert.equal(approved.ok, true, approved.code);
  const before = JSON.parse(JSON.stringify(records));
  armed = true;
  consentReads = 0;
  const denied = await service.apply({
    proposalId: proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('apply-toctou'),
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, CHANGE_ERRORS.CONSENT_REVOKED);
  assert.equal(commits, 0);
  assert.deepEqual(records, before);

  let armedState = false;
  let recordReads = 0;
  let commitsState = 0;
  const recordsState = [changeRecord()];
  const { service: serviceState } = makeChangeService({
    records: recordsState,
    getInstalledRecords: async () => {
      if (armedState) {
        recordReads += 1;
        if (recordReads >= 2) {
          const changed = JSON.parse(JSON.stringify(recordsState[0]));
          changed.updatedAt = '2026-12-23T12:00:01.000Z';
          return [changed];
        }
      }
      return recordsState;
    },
    commitInstalledRecord: async ({ next }) => { commitsState += 1; recordsState[0] = next; },
  });
  const proposalState = await proposeModelChange(serviceState);
  const approvedState = await serviceState.approve({
    proposalId: proposalState.proposalId,
    consentId: 'consent-1',
    idempotencyKey: key('approve-toctou-state'),
  });
  assert.equal(approvedState.ok, true, approvedState.code);
  const beforeState = JSON.parse(JSON.stringify(recordsState));
  armedState = true;
  recordReads = 0;
  const deniedState = await serviceState.apply({
    proposalId: proposalState.proposalId,
    approvalId: approvedState.approval.approvalId,
    idempotencyKey: key('apply-toctou-state'),
  });
  assert.equal(deniedState.ok, false);
  assert.equal(deniedState.code, CHANGE_ERRORS.BASELINE_CHANGED);
  assert.equal(commitsState, 0);
  assert.deepEqual(recordsState, beforeState);
});

/* ------------------------------------------------------------------ */
/* 0777: traversal runtime, executor != approver                        */
/* ------------------------------------------------------------------ */

await test('FU-0777-3: traversal a/../b в folder отклоняется runtime до записи', async () => {
  assert.equal(normalizeFolder('a/../b').ok, false);
  assert.equal(normalizeFolder('departments/x/../y').ok, false);
  const world = makeInstallWorld();
  world.as(FT);
  const planned = await world.service.plan(installRequest({ folder: 'a/../b' }));
  assert.equal(planned.ok, false);
  assert.equal(planned.code, 'folder-invalid');
  assert.equal(world.records.length, 0, 'traversal не пишет installed record');
});

await test('FU-0777-1: executor не может быть approver по actorId', async () => {
  const world = makeInstallWorld();
  const hostApprover = {
    actorId: 'host-approver-0782',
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
  world.as({ ...STRUCTURE, actorId: hostApprover.actorId });
  const denied = await world.service.install({
    planId: planned.plan.planId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('exec-same-approver'),
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'actor-forbidden');
  assert.equal(world.records.length, 0);
});

/* ------------------------------------------------------------------ */
/* 0778: redaction/readOnly/enforcer/consent-granted retry              */
/* ------------------------------------------------------------------ */

function guardDepartment() {
  return {
    departmentId: DEPARTMENT,
    name: 'Example department',
    version: VERSION,
    structureContract: 1,
    requires: { 'dsh-project-graph': '>=1.1.0 <2.0.0', dsh: '>=0.2.2-rc.5 <0.4.0' },
    capabilities: ['template', 'analysis', 'notice', 'automation'],
    template: {
      nodes: [
        {
          id: 'coordinator', classId: 'coordinator', role: 'coordinator',
          prompt: PROMPT, model: 'deepseek-v4.1-flash', agentPreset: 'standard',
        },
        {
          id: 'analyst', classId: 'analyst', role: 'analyst',
          prompt: PROMPT, model: 'deepseek-v4.1-flash', agentPreset: 'readOnly',
        },
      ],
      edges: [],
    },
    scope: { editStructure: false },
    roles: {
      analysis: { readOnly: true, writeTools: false, shellWrite: false, agentPreset: 'readOnly' },
    },
    guards: [{
      guardId: 'skills-write',
      protectedPaths: ['skills/**', 'presets/**'],
      writers: ['curator'],
      capabilities: ['writeSkills'],
      requiredCapability: 'writeSkills',
      writeGate: true,
      shellGate: true,
      nonWriterPreset: 'readOnly',
      shellNonWriterPreset: 'readOnly',
    }],
    workspaceRequirements: REQUIREMENTS,
    notice: { installNoteId: 'a'.repeat(64), singleNotification: true },
    actorContext: {
      sessionId: 'host-session', runId: 'host-run', nodeId: 'coordinator',
      classId: 'coordinator', department: DEPARTMENT, scope: 'workspace', resolvedBy: 'host',
    },
    ui: { slot: 'structure-integration', phase: 2 },
  };
}

function guardActor(overrides = {}) {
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

await test('FU-0778-1: redaction audit без маскировки retention и прямые sanitize-ассерты', () => {
  const departmentValue = guardDepartment();
  const guardLog = createGuardAuditLog({ limit: 3 });
  guardLog.write({ at: NOW, operation: 'poisoned', result: 'ok', prompt: LEAK, credentials: LEAK });
  guardLog.write({ at: NOW, operation: 'b', result: 'ok', command: 'rm x' });
  guardLog.write({ at: NOW, operation: 'c', result: 'denied', code: 'write-forbidden', path: '/secret' });
  assert.equal(guardLog.length(), 3);
  const guardEntries = guardLog.entries();
  assert.equal(guardEntries.some((entry) => entry.operation === 'poisoned'), true,
    'poisoned-запись не вытолкнута retention');
  assert.equal(JSON.stringify(guardEntries).includes(LEAK), false);
  assert.equal(JSON.stringify(guardEntries).includes('/secret'), false);
  const guardDirect = sanitizeGuardAudit({
    operation: 'x', result: 'ok', prompt: LEAK, credentials: LEAK, path: '/a', command: 'rm -rf skills',
  });
  assert.equal(guardDirect.prompt, undefined);
  assert.equal(guardDirect.credentials, undefined);
  assert.equal(guardDirect.path, undefined);
  assert.equal(guardDirect.command, undefined);

  const noticeLog = createNoticeAuditLog({ limit: 3 });
  noticeLog.write({ at: NOW, event: 'notify', result: 'ok', secret: LEAK, prompt: LEAK });
  noticeLog.write({ at: NOW, event: 'send', result: 'ok' });
  noticeLog.write({ at: NOW, event: 'dismiss', result: 'denied', code: 'notice-expired' });
  assert.equal(noticeLog.length(), 3);
  assert.equal(noticeLog.entries().some((entry) => entry.event === 'notify'), true);
  assert.equal(JSON.stringify(noticeLog.entries()).includes(LEAK), false);
  const noticeDirect = sanitizeNoticeAudit({ event: 'x', prompt: LEAK, secret: LEAK });
  assert.equal(noticeDirect.prompt, undefined);
  assert.equal(noticeDirect.secret, undefined);

  const consentLog = createConsentFlowAuditLog({ limit: 3 });
  consentLog.write({ at: NOW, operation: 'grant', result: 'ok', reason: LEAK, prompt: LEAK });
  consentLog.write({ at: NOW, operation: 'revoke', result: 'ok' });
  consentLog.write({ at: NOW, operation: 'grant', result: 'denied', code: 'actor-forbidden' });
  assert.equal(consentLog.length(), 3);
  assert.equal(consentLog.entries().some((entry) => entry.operation === 'grant' && entry.result === 'ok'), true);
  assert.equal(JSON.stringify(consentLog.entries()).includes(LEAK), false);
  const consentDirect = sanitizeConsentFlowAudit({ operation: 'grant', prompt: LEAK, secret: LEAK });
  assert.equal(consentDirect.prompt, undefined);
  assert.equal(consentDirect.secret, undefined);
  assert.equal(departmentValue.departmentId, DEPARTMENT);
});

await test('FU-0778-2: readOnly-authority запрещает write и shell-write даже curator-классу', () => {
  const departmentValue = guardDepartment();
  const curator = guardActor({ sessionId: 'curator-session', nodeId: 'curator-1', classId: 'coordinator' });
  const readOnlyAuthority = { role: 'curator', capabilities: ['writeSkills'], readOnly: true };
  const write = evaluateWriteRequest({
    department: departmentValue,
    workspace: WORKSPACE,
    actorContext: curator,
    authority: readOnlyAuthority,
    targetPath: 'skills/a.md',
  });
  assert.equal(write.ok, false);
  assert.equal(write.code, GUARD_ERRORS.READ_ONLY_ROLE);
  const shell = evaluateShellRequest({
    department: departmentValue,
    workspace: WORKSPACE,
    actorContext: curator,
    authority: readOnlyAuthority,
    command: 'rm -rf skills/a.md',
  });
  assert.equal(shell.ok, false);
  assert.equal(shell.code, GUARD_ERRORS.SHELL_WRITE_FORBIDDEN);
});

await test('FU-0778-3: enforcer без getActorAuthority не доверяет request.authority', async () => {
  const departmentValue = guardDepartment();
  const worker = guardActor({ nodeId: 'worker-1', classId: 'worker' });
  const forged = {
    targetPath: 'skills/a.md',
    actorContext: guardActor({ sessionId: 'owner-session', nodeId: 'owner', classId: 'coordinator' }),
    authority: { role: 'curator', capabilities: ['writeSkills'] },
    role: 'curator',
    capabilities: ['writeSkills'],
  };
  const withSettings = createGuardEnforcer({
    department: departmentValue,
    workspace: WORKSPACE,
    resolveActorContext: () => worker,
    actorAuthority: { role: 'worker', capabilities: [] },
  });
  const deniedWrite = await withSettings.authorizeWrite(forged);
  assert.equal(deniedWrite.ok, false);
  assert.equal(deniedWrite.code, GUARD_ERRORS.WRITE_FORBIDDEN);
  const deniedShell = await withSettings.authorizeShell({
    ...forged, command: 'rm -rf skills/a.md',
  });
  assert.equal(deniedShell.ok, false);
  assert.equal(deniedShell.code, GUARD_ERRORS.SHELL_WRITE_FORBIDDEN);
  const noAuthority = createGuardEnforcer({
    department: departmentValue,
    workspace: WORKSPACE,
    resolveActorContext: () => worker,
  });
  const deniedNoAuthority = await noAuthority.authorizeWrite(forged);
  assert.equal(deniedNoAuthority.ok, false);
  assert.equal(deniedNoAuthority.code, GUARD_ERRORS.WRITE_FORBIDDEN);
});

await test('FU-0778-4: consent-granted event переотправляется retry после сбоя emit', async () => {
  let attempts = 0;
  const delivered = [];
  const consents = [];
  const owner = guardActor({ sessionId: 'owner-session', nodeId: 'owner', classId: 'coordinator', scope: 'workspace' });
  const flow = createConsentFlow({
    consents,
    resolveActorContext: () => owner,
    isOwner: ({ actorContext }) => actorContext.sessionId === 'owner-session',
    now: () => new Date(NOW_MS),
    emitEvent: (event) => {
      attempts += 1;
      if (attempts <= 2) throw new Error('event sink down');
      delivered.push(event);
    },
    audit: () => {},
  });
  const request = {
    consentId: 'consent-1',
    departmentId: DEPARTMENT,
    pluginVersion: VERSION,
    artifactSha256: 'a'.repeat(64),
    structureContract: 1,
    scope: baseScope(),
    targets: [{ workspace: WORKSPACE }],
    actions: ['read-only-analysis'],
    model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    estimate: { tokens: 100, cost: 0, currency: 'USD' },
    reason: 'owner grant',
    idempotencyKey: 'grant-event-retry',
  };
  const first = await flow.grant(request);
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.emitted, false);
  assert.equal(first.event, null);
  assert.equal(consents.length, 1);
  assert.equal(delivered.length, 0);
  const retry = await flow.grant(request);
  assert.equal(retry.ok, true);
  assert.equal(retry.replayed, true);
  assert.equal(retry.emitted, false);
  assert.equal(delivered.length, 0);
  const redelivered = await flow.grant(request);
  assert.equal(redelivered.ok, true);
  assert.equal(redelivered.replayed, true);
  assert.equal(redelivered.emitted, true);
  assert.equal(redelivered.event.type, 'consent-granted');
  assert.equal(delivered.length, 1);
  const done = await flow.grant(request);
  assert.equal(done.emitted, false, 'доставленное событие не дублируется');
  assert.equal(done.event, null);
  assert.equal(delivered.length, 1);
  assert.equal(consents.length, 1);
});

/* ------------------------------------------------------------------ */
/* 0779: router-panel try/catch и батч/кэш снимка install-панели        */
/* ------------------------------------------------------------------ */

await test('FU-0779-2: throw install-моста изолирован — /api/graph и POST без 500/error.message', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0782-router-'));
  const root = path.join(base, 'project');
  const store = path.join(base, 'store');
  const previousStore = process.env.DSH_PROJECT_GRAPH_STORE;
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
    fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
      version: 1,
      models: { work: { provider: 'opencode', model: 'deepseek-v4.1-flash' } },
      nodes: [{ id: 'coordinator', role: 'координатор', brief: 'ведёт работу', model: 'work' }],
      edges: [],
      folders: [],
    }, null, 2));
    const runtime = createGraphRuntime({ roots: [root], me: 'structure' });
    runtime.fetchStructureRelease = async () => ({
      ok: true,
      json: async () => ({ tag_name: 'v1.0.102', published_at: new Date().toISOString() }),
    });
    runtime.nodeInstallPanelTarget = { workspace: WORKSPACE };
    Object.defineProperty(runtime, 'nodeInstallService', {
      configurable: true,
      get() { throw new Error('SECRET_BOOM_0782'); },
    });
    const handler = createWebHandler(runtime);
    const query = '?root=' + encodeURIComponent(root);
    const invoke = (method, url, body) => {
      const res = {
        status: 0, body: null, writableEnded: false,
        writeHead(status) { this.status = status; },
        end(value) { this.body = JSON.parse(String(value)); this.writableEnded = true; },
      };
      const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
      req.method = method;
      req.url = url;
      req.socket = { remoteAddress: '127.0.0.1' };
      return Promise.resolve(handler(req, res)).then(() => res);
    };
    const graph = await invoke('GET', API_PREFIX + '/api/graph' + query);
    assert.equal(graph.status, 200, JSON.stringify(graph.body));
    assert.equal(graph.body.nodeInstall.state, 'error');
    assert.equal(graph.body.nodeInstall.code, 'install-unavailable');
    assert.equal(JSON.stringify(graph.body).includes('SECRET_BOOM_0782'), false);
    const post = await invoke('POST', API_PREFIX + '/api/node-install',
      JSON.stringify({ action: 'plan', operation: 'install' }));
    assert.equal(post.status, 200, JSON.stringify(post.body));
    assert.deepEqual(post.body, { ok: false, code: 'install-unavailable' });
    assert.equal(JSON.stringify(post.body).includes('SECRET_BOOM_0782'), false);
  } finally {
    if (previousStore === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previousStore;
    fs.rmSync(base, { recursive: true, force: true });
  }
});

await test('FU-0779-3: снимок install-панели батчит doctor и кэширует consent', async () => {
  const { nodeInstallPanelFor } = await import('../lib/api/node-install-panel.js');
  let inFlight = 0;
  let maxInFlight = 0;
  let doctorCalls = 0;
  const nodeItem = (nodeId) => ({
    workspace: WORKSPACE,
    departmentId: DEPARTMENT,
    departmentVersion: VERSION,
    nodeId,
    classId: 'analyst',
    role: 'analyst',
    configSha256: 'a'.repeat(64),
  });
  const service = {
    async inventory() {
      return {
        ok: true,
        workspace: WORKSPACE,
        inventory: {
          workspace: WORKSPACE,
          nodes: [nodeItem('node-a'), nodeItem('node-b'), nodeItem('node-c')],
          libraryEntries: [],
          generatedAt: NOW,
        },
      };
    },
    async listLibrary() { return { ok: true, entries: [] }; },
    async doctor() {
      doctorCalls += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return {
        ok: true,
        status: 'ready',
        needsPeer: false,
        missingPeers: [],
        problems: [],
        record: { status: 'installed', consentId: 'consent-1' },
      };
    },
  };
  const consentCalls = [];
  const runtime = {
    nodeInstallService: service,
    consentFlow: {
      async get(id) { consentCalls.push(['get', id]); return consent({ consentId: id }); },
      async state(id) { consentCalls.push(['state', id]); return 'active'; },
    },
    nodeInstallPanelTarget: { workspace: WORKSPACE },
    getNodeInstallRestartRequired: () => false,
  };
  const snapshot = await nodeInstallPanelFor(runtime);
  assert.equal(snapshot.installed.length, 3);
  assert.equal(doctorCalls, 3);
  assert.ok(maxInFlight > 1, 'doctor-вызовы идут батчем');
  assert.deepEqual(consentCalls, [['get', 'consent-1'], ['state', 'consent-1']],
    'consent с тем же consentId читается один раз на снимок');
});

/* ------------------------------------------------------------------ */
/* 0780 R1/R2: executor separation и consent-sha                        */
/* ------------------------------------------------------------------ */

await test('FU-0780 R1: publish от actor с actorId approver — ACTOR_FORBIDDEN', async () => {
  const world = makeInstallWorld();
  const { gate, commits } = makeRelease(world);
  world.as(STRUCTURE);
  const planned = await gate.plan({ artifactSha256: artifactSha256(ARTIFACT) });
  assert.equal(planned.ok, true, planned.code);
  world.as(OWNER);
  const approved = await gate.approve({
    planId: planned.plan.planId,
    idempotencyKey: key('apr-exec'),
  });
  assert.equal(approved.ok, true, approved.code);
  world.as({ ...STRUCTURE, actorId: OWNER.actorId });
  const denied = await gate.publish({
    planId: planned.plan.planId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('pub-exec'),
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, RELEASE_ERRORS.ACTOR_FORBIDDEN);
  assert.equal(commits.length, 0);
  assert.equal(await gate.currentRelease(), null);
  assert.equal(gate.getApproval(approved.approval.approvalId).status, 'approved');
});

await test('FU-0780 R1: rollback от actor с actorId approver — ACTOR_FORBIDDEN, история не тронута', async () => {
  const world = makeInstallWorld();
  const { gate, commits, state } = makeRelease(world);
  const v1 = await installRun(world, installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  assert.equal(v1.result.ok, true, v1.result.code);
  world.as(STRUCTURE);
  const p1 = await gate.plan({
    artifactSha256: artifactSha256(ARTIFACT),
    installChangeId: v1.result.changeId,
  });
  assert.equal(p1.ok, true, p1.code);
  world.as(OWNER);
  const a1 = await gate.approve({ planId: p1.plan.planId, idempotencyKey: key('r1-apr') });
  assert.equal(a1.ok, true, a1.code);
  world.as(STRUCTURE);
  const pub1 = await gate.publish({
    planId: p1.plan.planId,
    approvalId: a1.approval.approvalId,
    idempotencyKey: key('r1-pub'),
  });
  assert.equal(pub1.ok, true, pub1.code);

  state.rule = releaseRule({ scope: { version: NEXT_VERSION } });
  const v2 = await (async () => {
    world.as(FT);
    const planned = await world.service.plan({
      operation: 'update',
      workspace: WORKSPACE,
      departmentId: DEPARTMENT,
      departmentVersion: NEXT_VERSION,
      source: 'library',
      uid: 'inst-1',
      consentId: 'consent-2',
    });
    assert.equal(planned.ok, true, 'update plan: ' + planned.code);
    world.as(OWNER);
    const approved = await world.service.approve({
      planId: planned.plan.planId,
      idempotencyKey: key('u2-apr'),
    });
    assert.equal(approved.ok, true, 'update approve: ' + approved.code);
    world.as(STRUCTURE);
    return world.service.update({
      planId: planned.plan.planId,
      approvalId: approved.approval.approvalId,
      idempotencyKey: key('u2-exec'),
    });
  })();
  assert.equal(v2.ok, true, v2.code);
  world.as(STRUCTURE);
  const p2 = await gate.plan({
    artifactSha256: artifactSha256(ARTIFACT_TWO),
    installChangeId: v2.changeId,
  });
  assert.equal(p2.ok, true, p2.code);
  world.as(OWNER);
  const a2 = await gate.approve({ planId: p2.plan.planId, idempotencyKey: key('r2-apr') });
  assert.equal(a2.ok, true, a2.code);
  world.as(STRUCTURE);
  const pub2 = await gate.publish({
    planId: p2.plan.planId,
    approvalId: a2.approval.approvalId,
    idempotencyKey: key('r2-pub'),
  });
  assert.equal(pub2.ok, true, pub2.code);

  state.rule = releaseRule({ scope: { version: VERSION } });
  world.as(STRUCTURE);
  const rollbackPlan = await gate.plan({ kind: 'rollback' });
  assert.equal(rollbackPlan.ok, true, 'rollback plan: ' + rollbackPlan.code);
  world.as(OWNER);
  const rollbackApproval = await gate.approve({
    planId: rollbackPlan.plan.planId,
    idempotencyKey: key('rb-apr'),
  });
  assert.equal(rollbackApproval.ok, true, rollbackApproval.code);
  const commitsBefore = commits.length;
  const recordsBefore = JSON.parse(JSON.stringify(world.records));
  world.as({ ...HOST, actorId: OWNER.actorId });
  const denied = await gate.rollback({
    planId: rollbackPlan.plan.planId,
    approvalId: rollbackApproval.approval.approvalId,
    idempotencyKey: key('rb-exec'),
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, RELEASE_ERRORS.ACTOR_FORBIDDEN);
  assert.equal(commits.length, commitsBefore);
  assert.deepEqual(world.records, recordsBefore);
  assert.equal(gate.getApproval(rollbackApproval.approval.approvalId).status, 'approved');
});

await test('FU-0780 R2: мутация non-status поля consent после approve — CONSENT_MISMATCH', async () => {
  const world = makeInstallWorld();
  const installed = await installRun(world, installRequest({
    overrides: { nodes: { analyst: { prompt: OVERRIDE_PROMPT } } },
  }));
  assert.equal(installed.result.ok, true, installed.result.code);
  const { gate, commits } = makeRelease(world);
  world.as(STRUCTURE);
  const planned = await gate.plan({
    artifactSha256: artifactSha256(ARTIFACT),
    installChangeId: installed.result.changeId,
  });
  assert.equal(planned.ok, true, planned.code);
  world.as(OWNER);
  const approved = await gate.approve({
    planId: planned.plan.planId,
    idempotencyKey: key('apr-consent-sha'),
  });
  assert.equal(approved.ok, true, approved.code);
  world.consents[0].reason = 'mutated non-status field after approval';
  world.as(STRUCTURE);
  const denied = await gate.publish({
    planId: planned.plan.planId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('pub-consent-sha'),
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, RELEASE_ERRORS.CONSENT_MISMATCH);
  assert.equal(commits.length, 0);
  assert.equal(await gate.currentRelease(), null);
  assert.equal(gate.getApproval(approved.approval.approvalId).status, 'approved');
});

/* ------------------------------------------------------------------ */
/* Итог                                                                */
/* ------------------------------------------------------------------ */

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('NODE HARDENING 0782 TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
if (failures.length > 0) process.exitCode = 1;
