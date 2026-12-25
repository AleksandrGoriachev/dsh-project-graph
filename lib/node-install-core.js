/**
 * Generic install standard: pure core (задание 0777, Structure 1.1.0).
 *
 * Здесь нет ФС, сети и записи. Базовые примитивы install standard:
 * canonical/hash-идентификаторы, installNoteId, additive folder/uid,
 * overrides + provenance, host-side лимиты и audit whitelist.
 * Валидация и сборка install-card/install-note/installed-record,
 * baseline и doctor/needs-peer живут в lib/node-install-artifacts.js;
 * host-сервис lifecycle — в lib/node-install.js.
 */
import { canonicalJson, sha256Hex } from './node-inventory.js';
import {
  DEFAULT_INVENTORY_LIMITS,
  normalizeInventoryLimits,
} from './node-consent.js';

const SLUG_RE = /^[a-z][a-z0-9-]*$/u;
const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
const SHA_RE = /^[a-f0-9]{64}$/u;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;
export const CONTROL_RE = /[\u0000-\u001f\u007f]/u;
export const TEXT_CONTROL_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

export const NODE_INSTALL_SERVICE = 'structure.node-install.v1';
export const INSTALL_CONTRACT = 'structure-integration';
export const INSTALL_SOURCES = Object.freeze(['library', 'exchange', 'package', 'manual']);
export const SOURCES_REQUIRING_FOLDER_UID = Object.freeze(['exchange', 'package']);
export const OVERRIDABLE_NODE_FIELDS = Object.freeze([
  'model', 'provider', 'agentPreset', 'prompt', 'classId', 'role',
]);
export const INSTALL_REQUIRED_PEERS = Object.freeze(['curator', 'skillCritic', 'auditor']);
export const DEFAULT_INSTALL_LIMITS = Object.freeze({
  ...DEFAULT_INVENTORY_LIMITS,
  maxLibraryEntries: 200,
  maxInstalledRecords: 200,
});

/** Канонические коды отказа (стабильные, без значений полей). */
export const INSTALL_ERRORS = Object.freeze({
  ACTOR_REQUIRED: 'actor-required',
  ACTOR_FORBIDDEN: 'actor-forbidden',
  REQUEST_INVALID: 'request-invalid',
  PLAN_NOT_FOUND: 'plan-not-found',
  APPROVAL_REQUIRED: 'approval-required',
  APPROVAL_INVALID: 'approval-invalid',
  APPROVAL_STALE: 'approval-stale',
  APPROVAL_EXPIRED: 'approval-expired',
  APPROVAL_REVOKED: 'approval-revoked',
  APPROVAL_USED: 'approval-used',
  CONSENT_REQUIRED: 'consent-required',
  CONSENT_EXPIRED: 'consent-expired',
  CONSENT_REVOKED: 'consent-revoked',
  CONSENT_MISMATCH: 'consent-mismatch',
  TARGET_NOT_ALLOWED: 'target-not-allowed',
  IDENTITY_REQUIRED: 'identity-required',
  NOT_OWNER: 'not-owner',
  AMBIGUOUS: 'install-ambiguous',
  NOT_INSTALLED_TARGET: 'install-not-found',
  ALREADY_INSTALLED: 'already-installed',
  UID_DUPLICATE: 'uid-duplicate',
  FOLDER_COLLISION: 'folder-collision',
  FOLDER_REQUIRED: 'folder-required',
  FOLDER_INVALID: 'folder-invalid',
  UID_REQUIRED: 'uid-required',
  UID_INVALID: 'uid-invalid',
  SOURCE_INVALID: 'source-invalid',
  DEPARTMENT_INVALID: 'department-invalid',
  LIBRARY_NOT_FOUND: 'library-entry-not-found',
  INSTALL_CARD_INVALID: 'install-card-invalid',
  INSTALL_NOTE_INVALID: 'install-note-invalid',
  INSTALL_NOTE_UNAVAILABLE: 'install-note-unavailable',
  WORKSPACE_REQUIREMENTS_INVALID: 'workspace-requirements-invalid',
  CLASS_UNKNOWN: 'class-unknown',
  CLASS_MISMATCH: 'class-mismatch',
  OVERRIDE_INVALID: 'override-invalid',
  OVERRIDE_DRIFT: 'override-drift',
  OVERRIDE_PROVENANCE_MISSING: 'override-provenance-missing',
  OVERRIDE_ORPHAN: 'override-orphan',
  DOWNGRADE_FORBIDDEN: 'downgrade-forbidden',
  NEEDS_PEER: 'needs-peer',
  PLAN_STALE: 'plan-stale',
  IDEMPOTENCY_KEY_REQUIRED: 'idempotency-key-required',
  IDEMPOTENCY_CONFLICT: 'idempotency-conflict',
  RATE_LIMITED: 'rate-limited',
  INVENTORY_LIMIT_EXCEEDED: 'inventory-limit-exceeded',
  COMMIT_FAILED: 'commit-failed',
  ROLLBACK_CONFLICT: 'rollback-conflict',
  CHANGE_NOT_FOUND: 'change-not-found',
});

