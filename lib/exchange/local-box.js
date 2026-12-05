/**
 * Локальный ящик обмена (задание 0440, этап 3 эпика
 * docs/exchange-refactor-2026-11-29.md, §4.2): ящик внутри корня, свой
 * Message-ID, атомарная запись, курсор и отметки применения в state.
 *
 * Границы: запись не выходит за `<root>/coordination`; абсолютный путь или
 * сегмент «..» в имени каталога — отказ box-error, а не тихая запись в чужое
 * место. Модуль знает только node:fs, node:path и node:crypto. Ошибки — кодами
 * box-error | bad-message | write-failed | read-failed, у каждой есть fix.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const BOX_DIR = 'coordination';
const OUTBOX = 'outbox';
const INBOX = 'inbox';
const STATE = 'state';
const CURSOR_FILE = 'cursor.json';
const APPLIED_FILE = 'applied.json';
/** Версия файлов состояния: растёт, когда меняется смысл полей. */
const VERSION = 1;
/** Предел чтения по умолчанию. */
const DEFAULT_LIMIT = 20;
/** Предел длины имени файла без расширения: длина пути Windows ограничена. */
const MAX_STEM = 120;
/** Символы, запрещённые в имени файла на Windows, и управляющие символы. */
const WINDOWS_BAD = /[<>:"/\\|?*\u0000-\u001F]/gu;
const ISO_MS = /\.\d{3}Z$/u;
const LABEL_BAD = /[^\p{L}\p{N}._-]+/gu;
const EDGE_DASHES = /^-+|-+$/gu;
const EDGE_DOTS = /^\.+|\.+$/gu;
const ID_BAD = /[\s<>]/u;
const DOTDOT = /(^|[\\/])\.\.([\\/]|$)/u;
const FIELD_LINE = /^([A-Za-z][A-Za-z0-9-]*):\s*(.*?)\s*$/u;
const MARKDOWN = /\.md$/iu;
const BOM = /^\uFEFF/u;

/** Строка без хвостовых пробелов или пустая. */
const text = (value) => (typeof value === 'string' ? value.trim() : '');
/** Отказ: код, текст и рецепт. */
const failure = (code, error, fix) => ({ ok: false, code, error, fix });
/** Значение поля шапки одной строкой: перевод строки не подделает соседнее поле. */
const oneLine = (value) => String(value == null ? '' : value).replace(/[\r\n]+/gu, ' ').trim();

/** Читаемый вид произвольного значения — для текста отказа. */
function shown(value) {
  if (value === undefined) return 'ничего';
  if (value === null) return 'null';
  if (typeof value === 'string') return value === '' ? 'пустая строка' : value;
  try { return JSON.stringify(value); } catch { return String(value); }
}

/** Причина ошибки файловой системы одной строкой. */
const reasonOf = (error) => (error && error.message ? error.message : 'ошибка файловой системы');

/** Ошибка с кодом и рецептом: так isApplied сообщает об отказе, оставаясь boolean. */
const coded = (code, error, fix) => Object.assign(new Error(error), { code, fix });

/** Момент времени: Date, разбираемая строка или null (молча «сейчас» не подставляется). */
function moment(value) {
  const parsed = value instanceof Date ? value : (typeof value === 'string' && value.trim() ? new Date(value.trim()) : null);
  return parsed && Number.isFinite(parsed.getTime()) ? parsed : null;
}

/** ISO-UTC без миллисекунд: `2026-11-30T09:00:00Z`. */
const isoUtc = (date) => date.toISOString().replace(ISO_MS, 'Z');

/** Метка воркспейса для Message-ID: буквы, цифры, точка, дефис, подчёркивание. */
const labelOf = (value) => String(value == null ? '' : value).trim().replace(LABEL_BAD, '-').replace(EDGE_DASHES, '');

/** Message-ID без пробелов и угловых скобок или пустая строка. */
function messageIdOf(value) {
  const id = text(value);
  if (!id || id.length > 200 || id === '.' || id === '..') return '';
  return ID_BAD.test(id) ? '' : id;
}

/** Имя файла из Message-ID: запрещённые Windows символы — дефис. */
const stemOf = (messageId) => String(messageId).replace(WINDOWS_BAD, '-').replace(EDGE_DOTS, '').slice(0, MAX_STEM) || 'letter';

/** Вложенность путей, а не строк: '/a/bc' не внутри '/a/b'. */
function inside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Пути ящика этого корня: `<root>/coordination` и четыре каталога.
 * @param root - абсолютный путь воркспейса.
 * @returns {{ dir, outbox, inbox, state }} или null, когда корень не назван.
 */
export function boxPaths(root) {
  const resolved = text(root);
  if (!resolved) return null;
  const dir = path.join(path.resolve(resolved), BOX_DIR);
  return { dir, outbox: path.join(dir, OUTBOX), inbox: path.join(dir, INBOX), state: path.join(dir, STATE) };
}

/** Каталог внутри ящика: только относительное имя; «..» и абсолютный путь — отказ. */
function boxDir(root, candidate, fallback) {
  const paths = boxPaths(root);
  if (!paths) return failure('box-error', 'корень воркспейса не назван: ящик не найти', 'Передайте root — абсолютный путь воркспейса.');
  const value = text(candidate) || fallback;
  if (path.isAbsolute(value) || /^[A-Za-z]:/u.test(value) || DOTDOT.test(value)) {
    return failure('box-error', 'путь «' + value + '» выходит за ящик: абсолютный путь или «..»', 'Имя каталога — относительное, без «..»: outbox, inbox, state.');
  }
  const target = path.resolve(paths.dir, value);
  if (inside(paths.dir, target)) return { ok: true, path: target };
  return failure('box-error', 'путь «' + value + '» выходит за ящик ' + paths.dir, 'Имя каталога — относительное, без «..».');
}

/** Уже выданные в этом процессе id: одинаковая метка времени не даёт повтора. */
const issued = new Set();
let sequence = 0;

/**
 * Message-ID письма: `<ISO-UTC>-<8 hex>@<workspace>`. Восемь hex — отпечаток
 * метки времени, воркспейса, nonce и счётчика: два вызова с одинаковым `at`
 * дают разные id, а выданное множество не даёт вернуть занятый id.
 * @param options - `workspace`, `at`/`now` (момент), `nonce` (добавка).
 */
export function makeMessageId(options = {}) {
  const settings = options && typeof options === 'object' ? options : {};
  const workspace = labelOf(settings.workspace) || 'local';
  const at = moment(settings.at !== undefined ? settings.at : settings.now) || new Date();
  const stamp = isoUtc(at);
  const nonce = text(settings.nonce);
  for (;;) {
    sequence += 1;
    const seed = [stamp, workspace, nonce, String(sequence), crypto.randomBytes(8).toString('hex')].join('|');
    const hash = crypto.createHash('sha256').update(seed).digest('hex').slice(0, 8);
    const id = stamp + '-' + hash + '@' + workspace;
    if (!issued.has(id)) { issued.add(id); return id; }
  }
}

/** Атомарно записать файл: временный файл рядом, fsync, rename; при сбое tmp убран.
 * @returns {{ ok: true } | { ok: false, error }}. */
function writeAtomic(file, content) {
  let handle = null;
  let temporary = '';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    temporary = path.join(path.dirname(file), '.' + path.basename(file) + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp');
    handle = fs.openSync(temporary, 'wx');
    fs.writeSync(handle, content, 0, 'utf8');
    fs.fsyncSync(handle);
    fs.closeSync(handle);
    handle = null;
    fs.renameSync(temporary, file);
    return { ok: true };
  } catch (error) {
    if (handle !== null) { try { fs.closeSync(handle); } catch { /* уже закрыт */ } }
    if (temporary) { try { fs.unlinkSync(temporary); } catch { /* временного нет */ } }
    return { ok: false, error: reasonOf(error) };
  }
}

/** Пары «поле: значение» шапки; тело начинается с первой пустой строки после полей. */
function headerValues(source) {
  const header = {};
  for (const line of String(source || '').split(/\r?\n/u)) {
    const match = FIELD_LINE.exec(line);
    if (!match) {
      if (line.trim() === '' && Object.keys(header).length > 0) break;
      continue;
    }
    if (header[match[1]] === undefined) header[match[1]] = match[2];
    if (Object.keys(header).length > 12) break;
  }
  return header;
}

/** Разбор шапки письма; всё, без чего письмо не письмо, — причина skipped. */
function parseLetter(source) {
  const header = headerValues(source);
  const raw = text(header['Message-ID'] || header['Message-Id'] || '');
  const id = messageIdOf(raw.replace(/^</u, '').replace(/>$/u, ''));
  if (!id) return { ok: false, reason: 'нет Message-ID: шапка битая' };
  const from = text(header.From);
  const to = text(header.To);
  const date = text(header.Date);
  if (!from) return { ok: false, reason: 'нет From: шапка битая' };
  if (!to) return { ok: false, reason: 'нет To: шапка битая' };
  if (!date) return { ok: false, reason: 'нет Date: шапка битая' };
  const at = Date.parse(date);
  if (!Number.isFinite(at)) return { ok: false, reason: 'Date не разбирается: ' + date };
  return {
    ok: true,
    letter: {
      messageId: id, from, to, date, at, thread: text(header.Thread), status: text(header.Status),
      replyTo: text(header['Reply-To']), ref: text(header.Ref),
    },
  };
}

/**
 * Записать письмо в outbox атомарно. Обязательны From и To; Date берётся из
 * письма или из now. Message-ID создаётся, если не передан, и всегда идёт в
 * шапку первым полем; имя файла содержит id без запрещённых Windows символов.
 * @param options - `root`, `message` ({ from, to, thread, status, date, replyTo,
 *   ref, body, messageId, workspace }), `now`, `dir` (по умолчанию outbox).
 * @returns `{ ok: true, messageId, name, path, box }` или отказ с кодом и fix.
 */
export function writeLetter(options = {}) {
  const settings = options && typeof options === 'object' ? options : {};
  const box = boxDir(settings.root, settings.dir, OUTBOX);
  if (!box.ok) return box;
  const message = settings.message && typeof settings.message === 'object' ? settings.message : null;
  if (!message) return failure('bad-message', 'письмо не передано: ожидается объект message с полями from и to', 'Передайте message: { from, to, thread, status, date, replyTo, ref, body }.');
  const from = oneLine(message.from);
  if (!from) return failure('bad-message', 'в письме нет From: адрес отправителя обязателен', 'Заполните message.from — ярлык воркспейса отправителя.');
  const to = oneLine(message.to);
  if (!to) return failure('bad-message', 'в письме нет To: адрес получателя обязателен', 'Заполните message.to — ярлык воркспейса адресата.');
  const stated = message.date !== undefined && message.date !== null && String(message.date).trim() !== '';
  const at = moment(stated ? message.date : settings.now);
  if (!at) return failure('bad-message', 'Date не разбирается: ' + shown(stated ? message.date : settings.now), 'Передайте Date строкой ISO (2026-11-30T09:00:00Z) или объектом Date.');
  const id = text(message.messageId) || makeMessageId({ workspace: text(message.workspace) || from, at });
  if (!messageIdOf(id)) return failure('bad-message', 'Message-ID не годится: ' + shown(id), 'Message-ID — строка без пробелов и угловых скобок.');
  const thread = oneLine(message.thread) || 'exchange';
  const status = oneLine(message.status) || 'letter';
  const head = ['Message-ID: <' + id + '>', 'From: ' + from, 'To: ' + to, 'Date: ' + isoUtc(at),
    'Thread: ' + thread, 'Status: ' + status,
    ...(oneLine(message.replyTo) ? ['Reply-To: ' + oneLine(message.replyTo)] : []),
    ...(oneLine(message.ref) ? ['Ref: ' + oneLine(message.ref)] : []), ''].join('\n');
  const body = message.body === undefined || message.body === null ? '' : String(message.body);
  const name = stemOf(id) + '.md';
  const absolute = path.join(box.path, name);
  const written = writeAtomic(absolute, head + '\n' + body + '\n');
  if (!written.ok) return failure('write-failed', 'письмо не записано: ' + written.error, 'Проверьте права на каталог ящика и повторите: временный файл убран.');
  return { ok: true, messageId: id, name, path: absolute, box: box.path };
}

/** Предел чтения: отсутствие значения — умолчание 20, явный 0 — ноль. */
function limitOf(value) {
  if (value === undefined || value === null) return DEFAULT_LIMIT;
  if (typeof value === 'string' && value.trim() === '') return DEFAULT_LIMIT;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : DEFAULT_LIMIT;
}

/**
 * Письма каталога ящика: только шапки, новые сверху по Date, битая шапка — в
 * skipped с причиной, а не в letters. `dir` по умолчанию inbox; абсолютный
 * путь или «..» отвергаются кодом box-error.
 * @param options - `root`, `dir`, `limit` (по умолчанию 20).
 * @returns `{ ok: true, letters, skipped, total, dir }` или отказ.
 */
export function listLetters(options = {}) {
  const settings = options && typeof options === 'object' ? options : {};
  const box = boxDir(settings.root, settings.dir, INBOX);
  if (!box.ok) return box;
  const limit = limitOf(settings.limit);
  let entries;
  try {
    entries = fs.readdirSync(box.path, { withFileTypes: true });
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: true, letters: [], skipped: [], total: 0, dir: box.path };
    return failure('read-failed', 'каталог ящика не читается: ' + reasonOf(error), 'Проверьте права на ' + box.path + '.');
  }
  const letters = [];
  const skipped = [];
  for (const entry of entries) {
    if (!entry.isFile() || !MARKDOWN.test(entry.name)) continue;
    const absolute = path.join(box.path, entry.name);
    let source;
    try {
      source = fs.readFileSync(absolute, 'utf8');
    } catch (error) {
      skipped.push({ name: entry.name, path: absolute, reason: 'файл не читается: ' + reasonOf(error) });
      continue;
    }
    const parsed = parseLetter(source);
    if (!parsed.ok) { skipped.push({ name: entry.name, path: absolute, reason: parsed.reason }); continue; }
    letters.push({ ...parsed.letter, name: entry.name, path: absolute });
  }
  letters.sort((left, right) => right.at - left.at || left.name.localeCompare(right.name));
  return { ok: true, letters: letters.slice(0, limit), skipped, total: letters.length, dir: box.path };
}

