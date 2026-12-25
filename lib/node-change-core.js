/**
 * Изменение установленного узла: pure core DTO и проверки (задание 0774,
 * Structure 1.1.0). Host-сервис propose/approve/apply/rollback живёт в
 * lib/node-change.js; здесь proposal/approval, exact plan, hashes, host audit
 * whitelist и consent/actor-проверки без ФС и сети.
 *
 * Границы:
 * - FT/клиент может только предложить изменение (`propose`/`submit`): это
 *   неизменяемый read-only артефакт (id, idempotencyKey, nodeRef, changes с
 *   before/after hashes, evidenceRefs, reason, createdBy/createdAt, exact plan
 *   с planSha256). Ни proposal, ни preview не пишут installed record.
 * - approval выдаёт только владелец/host (`approve`), отдельный от proposer;
 *   approval привязан к неизменяемому exact plan: target + nodeRef + configSha
 *   + baseline + actions (proposalSha256/planSha256), consentId/consentSha256,
 *   сроку и idempotencyKey. FT и сам proposer approval не получают.
 * - apply выполняет только Structure/host (`apply`), отдельный actor; перед
 *   единственной коммит-операцией атомарно перепроверяются: целостность
 *   proposal/approval, совпадение exact plan, срок/отзыв approval, активность
 *   и неизменность consent, actor-разделение и актуальный baseline узла.
 *   Любое отличие (TOCTOU, concurrent edit, подмена approval/consent) —
 *   отказ без записи. Повторный apply идемпотентен по idempotencyKey.
 * - apply пишет новую версию installed record/overrides (before/after hashes
 *   configSha256/promptSha256/templateSha256/artifactSha256) и host-side
 *   append-only audit: proposalId, approvalId, consentId, actorContext,
 *   nodeRef, before/after hashes, at, result. Prompt-содержимого, raw-сессий
 *   и credentials в audit нет никогда.
 * - rollback — компенсирующая host-операция Structure: возвращает предыдущую
 *   версию только если текущая запись ещё равна применённой (иначе
 *   rollback-conflict), и пишет отдельную audit-запись.
 *
 * Нормативная state machine:
 *   consent (active, target+nodeMetadata) -> preview (read-only) ->
 *   propose (immutable artifact) -> approval (owner, TTL, bind exact plan) ->
 *   apply (atomic reverify, new version, audit) -> audit (append-only) ->
 *   rollback (compensating, conflict-safe). TTL approval проверяется на apply;
 *   revocation approval/consent действует со следующего вызова; retry
 *   идемпотентен по idempotencyKey, частичный apply невозможен: все проверки
 *   и расчёт новой записи идут до единственной commit-операции.
 *
 * Модуль pure по вводу/выводу: ФС/сеть не используются; host-состояние
 * читается через переданные сервису getters, запись — через commit hook (или
 * переданный массив installed records). Request-поля actor/approval/consent
 * из FT не доверяются — всё разрешает host-resolver/сервис.
 */
import {
  canonicalJson,
  configSha256,
  resolveProvider,
  sha256Hex,
} from './node-inventory.js';
import {
  consentState,
  isSafeWorkspaceId,
  validateConsentRecord,
} from './node-consent.js';

const SLUG_RE = /^[a-z][a-z0-9-]*$/u;
const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
const SHA_RE = /^[a-f0-9]{64}$/u;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;
export const CONTROL_RE = /[\u0000-\u001f\u007f]/u;

export const NODE_CHANGE_SERVICE = 'structure.node-change.v1';

/** Поля, которые proposal/apply вправе менять у установленного узла. */
export const CHANGE_FIELDS = Object.freeze([
  'model', 'provider', 'agentPreset', 'prompt', 'classId', 'role',
  'templateSha256', 'artifactSha256',
]);

const VALUE_FIELDS = new Set(['model', 'provider', 'agentPreset', 'prompt', 'classId', 'role']);
export const HASH_FIELDS = new Set(['templateSha256', 'artifactSha256']);

