/**
 * 0722/0723: файл отчёта тестера — только результат, без рассуждений модели.
 *
 * 0687/0704 требуют, чтобы первая строка файла отчёта была результатом, но
 * писатель (`writeTesterReport`) до 0722 клал в файл весь ответ модели как
 * есть: живой docs/tester/2026-12-14.md начинался с 26 строк «The last pg-runs
 * dirs…», а вердикт стоял на 39-й строке. Здесь — отрезание преамбулы: тело
 * отчёта начинается с первой строки вердикта, всё до неё — рассуждения модели.
 *
 * 0723: граница — строка с меткой «Вердикт:» / «Verdict:» / «Вердикт —», а не
 * первая голая строка pass/fail. В том же живом файле голый «fail» стоит в
 * цитате черновика (13-я строка), поэтому голая строка — только запасной путь:
 * её берут, если метки нет во всём тексте.
 *
 * Без вердикта текст не теряется: он пишется как есть с причиной
 * 'verdict-not-found' — аварийная запись важнее формы. Пустой текст — 'empty'.
 *
 * Модуль чистый: ни fs, ни DSH, ни времени — только строки.
 */

/** Текст как строка; null/undefined — пусто, чтобы разбор не падал на мусоре. */
function asText(value) {
  if (typeof value === 'string') return value;
  return value == null ? '' : String(value);
}

/**
 * Метка вердикта — приоритетная граница отчёта (0723).
 *
 * Строка начинается с «Вердикт:» / «Verdict:» / «Вердикт —»; регистр и
 * markdown-обёртка `**…**` допустимы. Разделитель обязателен — без него слово
 * «вердикт» в прозе не считается меткой.
 */
const VERDICT_LABEL = /^\s*(?:\*\*)?\s*(?:вердикт|verdict)\s*[:—–-]\s*/iu;

/**
 * Голая строка вердикта — запасная граница, когда метки нет во всём тексте.
 *
 * Шаблон повторяет контракт 0722: начало строки, необязательная markdown-обёртка
 * `**…**`, необязательная метка «Вердикт:» и слово вердикта (pass/fail/провал/
 * успех). `\b` в JS считается по ASCII, поэтому кириллица им не закрывается:
 * после «провал» стоит пробел — обе стороны не-слово, границы нет. Латинские
 * слова ловит первый шаблон, русские — второй, с юникодной границей; иначе
 * «Провал: 12» и «Вердикт: провал» не считались бы вердиктом.
 */
const VERDICT_LINE = /^\s*(?:\*\*)?\s*(?:вердикт\s*[:—-]?\s*)?(pass|fail|провал|успех)\b/iu;
const CYRILLIC_VERDICT_LINE = /^\s*(?:\*\*)?\s*(?:вердикт\s*[:—-]?\s*)?(?:провал|успех)(?![\p{L}\p{N}_])/iu;

/** Строка — метка вердикта? `**Вердикт: fail**`, `Verdict: PASS` — метка. */
function isVerdictLabelLine(line) {
  return VERDICT_LABEL.test(line);
}

/** Строка — голый вердикт? `PASS …`, `**Вердикт: fail**`, `провал: 12` — вердикт. */
function isVerdictLine(line) {
  return VERDICT_LINE.test(line) || CYRILLIC_VERDICT_LINE.test(line);
}

/**
 * Смещение начала первой строки, подходящей под predicate; -1 — не нашли.
 * Строки читаются без учёта `\r`: обрезка идёт по `\n`, а `\r` остаётся в конце
 * среза и шаблонам с `*`/`\s` не мешает.
 */
function firstMatchingLineOffset(source, predicate) {
  let start = 0;
  for (;;) {
    const newline = source.indexOf('\n', start);
    const end = newline === -1 ? source.length : newline;
    if (predicate(source.slice(start, end))) return start;
    if (newline === -1) return -1;
    start = newline + 1;
  }
}

/**
 * Тело отчёта: с приоритетной границы до конца, без преамбулы.
 *
 * Сначала по всему тексту ищется метка вердикта (0723); если её нет нигде —
 * первая голая строка pass/fail (0722). Пустые строки и пробелы до границы —
 * тоже преамбула и отрезаются. `stripped` — сколько символов отрезано от
 * начала текста (0, если вердикт уже первый). Ни метки, ни голой строки — тело
 * равно всему тексту (trim), `stripped: 0`, причина 'verdict-not-found'.
 * Пустой текст — пустое тело, причина 'empty'.
 *
 * @param text - ответ модели целиком.
 * @returns {{ body: string, stripped: number, reason: string }}
 *   reason: 'verdict-label' (метка), 'verdict' (голая строка),
 *   'verdict-not-found' (не нашли), 'empty' (пусто).
 */
export function reportBodyOf(text) {
  const source = asText(text);
  if (!source.trim()) return { body: '', stripped: 0, reason: 'empty' };
  const label = firstMatchingLineOffset(source, isVerdictLabelLine);
  if (label !== -1) {
    return { body: source.slice(label).trim(), stripped: label, reason: 'verdict-label' };
  }
  const verdict = firstMatchingLineOffset(source, isVerdictLine);
  if (verdict !== -1) {
    return { body: source.slice(verdict).trim(), stripped: verdict, reason: 'verdict' };
  }
  return { body: source.trim(), stripped: 0, reason: 'verdict-not-found' };
}
