/**
 * Install-level owner consent store (задание 0793, Structure 1.2.0).
 *
 * Постоянный host-side store под plugin-store (`~/.dsh/project-graph/
 * owner-consent.json`, `$DSH_PROJECT_GRAPH_STORE` — override):
 * - первый запуск без state: данные предыдущей установки в plugin-store →
 *   installMode=existing (без prompt, локальный Inventory работает);
 *   пустой store → installMode=new и один явный install-prompt;
 * - grant выдаёт standing install-level nodeMetadata consent по контракту
 *   1.2.0 (mode/standing, targetSet host-local, revokedAt:null, без
 *   expiresAt); scope только nodeMetadata, prompts/runs и остальные false;
 * - decline сохраняется и повторно не спрашивается; revoke немедленный,
 *   ставит revokedAt/revokedBy и не запускает новый prompt; вернуть доступ
 *   можно только явным grant владельца;
 * - FT-хуки isFtActive/ftActive/getFtActivation — host/config, default false;
 *   существующая установка без FT prompt не получает, при активации FT и
 *   отсутствии consent — один prompt;
 * - браузер/FT не задают scope/targets/identity: всё host/config, запись
 *   атомарная (tmp + rename), owner identity/время host-side.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { canonicalJson, sha256Hex } from './node-inventory.js';
import { validateConsentRecord } from './node-consent.js';

export const OWNER_CONSENT_FILE = 'owner-consent.json';
export const OWNER_CONSENT_VERSION = 1;

/** Канонический scope standing install-level consent 1.2.0. */
export const STANDING_NODE_METADATA_SCOPE = Object.freeze({
  tasks: false,
  workflowArtifacts: false,
  handover: false,
  anchors: false,
  releases: false,
  git: false,
  exchangeLetters: false,
  sessions: false,
  rawSessions: false,
  credentials: false,
  foreignWorkspaces: false,
  externalTraining: false,
  nodeMetadata: true,
  nodePrompts: false,
  nodeRuns: false,
});

export const OWNER_CONSENT_ERRORS = Object.freeze({
  REQUEST_INVALID: 'request-invalid',
  CONSENT_INVALID: 'consent-invalid',
  CONSENT_NOT_FOUND: 'consent-not-found',
  ALREADY_GRANTED: 'already-granted',
  ACTOR_FORBIDDEN: 'actor-forbidden',
  CONSENT_PERSIST_FAILED: 'consent-persist-failed',
});

const CONTROL_RE = /[\u0000-\u001f\u007f]/gu;
const SLUG_RE = /^[a-z][a-z0-9-]*$/u;
const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
const SHA_RE = /^[a-f0-9]{64}$/u;
const PROMPT_STATUSES = new Set(['pending', 'not-required', 'granted', 'declined']);

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanToken(value, fallback, max = 512) {
  if (typeof value !== 'string') return fallback;
  const cleaned = value.replace(CONTROL_RE, '').trim();
  if (!cleaned || cleaned.length > max) return fallback;
  return cleaned;
}

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function slugOf(value) {
  return typeof value === 'string' && SLUG_RE.test(value) ? value : null;
}

function defaultOwnerIdentity() {
  try {
    const env = typeof process !== 'undefined' && process.env ? process.env : {};
    for (const key of ['DSH_OWNER', 'USER', 'USERNAME', 'LOGNAME']) {
      const value = cleanToken(env[key], null, 256);
      if (value) return value;
    }
    const info = os.userInfo();
    const value = cleanToken(info && info.username, null, 256);
    if (value) return value;
  } catch {
    /* identity — подсказка хоста, не условие */
  }
  return 'owner';
}

function ownerConsentDir() {
  const env = typeof process !== 'undefined' && process.env ? process.env : {};
  const override = typeof env.DSH_PROJECT_GRAPH_STORE === 'string'
    ? env.DSH_PROJECT_GRAPH_STORE.trim()
    : '';
  return override
    ? path.resolve(override)
    : path.join(os.homedir(), '.dsh', 'project-graph');
}

/**
 * Создать owner consent store. ФС читается/пишется лениво: создание объекта
 * без snapshot/action не создаёт файл и не трогает live store.
 */
