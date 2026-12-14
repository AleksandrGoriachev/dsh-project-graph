/**
 * Домен узлов структуры: добавление, правка и удаление узла, разбор полей
 * монитора и алиасов документа (задание 0603).
 *
 * Тела перенесены из lib/api.js дословно: те же проверки, те же коды и тексты
 * отказов, та же семантика записи и отката. api.js остаётся проводкой:
 * импортирует этот модуль и сохраняет публичные экспорты addNode/updateNode/
 * removeNode (тот же объект функции).
 *
 * Помощники, которые остались в api.js (чтение графа, разрешение файла
 * структуры, атомарная запись и признак объявленного координатора), модуль
 * получает регистрацией setNodeDeps при загрузке — тот же приём, что
 * setModelRouteDeps у api/model-routes.js. Поэтому импортов api.js у модуля нет
 * и цикла импортов тоже.
 */
import fs from 'node:fs';

import { NODE_ID, ensureCoordinator, isCoordinatorNode } from '../graph.js';
import { ensureCriticSpec, isCriticNode } from '../critic-spec.js';
import { readNodeJanitor } from '../graph/janitor.js';
import { nodeClassOf } from '../node-classes.js';
import { parseTimeOfDay } from '../schedule.js';
import {
  aliasMap, catalogRefusal, expandRoutePatch, plannedNodeRoute, routeText,
} from './model-routes.js';
import {
  coordinatorAnchorsFor, nodeAnchorsProblem, parseNodeAnchors, requestedAnchorsProblem,
} from '../api-anchors.js';

/*
 * 0603: помощники api.js. Регистрация вместо импорта: модуль не тянет api.js,
 * цикла импортов нет. До регистрации вызов невозможен: внешние потребители
 * получают api.js уже исполненным — тот же контракт, что у model-routes.
 */
let nodeDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setNodeDeps(deps) {
  nodeDepsRecord = deps;
}

function nodeDeps() {
  if (!nodeDepsRecord) throw new Error('api/nodes: api.js не зарегистрировал помощников');
  return nodeDepsRecord;
}

function readGraph(runtime, root) { return nodeDeps().readGraph(runtime, root); }

function resolveStructureFile(root, runtime, relative) {
  return nodeDeps().resolveStructureFile(root, runtime, relative);
}

function writeFileAtomic(absolute, text) { return nodeDeps().writeFileAtomic(absolute, text); }

function hasDeclaredCoordinator(payload) { return nodeDeps().hasDeclaredCoordinator(payload); }

/** Допустимые дни недели периода (0425/0426): ISO 8601, 1 — понедельник, 7 — воскресенье. */
const MONITOR_DAYS_RANGE = '1..7 (1 — понедельник, 7 — воскресенье)';

/**
 * 0426: дни недели периода в теле запроса — та же семантика, что у чтения
 * структуры (0425, readMonitorDays): непустой массив различных целых 1..7,
 * порядок в теле любой, в запись идут по возрастанию. Поля нет — ключа нет;
 * пустой массив, повтор, нецелое и значение вне 1..7 — null (отказ называет
 * вызывающий: сервер не вправе принять то, чего файл потом не прочитает).
 *
 * @param value - значение period.days как оно пришло в JSON запроса.
 * @returns массив дней по возрастанию или null, если поле не принято.
 */
function readMonitorDaysField(value) {
  if (!Array.isArray(value) || value.length === 0) return null;
  const days = [];
  for (const day of value) {
    if (!Number.isInteger(day) || day < 1 || day > 7 || days.includes(day)) return null;
    days.push(day);
  }
  return days.sort((left, right) => left - right);
}

/**
 * 0355: поле монитора таймкипера из тела запроса узла.
 *
 * monitor — МАССИВ записей { provider, model, periods[] }: у каждой модели
 * свой маршрут и свои периоды останова. Правила те же, что у чтения структуры
 * (lib/graph.js, readNodeMonitor): иначе сервер принял бы монитор, которого
 * файл потом не прочитает, а человек искал бы ошибку в правке руками.
 * Проверка идёт ДО записи: отказ не оставляет ни узла, ни изменённого файла.
 *
 * @param runtime - графовый рантайм (для каталога службы llm).
 * @param raw - значение поля monitor из тела запроса.
 * @param catalog - каталог, уже прочитанный HTTP-маршрутом; undefined — синхронная попытка.
 * @returns { monitor, refusal }: refusal — { status: 400, code, error, fix }.
 */
