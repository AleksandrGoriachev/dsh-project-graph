/**
 * 0547: архивные сессии хоста — адресатом не выбираются.
 *
 * Сервис `workspaceRegistry` отдаёт `archivedSessionIds`; службы может не быть,
 * тогда архив пуст и поведение прежнее. Модуль ничего не пишет и не бросает.
 */
import { addressIdOf, isValidAddressId } from './session-address.js';

/** Set из массива/Set/undefined; чужие значения не превращаются в адресата. */
export function toArchivedSet(value) {
  if (value instanceof Set) return new Set([...value].map((id) => String(id || '').trim()).filter(Boolean));
  if (Array.isArray(value)) return new Set(value.map((id) => String(id || '').trim()).filter(Boolean));
  return new Set();
}

/** Первый кандидат (строка или объект с sessionId), которого нет в архиве; иначе null. */
export function firstNonArchived(list, archived) {
  const set = toArchivedSet(archived);
  for (const item of Array.isArray(list) ? list : []) {
    const id = item && typeof item === 'object'
      ? addressIdOf(item)
      : (isValidAddressId(item) ? item : '');
    if (id && !set.has(id)) return item;
  }
  return null;
}

/** Id архивных сессий или пустой массив: отсутствие службы — не ошибка. */
export function readArchivedSessions(ctx) {
  try {
    const registry = ctx && typeof ctx.get === 'function' ? ctx.get('workspaceRegistry') : null;
    if (!registry) return [];
    const value = typeof registry.archivedSessionIds === 'function'
      ? registry.archivedSessionIds()
      : registry.archivedSessionIds;
    return [...toArchivedSet(value)];
  } catch {
    return [];
  }
}
