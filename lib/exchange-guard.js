import { readSessionCwd } from './exchange-labels.js';
import { isInsideRoot } from './live.js';

/**
 * Щит доставки обмена (задание 0738): сессия получает письмо только в своём
 * воркспейсе. cwd берётся из кэша сессий хоста; неизвестный cwd — не приговор,
 * прежнее поведение (иначе синтетические тесты и холодный кэш ломались бы).
 */

/** cwd сессии из кэша хоста; пустая строка, если его ещё нет или он не читается. */
export function sessionCwdOf(sessionId, options = {}) {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!id) return '';
  try {
    const cwd = readSessionCwd(id, options || {});
    return typeof cwd === 'string' ? cwd.trim() : '';
  } catch {
    return '';
  }
}

/**
 * Чужая ли сессия для корня адресата.
 * cwd известен и вне root → foreign:true; внутри → false;
 * неизвестен или root пуст → known:false/foreign:false (прежнее поведение).
 */
export function foreignSession(sessionId, root, options = {}) {
  const base = typeof root === 'string' ? root.trim() : '';
  const cwd = sessionCwdOf(sessionId, options);
  const known = Boolean(cwd);
  if (!base || !known) return { foreign: false, known, cwd };
  return { foreign: !isInsideRoot(cwd, base), known: true, cwd };
}

/** Разделить id сессий на своих (kept) и чужих (dropped, с cwd для журнала). */
export function filterSessionsByRoot(ids, root, options = {}) {
  const kept = [];
  const dropped = [];
  const list = Array.isArray(ids) ? ids : [];
  for (const id of list) {
    const verdict = foreignSession(id, root, options);
    if (!verdict.foreign) {
      kept.push(id);
      continue;
    }
    dropped.push({ session: String(id), cwd: verdict.cwd, root: String(root || '') });
  }
  return { kept, dropped };
}
