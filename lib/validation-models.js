/**
 * Проверки провайдеров и моделей узлов (задание 0581).
 *
 * Вынесены из lib/structure-validator.js без изменения поведения: тексты
 * находок, коды (provider-missing, model-missing), severity и порядок один в
 * один как были. Модуль не импортирует валидатор — цикла нет; общие
 * помощники (finding, choice, text, isPlainObject, allowUnknownList) берутся
 * из lib/validation-shared.js, класс узла — из lib/node-classes.js.
 */
import { isCoordinatorNode } from './graph.js';
import { monitorCoveredInStructure, monitorUncoveredNotice } from './schedule.js';
import { allowUnknownList, choice, finding, isPlainObject, text } from './validation-shared.js';
import { nodeClassOf } from './node-classes.js';

/** Находки по провайдерам и моделям (решение D2 задания 0161). */
function modelFindings(graph, nodes, options) {
  const findings = [];
  const known = knownProviderList(options && options.knownProviders);
  /*
   * 0167: каталог моделей приходит отдельной картой «провайдер -> [модели]».
   * Список провайдеров без каталога оставляет прежнюю проверку: модель узла
   * сверять не с чем, и находка не выдумывается.
   */
  const catalog = modelCatalog(options && options.models);
  const allowed = allowUnknownList(options && options.allowUnknownModel);
  const strict = options && options.forceModelCheck === true;
  /* 0379: связи нужны, чтобы отличить запускаемый узел от черновика. */
  const edges = (Array.isArray(graph && graph.edges) ? graph.edges : [])
    .filter((edge) => isPlainObject(edge));
  /* Каталог сам по себе перечисляет известных провайдеров (0379). */
  const catalogProviders = catalog ? [...catalog.keys()] : null;
  for (const node of nodes) {
    const route = routeOf(graph, node);
    const launchable = isLaunchableNode(node, edges);
    /*
     * Разрешение узла (D2 задания 0167): находка о модели остаётся, но её
     * severity — warning: узел осознанно оставлен живым, пока модель не
     * появится в каталоге. Разрешение не отменяет проверку провайдера.
     */
    const tolerated = allowed.includes('*') || allowed.includes(node.id);
    const tolerance = tolerated
      ? '. Узел «' + node.id + '» разрешён в allowUnknownModel: запуск не блокируется'
      : '';
    if (!route.provider) {
      /* 0476: безмодельные служебные узлы не требуют provider; 0665: и уборщик тоже. */
      if (nodeClassOf(node).classId === 'timekeeper' || nodeClassOf(node).classId === 'janitor') continue;
      /* 0379: каталог называет известных провайдеров; неявный координатор — карточка чтения, о ней молчим. */
      const available = known || (node.implicit ? null : catalogProviders);
      if (!available) continue;
      findings.push(finding('provider-missing', strict ? 'error' : 'warning',
        'у узла «' + node.id + '» не задано поле provider: маршрут модели неполон — агента не из чего порождать.'
          + ' Допустимые значения provider: ' + available.join(', ')
          + '. Запишите provider узла или алиас models{} одним из этих значений',
        {
          node: node.id,
          fix: choice('Выберите провайдера из доступных и запишите его в provider узла: ' + available.join(', ')),
        }));
      continue;
    }
    if (!route.model) {
      if (nodeClassOf(node).classId === 'timekeeper' || nodeClassOf(node).classId === 'janitor') continue;
      if (!strict || (!known && !catalog)) continue;
      /* 0379: пустое model — не «модель вне каталога»; запускаемый узел получает error. */
      const catalogModels = catalog ? (catalog.get(route.provider) || []) : [];
      const example = catalogModels[0] || 'deepseek-v4.1-flash';
      const severity = tolerated && !launchable ? 'warning' : 'error';
      const parts = [
        'у узла «' + node.id + '» не задано поле model: провайдер «' + route.provider + '» известен, а модели нет',
        'Укажите model, например «' + example + '»',
      ];
      if (launchable) {
        parts.push('Последствие: маршрут без модели не собирается — узел не запускается');
      } else if (severity === 'warning') {
        parts.push('Узел без роли или без связей не запускается, поэтому пустое поле пока предупреждение');
      }
      if (tolerated && launchable) {
        parts.push('Разрешение allowUnknownModel пустое поле не покрывает: оно про модель вне каталога');
      }
      if (severity === 'error' && strict) {
        parts.push('Принудительная проверка включена: запуск узла заблокирован, пока поле model пусто');
      }
      findings.push(finding('model-missing', severity,
        parts.join('. ') + '.',
        {
          node: node.id,
          fix: choice('Укажите model узла из моделей провайдера «' + route.provider + '»'
            + (catalogModels.length > 0 ? ': ' + catalogModels.join(', ') : '')),
        }));
      continue;
    }
    /* 0167: каталог сам доказывает провайдера; список провайдеров нужен там, где каталога нет. */
    if (known && !known.includes(route.provider)) {
      const hint = nearestProvider(route.provider, known);
      const severity = strict ? 'error' : 'warning';
      const tail = strict
        ? '. Принудительная проверка включена: запуск узла заблокирован, пока провайдер не исправлен'
        : '. Принудительная проверка выключена: запуск не блокируется, но провайдер без адаптера упадёт в сессии';
      findings.push(finding('provider-missing', severity,
        'провайдера «' + route.provider + '» нет среди известных DSH; доступны: ' + known.join(', ')
          + (hint ? '. Возможно, имелся в виду «' + hint + '»' : '') + tail,
        { node: node.id, fix: choice('Замените provider узла на одного из известных: ' + known.join(', ')) }));
      continue;
    }
    /*
     * 0379: списка провайдеров нет, но каталог есть — сверяем с каталогом.
     * Провайдера нет в каталоге — provider-missing с допустимыми значениями
     * и ближайшим совпадением, а не тишина.
     */
    if (!known && catalogProviders && !node.implicit && !catalogProviders.includes(route.provider)) {
      const hint = nearestProvider(route.provider, catalogProviders);
      const tail = strict
        ? '. Принудительная проверка включена: запуск узла заблокирован, пока провайдер не исправлен'
        : '. Принудительная проверка выключена: запуск не блокируется, но провайдер без адаптера упадёт в сессии';
      findings.push(finding('provider-missing', strict ? 'error' : 'warning',
        'у узла «' + node.id + '» поле provider = «' + route.provider + '», но в каталоге моделей такого провайдера нет.'
          + ' Допустимые значения provider: ' + catalogProviders.join(', ')
          + (hint ? '. Возможно, имелся в виду «' + hint + '»' : '') + tail,
        {
          node: node.id,
          fix: choice('Замените provider узла на одного из каталога: ' + catalogProviders.join(', ')),
        }));
      continue;
    }
    const knownModels = catalog ? catalog.get(route.provider) : null;
    if (!strict || !knownModels || knownModels.length === 0) continue;
    if (knownModels.includes(route.model)) continue;
    const hint = nearestProvider(route.model, knownModels);
    findings.push(finding('model-missing', tolerated ? 'warning' : 'error',
      'модели «' + route.model + '» нет у провайдера «' + route.provider + '» в каталоге DSH; доступны: '
        + knownModels.join(', ')
        + (hint ? '. Возможно, имелась в виду «' + hint + '»' : '')
        + (tolerated
          ? tolerance
          : '. Принудительная проверка включена: запуск узла заблокирован, пока модель не исправлена'),
      {
        node: node.id,
        fix: choice('Укажите model узла из моделей провайдера «' + route.provider + '»: ' + knownModels.join(', ')),
      }));
  }
  return findings;
}

