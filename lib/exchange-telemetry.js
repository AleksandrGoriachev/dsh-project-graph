import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { storeDir } from './runs.js';
import { normalizePath } from './live.js';

/**
 * The watcher's own telemetry file.
 *
 * The run store was not enough: a watcher that never starts, or dies inside its first
 * pass, leaves nothing there and looks exactly like a healthy one. This file is written
 * on start, on every pass and on every error, so the question "is it alive" has an
 * answer even when the host log is silent.
 */
export const WATCH_TELEMETRY_PATH = path.join(os.homedir(), '.dsh', 'project-graph', 'exchange-watch.json');
/** Write one telemetry line (last state wins); a failure must never break the watcher. */
export function writeTelemetry(event) {
  try {
    fs.mkdirSync(path.dirname(WATCH_TELEMETRY_PATH), { recursive: true });
    /*
     * Append, do not overwrite: an overwritten file shows only the last event, which is
     * why a started-then-hung watcher looked like a watcher that never started. Each line
     * is one event with its time, and the file is capped so it cannot grow forever.
     */
    fs.appendFileSync(WATCH_TELEMETRY_PATH, JSON.stringify({ at: new Date().toISOString(), ...event }) + '\n', 'utf8');
    try {
      const stat = fs.statSync(WATCH_TELEMETRY_PATH);
      if (stat.size > 200 * 1024) {
        const lines = fs.readFileSync(WATCH_TELEMETRY_PATH, 'utf8').trim().split('\n');
        fs.writeFileSync(WATCH_TELEMETRY_PATH, lines.slice(-400).join('\n') + '\n', 'utf8');
      }
    } catch {
      /* trimming is optional */
    }
  } catch {
    /* telemetry is a courtesy, not a contract */
  }
}

/**
 * Heartbeat of the watcher (задание 0210).
 *
 * The telemetry log above answers "what happened"; a silent log still looked like
 * "there were no letters". The heartbeat answers a narrower and stronger question —
 * "did the scan run just now" — and it is one small JSON object, so a reader does
 * not have to tail an append-only file to learn it. It lives in the run store the
 * panel already reads and is rewritten on every pass, and by its own timer at
 * least once a minute (HEARTBEAT_INTERVAL_MS).
 */
export const HEARTBEAT_INTERVAL_MS = 60 * 1000;
/** A heartbeat older than this is silence, not a quiet box (criterion C1). */
export const HEARTBEAT_MAX_AGE_MS = 5 * 60 * 1000;
/** The hard path named by the task; a runtime store overrides it for tests. */
export const EXCHANGE_HEARTBEAT_PATH = path.join(os.homedir(), '.dsh', 'project-graph', 'runs', 'exchange-watch.json');

/** Where the heartbeat lies for a runtime: its run store, the hard path by default. */
export function heartbeatPath(runtime) {
  return path.join(storeDir(runtime), 'exchange-watch.json');
}

/**
 * Rewrite the heartbeat atomically:
 * `{ lastTickAt: ISO, scanned: N, producer, pid, unwatchedBoxes, addedBoxes, watchedCount }`.
 *
 * A failure returns null and never breaks a pass: liveness evidence is important,
 * but a read-only home must not stop delivery.
 *
 * `producer`/`pid` (0210 rework B1) name the writer. A fresh file then proves not
 * only "someone is alive", but WHO is alive: the host watcher, a separate probe or
 * a test process. Without them a heartbeat of unknown origin looked like a healthy
 * host watcher even when the host had loaded nothing.
 */
export function writeHeartbeat(file, input = {}) {
  const target = typeof file === 'string' && file.trim() ? file.trim() : EXCHANGE_HEARTBEAT_PATH;
  const raw = Number(input && input.scanned);
  const producer = input && typeof input.producer === 'string' && input.producer.trim()
    ? input.producer.trim()
    : 'exchange-watch';
  const rawPid = Number(input && input.pid);
  /*
   * 0339/0340: heartbeat names the boxes found beside the workspaces.
   * `unwatchedBoxes` — что инвентаризация нашла, но подключить не смогла (обычно
   * пусто); `addedBoxes` — что ЭТОТ проход подключил к своему скану; `watchedCount` —
   * сколько ящиков проход сканирует после подключения. Всё это только диагностика:
   * ни корень, ни папка в профиль не пишутся. Пути абсолютные, без дублей по регистру.
   */
  const boxList = (value) => {
    const list = [];
    const keys = new Set();
    for (const item of Array.isArray(value) ? value : []) {
      if (typeof item !== 'string' || !item.trim()) continue;
      const resolved = path.resolve(item.trim());
      const key = normalizePath(resolved);
      if (!key || keys.has(key)) continue;
      keys.add(key);
      list.push(resolved);
    }
    return list;
  };
  const unwatchedBoxes = boxList(input && input.unwatchedBoxes);
  const addedBoxes = boxList(input && input.addedBoxes);
  const rawWatched = Number(input && input.watchedCount);
  const watchedCount = Number.isFinite(rawWatched) && rawWatched >= 0 ? Math.trunc(rawWatched) : 0;
  const row = {
    lastTickAt: input && typeof input.lastTickAt === 'string' && input.lastTickAt
      ? input.lastTickAt
      : new Date().toISOString(),
    scanned: Number.isFinite(raw) && raw > 0 ? Math.trunc(raw) : 0,
    producer,
    pid: Number.isFinite(rawPid) && rawPid > 0 ? Math.trunc(rawPid) : process.pid,
    unwatchedBoxes,
    addedBoxes,
    watchedCount,
  };
  const temporary = target + '.' + String(process.pid) + '.tmp';
  try {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify(row) + '\n', 'utf8');
    fs.renameSync(temporary, target);
    return row;
  } catch {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      /* the next tick will try again */
    }
    return null;
  }
}