function readMonitorField(runtime, raw, catalog) {
  const shape = 'массивом записей { provider, model, periods: [{ start, end, leadMinutes }] }';
  const refuse = (error, fix) => ({ monitor: null, refusal: { status: 400, code: 'invalid-monitor', error, fix } });
  if (!Array.isArray(raw)) {
    return refuse('monitor должен быть ' + shape,
      'Передайте monitor: [{ "provider": "opencode", "model": "deepseek-v4.1-flash", '
        + '"periods": [{ "start": "09:00", "end": "11:30", "leadMinutes": 30 }] }]. '
        + 'Пустой массив при правке очищает монитор; без ключа монитор не меняется.');
  }
  const monitor = [];
  const seen = new Map();
  for (let index = 0; index < raw.length; index += 1) {
    const at = 'monitor[' + index + ']';
    const entry = raw[index];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return refuse(at + ' должен быть объектом { provider, model, periods }',
        'Каждая запись монитора — объект: провайдер, модель и массив periods.');
    }
    const provider = routeText(entry.provider);
    const model = routeText(entry.model);
    if (!provider) {
      return refuse(at + '.provider должен быть непустой строкой — провайдер модели координатора',
        'Укажите провайдера из каталога службы llm, например "opencode" — монитор без провайдера не сохраняется.');
    }
    if (!model) {
      return refuse(at + '.model должен быть непустой строкой — модель координатора',
        'Укажите модель провайдера, например "deepseek-v4.1-flash".');
    }
    const key = provider + '\u0000' + model;
    if (seen.has(key)) {
      return refuse(at + ': пара provider «' + provider + '» + model «' + model
        + '» объявлена дважды (monitor[' + seen.get(key) + ']) — у одной модели один монитор',
        'Оставьте одну запись на пару provider + model и сложите периоды в её periods.');
    }
    seen.set(key, index);
    if (!Array.isArray(entry.periods)) {
      return refuse(at + '.periods должен быть массивом периодов { start, end, leadMinutes }',
        'Передайте периоды массивом: [{ "start": "09:00", "end": "11:30", "leadMinutes": 30 }].');
    }
    const periods = [];
    for (let periodIndex = 0; periodIndex < entry.periods.length; periodIndex += 1) {
      const periodAt = at + '.periods[' + periodIndex + ']';
      const period = entry.periods[periodIndex];
      if (!period || typeof period !== 'object' || Array.isArray(period)) {
        return refuse(periodAt + ' должен быть объектом { start, end, leadMinutes }',
          'Каждый период — объект: start и end в HH:MM и целый leadMinutes 0..720.');
      }
      const start = routeText(period.start);
      const end = routeText(period.end);
      const startParts = parseTimeOfDay(start);
      const endParts = parseTimeOfDay(end);
      if (!startParts) {
        return refuse(periodAt + '.start должен быть временем строго HH:MM, например "09:00"',
          'Время пишется двумя цифрами часов и минут через двоеточие: "09:00", а не "9:00" или "9".');
      }
      if (!endParts) {
        return refuse(periodAt + '.end должен быть временем строго HH:MM, например "13:00"',
          'Время пишется двумя цифрами часов и минут через двоеточие: "13:00", а не "13:0".');
      }
      if (endParts.hour * 60 + endParts.minute <= startParts.hour * 60 + startParts.minute) {
        return refuse(periodAt + '.end должен быть позже start: «' + start + '» -> «' + end + '»',
          'Период кончается позже, чем начинается: например "09:00" -> "11:30".');
      }
      const leadMinutes = period.leadMinutes;
      if (!Number.isInteger(leadMinutes) || leadMinutes < 0 || leadMinutes > 720) {
        return refuse(periodAt + '.leadMinutes должен быть целым числом 0..720 (минут до останова), получено '
          + JSON.stringify(leadMinutes),
          'Укажите целое число минут от 0 до 720: за сколько предупредить до останова.');
      }
      /*
       * 0426: дни недели — необязательное поле периода. Проверяется после
       * leadMinutes и до пересечения периодов: порядок проверок тот же, что у
       * чтения структуры (0425). Поля нет — период действует каждый день и
       * пишется прежней формой; отказ — прежний код invalid-monitor, но текст
       * называет поле правки и допустимые дни, а рецепт — как их записать.
       */
      const acceptedPeriod = { start, end, leadMinutes };
      if (period.days !== undefined) {
        const days = readMonitorDaysField(period.days);
        if (!days) {
          return refuse(periodAt + '.days должен быть непустым массивом различных целых чисел '
            + MONITOR_DAYS_RANGE + ', например [1, 2, 3], получено ' + JSON.stringify(period.days),
            'Пишите дни недели массивом целых чисел: "days": [1, 2, 3, 4, 5] (1 — понедельник, '
              + '7 — воскресенье). Повтор, пустой массив и значения вне 1..7 не принимаются; '
              + 'без поля период действует каждый день.');
        }
        acceptedPeriod.days = days;
      }
      periods.push(acceptedPeriod);
    }
    /*
     * Пересечение периодов — ошибка чтения структуры (readNodeMonitor), поэтому
     * оно ловится до записи: иначе один и тот же останов дал бы два письма
     * координатору, а отказ пришёл бы уже после записи и отката. Касание
     * end == start пересечением не считается — это два соседних окна.
     */
    const minutes = (value) => parseTimeOfDay(value).hour * 60 + parseTimeOfDay(value).minute;
    for (let left = 0; left < periods.length; left += 1) {
      for (let right = left + 1; right < periods.length; right += 1) {
        const first = periods[left];
        const second = periods[right];
        if (minutes(first.start) < minutes(second.end) && minutes(second.start) < minutes(first.end)) {
          return refuse(at + '.periods: периоды «' + first.start + '–' + first.end + '» и «' + second.start
            + '–' + second.end + '» пересекаются — один и тот же останов не задают дважды',
            'Правьте ' + at + '.periods: периоды не должны перекрываться, касание границ допустимо '
              + '("09:00–11:30" и "11:30–13:00").');
        }
      }
    }
    /*
     * 0291/0355: маршрут записи монитора сверяется с каталогом тем же способом,
     * что маршрут узла — неизвестная пара не пишется, а отказ называет, что
     * выбрано и что доступно.
     */
    const catalogRefused = catalogRefusal(runtime, { provider, model, family: '' }, catalog);
    if (catalogRefused) {
      return {
        monitor: null,
        refusal: {
          ...catalogRefused,
          error: at + ': ' + catalogRefused.error,
        },
      };
    }
    monitor.push({ provider, model, periods });
  }
  return { monitor, refusal: null };
}