/**
 * 0582: непокрытие монитора — находка, а не тайна журнала таймкипера.
 *
 * «Покрывает» проверяется тем же предикатом, что у уведомления
 * (monitorEntryForModel из lib/schedule.js): второго определения нет.
 * Молчание — когда монитора нет или он пуст, когда у координатора не заданы
 * провайдер и модель (уведомление тогда тоже молчит, а не гадает) и когда
 * координатора нет вовсе.
 *
 * 0609: непокрытие — свойство структуры. При двух таймкиперах, где модель
 * координатора следит хотя бы один, ложной находки нет; когда не следит ни
 * один — одна находка на первый узел с монитором (текст и fix прежние).
 */
function uncoveredFindings(nodes) {
  const findings = [];
  const coordinator = nodes.find((node) => isCoordinatorNode(node)) || null;
  if (!coordinator) return findings;
  const provider = text(coordinator.provider);
  const model = text(coordinator.model);
  if (!provider || !model) return findings;
  const monitored = nodes.filter((node) => node && Array.isArray(node.monitor) && node.monitor.length > 0);
  if (monitored.length === 0) return findings;
  if (monitorCoveredInStructure(nodes, provider, model)) return findings;
  const first = monitored[0];
  findings.push(finding('timekeeper-uncovered', 'warning',
    monitorUncoveredNotice(first.monitor, provider, model).text,
    {
      node: first.id,
      fix: {
        kind: 'safe',
        code: 'monitor-add-model',
        description: 'Добавьте в monitor узла запись для ' + provider + '/' + model,
      },
    }));
  return findings;
}

