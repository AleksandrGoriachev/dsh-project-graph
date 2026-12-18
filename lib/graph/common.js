/**
 * Общие помощники графа и чтения монитора (задание 0424).
 *
 * Вынесены из lib/graph.js механически: одно написание isPlainObject, text и
 * note для графа и монитора, чтобы проверки поля не расходились с графом.
 */

export function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** An error or a warning: a stable code for tests, a sentence for people. */
export function note(code, message, extra = {}) {
  return { code, message, ...extra };
}
