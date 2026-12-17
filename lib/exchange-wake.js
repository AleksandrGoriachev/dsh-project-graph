import { isReaction } from './exchange/vocabulary.js';

/**
 * Долг будит; статус-реакция — нет (задание 0285, пересмотр 0283).
 *
 * Механика обязательств (0280) разрешает спор 0283 с принятыми 0081/0111:
 * непрочитанное письмо — долг адресата, но не всякое письмо создаёт долг чтения.
 * Письмо-статус (request, question, proposal, report, invitation, info и любой
 * необъявленный статус) требует внимания адресата и потому БУДИТ. Письмо-реакция
 * (answer, ack, agreed, rejected, declined) закрывает заявку и долга чтения не
 * создаёт — оно НЕ будит (0081, 0111 C5). Литеральный статус `unknown` входит в
 * принятый контракт 0081 c1 как не-будящий и сохраняется; пустой статус — письмо
 * без шапки-статуса — не будит так же. Необъявленное значение (например,
 * `неизвестный`) считается долгом: молчание о письме неотличимо от потери.
 *
 * Прежняя версия 0283 отвечала «истина» на любой статус и отменяла 0081/0111
 * целиком — приёмка отклонила её как конфликт контрактов. Здесь правило
 * сузилось до долга: будит то, что создаёт долг чтения; 0432: перечень реакции —
 * isReaction единого словаря lib/exchange/vocabulary.js.
 */
export function shouldWake(status) {
  const text = normalizeWakeStatus(status);
  if (!text) return false;
  return !isReaction(text);
}

/** Нижний регистр и обрезка: статус и стороны в ящике пишут по-разному. */
export function normalizeWakeStatus(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

/**
 * 0217: ответ на письмо самого адресата — продолжение диалога, а не фон.
 *
 * С 0285 предикат решает ровно один узкий случай — исключение принятого 0111 C1:
 * answer на собственный question/request адресата будит (delivered:wake-answer),
 * а ответ на answer/ack и на чужой вопрос остаётся skip:no-wake. Функция отвечает
 * на вопрос «это ответ на письмо адресата?» по шапке Ref и не заставляет решение
 * о пробуждении разбирать цепочку.
 */
export function isWakeAnswer(answerRef, addressee) {
  if (!answerRef || !answerRef.replyToAuthor) return false;
  const author = String(answerRef.replyToAuthor).trim().toLowerCase();
  const target = String(addressee == null ? '' : addressee).trim().toLowerCase();
  return author !== '' && author === target;
}

/**
 * Решение по одному письму: { wake, cause } (задание 0285, пересмотр 0283).
 *
 * Порядок веток — смысл:
 *   1. письмо от самого адресата (from === self) — не долг ему: skip:self;
 *   2. идёт ход адресата — письмо ждёт освобождения: skip:in-turn (0285: занятость
 *      проверяется для ВСЕХ писем, включая реакцию: busy-адресат не теряет письмо,
 *      оно уходит первым тиком после освобождения);
 *   3. адресат не простаивает — тоже ждать: skip:active;
 *   4. статус-реакция (ack, agreed, rejected, declined, unknown, пустой) —
 *      долга чтения не создаёт: skip:no-wake (0081, 0111 C5, 0099). Answer —
 *      тоже реакция и долга не создаёт (shouldWake не меняется), но по 0314
 *      сторож доставляет его для ОБРАБОТКИ: context.processAnswers === true
 *      возвращает delivered:wake-answer независимо от replyToStatus. Без флага
 *      прежнее правило остаётся: answer → skip:no-wake, кроме принятого 0111 C1
 *      (ответ на СВОЙ question/request адресата — delivered:wake-answer);
 *   5. лимит исчерпан — skip:cooldown;
 *   6. иначе delivered:wake.
 *
 * `letter`: { status, replyToStatus, replyToAuthor, path, from, subject }; статус
 * решает, создаёт ли письмо долг чтения (или доставляется ли ответ), а
 * адресатность и занятость — можно ли поднимать адресата сейчас.
 * `context`: { self, idle, inTurn, throttled, processAnswers }. Причина
 * возвращается всегда: тишина без причины неотличима от потери (0048).
 */
export function wakeDecision(letter, context) {
  const source = letter && typeof letter === 'object' ? letter : {};
  const ctx = context && typeof context === 'object' ? context : {};
  const from = normalizeWakeStatus(source.from);
  const self = normalizeWakeStatus(ctx.self);
  /*
   * Письмо от самого адресата — не долг ему: он сам его и написал. Сравнение без
   * регистра и пробелов; пустой From «своим» не считается — иначе потерявшее шапку
   * письмо молчало бы навсегда.
   */
  if (self !== '' && from !== '' && from === self) return { wake: false, cause: 'skip:self' };
  /*
   * Занятость раньше статуса (0283/0285): письмо при занятой сессии не будит и не
   * теряется — оно уходит первым тиком после освобождения (отметка «попытка была»
   * снимается в цикле доставки).
   */
  if (ctx.inTurn === true) return { wake: false, cause: 'skip:in-turn' };
  if (ctx.idle !== true) return { wake: false, cause: 'skip:active' };
  const status = normalizeWakeStatus(source.status);
  const debt = shouldWake(status);
  /*
   * 0111 C1 не отменён 0285: answer на собственный question/request адресата —
   * продолжение его же диалога, а не реакция на чужую заявку. Предикат узкий:
   * нужен автор Ref, совпадающий с адресатом, и вопрос/просьба в Ref. Всё
   * остальное из статусов-реакций молчит причиной skip:no-wake.
   */
  const answerToOwnQuestion = !debt
    && status === 'answer'
    && isWakeAnswer(source, ctx.self)
    && ['question', 'request'].includes(normalizeWakeStatus(source.replyToStatus));
  /*
   * 0314: ответ — информация для адресата, а не только продолжение его диалога.
   * Флаг принадлежит СТОРОЖУ (createExchangeWatcher): без него внешние вызовы и
   * прежние проверки видят контракт 0081/0111 без изменений. ack/agreed/rejected/
   * declined/unknown/пустой статус не будит ни при каком флаге: долга чтения у них
   * нет, а answer теперь доставляется для обработки.
   */
  const processAnswer = ctx.processAnswers === true && status === 'answer';
  if (!debt && !answerToOwnQuestion && !processAnswer) return { wake: false, cause: 'skip:no-wake' };
  if (ctx.throttled === true) return { wake: false, cause: 'skip:cooldown' };
  return {
    wake: true,
    cause: answerToOwnQuestion || processAnswer ? 'delivered:wake-answer' : 'delivered:wake',
  };
}
