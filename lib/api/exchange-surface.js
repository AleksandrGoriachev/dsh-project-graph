/**
 * Чтение графа и поверхность обмена (задание 0617): структура воркспейса,
 * причина отказа папки в ответе графа, счётчик требующих хода писем, поиск и
 * закрытие письма, регистрация веб-маршрута панели.
 *
 * Тела перенесены из lib/api.js дословно: те же проверки, те же коды и тексты
 * отказов. api.js остаётся проводкой: импортирует модуль, сохраняет публичные
 * экспорты workspaceStructureDocument, ensureWorkspaceStructure, exchangeUnread,
 * closeExchangeRequest и registerGraphWeb (те же объекты функций) и
 * регистрирует setExchangeSurfaceDeps при загрузке — до первого вызова.
 * Всё, что осталось в api.js (префикс маршрута API_PREFIX и период сторожа
 * ROUTE_WATCHDOG_MS), приходит регистрацией; из вынесенных ранее модулей
 * зависимости импортируются напрямую, поэтому api.js модуль не импортирует и
 * цикла импортов нет.
 */
import fs from 'node:fs';
import path from 'node:path';

import {
  buildGraph, classifyStructure, COORDINATOR_SEED, EDGE_KINDS, GRAPH_VERSION, layoutGraph,
  summarizeGraph,
} from '../graph.js';
import { readStructure } from '../load.js';
import { resolveStructure } from '../store.js';
import { scheduleForGraph } from '../schedule.js';
import { readStructurePolicy } from '../structure-policy.js';
import { parseHeader } from '../exchange.js';
import { isInsidePath, resolveBoxes } from '../boxes.js';
import { exchangeAttention, exchangeSelfLabel, readDeclaredStructure } from '../obligations.js';
import { messageFiles, readExchangeFolders } from '../exchange-watch.js';
import { writeFileAtomic } from '../api-shared.js';
import { readEngine } from './engine.js';
import { withRemedy } from './runtime.js';
import { createWebHandler } from './router.js';
import { localStamp } from './exchange-identity.js';

/*
 * 0617: помощники api.js. Регистрация вместо импорта: модуль не тянет api.js,
 * цикла импортов нет. До регистрации registerGraphWeb отказывает понятной
 * ошибкой; api.js регистрирует зависимости при загрузке, до первого вызова
 * функций модуля внешними потребителями.
 */
let surfaceDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setExchangeSurfaceDeps(deps) {
  surfaceDepsRecord = deps;
}

function surfaceDeps() {
  if (!surfaceDepsRecord) throw new Error('api/exchange-surface: api.js не зарегистрировал помощников');
  return surfaceDepsRecord;
}

/**
 * Чтение структуры. Остаётся синхронным: раскладка, планировщик и файловые
 * помощники читают ленту без ожидания. Маршруты моделей добавляются обёрткой
 * readGraph: она сверяет их с каталогом службы llm на момент чтения.
 */
