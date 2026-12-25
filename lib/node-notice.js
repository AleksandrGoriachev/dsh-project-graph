/**
 * Product-flow install notice (задание 0778, Structure 1.1.0).
 *
 * Заметка установки — pending-confirmation уведомление с `installNoteId`,
 * `consentId`, `departmentId`, детерминированным `dedupeKey` и
 * `singleNotification:true` (схема `notice.schema.json`). Одно уведомление на
 * `installNoteId`: повторный `notify` не создаёт новую запись, повторный
 * `send` не вызывает host-emit повторно. Статусы: pending-confirmation →
 * sent | dismissed | expired.
 *
 * Заметка/уведомление не выдаёт consent, не подтверждает approval и не
 * запускает automation: это отдельные host-объекты/действия. TTL (по
 * умолчанию 24 ч) проверяется по часам host; `createdBy` берётся от host,
 * `request.createdBy`/consent/approval-поля FT не доверяются.
 *
 * Модуль не пишет ФС/сеть; host-приёмник уведомлений/audit передаётся
 * callback-ами, audit — whitelist с retention и копиями на чтении.
 */
import { safeActorContext } from './node-consent.js';

const CONTROL_RE = /[\u0000-\u001f\u007f]/u;
const SLUG_RE = /^[a-z][a-z0-9-]*$/u;
const SHA_RE = /^[a-f0-9]{64}$/u;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;
const DEFAULT_NOTICE_TTL_MS = 24 * 60 * 60 * 1000;
const DEFAULT_AUDIT_LIMIT = 500;
const NOTICE_KEYS = new Set([
  'installNoteId', 'consentId', 'departmentId', 'dedupeKey', 'singleNotification',
  'status', 'createdBy', 'createdAt',
]);
const AUDIT_KEYS = new Set([
  'at', 'event', 'result', 'code', 'dedupeKey', 'installNoteId', 'consentId',
  'departmentId', 'status', 'replayed', 'actorContext',
]);

export const NOTICE_STATUSES = Object.freeze([
  'pending-confirmation', 'sent', 'dismissed', 'expired',
]);