/** Файл состояния этого ящика; отсутствие корня — отказ. */
function stateFile(options, name) {
  const paths = boxPaths(options && options.root);
  if (!paths) return failure('box-error', 'корень воркспейса не назван: каталог состояния не найти', 'Передайте root — абсолютный путь воркспейса.');
  return { ok: true, path: path.join(paths.state, name) };
}

/**
 * Прочитать курсор чтения из `state/cursor.json`: значение переживает
 * перезапуск; нет файла — messageId: null.
 * @returns `{ ok: true, messageId, path }` или отказ read-failed/box-error.
 */
export function readCursor(options = {}) {
  const file = stateFile(options, CURSOR_FILE);
  if (!file.ok) return file;
  let source;
  try {
    source = fs.readFileSync(file.path, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: true, messageId: null, path: file.path };
    return failure('read-failed', 'курсор не читается: ' + reasonOf(error), 'Проверьте права на ' + file.path + '.');
  }
  let data;
  try {
    data = JSON.parse(source.replace(BOM, ''));
  } catch (error) {
    return failure('read-failed', 'курсор не разбирается как JSON: ' + file.path + ' (' + reasonOf(error) + ')', 'Перезапишите ' + file.path + ' через writeCursor: {"version":1,"messageId":"..."}.');
  }
  const id = data && typeof data === 'object' ? text(data.messageId) : text(data);
  return { ok: true, messageId: id || null, path: file.path };
}

