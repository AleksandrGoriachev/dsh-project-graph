/**
 * Run history per project, kept in memory and on disk.
 *
 * The tools write here; the panel reads it through /api/activity. Memory alone
 * was not enough: a DSH restart (or a plugin reload) erased the history, and the
 * panel then claimed nothing had ever run. The file is per project root, so two
 * projects never share records.
 *
 * One record is one run: a state transition (running → done/error) rewrites the
 * record of the same `since`, while a new run appends. Keeping the history
 * rather than only the last record is what lets a branch keep its steps visible
 * after the next run of the same node.
 *
 * The file lives under the plugin's own data directory, never inside the
 * project: the panel stays read-only towards the repositories it displays.
 *
 * Several processes (the coordinator, a subagent, the panel) write the same file
 * of one root. A whole-file rewrite from memory therefore lost whatever another
 * process had written in between (caught by the critic on task 0054). The write
 * is now a merge under a file lock: `<file>.lock` is created exclusively, the
 * file is re-read, records are combined by key and only then replaced atomically.
 * The lock is taken as an optimisation of history, never as a gate of the run:
 * waiting is bounded and every failure of the store only warns.
 *
 * Reading is bounded too. The panel and the exchange watch ask for the history
 * on every request, and the file of a long-lived root can hold thousands of
 * records, while a reader only ever looks at the newest ones. Memory therefore
 * keeps the newest window of records (MAX_RECORDS_PER_ROOT, the same number the
 * write path prunes with), and the file is parsed again only when its
 * fingerprint — mtime and size — says that it changed. A read of unchanged
 * bytes is not repeated; a changed file is always seen. A key memory already
 * knows is not skipped on such a read: the file row is merged with it through
 * mergeRecords, so the final state of a run another writer finished does not
 * stay invisible, while preferNewer and the ack carry keep the live record.
 *
 * A record left in running by a process that did not survive this one is closed
 * as an error at the first load of the file: the file outlives the process, and
 * a dead run must not keep its node busy until the next restart.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_DIR = path.join(os.homedir(), '.dsh', 'project-graph', 'runs');
/**
 * Fingerprint of the version of a root's file that memory was built from, per
 * runtime instance. A root with no file is remembered as such (null), so a file
 * that another process creates later is still noticed.
 */
const loadedRoots = new WeakMap();
/** Actual reads of the run file, per runtime instance: the proof of the cache. */
const storeCounters = new WeakMap();
let warned = false;

/** Pause between attempts to take a busy lock: short, so the tool stays prompt. */
const LOCK_RETRY_MIN_MS = 15;
const LOCK_RETRY_MAX_MS = 25;
/** A lock older than this has no living owner and may be taken over. */
const LOCK_STALE_MS = 5000;
/** History is worth this much of a tool call, but not a millisecond more. */
const LOCK_WAIT_MS = 2000;

function warnOnce(error) {
  if (warned) return;
  warned = true;
  const message = error && error.message ? error.message : String(error);
  console.warn('[dsh-project-graph] store of runs is unavailable: ' + message
    + ' — the panel will show runs of this process only.');
}

/**
 * A repair of stale records is a side effect of reading history: a failure must
 * not take the plugin down. This warning has its own "once", so a broken store
 * still reports the first real failure of the ordinary write path too.
 */
let repairWarned = false;

function warnRepair(error) {
  if (repairWarned) return;
  repairWarned = true;
  const message = error && error.message ? error.message : String(error);
  console.warn('[dsh-project-graph] stale runs were not written to the store: ' + message
    + ' — they are shown as errors in this process only.');
}

/** Directory holding the run files; a profile or a test may point it elsewhere. */
export function storeDir(runtime) {
  const configured = runtime && typeof runtime.runsDir === 'string' ? runtime.runsDir.trim() : '';
  if (configured) return configured;
  /* Tests and the preview harness point the store at a scratch folder. */
  const fromEnv = typeof process !== 'undefined' && process.env ? process.env.PG_RUNS_DIR : '';
  if (typeof fromEnv === 'string' && fromEnv.trim()) return fromEnv.trim();
  return DEFAULT_DIR;
}

/**
 * File for one project root. The path is hashed because a root can contain
 * characters a file name cannot, and two roots that differ only in case must
 * not share a file on a case-insensitive disk.
 */