/**
 * Одноразовая миграция документа структуры при записи узла.
 *
 * Все оставшиеся алиасы разворачиваются в прямые provider/model/family у всех
 * узлов документа, ключ models{} удаляется, modelAlias в файл не пишется. Так
 * файл перестаёт быть двусмысленным: маршрут виден рядом с узлом, а не в карте.
 */
function expandDocumentAliases(document, aliases) {
  if (!document || typeof document !== 'object' || Array.isArray(document)) return;
  const map = aliases && typeof aliases === 'object' ? aliases : {};
  const nodes = Array.isArray(document.nodes) ? document.nodes : [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
    delete node.modelAlias;
    const provider = routeText(node.provider);
    const model = routeText(node.model);
    if (provider || !model || !Object.hasOwn(map, model)) continue;
    const route = map[model];
    if (!route || typeof route !== 'object' || Array.isArray(route)) continue;
    if (routeText(route.provider)) node.provider = routeText(route.provider);
    if (routeText(route.model)) node.model = routeText(route.model);
    const family = routeText(node.family) || routeText(route.family);
    if (family) node.family = family;
  }
  delete document.models;
}

/**
 * Add one node to the structure file that should own it.
 *
 * The panel used to write edges only; adding an executor meant opening the whole
 * builder, which replaces the graph view and reads like a different screen. A
 * single node is a small edit, so it gets a small route: the node lands in the
 * fragment that already holds the others when there is exactly one, otherwise in
 * `<structureDir>/graph.json`, which is merged with the fragments on read.
 *
 * The node carries its route directly: provider + model (+ family). The live LLM
 * catalog is checked before the write, and the same write expands every remaining
 * models{} alias of the file, so the file stops storing aliases (0050 D1/D2).
 *
 * As with links, the write is validated by re-reading the whole structure and
 * rolled back if it introduces an error.
 *
 * @param runtime - graph runtime (structure folder, plugin identity).
 * @param root - project root.
 * @param input - `{ id?, type?, role?, provider?, model?, family?, brief?, prompt?, agentPreset? }`.
 *   Without an id the node is named `<type>-N`, N being the first free number from 1.
 *   A non-empty prompt — the role spec in words — is written trimmed; a blank one
 *   leaves the field out (0120).
 * @param options - `{ catalog }` already read by the HTTP route; without it the
 *   synchronous catalog read is attempted.
 * @returns `{ status, ok, file, node }` or `{ status, code, error, fix }`.
 */