/**
 * Read the heartbeat:
 * `{ lastTickAt, scanned, at, producer, pid, unwatchedBoxes, addedBoxes, watchedCount }`,
 * or null for a
 * missing/broken file.
 *
 * Missing and stale are different answers and must stay different: "no file" means
 * the watcher never wrote anything, a stale file means it stopped — both are told
 * apart from a quiet box by heartbeatState().
 */
export function readHeartbeat(file = EXCHANGE_HEARTBEAT_PATH) {
  try {
    const row = JSON.parse(fs.readFileSync(file, 'utf8'));
    const at = new Date(row && row.lastTickAt).getTime();
    if (!Number.isFinite(at)) return null;
    const scanned = Number(row && row.scanned);
    const pid = Number(row && row.pid);
    /* 0339/0340: старый heartbeat без списков читается как пустые, а не как ошибка. */
    const listOf = (value) => {
      const list = [];
      const keys = new Set();
      for (const item of Array.isArray(value) ? value : []) {
        if (typeof item !== 'string' || !item.trim()) continue;
        const key = normalizePath(item);
        if (!key || keys.has(key)) continue;
        keys.add(key);
        list.push(item.trim());
      }
      return list;
    };
    const unwatchedBoxes = listOf(row && row.unwatchedBoxes);
    const addedBoxes = listOf(row && row.addedBoxes);
    const rawWatched = Number(row && row.watchedCount);
    return {
      lastTickAt: String(row.lastTickAt),
      scanned: Number.isFinite(scanned) && scanned > 0 ? Math.trunc(scanned) : 0,
      at,
      producer: row && typeof row.producer === 'string' ? row.producer : '',
      pid: Number.isFinite(pid) && pid > 0 ? Math.trunc(pid) : null,
      unwatchedBoxes,
      addedBoxes,
      addedCount: addedBoxes.length,
      watchedCount: Number.isFinite(rawWatched) && rawWatched >= 0 ? Math.trunc(rawWatched) : 0,
    };
  } catch {
    return null;
  }
}

/**
 * Freshness of the heartbeat: alive / stale / no-heartbeat, with the age.
 *
 * @returns {{ ok: boolean, alive: boolean, reason: string, file: string,
 *   ageMs: number|string|null, lastTickAt: string|null, scanned: number,
 *   producer: string, pid: number|null }}
 */
export function heartbeatState({ file = EXCHANGE_HEARTBEAT_PATH, now = Date.now(), maxAgeMs = HEARTBEAT_MAX_AGE_MS } = {}) {
  const row = readHeartbeat(file);
  if (!row) {
    return {
      ok: false, alive: false, reason: 'no-heartbeat', file, ageMs: null, lastTickAt: null,
      scanned: 0, unwatchedBoxes: [], unwatchedCount: 0,
      addedBoxes: [], addedCount: 0, watchedCount: 0,
    };
  }
  const ageMs = Math.max(0, Number(now) - row.at);
  const alive = ageMs <= maxAgeMs;
  return {
    ok: alive,
    alive,
    reason: alive ? 'alive' : 'stale-heartbeat',
    file,
    ageMs,
    lastTickAt: row.lastTickAt,
    scanned: row.scanned,
    producer: row.producer,
    pid: row.pid,
    /* 0339/0340: диагностика ящиков доступна и по живости. */
    unwatchedBoxes: row.unwatchedBoxes,
    unwatchedCount: row.unwatchedBoxes.length,
    addedBoxes: row.addedBoxes,
    addedCount: row.addedBoxes.length,
    watchedCount: row.watchedCount,
  };
}
