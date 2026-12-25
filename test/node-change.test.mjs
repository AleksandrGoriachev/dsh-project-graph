/**
 * Задание 0774: proposal FT -> approval владельца -> apply/audit Structure.
 *
 * Тест изолирован: фикстуры в памяти, временный каталог только os.tmpdir() и
 * удаляется после проверок; сеть и живой store не используются. Проверяются:
 * read-only proposal/неизменяемость; exact plan и before/after hashes;
 * owner/host approval и разделение proposer/approver/executor; отказы без/
 * чужая/просроченная/отозванная/подменённая approval; consent active+unchanged;
 * TOCTOU и concurrent edits; immutable idempotency; новая версия installed
 * record/overrides; rollback; audit без prompt/raw/credentials; атомарность
 * commit (partial failure не оставляет следа).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  artifactSha256,
  buildNodeInventory,
  nodeRefFromNode,
  promptSha256 as promptHash,
  templateSha256,
} from '../lib/node-inventory.js';
import {
  CHANGE_ERRORS,
  DEFAULT_APPROVAL_TTL_MS,
  createNodeChangeAuditLog,
  createNodeChangeService,
  fieldValueSha256,
  planSha256Of,
  proposalSha256Of,
  sanitizeNodeChangeAudit,
  validateApprovalArtifact,
  validateNodeRef,
  validateProposalArtifact,
} from '../lib/node-change.js';

const NOW = '2026-12-23T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const WORKSPACE = 'example-workspace';
const DEPARTMENT = 'example-department';
const NODE = 'analyst';
const VERSION = ['1', '2', '0'].join('.');
const PROMPT = 'Базовый prompt аналитика.';
const PROMPT_TWO = 'Новый prompt аналитика: проверь выводы.';
const TEMPLATE = { nodes: [{ id: 'analyst', classId: 'analyst' }], edges: [] };
const ARTIFACT = Buffer.from('artifact-bytes', 'utf8');
const SHA = 'a'.repeat(64);
const CATALOG = [
  { id: 'deepseek', models: ['deepseek-v4.1-flash', 'glm-5.3-flash'] },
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

let keySeq = 0;
function key(prefix = 'idem') {
  keySeq += 1;
  return prefix + '-' + keySeq;
}

const PROPOSER = { actorId: 'ft-proposer', kind: 'ft', sessionId: 'ft-session', resolvedBy: 'host' };
const OWNER = { actorId: 'owner-1', kind: 'owner', authority: 'owner', sessionId: 'owner-session', resolvedBy: 'host' };
const EXECUTOR = { actorId: 'structure-1', kind: 'structure', sessionId: 'structure-session', resolvedBy: 'host' };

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

function libraryEntry(overrides = {}) {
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
    template: TEMPLATE,
    artifact: ARTIFACT,
    ...overrides,
  };
}

function installedRecord(overrides = {}) {
  const { overrides: nodeOverrides = {}, ...rest } = overrides;
  return {
    plugin: 'example-plugin',
    version: VERSION,
    artifactSha256: artifactSha256(ARTIFACT),
    templateSha256: templateSha256(TEMPLATE),
    contract: 'structure-integration',
    structureContract: 1,
    baseline: { departmentId: DEPARTMENT, departmentVersion: VERSION },
    overrides: nodeOverrides,
    consentId: 'consent-1',
    status: 'installed',
    needsPeer: false,
    workspaceRequirements: {
      curator: { required: true, peer: true, autoCreate: false },
      skillCritic: { external: true, autoCreate: false },
      auditor: { external: true, autoCreate: false },
    },
    workspace: WORKSPACE,
    folder: 'departments/example-department',
    uid: 'example-node-1',
    source: 'library',
    installedAt: NOW,
    updatedAt: NOW,
    ...rest,
  };
}

function consent(overrides = {}, scopeOverrides = {}) {
  return {
    consentId: 'consent-1',
    departmentId: DEPARTMENT,
    pluginVersion: '1.1.0',
    artifactSha256: SHA,
    structureContract: 1,
    scope: baseScope(scopeOverrides),
    targets: [{ workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: NODE }],
    actions: ['read-only-analysis'],
    model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    estimate: { tokens: 10, cost: 0, currency: 'USD' },
    status: 'granted',
    at: '2026-12-23T10:00:00.000Z',
    by: 'owner-1',
    expiresAt: '2026-12-24T10:00:00.000Z',
    reason: 'node metadata for change approval',
    idempotencyKey: 'consent-idem-1',
    ...overrides,
  };
}

function currentRef(record) {
  const inventory = buildNodeInventory({
    workspace: WORKSPACE,
    generatedAt: NOW,
    library: [libraryEntry()],
    installedRecords: [record],
    catalog: CATALOG,
  });
  const node = inventory.nodes.find((row) => row.nodeId === NODE
    && row.departmentId === DEPARTMENT && row.departmentVersion === VERSION);
  return nodeRefFromNode(node);
}

function modelChange(ref, model = 'glm-5.3-flash') {
  return {
    field: 'model',
    fromSha256: fieldValueSha256(ref.model),
    toSha256: fieldValueSha256(model),
    to: model,
  };
}

function promptChange(ref, prompt = PROMPT_TWO) {
  return {
    field: 'prompt',
    fromSha256: ref.promptSha256,
    toSha256: promptHash(prompt),
    to: prompt,
  };
}

function classChange(ref, classId) {
  return {
    field: 'classId',
    fromSha256: fieldValueSha256(ref.classId),
    toSha256: fieldValueSha256(classId),
    to: classId,
  };
}

function makeService(options = {}) {
  const records = options.records || [installedRecord()];
  const consents = options.consents || [consent()];
  const audit = options.audit || [];
  let now = options.nowMs ?? NOW_MS;
  const actors = {
    propose: PROPOSER,
    preview: PROPOSER,
    approve: OWNER,
    apply: EXECUTOR,
    rollback: EXECUTOR,
    revoke: OWNER,
    ...(options.actors || {}),
  };
  const resolveActor = options.resolveActor || (({ operation }) => actors[operation] ?? null);
  const auditSink = options.auditSink
    ? (entry) => { audit.push(entry); options.auditSink(entry); }
    : (entry) => audit.push(entry);
  const service = createNodeChangeService({
    now: () => now,
    resolveActor,
    installedRecords: records,
    library: options.library || [libraryEntry()],
    catalog: options.catalog || CATALOG,
    consents,
    audit: auditSink,
    ...(options.serviceOptions || {}),
  });
  return {
    service,
    records,
    consents,
    audit,
    clock: { advance: (ms) => { now += ms; }, set: (value) => { now = value; }, get: () => now },
  };
}

function proposeReq(ref, changes, overrides = {}) {
  const req = {
    idempotencyKey: overrides.idempotencyKey ?? key('propose'),
    nodeRef: ref,
    changes,
    reason: overrides.reason ?? 'change installed node config',
    evidenceRefs: overrides.evidenceRefs ?? ['evidence-1'],
  };
  return { ...req, ...(overrides.extra || {}) };
}

async function cycle(env, changes, overrides = {}) {
  const ref = currentRef(env.records[0]);
  const proposed = await env.service.propose(proposeReq(ref, changes, overrides));
  assert.equal(proposed.ok, true, 'propose: ' + proposed.code);
  const approved = await env.service.approve({
    proposalId: proposed.proposal.proposalId,
    consentId: overrides.consentId ?? 'consent-1',
    idempotencyKey: key('approve'),
    ...(overrides.approve || {}),
  });
  assert.equal(approved.ok, true, 'approve: ' + approved.code);
  const applied = await env.service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: overrides.applyKey ?? key('apply'),
  });
  return { ref, proposal: proposed.proposal, approval: approved.approval, applied };
}

/* ------------------------------------------------------------------ */
/* 1. Proposal: read-only неизменяемый артефакт с exact plan            */
/* ------------------------------------------------------------------ */