export function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function nonEmpty(value) {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export function slugOf(value) {
  return typeof value === 'string' && SLUG_RE.test(value) ? value : null;
}

export function semverOf(value) {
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

export function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

export function sameJson(left, right) {
  return canonicalJson(left) === canonicalJson(right);
}

/* ------------------------------------------------------------------ */
/* folder / uid: additive addendum и нормализация путей                 */
/* ------------------------------------------------------------------ */

export function sourceRequiresFolderUid(source) {
  return SOURCES_REQUIRING_FOLDER_UID.includes(source);
}

/**
 * Нормализовать folder: только относительный POSIX-путь слота/папки.
 * Отклоняются абсолютные пути, drive, `~`, `..`, обратный слэш, control.
 * `a//./b/` нормализуется в `a/b` (path normalization).
 */
export function normalizeFolder(value) {
  const raw = typeof value === 'string' ? value : '';
  if (raw.length === 0 || raw.length > 512 || CONTROL_RE.test(raw)) {
    return { ok: false, code: INSTALL_ERRORS.FOLDER_INVALID };
  }
  if (raw.includes('\\') || raw.startsWith('/') || raw.startsWith('~') || /^[A-Za-z]:/u.test(raw)) {
    return { ok: false, code: INSTALL_ERRORS.FOLDER_INVALID };
  }
  const parts = [];
  for (const part of raw.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..' || part.length > 255) return { ok: false, code: INSTALL_ERRORS.FOLDER_INVALID };
    parts.push(part);
  }
  if (parts.length === 0) return { ok: false, code: INSTALL_ERRORS.FOLDER_INVALID };
  const folder = parts.join('/');
  if (folder.length > 512 || folder.startsWith('/') || folder.includes('..')) {
    return { ok: false, code: INSTALL_ERRORS.FOLDER_INVALID };
  }
  return { ok: true, folder };
}

/** uid — стабильный instance id; не путь, без traversal/control/пробелов. */
export function normalizeUid(value) {
  const raw = typeof value === 'string' ? value : '';
  if (raw.length === 0 || raw.length > 128) return { ok: false, code: INSTALL_ERRORS.UID_INVALID };
  if (CONTROL_RE.test(raw) || /\s/u.test(raw)) return { ok: false, code: INSTALL_ERRORS.UID_INVALID };
  if (raw.includes('/') || raw.includes('\\') || raw.includes('..') || raw.startsWith('.')) {
    return { ok: false, code: INSTALL_ERRORS.UID_INVALID };
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._:@-]*$/u.test(raw)) return { ok: false, code: INSTALL_ERRORS.UID_INVALID };
  return { ok: true, uid: raw };
}

/* ------------------------------------------------------------------ */
/* Hashes, installNoteId, SemVer                                       */
/* ------------------------------------------------------------------ */

/** installNoteId = SHA-256 UTF-8 строки по формуле README 1.1.0. */
export function installNoteIdOf(input) {
  const source = isRecord(input) ? input : {};
  const departmentId = slugOf(source.departmentId);
  const departmentVersion = semverOf(source.departmentVersion);
  const artifactSha = shaOf(source.artifactSha256);
  const structureContract = source.structureContract === undefined ? 1 : source.structureContract;
  if (!departmentId || !departmentVersion || !artifactSha || structureContract !== 1) {
    throw new TypeError('installNoteId: некорректные departmentId/departmentVersion/artifactSha256/structureContract');
  }
  return sha256Hex(Buffer.from(
    'structure-integration\n' + departmentId + '\n' + departmentVersion + '\n'
      + artifactSha + '\n' + structureContract,
    'utf8',
  ));
}

/** SHA-256 канонического описания контракта {contract, structureContract}. */
export function contractSha256(contract, structureContract = 1) {
  const name = nonEmpty(contract) || INSTALL_CONTRACT;
  if (structureContract !== 1) throw new TypeError('contractSha256: structureContract должен быть 1');
  return sha256Hex(Buffer.from(canonicalJson({ contract: name, structureContract }), 'utf8'));
}

function parseSemver(value) {
  if (typeof value !== 'string') return null;
  const match = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(value);
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), pre: match[4] || '' };
}

