/**
 * 0579: очередь недоставленных уведомлений таймкипера.
 *
 * Невручённое уведомление не исчезает: оно пишется в
 * `<хранилище>/timekeeper-pending.json` ({version:1, entries:[{key, phase, text,
 * at, queuedAt, attempts}]}, key — noticeKey активации) и досылается на следующих
 * тиках, в том числе когда текущая фаза уже idle. Запись атомарная; битый файл
 * читается как пустая очередь с причиной (`ok:false`), а не роняет тик.
 * Доставка — инъекция `deliver`, поэтому модуль проверяется без графа.
 */
import fs from 'node:fs';
import path from 'node:path';
import { storeDir } from './store.js';

export const PENDING_FILE = 'timekeeper-pending.json';
export const PENDING_VERSION = 1;
export const PENDING_TTL_MS = 24 * 60 * 60 * 1000;

const errorText = (error) => (error && typeof error.message === 'string' && error.message ? error.message : String(error));
const warn = (message) => { try { console.warn('[dsh-project-graph] ' + message); } catch { /* предупреждение не бросает */ } };

/** Файл очереди одного корня: рядом с логом таймкипера и прогонами. */
export const pendingFile = (root) => path.join(storeDir(root), PENDING_FILE);

/** Момент в миллисекундах: Date, число или ISO-строка; иначе null. */
const momentOf = (value) => {
  const raw = value instanceof Date ? value.getTime() : (typeof value === 'number' ? value : Date.parse(String(value)));
  return Number.isFinite(raw) ? raw : null;
};

/** Запись очереди в каноническом виде; без key запись бессмысленна. */
const normalizeEntry = (entry) => {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) || typeof entry.key !== 'string' || !entry.key) return null;
  return {
    key: entry.key, phase: typeof entry.phase === 'string' ? entry.phase : '',
    text: entry.text === undefined || entry.text === null ? '' : String(entry.text),
    at: new Date(momentOf(entry.at) ?? Date.now()).toISOString(), queuedAt: new Date(momentOf(entry.queuedAt) ?? Date.now()).toISOString(),
    attempts: Number.isFinite(entry.attempts) && entry.attempts > 0 ? Math.floor(entry.attempts) : 0,
  };
};

/** Сбой файла: предупреждение и отказ с причиной, а не бросок. */
const refused = (reason, file) => {
  warn(reason + (file ? ': ' + file : ''));
  return { ok: false, reason, entries: [] };
};

/** Очередь корня: `{ok, entries, reason?}`; битый файл — пустая очередь и `ok:false`. */
export function readPending(input = {}) {
  const root = typeof input.root === 'string' ? input.root.trim() : '';
  if (!root) return refused('не указан корень проекта: очередь недоступна');
  const file = pendingFile(root);
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch (error) {
    if (error && error.code === 'ENOENT') return { ok: true, entries: [] };
    return refused('очередь недоставленных не читается: ' + errorText(error));
  }
  let parsed; try { parsed = JSON.parse(text); } catch { return refused('файл очереди повреждён: JSON не читается', file); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) || parsed.version !== PENDING_VERSION) {
    return refused('файл очереди не читается: версия ' + String(parsed && parsed.version) + ' не поддерживается', file);
  }
  return { ok: true, entries: (Array.isArray(parsed.entries) ? parsed.entries : []).map(normalizeEntry).filter(Boolean) };
}

/** Перезапись очереди атомарно: временный файл и rename; занятая цель — прямая запись. */
function writePending(root, entries) {
  const file = pendingFile(root);
  const body = JSON.stringify({ version: PENDING_VERSION, entries }, null, 1) + '\n';
  const temporary = file + '.' + String(process.pid) + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, body, 'utf8');
    fs.renameSync(temporary, file);
    return { ok: true, file };
  } catch {
    /* Переименование может отказать на занятой цели: остаётся прямая запись. */
    try { fs.rmSync(temporary, { force: true }); } catch { /* временный файл — мусор */ }
    try { fs.writeFileSync(file, body, 'utf8'); return { ok: true, file }; } catch (direct) {
      const reason = 'очередь недоставленных не записана: ' + errorText(direct); warn(reason);
      return { ok: false, reason };
    }
  }
}

