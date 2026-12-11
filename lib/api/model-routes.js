/**
 * Домен моделей и маршрутов: каталог службы llm, проверка доступности пары
 * provider/model и привязка маршрутов к узлам (задание 0602).
 *
 * Тела перенесены из lib/api.js дословно: те же проверки, те же коды и тексты
 * отказов, та же семантика каталога. api.js остаётся проводкой: импортирует
 * этот модуль, сохраняет публичный экспорт checkModelAvailability и держит
 * регистрацию читателя графа (setGraphReader) — она зовёт readGraphStructure,
 * который живёт в api.js.
 *
 * Помощники рантайма (служба llm, текст причины, местная отметка времени)
 * остались в api.js: модуль получает их регистрацией setModelRouteDeps при
 * загрузке — тот же приём, что apiDeps у api-release. Поэтому импортов у
 * модуля нет и цикла импортов тоже: маршруты читают переданный рантайм и в
 * файловую систему не ходят.
 */

/*
 * 0602: помощники api.js. Регистрация вместо импорта: модуль не тянет api.js,
 * цикла импортов нет. До регистрации вызов невозможен: внешние потребители
 * получают api.js уже исполненным — тот же контракт, что у apiDeps.
 */
let modelDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setModelRouteDeps(deps) {
  modelDepsRecord = deps;
}

function modelDeps() {
  if (!modelDepsRecord) throw new Error('api/model-routes: api.js не зарегистрировал помощников');
  return modelDepsRecord;
}

function readRuntimeService(runtime, name) { return modelDeps().readRuntimeService(runtime, name); }

function reasonOf(error) { return modelDeps().reasonOf(error); }

function localStamp(date) { return modelDeps().localStamp(date); }

