/** Префикс предупреждений обмена: один на все замыкания сторожа. */
export const EXCHANGE_LOG_PREFIX = '[dsh-project-graph] ';

/**
 * Построитель warn обмена. Ошибка логгера не выходит наружу: логирование
 * никогда не должно ломать пробуждение или тик. Нет логгера — no-op.
 */
export function makeExchangeWarn(logger) {
  return (message) => {
    try {
      if (logger && typeof logger.warn === 'function') {
        logger.warn(EXCHANGE_LOG_PREFIX + message);
      }
    } catch {
      /* logging must never break the exchange */
    }
  };
}