export function readGraphStructure(runtime, root) {
  const read = readStructure(root, runtime.structureDir);
  const payload = {
    root,
    name: path.basename(root),
    structureDir: runtime.structureDir,
    dir: read.dir,
    exists: read.exists,
    fileCount: read.count,
    sources: [],
    graph: { version: GRAPH_VERSION, models: {}, nodes: [], folders: [], edges: [] },
    families: {},
    errors: [],
    warnings: [],
    layout: { nodes: [], edges: [], width: 0, height: 0, layers: 0, cyclic: [] },
    summary: { nodes: 0, edges: 0, byKind: { delegate: 0, review: 0, peer: 0 }, roles: {}, models: 0, folders: 0, layers: 0 },
    /* Declared daily cadence per node, with the next run computed once here. */
    schedule: {},
    edgeKinds: EDGE_KINDS,
    /* The node that stands for the session owning this structure, if declared. */
    selfNode: runtime.selfNode || null,
    /* Deployed engine is a property of the project; the config link comes from the runtime. */
    engine: readEngine(root, runtime),
    /*
     * Режим удержания структуры — тот же блок workflow, что читает отказ
     * pre-execute (задание 0091). Панель показывает его человеку, не блокируя
     * работу; старый ответ без поля остаётся читаемым (enforcementView → null).
     */
    enforcement: readStructurePolicy(root),
  };

  for (const problem of read.problems) {
    payload.errors.push(withRemedy({ code: 'read-problem', file: problem.file, message: problem.message }));
  }
  /*
   * 0176: пустота — класс состояния, а не ошибка. Нет каталога, нет файлов или
   * только служебные — это новый проект: buildGraph вернёт неявного координатора
   * и warning empty-graph, errors останутся пустыми, ok-семантика сохранится.
   * classifyStructure — единый предикат диагноза (new|empty|partial|broken|full):
   * локальные развилки no-structure-folder / no-fragments / empty-graph больше
   * не выбирают диагноз, панель получает класс состояния.
   */
  const built = buildGraph(read.files, {
    dirName: runtime.structureDir,
    missingDir: read.exists !== true,
  });
  payload.structureKind = classifyStructure(read.files, built);
  payload.graph = built.graph;
  payload.families = built.families;
  payload.sources = built.sources;
  payload.errors.push(...built.errors.map(withRemedy));
  payload.warnings.push(...built.warnings.map(withRemedy));
  payload.layout = layoutGraph(built.graph);
  payload.summary = summarizeGraph(built.graph, payload.layout);
  payload.schedule = scheduleForGraph(built.graph, new Date());
  return payload;
}

/**
 * 0323: структура нового воркспейса разворачивается сама.
 *
 * Структура живёт в store (`~/.dsh/project-graph/...`), а не в repo: первый
 * вход в проект без repo-структуры и без store-графа создаёт store-граф с
 * явным узлом coordinator и пустыми edges/folders. Панель получает рабочую
 * канву вместо warning empty-graph, а repo проекта не трогается.
 *
 * Повтор безопасен: существующий store-граф не перезаписывается, легаси-проект
 * с объявленной в repo структурой в store не переводится.
 *
 * @param runtime - graph runtime (structure folder).
 * @param root - project root.
 * @returns `{ created, mode, file }`; `created` true только у новой записи.
 */
/** 0571: документ стартовой структуры — координатор разворачивается из сида вместе с prompt. */
export function workspaceStructureDocument() {
  return { version: GRAPH_VERSION, nodes: [{ ...COORDINATOR_SEED }], edges: [], folders: [] };
}

export function ensureWorkspaceStructure(runtime, root) {
  const workspace = typeof root === 'string' ? root.trim() : '';
  if (!workspace || !fs.existsSync(workspace)) {
    return { created: false, mode: null, file: null, reason: 'no-root' };
  }
  const structureDir = runtime && typeof runtime.structureDir === 'string' && runtime.structureDir
    ? runtime.structureDir
    : 'structure';
  const target = resolveStructure(workspace, structureDir);
  if (target.mode !== 'store') {
    return { created: false, mode: target.mode, file: target.graphFile, reason: 'repo-structure' };
  }
  if (fs.existsSync(target.graphFile)) {
    return { created: false, mode: target.mode, file: target.graphFile, reason: 'exists' };
  }
  const document = workspaceStructureDocument();
  writeFileAtomic(target.graphFile, JSON.stringify(document, null, 2) + '\n');
  return { created: true, mode: target.mode, file: target.graphFile };
}

/**
 * Причина отказа папки обмена в ответе /api/graph (задание 0159).
 *
 * Объявление папки и её состояние — разные факты: box, участники и контракт лежат
 * в structure/*.json, а «принята ли сторона» читается по шапкам писем. Маршрут
 * дописывает ТОЛЬКО непустую причину (например, «квитанция устарела: Rev 1 < 3»),
 * поэтому форма объявления не меняется, а отказ папки не остаётся молчанием.
 * Ошибка чтения ящика не роняет ответ: причина — добавка, а не условие ленты.
 */
