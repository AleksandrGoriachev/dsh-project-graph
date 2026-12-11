/**
 * 0393: маршрут узла — провайдер, модель, алиасы, каталог, ближайшее совпадение.
 *
 * Кластер маршрута переехал из модуля спавна целиком: поведение, коды и тексты
 * отказов прежние. Маршрут — свойство объявления узла и каталога службы llm,
 * поэтому класс только разрешает узел в план и читает каталог: он не решает,
 * можно ли запускать узел (это ворота lib/spawn/Gate*.js) и не пишет записей
 * прогона (это факты lib/spawn/TaskFacts.js).
 *
 * Один экспортируемый класс — один файл (инвариант 3 задания 0393). Чистые
 * помощники без состояния (normalizeCatalog, catalogIds, normalizeKnownProviders,
 * editDistance, nearestProvider) лежат здесь же экспортируемыми функциями: их
 * читают и те, кому класс не нужен.
 *
 * Состояние — в конструкторе: runtime (среда вызывающего, как у Gate и
 * TaskFacts). Каталог читается лениво, в методе readSpawnCatalog: конструктор
 * не трогает службу llm, иначе импорт модуля требовал бы живого рантайма.
 * Методы — resolveNodePlan, readSpawnCatalog, readKnownProviders; модуль спавна
 * держит их прежние имена и сигнатуры.
 */
import { nodeAnchorSpec } from '../anchors.js';
import { CONCURRENCY_MODES } from '../graph.js';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Normalize a catalog into the shape the plan checks. A catalog that is not an
 * object with a providers list is not a catalog: the plan then works as before.
 */
export function normalizeCatalog(catalog) {
  if (!isPlainObject(catalog) || !Array.isArray(catalog.providers)) return null;
  const providers = [];
  for (const row of catalog.providers) {
    if (!isPlainObject(row)) continue;
    const id = text(row.id) || text(row.name);
    if (!id) continue;
    const models = [];
    for (const item of Array.isArray(row.models) ? row.models : []) {
      const rawId = typeof item === 'string' ? text(item) : text(isPlainObject(item) ? item.id : '') || text(isPlainObject(item) ? item.name : '');
      if (!rawId) continue;
      const family = isPlainObject(item) ? text(item.family) : '';
      models.push({ id: rawId, name: isPlainObject(item) ? text(item.name) || rawId : rawId, ...(family ? { family } : {}) });
    }
    providers.push({ id, name: text(row.name) || id, models });
  }
  return { providers };
}

/** Ids of catalog rows for a refusal message; a dash when the list is empty. */
export function catalogIds(rows) {
  const ids = rows.map((row) => row && row.id).filter(Boolean);
  return ids.length > 0 ? ids.join(', ') : '—';
}

/**
 * Known providers of the host runtime as a clean list of names (0139).
 *
 * The catalog proves a route, but it can be unreadable while the runtime still
 * knows which providers it can start. A node provider outside that list has no
 * adapter: the refusal must happen before the spawn, not as NO_ADAPTER inside
 * a live session. Anything that is not a non-empty array of names is "no list":
 * the plan then keeps the old behaviour instead of pretending to know the host.
 */
export function normalizeKnownProviders(list) {
  if (!Array.isArray(list)) return null;
  const ids = [];
  for (const item of list) {
    const id = text(item);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids.length > 0 ? ids : null;
}

/** Levenshtein distance: the hint only needs "close by spelling", not a theory. */
export function editDistance(left, right) {
  let previous = Array.from({ length: right.length + 1 }, (_, index) => index);
  for (let i = 1; i <= left.length; i += 1) {
    const current = [i];
    for (let j = 1; j <= right.length; j += 1) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
    }
    previous = current;
  }
  return previous[right.length];
}

/**
 * Nearest known provider by spelling, for the "did you mean" hint: opencode ->
 * opencode-go. '' when nothing is close enough — a wrong hint is worse than none.
 */