/** Сравнить SemVer: <0, 0, >0. Build игнорируется, prerelease ниже release. */
export function compareSemver(left, right) {
  const a = parseSemver(left);
  const b = parseSemver(right);
  if (!a || !b) throw new TypeError('compareSemver: версия не SemVer');
  for (const field of ['major', 'minor', 'patch']) {
    if (a[field] !== b[field]) return a[field] < b[field] ? -1 : 1;
  }
  if (a.pre === b.pre) return 0;
  if (a.pre === '') return 1;
  if (b.pre === '') return -1;
  const leftParts = a.pre.split('.');
  const rightParts = b.pre.split('.');
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const x = leftParts[index];
    const y = rightParts[index];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    const xn = /^\d+$/u.test(x);
    const yn = /^\d+$/u.test(y);
    if (xn && yn) return Number(x) < Number(y) ? -1 : 1;
    if (xn !== yn) return xn ? -1 : 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

/* ------------------------------------------------------------------ */
/* Overrides + provenance                                              */
/* ------------------------------------------------------------------ */

function validOverrideField(field, value) {
  if (field === 'prompt') return typeof value === 'string' && value.length > 0 && !TEXT_CONTROL_RE.test(value);
  if (field === 'classId' || field === 'role') return Boolean(slugOf(value));
  if (field === 'model' || field === 'provider' || field === 'agentPreset') {
    return typeof value === 'string' && value.length > 0 && !CONTROL_RE.test(value);
  }
  return false;
}

/**
 * Проверить overrides: разрешены только `nodes` (nodeId -> overridable
 * поля) и `ui`; immutable поля/узлы и неизвестные поля — ошибка, не тихое
 * игнорирование. `provenance` — host-метаданные, из входа отбрасываются.
 */
export function validateOverrides(overrides, nodeIds) {
  if (overrides === undefined || overrides === null) {
    return { ok: true, overrides: {}, errors: [] };
  }
  if (!isRecord(overrides)) return { ok: false, overrides: {}, errors: ['overrides'] };
  const errors = [];
  const normalized = {};
  const known = Array.isArray(nodeIds) ? new Set(nodeIds) : null;
  for (const key of Object.keys(overrides)) {
    if (key === 'provenance') continue;
    if (key === 'nodes') {
      if (!isRecord(overrides.nodes)) {
        errors.push('overrides.nodes');
        continue;
      }
      const nodes = {};
      for (const [nodeId, fields] of Object.entries(overrides.nodes)) {
        if (!slugOf(nodeId)) {
          errors.push('overrides.nodeId');
          continue;
        }
        if (known && !known.has(nodeId)) {
          errors.push('overrides.node-unknown');
          continue;
        }
        if (!isRecord(fields)) {
          errors.push('overrides.fields');
          continue;
        }
        const out = {};
        for (const [field, value] of Object.entries(fields)) {
          if (!OVERRIDABLE_NODE_FIELDS.includes(field)) {
            errors.push('overrides.immutable:' + field);
            continue;
          }
          if (!validOverrideField(field, value)) {
            errors.push('overrides.value:' + field);
            continue;
          }
          out[field] = value;
        }
        if (Object.keys(out).length > 0) nodes[nodeId] = out;
      }
      if (Object.keys(nodes).length > 0) normalized.nodes = nodes;
    } else if (key === 'ui') {
      if (!isRecord(overrides.ui)) errors.push('overrides.ui');
      else normalized.ui = clone(overrides.ui);
    } else {
      errors.push('overrides.unexpected:' + key);
    }
  }
  return { ok: errors.length === 0, overrides: normalized, errors: [...new Set(errors)] };
}

/** Слить overrides при update: старые сохраняются, входящие имеют приоритет. */
export function mergeOverrides(existing, incoming) {
  const base = isRecord(existing) ? clone(existing) : {};
  const add = isRecord(incoming) ? clone(incoming) : {};
  const result = { ...base };
  delete result.provenance;
  const nodes = isRecord(base.nodes) ? clone(base.nodes) : {};
  for (const [nodeId, fields] of Object.entries(isRecord(add.nodes) ? add.nodes : {})) {
    if (!isRecord(fields)) continue;
    nodes[nodeId] = { ...(isRecord(nodes[nodeId]) ? nodes[nodeId] : {}), ...fields };
  }
  if (Object.keys(nodes).length > 0) result.nodes = nodes;
  if (isRecord(add.ui)) result.ui = { ...(isRecord(base.ui) ? base.ui : {}), ...add.ui };
  return result;
}

/**
 * Provenance overrides: для каждого действующего поля — source local/preserved,
 * actorId/at/baselineSha256 и sha256 значения. При update сохраняются старые
 * записи, новые/изменённые получают свежие метаданные.
 */
export function mergeProvenance(previous, allOverrides, incomingOverrides, context = {}) {
  const source = isRecord(allOverrides) ? allOverrides : {};
  const incoming = isRecord(incomingOverrides) ? incomingOverrides : {};
  const provenance = isRecord(previous) ? clone(previous) : { schemaVersion: 1, nodes: {} };
  provenance.schemaVersion = 1;
  if (!isRecord(provenance.nodes)) provenance.nodes = {};
  provenance.updatedAt = nonEmpty(context.at) ? context.at : null;
  if (provenance.updatedAt === null) delete provenance.updatedAt;
  const incomingNodes = isRecord(incoming.nodes) ? incoming.nodes : {};
  for (const [nodeId, fields] of Object.entries(isRecord(source.nodes) ? source.nodes : {})) {
    if (!isRecord(fields)) continue;
    if (!isRecord(provenance.nodes[nodeId])) provenance.nodes[nodeId] = {};
    for (const [field, value] of Object.entries(fields)) {
      const fresh = isRecord(incomingNodes[nodeId]) && Object.hasOwn(incomingNodes[nodeId], field);
      const existing = provenance.nodes[nodeId][field];
      if (!fresh && isRecord(existing) && existing.sha256 === sha256Hex(canonicalJson(value))) continue;
      provenance.nodes[nodeId][field] = {
        source: fresh ? 'local' : 'preserved',
        ...(nonEmpty(context.actorId) ? { actorId: context.actorId } : {}),
        ...(nonEmpty(context.at) ? { at: context.at } : {}),
        ...(nonEmpty(context.baselineSha256) ? { baselineSha256: context.baselineSha256 } : {}),
        sha256: sha256Hex(canonicalJson(value)),
      };
    }
  }
  return provenance;
}

/** Effective node configs: baseline nodes, затем overrides побеждают. */
export function effectiveNodeConfigs(nodes, overrides) {
  const map = new Map();
  for (const node of Array.isArray(nodes) ? nodes : []) {
    if (isRecord(node) && nonEmpty(node.id)) map.set(node.id, { ...node });
  }
  const overrideNodes = isRecord(overrides) && isRecord(overrides.nodes) ? overrides.nodes : {};
  for (const [nodeId, fields] of Object.entries(overrideNodes)) {
    if (!map.has(nodeId) || !isRecord(fields)) continue;
    Object.assign(map.get(nodeId), fields);
  }
  return [...map.values()];
}

/* ------------------------------------------------------------------ */
/* Host-side лимиты объёма/частоты (значения только host)              */
/* ------------------------------------------------------------------ */

/** Нормализовать лимиты; request-лимиты не вход этого API. */
export function normalizeInstallLimits(limits, rate) {
  const base = normalizeInventoryLimits(limits, rate);
  const input = isRecord(limits) ? limits : {};
  const rateInput = isRecord(rate) ? rate : (isRecord(input.rate) ? input.rate : {});
  const pick = (key, fallback) => positiveInt(input[key] ?? rateInput[key], fallback);
  return {
    ...base,
    maxLibraryEntries: pick('maxLibraryEntries', DEFAULT_INSTALL_LIMITS.maxLibraryEntries),
    maxInstalledRecords: pick('maxInstalledRecords', DEFAULT_INSTALL_LIMITS.maxInstalledRecords),
  };
}

/* ------------------------------------------------------------------ */
/* Audit whitelist/retention                                           */
/* ------------------------------------------------------------------ */

function safeActor(actor) {
  if (!isRecord(actor)) return null;
  const out = {};
  if (nonEmpty(actor.actorId) && !CONTROL_RE.test(actor.actorId)) out.actorId = actor.actorId;
  if (slugOf(actor.kind)) out.kind = actor.kind;
  for (const key of ['sessionId', 'nodeId', 'runId', 'authority']) {
    if (nonEmpty(actor[key]) && !CONTROL_RE.test(actor[key])) out[key] = actor[key];
  }
  if (actor.resolvedBy === 'host') out.resolvedBy = 'host';
  return Object.keys(out).length > 0 ? out : null;
}

function safeTokenish(value, pattern) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256 || CONTROL_RE.test(value)) return null;
  return !pattern || pattern.test(value) ? value : null;
}