export function attachExchangeReasons(runtime, root, payload) {
  const folders = payload && payload.graph && Array.isArray(payload.graph.folders) ? payload.graph.folders : [];
  if (folders.length === 0) return;
  let records = [];
  try {
    records = readExchangeFolders(runtime, root);
  } catch {
    records = [];
  }
  const reasons = new Map();
  for (const record of Array.isArray(records) ? records : []) {
    if (!record || typeof record.id !== 'string') continue;
    const reason = String(record.reason || '').trim();
    if (reason) reasons.set(record.id, reason);
  }
  if (reasons.size === 0) return;
  for (const folder of folders) {
    if (!folder || typeof folder.id !== 'string') continue;
    const reason = reasons.get(folder.id);
    if (reason) folder.reason = reason;
  }
}

/**
 * Сколько писем ТРЕБУЕТ ХОДА — по папкам объявленной структуры.
 *
 * Источник ровно один: exchangeAttention из lib/obligations.js (задание 0113).
 * До него здесь стоял scanExchange.unread — «адресовано и не отмечено
 * прочитанным»; у живого воркспейса это дало 192, где 108 писем были answer,
 * 43 — report, и бейдж показывал всю историю переписки. Теперь считаются
 * request и question без нашего ответа (письма с Reply-To на их путь).
 *
 * Форма ответа не меняется: { total, folders: [{ id, unread }] }, и unread
 * папки — это её attention. Панель читает то же поле и ничего не знает о второй
 * семантике. Сканер — наблюдение: его отказ не бросается, а возвращается
 * строкой error, а ошибка одной папки остаётся её attention 0.
 *
 * Задание 0128 добавляет АДДИТИВНО поле stale: число заявок старше окна 14 суток.
 * Они видны в карточке («просрочено N»), но в total не входят — бейдж считает
 * актуальную работу, а хвост не теряется молча.
 *
 * @param {{ root?: string, runtime?: object, attention?: object }} [options] -
 *   корень проекта; без него берётся первый корень runtime. `attention` — уже
 *   посчитанный exchangeAttention того же корня (GET /api/exchange считает его
 *   один раз и размечает им факты), чтобы не сканировать ящики дважды.
 * @returns {{ total: number, folders: Array<{ id: string, unread: number }>, stale: number, error?: string }}
 *   folders — по строке на объявленную папку (id и число требующих хода).
 */
export function exchangeUnread({ root, runtime, attention } = {}) {
  let workspace = typeof root === 'string' ? root.trim() : '';
  if (!workspace && runtime && typeof runtime.allowedRoots === 'function') {
    const roots = runtime.allowedRoots();
    workspace = Array.isArray(roots) && typeof roots[0] === 'string' ? roots[0] : '';
  }
  if (!workspace) return { total: 0, folders: [], stale: 0, error: 'корень проекта не выбран' };
  let scanned = attention && typeof attention === 'object' && !Array.isArray(attention) ? attention : null;
  if (!scanned) {
    try {
      scanned = exchangeAttention({ root: workspace });
    } catch (error) {
      return {
        total: 0,
        folders: [],
        stale: 0,
        error: 'не удалось прочитать обмен: ' + (error && error.message ? error.message : 'ошибка'),
      };
    }
  }
  /* Отрицательное и нечисло — не факт, а ноль: счётчик не имеет права врать вверх. */
  const count = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.trunc(value) : 0);
  const folders = (Array.isArray(scanned && scanned.folders) ? scanned.folders : []).map((folder) => ({
    id: folder && folder.id !== undefined && folder.id !== null ? String(folder.id) : '',
    unread: count(folder && folder.attention),
  }));
  const result = {
    total: folders.reduce((sum, folder) => sum + folder.unread, 0),
    folders,
    stale: count(scanned && scanned.stale),
  };
  if (scanned && scanned.error) {
    result.error = String(scanned.error.error || scanned.error.code || 'сканер обмена отказал');
  }
  return result;
}

