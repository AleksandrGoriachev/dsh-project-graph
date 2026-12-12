/**
 * Спека узла — неизменяемая часть (задание 0282).
 *
 * Вид узла задаёт обязанности и машинные инварианты независимо от свободного
 * prompt: проверяющий обязан иметь вход (якоря или gates), folder — ящик и двух
 * участников, независимые виды не сливаются в одного. Спека — форма, поэтому
 * живёт в lib/ плагина и общая для всех воркспейсов; состав узлов, имена и
 * модели остаются в structure/ проекта.
 *
 * Вид выводится строго по порядку kind → id → роль:
 *   - node.kind — вид, если он есть в реестре. Значение "agent" — метка схемы
 *     графа, а не вид: она не мешает выводу, но и видом не считается. Любое
 *     другое неизвестное значение — ошибка kind-unknown, а не догадка;
 *   - node.id — точное совпадение с видом или его синонимом (designer, judge).
 *     Суффикс не отбрасывается: worker-1 — не worker, иначе роль «Советник»
 *     никогда не назвала бы вид adviser;
 *   - node.role — имя роли вида (ru/en), точное или в составе фразы
 *     («координатор структуры»).
 *
 * Правила карточки:
 *   - роль обязана принадлежать виду, иначе kind-role-mismatch;
 *   - проверяющие виды (reviewer, acceptor, auditor) обязаны иметь непустой
 *     anchors.consumes или gates, иначе gates-required;
 *   - mustDifferFrom не может ссылаться на себя или на несуществующий узел,
 *     иначе must-differ-from;
 *   - folder требует box.path и минимум двух участников, иначе folder-invalid.
 *
 * Результат валидатора: { ok, valid, problems }. ok — карточка (граф) разобрана
 * и проверена; valid — находок нет; problems — сами находки [{ code, node?,
 * message }]. ok отдельно от valid потому, что неизвестный вид обязан быть
 * назван находкой, а не проглочен: «проверено» и «годно» — разные ответы.
 *
 * Модуль чистый: ни файлов, ни DSH, только значения на входе и находки на
 * выходе. Нормализация роли — та же, что у политики роли (lib/role-policy.js):
 * «Советник», «советник» и «СОВЕТНИК» — одно слово.
 */
import { normalizeRole } from './role-policy.js';

/** Все виды узла: 12 ролей агента и folder, плюс два служебных вида — timekeeper и janitor. */
export const NODE_KINDS = Object.freeze([
  'coordinator',
  'worker',
  'designer',
  'reviewer',
  'acceptor',
  'critic',
  'tester',
  'release',
  'auditor',
  'adviser',
  'interlocutor',
  'folder',
  /*
   * 0347: таймкипер — вид узла, согласованный с классом timekeeper из
   * lib/node-classes.js (тот же id и подпись «Тайм-менеджер»). Он добавлен
   * последним: порядок реестра задаёт приоритет вывода роли, и новый вид не
   * должен перехватывать имена прежних.
   */
  'timekeeper',
  /*
   * 0665: уборщик сессий — вид, согласованный с классом janitor (lib/node-classes.js).
   * Добавлен последним по той же причине: порядок реестра — приоритет вывода роли.
   */
  'janitor',
]);

/** Коды находок валидатора карточки (контракт 0282, расширять только заданием). */
export const PROBLEM_CODES = Object.freeze([
  'kind-unknown',
  'kind-role-mismatch',
  'gates-required',
  'must-differ-from',
  'folder-invalid',
]);

/** 0472: обязательные разделы базовой спеки класса — одинаковые для всех видов. */
export const BASE_SPEC_SECTIONS = Object.freeze([
  ['purpose', 'назначение'],
  ['input', 'вход'],
  ['does', 'что делает'],
  ['notDoes', 'что НЕ делает'],
  ['output', 'выход'],
  ['ready', 'готовность'],
  ['cost', 'цена ошибки'],
]);

/**
 * 0472: базовая спека класса — форма, общая для всех воркспейсов. Живёт в коде,
 * не редактируется тюнингом узла; текст читает модель, поэтому без внутренних
 * имён кода. Восьмая строка «признак исполнения» отвечает, как роль проверят.
 */