/** Строка маршрута: в файле и каталоге живут простые строки без пробелов по краям. */
function routeText(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Число узлов с моделью: summary.models считается по прямым полям, а не по models{}. */
function nodeModelCount(graph) {
  const nodes = graph && Array.isArray(graph.nodes) ? graph.nodes : [];
  return nodes.filter((node) => node && routeText(node.model)).length;
}

/** Карта старых алиасов `models{}` из уже прочитанного графа. */
function aliasMap(before) {
  const models = before && before.graph ? before.graph.models : null;
  return models && typeof models === 'object' && !Array.isArray(models) ? models : {};
}

/**
 * Маршрут узла к записи: provider + model (+ family).
 *
 * Панель и новые вызовы передают прямые поля. Старый вызов мог передать только
 * `model` с именем алиаса models{}: он разворачивается здесь, потому что файл
 * больше не хранит алиасов (решение 0050 D1). Если provider передан явно, model —
 * идентификатор модели, а не алиас.
 */
function nodeRoute(provider, model, family, aliases, explicitProvider) {
  let nextProvider = routeText(provider);
  let nextModel = routeText(model);
  let nextFamily = routeText(family);
  if (!explicitProvider && !nextProvider && nextModel && aliases && Object.hasOwn(aliases, nextModel)) {
    const route = aliases[nextModel];
    if (route && typeof route === 'object' && !Array.isArray(route)) {
      nextProvider = routeText(route.provider);
      nextModel = routeText(route.model);
      nextFamily = nextFamily || routeText(route.family);
    }
  }
  return { provider: nextProvider, model: nextModel, family: nextFamily };
}

/**
 * Развернуть model-алиас в прямую пару, если provider не передан явно (0050).
 *
 * Один помощник на правку узла и на её предварительную проверку: алиас,
 * развёрнутый в файле, обязан быть развёрнут и в проверяемом маршруте.
 */
function expandRoutePatch(patch, aliases) {
  if (!Object.hasOwn(patch, 'provider') && patch.model && Object.hasOwn(aliases, patch.model)) {
    const aliasRoute = aliases[patch.model];
    if (aliasRoute && typeof aliasRoute === 'object' && !Array.isArray(aliasRoute)) {
      patch.provider = routeText(aliasRoute.provider);
      patch.model = routeText(aliasRoute.model);
      patch.family = routeText(aliasRoute.family) || routeText(patch.family);
    }
  }
  return patch;
}

/**
 * 0291: маршрут, который этот же запрос запишет в узел.
 *
 * Проверка доступности живёт в HTTP-маршруте и обязана видеть ту же пару, что
 * уйдёт в файл: развёрнутый алиас и нетронутые поля правки. Один расчёт на
 * проверку и на запись — иначе DSH проверял бы одно, а файл получал другое.
 *
 * @param action - 'add' | 'update'.
 * @param before - граф, уже прочитанный до записи (алиасы и текущий узел).
 * @param input - тело запроса узла.
 * @returns {{provider: string, model: string, family: string}}
 */
function plannedNodeRoute(action, before, input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const aliases = aliasMap(before);
  if (action !== 'update') {
    return nodeRoute(source.provider, source.model, source.family, aliases, Object.hasOwn(source, 'provider'));
  }
  const nodes = before && before.graph && Array.isArray(before.graph.nodes) ? before.graph.nodes : [];
  const node = nodes.find((item) => item && item.id === routeText(source.id)) || null;
  /* Узла нет — updateNode откажет сам, проверять доступность нечего. */
  if (!node) return { provider: '', model: '', family: '' };
  const patch = {};
  for (const field of ['provider', 'model', 'family']) {
    if (Object.hasOwn(source, field)) patch[field] = routeText(source[field]);
  }
  expandRoutePatch(patch, aliases);
  return {
    provider: Object.hasOwn(patch, 'provider') ? patch.provider : routeText(node.provider),
    model: Object.hasOwn(patch, 'model') ? patch.model : routeText(node.model),
    family: Object.hasOwn(patch, 'family') ? patch.family : routeText(node.family),
  };
}

/** Провайдеры живого каталога: массив или ответ `{ ok, providers }`. */
function catalogProviders(catalog) {
  if (Array.isArray(catalog)) return catalog;
  if (catalog && catalog.ok === true && Array.isArray(catalog.providers)) return catalog.providers;
  return null;
}

/**
 * Проверка маршрута по живому каталогу ДО записи (решение 0050 D2).
 *
 * Отказ называет то, что человек выбрал, и то, что доступно: провайдера нет —
 * provider-missing, модели нет — model-missing, каталог не прочитан —
 * catalog-unavailable. «Сохранить как есть» здесь нет: непроверенный маршрут
 * выглядел бы рабочим, а запуск упал бы позже.
 */
function catalogRefusal(runtime, route, catalog) {
  if (!route.provider && !route.model) return null;
  const source = catalog === undefined ? readModelCatalogNow(runtime) : catalog;
  const providers = catalogProviders(source);
  if (!providers) {
    const reason = source && source.reason
      ? source.reason
      : (source && source.pending ? 'каталог моделей читается службой llm асинхронно' : 'служба llm не ответила');
    return {
      status: 400,
      code: 'catalog-unavailable',
      error: 'каталог моделей недоступен: ' + reason,
      fix: 'Проверьте, что плагин LLM загружен и отвечает, затем повторите сохранение: '
        + 'без живого каталога маршрут узла не проверить.',
    };
  }
  const providerIds = providers.map((row) => routeText(row && row.id)).filter(Boolean);
  const providerRow = providers.find((row) => row && routeText(row.id) === route.provider) || null;
  if (!providerRow) {
    return {
      status: 400,
      code: 'provider-missing',
      error: route.provider
        ? 'провайдера «' + route.provider + '» нет в каталоге службы llm'
        : 'модель «' + route.model + '» не сохраняется: у неё не задан провайдер',
      fix: 'Доступные провайдеры: ' + (providerIds.length > 0 ? providerIds.join(', ') : 'ни одного')
        + '. Выберите провайдера из списка — неизвестный каталогу маршрут не сохраняется.',
    };
  }
  const models = Array.isArray(providerRow.models) ? providerRow.models : [];
  const modelIds = models.map((row) => routeText(row && row.id)).filter(Boolean);
  if (!route.model) {
    return {
      status: 400,
      code: 'model-missing',
      error: 'у провайдера «' + route.provider + '» не выбрана модель: сохранение без модели не проверить',
      fix: 'Выберите модель из списка: доступны ' + (modelIds.length > 0 ? modelIds.join(', ') : '—') + '.',
    };
  }
  if (!models.some((row) => row && routeText(row.id) === route.model)) {
    return {
      status: 400,
      code: 'model-missing',
      error: 'модели «' + route.model + '» нет у провайдера «' + route.provider + '»',
      fix: modelIds.length > 0
        ? 'Доступные модели: ' + modelIds.join(', ') + '. Выберите модель из списка — пропавшая не заменяется другой.'
        : 'У провайдера «' + route.provider + '» нет объявленных моделей: выберите другого провайдера.',
    };
  }
  return null;
}

/**
 * 0291: может ли эта служба llm проверить маршрут вообще.
 *
 * Настоящая служба DSH реализует resolveCallConfig — тогда проверка
 * обязательна, и её отказ останавливает запись. Служба-стенд, изображающая
 * только каталог, проверить маршрут не умеет: отказ «служба недоступна» на
 * пустом месте был бы неправдой, а каталог маршрут уже проверил. Такому
 * стенду остаётся каталог, и ответ панели честно говорит verified:false.
 *
 * @returns {{present: boolean, canVerify: boolean}}
 */
function availabilityVerifier(runtime) {
  const llm = readRuntimeService(runtime, 'getLlm');
  return {
    present: Boolean(llm),
    canVerify: Boolean(llm && typeof llm.resolveCallConfig === 'function'),
  };
}

/**
 * 0291: доступность LLM для пары provider/model — до сохранения настроек узла.
 *
 * Каталог отвечает «модель объявлена», а не «DSH её обслужит»: сломанный ключ,
 * выключенный провайдер или недоступный адаптер всплывают только при запуске.
 * Поэтому маршрут разрешается той же службой llm, что и запуск узла
 * (llm.resolveCallConfig), а её отказ возвращается человеку как
 * model-unavailable с текстом службы — не выдуманное «нельзя».
 *
 * Неполная пара проверку не проходит: provider и model обязательны оба.
 * Отсутствие самой службы — llm-unavailable с рецептом; каталог эту проверку
 * не подменяет.
 *
 * @param runtime - графовый runtime (getLlm).
 * @param provider - провайдер выбранного маршрута.
 * @param model - модель выбранного маршрута.
 * @param signal - AbortSignal вызывающего (необязательный).
 * @returns `{ ok: true }` либо `{ ok: false, code, error, fix }`.
 */
/**
 * 0291: ответ на проверку доступности — общий для GET (панель) и POST
 * action=check. Ничего не пишет: только спрашивает службу llm.
 *
 * @returns {Promise<{status: number, body: object}>}
 */
async function nodeAvailabilityVerdict(runtime, provider, model) {
  const wantedProvider = routeText(provider);
  const wantedModel = routeText(model);
  /*
   * Стенд без resolveCallConfig проверить не может: ответ называет это прямо
   * (verified:false), а не выдаёт каталог за проверку.
   */
  const verifier = availabilityVerifier(runtime);
  if (verifier.present && !verifier.canVerify) {
    return {
      status: 200,
      body: {
        ok: true,
        verified: false,
        provider: wantedProvider,
        model: wantedModel,
        note: 'служба llm не умеет resolveCallConfig: маршрут проверен только каталогом',
      },
    };
  }
  const verdict = await checkModelAvailability(runtime, wantedProvider, wantedModel);
  if (!verdict.ok) {
    return {
      status: 400,
      body: { ok: false, code: verdict.code, error: verdict.error, fix: verdict.fix },
    };
  }
  return { status: 200, body: { ok: true, verified: true, provider: wantedProvider, model: wantedModel } };
}

export async function checkModelAvailability(runtime, provider, model, signal) {
  const wantedProvider = routeText(provider);
  const wantedModel = routeText(model);
  if (!wantedProvider || !wantedModel) {
    return {
      ok: false,
      code: 'model-unavailable',
      error: 'маршрут узла неполон: нужны и провайдер, и модель'
        + (wantedProvider ? ' (провайдер «' + wantedProvider + '»)' : '')
        + (wantedModel ? ' (модель «' + wantedModel + '»)' : ''),
      fix: 'Выберите провайдера и модель из живого каталога: половинчатый маршрут DSH не обслужит.',
    };
  }
  const llm = readRuntimeService(runtime, 'getLlm');
  if (!llm || typeof llm.resolveCallConfig !== 'function') {
    return {
      ok: false,
      code: 'llm-unavailable',
      error: 'служба llm недоступна: маршрут «' + wantedProvider + '/' + wantedModel
        + '» нельзя проверить через DSH',
      fix: 'Проверьте, что плагин LLM загружен и отвечает, затем повторите: непроверенный маршрут не сохраняется.',
    };
  }
  try {
    await llm.resolveCallConfig({ provider: wantedProvider, model: wantedModel }, signal);
    return { ok: true };
  } catch (error) {
    /*
     * Отказ службы — данные, а не исключение: панель показывает его текст.
     * Список провайдеров — подсказка, а не причина отказа; его молчание
     * отказа не отменяет.
     */
    let available = '';
    try {
      if (typeof llm.listProviders === 'function') {
        const rows = await llm.listProviders();
        if (Array.isArray(rows)) {
          available = rows.map((row) => routeText(row && (row.id || row.name))).filter(Boolean).join(', ');
        }
      }
    } catch {
      /* подсказка не обязана быть */
    }
    return {
      ok: false,
      code: 'model-unavailable',
      error: 'DSH не даёт маршрут «' + wantedProvider + '/' + wantedModel + '»: ' + reasonOf(error)
        + (available ? '; провайдеры в каталоге: ' + available : ''),
      fix: 'Выберите модель, которую обслуживает DSH: отказ службы означает, что узел упал бы при запуске. '
        + 'Проверьте ключ и доступность провайдера или выберите другую пару.',
    };
  }
}

/*
 * Каталог моделей службы llm — единственный источник правды о том, какая
 * модель реально доступна. Панель не спрашивает провайдера напрямую и не
 * запоминает прошлый ответ: маршрут узла сверяется с каталогом на момент
 * чтения структуры. Ошибка службы не роняет чтение — она возвращается как
 * отказ с причиной, и маршрут получает статус unknown.
 */
function catalogProvider(row) {
  if (!row || typeof row.id !== 'string' || !row.id.trim()) return null;
  const id = row.id.trim();
  return {
    id,
    name: typeof row.name === 'string' && row.name.trim() ? row.name.trim() : id,
    models: [],
  };
}

function catalogModel(row) {
  if (!row || typeof row.id !== 'string' || !row.id.trim()) return null;
  return {
    id: row.id.trim(),
    ...(typeof row.name === 'string' && row.name.trim() ? { name: row.name.trim() } : {}),
    ...(typeof row.family === 'string' && row.family.trim() ? { family: row.family.trim() } : {}),
  };
}

/** Каталог провайдеров и моделей службы llm; отказ службы — данные, а не исключение. */
async function readModelCatalog(runtime) {
  const llm = readRuntimeService(runtime, 'getLlm');
  if (!llm || typeof llm.listProviders !== 'function') {
    return { ok: false, at: localStamp(), providers: [], reason: 'служба llm не подключена' };
  }
  if (typeof llm.listModels !== 'function') {
    return { ok: false, at: localStamp(), providers: [], reason: 'служба llm не умеет listModels' };
  }
  let providers;
  try {
    providers = await llm.listProviders();
  } catch (error) {
    return { ok: false, at: localStamp(), providers: [], reason: 'служба llm не ответила: ' + reasonOf(error) };
  }
  if (!Array.isArray(providers)) {
    return { ok: false, at: localStamp(), providers: [], reason: 'служба llm вернула не список провайдеров' };
  }
  const rows = [];
  for (const provider of providers) {
    const row = catalogProvider(provider);
    if (!row) continue;
    let models;
    try {
      models = await llm.listModels(row.id);
    } catch (error) {
      return {
        ok: false,
        at: localStamp(),
        providers: [],
        reason: 'каталог моделей провайдера «' + row.id + '» не прочитан: ' + reasonOf(error),
      };
    }
    row.models = (Array.isArray(models) ? models : []).map(catalogModel).filter(Boolean);
    rows.push(row);
  }
  return { ok: true, at: localStamp(), providers: rows, reason: '' };
}

/**
 * Синхронная попытка прочитать тот же каталог.
 *
 * readGraph остаётся синхронным: его читают раскладка, планировщик и файловые
 * помощники задолго до того, как служба llm ответит. Служба, которая отвечает
 * промисами, синхронно не читается — такой ответ честно помечается pending, а
 * не выдаётся за каталог: иначе панель показала бы available там, где ничего
 * не проверено.
 */
function readModelCatalogNow(runtime) {
  const llm = readRuntimeService(runtime, 'getLlm');
  if (!llm || typeof llm.listProviders !== 'function') {
    return { ok: false, pending: false, at: localStamp(), providers: [], reason: 'служба llm не подключена' };
  }
  if (typeof llm.listModels !== 'function') {
    return { ok: false, pending: false, at: localStamp(), providers: [], reason: 'служба llm не умеет listModels' };
  }
  let providers;
  try {
    providers = llm.listProviders();
  } catch (error) {
    return { ok: false, pending: false, at: localStamp(), providers: [], reason: 'служба llm не ответила: ' + reasonOf(error) };
  }
  if (providers && typeof providers.then === 'function') {
    /* Отказ прочитает ожидающий вызов; без этого промис остался бы необработанным. */
    providers.catch(() => {});
    return { ok: false, pending: true, at: localStamp(), providers: [], reason: 'каталог моделей читается службой llm асинхронно' };
  }
  if (!Array.isArray(providers)) {
    return { ok: false, pending: false, at: localStamp(), providers: [], reason: 'служба llm вернула не список провайдеров' };
  }
  const rows = [];
  for (const provider of providers) {
    const row = catalogProvider(provider);
    if (!row) continue;
    let models;
    try {
      models = llm.listModels(row.id);
    } catch (error) {
      return {
        ok: false,
        pending: false,
        at: localStamp(),
        providers: [],
        reason: 'каталог моделей провайдера «' + row.id + '» не прочитан: ' + reasonOf(error),
      };
    }
    if (models && typeof models.then === 'function') {
      models.catch(() => {});
      return { ok: false, pending: true, at: localStamp(), providers: [], reason: 'каталог моделей читается службой llm асинхронно' };
    }
    row.models = (Array.isArray(models) ? models : []).map(catalogModel).filter(Boolean);
    rows.push(row);
  }
  return { ok: true, pending: false, at: localStamp(), providers: rows, reason: '' };
}

/**
 * Маршрут узла для ленты: объявленное имя + разрешённые provider/model.
 *
 * Решение 0054 (D5): после миграции графа node.model — идентификатор модели,
 * а объявленный маршрут хранится в node.modelAlias. Поэтому alias берётся из
 * modelAlias (иначе — прямая пара provider/model строкой), а provider/model —
 * из прямых полей узла, а не из models[alias]. models[alias] остаётся запасным
 * чтением для графа, который ещё не мигрирован (сырой вызов без buildGraph).
 *
 * Статус по-прежнему решает каталог службы llm: available|missing|unknown.
 * Дефолт не подставляется: узел без модели получает modelRoute: null.
 */
function modelRouteFor(node, models, catalog) {
  if (!node || typeof node !== 'object' || Array.isArray(node)) return null;
  let provider = typeof node.provider === 'string' ? node.provider.trim() : '';
  let model = typeof node.model === 'string' ? node.model.trim() : '';
  let family = typeof node.family === 'string' ? node.family.trim() : '';
  if (!provider && !model) return null;
  const declaredAlias = typeof node.modelAlias === 'string' ? node.modelAlias.trim() : '';
  /*
   * Старый граф до миграции: узел ссылается на алиас, а прямых полей нет.
   * Такое чтение остаётся рабочим — лента не делает вид, что маршрута нет.
   */
  let legacyAlias = '';
  if (!provider && model && models && Object.hasOwn(models, model)) {
    const declared = models[model];
    if (declared && typeof declared === 'object') {
      legacyAlias = model;
      provider = typeof declared.provider === 'string' ? declared.provider.trim() : '';
      model = typeof declared.model === 'string' ? declared.model.trim() : '';
      if (!family && typeof declared.family === 'string') family = declared.family.trim();
    }
  }
  const alias = declaredAlias || legacyAlias
    || (provider && model ? provider + '/' + model : model || provider);
  const route = { alias: alias || null, provider: provider || null, model: model || null, family: family || null };
  if (!provider || !model) {
    return { ...route, status: 'unknown', reason: 'алиас «' + (alias || '') + '» не объявлен в models' };
  }
  if (!catalog || catalog.ok !== true) {
    return { ...route, status: 'unknown', reason: (catalog && catalog.reason) || 'каталог моделей недоступен' };
  }
  const providerRow = catalog.providers.find((item) => item.id === provider);
  if (!providerRow) {
    return { ...route, status: 'missing', reason: 'провайдера «' + provider + '» нет в каталоге службы llm' };
  }
  const modelRow = providerRow.models.find((item) => item.id === model);
  if (!modelRow) {
    return { ...route, status: 'missing', reason: 'модели «' + model + '» нет у провайдера «' + provider + '» в каталоге службы llm' };
  }
  return { ...route, family: family || modelRow.family || null, status: 'available' };
}

/** Каждому узлу — маршрут на момент чтения; прежние поля узла не меняются. */
function applyModelRoutes(payload, catalog) {
  const graph = payload && payload.graph;
  if (!graph || !Array.isArray(graph.nodes)) return payload;
  const models = graph.models && typeof graph.models === 'object' ? graph.models : {};
  for (const node of graph.nodes) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    node.modelRoute = modelRouteFor(node, models, catalog);
  }
  return payload;
}

