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
 * 0736: граница — строка, ЦЕЛИКОМ являющаяся вердиктом (после снятия `**`,
 * «Вердикт:/Verdict:», точки и пробелов — pass|fail с необязательным «· X/Y»),
 * а не строка, с вердикта начинающаяся: «Verdict: fail. <рассуждения>» больше
 * не граница. Порядок: метка-целиком → голая-целиком → прежний префиксный
 * фолбэк (метка, затем голая строка).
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

/** Строка целиком — вердикт (0736): pass|fail с необязательным «· X/Y». */
const VERDICT_WHOLE = /^(pass|fail)(?:\s*[·•|]?\s*\d+\s*\/\s*\d+)?$/iu;

/**
 * Нормализация строки для проверки «целиком вердикт»: снимаются внешние `**`,
 * метка «Вердикт:/Verdict:», хвостовая точка и пробелы. Возвращает ядро и
 * признак метки; строка с хвостом рассуждений ядром вердикта не становится.
 */
function verdictCore(line) {
  let text = String(line).trim();
  for (let i = 0; i < 4 && (text.startsWith('**') || text.endsWith('**')); i += 1) {
    text = text.replace(/^\*\*/, '').replace(/\*\*$/, '').trim();
  }
  const marked = text.match(/^(?:вердикт|verdict)\s*[:—–-]\s*/iu);
  let label = false;
  if (marked) {
    text = text.slice(marked[0].length).trim();
    label = true;
  }
  text = text.replace(/^\*\*/, '').replace(/\*\*$/, '').trim();
  text = text.replace(/[.\s]+$/u, '').trim();
  return { core: text, label };
}

/** Строка — метка-целиком (0736): `**Вердикт: fail**`, `Verdict: pass · 3/3`. */
function isWholeLabelLine(line) {
  const { core, label } = verdictCore(line);
  return label && VERDICT_WHOLE.test(core);
}

/** Строка — голая-целиком (0736): `fail`, `PASS · 363/363`, `fail.`. */
function isWholeVerdictLine(line) {
  const { core, label } = verdictCore(line);
  return !label && VERDICT_WHOLE.test(core);
}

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
 * Порядок границ (0736): метка-целиком, затем голая-целиком, затем прежний
 * префиксный фолбэк — метка (0723), если её нет нигде, голая строка pass/fail
 * (0722). Пустые строки и пробелы до границы — тоже преамбула и отрезаются.
 * `stripped` — сколько символов отрезано от начала текста (0, если вердикт уже
 * первый). Ни вердикта, ни метки — тело равно всему тексту (trim), `stripped:
 * 0`, причина 'verdict-not-found'. Пустой текст — пустое тело, причина 'empty'.
 *
 * @param text - ответ модели целиком.
 * @returns {{ body: string, stripped: number, reason: string }}
 *   reason: 'verdict-label' (метка), 'verdict' (голая строка),
 *   'verdict-not-found' (не нашли), 'empty' (пусто).
 */
export function reportBodyOf(text) {
  const source = asText(text);
  if (!source.trim()) return { body: '', stripped: 0, reason: 'empty' };
  const wholeLabel = firstMatchingLineOffset(source, isWholeLabelLine);
  if (wholeLabel !== -1) {
    return { body: source.slice(wholeLabel).trim(), stripped: wholeLabel, reason: 'verdict-label' };
  }
  const wholeVerdict = firstMatchingLineOffset(source, isWholeVerdictLine);
  if (wholeVerdict !== -1) {
    return { body: source.slice(wholeVerdict).trim(), stripped: wholeVerdict, reason: 'verdict' };
  }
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