const BASE_SPEC_DATA = Object.freeze({
  coordinator: {
    purpose: 'держать структуру и очередь заданий, чтобы работа шла циклом, а не хаосом',
    input: 'граф структуры, handover, реестр заданий, статусы активных заданий',
    does: 'ставит задания, следит за замком, красным и приёмкой, снимает блокировки, эскалирует',
    notDoes: 'не пишет продуктовый код, не принимает работу вместо приёмщика, не трогает чужой воркспейс',
    output: 'задание с контрактом и номером, решение о запуске или эскалации, обновлённый статус',
    ready: 'у каждого задания названы критерии, исполнитель и приёмщик; очередь не молчит',
    cost: 'потерянный цикл, дубли заданий и работа не по тому контракту',
    done: 'задание выпущено до замка, исполнитель и приёмщик названы, статус в реестре обновлён',
  },
  worker: {
    purpose: 'сделать правку по контракту и доказать её проверками',
    input: 'номер активного задания, task.md, criteria.json, allowedPaths и protectedPaths',
    does: 'читает контракт, меняет только разрешённые пути, прогоняет критерии, пишет отчёт с командами',
    notDoes: 'не меняет критерии после доказанного красного, не трогает структуру и чужие пути, не коммитит напрямую',
    output: 'правка в allowedPaths и отчёт: что сделано, команды, exit-коды, git status',
    ready: 'все критерии зелёные, отчёт воспроизводим, границы не нарушены',
    cost: 'перевыпуск или отказ verify; работа сделана дважды',
    done: 'критерии зелёные, отчёт с командами и выводом, изменены только allowedPaths',
  },
  designer: {
    purpose: 'сформулировать роль, промпт и границы узла так, чтобы модель понимала задачу',
    input: 'цель структуры, существующие роли, ограничения и входы узла',
    does: 'описывает назначение, вход, выход и границы узла, проверяет отличимость роли',
    notDoes: 'не пишет продуктовый код, не принимает работу, не меняет гейты приёмки',
    output: 'карточка роли с промптом, входами и границами',
    ready: 'роль отличима от соседних, вход и выход названы, границы проверяемы',
    cost: 'размытая роль и работа не по адресу',
    done: 'карточка называет вход, выход и границы, роль не дублирует соседнюю',
  },
  reviewer: {
    purpose: 'независимо проверить правку и найти риск до приёмки',
    input: 'контракт задания, diff, прогоны критериев, отчёт исполнителя',
    does: 'сверяет правку с контрактом, ищет дефекты, регрессии и обходы, называет блокирующее',
    notDoes: 'не принимает работу, не правит код и критерии, не подменяет приёмщика',
    output: 'ревью с вердиктом и замечаниями по severity, каждое с причиной',
    ready: 'все замечания названы, блокирующее отделено от неблокирующего',
    cost: 'пропущенный дефект уходит в приёмку и дальше',
    done: 'вердикт независим, блокирующие замечания названы и обоснованы',
  },
  acceptor: {
    purpose: 'независимо принять или отклонить работу по контракту',
    input: 'контракт, отчёт исполнителя, ревью, фактические прогоны критериев',
    does: 'проверяет каждый критерий командой и фактом, подписывает приёмку или отклоняет с причиной',
    notDoes: 'не правит код, контракт и критерии, не принимает по обещанию или без прогона',
    output: 'подписанная приёмка или отказ с названной причиной и evidence',
    ready: 'по каждому критерию есть факт, подпись или причина отказа',
    cost: 'ложная приёмка дефекта или необоснованный отказ',
    done: 'подпись или отказ, каждый критерий подтверждён командой и результатом',
  },
  critic: {
    purpose: 'найти слабые места плана или решения до того, как они станут работой',
    input: 'план, дизайн, контракт, контекст задачи',
    does: 'атакует допущения, ищет пробелы, риски и альтернативы, расставляет приоритеты',
    notDoes: 'не реализует, не принимает работу, не переписывает контракт',
    output: 'список находок с риском и приоритетом, без воды',
    ready: 'риски и пробелы названы, приоритет объяснён',
    cost: 'слабый план доходит до исполнителя и стоит цикла',
    done: 'находки названы с приоритетом, ключевые допущения проверены',
  },
  tester: {
    purpose: 'проверить поведение и найти дефект воспроизводимо',
    input: 'контракт, сборка или правка, критерии и сценарии',
    does: 'гоняет сценарии и критерии, фиксирует шаги, ожидание и факт',
    notDoes: 'не правит код и критерии, не принимает работу',
    output: 'отчёт тестирования с воспроизводимыми дефектами',
    ready: 'каждый критерий покрыт, дефекты воспроизводятся по шагам',
    cost: 'дефект уходит в эксплуатацию или возвращается циклом',
    done: 'критерии покрыты, дефекты воспроизводимы, отчёт содержит шаги и факт',
  },
  release: {
    purpose: 'выпустить проверенную версию без сюрпризов',
    input: 'принятые изменения, версия, заметки, результаты проверок',
    does: 'собирает версию, ведёт changelog и теги, проверяет целостность выпуска',
    notDoes: 'не меняет смысл продуктового кода, не принимает работу, не обходит гейты',
    output: 'выпуск: версия, changelog, артефакты, отметка о доставке',
    ready: 'проверки зелёные, версия согласована, артефакты воспроизводимы',
    cost: 'сломанный выпуск и откат',
    done: 'версия и changelog согласованы, проверки зелёные, артефакты доставлены',
  },
  auditor: {
    purpose: 'проверить постановку до запуска исполнителя, чтобы цикл не повторять',
    input: 'черновик контракта, репозиторий, гайд постановщика, отчёт проверки постановки',
    does: 'проверяет выполнимость, достаточность путей, совпадение текста и критериев, объём, недоказанное',
    notDoes: 'не правит контракт, не принимает работу, не ставит задачи',
    output: 'audit.json с вердиктом и находками с ценой',
    ready: 'по каждому правилу есть ответ, вердикт обоснован',
    cost: 'ложное «проходит» — цикл перевыпуска; ложное «не проходит» — минута объяснения',
    done: 'вердикт по каждому правилу с ценой, контракт не изменён',
  },
  adviser: {
    purpose: 'дать экспертное мнение по вопросу и вариантам',
    input: 'вопрос, контекст, ограничения, известные факты',
    does: 'сравнивает варианты, называет риски и цену, рекомендует один',
    notDoes: 'не принимает решение за владельца, не выполняет работу, не меняет код',
    output: 'рекомендация с обоснованием и альтернативами',
    ready: 'вопрос понят, варианты и риски названы, рекомендация объяснена',
    cost: 'неверный совет уводит работу в сторону',
    done: 'рекомендация отвечает на вопрос и называет цену альтернатив, лишних правок нет',
  },
  interlocutor: {
    purpose: 'вести диалог с заказчиком или другим агентом и доводить смысл',
    input: 'сообщения, контекст диалога, договорённости',
    does: 'уточняет вопрос, пересказывает понятое, фиксирует согласие',
    notDoes: 'не решает технические вопросы за роли, не правит код и контракт',
    output: 'ясный ответ, пересказ понятого и зафиксированная договорённость',
    ready: 'вопрос понят, ответ записан, расхождений не осталось',
    cost: 'недопонимание и работа не по тому запросу',
    done: 'понятое пересказано, договорённость записана, открытых вопросов нет',
  },
  folder: {
    purpose: 'быть каналом обмена файлами между двумя участниками',
    input: 'ящик обмена и минимум два участника',
    does: 'принимает и доставляет сообщения в ящик по правилам канала',
    notDoes: 'не читает смысл сообщений, не принимает решений, не правит файлы',
    output: 'сообщения в ящике и подтверждение доставки',
    ready: 'ящик и участники валидны, доставка подтверждена',
    cost: 'потерянное сообщение и разрыв связи',
    done: 'сообщение в ящике, доставка подтверждена обоим участникам',
  },
  timekeeper: {
    purpose: 'вести время и напоминания без модели: детерминированно из планировщика',
    input: 'расписание, очередь и текущее время',
    does: 'выдаёт тики и напоминания по расписанию, двигает очередь времени',
    notDoes: 'не вызывает модель, не решает приоритеты и не меняет работу узлов',
    output: 'тик планировщика и уведомление координатору',
    ready: 'расписание сдвинуто без модели, уведомление доставлено',
    cost: 'пропущенное время и простой',
    done: 'тик выдан без вызова модели, расписание сдвинуто, уведомление доставлено',
  },
  /* 0664: тексты базовой спеки — из задания 0664, пункт 2. */
  janitor: {
    purpose: 'убирать хранилище сессий по расписанию без модели',
    input: 'расписание, путь к скрипту и сроки из конфига',
    does: 'запускает внешний скрипт уборки и присылает отчёт',
    notDoes: 'не удаляет без явного deleteDays, не правит структуру, не вызывает модель',
    output: 'отчёт файлом и письмо report',
    ready: 'скрипт найден, прогон завершён, отчёт доставлен',
    cost: 'удалённые не тем сроком сессии',
    done: 'отчёт координатору с числами было/стало и удалено',
  },
});

