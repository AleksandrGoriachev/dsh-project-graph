/**
 * Consent grant/revoke flow и automation gate (задание 0778, Structure 1.1.0).
 *
 * Product-flow поверх host-consent 0773:
 * - `createConsentFlow` — явные host/owner действия `grant` и `revoke`:
 *   создают/меняют host-consent-запись, отдают UI-событие ровно один раз,
 *   пишут sanitized audit; retry идемпотентен по `idempotencyKey` и не
 *   повторяет side effect/событие. Уже отозванный/истёкший consent не
 *   включается повторно; TTL задаёт host (по умолчанию 24 ч), запрос не
 *   может продлить срок или обойти revoke/expiry.
 * - `resolveHostActorContext` — actorContext только от host-resolver;
 *   `request.actorContext`/`resolvedBy` не читаются; невалидный контекст —
 *   `actor-required`/`actor-invalid`.
 * - `createAutomationGate` — автоматизация только для явно разрешённых
 *   host-действий; автостарт, фоновое/повторное включение consent,
 *   grant/revoke/approve/apply/install/update/remove/release/publish и обход
 *   TTL/revoke запрещены. Retry с тем же `idempotencyKey` не повторяет
 *   handler; перед повтором consent перечитывается host-источником.
 *
 * Модуль не пишет ФС/сеть; состояние читается/пишется через host-getter и
 * commit-hook (или переданный host-массив). Ошибки — коды без значений.
 */
import { canonicalJson, sha256Hex } from './node-inventory.js';
import {
  CONSENT_ERRORS,
  DEFAULT_CONSENT_TTL_MS,
  consentState,
  createHostConsent,
  normalizeTarget,
  targetMatches,
  validateActorContext,
  validateConsentRecord,
} from './node-consent.js';
import { safeActorContext } from './node-consent.js';

const CONTROL_RE = /[\u0000-\u001f\u007f]/u;
const SLUG_RE = /^[a-z][a-z0-9-]*$/u;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;
const DEFAULT_AUDIT_LIMIT = 500;
const DEFAULT_IDEMPOTENCY_LIMIT = 500;

export const AUTOMATION_ALLOWED_ACTIONS = Object.freeze([
  'send-single-notice', 'read-only-analysis',
]);

export const AUTOMATION_FORBIDDEN_ACTIONS = Object.freeze([
  'grant-consent', 'revoke-consent', 'enable-consent', 'auto-start', 'start',
  'approve', 'apply', 'install', 'update', 'remove', 'release', 'publish',
  'rollback', 'edit-structure',
]);

/** Канонические коды отказа consent-flow/automation. */
export const CONSENT_FLOW_ERRORS = Object.freeze({
  ACTOR_REQUIRED: 'actor-required',
  ACTOR_INVALID: 'actor-invalid',
  ACTOR_FORBIDDEN: 'actor-forbidden',
  REQUEST_INVALID: 'request-invalid',
  CONSENT_INVALID: 'consent-invalid',
  CONSENT_NOT_FOUND: 'consent-not-found',
  CONSENT_REQUIRED: CONSENT_ERRORS.CONSENT_REQUIRED,
  CONSENT_EXPIRED: CONSENT_ERRORS.CONSENT_EXPIRED,
  CONSENT_REVOKED: CONSENT_ERRORS.CONSENT_REVOKED,
  CONSENT_MISMATCH: 'consent-mismatch',
  TARGET_NOT_ALLOWED: CONSENT_ERRORS.TARGET_NOT_ALLOWED,
  ALREADY_GRANTED: 'already-granted',
  IDEMPOTENCY_KEY_REQUIRED: 'idempotency-key-required',
  IDEMPOTENCY_CONFLICT: 'idempotency-conflict',
  AUTOMATION_FORBIDDEN: 'automation-forbidden',
  AUTOMATION_ACTION_FORBIDDEN: 'automation-action-forbidden',
  AUTOMATION_HANDLER_MISSING: 'automation-handler-missing',
  AUTOMATION_FAILED: 'automation-failed',
  IMPLICIT_APPROVAL_FORBIDDEN: 'implicit-approval-forbidden',
  TTL_EXTENSION_FORBIDDEN: 'ttl-extension-forbidden',
  RELEASE_FORBIDDEN: 'release-forbidden',
});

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

