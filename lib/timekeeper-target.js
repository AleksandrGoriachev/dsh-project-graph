/**
 * 0593: память адресата таймкипера.
 *
 * Живой дефект 09.12: сессия координатора была открыта, но простаивала три часа,
 * и снятие останова ушло в журнал с причиной «нет живой сессии координатора».
 * Резолвер не имел источника, не зависящего от свежести журнала активности.
 *
 * Память — последняя сессия, которой уже доставляли: файл
 * `<storeDir>/timekeeper-target.json` вида
 * `{ version: 1, targets: { "<absRoot>|<nodeId>": { sessionId, at } } }`.
 * Ключ нормализуется `path.resolve`, поэтому `/x` и `/x/` не дублируются.
 *
 * Модуль ничего не решает за резолвер: он только читает, пишет и забывает
 * подсказку. Любая ошибка файла — «памяти нет» / `false`, но не исключение:
 * тик планировщика важнее подсказки. Настоящий `~/.dsh` тесты не трогают:
 * каталог хранилища подменяется DSH_PROJECT_GRAPH_STORE (lib/store.js).
 *
 * Здесь же — чистые помощники перечисления сессий (задание 0593): какая сессия
 * принадлежит воркспейсу и насколько она свежа. Они не знают ни про файлы, ни
 * про реестр хоста: это данные, а не действия.
 */
import fs from 'node:fs';
import path from 'node:path';
import { storeDir as defaultStoreDir } from './store.js';

/** Имя файла памяти в каталоге хранилища. */
export const TARGET_FILE = 'timekeeper-target.json';

/** Версия формата: чужая версия читается как пустая память. */
export const TARGET_VERSION = 1;

/** Поля сессии, по которым путь по списку выбирает самую свежую. */
export const FRESHNESS_FIELDS = Object.freeze(['updatedAt', 'lastActivity', 'lastActive']);

/** Каталог хранилища: переданный или тот же, где лежат журнал и прогоны. */
function folderOf(options = {}) {
  const given = options && typeof options.storeDir === 'string' ? options.storeDir.trim() : '';
  if (given) return path.resolve(given);
  try {
    return defaultStoreDir(options && options.root);
  } catch {
    return path.resolve('.');
  }
}

/** Абсолютный путь файла памяти одного корня. */
export function targetFile(options = {}) {
  return path.join(folderOf(options), TARGET_FILE);
}

/** Ключ адресата: корень и узел, где `/x` и `/x/` дают один ключ. */
export function targetKey(options = {}) {
  const root = options.root;
  const node = options.nodeId;
  const base = path.resolve(String(root === undefined || root === null ? '' : root));
  const nodeId = String(node === undefined || node === null ? '' : node).trim();
  return base + '|' + nodeId;
}

/** Файл памяти как объект; битый или чужой файл — пустая память. */
function load(options = {}) {
  const empty = { version: TARGET_VERSION, targets: {} };
  try {
    const parsed = JSON.parse(fs.readFileSync(targetFile(options), 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return empty;
    /* Чужая версия формата — пустая память, а не догадка о её полях. */
    if (parsed.version !== TARGET_VERSION) return empty;
    const targets = parsed.targets && typeof parsed.targets === 'object' && !Array.isArray(parsed.targets)
      ? parsed.targets
      : {};
    return { version: TARGET_VERSION, targets };
  } catch {
    return empty;
  }
}

/** Атомарная запись: временный файл рядом с целью, затем переименование. */
function save(options, memory) {
  const file = targetFile(options);
  const body = JSON.stringify({ version: TARGET_VERSION, targets: memory.targets }, null, 1) + '\n';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = file + '.' + String(process.pid) + '.tmp';
    fs.writeFileSync(temporary, body, 'utf8');
    fs.renameSync(temporary, file);
    return true;
  } catch (error) {
    try {
      if (typeof options.warn === 'function') {
        const message = error && error.message ? error.message : String(error);
        options.warn('память адресата таймкипера не записана: ' + message);
      }
    } catch {
      /* предупреждение не важнее тика */
    }
    return false;
  }
}

/** Запомненная сессия одного корня и узла: `{ sessionId, at }` или null. */
export function readTarget(options = {}) {
  try {
    const entry = load(options).targets[targetKey(options)];
    if (!entry || typeof entry !== 'object') return null;
    const sessionId = typeof entry.sessionId === 'string' ? entry.sessionId.trim() : '';
    if (!sessionId) return null;
    return { sessionId, at: typeof entry.at === 'string' ? entry.at : null };
  } catch {
    return null;
  }
}

/** Запомнить сессию, которой доставили (или собираемся доставить). */
export function rememberTarget(options = {}) {
  const sessionId = typeof options.sessionId === 'string' ? options.sessionId.trim() : '';
  if (!sessionId) return false;
  const value = options.at instanceof Date ? options.at.getTime() : options.at;
  const moment = new Date(Number.isFinite(value) ? value : Date.now());
  const at = Number.isFinite(moment.getTime()) ? moment.toISOString() : new Date().toISOString();
  const memory = load(options);
  memory.targets[targetKey(options)] = { sessionId, at };
  return save(options, memory);
}

/** Забыть сессию: мёртвая привязка не должна возвращаться следующим тиком. */
export function forgetTarget(options = {}) {
  const key = targetKey(options);
  const memory = load(options);
  if (!Object.hasOwn(memory.targets, key)) return false;
  delete memory.targets[key];
  return save(options, memory);
}

/**
 * Зарегистрированные сессии хоста: `list()`, затем `sessions()`.
 * Отказ метода — не ошибка резолвера, а следующий источник.
 */
export function registrySessions(registry) {
  if (!registry || typeof registry !== 'object') return [];
  for (const method of ['list', 'sessions']) {
    if (typeof registry[method] !== 'function') continue;
    try {
      const rows = registry[method]();
      if (Array.isArray(rows)) return rows;
    } catch {
      /* следующий источник */
    }
  }
  return [];
}

/** Лежит ли cwd внутри корня: `..` и абсолютный остаток — чужая сессия. */
export function insideWorkspace(cwd, root) {
  if (typeof cwd !== 'string' || !cwd.trim()) return false;
  try {
    const relative = path.relative(path.resolve(String(root)), path.resolve(cwd));
    return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
  } catch {
    return false;
  }
}

/** Момент обновления сессии по любому из полей свежести; null — нечем мерить. */
export function freshnessOf(agent) {
  if (!agent || typeof agent !== 'object') return null;
  for (const field of FRESHNESS_FIELDS) {
    const value = agent[field];
    const moment = value instanceof Date
      ? value.getTime()
      : (typeof value === 'number' ? value : Date.parse(String(value)));
    if (Number.isFinite(moment)) return moment;
  }
  return null;
}