/**
 * Записать курсор чтения атомарно: прежнее значение заменяется целым файлом
 * только после fsync во временный файл в том же каталоге.
 * @returns `{ ok: true, messageId, path }` или отказ.
 */
export function writeCursor(options = {}) {
  const settings = options && typeof options === 'object' ? options : {};
  const file = stateFile(settings, CURSOR_FILE);
  if (!file.ok) return file;
  const id = messageIdOf(settings.messageId);
  if (!id) return failure('bad-message', 'Message-ID курсора не годится: ' + shown(settings.messageId), 'Передайте messageId — строку без пробелов и угловых скобок.');
  const at = moment(settings.now) || new Date();
  const content = JSON.stringify({ version: VERSION, messageId: id, updatedAt: isoUtc(at) }, null, 2) + '\n';
  const written = writeAtomic(file.path, content);
  if (!written.ok) return failure('write-failed', 'курсор не записан: ' + written.error, 'Проверьте права на каталог состояния ящика.');
  return { ok: true, messageId: id, path: file.path };
}

/** Прочитать отметки: нет файла — пустой список, битый файл — read-failed. */
function readApplied(file) {
  let source;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: true, entries: [] };
    return failure('read-failed', 'отметки применения не читаются: ' + reasonOf(error), 'Проверьте права на ' + file + '.');
  }
  let data;
  try {
    data = JSON.parse(source.replace(BOM, ''));
  } catch (error) {
    return failure('read-failed', 'отметки применения не разбираются как JSON: ' + file + ' (' + reasonOf(error) + ')', 'Восстановите ' + file + ': {"version":1,"applied":[]}.');
  }
  const rows = data && Array.isArray(data.applied) ? data.applied : [];
  const entries = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const messageId = messageIdOf(row.messageId);
    if (!messageId) continue;
    entries.push({ messageId, by: text(row.by), at: text(row.at) });
  }
  return { ok: true, entries };
}

