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

/**
 * Id служебных сессий спавна, записанные в run-записях этого корня.
 *
 * Правило корня то же, что у runChildIds (lib/live.js): запись без root
 * допускается (старые журналы не всегда его писали), чужой корень ничего не
 * доказывает и игнорируется. Не-массив, битые записи и пустые/нестроковые id
 * дают пустой Set — функция не бросает.
 *
 * @param runs - run-записи (listRuns), любом порядке.
 * @param root - корень проекта, для которого берутся id.
 * @returns {Set<string>} непустые serviceSessionId своего корня.
 */
export function serviceSessionIds(runs, root) {
  const ids = new Set();
  if (!Array.isArray(runs)) return ids;
  const base = normalizePath(root);
  for (const record of runs) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) continue;
    const id = typeof record.serviceSessionId === 'string' ? record.serviceSessionId.trim() : '';
    if (!id) continue;
    const recordRoot = normalizePath(record.root);
    /* Чужой корень — не доказательство; запись без root допускается. */
    if (recordRoot && base && recordRoot !== base) continue;
    ids.add(id);
  }
  return ids;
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