export function addNode(runtime, root, input, options = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const explicitId = typeof source.id === 'string' ? source.id.trim() : '';
  /*
   * The library knows a kind of node, not a name: a person drags "Критик" and
   * must not invent ids. The server hands out <type>-N with the first free
   * number, so two drops in a row become critic-1 and critic-2 instead of a
   * duplicate error or a silent overwrite. An explicit id still wins.
   */
  const type = typeof source.type === 'string' ? source.type.trim() : '';
  /*
   * 0321: имя узла в структуре (label) — свободный текст, технические
   * ограничения id к нему не относятся. Пустое имя — не поле: узел живёт по id.
   */
  const label = typeof source.label === 'string' ? source.label.trim() : '';
  if (!explicitId && !type) {
    return {
      status: 400,
      error: 'у нового узла нет ни id, ни type',
      fix: 'Задайте id: строчные латинские буквы, цифры, точка, дефис или подчёркивание, например worker-2. '
        + 'Или задайте type — тогда id получит номер: critic-1, critic-2, worker-1, exchange-1.',
    };
  }
  if (explicitId && !NODE_ID.test(explicitId)) {
    return {
      status: 400,
      error: 'id «' + explicitId + '» не подходит',
      fix: 'Латинские строчные буквы, цифры, точка, дефис или подчёркивание; начинать с буквы или цифры.',
    };
  }
  if (type && !NODE_ID.test(type)) {
    return {
      status: 400,
      error: 'тип узла «' + type + '» не подходит для id',
      fix: 'Тип пишется латиницей без пробелов: critic, worker, exchange. Из него получится id critic-1.',
    };
  }
  const before = readGraph(runtime, root);
  if (before.errors.length > 0) {
    const first = before.errors[0];
    return {
      status: 409,
      error: 'структура уже недействительна: ' + first.message,
      fix: first.fix || 'Сначала исправьте ошибки структуры.',
    };
  }
  let id = explicitId;
  if (!id) {
    let number = 1;
    while (before.graph.nodes.some((node) => node && node.id === type + '-' + number)) number += 1;
    id = type + '-' + number;
  }
  const role = typeof source.role === 'string' ? source.role.trim() : '';
  /*
   * 0321: «Свой узел» настраивает человек, и сервер требует то, без чего узел
   * не назовёшь: имя в структуре и роль. Технический id не спрашивается — он
   * выдан выше из type (custom-1). Координатор один: второй отклоняется.
   *
   * Класс сравнивается без регистра (ревью 0321 R1): NODE_ID допускает верхний
   * регистр, и type "Custom" не должен обходить обязательные label/role и запрет
   * координатора. Проверка идёт до дубля id, поэтому явный id coordinator
   * получает именно рецепт «координатор один», а не общий отказ о дубле.
   */
  if (type.toLowerCase() === 'custom') {
    if (!label) {
      return {
        status: 400,
        error: 'у своего узла нет имени: «Кем обозначить в структуре?»',
        fix: 'Впишите имя, которым узел будет подписан в структуре, — например «Помощник по релизу». '
          + 'Технический id сервер выдаст сам: custom-1, custom-2.',
      };
    }
    if (!role) {
      return {
        status: 400,
        error: 'у своего узла нет роли: роль обязательна',
        fix: 'Впишите роль словами — например «помощник», «переводчик», «наблюдатель». '
          + 'Роль называет, что узел делает; имя лишь подписывает его в структуре.',
      };
    }
    if (isCoordinatorNode({ id, role })) {
      return {
        status: 400,
        error: 'свой узел не может быть координатором: координатор один',
        fix: 'Координатор есть в структуре неявно и карточки в палитре не имеет: '
          + 'выберите другую роль — например «помощник» или «наблюдатель».',
      };
    }
  }
  if (before.graph.nodes.some((node) => node && node.id === id)) {
    return { status: 409, error: 'узел «' + id + '» уже есть в структуре', fix: 'Выберите другой id или отредактируйте существующий узел.' };
  }
  const brief = typeof source.brief === 'string' ? source.brief.trim() : '';
  /* Спека роли словами: непустая строка идёт в файл, пустая/пробельная поля не даёт. */
  const prompt = typeof source.prompt === 'string' ? source.prompt.trim() : '';
  const agentPreset = typeof source.agentPreset === 'string' ? source.agentPreset.trim() : '';
  /* 0192: узел может объявить якоря входа сразу при создании — форма та же, что у правки. */
  const anchorsInput = Object.hasOwn(source, 'anchors') ? parseNodeAnchors(source.anchors) : null;
  if (anchorsInput && !anchorsInput.ok) {
    return {
      status: 400,
      error: 'якоря узла «' + id + '» не приняты: ' + anchorsInput.errors.join('; '),
      fix: 'Передайте anchors: { consumes: ["<id>", { "id": "<id>", "stage": "pre-work" }] } — id из docs/anchors.json.',
    };
  }
  const aliases = aliasMap(before);
  const route = plannedNodeRoute('add', before, source);
  const catalogOption = options && typeof options === 'object' && Object.hasOwn(options, 'catalog')
    ? options.catalog
    : undefined;
  /* Каталог проверяется до записи: отказ не оставляет ни узла, ни мигрированного файла. */
  const refusal = catalogRefusal(runtime, route, catalogOption);
  if (refusal) return refusal;
  /*
   * 0355: монитор периодов таймкипера — поле узла. Кривой монитор отклоняется
   * до записи: отказ не оставляет в файле ни узла, ни мигрированного документа.
   * Пустой массив при создании поля не даёт — узла без монитора не меняем.
   */
  let monitor = null;
  if (Object.hasOwn(source, 'monitor')) {
    const parsedMonitor = readMonitorField(runtime, source.monitor, catalogOption);
    if (parsedMonitor.refusal) return parsedMonitor.refusal;
    monitor = parsedMonitor.monitor && parsedMonitor.monitor.length > 0 ? parsedMonitor.monitor : null;
  }
  const sources = Array.isArray(before.sources) ? before.sources : [];
  const single = sources.length === 1 && Number(sources[0].nodes) > 0 ? sources[0].file : null;
  const relative = single || runtime.structureDir + '/graph.json';
  const absolute = resolveStructureFile(root, runtime, relative);
  if (!absolute) {
    return { status: 400, error: 'файл структуры вне папки ' + runtime.structureDir + ': ' + relative, fix: 'Проверьте структуру проекта.' };
  }
  const node = {
    id,
    /* 0321: класс и имя узла — часть его объявления; пустые не пишутся. */
    ...(type ? { type } : {}),
    ...(label ? { label } : {}),
    ...(role ? { role } : {}),
    ...(route.provider ? { provider: route.provider } : {}),
    ...(route.model ? { model: route.model } : {}),
    ...(route.family ? { family: route.family } : {}),
    ...(brief ? { brief } : {}),
    ...(prompt ? { prompt } : {}),
    ...(agentPreset ? { agentPreset } : {}),
    ...(anchorsInput && anchorsInput.anchors ? { anchors: anchorsInput.anchors } : {}),
    ...(monitor ? { monitor } : {}),
  };
  /*
   * A critic is useless without a run time: dropping one from the library promises a
   * daily schedule. The janitor card promises the same switch (0692/0715), so it gets
   * the same default. Adding the default here keeps the node editable from the panel.
   */
  if ((isCriticNode(node) || nodeClassOf(node).classId === 'janitor') && !node.schedule) {
    node.schedule = { at: '09:00', timeZone: 'Europe/Moscow' };
  }
  /*
   * 0346 B2: якоря проверяются, как они пришли в запросе, ДО назначения
   * координатора: иначе подставленный по роли список скрыл бы чужой id.
   */
  const requestedProblem = requestedAnchorsProblem(root, node);
  if (requestedProblem) {
    return { status: 409, error: requestedProblem.error, fix: requestedProblem.fix };
  }
  /*
   * 0300: координатор назначает якоря новому узлу по роли. Явно присланные
   * якоря назначение не отменяют: липкость даёт только source 'user' (R1).
   * 0346 B1: если назначение пустое, явный непустой вход из запроса не
   * затирается — это выбор человека, а не нехватка якорей.
   */
  const keepExplicitConsumes = Boolean(anchorsInput && anchorsInput.ok && anchorsInput.anchors
    && Array.isArray(anchorsInput.anchors.consumes) && anchorsInput.anchors.consumes.length > 0);
  const assignedAnchors = coordinatorAnchorsFor(root, node, { keepExplicitConsumes });
  if (assignedAnchors) node.anchors = assignedAnchors;
  let original = null;
  try {
    original = fs.existsSync(absolute) ? fs.readFileSync(absolute, 'utf8') : null;
    const document = original === null ? { version: 1, nodes: [] } : JSON.parse(original);
    if (!document || typeof document !== 'object' || Array.isArray(document)) {
      return { status: 409, error: 'файл ' + relative + ' — не JSON-объект', fix: 'Исправьте файл вручную.' };
    }
    document.nodes = (Array.isArray(document.nodes) ? document.nodes : []).concat([node]);
    /*
     * 0175: координатор есть всегда — запись узла сохраняет его в файл.
     * ensureCoordinator добавляет узел, только если его нет ни в одном
     * фрагменте: второй координатор от правки соседнего файла не появится.
     * До expandDocumentAliases — чтобы алиас work развернулся в прямой маршрут,
     * как у остальных узлов файла.
     */
    if (!hasDeclaredCoordinator(before)) document.nodes = ensureCoordinator(document).nodes;
    expandDocumentAliases(document, aliases);
    fs.writeFileSync(absolute, JSON.stringify(document, null, 2) + '\n', 'utf8');
  } catch (error) {
    if (original !== null) {
      try { fs.writeFileSync(absolute, original, 'utf8'); } catch { /* the message below is enough */ }
    }
    return {
      status: 500,
      error: 'не удалось записать узел: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на файл структуры.',
    };
  }
  const after = readGraph(runtime, root);
  if (after.errors.length > 0) {
    try {
      if (original === null) fs.rmSync(absolute, { force: true });
      else fs.writeFileSync(absolute, original, 'utf8');
    } catch { /* ignore rollback failure */ }
    const first = after.errors[0];
    return {
      status: 409,
      error: first.message,
      fix: first.fix || 'Такой узел нарушает правила структуры; изменение отменено.',
    };
  }
  /*
   * 0192: id якоря из anchors.consumes обязан существовать — иначе откат.
   * 0346: отказ остаётся, только когда привязка выполнима; невыполнимая даёт
   * anchorsWarning в ответе, а узел сохраняется.
   */
  const anchorsProblem = nodeAnchorsProblem(root, node);
  if (anchorsProblem && anchorsProblem.error) {
    try {
      if (original === null) fs.rmSync(absolute, { force: true });
      else fs.writeFileSync(absolute, original, 'utf8');
    } catch { /* ignore rollback failure */ }
    return { status: 409, error: anchorsProblem.error, fix: anchorsProblem.fix };
  }
  const anchorsWarning = anchorsProblem && anchorsProblem.warning ? anchorsProblem.warning : '';
  /*
   * A critic without its base spec would improvise every day. Creating the node lays
   * the template down once; an existing spec is never overwritten.
   */
  const spec = isCriticNode(node) ? ensureCriticSpec(root) : null;
  return {
    status: 200,
    ok: true,
    file: relative,
    node,
    ...(anchorsWarning ? { anchorsWarning } : {}),
    ...(spec ? { spec } : {}),
  };
}