function isNonEmptySafe(value) {
  return typeof value === 'string' && value.length > 0 && !CONTROL_RE.test(value)
    && !value.includes('/') && !value.includes('\\') && !value.includes('..') && !/^[A-Za-z]:/u.test(value);
}

function safeRecordSummary(record) {
  if (!isRecord(record)) return null;
  const out = {};
  if (nonEmpty(record.version) && SEMVER_RE.test(record.version)) out.version = record.version;
  if (shaOf(record.artifactSha256)) out.artifactSha256 = record.artifactSha256;
  if (shaOf(record.templateSha256)) out.templateSha256 = record.templateSha256;
  if (isRecord(record.baseline) && shaOf(record.baseline.sha256)) out.baselineSha256 = record.baseline.sha256;
  if (['pending', 'installed', 'disabled', 'removed'].includes(record.status)) out.status = record.status;
  if (typeof record.needsPeer === 'boolean') out.needsPeer = record.needsPeer;
  if (INSTALL_SOURCES.includes(record.source)) out.source = record.source;
  if (nonEmpty(record.folder)) {
    const folder = normalizeFolder(record.folder);
    if (folder.ok) out.folder = folder.folder;
  }
  if (nonEmpty(record.uid) && normalizeUid(record.uid).ok) out.uid = record.uid;
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Whitelist-санитизация audit: prompt-содержимое, overrides, пути и
 * credentials не попадают никогда; чужие ключи отбрасываются.
 */
export function sanitizeInstallAudit(entry) {
  const source = isRecord(entry) ? entry : {};
  const out = {};
  if (isTime(source.at)) out.at = source.at;
  for (const key of ['phase', 'operation']) {
    if (nonEmpty(source[key])) {
      const value = safeTokenish(source[key], /^[A-Za-z][A-Za-z0-9-]*$/u);
      if (value) out[key] = value;
    }
  }
  if (source.result === 'ok' || source.result === 'denied') out.result = source.result;
  if (nonEmpty(source.code)) {
    const code = safeTokenish(source.code);
    if (code) out.code = code;
  }
  const actor = safeActor(source.actor);
  if (actor) out.actor = actor;
  for (const [key, pattern] of [
    ['planId', /^ipl-[a-f0-9]{16}$/u],
    ['approvalId', /^iap-[a-f0-9]{16}$/u],
    ['changeId', /^ich-[a-f0-9]{16}$/u],
    ['consentId', null],
  ]) {
    const value = safeTokenish(source[key], pattern);
    if (value) out[key] = value;
  }
  if (typeof source.reason === 'string' && source.reason.length > 0 && source.reason.length <= 500
    && !CONTROL_RE.test(source.reason)) out.reason = source.reason;
  if (isNonEmptySafe(source.workspace)) out.workspace = source.workspace;
  if (slugOf(source.departmentId)) out.departmentId = source.departmentId;
  if (semverOf(source.departmentVersion)) out.departmentVersion = source.departmentVersion;
  if (nonEmpty(source.uid) && normalizeUid(source.uid).ok) out.uid = source.uid;
  if (nonEmpty(source.folder)) {
    const folder = normalizeFolder(source.folder);
    if (folder.ok) out.folder = folder.folder;
  }
  for (const key of ['installNoteId', 'artifactSha256', 'templateSha256', 'baselineSha256', 'planSha256', 'consentSha256']) {
    if (shaOf(source[key])) out[key] = source[key];
  }
  if (slugOf(source.classId)) out.classId = source.classId;
  if (slugOf(source.nodeId)) out.nodeId = source.nodeId;
  const before = safeRecordSummary(source.before);
  if (before) out.before = before;
  const after = safeRecordSummary(source.after);
  if (after) out.after = after;
  if (typeof source.needsPeer === 'boolean') out.needsPeer = source.needsPeer;
  if (typeof source.committed === 'boolean') out.committed = source.committed;
  if (typeof source.replayed === 'boolean') out.replayed = source.replayed;
  if (typeof source.idempotent === 'boolean') out.idempotent = source.idempotent;
  for (const key of ['nodeCount', 'libraryCount', 'recordCount']) {
    if (Number.isInteger(source[key]) && source[key] >= 0) out[key] = source[key];
  }
  if (Array.isArray(source.missingPeers)) {
    const missing = source.missingPeers.filter((item) => INSTALL_REQUIRED_PEERS.includes(item));
    if (missing.length > 0) out.missingPeers = [...new Set(missing)];
  }
  if (nonEmpty(source.message)) {
    const message = safeTokenish(source.message);
    if (message) out.message = message;
  }
  return out;
}

/** Poison-proof host audit log с ограниченной retention. */
export function createInstallAuditLog(options = {}) {
  const settings = isRecord(options) ? options : {};
  const limit = positiveInt(settings.limit, 500);
  const entries = [];
  return {
    write(entry) {
      const clean = sanitizeInstallAudit(entry);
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
