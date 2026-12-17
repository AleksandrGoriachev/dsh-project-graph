/**
 * 0696: уборка хранилища сессий DSH — план и его исполнение.
 *
 * Логика перенесена из внешнего скрипта session-gc.mjs и ужесточена:
 *
 *   - субагентская сессия (каталог без префикса session-) НИКОГДА не
 *     переносится, не удаляется и не чистится, попадает только в счётчики;
 *   - неархивная обычная сессия (id нет в registry.global.archivedSessionIds)
 *     НИКОГДА не переносится и не удаляется, даже если она старая;
 *   - активная сессия (свежий session.lock, недавняя запись лога или
 *     DSH_SESSION_ID текущего процесса) не переносится;
 *   - переносятся только архивные обычные неактивные сессии старше
 *     archiveDays (по archivedAt из кэша, иначе по mtime), не более max;
 *   - карантин sessions-trash/<YYYY-MM-DD>/ чистится только по сроку
 *     quarantineDays и только каталоги, созданные самой уборкой; каталог, в
 *     котором лежит субагентская или неархивная сессия, не удаляется;
 *   - без apply ни одного rename/rm и никакого журнала; с apply пишется
 *     session-gc.log строками JSON.
 *
 * 0698: applyPlan не доверяет флагам плана и пересчитывает защиту из данных:
 * субагентность — из имени каталога (нет префикса session-), живость — из
 * повторного чтения session.lock и mtime лога на момент применения, день
 * карантина — из календарной проверки даты. Поддельный план переносит не
 * больше, чем честный: отказ пишется в журнал отдельной строкой.
 *
 * 0699: остальные «данные» тоже берутся с диска, а не из плана: архивные id —
 * из storages/workspace.json, перечитанного по plan.home (поле plan.archivedIds
 * остаётся только для отчёта), возраст дня карантина — из now и имени дня,
 * защищённое содержимое дня — обходом каталога перед rm, цель переноса —
 * только внутри sessions-trash/<день>/, а источник переноса — только внутри
 * <home>/sessions. Поддельный план не переносит и не удаляет ничего, чего не
 * сделал бы честный.
 *
 * 0700: последние два решения, которые applyPlan ещё брал из плана, перешли на
 * вход применения: срок хранения карантина — только input.quarantineDays
 * (задан — число > 0, иначе умолчание модуля 7 дней), текущая сессия — только
 * env.DSH_SESSION_ID из входа или process.env. plan.summary.trash.quarantineDays
 * и plan.currentId не читаются вовсе: план — эхо для отчёта, а не настройка.
 *
 * 0702: момент применения — только input.now (число) или Date.now(). plan.now
 * не читается: подложное время не делает свежий замок старым и не сокращает
 * возраст дня карантина.
 *
 * 0712: день карантина применения — из plan.day, а не из часов применения.
 * Цель переноса строится collectPlan по дню постройки; свои часы applyPlan на
 * границе суток дали бы другой день и отвергли бы собственные цели плана
 * («target-outside-trash», 0 переносов). plan.day читается только как
 * календарная дата (иначе — прежнее поведение, день от now); plan.now и прочие
 * поля плана по-прежнему не читаются.
 *
 * 0741: scope воркспейса. collectPlan принимает workspace (абсолютный путь) или
 * workspaceKey (ключ projectKey): readSessions читает только
 * <home>/sessions/<key>, due/moves строятся только из них; readTrash смотрит
 * только <day>/<key> — день попадает в purge, лишь если наша подпапка старше
 * срока и не защищена, чужие подпапки того же дня не влияют. applyPlan с
 * scope отвергает move с чужим workspace (reason foreign-workspace) и удаляет
 * только <day>/<key> (день — если опустел). Без workspace/workspaceKey
 * поведение прежнее.
 *
 * Модуль чистый: fs, окружение и «сейчас» внедряются, по умолчанию — node:fs,
 * process.env и Date.now(). Ни DSH, ни сети, ни консоли.
 */
import fs from 'node:fs';
import path from 'node:path';
import { projectKey } from './janitor-scope.js';

/** Срок хранения архивной сессии по умолчанию, дней. */
export const DEFAULT_ARCHIVE_DAYS = 14;

