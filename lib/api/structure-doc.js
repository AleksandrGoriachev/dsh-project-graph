/**
 * Документ структуры: черновик → проверка → сборка и материализация
 * (задание 0604).
 *
 * Тела перенесены из lib/api.js дословно: те же проверки, те же коды и тексты
 * отказов, та же семантика записи и отката. api.js остаётся проводкой:
 * импортирует этот модуль и сохраняет публичные экспорты checkDraft,
 * buildGraphDocument, buildStructure (тот же объект функции).
 *
 * Помощники, которые остались в api.js (рецепт проблемы, служба рантайма и
 * чтение графа), модуль получает регистрацией setStructureDocDeps при
 * загрузке — тот же приём, что setNodeDeps у api/nodes.js и setModelRouteDeps
 * у api/model-routes.js. Поэтому импортов api.js у модуля нет и цикла
 * импортов тоже.
 */
import fs from 'node:fs';

import {
  GRAPH_VERSION, NODE_ID, buildGraph, isCoordinatorNode, layoutGraph, summarizeGraph,
} from '../graph.js';
import { resolveStructure } from '../store.js';
import {
  catalogRefusal, nodeModelCount, nodeRoute, readModelCatalog, routeText,
} from './model-routes.js';

/*
 * 0604: помощники api.js. Регистрация вместо импорта: модуль не тянет api.js,
 * цикла импортов нет. До регистрации вызов невозможен: внешние потребители
 * получают api.js уже исполненным — тот же контракт, что у model-routes.
 */
let structureDocDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setStructureDocDeps(deps) {
  structureDocDepsRecord = deps;
}

function structureDocDeps() {
  if (!structureDocDepsRecord) throw new Error('api/structure-doc: api.js не зарегистрировал помощников');
  return structureDocDepsRecord;
}

function readGraph(runtime, root) { return structureDocDeps().readGraph(runtime, root); }

function readRuntimeService(runtime, name) { return structureDocDeps().readRuntimeService(runtime, name); }

function withRemedy(problem) { return structureDocDeps().withRemedy(problem); }

/**
 * Координатор объявлен в файле, а не добавлен чтением (0175).
 *
 * buildGraph помечает добавленный узел implicit и не даёт ему file: по этому
 * признаку видно, что координатора ещё нет ни в одном фрагменте. Его сохранит
 * первая же запись узла — ensureCoordinator.
 */
function hasDeclaredCoordinator(payload) {
  const nodes = payload && payload.graph && Array.isArray(payload.graph.nodes) ? payload.graph.nodes : [];
  return nodes.some((node) => isCoordinatorNode(node) && typeof node.file === 'string' && node.file !== '');
}

/**
 * Check a draft graph without touching the project: schema, layout and the
 * resources the graph would need (LLM routes, a subagent provider, presets).
 *
 * @returns { ok, errors, warnings, checks, graph, layout, summary }.
 */
export async function checkDraft(runtime, draft) {
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    return {
      ok: false,
      errors: [{ code: 'invalid-draft', message: 'черновик должен быть JSON-объектом', fix: 'Передайте { version, models, nodes, edges }.' }],
      warnings: [],
      checks: [],
      graph: { version: GRAPH_VERSION, models: {}, nodes: [], folders: [], edges: [] },
      layout: { nodes: [], edges: [], width: 0, height: 0, layers: 0, cyclic: [] },
      summary: { nodes: 0, edges: 0, byKind: { delegate: 0, review: 0, peer: 0 }, roles: {}, models: 0, folders: 0, layers: 0 },
    };
  }
  const built = buildGraph([{ name: 'draft.json', text: JSON.stringify(draft) }]);
  const errors = built.errors.map(withRemedy);
  const warnings = built.warnings.map(withRemedy);
  const checks = await draftCapabilities(runtime, built.graph);
  for (const item of checks) {
    if (item.level === 'error') errors.push(item);
    else warnings.push(item);
  }
  const layout = layoutGraph(built.graph);
  return {
    ok: errors.length === 0,
    errors,
    warnings,
    checks,
    graph: built.graph,
    layout,
    summary: { ...summarizeGraph(built.graph, layout), models: nodeModelCount(built.graph) },
  };
}
/**
 * Materialize a checked draft as <structureDir>/graph.json.
 *
 * The builder writes one file. If the project already has a structure, the
 * caller must pass overwrite, and fragments other than graph.json are refused:
 * replacing them silently would drop a block.
 */
/**
 * 0213: сборка структуры не должна терять объявленные поля узла.
 *
 * Раньше buildStructure собирал «чистый» узел из whitelist (id/role/route/brief/
 * agentPreset/mustDifferFrom), и `prompt`, `x`, `y`, `anchors`, `schedule`
 * молча пропадали при перезаписи графа. Это делало структуру НЕ заменяемыми
 * данными: пересборка через панель стирала половину объявления.
 *
 * Поля-объявления копируются как есть; их формы повторно проверяет readGraph
 * после записи, поэтому мусор не пролезет.
 */
