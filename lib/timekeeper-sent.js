/**
 * 0594: устойчивый след отправленного таймкипера.
 *
 * «Уже отправлено» не должно жить только в экземпляре планировщика: новый
 * экземпляр (перезапуск приложения, переарминг, догоняющий путь 0562) читает
 * `<хранилище>/timekeeper-sent.json` — `{version: 1, keys: {"<key>": atISO}}` —
 * и не повторяет start одного окна.
 *
 * Ключ — noticeKey активации (root|node|provider|model|activationAt|phase).
 * Запись в собственный журнал таймкипера помечается тем же ключом с суффиксом
 * '\u0000journal': факт попытки помнится, но не съедает доставку в живую
 * сессию (0446/0579 — журнальная попытка повышается до письма).
 *
 * Запись атомарная (временный файл + rename); битый и нечитаемый файл — пустой
 * след с причиной (`ok:false`), а не бросок: ошибка файла не роняет тик.
 */
import fs from 'node:fs';
import path from 'node:path';

export const SENT_FILE = 'timekeeper-sent.json';
export const SENT_VERSION = 1;
/* След живёт трое суток: окно не длиннее периода, а период ищется на неделю. */
export const SENT_TTL_MS = 3 * 24 * 60 * 60 * 1000;
/* Суффикс журнального канала: своей записью не занимает ключ отправки. */
export const JOURNAL_SUFFIX = '\u0000journal';

const errorText = (error) => (error && typeof error.message === 'string' && error.message ? error.message : String(error));
const warn = (message) => { try { console.warn('[dsh-project-graph] ' + message); } catch { /* предупреждение не бросает */ } };

/** Файл следа в каталоге хранилища (storeDir корня). */
export const sentFile = (dir) => path.join(dir, SENT_FILE);

/** Момент в миллисекундах: Date, число или ISO-строка; иначе null. */
const momentOf = (value) => {
  const raw = value instanceof Date ? value.getTime() : (typeof value === 'number' ? value : Date.parse(String(value)));
  return Number.isFinite(raw) ? raw : null;
};

/** Сбой файла: предупреждение и отказ с причиной, а не бросок. */
const refused = (reason, file) => {
  warn(reason + (file ? ': ' + file : ''));
  return { ok: false, keys: {}, reason };
};

/** Каталог хранилища из аргумента: пустая строка — следа нет. */
const dirOf = (dir) => (typeof dir === 'string' ? dir.trim() : '');

/** След отправленного хранилища: `{ok, keys, reason?}`; битый файл — пусто. */
export function readSent(dir) {
  const base = dirOf(dir);
  if (!base) return refused('не указан каталог хранилища: след отправленного недоступен');
  const file = sentFile(base);
  let text;
  try { text = fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: true, keys: {} };
    return refused('след отправленного не читается: ' + errorText(error));
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch { return refused('файл следа повреждён: JSON не читается', file); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== SENT_VERSION) {
    return refused('файл следа не читается: версия ' + String(parsed && parsed.version) + ' не поддерживается', file);
  }
  const source = parsed.keys && typeof parsed.keys === 'object' && !Array.isArray(parsed.keys) ? parsed.keys : {};
  const keys = {};
  for (const [key, value] of Object.entries(source)) {
    const at = momentOf(value);
    if (typeof key !== 'string' || !key || at === null) continue;
    keys[key] = new Date(at).toISOString();
  }
  return { ok: true, keys };
}

/** Перезапись следа атомарно: временный файл и rename; занятая цель — прямая запись. */
function writeSent(dir, keys) {
  const file = sentFile(dir);
  const body = JSON.stringify({ version: SENT_VERSION, keys }, null, 1) + '\n';
  const temporary = file + '.' + String(process.pid) + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, body, 'utf8');
    fs.renameSync(temporary, file);
    return { ok: true, file, keys };
  } catch {
    /* Переименование может отказать на занятой цели: остаётся прямая запись. */
    try { fs.rmSync(temporary, { force: true }); } catch { /* временный файл — мусор */ }
    try { fs.writeFileSync(file, body, 'utf8'); return { ok: true, file, keys }; } catch (direct) {
      const reason = 'след отправленного не записан: ' + errorText(direct);
      warn(reason);
      return { ok: false, reason, keys };
    }
  }
}

/** Помечен ли ключ как отправленный. */
export function hasSent(dir, key) {
  const name = typeof key === 'string' ? key : '';
  if (!name) return false;
  return Object.hasOwn(readSent(dir).keys, name);
}

/** Запомнить отправку ключа; повтор обновляет момент. */
export function markSent(dir, key, at) {
  const base = dirOf(dir);
  const name = typeof key === 'string' ? key : '';
  if (!base) return { ok: false, reason: 'не указан каталог хранилища' };
  if (!name) return { ok: false, reason: 'не указан ключ отправленного' };
  /* Битый файл не мешает запомнить новое: след начинается заново. */
  const current = readSent(base).keys;
  const stamp = new Date(momentOf(at) ?? Date.now()).toISOString();
  return writeSent(base, { ...current, [name]: stamp });
}

/** Убрать записи старше ttlMs (по умолчанию трое суток): `{ok, pruned, keys}`. */
export function pruneSent(dir, options = {}) {
  const base = dirOf(dir);
  if (!base) return { ok: false, pruned: 0, keys: {}, reason: 'не указан каталог хранилища' };
  const current = readSent(base);
  const ttl = Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : SENT_TTL_MS;
  const cutoff = (momentOf(options.now) ?? Date.now()) - ttl;
  const keys = {};
  let pruned = 0;
  for (const [key, iso] of Object.entries(current.keys)) {
    const at = momentOf(iso);
    if (at === null || at < cutoff) { pruned += 1; continue; }
    keys[key] = iso;
  }
  if (pruned === 0) return { ok: current.ok, pruned: 0, keys: current.keys, ...(current.reason ? { reason: current.reason } : {}) };
  const written = writeSent(base, keys);
  return written.ok ? { ok: true, pruned, keys } : { ok: false, pruned: 0, keys: current.keys, reason: written.reason };
}
