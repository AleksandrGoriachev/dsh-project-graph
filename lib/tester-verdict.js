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
 * Сводка — строки репортера с символом ℹ (допускается латинская i). С 0736
 * строка ищется не только целиком, но и внутри строки — модель цитирует её в
 * бэктиках или посреди фразы: `ℹ tests 363`, `ℹ pass 363`. Берётся последнее
 * вхождение по отчёту. В логе `node --test` выше итоговой сводки лежит вложенный
 * TAP-блок со строками «# tests 6» / «# fail 0»: строки с # не сводка вовсе —
 * иначе вердикт сверялся бы с 6 вместо 363. Полный прогон через драйвер даёт
 * только «TESTS FAILED: K из M»: при отсутствии ℹ-цитат это tests=M, pass=M-K
 * (при наличии ℹ-цитат приоритет у них). Строки без символа («tests N» /
 * «pass M») — запасной вариант контракта 0711: он работает, только если ℹ-строк
 * и строки драйвера в отчёте нет совсем.
 *
 * С 0736 голый `fail` без дробей — тоже вердикт (числа не нужны, но цитата
 * сводки обязательна); `pass` без дробей по-прежнему не вердикт: pass обязан
 * назвать полное число прошедших.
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

/** Строка без символа (контракт 0711): запасной вариант, если ℹ-строк нет. */
const PLAIN_LINE = /^(tests|pass)\s+(\d+)$/iu;

/** Inline-цитата сводки: «ℹ tests N» / «ℹ pass M» в любом месте строки (0736). */
const INLINE_LINE = /(?:ℹ|\bi)\s*(tests|pass)\s+(\d+)/giu;

/** Строка драйвера: «TESTS FAILED: K из M» даёт tests=M, pass=M-K. */
const DRIVER_LINE = /TESTS FAILED:\s*(\d+)\s+из\s+(\d+)/giu;

/** Ключ сводки: tests или pass (регистр не важен). */
function summaryKey(word) {
  return word.toLowerCase() === 'tests' ? 'tests' : 'pass';
}

/**
 * Сводка лога из отчёта: числа из «ℹ tests N» и «ℹ pass M».
 *
 * ℹ-строка читается в любом месте строки (целиком, в бэктиках, во фразе);
 * несколько вхождений перезаписывают значение, поэтому остаётся последнее по
 * отчёту. Строки с # (TAP вложенного прогона) не читаются. Если ℹ-цитат нет,
 * берётся последняя строка драйвера «TESTS FAILED: K из M»: tests=M,
 * pass=M-K. Строки без символа читаются, только если нет ни ℹ-цитат, ни строки
 * драйвера; одно число без другого цитатой сводки не считается.
 *
 * @returns {{ tests: number|null, pass: number|null }}
 */
export function parseLogSummary(text) {
  const reporter = { tests: null, pass: null };
  const plain = { tests: null, pass: null };
  let driver = null;
  for (const line of lineList(text)) {
    const bare = bareLine(line);
    if (!bare) continue;
    for (const match of line.matchAll(INLINE_LINE)) {
      reporter[summaryKey(match[1])] = Number(match[2]);
    }
    for (const match of line.matchAll(DRIVER_LINE)) {
      driver = { failed: Number(match[1]), total: Number(match[2]) };
    }
    const plainMatch = bare.match(PLAIN_LINE);
    if (plainMatch) plain[summaryKey(plainMatch[1])] = Number(plainMatch[2]);
  }
  const quoted = reporter.tests !== null || reporter.pass !== null;
  if (quoted) return reporter;
  if (driver) return { tests: driver.total, pass: driver.total - driver.failed };
  return plain;
}

/**
 * Все сводки отчёта по порядку появления: [{ tests, pass }, ...].
 *
 * 0739: отчёт может цитировать и полный прогон, и точечный; берётся не только
 * последняя сводка. Пары собираются последовательно: встреча `tests N`
 * запоминается, следующий `pass M` закрывает пару. Строки драйвера
 * «TESTS FAILED: K из M» дают пару { tests: M, pass: M-K } на месте строки.
 * Строки `#` (TAP вложенного прогона) игнорируются, одиночный tests пару не
 * образует. Plain-строки без ℹ — фолбэк, только если нет ни ℹ-, ни
 * драйвер-строк.
 *
 * @returns {{ tests: number, pass: number }[]}
 */
