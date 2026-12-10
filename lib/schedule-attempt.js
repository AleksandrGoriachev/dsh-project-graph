/**
 * 0623: какая модель идёт в попытке окна расписания — и почему.
 *
 * Одно окно делает две попытки, вторая — на запасной модели (D1 задания 0110).
 * В журнале раньше была только `model`, поэтому замена выглядела как «планировщик
 * взял случайную модель» (письмо workflow--95). Здесь решение и его причина
 * считаются вместе: `scheduleAttemptModelInfo` отдаёт модель, источник и причину,
 * `scheduleAttemptModel` — прежний фасад ради совместимости.
 *
 * Модуль без зависимостей от DSH и Node: чистые решения, годные и планировщику,
 * и панели, и тесту.
 */

/** Модель второй попытки, когда у узла нет своей запасной. */
export const DEFAULT_FALLBACK_MODEL = 'glm-5.3-flash';

/**
 * Модель последней надежды — на случай, когда запасная совпала с моделью узла.
 *
 * Повторять ту же модель бессмысленно: она уже доказала, что не отвечает.
 */
const ULTIMATE_FALLBACK_MODEL = 'deepseek-v4.1-flash';

/** Источник модели попытки: объявление узла, запасная или последняя надежда. */
const SOURCE_NODE = 'node';
const SOURCE_FALLBACK = 'fallback';
const SOURCE_ULTIMATE = 'ultimate';

/**
 * Модель попытки, её источник и причина выбора.
 *
 * Попытка 1 — объявленная модель узла (источник `node`). Начиная со второй —
 * `fallbackModel` узла (источник `fallback`, причина называет объявленную модель)
 * или `DEFAULT_FALLBACK_MODEL` (причина — константа). Если выбор совпал с моделью
 * узла, он заменяется на `ULTIMATE_FALLBACK_MODEL` (источник `ultimate`): ретрай
 * на той же мёртвой модели бессмысленен.
 *
 * @param node - declaration of the node ({ model, fallbackModel? }).
 * @param attempt - 1-based number of the attempt inside one window.
 * @returns {{model: string, source: 'node'|'fallback'|'ultimate', reason: string}}.
 */
export function scheduleAttemptModelInfo(node, attempt) {
  const declaration = node && typeof node === 'object' ? node : {};
  const base = typeof declaration.model === 'string' ? declaration.model.trim() : '';
  const number = Number.isFinite(attempt) ? Math.trunc(attempt) : 1;
  if (number <= 1) return { model: base, source: SOURCE_NODE, reason: 'модель узла' };
  const declared = typeof declaration.fallbackModel === 'string' ? declaration.fallbackModel.trim() : '';
  const fallback = declared || DEFAULT_FALLBACK_MODEL;
  if (base && fallback === base) {
    return { model: ULTIMATE_FALLBACK_MODEL, source: SOURCE_ULTIMATE, reason: 'fallback совпал с моделью узла: ' + base };
  }
  return {
    model: fallback,
    source: SOURCE_FALLBACK,
    reason: declared ? 'объявленный fallbackModel: ' + declared : 'DEFAULT_FALLBACK_MODEL',
  };
}

/**
 * Какой моделью идёт попытка окна.
 *
 * Прежнее имя и прежнее поведение: только модель, без источника. Решение принимает
 * `scheduleAttemptModelInfo`, чтобы фасад и журнал не разошлись.
 *
 * @param node - declaration of the node ({ model, fallbackModel? }).
 * @param attempt - 1-based number of the attempt inside one window.
 * @returns the model id this attempt must use.
 */
export function scheduleAttemptModel(node, attempt) {
  return scheduleAttemptModelInfo(node, attempt).model;
}