function isSafeToken(value, max = 512) {
  return typeof value === 'string' && value.length > 0 && value.length <= max
    && !CONTROL_RE.test(value);
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function deny(code) {
  return { ok: false, code, error: code };
}

function allow(extra = {}) {
  return { ok: true, ...extra };
}

function clockMs(now) {
  try {
    if (typeof now === 'function') return clockMs(now());
    if (now instanceof Date) return now.getTime();
    if (typeof now === 'number' && Number.isFinite(now)) return now;
    if (typeof now === 'string' && Number.isFinite(Date.parse(now))) return Date.parse(now);
  } catch {
    /* fallback */
  }
  return Date.now();
}

function positiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** Убрать actor/authority-поля запроса перед передачей host-резолверу. */
export function stripActorFields(request) {
  const out = isRecord(request) ? { ...request } : {};
  for (const key of [
    'actorContext', 'actor', 'resolvedBy', 'actorId', 'sessionId', 'runId',
    'nodeId', 'classId', 'department', 'scope', 'capabilities', 'authority', 'role',
  ]) {
    delete out[key];
  }
  return out;
}

/**
 * Разрешить actorContext только host-resolver-ом; request.actorContext и
 * прочие identity-поля FT игнорируются.
 */
export async function resolveHostActorContext({ resolve, request, operation } = {}) {
  let raw = null;
  try {
    if (typeof resolve === 'function') {
      raw = await resolve({
        ...(operation ? { operation } : {}),
        request: stripActorFields(request),
      });
    }
  } catch {
    raw = null;
  }
  if (!isRecord(raw)) return deny(CONSENT_FLOW_ERRORS.ACTOR_REQUIRED);
  const check = validateActorContext(raw);
  if (!check.ok) return deny(CONSENT_FLOW_ERRORS.ACTOR_INVALID);
  return allow({ actorContext: check.value });
}

/* ------------------------------------------------------------------ */
/* Audit consent/automation: whitelist, retention, access               */
/* ------------------------------------------------------------------ */

/** Whitelist-санитизация audit consent-flow/automation. */
export function sanitizeConsentFlowAudit(entry) {
  const source = isRecord(entry) ? entry : {};
  const out = {};
  if (isTime(source.at)) out.at = source.at;
  for (const key of ['operation', 'code', 'consentId', 'departmentId', 'action', 'status']) {
    if (isSafeToken(source[key], 128)) out[key] = source[key];
  }
  if (source.result === 'ok' || source.result === 'denied') out.result = source.result;
  if (typeof source.replayed === 'boolean') out.replayed = source.replayed;
  if (typeof source.emitted === 'boolean') out.emitted = source.emitted;
  const actor = safeActorContext(source.actorContext);
  if (actor) out.actorContext = actor;
  return out;
}

/** Host audit log consent-flow с retention и копиями на чтении. */
export function createConsentFlowAuditLog(options = {}) {
  const settings = isRecord(options) ? options : {};
  const limit = positiveInt(settings.limit, DEFAULT_AUDIT_LIMIT);
  const entries = [];
  return {
    write(entry) {
      const clean = sanitizeConsentFlowAudit(entry);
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

function sourceOf(settings) {
  return settings.getConsents ?? settings.consents;
}

async function readConsentList(source) {
  try {
    const value = typeof source === 'function' ? await source() : source;
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function findConsentById(list, consentId) {
  if (!nonEmpty(consentId)) return null;
  const matches = (Array.isArray(list) ? list : [])
    .filter((item) => isRecord(item) && item.consentId === consentId);
  return matches.length === 1 ? matches[0] : null;
}

/* ------------------------------------------------------------------ */
/* Consent grant/revoke flow                                            */
/* ------------------------------------------------------------------ */

/**
 * Host-процесс consent grant/revoke.
 *
 * options: { consents|getConsents, commitConsent, resolveActorContext,
 *            isOwner, emitEvent, now, ttlMs, audit, auditLimit,
 *            idempotencyLimit }.
 * `isOwner({operation, actorContext, request})` — host-проверка authority
 * владельца; без неё grant/revoke всегда отказ (default deny).
 */
export function createConsentFlow(options = {}) {
  const settings = isRecord(options) ? options : {};
  const ttlMs = positiveInt(settings.ttlMs, DEFAULT_CONSENT_TTL_MS);
  const idempotencyLimit = positiveInt(settings.idempotencyLimit, DEFAULT_IDEMPOTENCY_LIMIT);
  const auditLog = createConsentFlowAuditLog({ limit: settings.auditLimit });
  const auditSink = typeof settings.audit === 'function'
    ? settings.audit
    : (isRecord(settings.audit) && typeof settings.audit.write === 'function'
      ? (entry) => settings.audit.write(entry)
      : null);
  const eventSink = typeof settings.emitEvent === 'function'
    ? settings.emitEvent
    : (isRecord(settings.emitEvent) && typeof settings.emitEvent.emit === 'function'
      ? (event) => settings.emitEvent.emit(event)
      : null);
  const grantIdempotency = new Map();
  const revokeIdempotency = new Map();
  const nowMs = () => clockMs(settings.now);
  const nowIso = () => new Date(nowMs()).toISOString();

  async function emitAudit(entry, actorContext = null) {
    const clean = sanitizeConsentFlowAudit({
      at: nowIso(),
      ...entry,
      ...(actorContext ? { actorContext } : {}),
    });
    auditLog.write(clean);
    if (auditSink) {
      try { await auditSink(clean); } catch { /* host sink недоступен */ }
    }
    return clean;
  }

  async function commitConsent(previous, next) {
    if (typeof settings.commitConsent === 'function') {
      const outcome = await settings.commitConsent({ previous, next });
      if (outcome === false || (isRecord(outcome) && outcome.ok === false)) {
        throw new Error('commit rejected');
      }
      return;
    }
    if (Array.isArray(settings.consents)) {
      if (previous === null) {
        settings.consents.push(next);
        return;
      }
      let index = settings.consents.indexOf(previous);
      if (index < 0) {
        index = settings.consents.findIndex((item) => isRecord(item)
          && item.consentId === previous.consentId);
      }
      if (index < 0) throw new Error('consent not found');
      settings.consents[index] = next;
      return;
    }
    throw new Error('no commit path');
  }

  async function resolveOwner(operation, request) {
    const resolved = await resolveHostActorContext({
      operation,
      request,
      resolve: typeof settings.resolveActorContext === 'function'
        ? (context) => settings.resolveActorContext(context)
        : null,
    });
    if (!resolved.ok) return resolved;
    let owner = false;
    try {
      owner = typeof settings.isOwner === 'function'
        ? (await settings.isOwner({
          operation,
          actorContext: resolved.actorContext,
          request: stripActorFields(request),
        })) === true
        : false;
    } catch {
      owner = false;
    }
    if (!owner) return deny(CONSENT_FLOW_ERRORS.ACTOR_FORBIDDEN);
    return allow({ actorContext: resolved.actorContext });
  }

  async function emitEvent(event) {
    if (!eventSink) return false;
    try {
      await eventSink(clone(event));
      return true;
    } catch {
      return false;
    }
  }

  function cache(map, key, value) {
    map.set(key, value);
    while (map.size > idempotencyLimit) map.delete(map.keys().next().value);
  }

  function ownerIdentity(actorContext) {
    return nonEmpty(actorContext.sessionId) || nonEmpty(actorContext.nodeId) || '';
  }

  async function grant(request = {}) {
    const req = isRecord(request) ? request : {};
    const owner = await resolveOwner('grant', req);
    if (!owner.ok) {
      await emitAudit({ operation: 'grant', result: 'denied', code: owner.code });
      return deny(owner.code);
    }
    const actor = owner.actorContext;
    const key = isSafeToken(req.idempotencyKey) ? req.idempotencyKey : null;
    if (!key) {
      await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.IDEMPOTENCY_KEY_REQUIRED }, actor);
      return deny(CONSENT_FLOW_ERRORS.IDEMPOTENCY_KEY_REQUIRED);
    }
    const digest = sha256Hex(canonicalJson({
      actor: ownerIdentity(actor),
      departmentId: slugOf(req.departmentId),
      consentId: nonEmpty(req.consentId),
      pluginVersion: nonEmpty(req.pluginVersion),
      artifactSha256: nonEmpty(req.artifactSha256),
      scope: isRecord(req.scope) ? req.scope : null,
      targets: Array.isArray(req.targets) ? req.targets : null,
      actions: Array.isArray(req.actions) ? req.actions : null,
      model: isRecord(req.model) ? req.model : null,
      estimate: isRecord(req.estimate) ? req.estimate : null,
      reason: nonEmpty(req.reason),
      idempotencyKey: key,
    }));
    const replay = grantIdempotency.get(key);
    if (replay) {
      if (replay.digest !== digest) {
        await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.IDEMPOTENCY_CONFLICT, consentId: replay.consentId }, actor);
        return deny(CONSENT_FLOW_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      const consents = await readConsentList(sourceOf(settings));
      const current = findConsentById(consents, replay.consentId);
      if (!current || !validateConsentRecord(current).ok) {
        await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_REQUIRED, consentId: replay.consentId }, actor);
        return deny(CONSENT_FLOW_ERRORS.CONSENT_REQUIRED);
      }
      const state = consentState(current, nowMs());
      if (state === 'revoked') {
        await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_REVOKED, consentId: current.consentId }, actor);
        return deny(CONSENT_FLOW_ERRORS.CONSENT_REVOKED);
      }
      if (state === 'expired') {
        await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_EXPIRED, consentId: current.consentId }, actor);
        return deny(CONSENT_FLOW_ERRORS.CONSENT_EXPIRED);
      }
      if (state !== 'active') {
        await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_REQUIRED, consentId: current.consentId }, actor);
        return deny(CONSENT_FLOW_ERRORS.CONSENT_REQUIRED);
      }
      /* Событие consent-granted после успешного commit могло не доставиться
         (сбой emitEvent): храним его в replay-записи и переотправляем при
         retry, пока доставка не подтверждена; успешный emit не повторяем. */
      let emitted = false;
      let event = null;
      if (replay.emitted !== true && isRecord(replay.event)) {
        const redelivered = await emitEvent(replay.event);
        if (redelivered) {
          replay.emitted = true;
          emitted = true;
          event = clone(replay.event);
        }
      }
      await emitAudit({
        operation: 'grant', result: 'ok', consentId: current.consentId,
        departmentId: current.departmentId, replayed: true, emitted,
      }, actor);
      return { ok: true, consent: clone(current), consentId: current.consentId, replayed: true, emitted, event };
    }

    const consents = await readConsentList(sourceOf(settings));
    const requestedId = nonEmpty(req.consentId);
    let previous = null;
    if (requestedId) {
      const found = consents.filter((item) => isRecord(item) && item.consentId === requestedId);
      if (found.length > 1) {
        await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_INVALID }, actor);
        return deny(CONSENT_FLOW_ERRORS.CONSENT_INVALID);
      }
      if (found.length === 1) {
        previous = found[0];
        if (!validateConsentRecord(previous).ok) {
          await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_INVALID, consentId: requestedId }, actor);
          return deny(CONSENT_FLOW_ERRORS.CONSENT_INVALID);
        }
        const state = consentState(previous, nowMs());
        if (state === 'revoked') {
          await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_REVOKED, consentId: requestedId }, actor);
          return deny(CONSENT_FLOW_ERRORS.CONSENT_REVOKED);
        }
        if (state === 'expired') {
          await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_EXPIRED, consentId: requestedId }, actor);
          return deny(CONSENT_FLOW_ERRORS.CONSENT_EXPIRED);
        }
        if (state === 'active' && previous.status === 'granted') {
          await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.ALREADY_GRANTED, consentId: requestedId }, actor);
          return deny(CONSENT_FLOW_ERRORS.ALREADY_GRANTED);
        }
      }
    }

    const at = nowIso();
    const expiresAt = new Date(nowMs() + ttlMs).toISOString();
    const by = ownerIdentity(actor);
    const consentId = requestedId || 'consent-' + sha256Hex(canonicalJson({
      departmentId: slugOf(req.departmentId), idempotencyKey: key, at, by,
    })).slice(0, 16);
    if (!requestedId && findConsentById(consents, consentId)) {
      await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_INVALID, consentId }, actor);
      return deny(CONSENT_FLOW_ERRORS.CONSENT_INVALID);
    }
    let next;
    if (previous) {
      next = {
        ...clone(previous),
        status: 'granted',
        at,
        expiresAt,
        by,
      };
      const check = validateConsentRecord(next);
      if (!check.ok) {
        await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_INVALID, consentId }, actor);
        return { ...deny(CONSENT_FLOW_ERRORS.CONSENT_INVALID), errors: check.errors };
      }
    } else {
      const input = {
        consentId,
        departmentId: req.departmentId,
        pluginVersion: req.pluginVersion,
        artifactSha256: req.artifactSha256,
        structureContract: req.structureContract ?? 1,
        actions: Array.isArray(req.actions) ? req.actions : ['read-only-analysis'],
        model: req.model,
        estimate: req.estimate,
        status: 'granted',
        at,
        by,
        expiresAt,
        reason: req.reason,
        idempotencyKey: key,
      };
      if (isRecord(req.scope)) input.scope = req.scope;
      if (Array.isArray(req.targets)) input.targets = req.targets;
      const built = createHostConsent(input, { now: nowMs(), ttlMs });
      if (!built.ok) {
        await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_INVALID, consentId }, actor);
        return { ...deny(CONSENT_FLOW_ERRORS.CONSENT_INVALID), errors: built.errors };
      }
      next = built.consent;
    }
    try {
      await commitConsent(previous, next);
    } catch {
      await emitAudit({ operation: 'grant', result: 'denied', code: CONSENT_FLOW_ERRORS.REQUEST_INVALID, consentId }, actor);
      return deny(CONSENT_FLOW_ERRORS.REQUEST_INVALID);
    }
    const event = {
      type: 'consent-granted',
      consentId: next.consentId,
      departmentId: next.departmentId,
      at: next.at,
      expiresAt: next.expiresAt,
    };
    const emitted = await emitEvent(event);
    cache(grantIdempotency, key, {
      digest, consentId: next.consentId, event: clone(event), emitted,
    });
    await emitAudit({
      operation: 'grant', result: 'ok', consentId: next.consentId,
      departmentId: next.departmentId, replayed: false, emitted,
    }, actor);
    return {
      ok: true, consent: clone(next), consentId: next.consentId,
      replayed: false, emitted, event: emitted ? clone(event) : null,
    };
  }

  async function revoke(request = {}) {
    const req = isRecord(request) ? request : {};
    const owner = await resolveOwner('revoke', req);
    if (!owner.ok) {
      await emitAudit({ operation: 'revoke', result: 'denied', code: owner.code });
      return deny(owner.code);
    }
    const actor = owner.actorContext;
    const key = isSafeToken(req.idempotencyKey) ? req.idempotencyKey : null;
    if (!key) {
      await emitAudit({ operation: 'revoke', result: 'denied', code: CONSENT_FLOW_ERRORS.IDEMPOTENCY_KEY_REQUIRED }, actor);
      return deny(CONSENT_FLOW_ERRORS.IDEMPOTENCY_KEY_REQUIRED);
    }
    const consentId = nonEmpty(req.consentId);
    if (!consentId) {
      await emitAudit({ operation: 'revoke', result: 'denied', code: CONSENT_FLOW_ERRORS.REQUEST_INVALID }, actor);
      return deny(CONSENT_FLOW_ERRORS.REQUEST_INVALID);
    }
    const digest = sha256Hex(canonicalJson({
      actor: ownerIdentity(actor), consentId, idempotencyKey: key,
    }));
    const replay = revokeIdempotency.get(key);
    if (replay) {
      if (replay.digest !== digest) {
        await emitAudit({ operation: 'revoke', result: 'denied', code: CONSENT_FLOW_ERRORS.IDEMPOTENCY_CONFLICT, consentId }, actor);
        return deny(CONSENT_FLOW_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      const consents = await readConsentList(sourceOf(settings));
      const current = findConsentById(consents, replay.consentId);
      if (!current) {
        await emitAudit({ operation: 'revoke', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_NOT_FOUND, consentId: replay.consentId }, actor);
        return deny(CONSENT_FLOW_ERRORS.CONSENT_NOT_FOUND);
      }
      await emitAudit({
        operation: 'revoke', result: 'ok', consentId: current.consentId,
        replayed: true, emitted: false,
      }, actor);
      return { ok: true, consent: clone(current), revoked: true, replayed: true, emitted: false, event: null };
    }
    const consents = await readConsentList(sourceOf(settings));
    const current = findConsentById(consents, consentId);
    if (!current) {
      await emitAudit({ operation: 'revoke', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_NOT_FOUND, consentId }, actor);
      return deny(CONSENT_FLOW_ERRORS.CONSENT_NOT_FOUND);
    }
    if (!validateConsentRecord(current).ok) {
      await emitAudit({ operation: 'revoke', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_INVALID, consentId }, actor);
      return deny(CONSENT_FLOW_ERRORS.CONSENT_INVALID);
    }
    if (current.status === 'revoked') {
      cache(revokeIdempotency, key, { digest, consentId });
      await emitAudit({
        operation: 'revoke', result: 'ok', consentId, replayed: true, emitted: false,
      }, actor);
      return { ok: true, consent: clone(current), revoked: true, replayed: true, emitted: false, event: null };
    }
    const next = { ...clone(current), status: 'revoked' };
    const check = validateConsentRecord(next);
    if (!check.ok) {
      await emitAudit({ operation: 'revoke', result: 'denied', code: CONSENT_FLOW_ERRORS.CONSENT_INVALID, consentId }, actor);
      return deny(CONSENT_FLOW_ERRORS.CONSENT_INVALID);
    }
    try {
      await commitConsent(current, next);
    } catch {
      await emitAudit({ operation: 'revoke', result: 'denied', code: CONSENT_FLOW_ERRORS.REQUEST_INVALID, consentId }, actor);
      return deny(CONSENT_FLOW_ERRORS.REQUEST_INVALID);
    }
    const event = {
      type: 'consent-revoked', consentId: next.consentId,
      departmentId: next.departmentId, at: nowIso(),
    };
    const emitted = await emitEvent(event);
    cache(revokeIdempotency, key, { digest, consentId });
    await emitAudit({
      operation: 'revoke', result: 'ok', consentId, replayed: false, emitted,
    }, actor);
    return {
      ok: true, consent: clone(next), revoked: true,
      replayed: false, emitted, event: emitted ? clone(event) : null,
    };
  }

  return {
    ttlMs,

    grant,
    revoke,

    async state(consentId) {
      const consents = await readConsentList(sourceOf(settings));
      const consent = findConsentById(consents, consentId);
      return consent ? consentState(consent, nowMs()) : null;
    },

    async get(consentId) {
      const consents = await readConsentList(sourceOf(settings));
      const consent = findConsentById(consents, consentId);
      return consent ? clone(consent) : null;
    },

    auditEntries() {
      return auditLog.entries();
    },
    auditLength() {
      return auditLog.length();
    },
  };
}

/* ------------------------------------------------------------------ */
/* Automation gate                                                      */
/* ------------------------------------------------------------------ */

/**
 * Чистая проверка automation-действия по host-конфигу и host-consent.
 * Automation-объект и consent-записи приходят от host; request их не задаёт.
 */
export function evaluateAutomation({
  automation, action, consents, consentId, target, now, requireConsent = true,
} = {}) {
  if (!isRecord(automation) || automation.enabled !== true) {
    return deny(CONSENT_FLOW_ERRORS.AUTOMATION_FORBIDDEN);
  }
  if (typeof action !== 'string' || action.length === 0
    || !AUTOMATION_ALLOWED_ACTIONS.includes(action)
    || AUTOMATION_FORBIDDEN_ACTIONS.includes(action)) {
    return deny(CONSENT_FLOW_ERRORS.AUTOMATION_ACTION_FORBIDDEN);
  }
  const allowed = Array.isArray(automation.allowedActions) ? automation.allowedActions : [];
  if (!allowed.includes(action)) return deny(CONSENT_FLOW_ERRORS.AUTOMATION_ACTION_FORBIDDEN);
  if (!requireConsent) return allow({ action, consentId: null });
  let wantedId = nonEmpty(automation.consentId);
  if (!wantedId) wantedId = nonEmpty(consentId);
  if (!wantedId) return deny(CONSENT_FLOW_ERRORS.CONSENT_REQUIRED);
  const list = Array.isArray(consents) ? consents : [];
  const matches = list.filter((item) => isRecord(item) && item.consentId === wantedId);
  if (matches.length !== 1) return deny(CONSENT_FLOW_ERRORS.CONSENT_REQUIRED);
  const consent = matches[0];
  if (!validateConsentRecord(consent).ok) return deny(CONSENT_FLOW_ERRORS.CONSENT_REQUIRED);
  const state = consentState(consent, clockMs(now));
  if (state === 'revoked') return deny(CONSENT_FLOW_ERRORS.CONSENT_REVOKED);
  if (state === 'expired') return deny(CONSENT_FLOW_ERRORS.CONSENT_EXPIRED);
  if (state !== 'active') return deny(CONSENT_FLOW_ERRORS.CONSENT_REQUIRED);
  if (action === 'read-only-analysis'
    && !(Array.isArray(consent.actions) && consent.actions.includes('read-only-analysis'))) {
    return deny(CONSENT_FLOW_ERRORS.CONSENT_REQUIRED);
  }
  if (target !== undefined) {
    const parsed = normalizeTarget(target);
    if (!parsed.ok) return deny(CONSENT_FLOW_ERRORS.TARGET_NOT_ALLOWED);
    const targets = Array.isArray(consent.targets) ? consent.targets : [];
    if (!targets.some((item) => targetMatches(item, parsed.target))) {
      return deny(CONSENT_FLOW_ERRORS.TARGET_NOT_ALLOWED);
    }
  }
  return allow({ action, consent: consent, consentId: consent.consentId });
}

/**
 * Host-gate автоматизации: только явно разрешённые host-действия; consent
 * перечитывается на каждом вызове, TTL/revoke не обходятся; retry не
 * повторяет handler и side effect.
 */
export function createAutomationGate(options = {}) {
  const settings = isRecord(options) ? options : {};
  const idempotencyLimit = positiveInt(settings.idempotencyLimit, DEFAULT_IDEMPOTENCY_LIMIT);
  const auditLog = createConsentFlowAuditLog({ limit: settings.auditLimit });
  const auditSink = typeof settings.audit === 'function'
    ? settings.audit
    : (isRecord(settings.audit) && typeof settings.audit.write === 'function'
      ? (entry) => settings.audit.write(entry)
      : null);
  const source = settings.getConsents ?? settings.consents;
  const nowMs = () => clockMs(settings.now);
  const nowIso = () => new Date(nowMs()).toISOString();
  const idempotency = new Map();

  async function emitAudit(entry) {
    const clean = sanitizeConsentFlowAudit({ at: nowIso(), ...entry });
    auditLog.write(clean);
    if (auditSink) {
      try { await auditSink(clean); } catch { /* host sink недоступен */ }
    }
    return clean;
  }

  async function authorize(request = {}) {
    const req = isRecord(request) ? request : {};
    const action = nonEmpty(req.action);
    const consents = await readConsentList(source);
    let automation = settings.automation;
    if (typeof settings.getAutomation === 'function') {
      try { automation = await settings.getAutomation({ request: stripActorFields(req) }); } catch { automation = null; }
    }
    const result = evaluateAutomation({
      automation,
      action,
      consents,
      consentId: nonEmpty(req.consentId),
      target: req.target,
      now: nowMs(),
      requireConsent: settings.requireConsent !== false,
    });
    return result;
  }

  async function run(request = {}) {
    const req = isRecord(request) ? request : {};
    const action = nonEmpty(req.action);
    const key = isSafeToken(req.idempotencyKey) ? req.idempotencyKey : null;
    if (!key) {
      await emitAudit({ operation: 'automation', action, result: 'denied', code: CONSENT_FLOW_ERRORS.IDEMPOTENCY_KEY_REQUIRED });
      return deny(CONSENT_FLOW_ERRORS.IDEMPOTENCY_KEY_REQUIRED);
    }
    const auth = await authorize(req);
    if (!auth.ok) {
      await emitAudit({
        operation: 'automation', action, result: 'denied', code: auth.code,
        consentId: req.consentId,
      });
      return deny(auth.code);
    }
    const digest = sha256Hex(canonicalJson({
      action, consentId: auth.consentId, target: req.target ?? null, idempotencyKey: key,
    }));
    const replay = idempotency.get(key);
    if (replay) {
      if (replay.digest !== digest) {
        await emitAudit({
          operation: 'automation', action, result: 'denied',
          code: CONSENT_FLOW_ERRORS.IDEMPOTENCY_CONFLICT, consentId: auth.consentId,
        });
        return deny(CONSENT_FLOW_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      await emitAudit({
        operation: 'automation', action, result: 'ok', consentId: auth.consentId,
        replayed: true, emitted: false,
      });
      return { ...clone(replay.result), replayed: true, idempotent: true };
    }
    const handler = isRecord(settings.handlers) ? settings.handlers[action] : null;
    if (typeof handler !== 'function') {
      await emitAudit({
        operation: 'automation', action, result: 'denied',
        code: CONSENT_FLOW_ERRORS.AUTOMATION_HANDLER_MISSING, consentId: auth.consentId,
      });
      return deny(CONSENT_FLOW_ERRORS.AUTOMATION_HANDLER_MISSING);
    }
    let outcome;
    try {
      outcome = await handler({
        action,
        consentId: auth.consentId,
        target: req.target,
        request: stripActorFields(req),
      });
    } catch {
      await emitAudit({
        operation: 'automation', action, result: 'denied',
        code: CONSENT_FLOW_ERRORS.AUTOMATION_FAILED, consentId: auth.consentId,
      });
      return deny(CONSENT_FLOW_ERRORS.AUTOMATION_FAILED);
    }
    const result = isRecord(outcome) ? outcome : { ok: true };
    if (result.ok === false) {
      await emitAudit({
        operation: 'automation', action, result: 'denied',
        code: nonEmpty(result.code) || CONSENT_FLOW_ERRORS.AUTOMATION_FAILED,
        consentId: auth.consentId,
      });
      return clone(result);
    }
    idempotency.set(key, { digest, result: clone(result) });
    while (idempotency.size > idempotencyLimit) idempotency.delete(idempotency.keys().next().value);
    await emitAudit({
      operation: 'automation', action, result: 'ok',
      consentId: auth.consentId, replayed: false, emitted: true,
    });
    return { ...clone(result), replayed: false, idempotent: false };
  }

  return {
    authorize,
    run,
    auditEntries() {
      return auditLog.entries();
    },
    auditLength() {
      return auditLog.length();
    },
  };
}
