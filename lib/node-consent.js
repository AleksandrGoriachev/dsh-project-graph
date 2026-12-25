/**
 * Host enforcement consent/actorContext/per-node targets (задание 0773).
 *
 * Модуль — host-side политика для сервиса `structure.inventory.v1`:
 * - consent-запись проверяется по схеме 1.1.0 (required-поля, scope, targets,
 *   статус, срок) и никогда не принимается из FT-запроса;
 * - actorContext разрешает только host-источник; request.actorContext/
 *   request.consentId игнорируются;
 * - default deny: активный consent обязан покрывать actor (`by`), действие
 *   (`actions`, только read-only-analysis), target (workspace/departmentId/
 *   nodeId) и не истёкший `expiresAt`;
 * - `nodeMetadata`/`nodePrompts`/`nodeRuns` — независимые opt-in флаги;
 *   запрещённые scope-поля (sessions/rawSessions/credentials/
 *   foreignWorkspaces/externalTraining) не открывают данные никогда;
 * - объём и частота inventory ограничиваются host-настройками per actor/
 *   target/provider; отказ структурированный (`rate-limited` с retry-after /
 *   `inventory-limit-exceeded`) и без частичной выдачи;
 * - ошибки не содержат чужих данных, путей, prompt-текста или credentials;
 * - host audit получает только безопасные поля (без prompt/raw/credentials).
 *
 * Модуль pure: ФС, сеть и запись не используются. Consent/actorContext —
 * host-объекты, их читает переданный host-геттер на каждом вызове (без кэша
 * между вызовами); срок/отзыв действуют со следующего вызова.
 */

const SLUG_RE = /^[a-z][a-z0-9-]*$/u;
const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
const SHA_RE = /^[a-f0-9]{64}$/u;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;
const CONTROL_RE = /[\u0000-\u001f\u007f]/u;

/** TTL consent по умолчанию: 24 часа задаёт владелец при выдаче. */
export const DEFAULT_CONSENT_TTL_MS = 24 * 60 * 60 * 1000;

/** Единственное действие read-only-канала согласия. */
export const CONSENT_ACTIONS = Object.freeze(['read-only-analysis']);

/** Методы контрактного сервиса inventory (00772/0773). */
export const INVENTORY_OPERATIONS = Object.freeze([
  'listTargets', 'inventoryNodes', 'snapshotNode', 'getNodeEvaluationContext',
]);

/** Независимые node-scoped флаги consent. */
export const NODE_SCOPE_FLAGS = Object.freeze(['nodeMetadata', 'nodePrompts', 'nodeRuns']);

/** Scope-поля, которые 0773 никогда не открывает для inventory. */
export const FORBIDDEN_SCOPE_FLAGS = Object.freeze([
  'sessions', 'rawSessions', 'credentials', 'foreignWorkspaces', 'externalTraining',
]);

/** Канонические коды отказа consent/targets/scope/inventory. */
export const CONSENT_ERRORS = Object.freeze({
  CONSENT_REQUIRED: 'consent-required',
  CONSENT_EXPIRED: 'consent-expired',
  CONSENT_REVOKED: 'consent-revoked',
  TARGET_NOT_ALLOWED: 'target-not-allowed',
  PROMPT_CONSENT_REQUIRED: 'prompt-consent-required',
  NODE_RUN_CONSENT_REQUIRED: 'node-run-consent-required',
  NODE_NOT_EVALUABLE: 'node-not-evaluable',
  RATE_LIMITED: 'rate-limited',
  INVENTORY_LIMIT_EXCEEDED: 'inventory-limit-exceeded',
});

/** Host-лимиты объёма/частоты inventory; значения не принимаются от FT. */
export const DEFAULT_INVENTORY_LIMITS = Object.freeze({
  maxNodes: 200,
  maxTargets: 200,
  maxElements: 1000,
  maxPromptChars: 20000,
  burst: 60,
  windowMs: 60000,
});