const REF_REQUIRED = Object.freeze([
  'workspace', 'departmentId', 'departmentVersion', 'nodeId', 'classId',
  'provider', 'model', 'agentPreset', 'promptSha256', 'templateSha256',
  'artifactSha256', 'configSha256',
]);
const REF_OPTIONAL = Object.freeze(['folder', 'uid', 'role']);
const REF_KEYS = new Set([...REF_REQUIRED, ...REF_OPTIONAL]);

/** Канонические коды отказа (стабильные, без значений полей). */
export const CHANGE_ERRORS = Object.freeze({
  ACTOR_REQUIRED: 'actor-required',
  ACTOR_FORBIDDEN: 'actor-forbidden',
  PROPOSAL_INVALID: 'proposal-invalid',
  PROPOSAL_NOT_FOUND: 'proposal-not-found',
  NODE_NOT_FOUND: 'node-not-found',
  NODE_NOT_EVALUABLE: 'node-not-evaluable',
  NODE_AMBIGUOUS: 'node-ambiguous',
  NODE_REF_STALE: 'node-ref-stale',
  CHANGE_FIELD_UNKNOWN: 'change-field-unknown',
  CLASS_UNKNOWN: 'class-unknown',
  APPROVAL_REQUIRED: 'approval-required',
  APPROVAL_INVALID: 'approval-invalid',
  APPROVAL_STALE: 'approval-stale',
  APPROVAL_EXPIRED: 'approval-expired',
  APPROVAL_REVOKED: 'approval-revoked',
  APPROVAL_USED: 'approval-used',
  ALREADY_APPLIED: 'already-applied',
  CONSENT_REQUIRED: 'consent-required',
  CONSENT_EXPIRED: 'consent-expired',
  CONSENT_REVOKED: 'consent-revoked',
  CONSENT_MISMATCH: 'consent-mismatch',
  IDEMPOTENCY_CONFLICT: 'idempotency-conflict',
  IDEMPOTENCY_KEY_REQUIRED: 'idempotency-key-required',
  BASELINE_CHANGED: 'baseline-changed',
  ROLLBACK_CONFLICT: 'rollback-conflict',
  CHANGE_NOT_FOUND: 'change-not-found',
  APPLY_FAILED: 'apply-failed',
});

/** TTL approval по умолчанию: 30 минут; продление только новым approval. */
export const DEFAULT_APPROVAL_TTL_MS = 30 * 60 * 1000;
export const DEFAULT_AUDIT_LIMIT = 500;
export const DEFAULT_IDEMPOTENCY_LIMIT = 500;
export const MAX_APPROVAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const NODE_REF_AUDIT_FIELDS = [
  'workspace', 'departmentId', 'departmentVersion', 'nodeId', 'classId', 'provider', 'model',
  'agentPreset', 'promptSha256', 'templateSha256', 'artifactSha256', 'configSha256', 'role',
];
const HASH_FIELDS_BEFORE_AFTER = ['configSha256', 'promptSha256', 'templateSha256', 'artifactSha256'];