/**
 * Дополнить ленту маршрутами и дать ожидающему читателю точный статус.
 *
 * Синхронный читатель получает то, что доказано синхронно. Если служба llm
 * отвечает промисами, у ленты появляется ненавязчивое завершение (не
 * перечисляемое свойство then): await readGraph(...) дожидается каталога и
 * получает available/missing, а синхронный доступ к payload.graph остаётся
 * прежним. Завершение не бросает: сбой службы оставляет честный unknown.
 */
function attachModelRoutes(payload, runtime) {
  const immediate = readModelCatalogNow(runtime);
  applyModelRoutes(payload, immediate);
  if (!immediate.pending) return payload;
  let completion = null;
  Object.defineProperty(payload, 'then', {
    configurable: true,
    enumerable: false,
    writable: true,
    value(resolve, reject) {
      if (!completion) {
        completion = (async () => {
          try {
            applyModelRoutes(payload, await readModelCatalog(runtime));
          } catch {
            /* синхронный статус честнее выдуманного: ошибку службы уже видно в reason */
          }
        })();
      }
      completion.then(() => {
        /* Сначала снять завершение, потом отдать ленту: иначе ожидание уйдёт в себя. */
        delete payload.then;
        resolve(payload);
      }, reject);
    },
  });
  return payload;
}

/*
 * 0602: имена, которые api.js берёт из домена. checkModelAvailability и
 * setModelRouteDeps объявлены выше через export — здесь остальные: проводка
 * читает их, не повторяя тела.
 */
export {
  aliasMap, attachModelRoutes, availabilityVerifier, catalogRefusal, expandRoutePatch,
  nodeAvailabilityVerdict, nodeModelCount, nodeRoute, plannedNodeRoute, readModelCatalog, routeText,
};
