/**
 * 0693/0696: встроенный путь к скрипту уборки сессий.
 *
 * С 0696 скрипт уборки — часть плагина (tools/session-gc.mjs), поэтому первым
 * кандидатом идёт каталог установленного плагина: от import.meta.url вверх до
 * корня пакета (каталог с package.json), затем tools/session-gc.mjs. Дальше —
 * прежние внешние места: DSH_HOME/tools, домашний каталог + .dsh/tools,
 * DSH_DATA_DIR/tools. Первый годный кандидат выигрывает, так что в чужом
 * профиле находится скрипт из самого плагина.
 *
 * Модуль чистый: окружение, пробы файла и адрес модуля приходят снаружи, по
 * умолчанию — process.env, настоящие fs.lstatSync/fs.accessSync и
 * import.meta.url. Путь пользователя здесь не захардкожен: домашний каталог —
 * переменная HOME.
 *
 * Годится только существующий обычный файл .mjs/.js, который читается.
 * Симлинк не годится: уборщик запускает настоящий файл, а не ссылку — то же
 * правило, что у lib/node-check.js и lib/janitor-run.js.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Имя скрипта уборки: одно на все каталоги. */
const FILE_NAME = 'session-gc.mjs';

/** Расширения, которые запускает node:; регистр не важен. */
const SCRIPT_EXTENSIONS = Object.freeze(['.mjs', '.js']);

/** Рецепт: что сделать, если ни в одном каталоге файла нет. */
const SCRIPT_FIX = 'Скрипт уборки не найден. Он поставляется вместе с плагином — ищите '
  + 'tools/session-gc.mjs в каталоге установленного плагина. Можно также положить его в каталог '
  + 'DSH_HOME/tools (например "/opt/dsh/tools/session-gc.mjs"), в "~/.dsh/tools/session-gc.mjs" '
  + 'или в DSH_DATA_DIR/tools и открыть окно уборщика снова.';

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

/** Путь из адреса модуля: file://… или обычный путь; пусто — нет пути. */
function modulePathOf(moduleUrl) {
  const value = text(moduleUrl);
  if (!value) return '';
  if (!value.startsWith('file:')) return path.resolve(value);
  try {
    return fileURLToPath(value);
  } catch {
    return '';
  }
}

/**
 * Корень пакета: от файла модуля вверх до каталога с package.json. Если
 * package.json не встретился (необычная раскладка), корнем считается каталог
 * над lib/ — так устроен установленный пакет.
 */
function packageRootOf(moduleFile) {
  const start = path.dirname(moduleFile);
  let directory = start;
  while (directory) {
    if (attempt(() => fs.existsSync(path.join(directory, 'package.json')), null, false) === true) {
      return directory;
    }
    const parent = path.dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  return path.dirname(start);
}

/** Встроенный кандидат: скрипт в каталоге tools самого плагина. */
function pluginCandidate(moduleUrl) {
  const moduleFile = modulePathOf(moduleUrl) || modulePathOf('');
  if (!moduleFile) return null;
  const root = packageRootOf(moduleFile);
  return path.resolve(root, 'tools', FILE_NAME);
}

/**
 * Кандидаты по порядку: плагин, DSH_HOME/tools, HOME/.dsh/tools,
 * DSH_DATA_DIR/tools. Каталог без переменной окружения не выдумывается:
 * пустая переменная значит, что этого пути на машине нет. Повторы путей
 * схлопываются, порядок сохраняется.
 */
export function janitorCandidates(env, moduleUrl) {
  const source = env && typeof env === 'object' ? env : {};
  const candidates = [
    pluginCandidate(moduleUrl === undefined ? import.meta.url : moduleUrl),
    text(source.DSH_HOME) ? path.resolve(source.DSH_HOME, 'tools', FILE_NAME) : null,
    text(source.HOME) ? path.resolve(source.HOME, '.dsh', 'tools', FILE_NAME) : null,
    text(source.DSH_DATA_DIR) ? path.resolve(source.DSH_DATA_DIR, 'tools', FILE_NAME) : null,
  ];
  const unique = [];
  for (const item of candidates) {
    if (item !== null && !unique.includes(item)) unique.push(item);
  }
  return unique;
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
 * @param input — { env, probe, moduleUrl }: окружение, пробы файла и адрес
 *   модуля; по умолчанию process.env, настоящие fs.lstatSync/fs.accessSync и
 *   import.meta.url.
 * @returns { script, candidates, fix }: script — первый годный кандидат или
 *   null; candidates — все проверявшиеся пути; fix — рецепт на случай null.
 */
export function defaultJanitorScript(input) {
  const source = input && typeof input === 'object' ? input : {};
  const env = source.env && typeof source.env === 'object' ? source.env : process.env;
  const probe = probeOf(source.probe);
  const moduleUrl = source.moduleUrl === undefined ? import.meta.url : source.moduleUrl;
  const candidates = janitorCandidates(env, moduleUrl);
  const script = candidates.find((item) => isUsableJanitorScript(item, probe)) || null;
  return { script, candidates, fix: SCRIPT_FIX };
}