/** Срок хранения карантина по умолчанию, дней. */
export const DEFAULT_QUARANTINE_DAYS = 7;

/** Потолок переносов за один прогон. */
export const DEFAULT_MAX_MOVES = 500;

/** Активная сессия: замок или запись лога моложе десяти минут. */
export const LIVE_WINDOW_MS = 10 * 60 * 1000;

const DAY_MS = 24 * 60 * 60 * 1000;
const LOG_NAME = 'session.v4.jsonl.zstd';
const LOCK_NAME = 'session.lock';
const JOURNAL_NAME = 'session-gc.log';
const SESSION_PREFIX = 'session-';
const TRASH_DAY = /^(\d{4})-(\d{2})-(\d{2})$/u;
const MIN_TRASH_YEAR = 2000;
const MAX_TRASH_YEAR = 2100;

/**
 * Имя дня карантина как существующая календарная дата: YYYY-MM-DD, год
 * 2000..2100, месяц 01..12, день существует в этом месяце. Возвращает
 * полночь UTC в миллисекундах или null — регэксп сам по себе пропускал
 * «2026-13-99» и «2026-02-30».
 */
function trashDayOf(name) {
  const match = TRASH_DAY.exec(name);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < MIN_TRASH_YEAR || year > MAX_TRASH_YEAR) return null;
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const at = Date.UTC(year, month - 1, day);
  if (!Number.isFinite(at)) return null;
  const probe = new Date(at);
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1
    || probe.getUTCDate() !== day) return null;
  return at;
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function positiveOf(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return number;
}

function maxOf(value) {
  return Math.max(1, Math.trunc(positiveOf(value, DEFAULT_MAX_MOVES)));
}

function isoAt(milliseconds) {
  const date = new Date(milliseconds);
  return Number.isFinite(date.getTime()) ? date.toISOString() : '';
}

function dayOf(milliseconds) {
  return new Date(milliseconds).toISOString().slice(0, 10);
}

