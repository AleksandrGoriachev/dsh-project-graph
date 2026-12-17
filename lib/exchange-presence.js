import fs from 'node:fs';
import path from 'node:path';
/* 0740: строгий id сессии вместо «[object Object]» из объекта session. */
import { addressIdOf, isValidAddressId } from './session-address.js';

/**
 * Presence of a workspace's session (задание 0292).
 *
 * The coordinator announces WHICH session reads its box in a small file inside the
 * workspace: `<root>/coordination/presence/<workspace>.json`. It is a fact of the
 * box, not a field of the structure, and it never changes the letter format.
 * Writing is atomic (temp + rename) and never throws: a workspace that cannot be
 * written simply keeps the old addressing scheme.
 */
export const PRESENCE_VERSION = 1;

/** A presence record older than this is not trusted unless its session is live. */
export const PRESENCE_TTL_MS = 24 * 60 * 60 * 1000;

/** Monotonic part of a presence temp name: two writes must never share one. */
let presenceWriteCounter = 0;

/**
 * Filename-safe workspace name: a separator or a dot-name is refused instead of
 * being joined, so a malformed label cannot write outside the box.
 */
function presenceName(workspace) {
  const name = String(workspace == null ? '' : workspace).trim();
  if (!name || name === '.' || name === '..' || /[\\/]/u.test(name)) return '';
  return name;
}

/** Absolute path of one workspace's presence file in the 0292 root form. */
export function sessionPresencePath(root, workspace) {
  const name = presenceName(workspace);
  const base = String(root == null ? '' : root).trim();
  if (!name || !base) return '';
  return path.join(path.resolve(base), 'coordination', 'presence', name + '.json');
}
/**
 * Absolute path of one workspace's presence file inside ONE exchange box (0293).
 *
 * The box is the absolute folder directory resolved by lib/boxes.js, so a
 * workspace can keep a different session in every folder it participates in:
 * `<box>/presence/<workspace>.json`.
 */
export function sessionPresenceBoxPath(box, workspace) {
  const name = presenceName(workspace);
  const base = String(box == null ? '' : box).trim();
  if (!name || !base) return '';
  return path.join(path.resolve(base), 'presence', name + '.json');
}
/**
 * Write one workspace's presence atomically.
 *
 * `box` names ONE exchange folder (0293): the record then lives in
 * `<box>/presence/<workspace>.json` and another folder does not see it. Without
 * `box` the 0292 root form `<root>/coordination/presence/` is written.
 *
 * @returns the written record, or null on ANY failure (missing root, refused
 *   write, rename error). The caller warns; the plugin never falls because the
 *   box folder is read-only.
 */
export function writeSessionPresence({ root, box, workspace, sessionId, at, now } = {}) {
  const file = String(box == null ? '' : box).trim()
    ? sessionPresenceBoxPath(box, workspace)
    : sessionPresencePath(root, workspace);
  const id = String(sessionId == null ? '' : sessionId).trim();
  if (!file || !id) return null;
  let moment;
  if (at instanceof Date && Number.isFinite(at.getTime())) moment = at;
  else if (typeof at === 'string' && at.trim()) moment = new Date(at);
  else moment = new Date(Number.isFinite(now) ? Number(now) : Date.now());
  if (!Number.isFinite(moment.getTime())) return null;
  const record = {
    version: PRESENCE_VERSION,
    workspace: path.basename(file, '.json'),
    sessionId: id,
    at: moment.toISOString(),
  };
  try {
    const temporary = file + '.' + process.pid + '-' + (presenceWriteCounter += 1) + '-'
      + Math.random().toString(36).slice(2, 10) + '.tmp';
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify(record, null, 1) + '\n', 'utf8');
    try {
      fs.renameSync(temporary, file);
    } catch (error) {
      try { fs.rmSync(temporary, { force: true }); } catch { /* the rename error matters */ }
      throw error;
    }
    return record;
  } catch {
    return null;
  }
}
/** One presence file as a record; a missing or broken file means null. */
function readPresenceFile(file) {
  try {
    if (!file) return null;
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    if (typeof value.sessionId !== 'string' || !value.sessionId.trim()) return null;
    if (typeof value.workspace !== 'string' || !value.workspace.trim()) return null;
    return value;
  } catch {
    return null;
  }
}
/**
 * Read one workspace's presence; a missing or broken file means null.
 *
 * `options.box` names ONE exchange folder explicitly (0293): only
 * `<box>/presence/<workspace>.json` is read. Without it the 0292 root form is
 * tried FIRST and the positional box form only as a fallback, so a project that
 * already has its own `<root>/presence/` directory cannot silently replace the
 * old `readSessionPresence(root, workspace)` read (R5). The positional box form
 * is what the 0293 check uses; keeping it as a fallback preserves that call
 * without letting it shadow the root form.
 */
