/**
 * 0711: вердикт тестировщика — только числа из сводки лога.
 *
 * Объём унаследован от отменённого 0710: там контракт не покрыл фикстуру якоря
 * 0197, и задание переиздано как 0711 с той же сверкой.
 *
 * Окно tester-1 13.12 03:30 закрылось done с вердиктом «pass · 60/60», а полный
 * прогон дал «ℹ tests 363», «ℹ pass 363»: число 60 модель посчитала сама (57
 * файлов + 3), а не прочитала из сводки. Инструкция в общем строителе промпта
 * требует дословную цитату, а здесь — сверка: вердикт принимается только вместе
 * с обеими строками сводки и только при совпадении чисел: X = ℹ pass M,
 * Y = ℹ tests N; у pass-вердикта ещё X = Y.
 *
 * Сводка — только строки репортера, начинающиеся с ℹ (допускается латинская i).
 * В логе `node --test` выше итоговой сводки лежит вложенный TAP-блок со строками
 * «# tests 6» / «# fail 0»: строки с # не сводка вовсе — иначе вердикт сверялся
 * бы с 6 вместо 363. Если ℹ-блоков несколько, берётся последний: по последнему
 * вхождению каждой строки. Строки без символа («tests N» / «pass M») — запасной
 * вариант контракта 0711: он работает, только если ℹ-строк в отчёте нет совсем.
 *
 * Модуль чистый: ни fs, ни DSH, ни времени — проверяются строки отчёта. Решение
 * об окне принимает планировщик (lib/scheduler.js): при отказе он всё равно
 * пишет отчёт и письмо, чтобы человек видел выдуманное число.
 */

/** Текст отчёта: не строка — пусто, чтобы проверка не падала на мусоре. */
function asText(value) {
  return typeof value === 'string' ? value : '';
}

/** Строки отчёта: CRLF и LF одинаково, не-строка — пустой список строк. */
function lineList(value) {
  return asText(value).split(/\r?\n/u);
}

/**
 * Строка для сверки: снимаются markdown и пунктуация по краям, но не символ ℹ.
 *
 * Модель цитирует строку сводки то в `…`, то списком «- …», то жирным; такая
 * обёртка не должна делать цитату невидимой. Строка, начинающаяся с # (TAP
 * вложенного прогона), отбрасывается целиком — это не сводка репортера.
 */
function bareLine(line) {
  const trimmed = String(line).trim();
  if (trimmed.startsWith('#')) return '';
  const stripped = trimmed
    .replace(/^[^\p{L}\p{N}ℹ#]+/u, '')
    .replace(/[^\p{L}\p{N}]+$/u, '');
  return stripped.startsWith('#') ? '' : stripped;
}

/** Строка сводки репортера: «ℹ tests N» / «ℹ pass M»; символ ℹ или латинская i. */
const REPORTER_LINE = /^(?:ℹ|i)\s*(tests|pass)\s+(\d+)$/iu;

/** Строка без символа (контракт 0711): запасной вариант, если ℹ-строк нет. */
const PLAIN_LINE = /^(tests|pass)\s+(\d+)$/iu;

/**
 * Сводка лога из отчёта: числа из строк «ℹ tests N» и «ℹ pass M».
 *
 * Строки с # (TAP вложенного прогона) не читаются. Из нескольких ℹ-блоков
 * берётся последний: значение перезаписывается последним вхождением. Строки без
 * символа читаются, только если ℹ-строк нет вовсе; одно число без другого
 * цитатой сводки не считается — нужны обе строки.
 *
 * @returns {{ tests: number|null, pass: number|null }}
 */
export function parseLogSummary(text) {
  const reporter = { tests: null, pass: null };
  const plain = { tests: null, pass: null };
  for (const line of lineList(text)) {
    const bare = bareLine(line);
    if (!bare) continue;
    const reported = bare.match(REPORTER_LINE);
    const match = reported || bare.match(PLAIN_LINE);
    if (!match) continue;
    const key = match[1].toLowerCase() === 'tests' ? 'tests' : 'pass';
    const target = reported ? reporter : plain;
    target[key] = Number(match[2]);
  }
  const quoted = reporter.tests !== null || reporter.pass !== null;
  return quoted ? reporter : plain;
}

/**
 * Вердикт из отчёта: «pass · X/Y» или «pass X/Y».
 *
 * status — слово вердикта (pass|fail), pass — X (прошло), total — Y (всего).
 * Нет вердикта — все три поля null.
 *
 * @returns {{ status: string|null, pass: number|null, total: number|null }}
 */
export function parseVerdict(text) {
  const match = asText(text).match(/\b(pass|fail)\s*(?:[·•|]\s*)?(\d+)\s*\/\s*(\d+)/iu);
  if (!match) return { status: null, pass: null, total: null };
  return {
    status: match[1].toLowerCase(),
    pass: Number(match[2]),
    total: Number(match[3]),
  };
}

/**
 * Сверить отчёт тестировщика: цитата сводки лога + вердикт + совпадение чисел.
 *
 * Отказ называет, чего не хватает: нет цитаты сводки, нет вердикта, числа не
 * сходятся со сводкой, pass-вердикт неполный (X ≠ Y). Текст отказа попадает в
 * причину закрытия прогона как есть, поэтому он пишется для человека.
 *
 * @returns {{ ok: boolean, errors: string[], log: object, verdict: object }}
 */
export function validateTesterVerdict(text) {
  const log = parseLogSummary(text);
  const verdict = parseVerdict(text);
  const errors = [];
  const quoted = log.tests !== null && log.pass !== null;
  if (!quoted) errors.push('в отчёте нет строк сводки лога (ℹ tests N / ℹ pass M)');
  if (verdict.status === null) {
    errors.push('в отчёте нет вердикта вида «pass · X/Y» или «pass X/Y»');
  } else if (quoted) {
    if (verdict.pass !== log.pass || verdict.total !== log.tests) {
      errors.push('вердикт ' + verdict.pass + '/' + verdict.total
        + ' не сходится со сводкой лога ' + log.pass + '/' + log.tests);
    }
    if (verdict.status === 'pass' && verdict.pass !== verdict.total) {
      errors.push('вердикт pass не может быть частичным: ' + verdict.pass + '/' + verdict.total);
    }
  }
  return { ok: errors.length === 0, errors, log, verdict };
}
