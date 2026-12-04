/**
 * Задание 0399 — чистота публикуемой части.
 *
 * Страж публикации (задание 0397) находит абсолютные пути пользователя уже
 * в собранном дереве. Пакет собирается из HEAD, поэтому путь, попавший в
 * документацию или тест, уезжает в релиз. Проверка ловит это до сборки.
 *
 * Что проверяется: файлы индекса git (плюс сам этот файл — в индексе его может
 * ещё не быть), кроме путей, совпавших с EXCLUDES инструмента публикации. Каждый
 * файл читается с диска (рабочее дерево, не HEAD) и сверяется с шаблонами
 * USER_PATH_PATTERNS из tools/publish-user-paths.mjs — единственным
 * источником обоих списков. Проверка только читает: в сеть не ходит, файлов
 * не пишет и ничего не публикует.
 *
 * Вывод: при находке — строка «<файл> (<вид пути>)» на каждую пару, затем
 * итог и код 1; когда чисто — «PUBLISH-CLEAN OK: <N> файлов» и код 0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EXCLUDES } from '../tools/publish-public.mjs';
import { USER_PATH_PATTERNS } from '../tools/publish-user-paths.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
/** Сам файл проверки: в индексе его ещё нет, а проверять себя он должен. */
const SELF = 'test/publish-clean-repo.test.mjs';

/** Файлы индекса git: прямые слэши, без дублей. */
function trackedFiles() {
  const result = spawnSync('git', ['ls-files', '-z'], {
    cwd: REPO,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  const code = result.status === null ? 1 : result.status;
  const stdout = String(result.stdout || '');
  const stderr = String(result.stderr || '');
  if (code !== 0) {
    console.error('PUBLISH-CLEAN FAILED: git ls-files не отвечает (exit ' + code + '): '
      + (stderr.trim() || 'без сообщения'));
    process.exit(1);
  }
  return stdout
    .split('\u0000')
    .filter(Boolean)
    .map((name) => name.replace(/\\/gu, '/'));
}

/** Публикуемый набор: индекс без исключений, плюс сам файл проверки. */
function publishedFiles() {
  const files = new Set();
  for (const rel of trackedFiles()) {
    if (!EXCLUDES.some((item) => item.test(rel))) files.add(rel);
  }
  files.add(SELF);
  return [...files].sort((left, right) => left.localeCompare(right));
}

/** Виды путей, найденные в тексте: без повторов, в порядке шаблонов. */
function kindsIn(text) {
  const kinds = [];
  for (const pattern of USER_PATH_PATTERNS) {
    if (pattern.test(text) && !kinds.includes(pattern.kind)) kinds.push(pattern.kind);
  }
  return kinds;
}

const files = publishedFiles();
const hits = [];
let unreadable = 0;
for (const rel of files) {
  let text;
  try {
    text = fs.readFileSync(path.join(REPO, ...rel.split('/')), 'utf8');
  } catch {
    /* В индексе есть, на диске нет: проверять нечего. */
    unreadable += 1;
    continue;
  }
  for (const kind of kindsIn(text)) hits.push({ file: rel, kind });
}

if (hits.length > 0) {
  for (const hit of hits) console.log(hit.file + ' (' + hit.kind + ')');
  console.log('PUBLISH-CLEAN FAILED: абсолютных путей пользователя ' + hits.length
    + ' в файлах: ' + new Set(hits.map((hit) => hit.file)).size
    + ' (проверено ' + (files.length - unreadable) + ' файлов).'
    + ' Замените путь на нейтральный: корень проекта — <проект>, временный каталог — <временный>,'
    + ' домашний каталог — <домашний>.');
  process.exit(1);
}

console.log('PUBLISH-CLEAN OK: ' + (files.length - unreadable) + ' файлов');
process.exit(0);