export function readSessionPresence(root, workspace, options = {}) {
  const explicit = options && typeof options.box === 'string' && options.box.trim() ? options.box.trim() : '';
  if (explicit) return readPresenceFile(sessionPresenceBoxPath(explicit, workspace));
  return readPresenceFile(sessionPresencePath(root, workspace))
    || readPresenceFile(sessionPresenceBoxPath(root, workspace));
}
/**
 * Is a presence record fresh?
 *
 * Freshness has exactly two ways: the session is LIVE, or `at` is within the
 * TTL (24 h by default). A record without a readable date is not fresh.
 */
export function presenceFresh(record, options = {}) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return false;
  if (typeof record.sessionId !== 'string' || !record.sessionId.trim()) return false;
  const live = options.isLive;
  if (live === true) return true;
  if (typeof live === 'function') {
    try { if (live(record)) return true; } catch { /* a broken probe means "not live" */ }
  } else if (live instanceof Set && live.has(record.sessionId)) {
    return true;
  } else if (Array.isArray(live) && live.includes(record.sessionId)) {
    return true;
  }
  const at = Date.parse(record.at);
  if (!Number.isFinite(at)) return false;
  const now = Number.isFinite(options.now) ? Number(options.now) : Date.now();
  const ttlMs = Number.isFinite(options.ttlMs) && Number(options.ttlMs) > 0
    ? Number(options.ttlMs)
    : PRESENCE_TTL_MS;
  return now - at <= ttlMs;
}
/**
 * The session a fresh presence names for an addressee workspace, or null.
 *
 * Aliases let a caller read a file written under the workspace folder name while
 * the exchange knows the same side by its participant label. A record of ANOTHER
 * workspace, or a stale one, is ignored — the old scheme then decides the target.
 *
 * `box` narrows the lookup to ONE exchange folder (0293): only
 * `<box>/presence/<name>.json` is read, so a session announced in another folder
 * is not the addressee of this letter. Without `box` the 0292 root form is read.
 *
 * @returns `{ sessionId, reason: 'presence', at }` or null.
 */
export function presenceTarget({ root, box, workspace, aliases, now, ttlMs, isLive } = {}) {
  const folder = String(box == null ? '' : box).trim();
  const base = folder || String(root == null ? '' : root).trim();
  if (!base) return null;
  const names = [];
  const push = (value) => {
    const name = String(value == null ? '' : value).trim();
    if (name && !names.includes(name)) names.push(name);
  };
  push(workspace);
  for (const alias of Array.isArray(aliases) ? aliases : []) push(alias);
  /* В root-форме имя папки воркспейса — тоже алиас; имя ящика («coordination») — нет. */
  if (!folder) push(path.basename(path.resolve(base)));
  for (const name of names) {
    const record = readSessionPresence(base, name, folder ? { box: base } : undefined);
    if (!record) continue;
    /* A file of another workspace is not this addressee. */
    if (record.workspace !== name) continue;
    if (!presenceFresh(record, { now, ttlMs, isLive })) continue;
    return { sessionId: record.sessionId, reason: 'presence', at: record.at };
  }
  return null;
}
/** A presence record in the delivery's pick shape (`agent` may be absent). */
export function presenceAsPick(agentsList, presence) {
  if (!presence || !isValidAddressId(presence.sessionId)) return null;
  const agent = (Array.isArray(agentsList) ? agentsList : []).find(
    (item) => addressIdOf(item) === presence.sessionId,
  ) || null;
  return {
    agent,
    activityAt: Date.parse(presence.at) || 0,
    reason: 'presence',
    sessionId: presence.sessionId,
  };
}
/** Liveness probe over the host's agent list: the one rule every presence read uses. */
export function presenceLiveCheck(agentsList) {
  const list = Array.isArray(agentsList) ? agentsList : [];
  return (record) => list.some(
    (agent) => agent
      && addressIdOf(agent) === record.sessionId
      && agent.running !== false,
  );
}
/**
 * Presence of the letter's OWN folder (задание 0295).
 *
 * The directory a letter lies in is a FACT, not a declaration: when
 * `<boxDir>/presence/<workspace>.json` exists and is fresh, that session owns
 * the letter even if the structure never declared the folder. Only the folder
 * passed in is read — another folder's presence is not this addressee (R2 of
 * 0293 stays intact). Only the ADDRESSEE label is read: no aliases, in
 * particular no `basename(target)`, because a foreign workspace of the same
 * name in the letter's folder would otherwise receive the letter (R1 of the
 * 0295 review). A missing, broken or stale file yields null, and the caller
 * keeps its previous addressing scheme.
 *
 * @returns `{ sessionId, reason: 'presence', at }` or null.
 */
export function presenceForLetterBox({ boxDir, workspace, now, ttlMs, isLive } = {}) {
  const base = String(boxDir == null ? '' : boxDir).trim();
  if (!base) return null;
  const name = String(workspace == null ? '' : workspace).trim();
  if (!name) return null;
  const record = readSessionPresence(base, name, { box: base });
  /* A file of another workspace is not this addressee. */
  if (!record || record.workspace !== name) return null;
  if (!presenceFresh(record, { now, ttlMs, isLive })) return null;
  return { sessionId: record.sessionId, reason: 'presence', at: record.at };
}