export function createOwnerConsentStore(options = {}) {
  const settings = isRecord(options) ? options : {};
  const storeFile = typeof settings.storeFile === 'string' && settings.storeFile.trim()
    ? path.resolve(settings.storeFile.trim())
    : path.join(settings.storeDir && typeof settings.storeDir === 'string' && settings.storeDir.trim()
      ? path.resolve(settings.storeDir.trim())
      : ownerConsentDir(), OWNER_CONSENT_FILE);
  const storeDir = path.dirname(storeFile);
  const departmentId = slugOf(settings.departmentId) || 'structure';
  const pluginVersion = typeof settings.pluginVersion === 'string' && SEMVER_RE.test(settings.pluginVersion)
    ? settings.pluginVersion
    : '1.2.0';
  const artifactSha256 = typeof settings.artifactSha256 === 'string' && SHA_RE.test(settings.artifactSha256)
    ? settings.artifactSha256
    : sha256Hex('dsh-project-graph@' + pluginVersion);
  const model = isRecord(settings.model) ? clone(settings.model) : { provider: 'deepseek', model: 'deepseek-v4.1-flash' };
  const estimate = isRecord(settings.estimate) ? clone(settings.estimate) : { tokens: 0, cost: 0, currency: 'USD' };
  let tempSeq = 0;
  let cache = null;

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

  function nowIso() {
    return new Date(clockMs(settings.now)).toISOString();
  }

  function ownerOf(explicit) {
    if (typeof explicit === 'string') {
      const value = cleanToken(explicit, null, 256);
      if (value) return value;
    }
    if (settings.ownerIdentity !== undefined) {
      try {
        const value = typeof settings.ownerIdentity === 'function'
          ? settings.ownerIdentity({ operation: 'owner-consent' })
          : settings.ownerIdentity;
        const cleaned = cleanToken(value, null, 256);
        if (cleaned) return cleaned;
      } catch {
        /* next fallback */
      }
    }
    return defaultOwnerIdentity();
  }

  function ftActive() {
    let raw;
    try {
      if (settings.getFtActivation !== undefined) {
        raw = typeof settings.getFtActivation === 'function' ? settings.getFtActivation() : settings.getFtActivation;
      } else if (settings.isFtActive !== undefined) {
        raw = typeof settings.isFtActive === 'function' ? settings.isFtActive() : settings.isFtActive;
      } else if (settings.ftActive !== undefined) {
        raw = typeof settings.ftActive === 'function' ? settings.ftActive() : settings.ftActive;
      } else if (settings.ftActivation !== undefined) {
        raw = typeof settings.ftActivation === 'function' ? settings.ftActivation() : settings.ftActivation;
      }
    } catch {
      return false;
    }
    if (raw === true) return true;
    if (!isRecord(raw)) return false;
    return raw.active === true || raw.enabled === true || raw.isFtActive === true
      || raw.ftActive === true || raw.activated === true;
  }

  function existingInstall() {
    for (const key of ['existingInstall', 'hasPreviousInstall', 'previousInstall']) {
      if (settings[key] === undefined) continue;
      try {
        const value = typeof settings[key] === 'function' ? settings[key]() : settings[key];
        if (typeof value === 'boolean') return value;
      } catch {
        return false;
      }
    }
    if (settings.installMode === 'existing') return true;
    if (settings.installMode === 'new') return false;
    let entries;
    try {
      entries = fs.readdirSync(storeDir, { withFileTypes: true });
    } catch {
      return false;
    }
    const own = path.basename(storeFile);
    return entries.some((entry) => entry && typeof entry.name === 'string'
      && entry.name !== own && !entry.name.startsWith(own + '.'));
  }

  function initialState() {
    const existing = existingInstall();
    const at = nowIso();
    return {
      version: OWNER_CONSENT_VERSION,
      installMode: existing ? 'existing' : 'new',
      promptStatus: existing ? 'not-required' : 'pending',
      consent: null,
      createdAt: at,
      updatedAt: at,
    };
  }

  function normalizeState(raw) {
    if (!isRecord(raw)) return null;
    const consent = isRecord(raw.consent) && validateConsentRecord(raw.consent).ok
      ? raw.consent : null;
    return {
      version: OWNER_CONSENT_VERSION,
      installMode: raw.installMode === 'existing' ? 'existing' : 'new',
      promptStatus: PROMPT_STATUSES.has(raw.promptStatus) ? raw.promptStatus : 'pending',
      consent,
      ...(typeof raw.createdAt === 'string' ? { createdAt: raw.createdAt } : {}),
      ...(typeof raw.updatedAt === 'string' ? { updatedAt: raw.updatedAt } : {}),
      ...(typeof raw.declinedAt === 'string' ? { declinedAt: raw.declinedAt } : {}),
      ...(typeof raw.declinedBy === 'string' ? { declinedBy: raw.declinedBy } : {}),
    };
  }

  function readState() {
    if (cache) return cache;
    let text;
    try {
      text = fs.readFileSync(storeFile, 'utf8');
    } catch {
      return null;
    }
    try {
      const parsed = normalizeState(JSON.parse(text));
      if (parsed) {
        cache = parsed;
        return cache;
      }
    } catch {
      /* испорченный файл не должен ронять apply */
    }
    try {
      fs.renameSync(storeFile, storeFile + '.corrupt-' + Date.now());
    } catch {
      /* файл остаётся как есть; состояние пересоберётся */
    }
    return null;
  }

  function persist(state) {
    try {
      fs.mkdirSync(storeDir, { recursive: true, mode: 0o700 });
      state.updatedAt = nowIso();
      tempSeq += 1;
      const tmp = storeFile + '.tmp-' + process.pid + '-' + tempSeq;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
      try {
        fs.renameSync(tmp, storeFile);
      } catch (error) {
        try { fs.unlinkSync(tmp); } catch { /* already gone */ }
        throw error;
      }
      return { ok: true };
    } catch {
      return { ok: false, code: OWNER_CONSENT_ERRORS.CONSENT_PERSIST_FAILED };
    }
  }

  function ensureState() {
    const loaded = readState();
    if (loaded) return loaded;
    cache = initialState();
    persist(cache);
    return cache;
  }

  function acceptedConsent(state) {
    return isRecord(state.consent) && validateConsentRecord(state.consent).ok
      ? state.consent : null;
  }

  function revokedConsent(consent) {
    return isRecord(consent) && consent.revokedAt !== null && consent.revokedAt !== undefined;
  }

  function deriveStatus(state, ft) {
    const consent = acceptedConsent(state);
    if (consent) {
      return revokedConsent(consent)
        ? { status: 'revoked', needsPrompt: false, consent }
        : { status: 'granted', needsPrompt: false, consent };
    }
    if (state.promptStatus === 'declined') {
      return { status: 'declined', needsPrompt: false, consent: null };
    }
    if (state.installMode === 'new') {
      return { status: 'prompt', needsPrompt: true, consent: null };
    }
    if (ft) return { status: 'prompt', needsPrompt: true, consent: null };
    return { status: 'not-required', needsPrompt: false, consent: null };
  }

  function snapshotOf(state) {
    const ft = ftActive();
    const derived = deriveStatus(state, ft);
    return {
      version: OWNER_CONSENT_VERSION,
      installMode: state.installMode,
      status: derived.status,
      promptStatus: state.promptStatus,
      needsPrompt: derived.needsPrompt,
      ftActive: ft,
      isFtActive: ft,
      consent: derived.consent ? clone(derived.consent) : null,
      consentState: derived.consent
        ? (revokedConsent(derived.consent) ? 'revoked' : 'active')
        : null,
      ...(typeof state.declinedAt === 'string' ? { declinedAt: state.declinedAt } : {}),
      ...(typeof state.declinedBy === 'string' ? { declinedBy: state.declinedBy } : {}),
      ...(typeof state.createdAt === 'string' ? { createdAt: state.createdAt } : {}),
      ...(typeof state.updatedAt === 'string' ? { updatedAt: state.updatedAt } : {}),
    };
  }

  function standingRecord({ owner, reason, at, idempotencyKey }) {
    const idem = cleanToken(idempotencyKey, 'standing-' + departmentId + '-' + pluginVersion, 256);
    const consentId = 'consent-standing-' + sha256Hex(canonicalJson({
      departmentId,
      by: owner,
      at,
      idempotencyKey: idem,
      pluginVersion,
      artifactSha256,
    })).slice(0, 16);
    return {
      consentId,
      departmentId,
      pluginVersion,
      artifactSha256,
      structureContract: 1,
      mode: 'standing',
      standing: true,
      targetSet: 'host-local',
      scope: { ...STANDING_NODE_METADATA_SCOPE },
      actions: ['read-only-analysis'],
      model: clone(model),
      estimate: clone(estimate),
      status: 'granted',
      at,
      by: owner,
      revokedAt: null,
      reason: cleanToken(reason, 'install-level standing consent for nodeMetadata', 500),
      idempotencyKey: idem,
    };
  }

  /** Host-действие grant: явный owner grant создаёт standing consent. */
  async function grant(input = {}) {
    const req = isRecord(input) ? input : {};
    const owner = ownerOf(req.owner);
    const at = nowIso();
    const state = ensureState();
    const current = acceptedConsent(state);
    if (current && !revokedConsent(current)) {
      return { ok: true, consent: clone(current), replayed: true, snapshot: snapshotOf(state) };
    }
    const record = standingRecord({
      owner,
      reason: req.reason,
      at,
      idempotencyKey: req.idempotencyKey,
    });
    const check = validateConsentRecord(record);
    if (!check.ok) {
      return { ok: false, code: OWNER_CONSENT_ERRORS.CONSENT_INVALID, errors: check.errors };
    }
    const next = {
      ...state,
      promptStatus: 'granted',
      consent: record,
    };
    delete next.declinedAt;
    delete next.declinedBy;
    const saved = persist(next);
    if (!saved.ok) return saved;
    cache = next;
    return { ok: true, consent: clone(record), replayed: false, snapshot: snapshotOf(next) };
  }

  /** Host-действие decline: сохраняется, повторного prompt нет. */
  async function decline(input = {}) {
    const req = isRecord(input) ? input : {};
    const owner = ownerOf(req.owner);
    const state = ensureState();
    const current = acceptedConsent(state);
    if (current && !revokedConsent(current)) {
      return { ok: false, code: OWNER_CONSENT_ERRORS.ALREADY_GRANTED, snapshot: snapshotOf(state) };
    }
    if (state.promptStatus === 'declined') {
      return {
        ok: true, declined: true, replayed: true,
        declinedAt: state.declinedAt || null, declinedBy: state.declinedBy || owner,
        snapshot: snapshotOf(state),
      };
    }
    const at = nowIso();
    const next = { ...state, promptStatus: 'declined', declinedAt: at, declinedBy: owner };
    const saved = persist(next);
    if (!saved.ok) return saved;
    cache = next;
    return { ok: true, declined: true, replayed: false, declinedAt: at, declinedBy: owner, snapshot: snapshotOf(next) };
  }

  /** Host-действие revoke: стоячий consent гаснет немедленно, без нового prompt. */
  async function revoke(input = {}) {
    const req = isRecord(input) ? input : {};
    const owner = ownerOf(req.owner);
    const state = ensureState();
    const current = acceptedConsent(state);
    if (!current) {
      return { ok: false, code: OWNER_CONSENT_ERRORS.CONSENT_NOT_FOUND, snapshot: snapshotOf(state) };
    }
    if (revokedConsent(current)) {
      return { ok: true, revoked: true, replayed: true, consent: clone(current), snapshot: snapshotOf(state) };
    }
    const nextConsent = { ...clone(current), revokedAt: nowIso(), revokedBy: owner };
    const check = validateConsentRecord(nextConsent);
    if (!check.ok) {
      return { ok: false, code: OWNER_CONSENT_ERRORS.CONSENT_INVALID, errors: check.errors };
    }
    const next = { ...state, consent: nextConsent };
    const saved = persist(next);
    if (!saved.ok) return saved;
    cache = next;
    return { ok: true, revoked: true, replayed: false, consent: clone(nextConsent), snapshot: snapshotOf(next) };
  }

  return {
    storeFile,
    storeDir,
    ownerIdentity: () => ownerOf(),
    isFtActive: ftActive,
    getFtActivation: () => {
      const active = ftActive();
      return { active, isFtActive: active, ftActive: active };
    },
    /** Snapshot состояния для API/UI; первый вызов фиксирует installMode. */
    snapshot() {
      return snapshotOf(ensureState());
    },
    state() {
      return snapshotOf(ensureState());
    },
    /** Host consents для inventory/install/runtime gate (включая revoked). */
    listConsents() {
      const state = readState();
      if (!state) return [];
      const consent = acceptedConsent(state);
      return consent ? [clone(consent)] : [];
    },
    getConsents() {
      return this.listConsents();
    },
    /** Host-проверка authority владельца; без хука действие — локальное host. */
    async ownerAllowed(context = {}) {
      if (settings.isOwner === undefined) return true;
      try {
        const value = typeof settings.isOwner === 'function'
          ? await settings.isOwner(context)
          : settings.isOwner;
        return value === true;
      } catch {
        return false;
      }
    },
    grant,
    decline,
    revoke,
  };
}

export default createOwnerConsentStore;
