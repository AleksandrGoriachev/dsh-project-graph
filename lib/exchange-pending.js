import fs from 'node:fs';
import path from 'node:path';
import { storeDir } from './runs.js';
import { markExchangeSeen } from './obligations.js';
import { prunePendingRead } from './pending-read-prune.js';

/**
 * Память «вручено, но ещё не обработано» (задание 0314).
 *
 * Вручение и прочтение — разные события (0280). Ответ (Status: answer) теперь
 * доставляется адресату как информация для обработки, но «прочитано» ставится не
 * в момент вручения, а после того, как сессия адресата завершила ход с письмом
 * (session/event turn/end в lib/index.js). Здесь лежат письма, ждущие этого
 * момента: { version: 1, entries: [{ session, root, letter, sha256, at }] }.
 * Отметку ставит markPendingRead через markExchangeSeen (lib/obligations.js) —
 * посегментно, только по своим записям.
 */
export const PENDING_READ_VERSION = 1;
/** Запись старше этого возраста отмечается ближайшим тиком (fallback без turn/end). */
export const PENDING_READ_TTL_MS = 30 * 60 * 1000;
/**
 * Окно ожидания эскалации (задание 0341).
 *
 * Столько письмо «вручено, но не обработано» ждёт хода адресата; по истечении
 * окна сторож подаёт answer повторно. По умолчанию равно PENDING_READ_TTL_MS:
 * прежний TTL был молчаливым закрытием, теперь то же время — повод напомнить.
 */
export const PENDING_READ_ESCALATION_WINDOW_MS = PENDING_READ_TTL_MS;
/**
 * Предел повторных подач одного письма (задание 0341).
 *
 * Число конечно: после предела письмо закрывается прежним TTL-fallback как
 * прочитанное. Эскалация не создаёт бесконечного напоминания.
 */
export const PENDING_READ_ESCALATION_MAX = 2;

/** Файл памяти «вручено, но не обработано» для runtime (хранилище прогонов). */
export function pendingReadPath(runtime) {
  return path.join(storeDir(runtime), 'exchange-pending-read.json');
}

/** Одна запись pending-read в проверенном виде; мусорная строка не ломает чтение. */
function pendingReadEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const session = typeof entry.session === 'string' ? entry.session.trim() : '';
  const letter = typeof entry.letter === 'string' ? entry.letter.trim() : '';
  if (!session || !letter) return null;
  return {
    session,
    root: typeof entry.root === 'string' ? entry.root.trim() : '',
    letter,
    sha256: typeof entry.sha256 === 'string' ? entry.sha256.trim() : '',
    at: typeof entry.at === 'string' ? entry.at : '',
    /* 0341: сколько повторных подач уже состоялось; отсутствие поля — ноль. */
    attempts: Number.isFinite(Number(entry.attempts)) && Number(entry.attempts) > 0
      ? Math.trunc(Number(entry.attempts))
      : 0,
    /*
     * 0343: окно повтора после НЕУДАЧНОЙ отправки (ISO). Поле добавлено, формат
     * записи не менялся: старые записи читаются как «окна повтора нет».
     */
    retryAt: typeof entry.retryAt === 'string' ? entry.retryAt : '',
    /* 0486: автоотметка разрешена только presence/node; legacy — авто. */
    auto: entry.auto === false ? false : true,
  };
}

/** 0343: ключ записи pending-read — сессия и абсолютный путь письма. */
export function pendingReadKey(entry) {
  const session = String(entry && entry.session ? entry.session : '');
  const letter = String(entry && entry.letter ? entry.letter : '');
  return session + '\u0000' + path.resolve(letter);
}

/**
 * Записи памяти «вручено, но не обработано»; битый или чужой файл — пустой список.
 *
 * @returns {Array<{session: string, root: string, letter: string, sha256: string, at: string}>}
 */
export function readPendingRead(runtime) {
  try {
    const parsed = JSON.parse(fs.readFileSync(pendingReadPath(runtime), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Number(parsed.version) !== PENDING_READ_VERSION) return [];
    const rows = Array.isArray(parsed.entries) ? parsed.entries : [];
    const entries = [];
    for (const row of rows) {
      const entry = pendingReadEntry(row);
      if (entry) entries.push(entry);
    }
    return entries;
  } catch {
    return [];
  }
}

/** Атомарная запись памяти: временный сосед и rename. Сбой не бросает — вручение уже было. */
export function writePendingRead(runtime, entries) {
  const file = pendingReadPath(runtime);
  const temporary = file + '.' + String(process.pid) + '-' + Math.random().toString(36).slice(2, 10) + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify({ version: PENDING_READ_VERSION, entries }, null, 1) + '\n', 'utf8');
    fs.renameSync(temporary, file);
    return true;
  } catch {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      /* the failure is reported to the caller */
    }
    return false;
  }
}
export function markPendingRead({ runtime, sessionId, now } = {}) {
  const id = String(sessionId == null ? '' : sessionId).trim();
  if (!runtime) return { ok: false, error: 'нужен runtime панели' };
  if (!id) return { ok: false, error: 'нужен id сессии' };
  try {
    const entries = readPendingRead(runtime);
    const own = entries.filter((entry) => entry.session === id && entry.auto !== false);
    const marked = new Set();
    for (const entry of own) {
      let result = null;
      try {
        /* paths принимает абсолютный путь; root нужен для разрешения относительного. */
        result = markExchangeSeen({ root: entry.root, paths: [entry.letter] });
      } catch {
        result = null;
      }
      if (result && Number(result.marked) > 0) marked.add(entry);
    }
    const remaining = entries.filter((entry) => !marked.has(entry));
    const pruned = prunePendingRead({
      entries: remaining,
      now,
      exists: (letter) => { try { return fs.statSync(letter).isFile(); } catch { return false; } },
    });
    const prunedCount = pruned.removed.length;
    if (prunedCount > 0) {
      if (!writePendingRead(runtime, pruned.kept)) {
        return { ok: false, session: id, marked: marked.size, written: false, pruned: prunedCount, error: 'не удалось записать exchange-pending-read.json' };
      }
      return { ok: true, session: id, marked: marked.size, written: true, pruned: prunedCount };
    }
    if (marked.size === 0) return { ok: true, session: id, marked: 0, written: false, pruned: 0 };
    if (!writePendingRead(runtime, remaining)) {
      return { ok: false, session: id, marked: marked.size, written: false, pruned: 0, error: 'не удалось записать exchange-pending-read.json' };
    }
    return { ok: true, session: id, marked: marked.size, written: true, pruned: 0 };
  } catch (error) {
    return { ok: false, error: error && error.message ? error.message : String(error) };
  }
}
