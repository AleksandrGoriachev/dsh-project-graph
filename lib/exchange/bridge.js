/**
 * Мост обмена: отправка, чтение входящих и квитанция (задание 0438, этап 2
 * эпика docs/exchange-refactor-2026-11-29.md, §4.1 и §4.3).
 *
 * Под workspace-write агент не может писать файл в общую папку, поэтому запись
 * переносится в плагин: агент зовёт инструмент, плагин пишет письмо и читает
 * входящие. Отсюда правило модуля: ни один путь записи не выходит за корень
 * проекта или за объявленный ящик (structure/graph.json → folders[].box);
 * без объявления работает прежний каталог <root>/coordination. Шапку письма
 * читает parseHeader, тела не отдаются; отправка идёт существующим
 * writeExchangeMessage. Сети и часов в решении нет (время можно передать
 * через now), про HTTP модуль не знает — маршруты в lib/api/exchange-routes.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import { isInsidePath, resolveBoxes } from '../boxes.js';
import { isoWithOffset, parseHeader, writeExchangeMessage } from '../exchange.js';
import { readStructure } from '../load.js';
import { exchangeSelfLabel, markExchangeSeen, readDeclaredStructure } from '../obligations.js';

/** Предел чтения по умолчанию. */
const DEFAULT_LIMIT = 20;
/** Ветка моста по умолчанию: умолчание самого писателя (critic-report) не меняем. */
const DEFAULT_THREAD = 'exchange';
/** Прежний каталог обмена внутри корня: работает, когда папки не объявлены. */
const LEGACY_BOX = 'coordination';

/** Строка без хвостовых пробелов или пустая. */
const textOf = (value) => (typeof value === 'string' ? value.trim() : '');
/** Отказ моста: код, текст и рецепт. */
const refusal = (code, error, fix) => ({ ok: false, code, error, fix });