/** Ключ сравнения путей внутри проекта: регистр решает платформа, как у samePath. */
export function letterPathKey(value) {
  const resolved = path.resolve(String(value));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Поле шапки, которого нет в parseHeader: Subject нужен теме ack-письма. */
export function letterHeaderField(text, name) {
  const match = new RegExp('^' + name + ':\\s*(.+?)\\s*$', 'imu').exec(String(text || ''));
  return match ? match[1].trim() : '';
}

/**
 * Где лежит письмо и какой объявленный ящик его содержит (задание 0128).
 *
 * Путь принимается абсолютным или от корня проекта; для относительного
 * проверяются и ящики — так карточка может прислать путь факта, а не собирать
 * его сама. Ящик нужен и для Reply-To, и для того, чтобы ack лёг в ту же ветку.
 *
 * @returns `{ absolute, folder, boxPath }` или null.
 */
export function locateExchangeLetter({ root, folders, boxes, value }) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return null;
  const candidates = [];
  if (path.isAbsolute(text)) {
    candidates.push(path.resolve(text));
  } else {
    candidates.push(path.resolve(root, text));
    for (const box of Array.isArray(boxes) ? boxes : []) {
      if (box && box.status === 'ok' && box.path) candidates.push(path.resolve(box.path, text));
    }
  }
  for (const candidate of candidates) {
    let stat = null;
    try {
      stat = fs.statSync(candidate);
    } catch {
      stat = null;
    }
    if (!stat || !stat.isFile()) continue;
    for (const folder of folders) {
      const box = boxes.find((row) => row && row.folderId === folder.id);
      if (!box || box.status !== 'ok' || !box.path) continue;
      if (isInsidePath(box.path, candidate)) return { absolute: candidate, folder, boxPath: box.path };
    }
  }
  return null;
}

/**
 * Ключи, которыми Reply-To может назвать письмо (0128): абсолютный путь, путь
 * от корня проекта, путь от ящика и голое имя файла рядом с самим ack-письмом.
 * Правило то же, что у счётчика внимания (0113/0116), поэтому повторное
 * закрытие узнаёт уже написанный ack.
 */
export function ackReplyKeys(value, { root, boxPath, letterPath }) {
  const text = String(value || '').trim();
  if (!text) return [];
  if (path.isAbsolute(text)) return [letterPathKey(text)];
  const keys = [letterPathKey(path.resolve(root, text)), letterPathKey(path.resolve(boxPath, text))];
  if (!text.includes('/') && !text.includes('\\')) {
    keys.push(letterPathKey(path.join(path.dirname(letterPath), text)));
  }
  return keys;
}

/** Наш ack с Reply-To на это письмо уже в ящике? Тогда второй не пишется. */
export function findClosedAck({ root, boxPath, me, target }) {
  const label = String(me || '').trim().toLowerCase();
  if (!label) return null;
  const wanted = letterPathKey(target);
  for (const entry of messageFiles([boxPath])) {
    let text;
    try {
      text = fs.readFileSync(entry.file, 'utf8');
    } catch {
      continue;
    }
    const parsed = parseHeader(text);
    if (!parsed) continue;
    if (String(parsed.from || '').trim().toLowerCase() !== label) continue;
    if (String(parsed.status || '').trim().toLowerCase() !== 'ack') continue;
    if (ackReplyKeys(parsed.replyTo, { root, boxPath, letterPath: entry.file }).includes(wanted)) return entry.file;
  }
  return null;
}

/**
 * Закрыть заявку без ответа ack-письмом (задание 0128, решение D2).
 *
 * Панель не удаляет письмо и не пишет ответ по существу: она кладёт в СВОЙ ящик
 * письмо `threads/<ветка>/<ISO>--<me>--close.md` с `Status: ack` и
 * `Reply-To` полным путём от папки обмена. Счётчик внимания снимает заявку тем
 * же правилом, что и обычный ответ (0113): наш ack — письмо от нашей метки с
 * Reply-To на путь заявки.
 *
 * Идемпотентность: если ack на это письмо уже есть, второй не пишется и
 * возвращается `{ ok: true, reason: 'already-closed', path: <существующий> }`.
 *
 * @param {{ root?: string, path?: string }} [options] - корень проекта и путь
 *   письма (абсолютный или от корня/ящика).
 * @returns `{ ok: true, path, replyTo, thread, reason }` либо
 *   `{ ok: false, status, code, error, fix }`.
 */