export function runFilePath(runtime, root) {
  const resolved = path.resolve(String(root));
  const digest = crypto.createHash('sha256').update(resolved).digest('hex').slice(0, 20);
  return path.join(storeDir(runtime), digest + '.json');
}

function mapOf(runtime) {
  if (!(runtime.runs instanceof Map)) runtime.runs = new Map();
  return runtime.runs;
}

/** One run is identified by its node and its start; a later state rewrites it. */
function keyOf(root, node, since) {
  return root + '\u0000' + node + '\u0000' + String(since);
}

/* Enough history for a branch and a few earlier runs, small enough to read fast. */
const MAX_RECORDS_PER_ROOT = 200;

/**
 * Keep only the newest window of records of one root in memory.
 *
 * The window is the same one the write path prunes with, so memory and file
 * agree: older records are history that no reader of this process asks for.
 * Memory of other roots is untouched.
 */
function pruneMemory(runtime, root) {
  const runs = mapOf(runtime);
  const own = [...runs.entries()].filter(([key]) => key.startsWith(root + '\u0000'));
  if (own.length <= MAX_RECORDS_PER_ROOT) return;
  own.sort((left, right) => (left[1].since || 0) - (right[1].since || 0));
  for (const [key] of own.slice(0, own.length - MAX_RECORDS_PER_ROOT)) runs.delete(key);
}

/* ------------------------------------------------------------------------- *
 * Lock: one writer at a time, with a deadline and a takeover of dead owners.
 * ------------------------------------------------------------------------- */

/** Waiting without a busy loop; a fallback keeps the module usable without SAB. */
const sleepCell = (() => {
  try {
    return new Int32Array(new SharedArrayBuffer(4));
  } catch {
    return null;
  }
})();

function sleepSync(ms) {
  const pause = Math.max(1, Math.floor(ms));
  if (sleepCell) {
    try {
      Atomics.wait(sleepCell, 0, 0, pause);
      return;
    } catch {
      /* fall through to the busy pause */
    }
  }
  const until = Date.now() + pause;
  while (Date.now() < until) { /* a short spin is still cheaper than a lost record */ }
}

/** Identity of one lock owner, so a stale takeover is never undone by the loser. */
function lockToken() {
  return String(process.pid) + ':' + Date.now() + ':' + Math.random().toString(36).slice(2);
}

/**
 * Take the lock of one run file. Returns { path, token } or null when the wait
 * is over: a busy lock means a living writer, and a run must not wait for it
 * longer than LOCK_WAIT_MS.
 */