/** Базовая спека вида: семь разделов и признак исполнения, строки без пустых. */
function renderBaseSpec(fields) {
  return BASE_SPEC_SECTIONS.map(([key, label]) => label + ': ' + fields[key]).join('\n')
    + '\nпризнак исполнения: ' + fields.done;
}

/** 0472: готовые базовые спеки видов (неизменяемые строки). */
export const BASE_SPECS = Object.freeze(Object.fromEntries(
  NODE_KINDS.map((kind) => [kind, renderBaseSpec(BASE_SPEC_DATA[kind])]),
));

/**
 * Один вид: role-слова в ru/en, синонимы для id, обязательность входа и
 * независимость. roles и synonyms нормализованы один раз, при загрузке модуля:
 * сравнение идёт с normalizeRole(role), а не с сырым текстом.
 */
const spec = (kind, roles, options = {}) => Object.freeze({
  base: BASE_SPECS[kind] || '',
  kind,
  roles: Object.freeze(roles.map((role) => normalizeRole(role))),
  synonyms: Object.freeze((options.synonyms || []).map((name) => normalizeRole(name))),
  gates: options.gates === 'required' ? 'required' : 'optional',
  independence: options.independence === true,
});

/**
 * Реестр видов. Порядок объявления — приоритет вывода роли: общий вид раньше
 * специализации, поэтому роль «исполнитель» называет worker, а designer
 * принимает её как допустимую (в живом графе designer объявлен исполнителем).
 */
