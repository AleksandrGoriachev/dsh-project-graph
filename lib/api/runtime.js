/**
 * Рут, пины и помощники запроса (задание 0605).
 *
 * Тела перенесены из lib/api.js дословно: те же проверки, те же тексты отказов,
 * та же семантика чтения. api.js остаётся проводкой: импортирует этот модуль и
 * сохраняет публичные экспорты remedyFor и workspaceRegistry (тот же объект
 * функции), createGraphRuntime остаётся в api.js.
 *
 * Помощники, которые остались в api.js (служба рантайма и таблица рецептов
 * REMEDIES), модуль получает регистрацией setRuntimeDomainDeps при загрузке —
 * тот же приём, что setNodeDeps у api/nodes.js и setStructureDocDeps у
 * api/structure-doc.js. Поэтому импортов api.js у модуля нет и цикла импортов
 * тоже.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/*
 * 0605: помощники api.js. Регистрация вместо импорта: модуль не тянет api.js,
 * цикла импортов нет. До регистрации вызов невозможен: внешние потребители
 * получают api.js уже исполненным — тот же контракт, что у model-routes.
 */
let runtimeDomainDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setRuntimeDomainDeps(deps) {
  runtimeDomainDepsRecord = deps;
}

function runtimeDomainDeps() {
  if (!runtimeDomainDepsRecord) throw new Error('api/runtime: api.js не зарегистрировал помощников');
  return runtimeDomainDepsRecord;
}

function readRuntimeService(runtime, name) { return runtimeDomainDeps().readRuntimeService(runtime, name); }

/** Таблица рецептов осталась в api.js публичным export REMEDIES — берём её регистрацией. */
function remedies() {
  const table = runtimeDomainDeps().remedies;
  return table && typeof table === 'object' ? table : {};
}

/**
 * Where the manual session pins live when the runtime names no file.
 *
 * The pin is a choice of a person, not a fact of the structure: it lives in the
 * profile folder, never in structure/*.json, so a pinned session does not rewrite
 * the graph and a stale pin is deleted by deleting one file.
 */
export function defaultPinsFile() {
  return path.join(os.homedir(), '.dsh', 'project-graph', 'session-pins.json');
}

/**
 * Read the pin map `{ [root]: { node, session } }` for the live route.
 *
 * A missing file is the normal state — nobody pinned anything yet — so it is an
 * empty map without an error. A broken file is also an empty map, but the answer
 * says why: the panel then shows pins as unavailable instead of pretending the
 * person never chose a session. This function never throws.
 *
 * @param runtime - graph runtime; `pinsFile` overrides the profile default.
 * @returns `{ file, pins, count, error? }` where `error` is a human sentence.
 */
export function readSessionPins(runtime) {
  const configured = runtime && typeof runtime.pinsFile === 'string' && runtime.pinsFile.trim()
    ? runtime.pinsFile.trim()
    : '';
  const file = configured ? path.resolve(configured) : defaultPinsFile();
  let pins = {};
  let error = null;
  try {
    const document = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (document && typeof document === 'object' && !Array.isArray(document)) pins = document;
    else error = 'файл пинов — не JSON-объект: ' + file;
  } catch (failure) {
    /* Отсутствие файла — не ошибка: пинов ещё не выбирали. */
    if (!failure || failure.code !== 'ENOENT') {
      error = 'файл пинов не прочитан: ' + (failure && failure.message ? failure.message : String(failure));
    }
  }
  return { file, pins, count: Object.keys(pins).length, ...(error ? { error } : {}) };
}

/**
 * Read the live agents from the host's agents service.
 *
 * The host may hand over the service itself (with `list()`/`roots()`) or, in tests,
 * a plain array. A missing or broken service is not an exception: the route
 * answers 200 with an empty list and a recipe, because the panel must keep
 * working when the service is not there.
 *
 * @returns `{ available, agents, message? }`. `available: false` means the service was
 *   absent or could not answer; `agents: []` with `available: true` means it answered
 *   and there are simply no live agents.
 */
