/**
 * Создание рантайма структуры (задание 0607).
 *
 * Тела перенесены из lib/api.js дословно: readRuntimeService, reasonOf и
 * createGraphRuntime. api.js остаётся проводкой: импортирует этот модуль и
 * сохраняет публичный экспорт createGraphRuntime (тот же объект функции).
 *
 * Корни, сравнение путей и версия плагина живут в api/runtime.js — модуль
 * импортирует их напрямую, без api.js. Имя плагина и адрес выпуска workflow
 * остались в api.js: их модуль получает регистрацией setGraphRuntimeDeps при
 * загрузке — тот же приём, что setNodeDeps у api/nodes.js. Поэтому цикла
 * импортов нет, а до регистрации createGraphRuntime отказывает понятной
 * ошибкой, а не падает на undefined.
 */
import os from 'node:os';
import path from 'node:path';

import { GRAPH_VERSION } from '../graph.js';
import { normalizeRoots, readPluginVersion, rootsFromRegistry, samePath } from './runtime.js';

/** Одна версия на пакет: читается из package.json через api/runtime.js. */
export const PLUGIN_VERSION = readPluginVersion();

/*
 * 0607: помощники api.js. Регистрация вместо импорта: модуль не тянет api.js,
 * цикла импортов нет. До регистрации вызов невозможен: внешние потребители
 * получают api.js уже исполненным — тот же контракт, что у model-routes.
 */
let graphRuntimeDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setGraphRuntimeDeps(deps) {
  graphRuntimeDepsRecord = deps;
}

function graphRuntimeDeps() {
  if (!graphRuntimeDepsRecord) throw new Error('api/graph-runtime: api.js не зарегистрировал помощников');
  return graphRuntimeDepsRecord;
}

/** Read a lazily provided service; an inactive scope must not throw through the route. */
export function readRuntimeService(runtime, name) {
  try {
    const getter = runtime[name];
    return typeof getter === 'function' ? getter() : null;
  } catch {
    return null;
  }
}

/** Текст причины отказа службы: строка, а не «[object Object]». */
export function reasonOf(error) {
  if (!error) return 'ошибка без описания';
  if (typeof error === 'string') return error;
  return error.message ? String(error.message) : String(error);
}

/**
 * Build the static runtime of the plugin: allowed roots, the structure folder
 * name and the plugin identity shown in the panel header.
 */