/**
 * Change the declared fields of one existing node.
 *
 * The node keeps its id: a rename is a new node, and silently rewriting links
 * would hide that from whoever reads the file. Only the fields present in the
 * input change; an empty string clears a field, and for prompt an empty string or
 * null removes the stored spec while a missing key leaves it as it was (0120).
 * The route is written directly (provider + model + family) and checked against the
 * live catalog before the
 * write; the same write expands every remaining models{} alias of the file
 * (решение 0050 D1/D2). The write is validated by re-reading the whole structure
 * and rolled back if it breaks something.
 *
 * @param runtime - graph runtime.
 * @param root - project root.
 * @param input - `{ id, role?, provider?, model?, family?, brief?, prompt?, agentPreset?, monitor?, janitor? }`.
 * @param options - `{ catalog }` already read by the HTTP route; without it the
 *   synchronous catalog read is attempted.
 * @returns `{ status, ok, file, node }` or `{ status, code, error, fix }`.
 */
export function updateNode(runtime, root, input, options = {}) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const id = typeof source.id === 'string' ? source.id.trim() : '';
  if (!id) {
    return { status: 400, error: 'не указан узел для изменения', fix: 'Передайте id узла и поля, которые меняете.' };
  }
  const before = readGraph(runtime, root);
  if (before.errors.length > 0) {
    const first = before.errors[0];
    return {
      status: 409,
      error: 'структура уже недействительна: ' + first.message,
      fix: first.fix || 'Сначала исправьте ошибки структуры.',
    };
  }
  const node = before.graph.nodes.find((item) => item && item.id === id);
  if (!node) {
    return { status: 404, error: 'узла «' + id + '» нет в структуре', fix: 'Обновите панель: возможно, узел уже удалён или переименован.' };
  }
  if (Object.hasOwn(source, 'id') && typeof source.id === 'string' && source.id.trim() !== id) {
    return {
      status: 400,
      error: 'id узла нельзя менять: это другой узел',
      fix: 'Создайте узел с новым id и перенесите связи; панель не переименовывает.',
    };
  }
  const patch = {};
  /*
   * 0321: type и label правятся тем же сохранением узла. Пустая строка удаляет
   * поле (узел живёт по id), отсутствие ключа его не трогает. type проверяется
   * как класс узла: латиница, цифры, точка, дефис, подчёркивание.
   */
  for (const field of ['role', 'brief', 'provider', 'model', 'family', 'agentPreset', 'type', 'label']) {
    if (!Object.hasOwn(source, field)) continue;
    patch[field] = typeof source[field] === 'string' ? source[field].trim() : '';
  }
  if (patch.type && !NODE_ID.test(patch.type)) {
    return {
      status: 400,
      error: 'тип узла «' + patch.type + '» не подходит: нужен класс латиницей',
      fix: 'Класс пишется латиницей без пробелов: designer, worker, security.',
    };
  }
  /*
   * prompt — текст спеки, а не короткое поле: непустая строка обновляет её,
   * пустая/пробельная строка и null удаляют поле, отсутствие ключа его не трогает
   * (0120). Иное значение (не текст и не null) не пишется и не стирает спеку.
   */
  if (Object.hasOwn(source, 'prompt')) {
    if (source.prompt === null) patch.prompt = '';
    else if (typeof source.prompt === 'string') patch.prompt = source.prompt.trim();
  }
  /*
   * 0192: привязка якорей — тоже поле узла. null убирает привязку; объект
   * { consumes, produces } заменяет ПЕРЕДАННЫЕ списки, остальные поля anchors
   * узла сохраняются (R4 ревью: панель шлёт только consumes, и объявленные
   * produces не должны исчезать). Пустой список — осознанный «якорей не читаю»:
   * у ревьюера и аудитора такой отказ поймает гейт привязки.
   */
  if (Object.hasOwn(source, 'anchors')) {
    const parsedAnchors = parseNodeAnchors(source.anchors);
    if (!parsedAnchors.ok) {
      return {
        status: 400,
        error: 'якоря узла «' + id + '» не приняты: ' + parsedAnchors.errors.join('; '),
        fix: 'Передайте anchors: { consumes: ["<id>", { "id": "<id>", "stage": "pre-work" }] } или null, чтобы убрать привязку.',
      };
    }
    if (parsedAnchors.anchors === null) {
      patch.anchors = '';
    } else {
      /*
       * 0346 B1: в патч идут только присланные списки. Остальные поля привязки
       * (source, note, второй список) берутся из записанного узла в файле, а не
       * из графа: граф source не хранит, и ручной выбор терялся бы при правке.
       * Явный produces: [] стирает объявление — это присланный список, не потеря.
       */
      patch.anchors = parsedAnchors.anchors;
    }
  }
  /*
   * 0355: монитор — самостоятельное поле правки: один только monitor меняет
   * узел, не попадая в patch (у него своя форма: массив записей).
   */
  const monitorRequested = Object.hasOwn(source, 'monitor');
  /* 0665: конфиг уборщика — такое же самостоятельное поле правки, как monitor. */
  const janitorRequested = Object.hasOwn(source, 'janitor');
  if (Object.keys(patch).length === 0 && !monitorRequested && !janitorRequested) {
    return {
      status: 400,
      error: 'нечего менять: поля не переданы',
      fix: 'Передайте хотя бы одно из role, brief, model, agentPreset, type, label (или provider и family) либо monitor и janitor.',
    };
  }
  const aliases = aliasMap(before);
  /*
   * Старый вызов мог прислать только model=алиас (до 0050 панель знала лишь
   * алиасы). Если provider не передан явно, алиас разворачивается в прямую пару:
   * файл хранит прямые поля, и ответ сохранения тоже должен их назвать.
   */
  expandRoutePatch(patch, aliases);
  const resultingRoute = {
    provider: Object.hasOwn(patch, 'provider') ? patch.provider : routeText(node.provider),
    model: Object.hasOwn(patch, 'model') ? patch.model : routeText(node.model),
    family: Object.hasOwn(patch, 'family') ? patch.family : routeText(node.family),
  };
  const catalogOption = options && typeof options === 'object' && Object.hasOwn(options, 'catalog')
    ? options.catalog
    : undefined;
  /*
   * 0355: отсутствие ключа monitor оставляет прежнее значение, пустой массив
   * очищает, а кривой монитор отклоняется до записи — файл не трогается.
   */
  let monitorWrite = null;
  if (monitorRequested) {
    const parsedMonitor = readMonitorField(runtime, source.monitor, catalogOption);
    if (parsedMonitor.refusal) return parsedMonitor.refusal;
    monitorWrite = parsedMonitor.monitor && parsedMonitor.monitor.length > 0 ? parsedMonitor.monitor : null;
  }
  let janitorWrite = null;
  if (janitorRequested) {
    const asked = source.janitor;
    const empty = asked === null || (typeof asked === 'object' && !Array.isArray(asked) && Object.keys(asked).length === 0);
    const parsed = empty ? { janitor: null, errors: [] }
      : readNodeJanitor(asked, id, node.file || runtime.structureDir + '/graph.json');
    if (parsed.errors.length > 0) {
      return {
        status: 400, code: parsed.errors[0].code,
        error: parsed.errors.map((item) => item.message).join('; '),
        fix: 'Передайте janitor: { "script": "/абсолютный/путь/уборка.mjs", "deleteDays": 30, "dryRun": false } или null, чтобы убрать конфиг.',
      };
    }
    janitorWrite = parsed.janitor;
  }
  /* Каталог проверяется до записи: отказ не оставляет ни правки, ни мигрированного файла. */
  const refusal = catalogRefusal(runtime, resultingRoute, catalogOption);
  if (refusal) return refusal;
  const relative = node.file || runtime.structureDir + '/graph.json';
  const absolute = resolveStructureFile(root, runtime, relative);
  if (!absolute) {
    return { status: 400, error: 'файл структуры вне папки ' + runtime.structureDir + ': ' + relative, fix: 'Проверьте структуру проекта.' };
  }
  let original = null;
  /*
   * 0346: записанный узел запоминается для проверки привязки. Граф структуры
   * source привязки не хранит, а ручной выбор (source 'user') обязан быть
   * виден проверке выполнимости — поэтому проверяется ровно то, что записано.
   */
  let updated = null;
  try {
    original = fs.readFileSync(absolute, 'utf8');
    const document = JSON.parse(original);
    if (!document || typeof document !== 'object' || Array.isArray(document) || !Array.isArray(document.nodes)) {
      return { status: 409, error: 'файл ' + relative + ' не содержит массива nodes', fix: 'Исправьте файл вручную.' };
    }
    /*
     * 0175: перед записью координатор попадает в файл. Если правится сам
     * неявный координатор (его нет в файле), ensureCoordinator сначала
     * добавляет его — иначе сохранение карточки упиралось бы в 404.
     */
    if (!hasDeclaredCoordinator(before)) document.nodes = ensureCoordinator(document).nodes;
    const at = document.nodes.findIndex((item) => item && item.id === id);
    if (at === -1) {
      return { status: 404, error: 'узла «' + id + '» нет в файле ' + relative, fix: 'Обновите панель: структура изменилась.' };
    }
    updated = { ...document.nodes[at] };
    for (const [field, value] of Object.entries(patch)) {
      if (value === '') {
        delete updated[field];
        continue;
      }
      /*
       * 0346 B1: anchors — частичная правка: присланные списки заменяют
       * названные, а source/note/второй список остаются из файла. Иначе
       * source 'user' терялся ещё до назначения координатора.
       */
      if (field === 'anchors' && value && typeof value === 'object' && !Array.isArray(value)) {
        const existingAnchors = updated.anchors && typeof updated.anchors === 'object' && !Array.isArray(updated.anchors)
          ? updated.anchors
          : {};
        updated.anchors = { ...existingAnchors, ...value };
        continue;
      }
      updated[field] = value;
    }
    /*
     * 0355: монитор пишется после полей патча: пустой массив убирает поле,
     * непустой заменяет массив записей целиком — у каждой записи свой маршрут.
     */
    if (monitorRequested) {
      if (monitorWrite) updated.monitor = monitorWrite;
      else delete updated.monitor;
    }
    if (janitorRequested && janitorWrite) updated.janitor = janitorWrite;
    if (janitorRequested && !janitorWrite) delete updated.janitor;
    /*
     * 0346 B2: якоря проверяются до назначения координатора: иначе
     * подставленный по роли список скрыл бы неизвестный id из запроса.
     */
    const requestedProblem = requestedAnchorsProblem(root, updated);
    if (requestedProblem) {
      return { status: 409, error: requestedProblem.error, fix: requestedProblem.fix };
    }
    /*
     * 0300: изменённый узел получает назначение координатора по новой роли.
     * Не перетирается только ручной выбор (source user); явно присланные
     * якоря назначение не отменяют (R1).
     * 0346 B1: если назначение пустое, явный непустой вход из запроса не
     * затирается — это выбор человека, а не нехватка якорей.
     */
    const keepExplicitConsumes = Boolean(patch.anchors && typeof patch.anchors === 'object'
      && !Array.isArray(patch.anchors)
      && Array.isArray(patch.anchors.consumes) && patch.anchors.consumes.length > 0);
    const assignedAnchors = coordinatorAnchorsFor(root, updated, { keepExplicitConsumes });
    if (assignedAnchors) updated.anchors = assignedAnchors;
    document.nodes = document.nodes.map((item, index) => (index === at ? updated : item));
    expandDocumentAliases(document, aliases);
    fs.writeFileSync(absolute, JSON.stringify(document, null, 2) + '\n', 'utf8');
  } catch (error) {
    if (original !== null) {
      try { fs.writeFileSync(absolute, original, 'utf8'); } catch { /* the message below is enough */ }
    }
    return {
      status: 500,
      error: 'не удалось изменить узел: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на файл структуры.',
    };
  }
  const after = readGraph(runtime, root);
  if (after.errors.length > 0) {
    try { fs.writeFileSync(absolute, original, 'utf8'); } catch { /* ignore rollback failure */ }
    const first = after.errors[0];
    return {
      status: 409,
      error: first.message,
      fix: first.fix || 'Такое изменение нарушает правила структуры; оно отменено.',
    };
  }
  /*
   * 0192: привязка того узла, который записан: чужой узел эту форму не блокирует.
   * 0346: невыполнимая привязка — предупреждение в ответе, а не откат.
   */
  const anchorsProblem = updated ? nodeAnchorsProblem(root, updated) : null;
  if (anchorsProblem && anchorsProblem.error) {
    try { fs.writeFileSync(absolute, original, 'utf8'); } catch { /* ignore rollback failure */ }
    return { status: 409, error: anchorsProblem.error, fix: anchorsProblem.fix };
  }
  const anchorsWarning = anchorsProblem && anchorsProblem.warning ? anchorsProblem.warning : '';
  /*
   * Ответ — узел в том виде, как он записан в файле: прямые provider/model/family.
   * Лента (readGraph) отдаёт мигрированный узел со служебными полями чтения — это её
   * контракт, и он не должен подменять ответ сохранения (решение 0054 D5).
   */
  let saved = null;
  try {
    const document = JSON.parse(fs.readFileSync(absolute, 'utf8'));
    saved = (Array.isArray(document.nodes) ? document.nodes : []).find((item) => item && item.id === id) || null;
  } catch {
    saved = null;
  }
  return {
    status: 200,
    ok: true,
    file: relative,
    node: saved,
    ...(anchorsWarning ? { anchorsWarning } : {}),
  };
}