function acquireLock(file) {
  const lockPath = file + '.lock';
  const deadline = Date.now() + LOCK_WAIT_MS;
  /*
   * The deadline is checked in every branch of the wait, not only where a living
   * owner is suspected. A lock that cannot be taken over — a directory on the
   * lock name, for instance — must not turn the retry into an endless loop: the
   * history is an optimisation, and a run is worth more than its record.
   */
  const expired = () => Date.now() >= deadline;
  const pause = () => LOCK_RETRY_MIN_MS
    + Math.floor(Math.random() * (LOCK_RETRY_MAX_MS - LOCK_RETRY_MIN_MS + 1));
  for (;;) {
    const token = lockToken();
    try {
      const fd = fs.openSync(lockPath, 'wx');
      try {
        fs.writeFileSync(fd, token, 'utf8');
      } finally {
        fs.closeSync(fd);
      }
      return { path: lockPath, token };
    } catch (error) {
      /*
       * Windows reports a lock being deleted by its owner as EPERM for a moment,
       * not only EEXIST. All three mean "another writer owns the name right now";
       * anything else (a real permission denial) is a store failure.
       */
      if (!error || !['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) throw error;
    }
    /*
     * A crashed writer leaves its lock behind; age, not content, is the proof of
     * death. A living writer holds the lock for a few milliseconds only.
     */
    let abandoned = false;
    try {
      const stat = fs.statSync(lockPath);
      abandoned = Date.now() - stat.mtimeMs > LOCK_STALE_MS;
    } catch (error) {
      /*
       * The name disappeared between the failed create and the stat: retry at
       * once, but only while the deadline allows — a name that keeps flickering
       * must not hold the caller forever either.
       */
      if (error && error.code === 'ENOENT') {
        if (expired()) return null;
        continue;
      }
      throw error;
    }
    if (abandoned) {
      let removed = false;
      try {
        fs.rmSync(lockPath, { force: true });
        removed = true;
      } catch {
        /* Another writer won that race, or the name is not a file at all: a
           directory stays in place even with force, and cannot be taken over. */
      }
      const left = deadline - Date.now();
      if (left <= 0) return null;
      /* Freeing the name goes first; a name we cannot free costs a pause, not a
         burnt core — and still never outlives the deadline. */
      if (!removed) sleepSync(Math.min(pause(), left));
      continue;
    }
    const left = deadline - Date.now();
    if (left <= 0) return null;
    sleepSync(Math.min(pause(), left));
  }
}

/** Release only our own lock: a lock taken over as stale belongs to its taker. */
function releaseLock(lock) {
  if (!lock) return;
  try {
    if (fs.readFileSync(lock.path, 'utf8') !== lock.token) return;
  } catch {
    return;
  }
  try { fs.rmSync(lock.path, { force: true }); } catch { /* already gone */ }
}

/* ------------------------------------------------------------------------- *
 * Merge: the file and this process are two sources of the same history.
 * ------------------------------------------------------------------------- */

/** running is the earlier state; done and error are both final. */
function stateRank(record) {
  const state = String(record && record.state ? record.state : 'running').toLowerCase();
  return state === 'done' || state === 'error' ? 1 : 0;
}

/** The newest moment the record can prove: updatedAt, then finish, then start. */
function freshness(record) {
  for (const field of ['updatedAt', 'finishedAt', 'since']) {
    const value = record ? record[field] : undefined;
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim()) {
      const parsed = Date.parse(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return 0;
}

/**
 * A later state wins; on equal states the newer record wins. An exact tie goes
 * to the right record — the one this process is writing now — so a record that
 * a reload repaired a millisecond earlier cannot win over the state that has
 * just replaced it.
 */
function preferNewer(left, right) {
  const leftRank = stateRank(left);
  const rightRank = stateRank(right);
  if (leftRank !== rightRank) return rightRank > leftRank ? right : left;
  return freshness(right) >= freshness(left) ? right : left;
}

/**
 * Combine two records of one key. The winner keeps its body, but an ack is a
 * fact about the letter, not about the run: whoever writes last must not erase
 * a confirmation another process already recorded.
 */
function mergeRecords(left, right) {
  if (!left) return right;
  if (!right) return left;
  let chosen = preferNewer(left, right);
  const other = chosen === left ? right : left;
  if (other.ack && !chosen.ack) {
    chosen = {
      ...chosen,
      ack: other.ack,
      ...(other.ackAt && !chosen.ackAt ? { ackAt: other.ackAt } : {}),
      ...(other.ackBy && !chosen.ackBy ? { ackBy: other.ackBy, ackByAddressee: other.ackByAddressee } : {}),
    };
  }
  return chosen;
}

/** Rows of this root from the file; a broken or foreign file starts empty. */
function readFileRows(file, root) {
  let rows;
  try {
    rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error && error.code !== 'ENOENT' && error.code !== 'EACCES' && !(error instanceof SyntaxError)) {
      warnOnce(error);
    }
    return [];
  }
  if (!Array.isArray(rows)) return [];
  return rows.filter((row) => row && typeof row === 'object' && row.root === root && row.node);
}

/** Replace the file atomically; a locked target falls back to a direct write. */
function writeRows(file, rows) {
  const body = JSON.stringify(rows, null, 2) + '\n';
  const temporary = file + '.' + String(process.pid) + '.tmp';
  try {
    fs.writeFileSync(temporary, body, 'utf8');
    fs.renameSync(temporary, file);
    return;
  } catch {
    /*
     * Windows can refuse the replace while a virus scanner holds the target.
     * A direct write is not atomic, but the lock excludes every other writer of
     * this plugin, and a torn file only loses history.
     */
  }
  try {
    fs.writeFileSync(file, body, 'utf8');
    fs.rmSync(temporary, { force: true });
  } catch (error) {
    warnOnce(error);
  }
}

/** Make the memory of this runtime agree with what the merge decided. */
function syncMemory(runtime, root, rows) {
  const runs = mapOf(runtime);
  const prefix = root + '\u0000';
  for (const key of [...runs.keys()]) {
    if (key.startsWith(prefix) && !rows.has(key)) runs.delete(key);
  }
  for (const [key, row] of rows) runs.set(key, row);
}

/**
 * Write every record of this root under the lock.
 *
 * The file is re-read here, not trusted from memory: another process may have
 * appended a run since this runtime loaded it. Merge by key, prune, write, drop
 * the lock. A failure of any step is a warning — a run must not die of history.
 */
function persist(runtime, root) {
  let lock = null;
  try {
    const file = runFilePath(runtime, root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    lock = acquireLock(file);
    if (!lock) {
      warnOnce(new Error('lock of ' + file + '.lock is busy for ' + LOCK_WAIT_MS + ' ms'));
      return;
    }
    const rows = new Map();
    for (const row of readFileRows(file, root)) {
      rows.set(keyOf(root, row.node, row.since || 0), row);
    }
    for (const [key, row] of mapOf(runtime)) {
      if (!row || row.root !== root) continue;
      rows.set(key, mergeRecords(rows.get(key), row));
    }
    const own = [...rows.entries()];
    if (own.length > MAX_RECORDS_PER_ROOT) {
      own.sort((left, right) => (left[1].since || 0) - (right[1].since || 0));
      for (const [key] of own.slice(0, own.length - MAX_RECORDS_PER_ROOT)) rows.delete(key);
    }
    syncMemory(runtime, root, rows);
    writeRows(file, [...rows.values()]);
  } catch (error) {
    warnOnce(error);
  } finally {
    releaseLock(lock);
  }
}

/**
 * Why a record read at the first load is not a live run.
 *
 * The file outlives the process that wrote it, so a running record in it was
 * written before this process started: that process did not survive the host
 * restart and cannot own a run of this one. Left as is, the record keeps the
 * node busy forever — `project_graph_spawn` answers node-busy until the next
 * restart, and editing the file by hand does not help, because the store is read
 * once per runtime.
 */
const STALE_MESSAGE = 'прогон прерван перезапуском хоста: процесс, писавший запись,'
  + ' не пережил запуск текущего (состояние running считается зависшим)';

/**
 * running is the only non-final state that blocks a node. A record without a
 * state is read as running everywhere else too (activeRuns, stateRank), so it is
 * just as stale as an explicit one.
 */
function isRunning(record) {
  return String((record && record.state) || 'running').toLowerCase() === 'running';
}

/** The same record, closed with a reason instead of a vanished process. */
function staleError(record, at) {
  return {
    ...record,
    state: 'error',
    message: STALE_MESSAGE,
    finishedAt: at,
    updatedAt: at,
  };
}

/**
 * Rewrite the file of one root, closing the running records named by `staleKeys`.
 *
 * The keys come from the first read of the file; under the lock the file is read
 * again, and only a record that is still running is changed — a run another
 * writer finished in between keeps its final state. Rows of other roots and the
 * order of the file are preserved: the repair unfreezes a node, it does not
 * rewrite history. A failure warns; a run must not die of its store.
 */
function repairStaleRuns(runtime, root, staleKeys, at) {
  if (!staleKeys || staleKeys.size === 0) return;
  const file = runFilePath(runtime, root);
  let lock = null;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    lock = acquireLock(file);
    if (!lock) {
      warnRepair(new Error('lock of ' + file + '.lock is busy for ' + LOCK_WAIT_MS + ' ms'));
      return;
    }
    let rows;
    try {
      rows = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (error) {
      /* The file appeared missing or broken after the first read: nothing to
         repair, and the usual first-load rules already apply. */
      if (error && error.code !== 'ENOENT' && error.code !== 'EACCES' && !(error instanceof SyntaxError)) {
        warnRepair(error);
      }
      return;
    }
    if (!Array.isArray(rows)) return;
    let repaired = 0;
    const next = rows.map((row) => {
      if (!row || typeof row !== 'object' || row.root !== root || !row.node) return row;
      if (!staleKeys.has(keyOf(root, row.node, row.since || 0))) return row;
      if (!isRunning(row)) return row;
      repaired += 1;
      return staleError(row, at);
    });
    /* Another writer already closed every stale record: no reason to rewrite. */
    if (repaired === 0) return;
    writeRows(file, next);
  } catch (error) {
    warnRepair(error);
  } finally {
    releaseLock(lock);
  }
}

/**
 * Fingerprint of the version of one run file: the evidence that a cached read
 * is still the read of the same bytes. A missing file has no fingerprint.
 */
function filePrint(file) {
  try {
    const stat = fs.statSync(file);
    return { mtimeMs: stat.mtimeMs, size: stat.size };
  } catch {
    return null;
  }
}

/** The same version is the same moment and the same size; null means no file. */
function samePrint(left, right) {
  if (left === null || left === undefined) return right === null || right === undefined;
  if (right === null || right === undefined) return false;
  return left.mtimeMs === right.mtimeMs && left.size === right.size;
}

/**
 * How many times the run file of this runtime was actually read.
 *
 * The cache of a fingerprint is only a promise until something counts the reads:
 * this is that count, per runtime, for tests and for the diagnostics of a live
 * store. Reading a missing file is not a read of its history.
 */
export function runStoreStats(runtime) {
  if (!runtime || typeof runtime !== 'object') return { loads: 0 };
  const counter = storeCounters.get(runtime);
  return { loads: counter ? counter.loads : 0 };
}

function countLoad(runtime) {
  let counter = storeCounters.get(runtime);
  if (!counter) {
    counter = { loads: 0 };
    storeCounters.set(runtime, counter);
  }
  counter.loads += 1;
}

/**
 * Read the file of this root when it changed since the last read.
 *
 * The panel and the exchange watch ask for history on every request, so the file
 * is parsed once per version, not once per call: the fingerprint (mtime and
 * size) of the last read is kept, and unchanged bytes are not read again. A
 * missing file is the empty history and is remembered as such; a file that
 * appears or changes later is read, so the cache never hides a change.
 *
 * Only the newest window of the root's records stays in memory: the rest of a
 * thousands-record file is history that no reader of this process asks for, and
 * the write path prunes the file with the same window.
 */
function ensureLoaded(runtime, root) {
  if (!runtime || !root) return;
  const file = runFilePath(runtime, root);
  let seen = loadedRoots.get(runtime);
  if (!seen) {
    seen = new Map();
    loadedRoots.set(runtime, seen);
  }
  const print = filePrint(file);
  if (seen.has(root) && samePrint(seen.get(root), print)) return;
  /*
   * The version is remembered before it is read: a broken file must not be
   * re-read on every call any more than a good one. A failed repair below
   * recalculates it, so a rewrite is not read twice either.
   */
  seen.set(root, print);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    /*
     * A missing file is the normal first run, and an unreadable one is repaired
     * by starting empty — neither is worth a warning in the host log. Only a
     * real I/O error (a locked file, no permission) is news.
     */
    if (error && error.code !== 'ENOENT' && error.code !== 'EACCES') warnOnce(error);
    return;
  }
  countLoad(runtime);
  let rows;
  try {
    rows = JSON.parse(text);
  } catch {
    /* A broken file is an empty history; the next version is read afresh. */
    return;
  }
  if (!Array.isArray(rows)) return;
  const runs = mapOf(runtime);
  const staleKeys = new Set();
  const at = Date.now();
  /*
   * Candidates are the records of this root that memory does not have yet. A
   * known key is not skipped: the re-read file is the other side of the same
   * merge the write path does, so the final state of a run another writer
   * finished becomes visible here too. The file record is the left side, so an
   * exact tie still goes to the record of this process — preferNewer keeps a
   * newer live record from being overwritten by an older file row, and an ack
   * recorded on either side survives the merge.
   */
  const fresh = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || row.root !== root || !row.node) continue;
    const key = keyOf(root, row.node, row.since || 0);
    const known = runs.get(key);
    if (known) {
      runs.set(key, mergeRecords(row, known));
      continue;
    }
    if (isRunning(row)) {
      /*
       * A run written before this process started cannot be alive now (see
       * STALE_MESSAGE). The file is repaired under the usual lock after the
       * load; memory gets the repaired record only when it is inside the window.
       * A known key is never repaired: a record of this process may be a live
       * run that the file merely repeats.
       */
      staleKeys.add(key);
    }
    fresh.push(row);
  }
  fresh.sort((left, right) => (right.since || 0) - (left.since || 0));
  for (const row of fresh.slice(0, MAX_RECORDS_PER_ROOT)) {
    const key = keyOf(root, row.node, row.since || 0);
    if (runs.has(key)) continue;
    /* The memory frees the node at once, even when the file cannot be written. */
    runs.set(key, isRunning(row) ? staleError(row, at) : row);
  }
  pruneMemory(runtime, root);
  repairStaleRuns(runtime, root, staleKeys, at);
  /*
   * The repair just rewrote the file: the fingerprint is recalculated, or the
   * next call would read the file the process has already seen again.
   */
  seen.set(root, filePrint(file));
}

/** Keep one run's state: same node and start rewrites, a new run appends. */
export function noteRun(runtime, record) {
  if (!runtime || !record || !record.root || !record.node) return;
  ensureLoaded(runtime, record.root);
  const since = record.since || Date.now();
  const runs = mapOf(runtime);
  const key = keyOf(record.root, record.node, since);
  const previous = runs.get(key);
  /*
   * A confirmation is a fact about the letter, not about the state of the run. A
   * repeated delivery of the same letter keeps the same key (since is the file's
   * write time), so the second write used to replace the record and erase ack one
   * pass after it was filled (live 2026-11-01, 18:19 and 18:24). The slot is
   * carried over instead: whoever rewrites the record last must not un-ack it.
   */
  const confirmation = previous && previous.ack && !record.ack
    ? {
      ack: previous.ack,
      ...(previous.ackAt && !record.ackAt ? { ackAt: previous.ackAt } : {}),
      /* Who answered is a fact about the letter too: keep it with the slot. */
      ...(previous.ackBy && !record.ackBy ? { ackBy: previous.ackBy, ackByAddressee: previous.ackByAddressee } : {}),
    }
    : {};
  runs.set(key, {
    ...record,
    ...confirmation,
    state: record.state || 'running',
    since,
    updatedAt: record.updatedAt || Date.now(),
  });
  /* Prune oldest records of this root only; other roots are untouched. */
  pruneMemory(runtime, record.root);
  persist(runtime, record.root);
}

/** Runs of one root, newest first. Loads the file on first use. */
export function listRuns(runtime, root) {
  if (!runtime) return [];
  if (root) ensureLoaded(runtime, root);
  const runs = [];
  for (const [key, record] of mapOf(runtime)) {
    if (!root || key.startsWith(root + '\u0000')) runs.push(record);
  }
  return runs.sort((left, right) => (right.since || 0) - (left.since || 0));
}

/* ------------------------------------------------------------------------- *
 * 0101: свидетельство запуска — append-only журнал launches.jsonl.
 *
 * Движок принимает приёмку по --node как декларацию; доказательством служит
 * запись «узел действительно запущен»: started пишется при запуске, settled —
 * при завершении или ошибке. Файл лежит рядом с runs.json, в подкаталоге
 * sha256(абсолютный корень)[0..12], и только дописывается: одна строка — один
 * переход, переписывать историю нельзя.
 * ------------------------------------------------------------------------- */

/** Каталог запусков одного корня: `<runs>/<12-hex sha256 абсолютного корня>/`. */
export function launchDir(runtime, root) {
  const resolved = path.resolve(String(root));
  const digest = crypto.createHash('sha256').update(resolved).digest('hex').slice(0, 12);
  return path.join(storeDir(runtime), digest);
}

/** Append-only журнал запусков узлов одного корня. */
export function launchFilePath(runtime, root) {
  return path.join(launchDir(runtime, root), 'launches.jsonl');
}

/** ISO 8601 со смещением машины: свидетельство читают и сверяют по времени. */
export function localIso(date = new Date()) {
  const value = date instanceof Date ? date : new Date(date);
  const time = Number.isFinite(value.getTime()) ? value : new Date();
  const offset = -time.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const hours = String(Math.floor(Math.abs(offset) / 60)).padStart(2, '0');
  const minutes = String(Math.abs(offset) % 60).padStart(2, '0');
  const local = new Date(time.getTime() + offset * 60 * 1000).toISOString().slice(0, 23);
  return local + sign + hours + ':' + minutes;
}

/** Идентификатор запуска: один runId связывает started, settled и prompt ребёнка. */
export function newRunId() {
  try {
    return crypto.randomUUID();
  } catch {
    return 'run-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12);
  }
}

let launchWarned = false;

/**
 * Дописать одно свидетельство запуска.
 *
 * Сбой записи — предупреждение, а не отказ запуска: свидетельство нужно движку,
 * но узел важнее журнала (так же ведёт себя стор истории).
 */
export function appendLaunch(runtime, root, record) {
  if (!record || typeof record !== 'object' || !record.runId) return null;
  try {
    const file = launchFilePath(runtime, root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8');
    return record;
  } catch (error) {
    if (!launchWarned) {
      launchWarned = true;
      const message = error && error.message ? error.message : String(error);
      console.warn('[dsh-project-graph] launch evidence is unavailable: ' + message);
    }
    return null;
  }
}