/** Канонические коды отказа notice-flow. */
export const NOTICE_ERRORS = Object.freeze({
  NOTICE_INVALID: 'notice-invalid',
  NOTICE_NOT_FOUND: 'notice-not-found',
  NOTICE_CONFLICT: 'notice-conflict',
  NOTICE_TRANSITION_INVALID: 'notice-transition-invalid',
  NOTICE_EXPIRED: 'notice-expired',
  NOTICE_NOT_EXPIRED: 'notice-not-expired',
  NOTICE_SEND_FAILED: 'notice-send-failed',
  IDEMPOTENCY_KEY_REQUIRED: 'idempotency-key-required',
  IDEMPOTENCY_CONFLICT: 'idempotency-conflict',
  ACTOR_REQUIRED: 'actor-required',
  IMPLICIT_APPROVAL_FORBIDDEN: 'implicit-approval-forbidden',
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

function shaOf(value) {
  return typeof value === 'string' && SHA_RE.test(value) ? value : null;
}

function isTime(value) {
  return typeof value === 'string' && TIME_RE.test(value) && Number.isFinite(Date.parse(value));
}

function isPlainToken(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && !CONTROL_RE.test(value);
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function deny(code) {
  return { ok: false, code, error: code };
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

/** Детерминированный ключ дедупликации заметки по installNoteId. */
export function noticeDedupeKey(installNoteId) {
  return 'install-note:' + String(installNoteId ?? '');
}

/** Build pending-confirmation notice по схеме notice.schema.json. */
export function buildNotice(input) {
  const source = isRecord(input) ? input : {};
  const errors = [];
  const installNoteId = shaOf(source.installNoteId);
  if (!installNoteId) errors.push('installNoteId');
  const consentId = nonEmpty(source.consentId);
  if (!consentId) errors.push('consentId');
  const departmentId = slugOf(source.departmentId);
  if (!departmentId) errors.push('departmentId');
  const createdBy = nonEmpty(source.createdBy);
  if (!createdBy) errors.push('createdBy');
  const createdAt = isTime(source.createdAt) ? source.createdAt : null;
  if (!createdAt) errors.push('createdAt');
  const status = source.status === undefined ? 'pending-confirmation' : source.status;
  if (!NOTICE_STATUSES.includes(status)) errors.push('status');
  if (source.singleNotification !== undefined && source.singleNotification !== true) {
    errors.push('singleNotification');
  }
  const dedupeKey = noticeDedupeKey(installNoteId);
  if (source.dedupeKey !== undefined && source.dedupeKey !== dedupeKey) {
    errors.push('dedupeKey');
  }
  for (const key of Object.keys(source)) {
    if (!NOTICE_KEYS.has(key)) errors.push('unexpected-property');
  }
  if (errors.length > 0) return { ok: false, errors: [...new Set(errors)] };
  return {
    ok: true,
    errors: [],
    notice: {
      installNoteId,
      consentId,
      departmentId,
      dedupeKey,
      singleNotification: true,
      status,
      createdBy,
      createdAt,
    },
  };
}

/** Проверка notice-объекта по форме схемы. */
export function validateNotice(notice) {
  const errors = [];
  if (!isRecord(notice)) return { ok: false, errors: ['notice'] };
  for (const key of Object.keys(notice)) {
    if (!NOTICE_KEYS.has(key)) errors.push('unexpected:' + key);
  }
  const check = buildNotice(notice);
  if (!check.ok) errors.push(...check.errors);
  if (notice.status !== undefined && !NOTICE_STATUSES.includes(notice.status)) errors.push('status');
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

/** Whitelist-санитизация audit notice: без prompt/raw/credentials/path. */
export function sanitizeNoticeAudit(entry) {
  const source = isRecord(entry) ? entry : {};
  const out = {};
  if (isTime(source.at)) out.at = source.at;
  for (const key of ['event', 'code', 'dedupeKey', 'installNoteId', 'consentId', 'departmentId', 'status']) {
    if (typeof source[key] === 'string' && source[key].length > 0 && source[key].length <= 512
      && !CONTROL_RE.test(source[key])) out[key] = source[key];
  }
  if (source.result === 'ok' || source.result === 'denied') out.result = source.result;
  if (typeof source.replayed === 'boolean') out.replayed = source.replayed;
  const actor = safeActorContext(source.actorContext);
  if (actor) out.actorContext = actor;
  for (const key of Object.keys(out)) {
    if (!AUDIT_KEYS.has(key)) delete out[key];
  }
  return out;
}

/** Host audit log notice с retention и копиями на чтении. */
export function createNoticeAuditLog(options = {}) {
  const settings = isRecord(options) ? options : {};
  const limit = Number.isInteger(settings.limit) && settings.limit > 0
    ? settings.limit : DEFAULT_AUDIT_LIMIT;
  const entries = [];
  return {
    write(entry) {
      const clean = sanitizeNoticeAudit(entry);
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

/**
 * Host-процесс одиночных install-уведомлений.
 *
 * options: { now, ttlMs, createdBy|resolveActorContext, emit, audit,
 *            auditLimit, idempotencyLimit }.
 * `emit(notice)` — host-приёмник одного уведомления (вызывается ровно один раз
 * на успешный `send`). `resolveActorContext` используется только для
 * `createdBy`; `request.createdBy/consent/approval` не доверяются.
 */
export function createNoticeFlow(options = {}) {
  const settings = isRecord(options) ? options : {};
  const ttlMs = Number.isInteger(settings.ttlMs) && settings.ttlMs > 0
    ? settings.ttlMs : DEFAULT_NOTICE_TTL_MS;
  const auditLog = createNoticeAuditLog({ limit: settings.auditLimit });
  const auditSink = typeof settings.audit === 'function'
    ? settings.audit
    : (isRecord(settings.audit) && typeof settings.audit.write === 'function'
      ? (entry) => settings.audit.write(entry)
      : null);
  const emitSink = typeof settings.emit === 'function'
    ? settings.emit
    : (isRecord(settings.emit) && typeof settings.emit.send === 'function'
      ? (notice) => settings.emit.send(notice)
      : null);
  const records = new Map();
  const nowMs = () => clockMs(settings.now);
  const nowIso = () => new Date(nowMs()).toISOString();

  async function emitAudit(entry, actorContext = null) {
    const clean = sanitizeNoticeAudit({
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

  async function createdByHost(request) {
    if (typeof settings.resolveActorContext === 'function') {
      try {
        const actor = await settings.resolveActorContext({
          operation: 'notice',
          request: isRecord(request) ? { ...request, actorContext: undefined } : {},
        });
        if (isRecord(actor) && (nonEmpty(actor.sessionId) || nonEmpty(actor.nodeId))) {
          return { createdBy: actor.sessionId || actor.nodeId, actorContext: actor };
        }
      } catch {
        /* host actor недоступен — отказ ниже */
      }
      return null;
    }
    const createdBy = nonEmpty(settings.createdBy) || 'host';
    return { createdBy, actorContext: null };
  }

  function expiresAtOf(record) {
    const created = Date.parse(record.notice.createdAt);
    return Number.isFinite(created) ? created + ttlMs : 0;
  }

  function expired(record) {
    return nowMs() >= expiresAtOf(record);
  }

  function markExpired(record, actorContext) {
    if (record.notice.status === 'expired') return record.notice;
    record.notice = { ...record.notice, status: 'expired' };
    return record.notice;
  }

  function keyFrom(request) {
    const req = isRecord(request) ? request : {};
    if (nonEmpty(req.dedupeKey)) return req.dedupeKey;
    const id = shaOf(req.installNoteId);
    return id ? noticeDedupeKey(id) : null;
  }

  return {
    ttlMs,

    async notify(request = {}) {
      const req = isRecord(request) ? request : {};
      const host = await createdByHost(req);
      if (!host) {
        await emitAudit({ event: 'notify', result: 'denied', code: NOTICE_ERRORS.ACTOR_REQUIRED });
        return deny(NOTICE_ERRORS.ACTOR_REQUIRED);
      }
      const built = buildNotice({
        installNoteId: req.installNoteId,
        consentId: req.consentId,
        departmentId: req.departmentId,
        createdBy: host.createdBy,
        createdAt: nowIso(),
        status: 'pending-confirmation',
      });
      if (!built.ok) {
        await emitAudit({
          event: 'notify', result: 'denied', code: NOTICE_ERRORS.NOTICE_INVALID,
          installNoteId: req.installNoteId, consentId: req.consentId,
          departmentId: req.departmentId,
        }, host.actorContext);
        return { ok: false, code: NOTICE_ERRORS.NOTICE_INVALID, error: NOTICE_ERRORS.NOTICE_INVALID, errors: built.errors };
      }
      const existing = records.get(built.notice.dedupeKey);
      if (existing) {
        if (existing.notice.consentId !== built.notice.consentId
          || existing.notice.departmentId !== built.notice.departmentId) {
          await emitAudit({
            event: 'notify', result: 'denied', code: NOTICE_ERRORS.NOTICE_CONFLICT,
            dedupeKey: built.notice.dedupeKey, installNoteId: built.notice.installNoteId,
            consentId: built.notice.consentId, departmentId: built.notice.departmentId,
            status: existing.notice.status,
          }, host.actorContext);
          return deny(NOTICE_ERRORS.NOTICE_CONFLICT);
        }
        if (existing.notice.status !== 'dismissed' && expired(existing)) {
          markExpired(existing, host.actorContext);
          await emitAudit({
            event: 'notify', result: 'denied', code: NOTICE_ERRORS.NOTICE_EXPIRED,
            dedupeKey: existing.notice.dedupeKey, installNoteId: existing.notice.installNoteId,
            consentId: existing.notice.consentId, departmentId: existing.notice.departmentId,
            status: existing.notice.status, replayed: true,
          }, host.actorContext);
          return { ...deny(NOTICE_ERRORS.NOTICE_EXPIRED), notice: clone(existing.notice), replayed: true };
        }
        if (existing.notice.status === 'expired') {
          await emitAudit({
            event: 'notify', result: 'denied', code: NOTICE_ERRORS.NOTICE_EXPIRED,
            dedupeKey: existing.notice.dedupeKey, installNoteId: existing.notice.installNoteId,
            consentId: existing.notice.consentId, departmentId: existing.notice.departmentId,
            status: existing.notice.status, replayed: true,
          }, host.actorContext);
          return { ...deny(NOTICE_ERRORS.NOTICE_EXPIRED), notice: clone(existing.notice), replayed: true };
        }
        await emitAudit({
          event: 'notify', result: 'ok', dedupeKey: existing.notice.dedupeKey,
          installNoteId: existing.notice.installNoteId, consentId: existing.notice.consentId,
          departmentId: existing.notice.departmentId, status: existing.notice.status,
          replayed: true,
        }, host.actorContext);
        return { ok: true, notice: clone(existing.notice), replayed: true, emitted: false };
      }
      const record = { notice: clone(built.notice), emitted: false };
      records.set(built.notice.dedupeKey, record);
      await emitAudit({
        event: 'notify', result: 'ok', dedupeKey: built.notice.dedupeKey,
        installNoteId: built.notice.installNoteId, consentId: built.notice.consentId,
        departmentId: built.notice.departmentId, status: built.notice.status,
        replayed: false,
      }, host.actorContext);
      return { ok: true, notice: clone(record.notice), replayed: false, emitted: false };
    },

    async send(request = {}) {
      const req = isRecord(request) ? request : {};
      const key = keyFrom(req);
      const record = key ? records.get(key) : null;
      if (!record) {
        await emitAudit({ event: 'send', result: 'denied', code: NOTICE_ERRORS.NOTICE_NOT_FOUND, dedupeKey: key });
        return deny(NOTICE_ERRORS.NOTICE_NOT_FOUND);
      }
      const notice = record.notice;
      if (notice.status === 'expired') {
        await emitAudit({
          event: 'send', result: 'denied', code: NOTICE_ERRORS.NOTICE_EXPIRED,
          dedupeKey: notice.dedupeKey, installNoteId: notice.installNoteId,
          consentId: notice.consentId, departmentId: notice.departmentId, status: notice.status,
        });
        return { ...deny(NOTICE_ERRORS.NOTICE_EXPIRED), notice: clone(notice) };
      }
      if (notice.status !== 'dismissed' && expired(record)) {
        markExpired(record, null);
        await emitAudit({
          event: 'send', result: 'denied', code: NOTICE_ERRORS.NOTICE_EXPIRED,
          dedupeKey: notice.dedupeKey, installNoteId: notice.installNoteId,
          consentId: notice.consentId, departmentId: notice.departmentId, status: notice.status,
        });
        return { ...deny(NOTICE_ERRORS.NOTICE_EXPIRED), notice: clone(record.notice) };
      }
      if (notice.status === 'sent') {
        await emitAudit({
          event: 'send', result: 'ok', dedupeKey: notice.dedupeKey,
          installNoteId: notice.installNoteId, consentId: notice.consentId,
          departmentId: notice.departmentId, status: notice.status, replayed: true,
        });
        return { ok: true, notice: clone(notice), emitted: false, replayed: true };
      }
      if (notice.status !== 'pending-confirmation') {
        await emitAudit({
          event: 'send', result: 'denied', code: NOTICE_ERRORS.NOTICE_TRANSITION_INVALID,
          dedupeKey: notice.dedupeKey, installNoteId: notice.installNoteId,
          consentId: notice.consentId, departmentId: notice.departmentId, status: notice.status,
        });
        return deny(NOTICE_ERRORS.NOTICE_TRANSITION_INVALID);
      }
      let emitted = false;
      if (emitSink) {
        try {
          await emitSink(clone(notice));
          emitted = true;
        } catch {
          await emitAudit({
            event: 'send', result: 'denied', code: NOTICE_ERRORS.NOTICE_SEND_FAILED,
            dedupeKey: notice.dedupeKey, installNoteId: notice.installNoteId,
            consentId: notice.consentId, departmentId: notice.departmentId,
            status: notice.status, replayed: false,
          });
          return deny(NOTICE_ERRORS.NOTICE_SEND_FAILED);
        }
      }
      record.notice = { ...notice, status: 'sent' };
      record.emitted = emitted;
      await emitAudit({
        event: 'send', result: 'ok', dedupeKey: notice.dedupeKey,
        installNoteId: notice.installNoteId, consentId: notice.consentId,
        departmentId: notice.departmentId, status: 'sent', replayed: false,
      });
      return { ok: true, notice: clone(record.notice), emitted, replayed: false };
    },

    async dismiss(request = {}) {
      const req = isRecord(request) ? request : {};
      const key = keyFrom(req);
      const record = key ? records.get(key) : null;
      if (!record) return deny(NOTICE_ERRORS.NOTICE_NOT_FOUND);
      const notice = record.notice;
      if (notice.status === 'dismissed') {
        await emitAudit({
          event: 'dismiss', result: 'ok', dedupeKey: notice.dedupeKey,
          installNoteId: notice.installNoteId, consentId: notice.consentId,
          departmentId: notice.departmentId, status: notice.status, replayed: true,
        });
        return { ok: true, notice: clone(notice), replayed: true, emitted: false };
      }
      if (notice.status === 'expired' || (notice.status !== 'dismissed' && expired(record))) {
        markExpired(record, null);
        await emitAudit({
          event: 'dismiss', result: 'denied', code: NOTICE_ERRORS.NOTICE_EXPIRED,
          dedupeKey: notice.dedupeKey, installNoteId: notice.installNoteId,
          consentId: notice.consentId, departmentId: notice.departmentId,
          status: record.notice.status,
        });
        return { ...deny(NOTICE_ERRORS.NOTICE_EXPIRED), notice: clone(record.notice) };
      }
      record.notice = { ...notice, status: 'dismissed' };
      await emitAudit({
        event: 'dismiss', result: 'ok', dedupeKey: notice.dedupeKey,
        installNoteId: notice.installNoteId, consentId: notice.consentId,
        departmentId: notice.departmentId, status: 'dismissed', replayed: false,
      });
      return { ok: true, notice: clone(record.notice), replayed: false, emitted: false };
    },

    async expire(request = {}) {
      const req = isRecord(request) ? request : {};
      const key = keyFrom(req);
      const record = key ? records.get(key) : null;
      if (!record) return deny(NOTICE_ERRORS.NOTICE_NOT_FOUND);
      const notice = record.notice;
      if (notice.status === 'expired') {
        return { ok: true, notice: clone(notice), expired: true, replayed: true };
      }
      if (!expired(record)) {
        return { ...deny(NOTICE_ERRORS.NOTICE_NOT_EXPIRED), notice: clone(notice), expired: false };
      }
      record.notice = { ...notice, status: 'expired' };
      await emitAudit({
        event: 'expire', result: 'ok', dedupeKey: notice.dedupeKey,
        installNoteId: notice.installNoteId, consentId: notice.consentId,
        departmentId: notice.departmentId, status: 'expired', replayed: false,
      });
      return { ok: true, notice: clone(record.notice), expired: true, replayed: false };
    },

    get(keyOrInstallNoteId) {
      let key = keyOrInstallNoteId;
      if (shaOf(keyOrInstallNoteId)) key = noticeDedupeKey(keyOrInstallNoteId);
      const record = records.get(key);
      return record ? clone(record.notice) : null;
    },

    list() {
      return [...records.values()].map((record) => clone(record.notice));
    },

    auditEntries() {
      return auditLog.entries();
    },
  };
}

export { DEFAULT_NOTICE_TTL_MS };
