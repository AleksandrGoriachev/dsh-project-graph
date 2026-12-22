import { readSessionCwd } from './exchange-labels.js';

/**
 * 0758: что запись узнала о рабочем каталоге после успешной доставки в живой handle.
 *
 * Поле handle.cwd — уже факт; если его нет (DSH 0.3.0 отдаёт handle без cwd),
 * берём тот же факт из кэша сессии через readSessionCwd, что и остальные ветки.
 * Кэша нет — cwd пуст, запись остаётся partial, ничего не выдумываем.
 *
 * @returns {{ cwd: string, source: string, kind: string }}
 */
export function handleDeliveryFacts(handle, sessionId, presenceSession, options) {
  const given = handle && typeof handle.cwd === 'string' && handle.cwd.trim() ? handle.cwd.trim() : '';
  const actual = given || readSessionCwd(sessionId, options) || '';
  return {
    cwd: actual,
    source: actual ? 'session' : '',
    kind: String(sessionId) === presenceSession ? 'presence' : 'node',
  };
}

/** 0758: partial-запись называет причину; done новых сообщений не получает. */
export function partialMessage(cwdSource) {
  return cwdSource === 'session' || cwdSource === 'queued'
    ? {}
    : { message: 'доставлено; cwd-факт сессии не записан — состояние partial' };
}