export function buildGraphDocument(draft, aliases = {}) {
  const clean = {
    version: GRAPH_VERSION,
    nodes: [],
    edges: [],
    /*
     * 0223: folders — это адреса обмена. Пересборка раньше их вообще не переносила,
     * поэтому граф терял uid/box/participants и доставка ломалась. Копируем как данные.
     */
    ...(Array.isArray(draft && draft.folders) ? { folders: draft.folders.map((f) => (f && typeof f === 'object' ? JSON.parse(JSON.stringify(f)) : f)) } : {}),
  };
  for (const node of Array.isArray(draft && draft.nodes) ? draft.nodes : []) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    const route = nodeRoute(node.provider, node.model, node.family, aliases, Boolean(routeText(node.provider)));
    clean.nodes.push({
      id: node.id,
      /*
       * 0321: класс и имя узла — часть объявления, сборка обязана их сохранять
       * (ревью B2: раньше пересборка структуры молча теряла type/label).
       * type копируется только валидным классом (иначе это не поле, а мусор),
       * label — непустым свободным текстом; форму повторно проверит readGraph.
       */
      ...(routeText(node.type) && NODE_ID.test(routeText(node.type)) ? { type: routeText(node.type) } : {}),
      ...(routeText(node.label) ? { label: routeText(node.label) } : {}),
      ...(node.role ? { role: node.role } : {}),
      ...(route.provider ? { provider: route.provider } : {}),
      ...(route.model ? { model: route.model } : {}),
      ...(route.family ? { family: route.family } : {}),
      ...(node.brief ? { brief: node.brief } : {}),
      ...(node.agentPreset ? { agentPreset: node.agentPreset } : {}),
      ...(Array.isArray(node.mustDifferFrom) && node.mustDifferFrom.length > 0 ? { mustDifferFrom: node.mustDifferFrom } : {}),
      /* Объявления, которые сборка обязана сохранять (0213). */
      ...(typeof node.prompt === 'string' && node.prompt !== '' ? { prompt: node.prompt } : {}),
      ...(Number.isFinite(node.x) ? { x: node.x } : {}),
      ...(Number.isFinite(node.y) ? { y: node.y } : {}),
      ...(node.anchors && typeof node.anchors === 'object' && !Array.isArray(node.anchors) ? { anchors: node.anchors } : {}),
      ...(node.schedule && typeof node.schedule === 'object' && !Array.isArray(node.schedule) ? { schedule: node.schedule } : {}),
    });
  }
  for (const edge of Array.isArray(draft && draft.edges) ? draft.edges : []) {
    if (!edge || typeof edge !== 'object') continue;
    clean.edges.push({ from: edge.from, to: edge.to, kind: edge.kind });
  }
  return clean;
}
export async function buildStructure(runtime, root, draft, overwrite = false) {
  const checked = await checkDraft(runtime, draft);
  if (!checked.ok) {
    const first = checked.errors[0] || {};
    return {
      status: 409,
      error: 'граф пока нельзя реализовать: ' + (first.message || 'есть ошибки'),
      fix: first.fix || 'Исправьте ошибки в сборке и проверьте снова.',
      details: checked,
    };
  }
  const target = resolveStructure(root, runtime.structureDir);
  const dir = target.dir;
  const file = target.graphFile;
  const before = readGraph(runtime, root);
  if (before.exists && before.fileCount > 0) {
    if (!overwrite) {
      return {
        status: 409,
        error: 'в проекте уже есть структура (' + before.fileCount + ' файлов)',
        fix: 'Подтвердите перезапись structure/graph.json или уберите старую структуру вручную.',
      };
    }
    const files = fs.readdirSync(dir).filter((name) => name.toLowerCase().endsWith('.json'));
    const foreign = files.filter((name) => name !== 'graph.json');
    if (foreign.length > 0) {
      return {
        status: 409,
        error: 'структура разбита на фрагменты: ' + foreign.join(', '),
        fix: 'Сборщик пишет один файл graph.json. Объедините фрагменты вручную или создайте сборку в пустом проекте.',
      };
    }
  }
  /*
   * Файл хранит маршрут рядом с узлом: ключа models{} и modelAlias в нём нет
   * (0061 D1). Алиас черновика разворачивается здесь, до записи, — иначе файл
   * снова стал бы двусмысленным, а проверка после записи отвергла бы узел как
   * «model без provider».
   */
  const aliases = draft.models && typeof draft.models === 'object' && !Array.isArray(draft.models) ? draft.models : {};
  const clean = buildGraphDocument(draft, aliases);
  const original = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(file, JSON.stringify(clean, null, 2) + '\n', 'utf8');
  } catch (error) {
    return { status: 500, error: 'не удалось записать структуру: ' + (error && error.message ? error.message : 'ошибка'), fix: 'Проверьте права на папку structure/.' };
  }
  /* Ответ сборки несёт ту же ленту: маршруты сверяются с каталогом до ответа. */
  const after = await readGraph(runtime, root);
  if (after.errors.length > 0) {
    try {
      if (original === null) fs.rmSync(file, { force: true });
      else fs.writeFileSync(file, original, 'utf8');
    } catch { /* the error below is enough */ }
    const first = after.errors[0];
    return { status: 409, error: first.message, fix: first.fix || 'Запись отменена: структура не прошла проверку.', details: after };
  }
  /* summary.models — число узлов с моделью: models{} в файле больше нет. */
  return {
    status: 200,
    ok: true,
    file: runtime.structureDir + '/graph.json',
    ...after,
    summary: { ...after.summary, models: nodeModelCount(after.graph) },
  };
}
async function draftCapabilities(runtime, graph) {
  const items = [];
  const add = (level, code, message, fix, node) => items.push({
    level, code, message, fix, ...(node ? { node } : {}),
  });
  const providerName = runtime.providerName || 'spawn';
  const subagents = readRuntimeService(runtime, 'getSubagents');
  const subagentProvider = subagents && typeof subagents.getProvider === 'function' ? subagents.getProvider(providerName) : null;
  if (!subagentProvider) {
    add('error', 'spawn-unavailable',
      'провайдер субагентов «' + providerName + '» не зарегистрирован',
      'Проверьте, что в DSH подключён subagent-spawn-in-process.');
  } else if (!subagentProvider.capabilities || subagentProvider.capabilities.agentOptions !== true) {
    add('error', 'spawn-unavailable',
      'провайдер «' + providerName + '» не умеет agentOptions',
      'Нужен локальный провайдер spawn, иначе модель узла не передать.');
  }

  const llm = readRuntimeService(runtime, 'getLlm');
  if (!llm || typeof llm.listProviders !== 'function') {
    add('error', 'llm-unavailable', 'служба llm недоступна: маршруты моделей не проверить',
      'Проверьте, что плагин LLM загружен, и повторите проверку.');
  } else {
    /*
     * Маршрут черновика живёт в узле: provider + model (+ family). Алиас models{}
     * уже развёрнут при разборе (buildGraph). Пара сверяется с живым каталогом до
     * записи: без этой проверки файл получил бы модель, которой нет в DSH, и
     * сборка падала бы только при запуске узла (0061 D2).
     */
    const catalog = await readModelCatalog(runtime);
    const seen = new Set();
    for (const node of graph.nodes || []) {
      if (!node || typeof node !== 'object') continue;
      const route = {
        provider: routeText(node.provider),
        model: routeText(node.model),
        family: routeText(node.family),
      };
      if (!route.provider && !route.model) continue;
      const key = route.provider + '/' + route.model;
      if (seen.has(key)) continue;
      seen.add(key);
      const refusal = catalogRefusal(runtime, route, catalog);
      if (!refusal) continue;
      add('error', refusal.code,
        'у узла «' + node.id + '» маршрут не принят: ' + refusal.error,
        refusal.fix, node.id);
    }
  }

  const presets = readRuntimeService(runtime, 'getPresets');
  const withPreset = (graph.nodes || []).filter((node) => node.agentPreset);
  if (withPreset.length > 0) {
    if (!presets || typeof presets.resolve !== 'function') {
      add('error', 'preset-unavailable', 'узлы требуют agentPreset, но служба agentPresets недоступна',
        'Проверьте, что плагин пресетов загружен.');
    } else {
      for (const node of withPreset) {
        try {
          const resolved = await presets.resolve(node.agentPreset);
          if (resolved && resolved.broken) {
            add('error', 'preset-broken',
              'пресет «' + node.agentPreset + '» у узла «' + node.id + '» не активируется',
              'Выберите другой пресет или исправьте его объявление.');
          }
        } catch {
          let available = [];
          try { available = (await presets.list()).map((row) => row && row.id).filter(Boolean); } catch { available = []; }
          add('error', 'unknown-preset',
            'пресета «' + node.agentPreset + '» у узла «' + node.id + '» нет в DSH',
            available.length > 0 ? 'Доступны: ' + available.join(', ') + '.' : 'Объявите пресет или уберите agentPreset.');
        }
      }
      if (subagentProvider && (!subagentProvider.capabilities || subagentProvider.capabilities.agentPreset !== true)) {
        add('error', 'preset-unavailable', 'провайдер субагентов не умеет agentPreset',
          'Уберите agentPreset у узлов или используйте локальный spawn.');
      }
    }
  }
  return items;
}

/* Внутренние помощники домена: публичными они не были, api.js их не реэкспортирует. */
export { draftCapabilities, hasDeclaredCoordinator };
