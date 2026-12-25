/**
 * 0740: строгая адресация сессий.
 *
 * Живой handle отдаёт `.session` объектом. Прежняя формула
 * `String(agent.sessionId || agent.session || agent.id)` превращала его в
 * «[object Object]» у всех агентов сразу, и адресатом становился первый
 * попавшийся. Здесь id извлекается только строкой (lib/exchange-ack.js) и
 * допускается к адресации, только если он валиден; принадлежность корню
 * доказывается cwd, журналом активности корня или presence.
 */
import { sessionIdOf } from './exchange-ack.js';
import { isInsideRoot } from './live.js';

/** Валиден ли session-id как адрес: строка без пути и мусора. */
export function isValidAddressId(value) {
  if (typeof value !== 'string') return false;
  const id = value.trim();
  if (!id || id !== value || id === '[object Object]') return false;
  return !/[\s/\\]/u.test(id);
}

/** Строгий id агента: только валидное значение, иначе пустая строка. */
export function addressIdOf(agent) {
  const id = sessionIdOf(agent);
  return isValidAddressId(id) ? id : '';
}

/** Есть ли id в журнале активности (Map/Set/объект); без исключений. */
function activityHas(activity, id) {
  if (!activity) return false;
  if (typeof activity.has === 'function') return activity.has(id);
  return typeof activity === 'object' && Object.hasOwn(activity, id);
}

/**
 * Принадлежит ли агент корню.
 *
 * cwd известен — обязан лежать внутри корня; cwd нет — принадлежность
 * доказывает журнал активности корня (id есть среди его сессий) или presence.
 */
export function belongsToRoot(agent, root, options = {}) {
  const id = addressIdOf(agent);
  if (!isValidAddressId(id)) return false;
  const cwd = agent && typeof agent.cwd === 'string' ? agent.cwd.trim() : '';
  if (cwd) return isInsideRoot(cwd, root);
  if (activityHas(options && options.activity, id)) return true;
  return Boolean(options && options.presenceOk === true);
}

/** Причина отказа адресации или пустая строка: текст для лога. */
export function refuseReason(agent, root, options = {}) {
  const id = addressIdOf(agent);
  if (!isValidAddressId(id)) return 'нет валидного session-id адресата';
  if (belongsToRoot(agent, root, options)) return '';
  const cwd = agent && typeof agent.cwd === 'string' ? agent.cwd.trim() : '';
  return cwd ? 'сессия вне корня: cwd ' + cwd : 'принадлежность сессии корню не подтверждена';
}
