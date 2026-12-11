/**
 * 0491: срок жизни записей «вручено шине, не прочитано».
 *
 * Чистая функция: auto:false записи убираются по TTL или если письмо исчезло;
 * auto:true не удаляются никогда (их закрывает отметка прочтения). Вход не
 * мутируется, битые записи не бросают.
 */
export const DEFAULT_PENDING_READ_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function timeOf(value, fallback) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime();
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

/**
 * @param entries - записи pending-read.
 * @param now - момент проверки (Date/ms).
 * @param ttlMs - срок жизни auto:false (по умолчанию 7 суток).
 * @param exists - проверка существования письма.
 * @returns {{ kept: Array, removed: Array, reasons: {ttl: number, missing: number} }}.
 */
export function prunePendingRead({ entries, now, ttlMs = DEFAULT_PENDING_READ_TTL_MS, exists } = {}) {
  const rows = Array.isArray(entries) ? entries : [];
  const moment = timeOf(now, Date.now());
  const ttl = timeOf(ttlMs, DEFAULT_PENDING_READ_TTL_MS);
  const kept = [];
  const removed = [];
  const reasons = { ttl: 0, missing: 0 };
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      /* Битая запись не повод бросать: оставляем как есть. */
      kept.push(row);
      continue;
    }
    if (row.auto !== false) {
      kept.push(row);
      continue;
    }
    const letter = typeof row.letter === 'string' ? row.letter.trim() : '';
    let missing = false;
    if (letter && typeof exists === 'function') {
      try {
        missing = exists(letter) === false;
      } catch {
        missing = false;
      }
    }
    if (missing) {
      reasons.missing += 1;
      removed.push({ ...row, reason: 'missing' });
      continue;
    }
    const at = Date.parse(String(row.at || ''));
    if (Number.isFinite(at) && at < moment - ttl) {
      reasons.ttl += 1;
      removed.push({ ...row, reason: 'ttl' });
      continue;
    }
    kept.push(row);
  }
  return { kept, removed, reasons };
}