const ROOT_REQUIRED = [
  'consentId', 'departmentId', 'pluginVersion', 'artifactSha256', 'structureContract',
  'scope', 'actions', 'model', 'estimate', 'status', 'at', 'by', 'expiresAt', 'reason',
  'idempotencyKey',
];
/* 1.2.0: expiresAt обязателен только обычному consent; standing его запрещает. */
const ROOT_REQUIRED_COMMON = ROOT_REQUIRED.filter((key) => key !== 'expiresAt');
const ROOT_KEYS = new Set([
  ...ROOT_REQUIRED, 'targets', 'standing', 'mode', 'targetSet', 'revokedAt', 'revokedBy',
]);
const CONSENT_MODES = new Set(['request', 'standing']);
const TARGET_SETS = new Set(['host-local']);
const STANDING_SCOPE_FALSE = [
  'tasks', 'workflowArtifacts', 'handover', 'anchors', 'releases', 'git', 'exchangeLetters',
];
const SCOPE_REQUIRED = [
  'tasks', 'workflowArtifacts', 'handover', 'anchors', 'releases', 'git',
  'exchangeLetters', 'sessions', 'rawSessions', 'credentials', 'foreignWorkspaces',
  'externalTraining',
];
const SCOPE_KEYS = new Set([...SCOPE_REQUIRED, ...NODE_SCOPE_FLAGS]);
const SCOPE_FALSE = ['sessions', 'rawSessions', 'credentials', 'foreignWorkspaces', 'externalTraining'];
const ACTOR_KEYS = new Set([
  'sessionId', 'runId', 'nodeId', 'classId', 'department', 'scope', 'resolvedBy', 'resolvedAt',
]);
const TARGET_KEYS = new Set(['workspace', 'departmentId', 'nodeId']);
const NODE_REF_AUDIT_FIELDS = [
  'workspace', 'departmentId', 'departmentVersion', 'nodeId', 'classId', 'provider', 'model',
  'agentPreset', 'promptSha256', 'templateSha256', 'artifactSha256', 'configSha256', 'role',
];

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonEmpty(value) {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function slugOf(value) {
  return typeof value === 'string' && SLUG_RE.test(value) ? value : null;
}

function isTime(value) {
  return typeof value === 'string' && TIME_RE.test(value) && Number.isFinite(Date.parse(value));
}

/** Стабильный host id воркспейса: не путь, без traversal/alias/control. */
export function isSafeWorkspaceId(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) return false;
  if (CONTROL_RE.test(value)) return false;
  if (value.includes('/') || value.includes('\\') || value.includes('..')) return false;
  if (/^[A-Za-z]:/u.test(value)) return false;
  return true;
}