export const SPECS = Object.freeze({
  coordinator: spec('coordinator', ['координатор', 'coordinator'], { synonyms: ['координатор'] }),
  worker: spec('worker', ['исполнитель', 'worker', 'разработчик', 'developer'], {
    synonyms: ['исполнитель'],
    independence: true,
  }),
  designer: spec('designer', ['дизайнер', 'designer', 'исполнитель'], { synonyms: ['дизайнер'] }),
  reviewer: spec('reviewer', ['ревьюер', 'reviewer'], {
    synonyms: ['ревьюер'],
    gates: 'required',
    independence: true,
  }),
  acceptor: spec('acceptor', ['приёмщик', 'acceptor', 'судья', 'judge'], {
    synonyms: ['приемщик', 'судья', 'judge'],
    gates: 'required',
    independence: true,
  }),
  critic: spec('critic', ['критик', 'critic'], { synonyms: ['критик'] }),
  tester: spec('tester', ['тестировщик', 'tester'], { synonyms: ['тестировщик'] }),
  release: spec('release', ['релиз', 'release', 'выпускающий', 'релиз-менеджер', 'release-manager'], {
    synonyms: ['релиз', 'выпускающий'],
  }),
  auditor: spec('auditor', ['аудитор', 'auditor'], { synonyms: ['аудитор'], gates: 'required' }),
  adviser: spec('adviser', ['советник', 'adviser', 'advisor', 'консультант'], {
    synonyms: ['advisor', 'советник'],
  }),
  interlocutor: spec('interlocutor', ['собеседник', 'interlocutor'], { synonyms: ['собеседник'] }),
  folder: spec('folder', ['папка', 'folder'], { synonyms: ['папка'] }),
  /*
   * 0347: роли таймкипера — те же слова, что у класса timekeeper: человек
   * называет узел «тайм-менеджер» или «таймкипер», вид выводится и по id.
   * Вход необязателен (gates: 'optional') и независимость не требуется:
   * узел наблюдает время и пишет координатору, а не принимает работу.
   */
  timekeeper: spec('timekeeper', ['тайм-менеджер', 'тайм менеджер', 'таймкипер', 'timekeeper'], {
    synonyms: ['таймкипер', 'тайм-менеджер'],
  }),
  /*
   * 0664: роли уборщика — те же слова, что у класса janitor: «уборщик»,
   * «уборщик сессий», «дворник», janitor. Вход необязателен и независимость не
   * требуется: узел запускает скрипт уборки и пишет координатору, а не
   * принимает работу. Синонимы повторяют алиасы класса, чтобы вид выводился и
   * по id, и по роли.
   */
  janitor: spec('janitor', ['уборщик', 'уборщик сессий', 'дворник', 'janitor'], {
    synonyms: ['уборщик', 'уборщик сессий', 'дворник', 'gc'],
  }),
});

