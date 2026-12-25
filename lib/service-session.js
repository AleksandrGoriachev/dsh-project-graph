/**
 * 0762: служебные сессии спавна — привязка к Workspace DSH и их id.
 *
 * P1 инцидента Ungrouped (21–22.12.2026): служебная сессия-родитель, созданная
 * низкоуровневым ctx.agents.create в чужом для вызывающего корне, сама к
 * Workspace не привязана и после первого inbox-события всплывает в Ungrouped.
 * Привязка — штатным API DSH: workspaceRegistry.resolveByPath(cwd) →
 * workspace.attachSession(sessionId). Сбой привязки только предупреждает:
 * запуск уже принят и отменять его нельзя.
 *
 * Второй экспорт — serviceSessionIds: run-записи этого корня называют id
 * созданных нами служебных сессий, чтобы live.js не выбирал их координатором
 * и не приписывал к атрибуции.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { listRuns, noteRun } from './runs.js';
import { addressIdOf } from './session-address.js';

/**
 * Нормализация пути для сравнения корней — та же, что normalizePath в
 * lib/live.js (и тот же приём, что в runChildIds): один разделитель, без
 * хвостовых слэшей, нижний регистр. Локальная копия, чтобы не заводить цикл
 * импортов live.js ↔ service-session.js.
 */
function normalizePath(value) {
  return String(value === undefined || value === null ? '' : value)
    .trim()
    .replace(/\\/gu, '/')
    .replace(/\/{2,}/gu, '/')
    .replace(/\/+$/u, '')
    .toLowerCase();
}

/*
 * 0764: legacy-записи (sessionSource:'created' без serviceSessionId) хранят
 * только childId. Заголовок журнала ребёнка называет служебную сессию в
 * parentSession; журнал ищется в sessionsDir (по умолчанию ~/.dsh/sessions).
 */
const JOURNAL_PREFIX_BYTES = 64 * 1024;
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];
const LEGACY_CACHE_LIMIT = 4096;
const legacyParentCache = new Map();

function defaultSessionsDir() {
  return path.join(os.homedir(), '.dsh', 'sessions');
}

function safeChildId(value) {
  return typeof value === 'string' && value !== '' && value !== '.' && value !== '..'
    && !/[\\/\u0000]/u.test(value);
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
}

/** Префикс журнала: заголовок сессии лежит в первых байдах. */
function readJournalPrefix(file) {
  let handle;
  try {
    handle = fs.openSync(file, 'r');
    const size = Math.min(JOURNAL_PREFIX_BYTES, fs.fstatSync(handle).size || 0);
    if (!size) return null;
    const buffer = Buffer.alloc(size);
    const read = fs.readSync(handle, buffer, 0, size, 0);
    return buffer.subarray(0, read);
  } catch {
    return null;
  } finally {
    if (handle !== undefined) {
      try {
        fs.closeSync(handle);
      } catch {
        /* буфер уже прочитан; сбой close не должен его прятать */
      }
    }
  }
}

/** parentSession из заголовка type:'session'; пусто без zstd/файла/битых данных. */
function parentFromHeader(file) {
  if (typeof zlib.zstdDecompressSync !== 'function') return '';
  const buffer = readJournalPrefix(file);
  if (!buffer) return '';
  const offsets = [];
  for (let index = 0; index + 3 < buffer.length; index += 1) {
    if (buffer[index] === ZSTD_MAGIC[0] && buffer[index + 1] === ZSTD_MAGIC[1]
      && buffer[index + 2] === ZSTD_MAGIC[2] && buffer[index + 3] === ZSTD_MAGIC[3]) {
      offsets.push(index);
    }
  }
  for (let index = 0; index < offsets.length; index += 1) {
    const start = offsets[index];
    const next = index + 1 < offsets.length ? offsets[index + 1] : buffer.length;
    let text;
    for (const stop of next < buffer.length ? [next, buffer.length] : [buffer.length]) {
      try {
        text = zlib.zstdDecompressSync(buffer.subarray(start, stop)).toString('utf8');
        break;
      } catch {
        text = undefined;
      }
    }
    if (text === undefined) continue;
    for (const line of text.split('\n')) {
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        continue;
      }
      if (!record || typeof record !== 'object' || record.type !== 'session') continue;
      const parent = typeof record.parentSession === 'string' ? record.parentSession.trim() : '';
      if (parent) return parent;
    }
  }
  return '';
}

