/**
 * Сканер абсолютных путей пользователя (задание 0397).
 *
 * Вынесен из tools/publish-public.mjs, чтобы инструмент публикации оставался в
 * размере, зафиксированном стражем (задание 0395). Проверка та же и вызывается
 * там же: при сборке — до коммита staging, при отправке — до тега и до пуша.
 *
 * Что здесь: шаблоны личных путей, обход дерева и относительные пути, результат
 * «файлы и вид совпадения», функция проверки, которая либо молчит (пустой
 * список), либо бросает отказ кодом 1 с перечнем файлов. Модуль только читает
 * дерево: ничего не пишет, в сеть не ходит.
 *
 * Обход дерева и относительные пути — общие для проверок публикации: ими
 * пользуется и поиск секретов tools/publish-public.mjs.
 *
 * Шаблоны записаны в исходнике с удвоенной обратной косой чертой, поэтому
 * собственный текст инструмента под них не попадает.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Ошибка с кодом выхода: 1 — отказ публикации. */
function refusal(exitCode, message) {
  const error = new Error(message);
  error.exitCode = exitCode;
  return error;
}

/** Рекурсивный обход дерева без .git: файлы в порядке обхода. */
export function walkFiles(root) {
  const files = [];
  const visit = (current) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name));
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) files.push(full);
    }
  };
  visit(root);
  return files;
}

/** Путь внутри дерева с прямыми слэшами. */
export function relativeTo(root, full) {
  return path.relative(root, full).split(path.sep).join('/');
}

/**
 * Абсолютные пути пользователя: домашний каталог диска Windows (обратная и
 * прямая косая) и домашние каталоги unix.
 */
export const USER_PATH_PATTERNS = [
  { kind: 'путь Windows', test: (text) => /[A-Za-z]:\\Users\\/u.test(text) },
  { kind: 'путь Windows', test: (text) => /[A-Za-z]:\/Users\//u.test(text) },
  { kind: 'путь home', test: (text) => /\/home\/[^/\s]+/u.test(text) },
  { kind: 'путь Users', test: (text) => /\/Users\/[^/\s]+/u.test(text) },
];

/** Поиск абсолютных путей пользователя в дереве: файл и вид пути. */
export function scanUserPaths(root) {
  const hits = [];
  for (const file of walkFiles(root)) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const kinds = [];
    for (const pattern of USER_PATH_PATTERNS) {
      if (pattern.test(text) && !kinds.includes(pattern.kind)) kinds.push(pattern.kind);
    }
    for (const kind of kinds) hits.push({ file: relativeTo(root, file), kind });
  }
  return hits;
}

/** Отказ с перечнем файлов: проверка собранного дерева до пуша. */
export function assertNoUserPaths(root) {
  const hits = scanUserPaths(root);
  if (hits.length === 0) return hits;
  throw refusal(1, 'в публичном дереве абсолютные пути пользователя: '
    + hits.map((hit) => hit.file + ' (' + hit.kind + ')').join('; ')
    + '. Уберите их из HEAD или добавьте путь в исключения.');
}