/**
 * Отмечено ли письмо применённым. Возвращает boolean; битое хранилище или
 * негодный Message-ID — исключение с кодом (bad-message | read-failed |
 * box-error) и fix, чтобы отказ не выглядел как «не применено».
 */
export function isApplied(options = {}) {
  const settings = options && typeof options === 'object' ? options : {};
  const file = stateFile(settings, APPLIED_FILE);
  if (!file.ok) throw coded(file.code, file.error, file.fix);
  const id = messageIdOf(settings.messageId);
  if (!id) throw coded('bad-message', 'Message-ID не годится: ' + shown(settings.messageId), 'Передайте messageId — строку без пробелов и угловых скобок.');
  const read = readApplied(file.path);
  if (!read.ok) throw coded(read.code, read.error, read.fix);
  return read.entries.some((entry) => entry.messageId === id);
}

/**
 * Отметить письмо применённым, идемпотентно: повтор с тем же messageId не
 * пишет файл вовсе, поэтому байты `state/applied.json` не меняются.
 * @param options - `root`, `messageId`, `by` (кто применил), `now`.
 * @returns `{ ok: true, messageId, applied: true, changed, by, at, path }` или отказ.
 */
export function markApplied(options = {}) {
  const settings = options && typeof options === 'object' ? options : {};
  const file = stateFile(settings, APPLIED_FILE);
  if (!file.ok) return file;
  const id = messageIdOf(settings.messageId);
  if (!id) return failure('bad-message', 'Message-ID для отметки не годится: ' + shown(settings.messageId), 'Передайте messageId — строку без пробелов и угловых скобок.');
  const read = readApplied(file.path);
  if (!read.ok) return read;
  const existing = read.entries.find((entry) => entry.messageId === id);
  if (existing) return { ok: true, messageId: id, applied: true, changed: false, by: existing.by, at: existing.at, path: file.path };
  const by = text(settings.by) || 'local';
  const at = moment(settings.now) || new Date();
  read.entries.push({ messageId: id, by, at: isoUtc(at) });
  const content = JSON.stringify({ version: VERSION, applied: read.entries }, null, 2) + '\n';
  const written = writeAtomic(file.path, content);
  if (!written.ok) return failure('write-failed', 'отметка применения не записана: ' + written.error, 'Проверьте права на каталог состояния ящика.');
  return { ok: true, messageId: id, applied: true, changed: true, by, at: isoUtc(at), path: file.path };
}