/** Поставить уведомление в очередь; тот же key второй раз запись не плодит. */
export function enqueuePending(input = {}) {
  const root = typeof input.root === 'string' ? input.root.trim() : '';
  const entry = normalizeEntry(input.entry);
  if (!root) return { ok: false, added: false, reason: 'не указан корень проекта', entries: [] };
  if (!entry) return { ok: false, added: false, reason: 'у записи очереди нет key', entries: [] };
  const current = readPending({ root });
  if (current.entries.some((item) => item.key === entry.key)) return { ok: true, added: false, entries: current.entries };
  const entries = [...current.entries, entry];
  const written = writePending(root, entries);
  return written.ok ? { ok: true, added: true, entries } : { ok: false, added: false, reason: written.reason, entries: current.entries };
}

/** Убрать уведомление из очереди по key: доставлено или уже не нужно. */
export function removePending(input = {}) {
  const root = typeof input.root === 'string' ? input.root.trim() : '';
  if (!root) return { ok: false, removed: false, reason: 'не указан корень проекта', entries: [] };
  const current = readPending({ root });
  const key = typeof input.key === 'string' ? input.key : '';
  if (!key) return { ok: true, removed: false, entries: current.entries };
  const entries = current.entries.filter((item) => item.key !== key);
  if (entries.length === current.entries.length) return { ok: true, removed: false, entries };
  const written = writePending(root, entries);
  return written.ok ? { ok: true, removed: true, entries } : { ok: false, removed: false, reason: written.reason, entries: current.entries };
}

/** Отсечка возраста: now − ttlMs (по умолчанию сутки). */
const cutoffOf = (input) => (momentOf(input.now) ?? Date.now()) - (Number.isFinite(input.ttlMs) && input.ttlMs > 0 ? input.ttlMs : PENDING_TTL_MS);

/** Разделить очередь на свежие и просроченные; возраст — queuedAt, иначе at. */
function splitByAge(entries, cutoff) {
  const kept = []; let pruned = 0;
  for (const entry of entries) {
    const age = momentOf(entry.queuedAt) ?? momentOf(entry.at);
    if (age !== null && age < cutoff) pruned += 1; else kept.push(entry);
  }
  return { kept, pruned };
}

/** Убрать записи старше ttlMs: `{ok, pruned, entries, reason?}`. */
export function prunePending(input = {}) {
  const root = typeof input.root === 'string' ? input.root.trim() : '';
  if (!root) return { ok: false, pruned: 0, reason: 'не указан корень проекта', entries: [] };
  const current = readPending({ root });
  const { kept, pruned } = splitByAge(current.entries, cutoffOf(input));
  if (pruned === 0) return { ok: current.ok, pruned: 0, entries: current.entries, ...(current.reason ? { reason: current.reason } : {}) };
  const written = writePending(root, kept);
  return written.ok ? { ok: true, pruned, entries: kept } : { ok: false, pruned: 0, reason: written.reason, entries: current.entries };
}

/**
 * Пройти очередь и вручить каждое уведомление: `deliver(entry)` истинен при
 * успехе. Успех — запись удаляется; отказ (false, пусто, бросок) — остаётся с
 * attempts+1; записи старше ttlMs удаляются без доставки. Возвращает
 * `{delivered, failed, pruned, entries}` — очередь после прохода.
 */
export async function flushPending(input = {}) {
  const root = typeof input.root === 'string' ? input.root.trim() : '';
  if (!root) {
    warn('очередь недоставленных: не указан корень проекта — проход пропущен');
    return { delivered: 0, failed: 0, pruned: 0, entries: [] };
  }
  const current = readPending({ root });
  const deliver = typeof input.deliver === 'function' ? input.deliver : null;
  if (!deliver) return { delivered: 0, failed: 0, pruned: 0, entries: current.entries };
  const { kept, pruned } = splitByAge(current.entries, cutoffOf(input));
  const entries = []; let delivered = 0; let failed = 0;
  for (const entry of kept) {
    let ok = false;
    try { const result = await deliver(entry); ok = result === true || Boolean(result && typeof result === 'object' && result.ok === true); }
    catch (error) { warn('очередь недоставленных: вручение «' + entry.phase + '» не удалось: ' + errorText(error)); }
    if (ok) delivered += 1;
    else { failed += 1; entries.push({ ...entry, attempts: entry.attempts + 1 }); }
  }
  if (delivered + failed + pruned > 0) writePending(root, entries);
  return { delivered, failed, pruned, entries };
}