export function createGraphRuntime(config = {}, options = {}) {
  const { PLUGIN_NAME, DEFAULT_WORKFLOW_INSTALL_SPEC } = graphRuntimeDeps();
  const structureDir = typeof config.structureDir === 'string' && config.structureDir.trim()
    ? config.structureDir.trim().replace(/[\\/]+$/u, '')
    : 'structure';
  const getWorkspaceRegistry = typeof options.getWorkspaceRegistry === 'function'
    ? options.getWorkspaceRegistry
    : null;
  let roots = normalizeRoots(config);
  if (roots.length === 0) roots = rootsFromRegistry(getWorkspaceRegistry);
  const runtime = {
    roots,
    structureDir,
    getWorkspaceRegistry,
    /*
     * Where the run store persists; 0554: временные корни изолируются (письмо workflow --75).
     * 0757: непустой PG_RUNS_DIR главнее автоизоляции — lib/runs.js:storeDir берёт его,
     * когда runtime.runsDir пуст. Явный config.runsDir остаётся главнее всего.
     */
    runsDir: (() => {
      const explicit = typeof config.runsDir === 'string' && config.runsDir.trim() ? path.resolve(config.runsDir.trim()) : null;
      if (explicit) return explicit;
      const fromEnv = typeof process !== 'undefined' && process.env && typeof process.env.PG_RUNS_DIR === 'string'
        ? process.env.PG_RUNS_DIR.trim()
        : '';
      if (fromEnv) return null;
      const bases = [...new Set([os.tmpdir(), '/tmp', '/var/tmp'].map((v) => path.resolve(v)))];
      const temp = roots.length > 0 && roots.every((root) => bases.some((base) => {
        const rel = path.relative(base, path.resolve(root));
        return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      }));
      return temp ? path.join(path.resolve(roots[0]), 'pg-runs-isolated') : null;
    })(),
    /*
     * Install spec of the workflow plugin. The profile layer can shadow the bundle
     * patch with a partial config (that is how the button once disappeared), so a
     * MISSING key falls back to the released asset, while an explicitly empty
     * string still means "the panel must not offer installation".
     */
    workflowInstallSpec: !Object.hasOwn(config || {}, 'workflowInstallSpec')
      ? DEFAULT_WORKFLOW_INSTALL_SPEC
      : (typeof config.workflowInstallSpec === 'string' && config.workflowInstallSpec.trim()
        ? config.workflowInstallSpec.trim()
        : null),
    /*
     * Engine links declared in the plugin config: engines.roots maps an absolute
     * workspace path to the repository that serves it. The raw value is kept even
     * when malformed: the resolver reads a broken declaration as "no link", so the
     * panel must see the shape as declared instead of a guess.
     */
    engines: config && Object.hasOwn(config, 'engines') ? config.engines : null,
    /* Exchange facts: configured folders and the label mapping of this team. */
    exchange: Array.isArray(config && config.exchange) ? config.exchange : [],
    participants: config && config.participants && typeof config.participants === 'object' ? config.participants : {},
    /*
     * Отдельная карта ТОЛЬКО для предупреждений обмена (задание 0052, WC-15).
     * Идентичность стороны ею не определяется: свои метки панель и квитанции
     * берут из runtime.participants (профиль), как и раньше. Иначе второй
     * аргумент createGraphRuntime молча менял бы подпись стороны: проверка 0047
     * передаёт участников вторым аргументом и ждёт в квитанции имя каталога
     * (split-optimizer), а не метку профиля (split).
     */
    warningParticipants: options && options.participants && typeof options.participants === 'object'
      ? options.participants
      : null,
    me: config && typeof config.me === 'string' && config.me.trim() ? config.me.trim() : null,
    /*
     * Which node represents the session that owns this structure. Declared, not
     * guessed: the panel may underline it while the session works, and without a
     * declaration it must not invent activity.
     */
    selfNode: config && typeof config.self === 'string' && config.self.trim() ? config.self.trim() : null,
    /* 0775: цель Phase 2 UI разрешает хост (профиль), не браузерный запрос. */
    inventoryPanelTarget: config && (config.inventoryPanelTarget || config.inventoryTarget) ? (config.inventoryPanelTarget || config.inventoryTarget) : null,
    defaultRoot: roots.length > 0 ? roots[0] : null,
    plugin: { name: PLUGIN_NAME, version: PLUGIN_VERSION, graphVersion: GRAPH_VERSION },
    providerName: typeof options.providerName === 'string' && options.providerName.trim() ? options.providerName.trim() : 'spawn',
  };
  if (typeof options.getLlm === 'function') runtime.getLlm = options.getLlm;
  if (typeof options.getSubagents === 'function') runtime.getSubagents = options.getSubagents;
  if (typeof options.getPresets === 'function') runtime.getPresets = options.getPresets;
  /* Live agents of the host: the route maps them onto this project's nodes. */
  if (typeof options.getAgents === 'function') runtime.getAgents = options.getAgents;
  /*
   * 0292: the panel's «Разобрать» uses the SAME host services as the exchange
   * watcher — the session bridge and the own-parent probe. Injected, never invented:
   * a host without them answers "no session" instead of starting a stranger.
   */
  if (typeof options.getSessionController === 'function') runtime.getSessionController = options.getSessionController;
  if (typeof options.getParent === 'function') runtime.getParent = options.getParent;
  runtime.allowedRoots = () => {
    const list = [...roots];
    for (const candidate of rootsFromRegistry(getWorkspaceRegistry)) {
      if (!list.some((existing) => samePath(existing, candidate))) list.push(candidate);
    }
    return list;
  };
  return runtime;
}