/** Вызов пробы без падения: недоступный путь — «нет», а не отказ уборки. */
function attempt(fn, fallback) {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

/**
 * Набор файловых операций из внедрённого объекта: недостающая операция
 * берётся из настоящего node:fs, поэтому подмена может быть частичной.
 */
function apiOf(fsLike) {
  const source = isObject(fsLike) ? fsLike : {};
  const pick = (name) => (typeof source[name] === 'function' ? source[name].bind(source) : fs[name].bind(fs));
  return {
    exists: pick('existsSync'),
    readdir: pick('readdirSync'),
    readFile: pick('readFileSync'),
    stat: pick('statSync'),
    lstat: pick('lstatSync'),
    mkdir: pick('mkdirSync'),
    rename: pick('renameSync'),
    rm: pick('rmSync'),
    append: pick('appendFileSync'),
  };
}

/** Имена в каталоге по порядку; нечитаемый каталог — пустой список. */
function entryNames(api, directory) {
  const names = attempt(() => api.readdir(directory), []);
  return Array.isArray(names) ? [...names].map(String).sort((left, right) => left.localeCompare(right)) : [];
}

function statsOf(api, target) {
  return attempt(() => api.stat(target), null);
}

function isDirectory(api, target) {
  const stats = statsOf(api, target);
  return Boolean(stats) && typeof stats.isDirectory === 'function' && stats.isDirectory();
}

/** Каталог, который можно удалить целиком: не ссылка и не файл. */
function isPlainDirectory(api, target) {
  const stats = attempt(() => api.lstat(target), null);
  if (!stats) return false;
  if (typeof stats.isSymbolicLink === 'function' && stats.isSymbolicLink()) return false;
  return typeof stats.isDirectory === 'function' && stats.isDirectory();
}

/** Путь строго внутри корня: нормализация плюс проверка префикса с разделителем. */
function isInside(root, candidate) {
  const base = path.resolve(root);
  if (!base) return false;
  const prefix = base.endsWith(path.sep) ? base : base + path.sep;
  return path.resolve(candidate).startsWith(prefix);
}

function readJson(api, file) {
  try {
    return JSON.parse(api.readFile(file, 'utf8'));
  } catch {
    return null;
  }
}

/** Домашний каталог хранилища: явный, затем DSH_HOME, затем HOME/.dsh. */
function homeOf(source) {
  const direct = text(source.home);
  if (direct) return path.resolve(direct);
  const env = isObject(source.env) ? source.env : process.env;
  const dshHome = text(env.DSH_HOME);
  if (dshHome) return path.resolve(dshHome);
  const userHome = text(env.HOME);
  if (userHome) return path.resolve(userHome, '.dsh');
  return '';
}

/** Архивные id из реестра: в нём встречаются и с префиксом, и без. */
function archivedIdsOf(api, home) {
  const registry = readJson(api, path.join(home, 'storages', 'workspace.json')) || {};
  const global = isObject(registry.global) ? registry.global : {};
  const list = Array.isArray(global.archivedSessionIds) ? global.archivedSessionIds : [];
  const archived = new Set();
  for (const item of list) {
    const id = String(item === undefined || item === null ? '' : item).trim().replace(/^session-/u, '');
    if (id) archived.add(id);
  }
  return archived;
}

/** archivedAt из кэша проекта: запись или null с источником. */
function archivedAtOf(cached) {
  const record = isObject(cached) && isObject(cached.record) ? cached.record : null;
  const rows = record && isObject(record.rows) ? record.rows : null;
  const raw = rows && isObject(rows.archivedAt) ? rows.archivedAt.val : undefined;
  if (raw === undefined || raw === null || raw === '') return { value: null, source: null };
  const asNumber = Number(raw);
  const parsed = Number.isFinite(asNumber) && asNumber > 1e12 ? asNumber : Date.parse(String(raw));
  if (!Number.isFinite(parsed)) return { value: null, source: null };
  return { value: parsed, source: 'cache' };
}

/** Причина, по которой сессия живая: текущая, свежий замок или недавняя запись. */
function liveReasonOf(api, session, currentId, now) {
  if (currentId && (currentId === session.sid || currentId === session.id
    || currentId.endsWith(session.id))) return 'current-session';
  const lock = statsOf(api, path.join(session.dir, LOCK_NAME));
  if (lock && now - Number(lock.mtimeMs) < LIVE_WINDOW_MS) return 'lock';
  if (now - session.mtime < LIVE_WINDOW_MS) return 'recent-write';
  return null;
}

/**
 * 0741: ключ воркспейса для scope. workspaceKey задан — он и берётся (должен
 * быть одним безопасным компонентом пути); иначе workspace (путь) кодируется
 * projectKey. Без обоих полей scope нет — пустая строка.
 */
function scopeOf(source) {
  const key = text(source.workspaceKey);
  if (key) {
    if (key === '.' || key === '..' || /[\\/]/u.test(key) || key.includes('\0')) {
      throw new Error('scope: недопустимый ключ воркспейса: ' + key);
    }
    return { workspace: '', key };
  }
  const workspace = text(source.workspace);
  if (!workspace) return { workspace: '', key: '' };
  const resolved = path.resolve(workspace);
  return { workspace: resolved, key: projectKey(resolved) };
}

/** Сессии хранилища: каталог сессии существует, если есть файл лога. */
function readSessions(api, home, archived, currentId, now, scopeKey) {
  const sessionsDir = path.join(home, 'sessions');
  const cacheDir = path.join(home, 'storages', 'session_projcache', 'sessions');
  const sessions = [];
  if (!api.exists(sessionsDir)) return sessions;
  const workspaces = scopeKey ? [scopeKey] : entryNames(api, sessionsDir);
  for (const workspace of workspaces) {
    const workspaceDir = path.join(sessionsDir, workspace);
    if (!isDirectory(api, workspaceDir)) continue;
    for (const sid of entryNames(api, workspaceDir)) {
      const dir = path.join(workspaceDir, sid);
      const log = path.join(dir, LOG_NAME);
      const logStats = statsOf(api, log);
      if (!logStats || typeof logStats.isFile !== 'function' || !logStats.isFile()) continue;
      const id = sid.replace(/^session-/u, '');
      const cacheFile = path.join(cacheDir, id + '.json');
      const cached = api.exists(cacheFile) ? readJson(api, cacheFile) : null;
      const archivedAt = archivedAtOf(cached);
      const session = {
        id,
        sid,
        workspace,
        dir,
        log,
        size: Number(logStats.size) || 0,
        mtime: Number(logStats.mtimeMs) || 0,
        subagent: !sid.startsWith(SESSION_PREFIX),
        archived: archived.has(id) || archived.has(sid),
        archivedAt: archivedAt.value,
        archivedSource: archivedAt.source,
        cacheFile,
      };
      session.live = liveReasonOf(api, session, currentId, now);
      sessions.push(session);
    }
  }
  sessions.sort((left, right) => (left.workspace === right.workspace
    ? left.sid.localeCompare(right.sid)
    : left.workspace.localeCompare(right.workspace)));
  return sessions;
}

/**
 * Причина, по которой каталог карантина защищён, или null. Защищены:
 * субагентская (без session-), неархивная, активная (свежий замок или запись
 * лога), ссылка и нечитаемая запись. Такой каталог-день не удаляется целиком.
 */
function protectedReasonOf(api, directory, archived, now) {
  for (const name of entryNames(api, directory)) {
    const child = path.join(directory, name);
    const stats = attempt(() => api.lstat(child), null);
    if (!stats) return 'unreadable';
    if (typeof stats.isSymbolicLink === 'function' && stats.isSymbolicLink()) return 'symlink';
    if (typeof stats.isDirectory === 'function' && stats.isDirectory()) {
      const logStats = statsOf(api, path.join(child, LOG_NAME));
      if (logStats && typeof logStats.isFile === 'function' && logStats.isFile()) {
        if (!name.startsWith(SESSION_PREFIX)) return 'subagent';
        const id = name.replace(/^session-/u, '');
        if (!archived.has(id) && !archived.has(name)) return 'not-archived';
        const lock = statsOf(api, path.join(child, LOCK_NAME));
        if (lock && now - Number(lock.mtimeMs) < LIVE_WINDOW_MS) return 'lock';
        if (now - (Number(logStats.mtimeMs) || 0) < LIVE_WINDOW_MS) return 'recent-write';
      }
      const nested = protectedReasonOf(api, child, archived, now);
      if (nested) return nested;
    }
  }
  return null;
}

/** Есть ли внутри каталога карантина защищённая сессия. */
function containsProtected(api, directory, archived, now) {
  return protectedReasonOf(api, directory, archived, now) !== null;
}

/**
 * Причина отказа удалению дня карантина, выведенная из данных: календарность
 * имени, вид каталога, возраст от now и защищённое содержимое. В scoped-режиме
 * проверяется и удаляется только <day>/<key>; без scope — весь день.
 * Возвращает причину или null.
 */
function purgeRefusalOf(api, directory, name, context) {
  const started = trashDayOf(name);
  if (started === null) return 'bad-day';
  const full = path.join(directory, name);
  if (!isPlainDirectory(api, full)) return 'not-directory';
  if (context.now - started <= context.quarantineDays * DAY_MS) return 'not-expired';
  const target = context.scopeKey ? path.join(full, context.scopeKey) : full;
  if (context.scopeKey && !isPlainDirectory(api, target)) return 'not-directory';
  const reason = protectedReasonOf(api, target, context.archivedIds, context.now);
  return reason ? 'protected-' + reason : null;
}

/** Каталог пуст: readdir вернул пустой список; ошибка чтения — «не пуст». */
function isEmptyDirectory(api, directory) {
  const names = attempt(() => api.readdir(directory), null);
  return Array.isArray(names) && names.length === 0;
}

/** Карантин: к удалению — только датированные каталоги старше срока. */
function readTrash(api, home, archived, now, quarantineDays, scopeKey) {
  const directory = path.join(home, 'sessions-trash');
  const trash = { dir: directory, purge: [], kept: [], protected: [] };
  if (!isDirectory(api, directory)) return trash;
  for (const day of entryNames(api, directory)) {
    const started = trashDayOf(day);
    if (started === null) {
      trash.kept.push(day);
      continue;
    }
    const full = path.join(directory, day);
    if (!isPlainDirectory(api, full)) {
      trash.kept.push(day);
      continue;
    }
    if (now - started <= quarantineDays * DAY_MS) {
      trash.kept.push(day);
      continue;
    }
    if (scopeKey) {
      /*
       * 0741: в scoped-режиме смотрим только <day>/<key>: чужие подпапки того
       * же дня не влияют ни на срок, ни на защиту и не удаляются.
       */
      const own = path.join(full, scopeKey);
      if (!isPlainDirectory(api, own)) {
        trash.kept.push(day);
        continue;
      }
      if (containsProtected(api, own, archived, now)) {
        trash.protected.push(day);
        continue;
      }
      trash.purge.push(day);
      continue;
    }
    if (containsProtected(api, full, archived, now)) {
      trash.protected.push(day);
      continue;
    }
    trash.purge.push(day);
  }
  return trash;
}

function oldestOf(due) {
  return due.slice(0, 5).map((session) => ({
    id: session.id,
    workspace: session.workspace,
    date: isoAt(session.archivedAtUsed),
    source: session.archivedSource,
    rule: session.rule,
  }));
}

function summarize(plan, options) {
  const sessions = plan.sessions;
  const subagent = sessions.filter((session) => session.subagent).length;
  const bytes = sessions.reduce((sum, session) => sum + session.size, 0);
  const archived = sessions.filter((session) => !session.subagent && session.archived).length;
  const moves = plan.archive.moves;
  return {
    mode: 'dry-run',
    sessions: { total: sessions.length, subagent, top: sessions.length - subagent, bytes },
    archive: {
      archived,
      due: plan.archive.due.length,
      moves: moves.length,
      moved: 0,
      movedBytes: 0,
      limitHit: plan.archive.limitHit,
      max: options.max,
      archiveDays: options.archiveDays,
      oldest: oldestOf(plan.archive.due),
    },
    trash: {
      dir: plan.trash.dir,
      quarantineDays: options.quarantineDays,
      purge: plan.trash.purge.slice(),
      purged: 0,
      kept: plan.trash.kept.length,
      protected: plan.trash.protected.slice(),
    },
  };
}

/**
 * План уборки без единой записи: что нашлось, что было бы перенесено и что
 * было бы удалено. План несёт home — applyPlan перечитывает по нему реестр и
 * карантин с диска, а поля плана остаются для отчёта.
 *
 * @param input - { home, env, now, fs, archiveDays, quarantineDays, max,
 *   workspace, workspaceKey }. workspace/workspaceKey задают scope воркспейса:
 *   без них план строится по всему хранилищу (прежнее поведение).
 * @returns { home, now, day, currentId, archivedIds, workspace, workspaceKey,
 *   sessions, archive: { due, moves, limitHit }, trash: { dir, purge, kept,
 *   protected }, journalFile, summary }. day — день карантина этого прогона
 *   (YYYY-MM-DD): по нему построены цели переносов, и applyPlan сверяет цель с
 *   ним, а не со своими часами.
 *   due/moves — списки сессий (moves несут dir, sid, log, logMtime и target),
 *   archivedIds — id реестра архивных без префикса session-, purge — имена дней.
 */
export function collectPlan(input) {
  const source = isObject(input) ? input : {};
  const now = momentOf(source.now) ?? Date.now();
  const home = homeOf(source);
  const archiveDays = positiveOf(source.archiveDays, DEFAULT_ARCHIVE_DAYS);
  const quarantineDays = positiveOf(source.quarantineDays, DEFAULT_QUARANTINE_DAYS);
  const max = maxOf(source.max);
  const scope = scopeOf(source);
  const trashDir = path.join(home || '.', 'sessions-trash');
  /* День карантина прогона: цель переноса строится по нему, applyPlan прочтёт его из плана. */
  const quarantineDay = dayOf(now);
  const plan = {
    home,
    now,
    day: quarantineDay,
    currentId: '',
    archivedIds: [],
    workspace: scope.workspace,
    workspaceKey: scope.key,
    sessions: [],
    archive: { due: [], moves: [], limitHit: false },
    trash: { dir: trashDir, purge: [], kept: [], protected: [] },
    journalFile: path.join(home || '.', JOURNAL_NAME),
    summary: null,
  };
  if (!home) {
    plan.summary = {
      mode: 'dry-run',
      error: 'не задан домашний каталог DSH',
      sessions: { total: 0, subagent: 0, top: 0, bytes: 0 },
      archive: { archived: 0, due: 0, moves: 0, moved: 0, movedBytes: 0, limitHit: false, max, archiveDays, oldest: [] },
      trash: { dir: plan.trash.dir, quarantineDays, purge: [], purged: 0, kept: 0, protected: [] },
    };
    return plan;
  }
  const api = apiOf(source.fs);
  const env = isObject(source.env) ? source.env : process.env;
  const currentId = text(env.DSH_SESSION_ID);
  const archived = archivedIdsOf(api, home);
  plan.currentId = currentId;
  plan.archivedIds = [...archived].sort();
  const sessions = readSessions(api, home, archived, currentId, now, scope.key);
  const due = [];
  for (const session of sessions) {
    if (session.subagent || !session.archived || session.live) continue;
    const used = session.archivedAt !== null && Number.isFinite(session.archivedAt)
      ? session.archivedAt
      : session.mtime;
    if (!Number.isFinite(used) || now - used <= archiveDays * DAY_MS) continue;
    due.push({
      ...session,
      archivedAtUsed: used,
      archivedSource: session.archivedAt !== null ? session.archivedSource : 'mtime',
      rule: 'archived-' + archiveDays + 'd',
    });
  }
  due.sort((left, right) => (left.archivedAtUsed - right.archivedAtUsed)
    || left.sid.localeCompare(right.sid));
  const moves = due.slice(0, max).map((session) => ({
    ...session,
    dir: session.dir,
    sid: session.sid,
    log: session.log,
    logMtime: session.mtime,
    target: path.join(trashDir, quarantineDay, session.workspace, session.sid),
  }));
  plan.sessions = sessions;
  plan.archive = { due, moves, limitHit: due.length > moves.length };
  plan.trash = readTrash(api, home, archived, now, quarantineDays, scope.key);
  plan.summary = summarize(plan, { archiveDays, quarantineDays, max });
  return plan;
}

/** id сессии из имени каталога: sid и id обязаны совпадать с ним, иначе отказ. */
function moveIdOf(move, base) {
  const fromName = base.replace(/^session-/u, '');
  const direct = text(move.id).replace(/^session-/u, '');
  if (direct && direct !== fromName) return '';
  return fromName;
}

/** id для журнала: явный id, иначе sid, в любом виде — без префикса session-. */
function journalIdOf(move, sid) {
  return text(move.id).replace(/^session-/u, '') || text(sid).replace(/^session-/u, '');
}

/**
 * Причина отказа переносу, выведенная из данных, а не из флагов плана:
 * каталог внутри <home>/sessions, имя каталога (нет префикса session- →
 * субагентская), sid и id в согласии с этим именем, id в архивных id реестра,
 * перечитанного с диска, текущая сессия (env.DSH_SESSION_ID из входа
 * применения, не из плана), повторно прочитанный замок и mtime лога.
 * Возвращает причину отказа или null.
 * 0741: при scope воркспейса move с чужим workspace (или каталог не из нашей
 * подпапки sessions/<key>) отвергается причиной foreign-workspace.
 */
function refusalOf(api, move, context) {
  const from = text(move.dir);
  if (!from) return 'no-dir';
  if (!context.sessionsDir || !isInside(context.sessionsDir, from)) return 'outside-home';
  const base = path.basename(from);
  if (!base.startsWith(SESSION_PREFIX)) return 'subagent';
  const sid = text(move.sid);
  const workspace = text(move.workspace);
  if (!sid || !workspace || sid !== base) return 'no-record';
  if (context.scopeKey) {
    if (workspace !== context.scopeKey) return 'foreign-workspace';
    if (!isInside(path.join(context.sessionsDir, context.scopeKey), from)) return 'foreign-workspace';
  }
  const id = moveIdOf(move, base);
  if (!id) return 'id-mismatch';
  if (!context.archivedIds.has(id)) return 'not-archived';
  if (context.currentId && (context.currentId === id || context.currentId === sid
    || context.currentId.endsWith(id))) return 'current-session';
  const lock = statsOf(api, path.join(from, LOCK_NAME));
  if (lock && context.now - Number(lock.mtimeMs) < LIVE_WINDOW_MS) return 'lock';
  const log = statsOf(api, path.join(from, LOG_NAME));
  if (!log) return 'no-log';
  if (context.now - Number(log.mtimeMs) < LIVE_WINDOW_MS) return 'recent-write';
  const logMtime = Number(move.logMtime);
  if (Number.isFinite(logMtime) && context.now - logMtime < LIVE_WINDOW_MS) return 'recent-write';
  return null;
}

/**
 * Отказ цели переноса: путь обязан быть строго внутри каталога карантина
 * текущего дня. path.resolve нормализует «..», префикс с разделителем не даёт
 * принять соседний каталог с общим началом имени. В scoped-режиме цель обязана
 * лежать ещё и в <day>/<key> нашего воркспейса. Возвращает причину или null.
 */
function targetRefusalOf(target, quarantined, scopeKey) {
  const raw = text(target);
  if (!raw) return 'no-target';
  const dayRoot = path.join(quarantined.dir, quarantined.day);
  if (!isInside(dayRoot, raw)) return 'target-outside-trash';
  if (scopeKey && !isInside(path.join(dayRoot, scopeKey), raw)) return 'foreign-workspace';
  return null;
}

/**
 * 0702: момент применения — только явное число во входе, иначе часы. План —
 * эхо для отчёта, а не настройка: подложный plan.now не должен сдвигать
 * свежесть замка, возраст дня карантина и метки журнала. Null, строка и
 * булево числом не считаются: иначе null молча стал бы эпохой 1970 года.
 */
function momentOf(value) {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const at = Math.trunc(value);
  return Number.isFinite(new Date(at).getTime()) ? at : null;
}

/**
 * День карантина применения — из плана, а не из часов применения.
 *
 * План строит цель по дню collectPlan (план несёт его в plan.day); если
 * applyPlan возьмёт свой день, на границе суток и в тестах с фиксированным
 * временем цель окажется «вне карантина» и все переносы будут отвергнуты.
 * Берётся только календарная дата: подложный plan.day («..», путь) не должен
 * уводить корень дня из sessions-trash. Нет даты — прежнее поведение, день от
 * now; now остаётся только для возраста дня и свежести замка/лога.
 */
function quarantineDayOf(plan, now) {
  const day = text(plan.day);
  return trashDayOf(day) === null ? dayOf(now) : day;
}

/**
 * Исполнение плана: перенос в карантин и удаление просроченных дней.
 *
 * Плану здесь не верят: архивные id перечитываются с диска по plan.home, а
 * поля плана (archivedIds, trash.purge, target, флаги move) остаются для
 * отчёта. Срок хранения карантина, текущая сессия и момент применения — только
 * вход применения (quarantineDays, env.DSH_SESSION_ID и now), поля плана
 * summary.trash.quarantineDays, currentId и now не читаются. День карантина —
 * наоборот, из плана (plan.day — день, по которому построены цели): свои часы
 * дали бы другой день на границе суток и отвергли бы собственные цели; now из
 * входа — только возраст дня и свежесть замка/лога. Перед каждым rename/rm защита пересчитывается из
 * данных: каталог внутри <home>/sessions, имя каталога, перечитанный реестр,
 * повторно прочитанные session.lock и mtime лога, возраст дня от now и имени
 * дня, обход содержимого дня, цель строго внутри sessions-trash/<день>, путь
 * кэша — из home и id. Отказ пишется в журнал; журнал пишется только этим
 * вызовом, то есть при apply.
 *
 * 0741: scope берётся из входа применения (workspace/workspaceKey), иначе из
 * плана. С scope move обязан быть из нашей подпапки sessions/<key> (чужой
 * workspace — отказ foreign-workspace), цель — внутри sessions-trash/<день>/<key>,
 * а чистка удаляет только <день>/<key> (сам день — если опустел).
 *
 * @param input - { plan, env, fs, now, quarantineDays, workspace, workspaceKey }.
 * @returns { moved, purged, journal }: moved — число переносов, purged — имена
 *   очищенных дней (в scoped-режиме — дни, где удалена наша подпапка), journal —
 *   записи журнала.
 */
export function applyPlan(input) {
  const source = isObject(input) ? input : {};
  const plan = isObject(source.plan) ? source.plan : {};
  const api = apiOf(source.fs);
  const now = momentOf(source.now) ?? Date.now();
  const archive = isObject(plan.archive) ? plan.archive : {};
  const trash = isObject(plan.trash) ? plan.trash : {};
  const home = text(plan.home);
  const homeRoot = home ? path.resolve(home) : '';
  const trashDir = path.join(homeRoot || '.', 'sessions-trash');
  const journalFile = path.join(homeRoot || '.', JOURNAL_NAME);
  const inputScope = scopeOf(source);
  const scope = inputScope.key ? inputScope : scopeOf(plan);
  const scopeKey = scope.key;
  /*
   * 0700: срок хранения и текущая сессия — только вход применения. План может
   * быть подделан целиком, поэтому summary.trash.quarantineDays не читается
   * (подложное ≈0 удалило бы свежий день), а currentId берётся только из env
   * (пустое поле плана перенесло бы текущую сессию без замка).
   */
  const env = isObject(source.env) ? source.env : process.env;
  const currentId = text(env.DSH_SESSION_ID);
  const quarantineDays = positiveOf(source.quarantineDays, DEFAULT_QUARANTINE_DAYS);
  const context = {
    now,
    currentId,
    sessionsDir: homeRoot ? path.join(homeRoot, 'sessions') : '',
    archivedIds: homeRoot ? archivedIdsOf(api, homeRoot) : new Set(),
    cacheDir: homeRoot ? path.join(homeRoot, 'storages', 'session_projcache', 'sessions') : '',
    quarantined: { dir: path.resolve(trashDir), day: quarantineDayOf(plan, now) },
    quarantineDays,
    scopeKey,
  };
  const journal = [];
  const purged = [];
  if (!homeRoot) return { moved: 0, purged, journal };
  let moved = 0;
  const moves = Array.isArray(archive.moves) ? archive.moves : [];
  for (const move of moves) {
    if (!isObject(move)) continue;
    const sid = text(move.sid);
    const id = journalIdOf(move, sid);
    const refusal = refusalOf(api, move, context);
    if (refusal) {
      journal.push({ at: isoAt(now), action: 'quarantine-skip', id, reason: refusal });
      continue;
    }
    const workspace = text(move.workspace);
    const from = text(move.dir);
    const target = text(move.target)
      || path.join(context.quarantined.dir, context.quarantined.day, workspace, sid);
    const targetRefusal = targetRefusalOf(target, context.quarantined, scopeKey);
    if (targetRefusal) {
      journal.push({ at: isoAt(now), action: 'quarantine-skip', id, reason: targetRefusal, target });
      continue;
    }
    try {
      api.mkdir(path.dirname(target), { recursive: true });
      api.rename(from, target);
      const cacheFile = context.cacheDir ? path.join(context.cacheDir, id + '.json') : '';
      if (cacheFile && api.exists(cacheFile)) api.rm(cacheFile, { force: true });
      moved += 1;
      journal.push({
        at: isoAt(now),
        action: 'quarantine',
        rule: text(move.rule),
        id,
        workspace,
        bytes: Number(move.size) || 0,
        date: isoAt(Number(move.archivedAtUsed) || 0),
        source: text(move.archivedSource) || 'mtime',
        target,
      });
    } catch (error) {
      journal.push({
        at: isoAt(now),
        action: 'quarantine-error',
        id,
        error: String((error && error.message) || error),
      });
    }
  }
  const days = Array.isArray(trash.purge) ? trash.purge : [];
  for (const day of days) {
    const name = text(day);
    const refusal = purgeRefusalOf(api, context.quarantined.dir, name, context);
    if (refusal) {
      journal.push({ at: isoAt(now), action: 'trash-purge-skip', day: name, reason: refusal });
      continue;
    }
    const dayDir = path.join(context.quarantined.dir, name);
    const target = scopeKey ? path.join(dayDir, scopeKey) : dayDir;
    try {
      api.rm(target, { recursive: true, force: true });
      if (scopeKey && isEmptyDirectory(api, dayDir)) {
        api.rm(dayDir, { recursive: true, force: true });
      }
      purged.push(name);
      journal.push({ at: isoAt(now), action: 'trash-purge', day: name });
    } catch (error) {
      journal.push({
        at: isoAt(now),
        action: 'trash-purge-error',
        day: name,
        error: String((error && error.message) || error),
      });
    }
  }
  if (journal.length > 0) {
    const lines = journal.map((entry) => JSON.stringify(entry) + '\n').join('');
    attempt(() => api.append(journalFile, lines));
  }
  return { moved, purged, journal };
}