export function nearestProvider(name, ids) {
  const lower = name.toLowerCase();
  let best = '';
  let bestDistance = Infinity;
  for (const id of ids) {
    const distance = editDistance(lower, id.toLowerCase());
    if (distance < bestDistance) {
      bestDistance = distance;
      best = id;
    }
  }
  if (!best) return '';
  const limit = Math.max(2, Math.ceil(Math.max(name.length, best.length) / 3));
  return bestDistance <= limit ? best : '';
}

/** Режим занятости из объявления узла; битое/отсутствующее поле — refuse (0136). */
function concurrencyOf(node) {
  const declared = isPlainObject(node && node.concurrency) ? node.concurrency : null;
  if (!declared) return { mode: 'refuse' };
  const mode = text(declared.mode);
  if (!CONCURRENCY_MODES.includes(mode)) return { mode: 'refuse' };
  if (mode === 'parallel') {
    const max = Number(declared.max);
    return { mode, max: Number.isInteger(max) && max >= 1 && max <= 4 ? max : 1 };
  }
  return { mode };
}

/**
 * Read the llm catalog in the form the plan checks.
 *
 * A missing service, an exception or an asynchronous refusal answers undefined:
 * the route is then taken from the declaration alone, as before. A catalog that
 * is down must not block every run — it only cannot prove the route.
 */
async function readSpawnCatalogOf(runtime) {
  if (!runtime || typeof runtime.getLlm !== 'function') return undefined;
  let llm;
  try {
    llm = runtime.getLlm();
  } catch {
    return undefined;
  }
  if (!llm || typeof llm.listProviders !== 'function' || typeof llm.listModels !== 'function') return undefined;
  let providers;
  try {
    providers = await llm.listProviders();
  } catch {
    return undefined;
  }
  if (!Array.isArray(providers)) return undefined;
  const rows = [];
  for (const provider of providers) {
    if (!isPlainObject(provider)) continue;
    const id = text(provider.id) || text(provider.name);
    if (!id) continue;
    let models;
    try {
      models = await llm.listModels(id);
    } catch {
      return undefined;
    }
    const list = [];
    for (const item of Array.isArray(models) ? models : []) {
      const modelId = typeof item === 'string' ? text(item) : text(isPlainObject(item) ? item.id : '') || text(isPlainObject(item) ? item.name : '');
      if (!modelId) continue;
      const family = isPlainObject(item) ? text(item.family) : '';
      list.push({ id: modelId, name: isPlainObject(item) ? text(item.name) || modelId : modelId, ...(family ? { family } : {}) });
    }
    rows.push({ id, name: text(provider.name) || id, models: list });
  }
  return { providers: rows };
}

/**
 * Known providers from the tool option (0139).
 *
 * The getter wraps the runtime's own list and may answer synchronously or with
 * a promise, like the llm service it reads. A missing getter, an exception or
 * a non-list answers undefined: the plan then proves nothing about the runtime,
 * exactly as before — a guard that cannot answer must not invent refusals.
 */
async function readKnownProvidersOf(getKnownProviders) {
  if (typeof getKnownProviders !== 'function') return undefined;
  let list;
  try {
    list = await getKnownProviders();
  } catch {
    return undefined;
  }
  return normalizeKnownProviders(list) || undefined;
}

/**
 * 0393: маршрут узла — класс с состоянием (runtime).
 *
 * Каталог в конструкторе не читается: readSpawnCatalog обращается к службе llm
 * в момент вызова, поэтому резолвер можно создать до старта прогона и в тестах
 * без живого рантайма. resolveNodePlan остаётся синхронным: каталог и список
 * известных провайдеров ему передаёт вызывающий (их читают методы этого же
 * класса), а проверка маршрута — чистая.
 */
export class RouteResolver {
  constructor(runtime, options = {}) {
    this.runtime = runtime ?? null;
    this.options = isPlainObject(options) ? options : {};
  }