/** Журнал ребёнка: <sessionsDir>/<ключ>/<childId>/session.v4.jsonl.zstd. */
function journalFileFor(sessionsDir, childId) {
  const direct = path.join(sessionsDir, childId, 'session.v4.jsonl.zstd');
  if (isFile(direct)) return direct;
  let entries;
  try {
    entries = fs.readdirSync(sessionsDir, { withFileTypes: true });
  } catch {
    return '';
  }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const file = path.join(sessionsDir, entry.name, childId, 'session.v4.jsonl.zstd');
    if (isFile(file)) return file;
  }
  return '';
}

/** Кэш по sessionsDir+childId: пустой ответ тоже кэшируется. */
function legacyParentOfJournal(childId, sessionsDir) {
  if (!safeChildId(childId)) return '';
  const dir = typeof sessionsDir === 'string' && sessionsDir.trim()
    ? sessionsDir.trim()
    : defaultSessionsDir();
  const key = dir + '\u0000' + childId;
  if (legacyParentCache.has(key)) return legacyParentCache.get(key);
  const file = journalFileFor(dir, childId);
  const parent = file ? parentFromHeader(file) : '';
  if (legacyParentCache.size >= LEGACY_CACHE_LIMIT) {
    legacyParentCache.delete(legacyParentCache.keys().next().value);
  }
  legacyParentCache.set(key, parent);
  return parent;
}

/** Общий сбор id и legacy-записей с найденным parent (для persist в serviceIdsFor). */
function collectServiceIds(runs, root, options = {}) {
  const ids = new Set();
  const legacy = [];
  if (!Array.isArray(runs)) return { ids, legacy };
  const opts = options && typeof options === 'object' ? options : {};
  const sessionsDir = typeof opts.sessionsDir === 'string' && opts.sessionsDir.trim()
    ? opts.sessionsDir.trim()
    : defaultSessionsDir();
  const custom = typeof opts.legacyParentOf === 'function' ? opts.legacyParentOf : null;
  const base = normalizePath(root);
  for (const record of runs) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
    const recordRoot = normalizePath(record.root);
    /* Чужой корень — не доказательство; запись без root допускается. */
    if (recordRoot && base && recordRoot !== base) continue;
    const direct = typeof record.serviceSessionId === 'string' ? record.serviceSessionId.trim() : '';
    if (direct) {
      ids.add(direct);
      continue;
    }
    if (record.sessionSource !== 'created') continue;
    const childId = typeof record.childId === 'string' ? record.childId.trim() : '';
    if (!childId) continue;
    let parent = '';
    try {
      parent = custom ? custom(childId) : legacyParentOfJournal(childId, sessionsDir);
    } catch {
      parent = '';
    }
    parent = typeof parent === 'string' ? parent.trim() : '';
    if (!parent) continue;
    ids.add(parent);
    legacy.push({ record, parent });
  }
  return { ids, legacy };
}

/**
 * Id служебных сессий спавна, записанные в run-записях этого корня.
 *
 * Правило корня то же, что у runChildIds (lib/live.js): запись без root
 * допускается (старые журналы не всегда его писали), чужой корень ничего не
 * доказывает и игнорируется. Не-массив, битые записи и пустые/нестроковые id
 * дают пустой Set — функция не бросает.
 *
 * 0764: legacy-запись sessionSource:'created' с childId без serviceSessionId
 * восстанавливает id из parentSession заголовка журнала ребёнка (options.sessionsDir,
 * options.legacyParentOf); чужой корень и битые данные игнорируются.
 *
 * @param runs - run-записи (listRuns), любом порядке.
 * @param root - корень проекта, для которого берутся id.
 * @param options - { sessionsDir?, legacyParentOf? }.
 * @returns {Set<string>} непустые serviceSessionId своего корня.
 */
export function serviceSessionIds(runs, root, options = {}) {
  return collectServiceIds(runs, root, options).ids;
}

/**
 * 0764: id служебных сессий корня для потребителей выбора адресата.
 *
 * Берёт options.runs или listRuns(runtime, root); при наличии runtime и
 * options.persist !== false дописывает найденный legacy-parent в run-запись
 * через noteRun (один раз; ошибки стора не роняют выбор).
 */
export function serviceIdsFor(runtime, root, options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  let runs;
  if (Array.isArray(opts.runs)) {
    runs = opts.runs;
  } else if (runtime) {
    try {
      runs = listRuns(runtime, root);
    } catch {
      runs = [];
    }
  } else {
    runs = [];
  }
  let collected;
  try {
    collected = collectServiceIds(runs, root, opts);
  } catch {
    collected = { ids: new Set(), legacy: [] };
  }
  if (runtime && opts.persist !== false) {
    for (const item of collected.legacy) {
      try {
        noteRun(runtime, { ...item.record, serviceSessionId: item.parent });
      } catch {
        /* сбой стора не должен ронять выбор адресата */
      }
    }
  }
  return collected.ids;
}