export async function readLiveAgentRows(runtime) {
  let service = readRuntimeService(runtime, 'getAgents');
  try {
    if (service && typeof service.then === 'function') service = await service;
  } catch (error) {
    return { available: false, agents: [], message: error && error.message ? error.message : 'служба не ответила' };
  }
  if (!service) return { available: false, agents: [] };
  if (Array.isArray(service)) return { available: true, agents: service };
  const failures = [];
  for (const method of ['list', 'all', 'roots']) {
    if (typeof service[method] !== 'function') continue;
    try {
      let rows = service[method]();
      if (rows && typeof rows.then === 'function') rows = await rows;
      if (Array.isArray(rows)) return { available: true, agents: rows };
      failures.push(method + '() вернул не массив');
    } catch (error) {
      failures.push(method + '(): ' + (error && error.message ? error.message : String(error)));
    }
  }
  return {
    available: false,
    agents: [],
    message: failures.length > 0 ? failures.join('; ') : 'служба не умеет list()/roots()',
  };
}

export function readJsonBody(req, limit = 512 * 1024) {
  return new Promise((resolve, reject) => {
    if (!req || typeof req.on !== 'function') { resolve(''); return; }
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      size += buffer.length;
      if (size > limit) {
        const error = new Error('тело запроса больше ' + limit + ' байт');
        error.status = 413;
        reject(error);
        return;
      }
      chunks.push(buffer);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', (error) => reject(error));
  });
}

/** Remedy for a stable problem code, or a neutral action when the code is new. */
export function remedyFor(code) {
  return remedies()[code] || 'Исправьте файл structure/*.json и нажмите «Обновить».';
}

export function withRemedy(problem) {
  return problem && typeof problem === 'object' ? { ...problem, fix: remedyFor(problem.code) } : problem;
}

/**
 * Version of the package this module ships in.
 *
 * One truth per package: a release bumps `package.json`, and the panel,
 * `/api/status` and the letters read the version here instead of a hand-edited
 * constant that silently fell behind (0.2.0 against 1.0.2). The file is resolved
 * from this module through `import.meta.url` — never from the working directory,
 * which differs for the host, the CLI and the tests — and is read once, at module
 * evaluation, so every caller sees the same cached value.
 *
 * A broken package.json must not take the panel down: the version degrades to
 * `0.0.0` and exactly one warning goes to stderr for this load.
 */
export function readPluginVersion() {
  const fallback = '0.0.0';
  const warn = (reason) => {
    process.stderr.write('[dsh-project-graph] package.json: ' + reason + ' — версия плагина ' + fallback + '\n');
  };
  try {
    const file = new URL('../../package.json', import.meta.url);
    const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
    const version = manifest && manifest.version;
    if (typeof version === 'string' && version.trim() !== '') return version.trim();
    warn('нет строкового поля version');
  } catch (error) {
    warn('не читается (' + (error && error.message ? error.message : String(error)) + ')');
  }
  return fallback;
}