function clockMs(now) {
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

function isoAt(ms) {
  return new Date(ms).toISOString();
}

function positiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function denial(code, extra = {}) {
  const value = String(code || CONSENT_ERRORS.CONSENT_REQUIRED);
  return { ok: false, code: value, error: value, ...extra };
}

/* ------------------------------------------------------------------ */
/* Consent record validation                                            */
/* ------------------------------------------------------------------ */

function targetErrors(target) {
  const errors = [];
  if (!isRecord(target)) return ['targets.item'];
  for (const key of Object.keys(target)) {
    if (!TARGET_KEYS.has(key)) errors.push('targets.unexpected-property');
  }
  if (!isSafeWorkspaceId(target.workspace)) errors.push('targets.workspace');
  if (target.departmentId !== undefined && !slugOf(target.departmentId)) errors.push('targets.departmentId');
  if (target.nodeId !== undefined) {
    if (!slugOf(target.nodeId)) errors.push('targets.nodeId');
    if (target.departmentId === undefined || !slugOf(target.departmentId)) errors.push('targets.nodeId');
  }
  return errors;
}

function scopeErrors(scope) {
  const errors = [];
  if (!isRecord(scope)) return ['scope'];
  for (const key of SCOPE_REQUIRED) {
    if (!Object.hasOwn(scope, key)) errors.push('scope.' + key);
  }
  for (const key of Object.keys(scope)) {
    if (!SCOPE_KEYS.has(key)) errors.push('scope.unexpected-property');
  }
  for (const key of [...SCOPE_REQUIRED, ...NODE_SCOPE_FLAGS]) {
    if (Object.hasOwn(scope, key) && typeof scope[key] !== 'boolean') errors.push('scope.' + key);
  }
  for (const key of SCOPE_FALSE) {
    if (scope[key] === true) errors.push('scope.' + key);
  }
  for (const key of NODE_SCOPE_FLAGS) {
    if (Object.hasOwn(scope, key) && typeof scope[key] !== 'boolean') errors.push('scope.' + key);
  }
  return errors;
}

function modelErrors(model) {
  const errors = [];
  if (!isRecord(model)) return ['model'];
  for (const key of Object.keys(model)) {
    if (!['provider', 'model', 'reasoningEffort'].includes(key)) errors.push('model.unexpected-property');
  }
  for (const key of ['provider', 'model']) {
    if (!nonEmpty(model[key])) errors.push('model.' + key);
  }
  if (model.reasoningEffort !== undefined && !nonEmpty(model.reasoningEffort)) errors.push('model.reasoningEffort');
  return errors;
}

function estimateErrors(estimate) {
  const errors = [];
  if (!isRecord(estimate)) return ['estimate'];
  for (const key of Object.keys(estimate)) {
    if (!['tokens', 'cost', 'currency'].includes(key)) errors.push('estimate.unexpected-property');
  }
  if (!Number.isInteger(estimate.tokens) || estimate.tokens < 0) errors.push('estimate.tokens');
  if (typeof estimate.cost !== 'number' || !Number.isFinite(estimate.cost) || estimate.cost < 0) errors.push('estimate.cost');
  if (typeof estimate.currency !== 'string' || estimate.currency.length < 3) errors.push('estimate.currency');
  return errors;
}

/** 1.2.0: запись — install-level standing consent (без TTL, host-local targets). */
export function isStandingConsent(consent) {
  return isRecord(consent) && (consent.standing === true || consent.mode === 'standing');
}

function standingScopeErrors(scope) {
  const errors = [];
  if (!isRecord(scope)) return ['scope'];
  if (scope.nodeMetadata !== true) errors.push('scope.nodeMetadata');
  for (const key of STANDING_SCOPE_FALSE) {
    if (scope[key] !== false) errors.push('scope.' + key);
  }
  for (const key of ['nodePrompts', 'nodeRuns']) {
    if (Object.hasOwn(scope, key) && scope[key] !== false) errors.push('scope.' + key);
  }
  return errors;
}

/**
 * Проверить consent-запись по схемам 1.1.0/1.2.0 и правилам 0773.
 * Обычная запись требует expiresAt; standing (1.2.0) — mode/standing,
 * targetSet host-local, revokedAt и запрещает targets/expiresAt.
 * Возвращает только generic-ошибки (имена полей), без значений и путей.
 */
export function validateConsentRecord(consent) {
  const errors = [];
  if (!isRecord(consent)) return { ok: false, errors: ['consent'] };
  for (const key of ROOT_REQUIRED_COMMON) {
    if (!Object.hasOwn(consent, key)) errors.push(key);
  }
  for (const key of Object.keys(consent)) {
    if (!ROOT_KEYS.has(key)) errors.push('unexpected-property');
  }
  for (const key of ['consentId', 'by', 'reason', 'idempotencyKey']) {
    if (Object.hasOwn(consent, key) && !nonEmpty(consent[key])) errors.push(key);
  }
  if (!slugOf(consent.departmentId)) errors.push('departmentId');
  if (!(typeof consent.pluginVersion === 'string' && SEMVER_RE.test(consent.pluginVersion))) errors.push('pluginVersion');
  if (!(typeof consent.artifactSha256 === 'string' && SHA_RE.test(consent.artifactSha256))) errors.push('artifactSha256');
  if (consent.structureContract !== 1) errors.push('structureContract');
  if (!['pending', 'granted', 'declined', 'expired', 'revoked'].includes(consent.status)) errors.push('status');
  if (!isTime(consent.at)) errors.push('at');
  if (consent.standing !== undefined && typeof consent.standing !== 'boolean') errors.push('standing');
  if (consent.mode !== undefined && !CONSENT_MODES.has(consent.mode)) errors.push('mode');
  if (consent.targetSet !== undefined && !TARGET_SETS.has(consent.targetSet)) errors.push('targetSet');
  const standing = isStandingConsent(consent);
  if (standing) {
    if (consent.standing !== true) errors.push('standing');
    if (consent.mode !== 'standing') errors.push('mode');
    if (consent.targetSet !== 'host-local') errors.push('targetSet');
    if (!Object.hasOwn(consent, 'revokedAt')) errors.push('revokedAt');
    else if (!(consent.revokedAt === null || isTime(consent.revokedAt))) errors.push('revokedAt');
    if (Object.hasOwn(consent, 'expiresAt')) errors.push('expiresAt');
    if (Object.hasOwn(consent, 'targets')) errors.push('targets');
    if (consent.status !== 'granted') errors.push('status');
    errors.push(...standingScopeErrors(consent.scope));
  } else {
    if (!Object.hasOwn(consent, 'expiresAt') || !isTime(consent.expiresAt)) errors.push('expiresAt');
    if (Object.hasOwn(consent, 'targetSet')) errors.push('targetSet');
    if (consent.standing !== undefined && consent.standing !== false) errors.push('standing');
    if (consent.mode !== undefined && consent.mode !== 'request') errors.push('mode');
    if (Object.hasOwn(consent, 'revokedAt')
      && !(consent.revokedAt === null || isTime(consent.revokedAt))) errors.push('revokedAt');
  }
  if (consent.revokedBy !== undefined && !nonEmpty(consent.revokedBy)) errors.push('revokedBy');
  if (!Array.isArray(consent.actions) || consent.actions.length === 0) {
    errors.push('actions');
  } else {
    if (consent.actions.length !== new Set(consent.actions).size) errors.push('actions');
    for (const action of consent.actions) {
      if (!CONSENT_ACTIONS.includes(action)) errors.push('actions');
    }
  }
  errors.push(...scopeErrors(consent.scope));
  errors.push(...modelErrors(consent.model));
  errors.push(...estimateErrors(consent.estimate));
  if (consent.targets !== undefined) {
    if (!Array.isArray(consent.targets) || consent.targets.length === 0) {
      errors.push('targets');
    } else {
      const seen = new Set();
      for (const target of consent.targets) {
        errors.push(...targetErrors(target));
        if (isRecord(target) && isSafeWorkspaceId(target.workspace)) {
          const key = target.workspace + '\u0000' + (target.departmentId ?? '')
            + '\u0000' + (target.nodeId ?? '');
          if (seen.has(key)) errors.push('targets.duplicate');
          seen.add(key);
        }
      }
    }
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

/** Host-выдача consent-записи: TTL по умолчанию 24 ч, без авто-продления. */
export function createHostConsent(input, options = {}) {
  const source = isRecord(input) ? input : {};
  const settings = isRecord(options) ? options : {};
  const now = clockMs(settings.now);
  const ttl = positiveInt(settings.ttlMs, DEFAULT_CONSENT_TTL_MS);
  const scope = {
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
    nodeMetadata: false,
    nodePrompts: false,
    nodeRuns: false,
    ...(isRecord(source.scope) ? source.scope : {}),
  };
  const record = {
    structureContract: 1,
    actions: ['read-only-analysis'],
    status: 'granted',
    at: isoAt(now),
    expiresAt: isoAt(now + ttl),
    ...source,
    scope,
  };
  if (!Object.hasOwn(source, 'at')) record.at = isoAt(now);
  if (!Object.hasOwn(source, 'expiresAt')) record.expiresAt = isoAt(now + ttl);
  const check = validateConsentRecord(record);
  return check.ok ? { ok: true, errors: [], consent: record } : { ok: false, errors: check.errors };
}

/** Состояние consent на момент вызова (expiresAt/status проверяются каждый раз). */
export function consentState(consent, now) {
  const ms = clockMs(now);
  if (!isRecord(consent)) return 'inactive';
  if (isStandingConsent(consent)) {
    if (consent.status === 'revoked') return 'revoked';
    if (consent.status === 'expired') return 'expired';
    if (consent.status !== 'granted') return 'inactive';
    if (consent.revokedAt !== null && consent.revokedAt !== undefined) return 'revoked';
    return 'active';
  }
  if (consent.status === 'revoked') return 'revoked';
  if (consent.status === 'expired') return 'expired';
  if (consent.status !== 'granted') return 'inactive';
  const expires = Date.parse(consent.expiresAt);
  if (!Number.isFinite(expires)) return 'expired';
  return expires <= ms ? 'expired' : 'active';
}

/** Нормализация target: workspace обязателен, nodeId требует departmentId. */
export function normalizeTarget(value) {
  if (!isRecord(value)) return { ok: false };
  if (!isSafeWorkspaceId(value.workspace)) return { ok: false };
  const target = { workspace: value.workspace };
  if (value.departmentId !== undefined) {
    if (!slugOf(value.departmentId)) return { ok: false };
    target.departmentId = value.departmentId;
  }
  if (value.nodeId !== undefined) {
    if (!slugOf(value.nodeId) || !target.departmentId) return { ok: false };
    target.nodeId = value.nodeId;
  }
  return { ok: true, target };
}

/** Consent-target покрывает запрошенный target только по перечисленным фильтрам. */
export function targetMatches(consentTarget, requestTarget) {
  if (!isRecord(consentTarget) || !isRecord(requestTarget)) return false;
  if (!isSafeWorkspaceId(consentTarget.workspace) || !isSafeWorkspaceId(requestTarget.workspace)) return false;
  if (consentTarget.workspace !== requestTarget.workspace) return false;
  if (consentTarget.departmentId !== undefined && consentTarget.departmentId !== requestTarget.departmentId) return false;
  if (consentTarget.nodeId !== undefined && consentTarget.nodeId !== requestTarget.nodeId) return false;
  return true;
}

function targetSpecificity(target) {
  return (target.departmentId !== undefined ? 1 : 0) + (target.nodeId !== undefined ? 1 : 0);
}

function actorMatches(by, actorContext) {
  if (!nonEmpty(by) || !isRecord(actorContext)) return false;
  return by === actorContext.sessionId || by === actorContext.nodeId;
}

function hostTargetList(value) {
  const raw = Array.isArray(value)
    ? value
    : (isRecord(value) && Array.isArray(value.targets)
      ? value.targets
      : (isRecord(value) ? [value] : []));
  const out = [];
  for (const item of raw) {
    const parsed = normalizeTarget(item);
    if (parsed.ok) out.push(parsed.target);
  }
  return out;
}

function matchingTargetOf(consent, wanted, hostTargets) {
  if (isStandingConsent(consent)) {
    if (consent.targetSet !== 'host-local') return null;
    const found = hostTargets.filter((item) => targetMatches(item, wanted))
      .sort((left, right) => targetSpecificity(right) - targetSpecificity(left))[0];
    return found || null;
  }
  const targets = Array.isArray(consent.targets) ? consent.targets : [];
  const found = targets.filter((item) => targetMatches(item, wanted))
    .sort((left, right) => targetSpecificity(right) - targetSpecificity(left))[0];
  return found || null;
}

/**
 * Выбрать активный consent для actor/action/target. Default deny.
 * Возвращает {ok:true, consent, scope, target} либо {ok:false, code, consentId?}.
 */
export function selectConsent({
  consents, actorContext, target, action = 'read-only-analysis', now, hostTargets, localTargets,
} = {}) {
  const list = Array.isArray(consents) ? consents : [];
  const valid = list.filter((item) => validateConsentRecord(item).ok);
  if (valid.length === 0) return denial(CONSENT_ERRORS.CONSENT_REQUIRED);
  if (!isRecord(actorContext)) return denial(CONSENT_ERRORS.CONSENT_REQUIRED);
  const targetResult = normalizeTarget(target);
  if (!targetResult.ok) return denial(CONSENT_ERRORS.TARGET_NOT_ALLOWED);
  const wanted = targetResult.target;
  const local = hostTargetList(hostTargets ?? localTargets);
  const forActor = valid.filter((item) => Array.isArray(item.actions)
    && item.actions.includes(action)
    && (isStandingConsent(item) || actorMatches(item.by, actorContext)));
  if (forActor.length === 0) return denial(CONSENT_ERRORS.CONSENT_REQUIRED);
  const matching = [];
  for (const item of forActor) {
    const matchedTarget = matchingTargetOf(item, wanted, local);
    if (matchedTarget) matching.push({ item, matchedTarget });
  }
  if (matching.length === 0) {
    const anyActive = forActor.some((item) => consentState(item, now) === 'active');
    if (anyActive) return denial(CONSENT_ERRORS.TARGET_NOT_ALLOWED);
    return denial(CONSENT_ERRORS.CONSENT_REQUIRED);
  }
  const active = matching.filter((entry) => consentState(entry.item, now) === 'active');
  if (active.length > 0) {
    const chosenEntry = [...active].sort((left, right) => {
      const delta = targetSpecificity(right.matchedTarget) - targetSpecificity(left.matchedTarget);
      if (delta !== 0) return delta;
      const atDelta = String(right.item.at).localeCompare(String(left.item.at));
      if (atDelta !== 0) return atDelta;
      return String(right.item.expiresAt ?? '').localeCompare(String(left.item.expiresAt ?? ''));
    })[0];
    const chosen = chosenEntry.item;
    const scope = { ...chosen.scope };
    for (const flag of NODE_SCOPE_FLAGS) if (typeof scope[flag] !== 'boolean') scope[flag] = false;
    for (const flag of FORBIDDEN_SCOPE_FLAGS) {
      if (scope[flag] !== false) return denial(CONSENT_ERRORS.CONSENT_REQUIRED, { consentId: chosen.consentId });
    }
    return { ok: true, consent: chosen, consentId: chosen.consentId, scope, target: wanted };
  }
  const revoked = matching.find((entry) => consentState(entry.item, now) === 'revoked');
  if (revoked) return denial(CONSENT_ERRORS.CONSENT_REVOKED, { consentId: revoked.item.consentId });
  const expired = matching.find((entry) => consentState(entry.item, now) === 'expired');
  if (expired) return denial(CONSENT_ERRORS.CONSENT_EXPIRED, { consentId: expired.item.consentId });
  return denial(CONSENT_ERRORS.CONSENT_REQUIRED, { consentId: matching[0].item.consentId });
}

/** Проверка scope для операции; null — разрешено. */
export function scopeProblem(operation, scope, includePrompt = false) {
  const flags = isRecord(scope) ? scope : {};
  if (flags.nodeMetadata !== true) return CONSENT_ERRORS.CONSENT_REQUIRED;
  if (operation === 'getNodeEvaluationContext' && flags.nodeRuns !== true) {
    return CONSENT_ERRORS.NODE_RUN_CONSENT_REQUIRED;
  }
  if (operation === 'snapshotNode' && includePrompt === true && flags.nodePrompts !== true) {
    return CONSENT_ERRORS.PROMPT_CONSENT_REQUIRED;
  }
  return null;
}

/** Проверить actorContext: обязателен, resolvedBy только host, поля по схеме. */
export function validateActorContext(record) {
  const errors = [];
  if (!isRecord(record)) return { ok: false, errors: ['actorContext'] };
  const required = ['sessionId', 'runId', 'nodeId', 'classId', 'department', 'scope', 'resolvedBy'];
  for (const key of required) {
    if (!Object.hasOwn(record, key) || !nonEmpty(record[key])) errors.push(key);
  }
  for (const key of Object.keys(record)) {
    if (!ACTOR_KEYS.has(key)) errors.push('unexpected-property');
  }
  if (record.department !== undefined && !slugOf(record.department)) errors.push('department');
  if (record.resolvedBy !== 'host') errors.push('resolvedBy');
  if (record.resolvedAt !== undefined && !isTime(record.resolvedAt)) errors.push('resolvedAt');
  if (errors.length > 0) return { ok: false, errors: [...new Set(errors)] };
  const value = {};
  for (const key of ACTOR_KEYS) {
    if (Object.hasOwn(record, key)) value[key] = record[key];
  }
  return { ok: true, errors: [], value };
}

/** Санитизировать actorContext для audit (только схема, без чужих полей). */
export function safeActorContext(record) {
  const check = validateActorContext(record);
  return check.ok ? check.value : null;
}

/* ------------------------------------------------------------------ */
/* Rate limiter: per actor/target/provider, burst/window/retry-after    */
/* ------------------------------------------------------------------ */

export function createInventoryRateLimiter(options = {}) {
  const settings = isRecord(options) ? options : {};
  const burst = positiveInt(settings.burst, DEFAULT_INVENTORY_LIMITS.burst);
  const windowMs = positiveInt(settings.windowMs, DEFAULT_INVENTORY_LIMITS.windowMs);
  const clock = () => clockMs(settings.now);
  const buckets = new Map();

  function prune(key, timestamp) {
    const rows = buckets.get(key);
    if (!rows) return [];
    const kept = rows.filter((at) => at > timestamp - windowMs);
    if (kept.length > 0) buckets.set(key, kept);
    else buckets.delete(key);
    return kept;
  }

  /* Подмести bucket'ы всех ключей, а не только текущего: ключ, который FT
     больше не потребляет (новый nodeId на каждый вызов), иначе оставался бы
     в Map навсегда. Окно одного ключа совпадает с windowMs. */
  function sweep(timestamp) {
    for (const key of [...buckets.keys()]) prune(key, timestamp);
  }

  function consume(keys) {
    const unique = [...new Set((Array.isArray(keys) ? keys : [])
      .filter((key) => typeof key === 'string' && key.length > 0))];
    if (unique.length === 0) return { ok: true };
    const timestamp = clock();
    sweep(timestamp);
    let retryAfterMs = 0;
    for (const key of unique) {
      const rows = prune(key, timestamp);
      if (rows.length >= burst) {
        const wait = rows[0] + windowMs - timestamp;
        retryAfterMs = retryAfterMs === 0 ? Math.max(1, wait) : Math.min(retryAfterMs, Math.max(1, wait));
      }
    }
    if (retryAfterMs > 0) {
      return {
        ok: false,
        code: CONSENT_ERRORS.RATE_LIMITED,
        error: CONSENT_ERRORS.RATE_LIMITED,
        retryAfterMs,
        retryAfter: Math.ceil(retryAfterMs / 1000),
      };
    }
    for (const key of unique) {
      const rows = buckets.get(key);
      if (rows) rows.push(timestamp);
      else buckets.set(key, [timestamp]);
    }
    return { ok: true };
  }

  return {
    consume,
    reset() { buckets.clear(); },
    snapshot() {
      return [...buckets.entries()].map(([key, rows]) => ({ key, count: rows.length }));
    },
    burst,
    windowMs,
  };
}

/** Нормализовать host-лимиты; невалидное значение — безопасный default. */
export function normalizeInventoryLimits(limits, rate) {
  const input = isRecord(limits) ? limits : {};
  const rateInput = isRecord(rate) ? rate : (isRecord(input.rate) ? input.rate : {});
  const pick = (key, fallback, fromRate = false) => {
    if (fromRate) return positiveInt(rateInput[key] ?? input[key], fallback);
    return positiveInt(input[key], fallback);
  };
  return {
    maxNodes: pick('maxNodes', DEFAULT_INVENTORY_LIMITS.maxNodes),
    maxTargets: pick('maxTargets', DEFAULT_INVENTORY_LIMITS.maxTargets),
    maxElements: pick('maxElements', DEFAULT_INVENTORY_LIMITS.maxElements),
    maxPromptChars: pick('maxPromptChars', DEFAULT_INVENTORY_LIMITS.maxPromptChars),
    burst: pick('burst', DEFAULT_INVENTORY_LIMITS.burst, true),
    windowMs: pick('windowMs', DEFAULT_INVENTORY_LIMITS.windowMs, true),
  };
}

function consentReader(source) {
  if (!source) return async () => [];
  if (typeof source === 'function') return async () => source();
  if (Array.isArray(source)) return async () => source;
  if (isRecord(source)) {
    if (typeof source.list === 'function') return async () => source.list();
    if (typeof source.getConsents === 'function') return async () => source.getConsents();
    if (Array.isArray(source.consents)) return async () => source.consents;
  }
  return async () => [];
}

function actorReader(source) {
  if (!source) return async () => null;
  if (typeof source === 'function') return async (context) => source(context || {});
  if (isRecord(source)) return async () => source;
  return async () => null;
}

function bindingReader(source) {
  if (!source) return async () => null;
  if (typeof source === 'function') return async () => source();
  if (isRecord(source)) return async () => source;
  return async () => null;
}

function hostTargetsReader(source) {
  if (!source) return async () => [];
  if (typeof source === 'function') {
    return async () => {
      try {
        return await source();
      } catch {
        return [];
      }
    };
  }
  return async () => source;
}

function auditTarget(target) {
  const result = normalizeTarget(target);
  return result.ok ? result.target : null;
}

function actorKeyOf(actorContext) {
  if (!isRecord(actorContext)) return 'actor:unknown';
  return 'actor:' + (nonEmpty(actorContext.sessionId) || nonEmpty(actorContext.nodeId) || 'unknown');
}

function targetKeyOf(target) {
  if (!isRecord(target)) return 'target:invalid';
  return 'target:' + target.workspace
    + (target.departmentId !== undefined ? '\u0000' + target.departmentId : '')
    + (target.nodeId !== undefined ? '\u0000' + target.nodeId : '');
}

function providersOf(inventory, node) {
  const providers = new Set();
  const add = (row) => {
    if (isRecord(row) && nonEmpty(row.provider)) providers.add(row.provider);
  };
  if (isRecord(inventory)) {
    for (const row of Array.isArray(inventory.nodes) ? inventory.nodes : []) add(row);
    for (const row of Array.isArray(inventory.libraryEntries) ? inventory.libraryEntries : []) add(row);
  }
  add(node);
  return [...providers];
}

/**
 * Host-авторизатор для сервиса inventory: consent/targets/scope + лимиты.
 *
 * options: { now, getConsents|consents, resolveActorContext|actorContext,
 *            limits, rate, rateLimiter }.
 * Возвращает решение {ok:true, actorContext, consentId, target, scope,
 * consent, admit(context)} или отказ с каноническим кодом. Никакие поля
 * request.actorContext/request.consentId не читаются.
 */
export function createInventoryAuthorizer(options = {}) {
  const settings = isRecord(options) ? options : {};
  const getConsents = consentReader(settings.getConsents ?? settings.consents ?? settings.consentStore);
  const getActor = actorReader(settings.resolveActorContext ?? settings.actorContext);
  const getBinding = bindingReader(settings.consentBinding ?? settings.getConsentBinding);
  const getHostTargets = hostTargetsReader(
    settings.getHostTargets ?? settings.hostTargets ?? settings.localTargets,
  );
  const limits = normalizeInventoryLimits(settings.limits, settings.rate);
  const rateLimiter = settings.rateLimiter || createInventoryRateLimiter({
    burst: limits.burst,
    windowMs: limits.windowMs,
    now: settings.now,
  });
  const now = () => clockMs(settings.now);

  function admit(grant, context = {}) {
    const operation = context.operation || grant.operation;
    const target = context.target || grant.target;
    const inventory = isRecord(context.inventory) ? context.inventory : {};
    const nodes = Array.isArray(inventory.nodes) ? inventory.nodes : [];
    const libraryEntries = Array.isArray(inventory.libraryEntries) ? inventory.libraryEntries : [];
    if (operation === 'listTargets' && Array.isArray(context.targets)
      && context.targets.length > limits.maxTargets) {
      return denial(CONSENT_ERRORS.INVENTORY_LIMIT_EXCEEDED);
    }
    if (operation === 'inventoryNodes') {
      if (nodes.length > limits.maxNodes || nodes.length + libraryEntries.length > limits.maxElements) {
        return denial(CONSENT_ERRORS.INVENTORY_LIMIT_EXCEEDED);
      }
    }
    if (operation === 'snapshotNode' && Number.isFinite(context.promptLength)
      && context.promptLength > limits.maxPromptChars) {
      return denial(CONSENT_ERRORS.INVENTORY_LIMIT_EXCEEDED);
    }
    const keys = [actorKeyOf(grant.actorContext), targetKeyOf(target)];
    for (const provider of providersOf(inventory, context.node)) keys.push('provider:' + provider);
    const rate = rateLimiter.consume(keys);
    if (!rate.ok) {
      return denial(CONSENT_ERRORS.RATE_LIMITED, {
        retryAfterMs: rate.retryAfterMs, retryAfter: rate.retryAfter,
      });
    }
    return { ok: true };
  }

  async function authorize(request = {}) {
    const operation = nonEmpty(request && request.operation);
    if (!operation || !INVENTORY_OPERATIONS.includes(operation)) {
      return denial(CONSENT_ERRORS.CONSENT_REQUIRED);
    }
    const req = isRecord(request.request) ? request.request : {};
    let consents;
    try {
      consents = await getConsents();
    } catch {
      consents = [];
    }
    if (!Array.isArray(consents)) consents = [];
    const valid = consents.filter((item) => validateConsentRecord(item).ok);
    if (valid.length === 0) return denial(CONSENT_ERRORS.CONSENT_REQUIRED);
    let rawActor;
    try {
      rawActor = await getActor({ operation });
    } catch {
      rawActor = null;
    }
    const actorCheck = validateActorContext(rawActor);
    if (!actorCheck.ok) {
      return denial(CONSENT_ERRORS.CONSENT_REQUIRED, { target: auditTarget(req.target ?? req) });
    }
    const actorContext = actorCheck.value;
    const targetSource = isRecord(req.target) ? req.target : req;
    const targetResult = normalizeTarget(targetSource);
    if (!targetResult.ok) {
      return denial(CONSENT_ERRORS.TARGET_NOT_ALLOWED, { actorContext });
    }
    const target = targetResult.target;
    let hostTargets = [];
    try {
      hostTargets = await getHostTargets();
    } catch {
      hostTargets = [];
    }
    const selected = selectConsent({
      consents: valid, actorContext, target, now: now(), hostTargets,
    });
    if (!selected.ok) {
      return denial(selected.code, {
        actorContext,
        target,
        consentId: selected.consentId,
      });
    }
    let binding = null;
    try {
      binding = await getBinding();
    } catch {
      binding = null;
    }
    if (isRecord(binding)) {
      const wantedVersion = nonEmpty(binding.pluginVersion);
      const wantedDigest = nonEmpty(binding.artifactSha256);
      if ((wantedVersion && selected.consent.pluginVersion !== wantedVersion)
        || (wantedDigest && selected.consent.artifactSha256 !== wantedDigest)) {
        return denial(CONSENT_ERRORS.CONSENT_REQUIRED, {
          actorContext, target, consentId: selected.consent.consentId,
        });
      }
    }
    const includePrompt = req.includePrompt === true;
    const problem = scopeProblem(operation, selected.scope, includePrompt);
    if (problem) {
      return denial(problem, { actorContext, target, consentId: selected.consent.consentId });
    }
    const grant = {
      ok: true,
      operation,
      target,
      actorContext,
      consentId: selected.consent.consentId,
      consent: selected.consent,
      scope: selected.scope,
      includePrompt,
      limits,
    };
    grant.admit = (context = {}) => admit(grant, { ...context, operation, target: context.target || target });
    return grant;
  }

  authorize.rateLimiter = rateLimiter;
  authorize.limits = limits;
  return authorize;
}

/* ------------------------------------------------------------------ */
/* Host audit: redaction, retention                                     */
/* ------------------------------------------------------------------ */

function safeNodeRef(ref) {
  if (!isRecord(ref)) return null;
  const out = {};
  for (const field of NODE_REF_AUDIT_FIELDS) {
    if (typeof ref[field] === 'string' && ref[field].length > 0) out[field] = ref[field];
  }
  if (!isSafeWorkspaceId(out.workspace) || !slugOf(out.departmentId) || !slugOf(out.nodeId)) return null;
  return out;
}

/* Whitelist кодов audit: канонические коды 0773 и сервиса inventory;
   произвольный текст/чужая строка кода в audit не попадают. */
const INVENTORY_AUDIT_CODES = new Set([
  ...Object.values(CONSENT_ERRORS),
  'node-not-found',
  'inventory-unavailable',
]);

/**
 * Санитизировать запись audit: только разрешённые поля и формы.
 * prompt-содержимое, raw-сессии, credentials, folder/uid и чужие ключи
 * отбрасываются; target/actorContext проходят строгую валидацию.
 */
export function sanitizeInventoryAudit(entry) {
  const source = isRecord(entry) ? entry : {};
  const out = {};
  if (nonEmpty(source.at)) out.at = source.at;
  const actor = safeActorContext(source.actorContext);
  if (actor) out.actorContext = actor;
  if (nonEmpty(source.consentId)) out.consentId = source.consentId;
  const target = auditTarget(source.target);
  if (target) out.target = target;
  if (nonEmpty(source.operation)) out.operation = source.operation;
  if (INVENTORY_AUDIT_CODES.has(source.code)) out.code = source.code;
  if (source.result === 'ok' || source.result === 'denied') out.result = source.result;
  const nodeRef = safeNodeRef(source.nodeRef);
  if (nodeRef) out.nodeRef = nodeRef;
  const configSha = source.configSha256;
  if (typeof configSha === 'string' && SHA_RE.test(configSha)) out.configSha256 = configSha;
  if (typeof source.replayed === 'boolean') out.replayed = source.replayed;
  if (Number.isInteger(source.nodeCount) && source.nodeCount >= 0) out.nodeCount = source.nodeCount;
  if (Number.isInteger(source.promptLength) && source.promptLength >= 0) out.promptLength = source.promptLength;
  return out;
}

/** Poison-proof host audit log с ограниченной retention. */
export function createInventoryAuditLog(options = {}) {
  const settings = isRecord(options) ? options : {};
  const limit = positiveInt(settings.limit, 500);
  const entries = [];
  return {
    write(entry) {
      const clean = sanitizeInventoryAudit(entry);
      entries.push(clean);
      while (entries.length > limit) entries.shift();
      return clean;
    },
    entries() {
      return entries.map((entry) => JSON.parse(JSON.stringify(entry)));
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
