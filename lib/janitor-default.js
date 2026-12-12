/**
 * 0693: встроенный путь к скрипту уборки сессий.
 *
 * Человек не должен искать session-gc.mjs: сервер сам перебирает три каталога
 * (DSH_HOME/tools, домашний каталог + .dsh/tools, DSH_DATA_DIR/tools) и отдаёт
 * первый настоящий файл. Модуль чистый: окружение и пробы файла приходят
 * снаружи, по умолчанию — process.env и настоящие fs.lstatSync/fs.accessSync.
 * Путь пользователя здесь не захардкожен: домашний каталог — переменная HOME.
 *
 * Годится только существующий обычный файл .mjs/.js, который читается.
 * Симлинк не годится: уборщик запускает настоящий файл, а не ссылку — то же
 * правило, что у lib/node-check.js и lib/janitor-run.js.
 */
import fs from 'node:fs';
import path from 'node:path';

/** Имя скрипта уборки: одно на все три каталога. */
const FILE_NAME = 'session-gc.mjs';

/** Расширения, которые запускает node:; регистр не важен. */
const SCRIPT_EXTENSIONS = Object.freeze(['.mjs', '.js']);

/** Рецепт: что сделать, если ни в одном каталоге файла нет. */
const SCRIPT_FIX = 'Скрипт уборки не найден. Положите session-gc.mjs в каталог DSH_HOME/tools '
  + '(например "/opt/dsh/tools/session-gc.mjs"), в "~/.dsh/tools/session-gc.mjs" или в '
  + 'DSH_DATA_DIR/tools и откройте окно уборщика снова.';

/** Настоящие пробы файла: несуществующий путь — null, нечитаемый — false. */
const REAL_PROBE = Object.freeze({
  lstat(target) {
    try { return fs.lstatSync(target); } catch { return null; }
  },
  access(target) {
    try { fs.accessSync(target, fs.constants.R_OK); return true; } catch { return false; }
  },
});

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Проба с внедрёнными функциями: недостающее берётся из настоящей пробы. */
function probeOf(probe) {
  const source = probe && typeof probe === 'object' ? probe : {};
  return {
    lstat: typeof source.lstat === 'function' ? source.lstat : REAL_PROBE.lstat,
    access: typeof source.access === 'function' ? source.access : REAL_PROBE.access,
  };
}

/** Вызов пробы без падения: сломанная проба — «файла нет», а не отказ маршрута. */
function attempt(fn, target, fallback) {
  try { return fn(target); } catch { return fallback; }
}

/**
 * Кандидаты по порядку. Каталог без переменной окружения не выдумывается:
 * пустая переменная значит, что этого пути на машине нет.
 */
export function janitorCandidates(env) {
  const source = env && typeof env === 'object' ? env : {};
  const candidates = [
    text(source.DSH_HOME) ? path.resolve(source.DSH_HOME, 'tools', FILE_NAME) : null,
    text(source.HOME) ? path.resolve(source.HOME, '.dsh', 'tools', FILE_NAME) : null,
    text(source.DSH_DATA_DIR) ? path.resolve(source.DSH_DATA_DIR, 'tools', FILE_NAME) : null,
  ];
  return candidates.filter((item) => item !== null);
}

/**
 * Годится ли путь в скрипт уборки: абсолютный, .mjs/.js, существует, не
 * симлинк, обычный файл, читается. Отсутствующий isFile у пробы не мешает.
 */
export function isUsableJanitorScript(target, probe) {
  const script = text(target);
  if (!script || !path.isAbsolute(script)) return false;
  if (!SCRIPT_EXTENSIONS.includes(path.extname(script).toLowerCase())) return false;
  const files = probeOf(probe);
  const stats = attempt(files.lstat, script, null);
  if (!stats) return false;
  if (typeof stats.isSymbolicLink === 'function' && stats.isSymbolicLink()) return false;
  if (typeof stats.isFile === 'function' && !stats.isFile()) return false;
  return attempt(files.access, script, false) === true;
}

/**
 * Встроенный путь к скрипту уборки.
 *
 * @param input — { env, probe }: окружение и пробы файла; по умолчанию
 *   process.env и настоящие fs.lstatSync/fs.accessSync.
 * @returns { script, candidates, fix }: script — первый годный кандидат или
 *   null; candidates — все проверявшиеся пути; fix — рецепт на случай null.
 */
export function defaultJanitorScript(input) {
  const source = input && typeof input === 'object' ? input : {};
  const env = source.env && typeof source.env === 'object' ? source.env : process.env;
  const probe = probeOf(source.probe);
  const candidates = janitorCandidates(env);
  const script = candidates.find((item) => isUsableJanitorScript(item, probe)) || null;
  return { script, candidates, fix: SCRIPT_FIX };
}
