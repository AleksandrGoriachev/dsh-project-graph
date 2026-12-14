/**
 * Единый словарь статусов обмена (задание 0432, этап 1 эпика
 * docs/exchange-refactor-2026-11-29.md, §5.2 и §8).
 *
 * Одно слово — одно значение, один словарь на всех читателей. До этого модуля
 * три читателя держали три перечня «входящего»: счётчик внимания
 * (lib/obligations.js) считал заявками request|question; сторож
 * (lib/exchange-watch.js) считал долгом всё, кроме answer|ack|agreed|rejected|
 * declined|unknown; сканер (tools/check-exchange.mjs) считал входящими
 * request|question. Теперь перечни объявлены ЗДЕСЬ, а читатели берут их отсюда.
 * Поведение для объявленных статусов не изменилось: перечни дословно повторяют
 * сегодняшние значения трёх читателей, новых статусов словарь не вводит.
 *
 * Словарь различает ДВА вопроса, и это не дубль перечней:
 *   - создаёт ли письмо ДОЛГ чтения — isDebt/isReaction (DEBT_STATUSES и
 *     REACTION_STATUSES);
 *   - требует ли письмо ХОДА, то есть является ли оно заявкой, —
 *     INCOMING_STATUSES (его спрашивают счётчик внимания и сканер базы).
 * Долг шире заявки: report/proposal/invitation/info будят адресата, но ответа по
 * Reply-To не требуют, поэтому заявкой не считаются.
 *
 * Неизвестный статус и пустое значение — долг (isDebt), но не реакция и не
 * закрытие: молчание о письме неотличимо от потери. Одно исключение остаётся у
 * сторожа и записано в его контракте 0081 c1: письмо БЕЗ статуса не будит
 * (shouldWake('') === false), хотя словарь называет пустое значение долгом;
 * сторож отдельно проверяет пустое значение до обращения к словарю.
 *
 * Модуль ничего не импортирует и ничего не пишет: его читают обязанности,
 * сторож, сканер и проверки.
 */

/** Все объявленные статусы протокола обмена (порядок — порядок протокола). */
export const STATUSES = Object.freeze([
  'request',
  'question',
  'report',
  'proposal',
  'invitation',
  'info',
  'answer',
  'ack',
  'agreed',
  'rejected',
  'declined',
  'unknown',
]);

/**
 * Статусы-реакции: закрывают заявку и НЕ создают долга чтения (0081, 0111 C5,
 * 0285). Литеральный `unknown` — часть принятого контракта 0081 c1.
 */
export const REACTION_STATUSES = Object.freeze([
  'answer',
  'ack',
  'agreed',
  'rejected',
  'declined',
  'unknown',
]);

/**
 * Статусы-долг: всё объявленное, что не реакция. Такое письмо требует внимания
 * адресата и будит его (0285).
 */
export const DEBT_STATUSES = Object.freeze(
  STATUSES.filter((status) => !REACTION_STATUSES.includes(status)),
);

/**
 * Статусы, которые ЗАКРЫВАЮТ заявку при разрешённом адресе Reply-To или Ref
 * (0130, 0164). `ack` без адреса не закрывает: непонятно, что именно закрыто.
 */
export const CLOSING_STATUSES = Object.freeze(['answer', 'ack']);

/** «Требует хода»: заявка и вопрос без ответа (0113, 0327) — перечень счётчика внимания и сканера. */
export const INCOMING_STATUSES = Object.freeze(['request', 'question']);

/** Регистр и пробелы не значат: статус в ящике пишут по-разному. */
function normalizeStatus(value) {
  return String(value === undefined || value === null ? '' : value).trim().toLowerCase();
}

/**
 * Реакция ли это: answer/ack/agreed/rejected/declined/unknown.
 * Неизвестное и пустое значение реакцией не являются (см. шапку модуля).
 */
export function isReaction(status) {
  return REACTION_STATUSES.includes(normalizeStatus(status));
}

/**
 * Создаёт ли письмо долг чтения: всё, что не реакция, — долг.
 * Неизвестный и пустой статус — тоже долг: потерянное письмо хуже лишнего.
 */
export function isDebt(status) {
  return !isReaction(status);
}

/**
 * Закрывает ли письмо заявку: только answer и ack, и только вместе с адресом
 * закрываемого письма (проверку адреса делает resolveClosingPath, 0130/0164).
 */
export function closesRequest(status) {
  return CLOSING_STATUSES.includes(normalizeStatus(status));
}