export function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function nonEmpty(value) {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function slugOf(value) {
  return typeof value === 'string' && SLUG_RE.test(value) ? value : null;
}

function semverOf(value) {
  return typeof value === 'string' && SEMVER_RE.test(value) ? value : null;
}

export function shaOf(value) {
  return typeof value === 'string' && SHA_RE.test(value) ? value : null;
}

export function isTime(value) {
  return typeof value === 'string' && TIME_RE.test(value) && Number.isFinite(Date.parse(value));
}

export function positiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

export function clockMs(now) {
  try {
    const value = typeof now === 'function' ? now() : now;
    if (value instanceof Date) return value.getTime();
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return Date.parse(value);
  } catch {
    /* fallback ниже */
  }
  return Date.now();
}

export function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export function deepFreeze(value) {
  if (Array.isArray(value)) {
    for (const item of value) deepFreeze(item);
    return Object.freeze(value);
  }
  if (isRecord(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    return Object.freeze(value);
  }
  return value;
}

export function sameJson(left, right) {
  return canonicalJson(left) === canonicalJson(right);
}

export function deny(code, extra = {}) {
  const value = String(code || CHANGE_ERRORS.PROPOSAL_INVALID);
  return { ok: false, code: value, error: value, ...extra };
}

/** SHA-256 значения строкового поля (для from/to hashes changes). */
export function fieldValueSha256(value) {
  return sha256Hex(Buffer.from(String(value), 'utf8'));
}

/** Проверить node-ref по контрактной схеме 1.1.0 (без prompt-содержимого). */
export function validateNodeRef(ref) {
  const errors = [];
  if (!isRecord(ref)) return { ok: false, errors: ['nodeRef'] };
  for (const key of REF_REQUIRED) {
    if (!Object.hasOwn(ref, key)) errors.push(key);
  }
  for (const key of Object.keys(ref)) {
    if (!REF_KEYS.has(key)) errors.push('unexpected-property');
  }
  if (!isSafeWorkspaceId(ref.workspace)) errors.push('workspace');
  if (!slugOf(ref.departmentId)) errors.push('departmentId');
  if (!semverOf(ref.departmentVersion)) errors.push('departmentVersion');
  if (!slugOf(ref.nodeId)) errors.push('nodeId');
  if (!slugOf(ref.classId)) errors.push('classId');
  for (const key of ['provider', 'model', 'agentPreset', 'uid']) {
    if (Object.hasOwn(ref, key) && !nonEmpty(ref[key])) errors.push(key);
  }
  for (const key of ['promptSha256', 'templateSha256', 'artifactSha256', 'configSha256']) {
    if (Object.hasOwn(ref, key) && !shaOf(ref[key])) errors.push(key);
  }
  if (ref.folder !== undefined) {
    if (typeof ref.folder !== 'string' || ref.folder.length === 0
      || /^[A-Za-z]:/u.test(ref.folder) || ref.folder.startsWith('/')
      || CONTROL_RE.test(ref.folder)) {
      errors.push('folder');
    }
  }
  if (ref.role !== undefined && !slugOf(ref.role)) errors.push('role');
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

/** Target из nodeRef: workspace + departmentId + nodeId (без version). */
export function targetOfNodeRef(ref) {
  const source = isRecord(ref) ? ref : {};
  return {
    workspace: source.workspace,
    departmentId: source.departmentId,
    nodeId: source.nodeId,
  };
}

function currentFieldSha(nodeRef, field) {
  if (field === 'prompt') return nodeRef.promptSha256;
  if (field === 'templateSha256') return nodeRef.templateSha256;
  if (field === 'artifactSha256') return nodeRef.artifactSha256;
  return fieldValueSha256(nodeRef[field]);
}

export function normalizeChanges(changes, nodeRef) {
  if (!Array.isArray(changes) || changes.length === 0) {
    return { ok: false, code: CHANGE_ERRORS.PROPOSAL_INVALID };
  }
  if (changes.length > CHANGE_FIELDS.length) return { ok: false, code: CHANGE_ERRORS.PROPOSAL_INVALID };
  const seen = new Set();
  const normalized = [];
  for (const raw of changes) {
    if (!isRecord(raw)) return { ok: false, code: CHANGE_ERRORS.PROPOSAL_INVALID };
    const field = raw.field;
    if (!CHANGE_FIELDS.includes(field)) return { ok: false, code: CHANGE_ERRORS.CHANGE_FIELD_UNKNOWN };
    if (seen.has(field)) return { ok: false, code: CHANGE_ERRORS.PROPOSAL_INVALID };
    seen.add(field);
    const valueField = VALUE_FIELDS.has(field);
    const allowed = valueField ? ['field', 'fromSha256', 'toSha256', 'to'] : ['field', 'fromSha256', 'toSha256'];
    for (const key of Object.keys(raw)) {
      if (!allowed.includes(key)) return { ok: false, code: CHANGE_ERRORS.PROPOSAL_INVALID };
    }
    if (raw.fromSha256 !== currentFieldSha(nodeRef, field)) {
      return { ok: false, code: CHANGE_ERRORS.PROPOSAL_INVALID };
    }
    if (!shaOf(raw.toSha256)) return { ok: false, code: CHANGE_ERRORS.PROPOSAL_INVALID };
    if (raw.toSha256 === raw.fromSha256) return { ok: false, code: CHANGE_ERRORS.PROPOSAL_INVALID };
    const change = { field, fromSha256: raw.fromSha256, toSha256: raw.toSha256 };
    if (valueField) {
      if (typeof raw.to !== 'string' || raw.to.length === 0) {
        return { ok: false, code: CHANGE_ERRORS.PROPOSAL_INVALID };
      }
      if (fieldValueSha256(raw.to) !== raw.toSha256) {
        return { ok: false, code: CHANGE_ERRORS.PROPOSAL_INVALID };
      }
      change.to = raw.to;
    } else if (Object.hasOwn(raw, 'to')) {
      return { ok: false, code: CHANGE_ERRORS.PROPOSAL_INVALID };
    }
    normalized.push(change);
  }
  normalized.sort((left, right) => left.field.localeCompare(right.field));
  return { ok: true, changes: normalized };
}

export function applyChangesToRef(nodeRef, changes) {
  const after = { ...nodeRef };
  for (const change of changes) {
    const field = change.field;
    if (field === 'prompt') after.promptSha256 = change.toSha256;
    else if (HASH_FIELDS.has(field)) after[field] = change.toSha256;
    else after[field] = change.to;
  }
  after.configSha256 = configSha256({
    agentPreset: after.agentPreset,
    classId: after.classId,
    model: after.model,
    provider: after.provider,
    promptSha256: after.promptSha256,
    role: slugOf(after.role),
  });
  return after;
}

export function afterCheck(after, classes, catalog) {
  if (!Object.hasOwn(classes, after.classId)) return CHANGE_ERRORS.CLASS_UNKNOWN;
  const resolved = resolveProvider({ provider: after.provider, model: after.model, catalog });
  if (resolved.status !== 'resolved') return resolved.status;
  return null;
}

/** SHA-256 канонического exact plan (без planSha256). */
export function planSha256Of(plan) {
  if (!isRecord(plan)) return null;
  const core = { ...plan };
  delete core.planSha256;
  return sha256Hex(canonicalJson(core));
}

/** SHA-256 канонического proposal-артефакта (без proposalId/proposalSha256). */
export function proposalSha256Of(proposal) {
  if (!isRecord(proposal)) return null;
  const core = { ...proposal };
  delete core.proposalId;
  delete core.proposalSha256;
  return sha256Hex(canonicalJson(core));
}

export function baselineOf(nodeRef) {
  return {
    configSha256: nodeRef.configSha256,
    promptSha256: nodeRef.promptSha256,
    templateSha256: nodeRef.templateSha256,
    artifactSha256: nodeRef.artifactSha256,
  };
}

export function hashesOf(ref) {
  return {
    configSha256: ref.configSha256,
    promptSha256: ref.promptSha256,
    templateSha256: ref.templateSha256,
    artifactSha256: ref.artifactSha256,
  };
}

export function nodeRefMatches(proposalRef, currentRef) {
  if (!isRecord(proposalRef) || !isRecord(currentRef)) return false;
  for (const key of REF_REQUIRED) {
    if (proposalRef[key] !== currentRef[key]) return false;
  }
  for (const key of REF_OPTIONAL) {
    if (Object.hasOwn(proposalRef, key) && proposalRef[key] !== currentRef[key]) return false;
  }
  return true;
}

/** Собрать неизменяемый proposal по валидированным полям. */
export function buildProposal({
  idempotencyKey, nodeRef, changes, reason, evidenceRefs, actor, createdAt, classes, catalog,
}) {
  const target = targetOfNodeRef(nodeRef);
  const afterNodeRef = applyChangesToRef(nodeRef, changes);
  const actions = changes.map((change) => ({
    field: change.field,
    fromSha256: change.fromSha256,
    toSha256: change.toSha256,
  }));
  const planCore = {
    target,
    nodeRef,
    configSha256: nodeRef.configSha256,
    baseline: baselineOf(nodeRef),
    actions,
    after: hashesOf(afterNodeRef),
    afterNodeRef,
  };
  const plan = { ...planCore, planSha256: planSha256Of(planCore) };
  const createdBy = {
    actorId: actor.actorId,
    kind: actor.kind,
    resolvedBy: 'host',
  };
  if (nonEmpty(actor.sessionId)) createdBy.sessionId = actor.sessionId;
  if (nonEmpty(actor.nodeId)) createdBy.nodeId = actor.nodeId;
  const core = {
    kind: 'node-change-proposal',
    idempotencyKey,
    target,
    nodeRef,
    changes,
    reason,
    evidenceRefs,
    createdBy,
    createdAt,
    plan,
  };
  const proposalSha256 = sha256Hex(canonicalJson(core));
  return {
    ...core,
    proposalId: 'pcp-' + proposalSha256.slice(0, 16),
    proposalSha256,
  };
}

/** Структурная проверка артефакта proposal и его digest-ов. */
export function validateProposalArtifact(proposal) {
  if (!isRecord(proposal)) return { ok: false, errors: ['proposal'] };
  const errors = [];
  if (proposal.kind !== 'node-change-proposal') errors.push('kind');
  if (typeof proposal.proposalId !== 'string' || !/^pcp-[a-f0-9]{16}$/u.test(proposal.proposalId)) errors.push('proposalId');
  if (!nonEmpty(proposal.idempotencyKey)) errors.push('idempotencyKey');
  if (!isTime(proposal.createdAt)) errors.push('createdAt');
  if (!nonEmpty(proposal.reason)) errors.push('reason');
  if (!Array.isArray(proposal.evidenceRefs)) errors.push('evidenceRefs');
  const refCheck = validateNodeRef(proposal.nodeRef);
  if (!refCheck.ok) errors.push('nodeRef');
  if (!isRecord(proposal.createdBy) || !nonEmpty(proposal.createdBy.actorId)) errors.push('createdBy');
  if (!Array.isArray(proposal.changes) || proposal.changes.length === 0) errors.push('changes');
  if (!isRecord(proposal.plan)) errors.push('plan');
  if (errors.length > 0) return { ok: false, errors: [...new Set(errors)] };
  if (proposalSha256Of(proposal) !== proposal.proposalSha256) errors.push('proposalSha256');
  if (planSha256Of(proposal.plan) !== proposal.plan.planSha256) errors.push('planSha256');
  if (!isRecord(proposal.plan) || proposal.plan.configSha256 !== proposal.nodeRef.configSha256) {
    errors.push('plan.configSha256');
  }
  if (!sameJson(proposal.plan.target, targetOfNodeRef(proposal.nodeRef))) errors.push('plan.target');
  if (!sameJson(proposal.plan.baseline, baselineOf(proposal.nodeRef))) errors.push('plan.baseline');
  if (!sameJson(proposal.plan.nodeRef, proposal.nodeRef)) errors.push('plan.nodeRef');
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

/** Структурная проверка approval-артефакта (без проверки срока/отзыва). */
export function validateApprovalArtifact(approval) {
  if (!isRecord(approval)) return { ok: false, errors: ['approval'] };
  const errors = [];
  if (approval.kind !== 'node-change-approval') errors.push('kind');
  if (typeof approval.approvalId !== 'string' || !/^apr-[a-f0-9]{16}$/u.test(approval.approvalId)) errors.push('approvalId');
  if (!nonEmpty(approval.idempotencyKey)) errors.push('idempotencyKey');
  if (!nonEmpty(approval.proposalId)) errors.push('proposalId');
  if (!shaOf(approval.proposalSha256)) errors.push('proposalSha256');
  if (!shaOf(approval.planSha256)) errors.push('planSha256');
  if (!shaOf(approval.configSha256)) errors.push('configSha256');
  if (!shaOf(approval.consentSha256)) errors.push('consentSha256');
  if (!nonEmpty(approval.consentId)) errors.push('consentId');
  if (!isTime(approval.approvedAt)) errors.push('approvedAt');
  if (!isTime(approval.expiresAt)) errors.push('expiresAt');
  if (!['approved', 'revoked'].includes(approval.status)) errors.push('status');
  if (!isRecord(approval.approvedBy) || !nonEmpty(approval.approvedBy.actorId)) errors.push('approvedBy');
  if (!isRecord(approval.baseline)) errors.push('baseline');
  if (!isRecord(approval.target)) errors.push('target');
  if (!isRecord(approval.nodeRef)) errors.push('nodeRef');
  if (errors.length > 0) return { ok: false, errors: [...new Set(errors)] };
  return { ok: true, errors: [] };
}

/* ------------------------------------------------------------------ */
/* Host audit: whitelist-санитизация и append-only log                 */
/* ------------------------------------------------------------------ */

function safeActorForAudit(actor) {
  if (!isRecord(actor) || actor.resolvedBy !== 'host') return null;
  const out = {};
  for (const key of ['actorId', 'kind', 'sessionId', 'nodeId', 'runId', 'authority']) {
    if (nonEmpty(actor[key]) && !CONTROL_RE.test(actor[key])) out[key] = actor[key];
  }
  if (!nonEmpty(out.actorId)) return null;
  out.resolvedBy = 'host';
  return out;
}

function safeNodeRefForAudit(ref) {
  if (!isRecord(ref)) return null;
  const out = {};
  for (const field of NODE_REF_AUDIT_FIELDS) {
    if (typeof ref[field] === 'string' && ref[field].length > 0) out[field] = ref[field];
  }
  if (!isSafeWorkspaceId(out.workspace) || !slugOf(out.departmentId) || !slugOf(out.nodeId)) return null;
  return out;
}

function safeHashes(value) {
  if (!isRecord(value)) return null;
  const out = {};
  for (const field of HASH_FIELDS_BEFORE_AFTER) {
    if (shaOf(value[field])) out[field] = value[field];
  }
  return Object.keys(out).length > 0 ? out : null;
}

export function safeToken(value, max = 256) {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) return null;
  if (CONTROL_RE.test(value)) return null;
  return value;
}

/**
 * Санитизировать audit-запись изменения: только разрешённые поля и формы.
 * Prompt-содержимое, reason с секретами, raw-сессии, credentials и чужие
 * ключи отбрасываются; from/to hashes — только SHA-256.
 */
export function sanitizeNodeChangeAudit(entry) {
  const source = isRecord(entry) ? entry : {};
  const out = {};
  if (isTime(source.at)) out.at = source.at;
  const phase = safeToken(source.phase, 32);
  if (phase) out.phase = phase;
  if (source.result === 'ok' || source.result === 'denied') out.result = source.result;
  const code = safeToken(source.code, 64);
  if (code) out.code = code;
  for (const key of ['proposalId', 'approvalId', 'consentId', 'changeId', 'idempotencyKey']) {
    const value = safeToken(source[key]);
    if (value) out[key] = value;
  }
  const actor = safeActorForAudit(source.actorContext);
  if (actor) out.actorContext = actor;
  const nodeRef = safeNodeRefForAudit(source.nodeRef);
  if (nodeRef) out.nodeRef = nodeRef;
  const before = safeHashes(source.before);
  if (before) out.before = before;
  const after = safeHashes(source.after);
  if (after) out.after = after;
  if (shaOf(source.planSha256)) out.planSha256 = source.planSha256;
  if (Number.isInteger(source.version) && source.version > 0) out.version = source.version;
  if (typeof source.replayed === 'boolean') out.replayed = source.replayed;
  return out;
}

/** Poison-proof host audit log с ограниченной retention (append-only). */
export function createNodeChangeAuditLog(options = {}) {
  const settings = isRecord(options) ? options : {};
  const limit = positiveInt(settings.limit, DEFAULT_AUDIT_LIMIT);
  const entries = [];
  return {
    write(entry) {
      const clean = sanitizeNodeChangeAudit(entry);
      entries.push(clean);
      while (entries.length > limit) entries.shift();
      return clean;
    },
    entries() {
      return entries.map((entry) => clone(entry));
    },
    length() {
      return entries.length;
    },
    clear() {
      entries.length = 0;
    },
    limit,
  };
}

/* ------------------------------------------------------------------ */
/* Host authority и consent                                            */
/* ------------------------------------------------------------------ */

export function hostActorOf(raw) {
  if (!isRecord(raw) || raw.resolvedBy !== 'host') return null;
  if (!nonEmpty(raw.actorId) || CONTROL_RE.test(raw.actorId)) return null;
  const kind = slugOf(raw.kind);
  if (!kind) return null;
  const actor = { actorId: raw.actorId, kind, resolvedBy: 'host' };
  for (const key of ['sessionId', 'nodeId', 'runId', 'authority']) {
    if (nonEmpty(raw[key]) && !CONTROL_RE.test(raw[key])) actor[key] = raw[key];
  }
  return actor;
}

export function actorIs(actor, kinds) {
  return isRecord(actor) && actor.resolvedBy === 'host' && kinds.includes(actor.kind);
}

export function consentProblem(consents, consentId, nodeRef, now) {
  const wantedTarget = targetOfNodeRef(nodeRef);
  const list = Array.isArray(consents) ? consents : [];
  const found = list.filter((item) => isRecord(item) && item.consentId === consentId);
  if (found.length !== 1) return { ok: false, code: CHANGE_ERRORS.CONSENT_REQUIRED };
  const consent = found[0];
  if (!validateConsentRecord(consent).ok) return { ok: false, code: CHANGE_ERRORS.CONSENT_REQUIRED };
  const state = consentState(consent, now);
  if (state === 'revoked') return { ok: false, code: CHANGE_ERRORS.CONSENT_REVOKED };
  if (state === 'expired') return { ok: false, code: CHANGE_ERRORS.CONSENT_EXPIRED };
  if (state !== 'active') return { ok: false, code: CHANGE_ERRORS.CONSENT_REQUIRED };
  if (consent.departmentId !== nodeRef.departmentId) return { ok: false, code: CHANGE_ERRORS.CONSENT_MISMATCH };
  const targets = Array.isArray(consent.targets) ? consent.targets : [];
  if (!targets.some((target) => isRecord(target)
    && target.workspace === wantedTarget.workspace
    && (target.departmentId === undefined || target.departmentId === wantedTarget.departmentId)
    && (target.nodeId === undefined || target.nodeId === wantedTarget.nodeId))) {
    return { ok: false, code: CHANGE_ERRORS.CONSENT_MISMATCH };
  }
  if (!isRecord(consent.scope) || consent.scope.nodeMetadata !== true) {
    return { ok: false, code: CHANGE_ERRORS.CONSENT_REQUIRED };
  }
  return {
    ok: true,
    consent,
    consentId: consent.consentId,
    consentSha256: sha256Hex(canonicalJson(consent)),
  };
}