/**
 * Remove one declared node and every edge it takes part in.
 *
 * The panel could add and edit a node but not delete one: the node stayed in the
 * structure and only the file could be edited by hand. Deleting is the same small
 * edit as adding, so it gets a small route: the declaration goes, every link that
 * names the node goes with it in the same write, and the whole structure is
 * re-read afterwards. If the result is invalid (for example the node was the
 * orchestrator of a declared folder), all touched files are rolled back.
 *
 * The coordinator is not deletable: it stands for the workspace itself, and
 * removing it would leave the structure without the role that owns the plan.
 *
 * @param runtime - graph runtime (structure folder, plugin identity).
 * @param root - project root.
 * @param input - `{ id }`.
 * @returns `{ status, ok, removed, file, edges }` or `{ status, error, fix }`.
 */
export function removeNode(runtime, root, input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const id = typeof source.id === 'string' ? source.id.trim()
    : (typeof source.node === 'string' ? source.node.trim() : '');
  if (!id) {
    return {
      status: 400,
      error: 'не указан узел для удаления',
      fix: 'Передайте id узла, например critic: узел и все его связи уйдут из структуры.',
    };
  }
  const before = readGraph(runtime, root);
  if (!before.exists) {
    return {
      status: 404,
      error: 'в проекте нет папки ' + runtime.structureDir + '/',
      fix: 'Создайте структуру: узел удаляется из ' + runtime.structureDir + '/*.json.',
    };
  }
  if (before.errors.length > 0) {
    const first = before.errors[0];
    return {
      status: 409,
      error: 'структура уже недействительна: ' + first.message,
      fix: first.fix || 'Сначала исправьте ошибки структуры.',
    };
  }
  const node = before.graph.nodes.find((item) => item && item.id === id);
  if (!node) {
    return {
      status: 404,
      error: 'узла «' + id + '» нет в структуре',
      fix: 'Обновите панель: возможно, узел уже удалён или переименован.',
    };
  }
  if (isCoordinatorNode(node)) {
    return {
      status: 400,
      error: 'координатор не удаляется',
      fix: 'координатор не удаляется: узел «' + id + '» держит структуру и от его имени идёт план. '
        + 'Удалите другой узел или смените координатора в structure/*.json вручную.',
    };
  }
  const edges = (before.graph.edges || []).filter((edge) => edge && (edge.from === id || edge.to === id));
  const files = [];
  const addFile = (relative) => {
    if (typeof relative === 'string' && relative && !files.includes(relative)) files.push(relative);
  };
  addFile(node.file);
  for (const edge of edges) addFile(edge.file);
  if (files.length === 0) {
    return {
      status: 409,
      error: 'узел «' + id + '» не привязан ни к одному файлу структуры',
      fix: 'Нажмите «Обновить»: файл структуры мог измениться. Если повторяется — правьте structure/*.json вручную.',
    };
  }
  /*
   * Все файлы читаются и проверяются до первой записи: иначе отказ на втором
   * файле оставил бы первый уже переписанным.
   */
  const plan = [];
  try {
    for (const relative of files) {
      const absolute = resolveStructureFile(root, runtime, relative);
      if (!absolute) {
        return {
          status: 400,
          error: 'файл структуры вне папки ' + runtime.structureDir + ': ' + relative,
          fix: 'Проверьте структуру проекта.',
        };
      }
      const text = fs.readFileSync(absolute, 'utf8');
      const document = JSON.parse(text);
      if (!document || typeof document !== 'object' || Array.isArray(document)) {
        return {
          status: 409,
          error: 'файл ' + relative + ' — не JSON-объект',
          fix: 'Исправьте файл вручную.',
        };
      }
      if (Array.isArray(document.nodes)) {
        document.nodes = document.nodes.filter((item) => !(item && item.id === id));
      }
      if (Array.isArray(document.edges)) {
        document.edges = document.edges.filter((item) => !(item && (item.from === id || item.to === id)));
      }
      plan.push({ absolute, text, next: JSON.stringify(document, null, 2) + '\n' });
    }
  } catch (error) {
    return {
      status: 500,
      error: 'не удалось прочитать структуру: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на файлы structure/*.json.',
    };
  }
  const originals = new Map();
  try {
    for (const item of plan) {
      originals.set(item.absolute, item.text);
      writeFileAtomic(item.absolute, item.next);
    }
  } catch (error) {
    for (const [absolute, text] of originals) {
      try { fs.writeFileSync(absolute, text, 'utf8'); } catch { /* the message below is enough */ }
    }
    return {
      status: 500,
      error: 'не удалось удалить узел: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на файл структуры.',
    };
  }
  const after = readGraph(runtime, root);
  if (after.errors.length > 0) {
    for (const [absolute, text] of originals) {
      try { fs.writeFileSync(absolute, text, 'utf8'); } catch { /* ignore rollback failure */ }
    }
    const first = after.errors[0];
    return {
      status: 409,
      error: first.message,
      fix: first.fix || 'Такое удаление нарушает правила структуры; оно отменено.',
    };
  }
  return { status: 200, ok: true, removed: id, file: node.file, edges: edges.length };
}