await test('proposal: FT создаёт неизменяемый read-only артефакт, installed record не меняется', async () => {
  const env = makeService();
  const ref = currentRef(env.records[0]);
  const beforeRecords = JSON.parse(JSON.stringify(env.records));
  const proposed = await env.service.propose(proposeReq(ref, [modelChange(ref)], {
    reason: 'switch model for analyst',
    evidenceRefs: ['anchor-a2', 'criteria-c1'],
  }));
  assert.equal(proposed.ok, true, proposed.code);
  assert.equal(proposed.replayed, false);
  const proposal = proposed.proposal;
  assert.equal(proposal.kind, 'node-change-proposal');
  assert.match(proposal.proposalId, /^pcp-[a-f0-9]{16}$/u);
  assert.equal(proposal.nodeRef.model, ref.model);
  assert.equal(proposal.changes.length, 1);
  assert.equal(proposal.changes[0].fromSha256, fieldValueSha256(ref.model));
  assert.equal(proposal.changes[0].toSha256, fieldValueSha256('glm-5.3-flash'));
  assert.deepEqual(proposal.evidenceRefs, ['anchor-a2', 'criteria-c1']);
  assert.equal(proposal.createdBy.actorId, 'ft-proposer');
  assert.equal(proposal.createdBy.resolvedBy, 'host');
  assert.equal(proposal.createdAt, NOW);
  assert.equal(proposal.plan.baseline.configSha256, ref.configSha256);
  assert.equal(proposal.plan.configSha256, ref.configSha256);
  assert.equal(proposal.plan.target.nodeId, NODE);
  assert.deepEqual(proposal.plan.actions, [{
    field: 'model',
    fromSha256: fieldValueSha256(ref.model),
    toSha256: fieldValueSha256('glm-5.3-flash'),
  }]);
  assert.equal(proposal.plan.after.configSha256.length, 64);
  assert.notEqual(proposal.plan.after.configSha256, ref.configSha256);
  assert.equal(proposal.plan.afterNodeRef.model, 'glm-5.3-flash');
  assert.equal(proposal.proposalSha256, proposalSha256Of(proposal));
  assert.equal(proposal.plan.planSha256, planSha256Of(proposal.plan));
  assert.deepEqual(env.records, beforeRecords, 'propose не пишет installed record');
  assert.ok(Object.isFrozen(proposal));
  assert.ok(Object.isFrozen(proposal.changes[0]));
  assert.throws(() => { proposal.reason = 'tampered'; }, TypeError);
  assert.equal(validateProposalArtifact(proposal).ok, true);
  const tampered = { ...proposal, reason: 'tampered' };
  assert.equal(validateProposalArtifact(tampered).ok, false, 'подмена proposal ломает digest');
});

await test('proposal: preview read-only, детерминированный exact plan без записи', async () => {
  const env = makeService();
  const ref = currentRef(env.records[0]);
  const beforeRecords = JSON.parse(JSON.stringify(env.records));
  const changes = [modelChange(ref)];
  const first = await env.service.preview({ nodeRef: ref, changes });
  assert.equal(first.ok, true, first.code);
  assert.equal(first.writes, false);
  assert.equal(first.preview.planSha256.length, 64);
  assert.equal(first.preview.afterNodeRef.model, 'glm-5.3-flash');
  const second = await env.service.preview({ nodeRef: ref, changes });
  assert.equal(second.preview.planSha256, first.preview.planSha256);
  assert.deepEqual(env.records, beforeRecords);
  const bad = await env.service.preview({ nodeRef: ref, changes: [modelChange(ref, 'no-such-model')] });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'model-unresolved');
  assert.deepEqual(env.records, beforeRecords);
});

await test('proposal: неизвестные field/класс/модель, битый и устаревший nodeRef отклоняются', async () => {
  const env = makeService();
  const ref = currentRef(env.records[0]);
  const unknownField = await env.service.propose(proposeReq(ref, [{
    field: 'rawPromptDump', fromSha256: 'a'.repeat(64), toSha256: 'b'.repeat(64),
  }]));
  assert.equal(unknownField.ok, false);
  assert.equal(unknownField.code, CHANGE_ERRORS.CHANGE_FIELD_UNKNOWN);
  const unknownClass = await env.service.propose(proposeReq(ref, [classChange(ref, 'ghost-class')]));
  assert.equal(unknownClass.ok, false);
  assert.equal(unknownClass.code, 'class-unknown');
  const unknownModel = await env.service.propose(proposeReq(ref, [modelChange(ref, 'no-such-model')]));
  assert.equal(unknownModel.ok, false);
  assert.equal(unknownModel.code, 'model-unresolved');
  const stale = { ...ref, configSha256: 'b'.repeat(64) };
  const staleAnswer = await env.service.propose(proposeReq(stale, [modelChange(stale)]));
  assert.equal(staleAnswer.ok, false);
  assert.equal(staleAnswer.code, 'node-ref-stale');
  const brokenRef = { ...ref };
  delete brokenRef.configSha256;
  const broken = await env.service.propose(proposeReq(brokenRef, [modelChange(ref)]));
  assert.equal(broken.ok, false);
  assert.equal(broken.code, 'proposal-invalid');
  const extraRef = { ...ref, consentId: 'forged' };
  assert.equal(validateNodeRef(extraRef).ok, false, 'additionalProperties запрещены');
  const noKey = await env.service.propose({
    nodeRef: ref, changes: [modelChange(ref)], reason: 'x', evidenceRefs: [],
  });
  assert.equal(noKey.ok, false);
  assert.equal(noKey.code, 'idempotency-key-required');
  assert.equal(env.records[0].overrides.model, undefined, 'ни один отказ не пишет запись');
});