export function samePath(left, right) {
  const a = path.resolve(String(left)).replace(/[\\/]+$/u, '');
  const b = path.resolve(String(right)).replace(/[\\/]+$/u, '');
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/*
 * 0308: запись привязана к одному воркспейсу. Если корень назван и в query, и
 * в теле запроса, это обязан быть один и тот же проект (сравнение как у
 * samePath: путь разрешается, регистр решает платформа). Расхождение — отказ до
 * чтения и записи документа, структуры, политики и аудита.
 *
 * @returns {null | { query: string, body: string }} разрешённые пути при
 *   расхождении; null — тело корня не называет (совместимость 0304–0307) или
 *   корни совпадают.
 */
export function rootMismatch(queryRoot, bodyRoot) {
  const fromQuery = typeof queryRoot === 'string' ? queryRoot.trim() : '';
  const fromBody = typeof bodyRoot === 'string' ? bodyRoot.trim() : '';
  if (!fromQuery || !fromBody) return null;
  if (samePath(fromQuery, fromBody)) return null;
  return { query: path.resolve(fromQuery), body: path.resolve(fromBody) };
}

/* Тело отказа 0308: называет оба корня и что делать человеку. */
export function rootMismatchAnswer(mismatch) {
  return {
    ok: false,
    code: 'root-mismatch',
    error: 'корень запроса и корень тела различаются: ' + mismatch.query + ' != ' + mismatch.body,
    fix: 'Пишите якоря и период только в тот воркспейс, из которого открыта панель: '
      + 'уберите root из тела или передайте корень запроса.',
  };
}

/**
 * 0292: путь лежит внутри корня проекта (или совпадает с ним).
 *
 * Нужен маршруту mark: хранилище прочтения — per-root, поэтому корень выбирается
 * по самим письмам, когда запрос не назвал его явно.
 */
export function pathInsideRoot(root, target) {
  const relative = path.relative(path.resolve(String(root)), path.resolve(String(target)));
  if (relative === '') return true;
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
}

export function normalizeRoots(config) {
  const raw = [];
  if (Array.isArray(config && config.roots)) {
    for (const item of config.roots) if (typeof item === 'string' && item.trim()) raw.push(item.trim());
  }
  if (config && typeof config.root === 'string' && config.root.trim()) raw.push(config.root.trim());
  const roots = [];
  for (const item of raw) {
    if (!path.isAbsolute(item)) continue;
    const resolved = path.resolve(item);
    if (!roots.some((existing) => samePath(existing, resolved))) roots.push(resolved);
  }
  return roots;
}

export function rootsFromRegistry(getter) {
  if (typeof getter !== 'function') return [];
  try {
    const registry = getter();
    if (!registry || typeof registry.list !== 'function') return [];
    const roots = [];
    for (const workspace of registry.list()) {
      const value = workspace && workspace.path;
      if (typeof value !== 'string' || !path.isAbsolute(value)) continue;
      const resolved = path.resolve(value);
      if (!roots.some((existing) => samePath(existing, resolved))) roots.push(resolved);
    }
    return roots;
  } catch {
    return [];
  }
}

/**
 * Реестр воркспейсов: метка → канонический абсолютный путь (задание 0024).
 *
 * Источники, в порядке силы: карта `participants` профиля (подпись → путь),
 * реестр воркспейсов DSH (ctx.workspaceRegistry) и объявленные корни проекта.
 * Метка участника папки — подпись воркспейса; путь берётся отсюда, а не из тела
 * запроса, поэтому панель не может подсунуть чужой путь.
 *
 * @returns [{ label, path, name }] без повторов путей; метка уникальна,
 *   name — имя каталога воркспейса (path.basename(path)), панель показывает
 *   участника парой «метка (имя каталога)» (задание 0029).
 */
export function workspaceRegistry(runtime) {
  const rows = [];
  const push = (label, value) => {
    const name = typeof label === 'string' ? label.trim() : '';
    const target = typeof value === 'string' ? value.trim() : '';
    if (!name || !target || !path.isAbsolute(target)) return;
    const resolved = path.resolve(target);
    if (rows.some((row) => samePath(row.path, resolved))) return;
    if (rows.some((row) => row.label === name)) return;
    rows.push({ label: name, path: resolved, name: path.basename(resolved) });
  };
  const map = runtime && runtime.participants && typeof runtime.participants === 'object'
    ? runtime.participants
    : {};
  for (const [label, value] of Object.entries(map)) push(label, value);
  let listed = [];
  try {
    const registry = runtime && typeof runtime.getWorkspaceRegistry === 'function'
      ? runtime.getWorkspaceRegistry()
      : null;
    if (registry && typeof registry.list === 'function') listed = registry.list() || [];
  } catch {
    listed = [];
  }
  for (const workspace of listed) {
    const value = workspace && workspace.path;
    if (typeof value !== 'string' || !path.isAbsolute(value)) continue;
    const resolved = path.resolve(value);
    if (rows.some((row) => samePath(row.path, resolved))) continue;
    const declared = ['label', 'name', 'title']
      .map((key) => (workspace && typeof workspace[key] === 'string' ? workspace[key].trim() : ''))
      .find(Boolean);
    push(declared || path.basename(resolved), resolved);
  }
  const roots = runtime && Array.isArray(runtime.roots) ? runtime.roots : [];
  for (const value of roots) {
    if (typeof value !== 'string' || !path.isAbsolute(value)) continue;
    const resolved = path.resolve(value);
    if (rows.some((row) => samePath(row.path, resolved))) continue;
    push(path.basename(resolved), resolved);
  }
  return rows;
}