  /**
   * Resolve one node into a route without touching DSH.
   *
   * The route lives in the node: provider + model (+ family). A node of an old
   * graph keeps the alias in models{}: it is expanded only while the node has no
   * provider of its own, and the alias name is kept in modelAlias for the panel.
   *
   * @param graph - the merged, already validated structure.
   * @param nodeId - the node the model asked for.
   * @param options - { catalog, knownProviders } checks the route before a run.
   *   The catalog is checked first and stays the main proof: an unknown
   *   provider/model is a refusal with names, not a crash after the spawn. When
   *   the catalog cannot be read, a non-empty knownProviders list still lets the
   *   plan refuse a provider the runtime has no adapter for (0139), with the list
   *   and the nearest name as a hint. Neither source present keeps the old
   *   behaviour (provider+model in the declaration is enough).
   *   options.anchorsDoc (0305) is the parsed docs/anchors.json, or null when the
   *   project has none: the plan then carries the node's anchor spec. The field
   *   absent (undefined) means the caller only resolves a route — branch and
   *   scheduler — and the plan keeps anchors: null, exactly as before.
   * @returns { ok, node, role, provider, model, family, modelAlias, preset,
   *   anchors } or { ok: false, code, message }. anchors — null when
   *   options.anchorsDoc was not given, otherwise [{ id, claim, check }] in the
   *   node's input order; a spec that cannot be built is a refusal
   *   code 'anchors-spec', never a partial list.
   */
  resolveNodePlan(graph, nodeId, options = {}) {
    const nodes = Array.isArray(graph && graph.nodes) ? graph.nodes : [];
    const models = isPlainObject(graph && graph.models) ? graph.models : {};
    const id = typeof nodeId === 'string' ? nodeId.trim() : '';
    if (!id) return { ok: false, code: 'unknown-node', message: 'не указан узел структуры' };
    const node = nodes.find((item) => item && item.id === id);
    if (!node) {
      return {
        ok: false,
        code: 'unknown-node',
        message: 'узла «' + id + '» нет в структуре проекта: проверьте id или добавьте узел в structure/*.json',
      };
    }
    const declaredProvider = text(node.provider);
    const declaredModel = text(node.model);
    if (!declaredModel) {
      return {
        ok: false,
        code: 'node-without-model',
        message: 'у узла «' + id + '» не задана модель: укажите provider и model прямо в узле, иначе порождать агента не на чем',
      };
    }
    let provider = declaredProvider;
    let model = '';
    let family = text(node.family);
    let modelAlias = text(node.modelAlias) || null;
    /*
     * Прямой маршрут: provider+model узла. Алиас читается только тогда, когда
     * provider не задан, — иначе старый models{} перетёр бы прямое объявление.
     * modelAlias из миграции графа остаётся в ответе для совместимости панели.
     */
    if (declaredProvider) {
      model = declaredModel;
    } else {
      const aliasEntry = Object.hasOwn(models, declaredModel) ? models[declaredModel] : null;
      if (!isPlainObject(aliasEntry) || !text(aliasEntry.provider) || !text(aliasEntry.model)) {
        return {
          ok: false,
          code: 'node-without-model',
          message: 'у узла «' + id + '» model «' + declaredModel + '» задан без provider, и алиаса '
            + '«' + declaredModel + '» нет в models: укажите provider и model прямо в узле',
        };
      }
      modelAlias = modelAlias || declaredModel;
      provider = text(aliasEntry.provider);
      model = text(aliasEntry.model);
      if (!family) family = text(aliasEntry.family);
    }
    if (!provider || !model) {
      return {
        ok: false,
        code: 'node-without-model',
        message: 'у узла «' + id + '» маршрут неполон: нужны provider и model',
      };
    }
    /*
     * Каталог службы llm — проверка ДО запуска: провайдер и модель называются в
     * отказе вместе со списком доступного. Без каталога вопрос не доказан, и
     * план по-прежнему строится по объявлению.
     */
    const catalog = normalizeCatalog(options && options.catalog);
    if (catalog) {
      const providerRow = catalog.providers.find((row) => row.id === provider || row.name === provider);
      if (!providerRow) {
        return {
          ok: false,
          code: 'provider-missing',
          message: 'провайдера «' + provider + '» нет в каталоге моделей службы llm; доступны: '
            + catalogIds(catalog.providers),
        };
      }
      const modelRow = providerRow.models.find((row) => row.id === model || row.name === model);
      if (!modelRow) {
        return {
          ok: false,
          code: 'model-missing',
          message: 'у провайдера «' + providerRow.id + '» нет модели «' + model + '»; в каталоге: '
            + catalogIds(providerRow.models),
        };
      }
      if (!family && modelRow.family) family = modelRow.family;
    } else {
      /*
       * 0139: каталога нет — но список провайдеров рантайма есть. Провайдер вне
       * списка не имеет адаптера: отказ до запуска, иначе узел родится и упадёт
       * NO_ADAPTER уже в сессии. Каталог, когда он прочитан, главнее и сюда не
       * пускает: его проверка выше уже сказала своё слово.
       */
      const known = normalizeKnownProviders(options && options.knownProviders);
      if (known && !known.includes(provider)) {
        const hint = nearestProvider(provider, known);
        return {
          ok: false,
          code: 'provider-missing',
          message: 'провайдера «' + provider + '» нет среди известных провайдеров DSH; доступны: '
            + known.join(', ')
            + (hint ? '. Возможно, имелся в виду «' + hint + '»' : '')
            + '. Проверьте provider узла «' + id + '»: без адаптера узел упадёт уже в сессии',
        };
      }
    }
    /*
     * 0305: якоря входа узла. Отсутствие поля options.anchorsDoc отличает «маршрут
     * без спеки» (branch/scheduler, plan.anchors = null) от «документа нет»
     * (null): узел с непустым входом обязан отказать, иначе ребёнок получил бы
     * спеку без claim/check, то есть без предмета проверки.
     */
    let anchors = null;
    if (options && options.anchorsDoc !== undefined) {
      const anchorsSpec = nodeAnchorSpec(options.anchorsDoc, node);
      if (!anchorsSpec.ok) {
        return {
          ok: false,
          code: 'anchors-spec',
          message: 'спека якорей узла «' + id + '» не собрана: ' + anchorsSpec.errors.join('; ')
            + '. Запуск не начат: узел не может проверять то, чего не видит (fail-closed).',
        };
      }
      anchors = anchorsSpec.anchors;
    }
    return {
      ok: true,
      node: node.id,
      role: node.role || null,
      /*
       * 0137: назначение и спека узла едут в плане. Промпт ребёнка собирается из
       * них тем же построителем, что и у run-ветки: запуск не перечитывает
       * структуру, а узел узнаёт роль и Definition of Done из своего объявления.
       */
      brief: text(node.brief) || null,
      spec: text(node.prompt) || null,
      /* 0305: якоря входа едут в плане рядом со спекой; null — спека не запрошена. */
      anchors,
      modelAlias,
      provider,
      model,
      family: family || null,
      preset: node.agentPreset || null,
      /* 0136: дисциплина узла едет в плане — запуск не перечитывает структуру. */
      concurrency: concurrencyOf(node),
    };
  }

  /**
   * Каталог службы llm в форме, которую проверяет план. Читается здесь, а не в
   * конструкторе: недоступная служба — это отсутствие каталога, а не отказ.
   */
  async readSpawnCatalog() {
    return readSpawnCatalogOf(this.runtime);
  }

  /**
   * Известные провайдеры рантайма из геттера инструмента (0139); лениво, как и
   * каталог: значение читается в момент вызова.
   */
  async readKnownProviders(getKnownProviders) {
    return readKnownProvidersOf(getKnownProviders);
  }
}