/** Set id из Set/массива; пустые значения игнорируются. */
function idSetOf(value) {
  const set = new Set();
  const list = value instanceof Set ? value : (Array.isArray(value) ? value : []);
  for (const id of list) {
    if (typeof id === 'string' && id.trim()) set.add(id.trim());
  }
  return set;
}

/** 0764: агенты, чей addressIdOf не входит в serviceIds (Set/массив). */
export function excludeServiceAgents(agents, serviceIds) {
  const list = Array.isArray(agents) ? agents : [];
  const ids = idSetOf(serviceIds);
  if (ids.size === 0) return list.slice();
  return list.filter((agent) => !ids.has(addressIdOf(agent)));
}

/** 0764: presence, указывающий на служебную сессию, не адресат (null). */
export function withoutServicePresence(serviceIds, presence) {
  if (!presence || typeof presence !== 'object') return null;
  const ids = idSetOf(serviceIds);
  const id = typeof presence.sessionId === 'string'
    ? presence.sessionId.trim()
    : String(presence.sessionId === undefined || presence.sessionId === null ? '' : presence.sessionId);
  return id && ids.has(id) ? null : presence;
}

/** Текст причины отказа службы: строка, а не «[object Object]». */
function reasonOf(error) {
  if (!error) return 'причина не передана';
  if (typeof error === 'string') return error;
  return error.message ? String(error.message) : String(error);
}

/**
 * Предупреждение о непривязанной служебной сессии: id, cwd и причина.
 *
 * warn по умолчанию — console.warn с меткой плагина; сбой самого warn не
 * должен ронять запуск. Возвращает честный отказ { attached: false, reason }.
 */
function refusal(warn, sessionId, cwd, reason) {
  const message = '[dsh-project-graph] служебная сессия ' + (sessionId || '(без id)')
    + ' в ' + (cwd || '(cwd не указан)') + ' не привязана к Workspace: ' + reason;
  try {
    if (typeof warn === 'function') warn(message);
    else console.warn(message);
  } catch {
    /* журнал не должен отменять уже принятый запуск */
  }
  return { attached: false, reason };
}

/**
 * Привязать созданную служебную сессию к Workspace её корня.
 *
 * runtime.getWorkspaceRegistry() → registry.resolveByPath(cwd) →
 * workspace.attachSession(sessionId). Функция async и НИКОГДА не бросает:
 * нет хука/реестра/Workspace/метода или любое исключение — warn(message) с id,
 * cwd и причиной и { attached: false, reason }; успех — { attached: true }.
 *
 * @param runtime - рантайм плагина с getWorkspaceRegistry (может отсутствовать).
 * @param sessionId - id созданной служебной сессии.
 * @param cwd - корень узла (cwd, по которому ищется Workspace).
 * @param warn - необязательный приёмник предупреждения; по умолчанию console.warn.
 * @returns {Promise<{attached: boolean, reason?: string}>}
 */
export async function attachCreatedSession(runtime, sessionId, cwd, warn) {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  const where = typeof cwd === 'string' ? cwd : '';
  const fail = (reason) => refusal(warn, id, where, reason);
  if (!id) return fail('пустой id сессии');
  if (!runtime || typeof runtime.getWorkspaceRegistry !== 'function') {
    return fail('у runtime нет службы getWorkspaceRegistry');
  }
  let registry;
  try {
    registry = await runtime.getWorkspaceRegistry();
  } catch (error) {
    return fail('getWorkspaceRegistry упал: ' + reasonOf(error));
  }
  if (!registry || typeof registry.resolveByPath !== 'function') {
    return fail('реестр Workspace недоступен (нет resolveByPath)');
  }
  let workspace;
  try {
    workspace = await registry.resolveByPath(where);
  } catch (error) {
    return fail('resolveByPath упал: ' + reasonOf(error));
  }
  if (!workspace) return fail('Workspace для ' + (where || '(cwd не указан)') + ' не найден');
  if (typeof workspace.attachSession !== 'function') {
    return fail('у Workspace нет метода attachSession');
  }
  try {
    await workspace.attachSession(id);
  } catch (error) {
    return fail('attachSession упал: ' + reasonOf(error));
  }
  return { attached: true };
}