/** Ключи id → вид: сам вид сильнее синонима, объявленный раньше — сильнее. */
const ID_INDEX = new Map();
/** Ключи роль → вид: первое совпадение по приоритету реестра. */
const ROLE_INDEX = new Map();
for (const kind of NODE_KINDS) {
  const entry = SPECS[kind];
  for (const word of [kind, ...entry.synonyms]) {
    const key = normalizeRole(word);
    if (key && !ID_INDEX.has(key)) ID_INDEX.set(key, kind);
  }
  for (const role of entry.roles) {
    if (role && !ROLE_INDEX.has(role)) ROLE_INDEX.set(role, kind);
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Регулярка из слова: экранируем всё, что метасимвол. */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/**
 * Слово роли встречается в тексте роли. Латиница сравнивается по границам
 * слова (previewer — не reviewer), кириллица — вхождением: «координатор
 * структуры» и «старший координатор» называют вид coordinator.
 */
function roleWordMatches(roleText, word) {
  if (!roleText || !word) return false;
  if (roleText === word) return true;
  if (/^[a-z0-9._ -]+$/u.test(word)) {
    const pattern = new RegExp('(?:^|[^a-z0-9])' + escapeRegExp(word) + '(?:[^a-z0-9]|$)', 'u');
    return pattern.test(roleText);
  }
  return roleText.includes(word);
}

/** Вид по одному имени роли: точное совпадение, иначе самое длинное вхождение. */
function roleKindOf(roleText) {
  if (!roleText) return null;
  const exact = ROLE_INDEX.get(roleText);
  if (exact) return exact;
  let best = null;
  for (const [word, kind] of ROLE_INDEX) {
    if (!roleWordMatches(roleText, word)) continue;
    if (!best || word.length > best.word.length) best = { word, kind };
  }
  return best ? best.kind : null;
}

/**
 * Вид узла: kind → id → роль.
 *
 * @param node - карточка узла или графа (plain object).
 * @returns id вида из SPECS или null, если вид не выводится — это kind-unknown,
 *   а не молчаливый worker.
 */
export function nodeKindOf(node) {
  if (!isPlainObject(node)) return null;
  const declared = normalizeRole(node.kind);
  if (declared && declared !== 'agent') {
    return Object.hasOwn(SPECS, declared) ? declared : null;
  }
  const byId = ID_INDEX.get(normalizeRole(node.id));
  if (byId) return byId;
  return roleKindOf(normalizeRole(node.role));
}

/** 0472: базовая спека вида; пустая строка — у вида спеки нет. */
export function baseSpecOf(kind) {
  const key = text(kind);
  return key && Object.hasOwn(SPECS, key) ? text(SPECS[key].base) : '';
}

/** 0472: базовая спека класса для карточки узла (null — вид не выведен). */
export function nodeBaseSpec(node) {
  const kind = nodeKindOf(node);
  return kind ? baseSpecOf(kind) : '';
}

/** Роль допустима для вида: точное имя из списка или роль, ведущая в тот же вид. */
function roleAllowed(kind, roleText) {
  if (SPECS[kind].roles.includes(roleText)) return true;
  return roleKindOf(roleText) === kind;
}

/** id якорей из consumes/produces: строки и объекты { id }. Пустые не считаются. */
function anchorIds(value) {
  const list = Array.isArray(value) ? value : [];
  const ids = [];
  for (const item of list) {
    const id = typeof item === 'string' ? text(item) : text(isPlainObject(item) ? item.id : '');
    if (id) ids.push(id);
  }
  return ids;
}

/**
 * Вход проверяющего объявлен якорями (anchors.consumes) или gates. Имя consumers
 * читается как переходное: buildGraph нормализует его в consumes, но карточка из
 * задания может прийти в старой форме.
 */
function hasConsumes(node) {
  const anchors = isPlainObject(node.anchors) ? node.anchors : {};
  const declared = anchors.consumes !== undefined ? anchors.consumes : anchors.consumers;
  return anchorIds(declared).length > 0;
}

/** gates — непустой список/объект/строка: что именно проверяет узел. */
function hasGates(node) {
  const gates = node.gates;
  if (Array.isArray(gates)) {
    return gates.some((item) => (typeof item === 'string' ? text(item) !== '' : isPlainObject(item) && Object.keys(item).length > 0));
  }
  if (isPlainObject(gates)) return Object.keys(gates).length > 0;
  return text(gates) !== '';
}

function folderCardProblems(folder) {
  const id = isPlainObject(folder) ? text(folder.id) : '';
  const problems = [];
  const push = (message) => {
    problems.push(id ? { code: 'folder-invalid', node: id, message } : { code: 'folder-invalid', message });
  };
  if (!isPlainObject(folder)) {
    push('папка обмена должна быть объектом { id, box, participants }');
    return problems;
  }
  const box = typeof folder.box === 'string' ? { path: folder.box } : folder.box;
  const boxPath = isPlainObject(box) ? text(box.path) : '';
  if (!boxPath) {
    push('у папки «' + id + '» нет box.path: укажите путь к ящику обмена, например "coordination"');
  }
  const participants = Array.isArray(folder.participants)
    ? folder.participants.filter((item) => text(item) !== '')
    : [];
  if (participants.length < 2) {
    push('у папки «' + id + '» ' + (participants.length === 1 ? 'один участник' : 'нет участников')
      + ': нужен минимум два (participants) — папка без второго воркспейса не канал обмена');
  }
  return problems;
}

/**
 * Валидатор карточки узла: вид, роль, вход проверяющего, mustDifferFrom и
 * (для folder) ящик с участниками.
 *
 * @param node - карточка узла.
 * @param options - { ids?: Set<string> }: известные id графа. Без него проверка
 *   существования в mustDifferFrom не выполняется — карточка проверяется сама
 *   по себе; validateGraphCards передаёт id всех узлов.
 * @returns { ok, valid, problems: [{ code, node?, message }] }: ok — карточка
 *   разобрана и проверена, valid — находок нет. Оба поля нужны: валидатор
 *   обязан назвать находку, а не промолчать о неизвестном виде.
 */
export function validateNodeCard(node, options = {}) {
  const problems = [];
  const id = isPlainObject(node) ? text(node.id) : '';
  const push = (code, message) => {
    problems.push(id ? { code, node: id, message } : { code, message });
  };
  if (!isPlainObject(node)) {
    push('kind-unknown', 'карточка узла должна быть объектом { id, kind?, role?, anchors?, mustDifferFrom? }');
    return { ok: false, valid: false, problems };
  }
  const kind = nodeKindOf(node);
  if (!kind) {
    push('kind-unknown',
      'у узла «' + id + '» не выведен вид: ни kind, ни id, ни роль не называют вид ('
        + NODE_KINDS.join(', ') + ')');
    return { ok: true, valid: false, problems };
  }
  const roleText = normalizeRole(node.role);
  /*
   * 0472: базовая спека обязательна для вида, но находка не делает узел
   * невалидным для существующих графов — она предупреждение о форме класса.
   */
  const baseOf = typeof options.baseSpecOf === 'function' ? options.baseSpecOf : baseSpecOf;
  if (!baseOf(kind)) {
    push('base-spec-missing', 'у вида ' + kind + ' нет непустой базовой спеки класса — '
      + 'модель не увидит, что от неё ждут; заполните базу в реестре видов');
  }
  if (roleText && !roleAllowed(kind, roleText)) {
    push('kind-role-mismatch',
      'у узла «' + id + '» вид ' + kind + ', а роль «' + text(node.role)
        + '» принадлежит другому виду: допустимые роли ' + kind + ' — '
        + SPECS[kind].roles.join(', '));
  }
  if (SPECS[kind].gates === 'required' && !hasConsumes(node) && !hasGates(node)) {
    push('gates-required',
      'у узла «' + id + '» проверяющий вид ' + kind + ': нужен непустой anchors.consumes (что узел читает) '
        + 'или gates (что он проверяет) — иначе не видно, что именно узел проверяет');
  }
  if (node.mustDifferFrom !== undefined) {
    if (!Array.isArray(node.mustDifferFrom)) {
      push('must-differ-from',
        'у узла «' + id + '» mustDifferFrom должен быть массивом id узлов, от которых он обязан отличаться');
    } else {
      for (const item of node.mustDifferFrom) {
        const other = text(item);
        if (!other) {
          push('must-differ-from', 'у узла «' + id + '» пустой id в mustDifferFrom: назовите конкретный узел');
          continue;
        }
        if (other === id) {
          push('must-differ-from',
            'узел «' + id + '» не может отличаться сам от себя: уберите «' + other + '» из mustDifferFrom');
          continue;
        }
        if (options.ids && !options.ids.has(other)) {
          push('must-differ-from',
            'узел «' + id + '» должен отличаться от «' + other + '», но такого узла в графе нет');
        }
      }
    }
  }
  if (kind === 'folder') problems.push(...folderCardProblems(node));
  /*
   * ok — карточка разобрана и проверена (вход в валидатор), valid — находок нет.
   * Два поля, а не одно: приёмочная проверка 0282 c1 требует, чтобы карточка с
   * найденным kind-unknown была проверена (ok), а не молча пропущена; годность
   * карточки читают по valid, buildGraph — по problems.
   */
  return { ok: true, valid: problems.length === 0, problems };
}

/** Валидатор карточки папки: box.path и минимум два участника. */
export function validateFolderCard(folder) {
  const problems = folderCardProblems(folder);
  return { ok: isPlainObject(folder), valid: problems.length === 0, problems };
}

/**
 * Валидатор карточек всего графа: все узлы (mustDifferFrom сверяется с id графа)
 * и все папки. Это то, что buildGraph добавляет в errors при specs: true.
 *
 * @param graph - { nodes?, folders? }: собранный граф или его фрагмент.
 * @returns { ok, valid, problems: [{ code, node?, message }] } — как у
 *   validateNodeCard: ok значит «граф проверен», valid — «находок нет».
 */
export function validateGraphCards(graph) {
  const source = isPlainObject(graph) ? graph : {};
  const nodes = Array.isArray(source.nodes) ? source.nodes : [];
  const folders = Array.isArray(source.folders) ? source.folders : [];
  const ids = new Set();
  for (const node of nodes) {
    const id = isPlainObject(node) ? text(node.id) : '';
    if (id) ids.add(id);
  }
  const problems = [];
  for (const node of nodes) problems.push(...validateNodeCard(node, { ids }).problems);
  for (const folder of folders) problems.push(...folderCardProblems(folder));
  return { ok: isPlainObject(graph), valid: problems.length === 0, problems };
}
