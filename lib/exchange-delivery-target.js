/**
 * 0486: чистое правило адресата обмена и права автоотметки «прочитано».
 *
 * Приоритет: presence живой сессии адресата → живая сессия узла (binding) →
 * шина (fallback). Автоматически отмечать прочитанным можно только вручение
 * собственной сессии presence/node; письмо, ушедшее на шину, остаётся
 * непрочитанным до явной отметки.
 */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * @param presenceSession - сессия из свежего presence адресата.
 * @param nodeSessions - живые сессии узла (binding), в порядке предпочтения.
 * @param fallbackSession - сессия шины / последний резерв.
 * @returns {{ session: string, kind: 'presence'|'node'|'bus', reason: string }}.
 */
export function chooseDeliveryTarget({ presenceSession, nodeSessions, fallbackSession } = {}) {
  const presence = text(presenceSession);
  if (presence) return { session: presence, kind: 'presence', reason: 'presence-session' };
  const nodes = (Array.isArray(nodeSessions) ? nodeSessions : [])
    .map((item) => text(item)).filter(Boolean);
  if (nodes.length > 0) return { session: nodes[0], kind: 'node', reason: 'node-session' };
  const fallback = text(fallbackSession);
  if (fallback) return { session: fallback, kind: 'bus', reason: 'bus-fallback' };
  return { session: '', kind: 'bus', reason: 'no-session' };
}

/** Автоотметка прочтения: только собственная сессия узла. */
export function mayAutoMarkRead({ kind } = {}) {
  return kind === 'presence' || kind === 'node';
}

/** Итог вручения: доставлено и можно ли отмечать автоматически. */
export function deliveryVerdict({ delivered, kind } = {}) {
  const ok = Boolean(delivered);
  return { ok, autoRead: ok && mayAutoMarkRead({ kind }) };
}