export function closeExchangeRequest({ root, path: target } = {}) {
  const workspace = typeof root === 'string' && root.trim() ? path.resolve(root.trim()) : '';
  if (!workspace) {
    return {
      ok: false, status: 400, code: 'no-root',
      error: 'корень проекта не выбран',
      fix: 'Передайте root абсолютным путём — из списка проектов панели.',
    };
  }
  const declared = readDeclaredStructure({ root: workspace });
  if (!declared.ok) {
    return { ok: false, status: 400, code: declared.code, error: declared.message, fix: declared.fix };
  }
  const resolved = resolveBoxes({ root: workspace, folders: declared.folders });
  const found = locateExchangeLetter({
    root: workspace, folders: declared.folders, boxes: resolved.boxes, value: target,
  });
  if (!found) {
    return {
      ok: false, status: 404, code: 'letter-not-found',
      error: 'письмо не найдено в объявленных ящиках: ' + String(target || 'путь не указан'),
      fix: 'Передайте path письма из карточки обмена: абсолютный или от корня проекта.',
    };
  }
  let text;
  try {
    text = fs.readFileSync(found.absolute, 'utf8');
  } catch (error) {
    return {
      ok: false, status: 500, code: 'letter-unreadable',
      error: 'письмо не читается: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на файл письма.',
    };
  }
  const parsed = parseHeader(text);
  if (!parsed) {
    return {
      ok: false, status: 409, code: 'letter-unreadable',
      error: 'в письме нет шапки From/To/Date — закрывать нечего',
      fix: 'Проверьте шапку письма: ack ссылается на автора заявки и её ветку.',
    };
  }
  const me = exchangeSelfLabel({ root: workspace, folder: found.folder });
  const replyTo = path.relative(found.boxPath, found.absolute).split(path.sep).join('/');
  const existing = findClosedAck({ root: workspace, boxPath: found.boxPath, me, target: found.absolute });
  if (existing) {
    return { ok: true, path: existing, replyTo, reason: 'already-closed' };
  }
  /*
   * Ветка и метка идут в имя файла, поэтому из шапки берётся только имя без
   * разделителей пути: заголовок письма не имеет права увести запись из ящика.
   */
  const declaredThread = String(parsed.thread || '').trim();
  const thread = (declaredThread && declaredThread !== '.' && declaredThread !== '..'
    ? path.basename(declaredThread)
    : '') || path.basename(path.dirname(found.absolute));
  const subject = letterHeaderField(text, 'Subject') || path.basename(found.absolute);
  const at = new Date();
  const stamp = localStamp(at).replace(/:/gu, '-');
  const fileLabel = String(me || 'me').replace(/[\\/]+/gu, '-');
  const dir = path.join(found.boxPath, 'threads', thread);
  let name = stamp + '--' + fileLabel + '--close.md';
  let absolute = path.join(dir, name);
  let counter = 1;
  while (fs.existsSync(absolute)) {
    counter += 1;
    name = stamp + '--' + fileLabel + '--close-' + counter + '.md';
    absolute = path.join(dir, name);
  }
  const letter = [
    'Format: dsh-exchange/1',
    'From: ' + me,
    'To: ' + parsed.from,
    'Date: ' + localStamp(at),
    'Thread: ' + thread,
    'Status: ack',
    'Reply-To: ' + replyTo,
    'Subject: Закрыто: ' + subject,
    '',
    'закрыто без ответа: отвечать нечего',
    '',
  ].join('\n');
  try {
    writeFileAtomic(absolute, letter);
  } catch (error) {
    return {
      ok: false, status: 500, code: 'close-failed',
      error: 'не удалось записать ack-письмо: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на папку обмена и повторите.',
    };
  }
  return { ok: true, path: absolute, replyTo, thread, reason: 'closed' };
}

export function warn(ctx, message) {
  try {
    ctx.logger.warn(message);
  } catch {
    console.warn('[dsh-project-graph] ' + message);
  }
}

/** Route currently registered per runtime, so a repeated call does not re-register. */
const routeByRuntime = new WeakMap();

