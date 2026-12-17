/**
 * 0741: ключ воркспейса — точная копия projectKey из DSH
 * (dsh-session-persistence-jsonl/src/format.ts).
 *
 * Сепараторы `/`, `\`, `:` дают один `-` (подряд идущие — один);
 * `[A-Za-z0-9._-]` остаются как есть; `~` и любая другая кодовая единица —
 * `~XXXX` (четыре hex-цифры верхнего регистра); ведущие `-` срезаются;
 * пустой slug становится `root`; итог `--<slug до 251>--`.
 *
 * Пустой cwd — ошибка (как в DSH: нельзя закодировать пустой путь проекта),
 * нестроковый — TypeError.
 *
 * @param cwd - путь проекта.
 * @returns имя каталога воркспейса в хранилище сессий.
 */
export function projectKey(cwd) {
  if (typeof cwd !== 'string') throw new TypeError('projectKey: ожидалась строка пути');
  if (cwd.length === 0) throw new Error('projectKey: пустой путь проекта');
  let readable = '';
  let separatorRun = false;
  for (let i = 0; i < cwd.length; i++) {
    const code = cwd.charCodeAt(i);
    const ch = String.fromCharCode(code);
    if (ch === '/' || ch === '\\' || ch === ':') {
      if (!separatorRun) readable += '-';
      separatorRun = true;
    } else if (ch !== '~' && /^[A-Za-z0-9._-]$/u.test(ch)) {
      readable += ch;
      separatorRun = false;
    } else {
      readable += '~' + code.toString(16).toUpperCase().padStart(4, '0');
      separatorRun = false;
    }
  }
  const slug = readable.replace(/^-+/u, '') || 'root';
  return `--${slug.slice(0, 251)}--`;
}