/** Ближайший известный провайдер по написанию: opencode -> opencode-go. */
function nearestProvider(name, ids) {
  const lower = text(name).toLowerCase();
  let best = '';
  let bestDistance = Infinity;
  for (const id of ids) {
    const distance = editDistance(lower, text(id).toLowerCase());
    if (distance < bestDistance) {
      bestDistance = distance;
      best = id;
    }
  }
  if (!best) return '';
  const limit = Math.max(2, Math.ceil(Math.max(lower.length, best.length) / 3));
  return bestDistance <= limit ? best : '';
}

function editDistance(left, right) {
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

/** Список известных провайдеров: массив непустых строк иначе null. */
function knownProviderList(value) {
  if (!Array.isArray(value)) return null;
  const ids = [];
  for (const item of value) {
    const id = text(item);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids.length > 0 ? ids : null;
}

/**
 * Каталог моделей в форме «провайдер -> [id модели]».
 *
 * Принимаются и строки, и записи каталога llm ({ id, name, family }): панель
 * передаёт готовый список /api/models, проверки — простые строки. Провайдер
 * без единой модели остаётся в карте с пустым списком: «каталог ничего не
 * знает» — не то же самое, что «модели нет».
 */
function modelCatalog(value) {
  if (!isPlainObject(value)) return null;
  const catalog = new Map();
  for (const [rawProvider, list] of Object.entries(value)) {
    const provider = text(rawProvider);
    if (!provider || !Array.isArray(list)) continue;
    const models = [];
    for (const item of list) {
      const model = text(typeof item === 'string' ? item : (isPlainObject(item) ? item.id : ''));
      if (model && !models.includes(model)) models.push(model);
    }
    catalog.set(provider, models);
  }
  return catalog.size > 0 ? catalog : null;
}

/**
 * Маршрут узла для проверки моделей.
 *
 * Собранный граф уже развернул алиасы (lib/graph.js), но валидатор зовут и на
 * сыром графе (панель, тесты): поэтому модель-алиас разворачивается здесь по
 * graph.models, если provider у узла не объявлен. Чужой маршрут не выдумывается:
 * чего нет в объявлении, того нет и в ответе.
 */
function routeOf(graph, node) {
  const provider = text(node && node.provider);
  const model = text(node && node.model);
  if (provider || !model) return { provider, model };
  const models = isPlainObject(graph && graph.models) ? graph.models : {};
  const alias = Object.hasOwn(models, model) ? models[model] : null;
  if (!isPlainObject(alias)) return { provider, model };
  return { provider: text(alias.provider), model: text(alias.model) || model };
}

/**
 * 0379: узел запускается, если у него есть роль и хотя бы одна связь.
 * Только для такого узла пустое поле model — ошибка: остальные узлы не
 * запускают, и пугать человека блокировкой не за что.
 */
function isLaunchableNode(node, edges) {
  if (!text(node && node.role)) return false;
  return edges.some((edge) => edge.from === node.id || edge.to === node.id);
}

export { modelFindings, uncoveredFindings };