/** The one watchdog this module instance runs; a newer activation replaces it. */
let routeWatchdog = null;

/**
 * How often the claimed prefix route is re-checked, in milliseconds. The panel
 * is useless while the route is missing, so the re-check stays frequent; each
 * pass is one Map lookup. Сама величина остаётся публичной константой api.js
 * (ROUTE_WATCHDOG_MS) и приходит регистрацией — 0617.
 */
function routeWatchdogMs() { return surfaceDeps().ROUTE_WATCHDOG_MS; }

/**
 * Register the `/project-graph` prefix route on the DSH web server.
 *
 * The route is registered directly, never through `ctx.effect`: an effect that
 * belongs to the injected activation scope is disposed when that scope goes
 * away, and its disposer deletes the route by key — the panel then answers 404
 * from the server's empty fallback while the tools keep working. That is the
 * failure this watchdog exists for.
 *
 * A watchdog re-claims the route, because a disposer of a *dead* fiber deletes
 * by key without asking who owns it. A route stamped by a later activation is
 * left alone, so two live copies of the plugin do not flap the route between
 * their runtimes.
 *
 * @param ctx - web-server injection scope (`ctx.webServer`, optional `ctx.effect`).
 * @param runtime - the runtime the routes and the tools share.
 * @param options.watchdogMs - re-check period; tests shorten it.
 * @returns the registered route descriptor.
 */
export function registerGraphWeb(ctx, runtime, options = {}) {
  const { API_PREFIX } = surfaceDeps();
  const watchdogMs =
    Number.isFinite(options.watchdogMs) && options.watchdogMs > 0 ? options.watchdogMs : routeWatchdogMs();

  const prefixTable = () => {
    try {
      const server = ctx.webServer;
      return server && server.prefixes && typeof server.prefixes.get === 'function' ? server.prefixes : null;
    } catch {
      return null;
    }
  };

  /* A second call for the same runtime is not a new activation: keep its route. */
  const previous = routeByRuntime.get(runtime);
  if (previous) {
    const table = prefixTable();
    if (table && table.get(API_PREFIX) === previous) return previous;
  }

  const handler = createWebHandler(runtime);
  const route = { kind: 'prefix', path: API_PREFIX, handler };
  /* Wall-clock stamp: the newest activation keeps the seat. */
  const stamp = Date.now();
  route.stamp = stamp;
  routeByRuntime.set(runtime, route);

  const ownsRoute = () => {
    const table = prefixTable();
    if (!table) return false;
    const current = table.get(API_PREFIX);
    return Boolean(current) && current.handler === handler;
  };

  const claim = () => {
    let server;
    try {
      server = ctx.webServer;
    } catch {
      server = null;
    }
    if (!server || typeof server.register !== 'function') return false;
    if (ownsRoute()) return true;
    const table = prefixTable();
    const current = table ? table.get(API_PREFIX) : undefined;
    if (current && Number.isFinite(current.stamp) && current.stamp > stamp) return false;
    /* A stale owner: its fiber is gone, and its disposer can no longer help. */
    try {
      if (table && typeof table.delete === 'function') table.delete(API_PREFIX);
    } catch {
      /* the table is read-only in some hosts; register() then reports the clash */
    }
    try {
      server.register(route);
    } catch {
      /* a concurrent claim won the race; ownership is read below */
    }
    return ownsRoute();
  };

  /* Claim now: activation must not wait for the first watchdog pass. */
  claim();
  if (typeof setInterval === 'function') {
    if (routeWatchdog !== null && typeof clearInterval === 'function') clearInterval(routeWatchdog);
    routeWatchdog = setInterval(claim, watchdogMs);
    /*
     * Do not tie the timer to `ctx.effect`: the scope that runs this function is
     * exactly the scope whose teardown deletes the route, so a scoped cleanup
     * would disarm the watchdog at the same moment it is needed. A newer
     * activation replaces this timer instead, so reloads do not pile up guards.
     */
    if (routeWatchdog && typeof routeWatchdog.unref === 'function') routeWatchdog.unref();
  }
  return route;
}