/** Момент записи: Date, разбираемая строка или текущий момент. */
function instantOf(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = new Date(value.trim());
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  return new Date();
}
/** Поле шапки, которого нет в parseHeader: Subject нужен подписи письма. */
function headerField(text, name) {
  const match = new RegExp('^' + name + ':\\s*(.+?)\\s*$', 'imu').exec(String(text || ''));
  return match ? match[1].trim() : '';
}
/** Ветка — имя, а не путь: разделители и «..» не уводят запись из ящика. */
function threadName(value) {
  const text = textOf(value);
  if (!text || text === '.' || text === '..') return '';
  return path.isAbsolute(text) || /[\\/]/u.test(text) ? '' : text;
}
/** Имя для файла: метка участника не должна нести путь. */
function fileLabel(value, fallback) {
  return textOf(value).replace(/[\\/:*?"<>|]+/gu, '-').replace(/^-+|-+$/gu, '') || fallback;
}
/**
 * Предел чтения: неотрицательное целое, иначе умолчание. Отсутствие значения
 * (undefined/null/пустая строка) — это не «ноль»: Number(null) и Number('')
 * дают 0, поэтому их проверяем ДО приведения, иначе панель без limit получала
 * пустой ящик. Ноль отдаётся только явным «0».
 */
function limitOf(value) {
  if (value === undefined || value === null) return DEFAULT_LIMIT;
  if (typeof value === 'string' && value.trim() === '') return DEFAULT_LIMIT;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? Math.floor(number) : DEFAULT_LIMIT;
}

/** Все *.md под каталогом рекурсивно; нечитаемый каталог — пустой список. */
function messageFiles(dir) {
  const found = [];
  const walk = (current, depth) => {
    let entries;
    try { entries = fs.readdirSync(current, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) { if (depth < 4) walk(full, depth + 1); continue; }
      if (entry.isFile() && /\.md$/iu.test(entry.name)) found.push(full);
    }
  };
  walk(dir, 0);
  return found.sort((left, right) => left.localeCompare(right));
}

/** Объявленные папки и разрешённые ящики: две существующие читалки структуры. */
function declaredBoxes(root) {
  const declared = readDeclaredStructure({ root });
  if (!declared.ok) return { ok: false, folders: [], boxes: [], problems: [], error: declared };
  const resolved = resolveBoxes({ root, folders: declared.folders });
  const boxes = [];
  for (const box of Array.isArray(resolved.boxes) ? resolved.boxes : []) {
    if (!box || box.status !== 'ok' || !box.path) continue;
    const folder = declared.folders.find((item) => item && item.id === box.folderId) || null;
    boxes.push({ folder, path: path.resolve(box.path) });
  }
  return { ok: true, folders: declared.folders, boxes, problems: resolved.problems || [], error: null };
}

/** Ящик моста: первый объявленный, иначе прежний каталог внутри корня. */
function bridgeBox(root) {
  const declared = declaredBoxes(root);
  const legacy = { folder: null, path: path.join(root, LEGACY_BOX) };
  if (declared.boxes.length > 0) return { ...declared, chosen: declared.boxes[0], legacy: false };
  if (!declared.ok || declared.folders.length === 0) return { ...declared, chosen: legacy, legacy: true };
  const problem = declared.problems.find((item) => item && item.message) || null;
  return {
    ...declared,
    chosen: null,
    legacy: false,
    refusal: refusal('box-error',
      'ни один объявленный ящик обмена не разрешён: ' + (problem ? problem.message : 'structure/graph.json → folders[].box'),
      'Исправьте объявление ящика в структуре: box.path относительный, box.root workspace|shared. Письмо не записано.'),
  };
}

/** Карта «ярлык → корень»: карта вызывающего сильнее объявленных путей папки. */
function addressBook(extra, folders) {
  const map = {};
  const add = (label, target) => {
    const name = textOf(label);
    const value = textOf(target);
    if (name && value && !Object.prototype.hasOwnProperty.call(map, name)) map[name] = value;
  };
  for (const [label, target] of Object.entries(extra && typeof extra === 'object' ? extra : {})) add(label, target);
  for (const folder of Array.isArray(folders) ? folders : []) {
    for (const [label, target] of Object.entries(folder && folder.paths ? folder.paths : {})) add(label, target);
    for (const participant of Array.isArray(folder && folder.participants) ? folder.participants : []) {
      if (path.isAbsolute(participant)) add(path.basename(participant), participant);
    }
  }
  return map;
}

/** Первая ветка объявления папки: умолчание обмена берётся из структуры. */
function firstDeclaredThread(root, folderId) {
  let read;
  try { read = readStructure(root, 'structure'); } catch { return ''; }
  if (!read || read.exists !== true) return '';
  const folders = [];
  for (const file of Array.isArray(read.files) ? read.files : []) {
    try {
      const document = JSON.parse(file.text);
      if (document && Array.isArray(document.folders)) folders.push(...document.folders);
    } catch { /* не фрагмент структуры */ }
  }
  const own = folderId ? folders.find((folder) => folder && folder.id === folderId) : null;
  const chosen = own || folders.find((folder) => folder && folder.exchange) || folders[0] || null;
  const threads = chosen && chosen.exchange && Array.isArray(chosen.exchange.threads) ? chosen.exchange.threads : [];
  return threads.map(threadName).find(Boolean) || '';
}

/** Дописать поле шапки, которого писатель не пишет (Reply-To); тело не трогается. */
function addHeaderField(absolute, name, value) {
  const safe = String(value == null ? '' : value).replace(/[\r\n]+/gu, ' ').trim();
  const lines = fs.readFileSync(absolute, 'utf8').split('\n');
  let blank = lines.findIndex((line) => line.trim() === '');
  if (blank < 0) blank = lines.length;
  const head = lines.slice(0, blank);
  if (head.some((line) => new RegExp('^' + name + ':', 'iu').test(line))) return;
  const status = head.findIndex((line) => /^Status:/iu.test(line));
  head.splice(status >= 0 ? status + 1 : head.length, 0, name + ': ' + safe);
  fs.writeFileSync(absolute, head.concat(lines.slice(blank)).join('\n'), 'utf8');
}

/**
 * Отправить письмо в ящик обмена этого проекта. Адресата разрешает тот же
 * резолвер, что у писателя; неизвестный — отказ с подсказкой ближайших
 * ярлыков, пустой — no-addressee. Ветка по умолчанию — первая ветка
 * объявления папки, иначе exchange (умолчание писателя critic-report не
 * меняется).
 *
 * @returns {{ ok: true, path, addressee, status, thread, box } | { ok: false, code, error, fix }}
 */
export function sendLetter(options = {}) {
  const root = textOf(options && options.root);
  if (!root) return refusal('no-root', 'корень проекта не назван: письмо некуда писать',
    'Передайте root — абсолютный путь проекта из списка панели.');
  const resolvedRoot = path.resolve(root);
  if (!fs.existsSync(resolvedRoot) || !fs.statSync(resolvedRoot).isDirectory()) {
    return refusal('no-root', 'корень проекта не найден: ' + resolvedRoot,
      'Проверьте путь в roots: папка проекта должна существовать.');
  }
  const to = textOf(options.to);
  if (!to) return refusal('no-addressee', 'адресат не назван: письмо с пустым To не пишется',
    'Передайте to — ярлык участника (например, «critic») или абсолютный путь его корня.');
  const bridge = bridgeBox(resolvedRoot);
  if (bridge.refusal) return bridge.refusal;
  const box = bridge.chosen;
  const requestedThread = options.thread === undefined || options.thread === null ? '' : textOf(options.thread);
  if (requestedThread && !threadName(requestedThread)) {
    return refusal('bad-thread', 'ветка «' + requestedThread + '» — не имя: письмо не записано',
      'Передайте thread без разделителей пути: имя ветки, а не каталог.');
  }
  const thread = threadName(requestedThread)
    || firstDeclaredThread(resolvedRoot, box.folder ? box.folder.id : '')
    || DEFAULT_THREAD;
  const status = textOf(options.status) || 'report';
  const body = typeof options.body === 'string' ? options.body : (options.body == null ? '' : String(options.body));
  try {
    fs.mkdirSync(box.path, { recursive: true });
  } catch (error) {
    return refusal('write-failed', 'ящик обмена не создаётся: ' + (error && error.message ? error.message : 'ошибка'),
      'Проверьте права на каталог ящика: письмо пишет плагин, а не агент.');
  }
  let written;
  try {
    written = writeExchangeMessage(resolvedRoot, {
      paths: [box.path], to, status, thread,
      subject: textOf(options.subject), body,
      participants: addressBook(options.participants, bridge.folders),
      at: instantOf(options.now),
      timeZone: textOf(options.timeZone) || undefined,
    });
  } catch (error) {
    if (error && error.code === 'addressee-unresolved') {
      return {
        ...refusal('addressee-unresolved', error.message,
          'Передайте ярлык из карты участников папки или абсолютный путь корня адресата: письмо с выдуманным адресом не пишется.'),
        suggestions: Array.isArray(error.suggestions) ? error.suggestions.slice(0, 3) : [],
        addressee: error.addressee || null,
      };
    }
    return refusal('write-failed', 'письмо не записано: ' + (error && error.message ? error.message : 'ошибка'),
      'Проверьте права на каталог ящика и повторите.');
  }
  const replyTo = textOf(options.replyTo);
  if (replyTo) {
    try {
      addHeaderField(written.absolute, 'Reply-To', replyTo);
    } catch (error) {
      return refusal('write-failed', 'письмо записано, но Reply-To не дописан: '
        + (error && error.message ? error.message : 'ошибка'),
        'Проверьте права на файл письма: адрес ответа обязателен для заявки.');
    }
  }
  return { ok: true, path: written.absolute, addressee: written.addressee, status, thread, box: box.path };
}

/**
 * Входящие этого воркспейса: только шапки, порядок по дате убыванием.
 * «Входящее» — письмо, в To которого есть наша метка; тела не отдаются,
 * битый или нечитаемый файл — skipped, а не письмо.
 *
 * @returns {{ ok: true, letters, skipped, error } | { ok: false, code, error, fix }}
 */
export function readInbox(options = {}) {
  const root = textOf(options && options.root);
  if (!root) return refusal('no-root', 'корень проекта не назван: нечего читать',
    'Передайте root — абсолютный путь проекта из списка панели.');
  const resolvedRoot = path.resolve(root);
  const declared = declaredBoxes(resolvedRoot);
  if (declared.folders.length > 0 && declared.boxes.length === 0) {
    const problem = declared.problems.find((item) => item && item.message) || null;
    return refusal('box-error',
      'ни один объявленный ящик обмена не разрешён: ' + (problem ? problem.message : 'structure/graph.json → folders[].box'),
      'Исправьте объявление ящика в структуре, иначе входящие читать не из чего.');
  }
  const boxes = declared.boxes.length > 0
    ? declared.boxes
    : [{ folder: null, path: path.join(resolvedRoot, LEGACY_BOX) }];
  const wanted = textOf(options.me);
  const limit = limitOf(options.limit);
  const rows = [];
  let skipped = 0;
  for (const box of boxes) {
    const me = (wanted || exchangeSelfLabel({ root: resolvedRoot, folder: box.folder || {} })
      || path.basename(resolvedRoot)).toLowerCase();
    for (const file of messageFiles(box.path)) {
      let text;
      try { text = fs.readFileSync(file, 'utf8'); } catch { skipped += 1; continue; }
      const parsed = parseHeader(text);
      if (!parsed) { skipped += 1; continue; }
      const tokens = String(parsed.to).split(/[,;]/u).map((part) => part.trim().toLowerCase()).filter(Boolean);
      if (!tokens.includes(me)) continue;
      rows.push({
        at: parsed.at, path: file, from: parsed.from, to: parsed.to, date: parsed.date,
        status: parsed.status, subject: headerField(text, 'Subject'),
        thread: parsed.thread, replyTo: parsed.replyTo, ref: parsed.ref,
      });
    }
  }
  rows.sort((left, right) => right.at - left.at || left.path.localeCompare(right.path));
  return { ok: true, letters: rows.slice(0, limit).map(({ at, ...letter }) => letter), skipped, error: null };
}

/**
 * Квитанция: ack со Reply-To на исходное плюс отметка «прочитано».
 * Пишет в тот же ящик и ветку, где лежит исходное, чтобы счётчик внимания
 * закрыл заявку тем же правилом, что и обычный ответ. Путь вне объявленного
 * ящика — отказ not-a-letter: в чужой каталог мост не пишет.
 *
 * @returns {{ ok: true, path, replyTo, thread, marked } | { ok: false, code, error, fix }}
 */
export function ackLetter(options = {}) {
  const root = textOf(options && options.root);
  if (!root) return refusal('no-root', 'корень проекта не назван: квитанции некуда писать',
    'Передайте root — абсолютный путь проекта из списка панели.');
  const resolvedRoot = path.resolve(root);
  const target = textOf(options.path);
  if (!target) return refusal('not-a-letter', 'путь письма не назван',
    'Передайте path входящего письма — из ответа readInbox (letters[].path).');
  const bridge = bridgeBox(resolvedRoot);
  if (bridge.refusal) return bridge.refusal;
  const boxes = bridge.boxes.length > 0 ? bridge.boxes : [bridge.chosen].filter(Boolean);
  const found = locateLetter(resolvedRoot, boxes, target);
  if (!found) {
    return refusal('not-a-letter', 'письмо не найдено в объявленном ящике: ' + target,
      'Квитируется только письмо из объявленного ящика обмена (structure/graph.json → folders[].box); путь вне ящика не письмо.');
  }
  let text;
  try { text = fs.readFileSync(found.absolute, 'utf8'); } catch (error) {
    return refusal('not-a-letter', 'письмо не читается: ' + (error && error.message ? error.message : 'ошибка'),
      'Проверьте права на файл письма.');
  }
  const parsed = parseHeader(text);
  if (!parsed) {
    return refusal('not-a-letter', 'в файле нет шапки From/To/Date — это не письмо',
      'Квитанция ссылается на автора и ветку письма: у файла должна быть шапка обмена.');
  }
  const by = textOf(options.by) || exchangeSelfLabel({ root: resolvedRoot, folder: found.folder || {} })
    || path.basename(resolvedRoot);
  const replyTo = path.relative(found.box.path, found.absolute).split(path.sep).join('/');
  const thread = threadName(parsed.thread) || threadName(path.basename(path.dirname(found.absolute))) || DEFAULT_THREAD;
  const note = typeof options.note === 'string' && options.note.trim() ? options.note.trim() : 'принято: письмо прочитано';
  const at = instantOf(options.now);
  const timeZone = textOf(options.timeZone) || undefined;
  const dir = path.join(found.box.path, 'threads', thread);
  const stamp = isoWithOffset(at, timeZone).split(':').join('-');
  const label = fileLabel(by, 'me');
  try { fs.mkdirSync(dir, { recursive: true }); } catch (error) {
    return refusal('write-failed', 'ветка квитанции не создаётся: ' + (error && error.message ? error.message : 'ошибка'),
      'Проверьте права на каталог ящика: квитанцию пишет плагин, а не агент.');
  }
  let counter = 1;
  let absolute = path.join(dir, stamp + '--' + label + '--ack.md');
  while (fs.existsSync(absolute)) {
    counter += 1;
    absolute = path.join(dir, stamp + '--' + label + '--ack-' + counter + '.md');
  }
  const letter = [
    'Format: dsh-exchange/1', 'From: ' + by, 'To: ' + parsed.from,
    'Date: ' + isoWithOffset(at, timeZone), 'Thread: ' + thread, 'Status: ack',
    'Reply-To: ' + replyTo,
    'Subject: Re: ' + (headerField(text, 'Subject') || path.basename(found.absolute)),
    '', note, '',
  ].join('\n');
  try { fs.writeFileSync(absolute, letter, 'utf8'); } catch (error) {
    return refusal('write-failed', 'квитанция не записана: ' + (error && error.message ? error.message : 'ошибка'),
      'Проверьте права на каталог ящика и повторите.');
  }
  try {
    const result = markExchangeSeen({ root: resolvedRoot, path: found.absolute });
    const marked = Number.isFinite(Number(result && result.marked)) ? Number(result.marked) : 0;
    return { ok: true, path: absolute, replyTo, thread, marked };
  } catch (error) {
    return {
      ...refusal('mark-failed', 'квитанция записана (' + absolute + '), но исходное письмо не отмечено: '
        + (error && error.message ? error.message : 'ошибка'),
      'Проверьте права на хранилище прочтения (DSH_PROJECT_GRAPH_STORE) и отметьте письмо ещё раз.'),
      path: absolute,
    };
  }
}

/** Файл письма по пути: абсолютному или от корня проекта/ящика; он обязан лежать внутри ящика. */
function locateLetter(root, boxes, value) {
  const candidates = [];
  if (path.isAbsolute(value)) {
    candidates.push(path.resolve(value));
  } else {
    candidates.push(path.resolve(root, value));
    for (const box of boxes) if (box && box.path) candidates.push(path.resolve(box.path, value));
  }
  for (const candidate of candidates) {
    let stat = null;
    try { stat = fs.statSync(candidate); } catch { stat = null; }
    if (!stat || !stat.isFile()) continue;
    for (const box of boxes) {
      if (box && box.path && isInsidePath(box.path, candidate)) {
        return { absolute: candidate, box, folder: box.folder || null };
      }
    }
  }
  return null;
}