await test('proposal: idempotencyKey — replay того же запроса и конфликт другого', async () => {
  const env = makeService();
  const ref = currentRef(env.records[0]);
  const idem = key('propose');
  const first = await env.service.propose(proposeReq(ref, [modelChange(ref)], { idempotencyKey: idem }));
  assert.equal(first.ok, true);
  const second = await env.service.propose(proposeReq(ref, [modelChange(ref)], { idempotencyKey: idem }));
  assert.equal(second.ok, true);
  assert.equal(second.replayed, true);
  assert.equal(second.proposal.proposalId, first.proposal.proposalId);
  assert.equal(second.proposal.proposalSha256, first.proposal.proposalSha256);
  const conflict = await env.service.propose({
    idempotencyKey: idem,
    nodeRef: ref,
    changes: [{
      field: 'prompt', fromSha256: ref.promptSha256, toSha256: promptHash(PROMPT_TWO), to: PROMPT_TWO,
    }],
    reason: 'different',
    evidenceRefs: ['e'],
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, CHANGE_ERRORS.IDEMPOTENCY_CONFLICT);
  assert.equal(env.service.auditEntries().filter((entry) => entry.phase === 'propose').length, 3);
});

/* ------------------------------------------------------------------ */
/* 2. Approval: только owner/host, привязан к exact plan/consent/TTL    */
/* ------------------------------------------------------------------ */

await test('approval: FT, proposer и чужой actor не могут одобрить; implicit approval отсутствует', async () => {
  const ftEnv = makeService({ actors: { approve: PROPOSER } });
  const p = await ftEnv.service.propose(proposeReq(currentRef(ftEnv.records[0]), [modelChange(currentRef(ftEnv.records[0]))]));
  assert.equal(p.ok, true);
  const ftApprove = await ftEnv.service.approve({
    proposalId: p.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  assert.equal(ftApprove.ok, false);
  assert.equal(ftApprove.code, CHANGE_ERRORS.ACTOR_FORBIDDEN);
  assert.equal(ftEnv.records[0].overrides.model, undefined);

  const selfEnv = makeService({ actors: { propose: OWNER, approve: OWNER } });
  const selfProposal = await selfEnv.service.propose(
    proposeReq(currentRef(selfEnv.records[0]), [modelChange(currentRef(selfEnv.records[0]))]),
  );
  const selfApprove = await selfEnv.service.approve({
    proposalId: selfProposal.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  assert.equal(selfApprove.ok, false);
  assert.equal(selfApprove.code, CHANGE_ERRORS.ACTOR_FORBIDDEN, 'proposer не одобряет своё');

  const env = makeService();
  const ref = currentRef(env.records[0]);
  const proposal = await env.service.propose(proposeReq(ref, [modelChange(ref)]));
  const noApproval = await env.service.apply({
    proposalId: proposal.proposal.proposalId, idempotencyKey: key('apply'),
  });
  assert.equal(noApproval.ok, false);
  assert.equal(noApproval.code, CHANGE_ERRORS.APPROVAL_REQUIRED);
  const forgedApproval = await env.service.apply({
    proposalId: proposal.proposal.proposalId, approvalId: 'apr-0000000000000000', idempotencyKey: key('apply'),
  });
  assert.equal(forgedApproval.ok, false);
  assert.equal(forgedApproval.code, CHANGE_ERRORS.APPROVAL_INVALID);
  assert.deepEqual(env.records[0].overrides, {}, 'без approval записи нет');

  const nullEnv = makeService({ resolveActor: () => null });
  const noActor = await nullEnv.service.propose({ idempotencyKey: 'x', nodeRef: ref, changes: [modelChange(ref)], reason: 'x' });
  assert.equal(noActor.ok, false);
  assert.equal(noActor.code, CHANGE_ERRORS.ACTOR_REQUIRED);
});

await test('approval: владелец получает approval, привязанный к immutable plan/nodeRef/consent/TTL', async () => {
  const env = makeService();
  const ref = currentRef(env.records[0]);
  const proposed = await env.service.propose(proposeReq(ref, [modelChange(ref)]));
  const beforeRecords = JSON.parse(JSON.stringify(env.records));
  const approved = await env.service.approve({
    proposalId: proposed.proposal.proposalId,
    consentId: 'consent-1',
    idempotencyKey: key('approve'),
  });
  assert.equal(approved.ok, true, approved.code);
  const approval = approved.approval;
  assert.equal(approval.kind, 'node-change-approval');
  assert.match(approval.approvalId, /^apr-[a-f0-9]{16}$/u);
  assert.equal(approval.proposalId, proposed.proposal.proposalId);
  assert.equal(approval.proposalSha256, proposed.proposal.proposalSha256);
  assert.equal(approval.planSha256, proposed.proposal.plan.planSha256);
  assert.deepEqual(approval.nodeRef, proposed.proposal.nodeRef);
  assert.deepEqual(approval.target, proposed.proposal.target);
  assert.equal(approval.configSha256, ref.configSha256);
  assert.deepEqual(approval.baseline, proposed.proposal.plan.baseline);
  assert.equal(approval.consentId, 'consent-1');
  assert.equal(approval.consentSha256.length, 64);
  assert.equal(approval.status, 'approved');
  assert.equal(approval.approvedBy.actorId, 'owner-1');
  assert.equal(approval.approvedBy.resolvedBy, 'host');
  assert.equal(Date.parse(approval.expiresAt) - Date.parse(approval.approvedAt), DEFAULT_APPROVAL_TTL_MS);
  assert.deepEqual(env.records, beforeRecords, 'approval не пишет installed record');
  assert.equal(validateApprovalArtifact(approval).ok, true);
  assert.equal(validateApprovalArtifact({ ...approval, consentId: '' }).ok, false);
  assert.ok(Object.isFrozen(approval));

  const replay = await env.service.approve({
    proposalId: proposed.proposal.proposalId,
    consentId: 'consent-1',
    idempotencyKey: 'approve-same',
  });
  assert.equal(replay.ok, true);
  const replayAgain = await env.service.approve({
    proposalId: proposed.proposal.proposalId,
    consentId: 'consent-1',
    idempotencyKey: 'approve-same',
  });
  assert.equal(replayAgain.ok, true);
  assert.equal(replayAgain.replayed, true);
  assert.equal(replayAgain.approval.approvalId, replay.approval.approvalId);
  const conflict = await env.service.approve({
    proposalId: proposed.proposal.proposalId,
    consentId: 'consent-1',
    idempotencyKey: 'approve-same',
    ttlMs: DEFAULT_APPROVAL_TTL_MS + 1000,
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.code, CHANGE_ERRORS.IDEMPOTENCY_CONFLICT);
});

await test('approval replay: отсутствующий approval (вытеснен) — отказ idempotency-conflict, не TypeError', async () => {
  const env = makeService();
  const ref = currentRef(env.records[0]);
  const proposed = await env.service.propose(proposeReq(ref, [modelChange(ref)]));
  const approved = await env.service.approve({
    proposalId: proposed.proposal.proposalId,
    consentId: 'consent-1',
    idempotencyKey: 'approve-evicted',
  });
  assert.equal(approved.ok, true, approved.code);
  const hiddenId = approved.approval.approvalId;
  const originalGet = Map.prototype.get;
  Map.prototype.get = function patchedGet(key) {
    if (key === hiddenId) return undefined;
    return originalGet.call(this, key);
  };
  let replay;
  try {
    replay = await env.service.approve({
      proposalId: proposed.proposal.proposalId,
      consentId: 'consent-1',
      idempotencyKey: 'approve-evicted',
    });
  } finally {
    Map.prototype.get = originalGet;
  }
  assert.equal(replay.ok, false);
  assert.equal(replay.code, CHANGE_ERRORS.IDEMPOTENCY_CONFLICT);
  assert.equal(env.audit.at(-1).code, CHANGE_ERRORS.IDEMPOTENCY_CONFLICT);
});

await test('approval: чужая proposal/approval — stale/invalid, срок и отзыв не применяются', async () => {
  const env = makeService();
  const ref = currentRef(env.records[0]);
  const p1 = await env.service.propose(proposeReq(ref, [modelChange(ref)]));
  const a1 = await env.service.approve({
    proposalId: p1.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  assert.equal(a1.ok, true);
  const p2 = await env.service.propose(proposeReq(ref, [{
    field: 'agentPreset', fromSha256: fieldValueSha256(ref.agentPreset),
    toSha256: fieldValueSha256('newPreset'), to: 'newPreset',
  }]));
  assert.equal(p2.ok, true);
  const stale = await env.service.apply({
    proposalId: p2.proposal.proposalId,
    approvalId: a1.approval.approvalId,
    idempotencyKey: key('apply'),
  });
  assert.equal(stale.ok, false);
  assert.equal(stale.code, CHANGE_ERRORS.APPROVAL_STALE);
  assert.equal(env.records[0].overrides.model, undefined);

  const expiredEnv = makeService();
  const expired = await cycleWithTtl(expiredEnv, 1000);
  expiredEnv.clock.advance(2000);
  const expiredApply = await expiredEnv.service.apply({
    proposalId: expired.proposal.proposalId,
    approvalId: expired.approval.approvalId,
    idempotencyKey: key('apply'),
  });
  assert.equal(expiredApply.ok, false);
  assert.equal(expiredApply.code, CHANGE_ERRORS.APPROVAL_EXPIRED);
  assert.deepEqual(expiredEnv.records[0].overrides, {});

  const revokeEnv = makeService();
  const refUsed = currentRef(revokeEnv.records[0]);
  const proposed = await revokeEnv.service.propose(proposeReq(refUsed, [modelChange(refUsed)]));
  const approved = await revokeEnv.service.approve({
    proposalId: proposed.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  const revoked = await revokeEnv.service.revokeApproval({
    approvalId: approved.approval.approvalId, reason: 'owner changed decision',
  });
  assert.equal(revoked.ok, true);
  assert.equal(revoked.approval.status, 'revoked');
  const revokedApply = await revokeEnv.service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('apply'),
  });
  assert.equal(revokedApply.ok, false);
  assert.equal(revokedApply.code, CHANGE_ERRORS.APPROVAL_REVOKED);
  assert.deepEqual(revokeEnv.records[0].overrides, {});
});

async function cycleWithTtl(env, ttlMs) {
  const ref = currentRef(env.records[0]);
  const proposed = await env.service.propose(proposeReq(ref, [modelChange(ref)]));
  const approved = await env.service.approve({
    proposalId: proposed.proposal.proposalId,
    consentId: 'consent-1',
    idempotencyKey: key('approve'),
    ttlMs,
  });
  assert.equal(approved.ok, true, approved.code);
  return { proposal: proposed.proposal, approval: approved.approval };
}

/* ------------------------------------------------------------------ */
/* 3. Consent: active, target+nodeMetadata, неизменность                */
/* ------------------------------------------------------------------ */

await test('consent: без/чужой/отозванный/истёкший/без nodeMetadata — отказ без записи', async () => {
  const noConsent = makeService({ consents: [] });
  const ref = currentRef(noConsent.records[0]);
  const proposed = await noConsent.service.propose(proposeReq(ref, [modelChange(ref)]));
  const denied = await noConsent.service.approve({
    proposalId: proposed.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, CHANGE_ERRORS.CONSENT_REQUIRED);

  const noMeta = makeService({ consents: [consent({}, { nodeMetadata: false })] });
  const noMetaRef = currentRef(noMeta.records[0]);
  const noMetaProposal = await noMeta.service.propose(proposeReq(noMetaRef, [modelChange(noMetaRef)]));
  const noMetaApproval = await noMeta.service.approve({
    proposalId: noMetaProposal.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  assert.equal(noMetaApproval.ok, false);
  assert.equal(noMetaApproval.code, CHANGE_ERRORS.CONSENT_REQUIRED);

  const wrongTarget = makeService({ consents: [consent({ targets: [{ workspace: 'other-workspace' }] })] });
  const wtRef = currentRef(wrongTarget.records[0]);
  const wtProposal = await wrongTarget.service.propose(proposeReq(wtRef, [modelChange(wtRef)]));
  const wtApproval = await wrongTarget.service.approve({
    proposalId: wtProposal.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  assert.equal(wtApproval.ok, false);
  assert.equal(wtApproval.code, CHANGE_ERRORS.CONSENT_MISMATCH);

  const revokedConsent = makeService();
  const rc = await cycleWithTtl(revokedConsent, 24 * 60 * 60 * 1000);
  revokedConsent.consents[0].status = 'revoked';
  const rcApply = await revokedConsent.service.apply({
    proposalId: rc.proposal.proposalId,
    approvalId: rc.approval.approvalId,
    idempotencyKey: key('apply'),
  });
  assert.equal(rcApply.ok, false);
  assert.equal(rcApply.code, CHANGE_ERRORS.CONSENT_REVOKED);
  assert.deepEqual(revokedConsent.records[0].overrides, {});

  const expiredConsent = makeService();
  const ec = await cycleWithTtl(expiredConsent, 48 * 60 * 60 * 1000);
  expiredConsent.clock.set(Date.parse('2026-12-24T11:00:00.000Z'));
  const ecApply = await expiredConsent.service.apply({
    proposalId: ec.proposal.proposalId,
    approvalId: ec.approval.approvalId,
    idempotencyKey: key('apply'),
  });
  assert.equal(ecApply.ok, false);
  assert.equal(ecApply.code, CHANGE_ERRORS.CONSENT_EXPIRED);
  assert.deepEqual(expiredConsent.records[0].overrides, {});
});

await test('TOCTOU: подмена consent/approval между approve и apply инвалидирует применение', async () => {
  const env = makeService();
  const ref = currentRef(env.records[0]);
  const proposed = await env.service.propose(proposeReq(ref, [modelChange(ref)]));
  const approved = await env.service.approve({
    proposalId: proposed.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  assert.equal(approved.ok, true);
  env.consents[0].scope.nodePrompts = true;
  const changedConsent = await env.service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('apply'),
  });
  assert.equal(changedConsent.ok, false);
  assert.equal(changedConsent.code, CHANGE_ERRORS.CONSENT_MISMATCH);
  assert.deepEqual(env.records[0].overrides, {});

  const foreignEnv = makeService();
  const foreignApply = await foreignEnv.service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('apply'),
  });
  assert.equal(foreignApply.ok, false);
  assert.equal(foreignApply.code, CHANGE_ERRORS.PROPOSAL_NOT_FOUND, 'чужой сервис не знает proposal');
});

await test('TOCTOU: конкурентная мутация consent/current state в окне перед commit отклоняется без записи', async () => {
  const records = [installedRecord()];
  const consents = [consent()];
  let armed = false;
  let consentReads = 0;
  let commits = 0;
  const service = createNodeChangeService({
    now: () => NOW_MS,
    resolveActor: ({ operation }) => ({
      propose: PROPOSER, approve: OWNER, apply: EXECUTOR,
    }[operation] || null),
    installedRecords: records,
    library: [libraryEntry()],
    catalog: CATALOG,
    getConsents: async () => {
      if (armed) {
        consentReads += 1;
        if (consentReads >= 2) return [{ ...consents[0], status: 'revoked' }];
      }
      return consents;
    },
    getInstalledRecords: async () => records,
    commitInstalledRecord: async ({ next }) => { commits += 1; records[0] = next; },
    audit: () => {},
  });
  const ref = currentRef(records[0]);
  const proposed = await service.propose(proposeReq(ref, [modelChange(ref)]));
  assert.equal(proposed.ok, true, proposed.code);
  const approved = await service.approve({
    proposalId: proposed.proposal.proposalId,
    consentId: 'consent-1',
    idempotencyKey: 'approve-toctou',
  });
  assert.equal(approved.ok, true, approved.code);
  const snapshot = JSON.parse(JSON.stringify(records));
  armed = true;
  consentReads = 0;
  const denied = await service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: 'apply-toctou',
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, CHANGE_ERRORS.CONSENT_REVOKED);
  assert.equal(commits, 0, 'commit не выполнен');
  assert.deepEqual(records, snapshot, 'запись не изменена');

  const records2 = [installedRecord()];
  const consents2 = [consent()];
  let armed2 = false;
  let recordReads2 = 0;
  let commits2 = 0;
  const service2 = createNodeChangeService({
    now: () => NOW_MS,
    resolveActor: ({ operation }) => ({
      propose: PROPOSER, approve: OWNER, apply: EXECUTOR,
    }[operation] || null),
    getInstalledRecords: async () => {
      if (armed2) {
        recordReads2 += 1;
        if (recordReads2 >= 2) {
          const changed = JSON.parse(JSON.stringify(records2[0]));
          changed.updatedAt = '2026-12-23T12:00:01.000Z';
          return [changed];
        }
      }
      return records2;
    },
    library: [libraryEntry()],
    catalog: CATALOG,
    consents: consents2,
    commitInstalledRecord: async ({ next }) => { commits2 += 1; records2[0] = next; },
    audit: () => {},
  });
  const ref2 = currentRef(records2[0]);
  const proposed2 = await service2.propose(proposeReq(ref2, [modelChange(ref2)]));
  assert.equal(proposed2.ok, true, proposed2.code);
  const approved2 = await service2.approve({
    proposalId: proposed2.proposal.proposalId,
    consentId: 'consent-1',
    idempotencyKey: 'approve-toctou-state',
  });
  assert.equal(approved2.ok, true, approved2.code);
  const snapshot2 = JSON.parse(JSON.stringify(records2));
  armed2 = true;
  recordReads2 = 0;
  const denied2 = await service2.apply({
    proposalId: proposed2.proposal.proposalId,
    approvalId: approved2.approval.approvalId,
    idempotencyKey: 'apply-toctou-state',
  });
  assert.equal(denied2.ok, false);
  assert.equal(denied2.code, CHANGE_ERRORS.BASELINE_CHANGED);
  assert.equal(commits2, 0, 'commit не выполнен при смене current state');
  assert.deepEqual(records2, snapshot2, 'запись не изменена');
});

/* ------------------------------------------------------------------ */
/* 4. Apply/audit: новая версия, before/after hashes, идемпотентность   */
/* ------------------------------------------------------------------ */

await test('apply: Structure пишет новую версию installed record/overrides и audit before/after', async () => {
  const env = makeService();
  const ref = currentRef(env.records[0]);
  const beforeConfig = ref.configSha256;
  const proposed = await env.service.propose(proposeReq(ref, [modelChange(ref)]));
  const approved = await env.service.approve({
    proposalId: proposed.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  const applyKey = key('apply');
  env.clock.advance(60000);
  const applied = await env.service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: applyKey,
  });
  assert.equal(applied.ok, true, applied.code);
  assert.equal(applied.applied, true);
  assert.equal(applied.idempotent, false);
  assert.equal(applied.version, 1);
  assert.equal(applied.before.configSha256, beforeConfig);
  assert.equal(applied.record.overrides.nodes[NODE].model, 'glm-5.3-flash');
  assert.notEqual(applied.after.configSha256, beforeConfig);
  assert.equal(applied.after.promptSha256, ref.promptSha256);
  assert.match(applied.changeId, /^chg-[a-f0-9]{16}$/u);
  assert.equal(env.records[0].overrides.nodes[NODE].model, 'glm-5.3-flash');
  assert.equal(env.records[0].overrides.nodes[NODE].prompt, undefined, 'model change не тащит prompt');
  assert.equal(env.records[0].baseline.departmentId, DEPARTMENT);
  assert.equal(env.records[0].templateSha256, templateSha256(TEMPLATE));
  assert.equal(env.records[0].artifactSha256, artifactSha256(ARTIFACT));
  assert.notEqual(env.records[0].updatedAt, NOW);
  const afterRef = currentRef(env.records[0]);
  assert.equal(afterRef.model, 'glm-5.3-flash');
  assert.equal(afterRef.configSha256, applied.after.configSha256);
  const audit = env.audit.at(-1);
  assert.equal(audit.phase, 'apply');
  assert.equal(audit.result, 'ok');
  assert.equal(audit.proposalId, proposed.proposal.proposalId);
  assert.equal(audit.approvalId, approved.approval.approvalId);
  assert.equal(audit.consentId, 'consent-1');
  assert.equal(audit.actorContext.actorId, 'structure-1');
  assert.equal(audit.actorContext.kind, 'structure');
  assert.equal(audit.actorContext.resolvedBy, 'host');
  const auditRef = { ...proposed.proposal.nodeRef };
  delete auditRef.folder;
  delete auditRef.uid;
  assert.deepEqual(audit.nodeRef, auditRef, 'audit nodeRef без folder/uid, только безопасные поля');
  assert.equal(audit.nodeRef.folder, undefined);
  assert.deepEqual(audit.before, proposed.proposal.plan.baseline);
  assert.deepEqual(audit.after, proposed.proposal.plan.after);
  assert.equal(audit.at, env.records[0].updatedAt);
  assert.equal(audit.version, 1);

  const replay = await env.service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: applyKey,
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.idempotent, true);
  assert.equal(replay.replayed, true);
  assert.equal(replay.version, 1);
  assert.equal(replay.changeId, applied.changeId);
  assert.equal(env.service.changes().length, 1, 'повторный apply не создаёт вторую версию');
  const second = await env.service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('apply'),
  });
  assert.equal(second.ok, false);
  assert.equal(second.code, CHANGE_ERRORS.ALREADY_APPLIED);
  assert.equal(env.records[0].overrides.nodes[NODE].model, 'glm-5.3-flash');
});

await test('apply: prompt-изменение даёт новую версию; audit не содержит prompt/секретов', async () => {
  const env = makeService();
  const first = await cycle(env, [modelChange(currentRef(env.records[0]))]);
  assert.equal(first.applied.ok, true, first.applied.code);
  const refAfterFirst = currentRef(env.records[0]);
  const second = await cycle(env, [promptChange(refAfterFirst)]);
  assert.equal(second.applied.ok, true, second.applied.code);
  assert.equal(second.applied.version, 2);
  assert.equal(second.applied.before.configSha256, first.applied.after.configSha256);
  assert.equal(second.applied.after.promptSha256, promptHash(PROMPT_TWO));
  assert.equal(env.records[0].overrides.nodes[NODE].prompt, PROMPT_TWO, 'overrides хранит prompt как host-состояние');
  assert.equal(currentRef(env.records[0]).promptSha256, promptHash(PROMPT_TWO));
  const auditText = JSON.stringify(env.audit);
  assert.equal(auditText.includes(PROMPT_TWO), false, 'prompt-содержимое не попадает в audit');
  assert.equal(auditText.includes(PROMPT), false);
  assert.equal(auditText.includes('SECRET_RAW_SESSION'), false);
  const lastAudit = env.audit.at(-1);
  assert.equal(lastAudit.phase, 'apply');
  assert.equal(lastAudit.after.promptSha256, promptHash(PROMPT_TWO));
});

await test('apply: forged actorContext/createdBy/consentId из запроса игнорируются', async () => {
  const env = makeService();
  const ref = currentRef(env.records[0]);
  const proposed = await env.service.propose(proposeReq(ref, [modelChange(ref)], {
    extra: {
      actorContext: OWNER,
      createdBy: OWNER,
      consentId: 'forged-consent',
      resolvedBy: 'host',
      rawSessions: 'SECRET_RAW_SESSION',
      credentials: 'SECRET_CREDENTIAL',
    },
  }));
  assert.equal(proposed.ok, true, proposed.code);
  assert.equal(proposed.proposal.createdBy.actorId, PROPOSER.actorId, 'proposer — host-resolved, не из запроса');
  const approved = await env.service.approve({
    proposalId: proposed.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  assert.equal(approved.ok, true, approved.code);
  assert.equal(approved.approval.approvedBy.actorId, OWNER.actorId);
  const applied = await env.service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('apply'),
    actorContext: OWNER,
    approvedBy: OWNER,
    consentId: 'forged-consent',
  });
  assert.equal(applied.ok, true, applied.code);
  const audit = env.audit.at(-1);
  assert.equal(audit.actorContext.actorId, EXECUTOR.actorId, 'executor — host-resolved');
  assert.equal(audit.consentId, 'consent-1', 'consent — host-selected по approval');
  const auditText = JSON.stringify(env.audit);
  assert.equal(auditText.includes('SECRET_RAW_SESSION'), false);
  assert.equal(auditText.includes('SECRET_CREDENTIAL'), false);
  assert.equal(auditText.includes('forged-consent'), false);
});

await test('apply: actor-разделение proposer/approver/executor и запрет FT', async () => {
  const refEnv = makeService();
  const ref = currentRef(refEnv.records[0]);
  const proposed = await refEnv.service.propose(proposeReq(ref, [modelChange(ref)]));
  const ftApplyEnv = makeService({ actors: { apply: PROPOSER } });
  const ftProposal = await ftApplyEnv.service.propose(proposeReq(currentRef(ftApplyEnv.records[0]), [modelChange(currentRef(ftApplyEnv.records[0]))]));
  const ftApprove = await ftApplyEnv.service.approve({
    proposalId: ftProposal.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  assert.equal(ftApprove.ok, true);
  const ftApply = await ftApplyEnv.service.apply({
    proposalId: ftProposal.proposal.proposalId,
    approvalId: ftApprove.approval.approvalId,
    idempotencyKey: key('apply'),
  });
  assert.equal(ftApply.ok, false);
  assert.equal(ftApply.code, CHANGE_ERRORS.ACTOR_FORBIDDEN);

  const ownerApplyEnv = makeService({ actors: { apply: OWNER } });
  const ownerRef = currentRef(ownerApplyEnv.records[0]);
  const ownerProposal = await ownerApplyEnv.service.propose(proposeReq(ownerRef, [modelChange(ownerRef)]));
  const ownerApproval = await ownerApplyEnv.service.approve({
    proposalId: ownerProposal.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  const ownerApply = await ownerApplyEnv.service.apply({
    proposalId: ownerProposal.proposal.proposalId,
    approvalId: ownerApproval.approval.approvalId,
    idempotencyKey: key('apply'),
  });
  assert.equal(ownerApply.ok, false);
  assert.equal(ownerApply.code, CHANGE_ERRORS.ACTOR_FORBIDDEN, 'approver не исполняет');

  const proposalById = refEnv.service.getProposal(proposed.proposal.proposalId);
  assert.equal(proposalById.proposalId, proposed.proposal.proposalId);
  assert.equal(refEnv.service.getApproval('apr-0000000000000000'), null);
});

/* ------------------------------------------------------------------ */
/* 5. Concurrent edits / baseline / rollback / atomic commit            */
/* ------------------------------------------------------------------ */

await test('concurrent edit: смена baseline после approval — baseline-changed без записи', async () => {
  const env = makeService();
  const ref = currentRef(env.records[0]);
  const proposed = await env.service.propose(proposeReq(ref, [modelChange(ref)]));
  const approved = await env.service.approve({
    proposalId: proposed.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  assert.equal(approved.ok, true);
  env.records[0].overrides.nodes = { [NODE]: { prompt: 'concurrent edit' } };
  const snapshot = JSON.parse(JSON.stringify(env.records));
  const applied = await env.service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('apply'),
  });
  assert.equal(applied.ok, false);
  assert.equal(applied.code, CHANGE_ERRORS.BASELINE_CHANGED);
  assert.deepEqual(env.records, snapshot, 'concurrent edit не затёрт');
  assert.equal(env.service.changes().length, 0);
});

await test('concurrent edit до approval: владелец не одобряет устаревший plan', async () => {
  const env = makeService();
  const ref = currentRef(env.records[0]);
  const proposed = await env.service.propose(proposeReq(ref, [modelChange(ref)]));
  env.records[0].overrides.nodes = { [NODE]: { prompt: 'concurrent before approval' } };
  const approved = await env.service.approve({
    proposalId: proposed.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  assert.equal(approved.ok, false);
  assert.equal(approved.code, CHANGE_ERRORS.BASELINE_CHANGED);
});

await test('rollback: возвращает предыдущую версию, конфликтует с concurrent edit и не доступен FT', async () => {
  const env = makeService();
  const original = JSON.parse(JSON.stringify(env.records[0]));
  const { applied } = await cycle(env, [modelChange(currentRef(env.records[0]))]);
  assert.equal(applied.ok, true);
  const rollbackKey = key('rollback');
  const rolled = await env.service.rollback({ changeId: applied.changeId, idempotencyKey: rollbackKey });
  assert.equal(rolled.ok, true, rolled.code);
  assert.equal(rolled.rolledBack, true);
  assert.deepEqual(env.records[0], original, 'восстановлена предыдущая запись побайтно');
  assert.equal(env.service.changes()[0].status, 'rolled-back');
  const lastAudit = env.audit.at(-1);
  assert.equal(lastAudit.phase, 'rollback');
  assert.equal(lastAudit.result, 'ok');
  assert.deepEqual(lastAudit.before, applied.after);
  assert.deepEqual(lastAudit.after, applied.before);
  const replay = await env.service.rollback({ changeId: applied.changeId, idempotencyKey: rollbackKey });
  assert.equal(replay.ok, true);
  assert.equal(replay.idempotent, true);
  const again = await env.service.rollback({ changeId: applied.changeId, idempotencyKey: key('rollback') });
  assert.equal(again.ok, false);
  assert.equal(again.code, CHANGE_ERRORS.ROLLBACK_CONFLICT);
  const unknown = await env.service.rollback({ changeId: 'chg-0000000000000000', idempotencyKey: key('rollback') });
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, CHANGE_ERRORS.CHANGE_NOT_FOUND);

  const ftEnv = makeService({ actors: { rollback: PROPOSER } });
  const ftCycle = await cycle(ftEnv, [modelChange(currentRef(ftEnv.records[0]))]);
  const ftRollback = await ftEnv.service.rollback({
    changeId: ftCycle.applied.changeId, idempotencyKey: key('rollback'),
  });
  assert.equal(ftRollback.ok, false);
  assert.equal(ftRollback.code, CHANGE_ERRORS.ACTOR_FORBIDDEN);

  const conflictEnv = makeService();
  const conflictCycle = await cycle(conflictEnv, [modelChange(currentRef(conflictEnv.records[0]))]);
  conflictEnv.records[0].overrides.nodes[NODE].agentPreset = 'concurrent';
  const conflictSnapshot = JSON.parse(JSON.stringify(conflictEnv.records));
  const conflictRollback = await conflictEnv.service.rollback({
    changeId: conflictCycle.applied.changeId, idempotencyKey: key('rollback'),
  });
  assert.equal(conflictRollback.ok, false);
  assert.equal(conflictRollback.code, CHANGE_ERRORS.ROLLBACK_CONFLICT);
  assert.deepEqual(conflictEnv.records, conflictSnapshot, 'concurrent edit не затёрт rollback');
});

await test('atomic commit: сбой commit не оставляет частичной записи; retry возможен', async () => {
  const records = [installedRecord()];
  let failCommit = true;
  const commits = [];
  const env = makeService({
    records,
    serviceOptions: {
      commitInstalledRecord: async ({ next }) => {
        commits.push(next);
        if (failCommit) throw new Error('commit failed');
        records[0] = next;
      },
    },
  });
  const ref = currentRef(records[0]);
  const proposed = await env.service.propose(proposeReq(ref, [modelChange(ref)]));
  const approved = await env.service.approve({
    proposalId: proposed.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
  });
  assert.equal(approved.ok, true);
  const original = JSON.parse(JSON.stringify(records[0]));
  const failed = await env.service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('apply'),
  });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, CHANGE_ERRORS.APPLY_FAILED);
  assert.deepEqual(records, [original], 'частичная запись не оставлена');
  assert.equal(env.service.changes().length, 0);
  assert.equal(env.audit.at(-1).code, CHANGE_ERRORS.APPLY_FAILED);
  failCommit = false;
  const retried = await env.service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: key('apply'),
  });
  assert.equal(retried.ok, true, retried.code);
  assert.equal(retried.version, 1, 'сбой не израсходовал версию/approval');
  assert.equal(commits.length, 2);
  assert.equal(records[0].overrides.nodes[NODE].model, 'glm-5.3-flash');
});

/* ------------------------------------------------------------------ */
/* 6. Audit: whitelist, append-only, temp-файл без секретов             */
/* ------------------------------------------------------------------ */

await test('audit: sanitize отбрасывает prompt/raw/credentials/чужие поля; log append-only', () => {
  const ref = currentRef(installedRecord());
  const clean = sanitizeNodeChangeAudit({
    at: NOW,
    phase: 'apply',
    result: 'ok',
    proposalId: 'pcp-0123456789abcdef',
    approvalId: 'apr-0123456789abcdef',
    consentId: 'consent-1',
    actorContext: { ...EXECUTOR, secret: 'SECRET_ACTOR' },
    nodeRef: ref,
    before: { configSha256: ref.configSha256, promptSha256: ref.promptSha256 },
    after: { configSha256: 'c'.repeat(64), promptSha256: 'd'.repeat(64) },
    reason: 'SECRET_REASON',
    prompt: PROMPT_TWO,
    rawSessions: 'SECRET_RAW_SESSION',
    credentials: 'SECRET_CREDENTIAL',
    unexpected: 'SECRET_UNKNOWN',
  });
  assert.equal(clean.phase, 'apply');
  assert.equal(clean.actorContext.actorId, 'structure-1');
  assert.equal(clean.actorContext.secret, undefined);
  assert.equal(clean.nodeRef.folder, undefined);
  assert.equal(clean.before.configSha256, ref.configSha256);
  const text = JSON.stringify(clean);
  for (const secret of ['SECRET_REASON', 'SECRET_ACTOR', 'SECRET_RAW_SESSION', 'SECRET_CREDENTIAL', 'SECRET_UNKNOWN', PROMPT_TWO]) {
    assert.equal(text.includes(secret), false, 'audit не содержит ' + secret);
  }
  const log = createNodeChangeAuditLog({ limit: 2 });
  log.write({ at: NOW, phase: 'propose', result: 'ok' });
  log.write({ at: NOW, phase: 'approve', result: 'ok' });
  log.write({ at: NOW, phase: 'apply', result: 'ok' });
  assert.equal(log.length(), 2, 'retention ограничивает размер');
  const copy = log.entries();
  copy[0].phase = 'mutated';
  assert.equal(log.entries()[0].phase, 'approve', 'entries возвращает копии');
  assert.equal(log.entries().some((entry) => entry.phase === 'propose'), false);
});

await test('audit: sink пишет sanitized JSONL в os.tmpdir(); секреты и prompt не утекают', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0774-'));
  try {
    const file = path.join(dir, 'audit.jsonl');
    const env = makeService({
      auditSink: (entry) => fs.appendFileSync(file, JSON.stringify(entry) + '\n'),
    });
    const ref = currentRef(env.records[0]);
    const proposed = await env.service.propose(proposeReq(ref, [promptChange(ref)], {
      reason: 'rotate analyst prompt SECRET_PROMPT_REASON',
    }));
    assert.equal(proposed.ok, true, proposed.code);
    const approved = await env.service.approve({
      proposalId: proposed.proposal.proposalId, consentId: 'consent-1', idempotencyKey: key('approve'),
    });
    assert.equal(approved.ok, true);
    const applied = await env.service.apply({
      proposalId: proposed.proposal.proposalId,
      approvalId: approved.approval.approvalId,
      idempotencyKey: key('apply'),
    });
    assert.equal(applied.ok, true, applied.code);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.length > 0);
    assert.equal(text.includes(PROMPT_TWO), false);
    assert.equal(text.includes(PROMPT), false);
    assert.equal(text.includes('SECRET_PROMPT_REASON'), false);
    assert.equal(text.includes('SECRET_RAW_SESSION'), false);
    assert.equal(text.includes('SECRET_CREDENTIAL'), false);
    assert.equal(text.includes('"phase":"apply"'), true);
    assert.equal(text.includes('"result":"ok"'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */
/* Итог                                                                */
/* ------------------------------------------------------------------ */

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('NODE CHANGE TEST FAILED: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.error('NODE CHANGE TEST FAILED: ' + failures.length + ' failure(s), ' + passed + ' passed');
  process.exit(1);
}
console.log('NODE CHANGE TEST OK: ' + passed + ' passed');