export function logSummaries(text) {
  const pairs = [];
  let pending = null;
  let sawQuoted = false;
  for (const line of lineList(text)) {
    const bare = bareLine(line);
    if (!bare) continue;
    for (const match of line.matchAll(INLINE_LINE)) {
      sawQuoted = true;
      if (summaryKey(match[1]) === 'tests') {
        pending = Number(match[2]);
      } else if (pending !== null) {
        pairs.push({ tests: pending, pass: Number(match[2]) });
        pending = null;
      }
    }
    for (const match of line.matchAll(DRIVER_LINE)) {
      sawQuoted = true;
      const failed = Number(match[1]);
      const total = Number(match[2]);
      pairs.push({ tests: total, pass: total - failed });
    }
  }
  if (sawQuoted) return pairs;

  let pendingPlain = null;
  for (const line of lineList(text)) {
    const bare = bareLine(line);
    if (!bare) continue;
    const match = bare.match(PLAIN_LINE);
    if (!match) continue;
    if (summaryKey(match[1]) === 'tests') {
      pendingPlain = Number(match[2]);
    } else if (pendingPlain !== null) {
      pairs.push({ tests: pendingPlain, pass: Number(match[2]) });
      pendingPlain = null;
    }
  }
  return pairs;
}

/**
 * Вердикт из отчёта: «pass · X/Y», «fail · X/Y» или голый «fail».
 *
 * status — слово вердикта (pass|fail), pass — X (прошло), total — Y (всего).
 * Голый fail даёт pass/total null: числа у fail не спрашиваются, но цитата
 * сводки всё равно обязательна. Голый pass вердиктом не считается. Нет
 * вердикта — все три поля null.
 *
 * @returns {{ status: string|null, pass: number|null, total: number|null }}
 */
export function parseVerdict(text) {
  const source = asText(text);
  const match = source.match(/\b(pass|fail)\s*(?:[·•|]\s*)?(\d+)\s*\/\s*(\d+)/iu);
  if (match) {
    return {
      status: match[1].toLowerCase(),
      pass: Number(match[2]),
      total: Number(match[3]),
    };
  }
  for (const line of lineList(source)) {
    const trimmed = String(line).trim();
    if (trimmed.startsWith('#') || trimmed.startsWith('ℹ')) continue;
    if (/\bfail\b/iu.test(trimmed)) return { status: 'fail', pass: null, total: null };
  }
  return { status: null, pass: null, total: null };
}

/**
 * Сверить отчёт тестировщика: цитата сводки лога + вердикт + совпадение чисел.
 *
 * Отказ называет, чего не хватает: нет цитаты сводки, нет вердикта, числа не
 * сходятся со сводкой, pass-вердикт неполный (X ≠ Y). Текст отказа попадает в
 * причину закрытия прогона как есть, поэтому он пишется для человека. Голый
 * fail без чисел сверять не с чем — нужна только цитата сводки; числа fail и
 * pass сверяются со сводкой как прежде.
 *
 * @returns {{ ok: boolean, errors: string[], log: object, verdict: object }}
 */
export function validateTesterVerdict(text) {
  let log = parseLogSummary(text);
  const pairs = logSummaries(text);
  const verdict = parseVerdict(text);
  const errors = [];
  const quoted = pairs.length > 0;
  if (!quoted) errors.push('в отчёте нет строк сводки лога (ℹ tests N / ℹ pass M)');
  if (verdict.status === null) {
    errors.push('в отчёте нет вердикта вида «pass · X/Y» или «pass X/Y»');
  } else if (quoted) {
    const numbered = verdict.pass !== null && verdict.total !== null;
    if (numbered) {
      const matched = pairs.find((pair) => pair.pass === verdict.pass
        && pair.tests === verdict.total);
      if (matched) {
        log = { tests: matched.tests, pass: matched.pass };
      } else if (pairs.length === 1) {
        errors.push('вердикт ' + verdict.pass + '/' + verdict.total
          + ' не сходится со сводкой лога ' + pairs[0].pass + '/' + pairs[0].tests);
      } else {
        errors.push('вердикт ' + verdict.pass + '/' + verdict.total
          + ' не сходится со сводкой лога: '
          + pairs.map((pair) => pair.pass + '/' + pair.tests).join(', '));
      }
    }
    if (verdict.status === 'pass' && numbered && verdict.pass !== verdict.total) {
      errors.push('вердикт pass не может быть частичным: ' + verdict.pass + '/' + verdict.total);
    }
  }
  return { ok: errors.length === 0, errors, log, verdict };
}
