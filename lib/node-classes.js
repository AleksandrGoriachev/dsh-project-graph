/**
 * Классы узлов (задание 0311): реестр фиксированных возможностей.
 *
 * Узел перестаёт быть произвольным набором ролей-строк: у класса есть
 * жёстко зафиксированные в коде возможности, а не свободный текст. Класс
 * выводится из роли по одной карте; legacy-id (координатор, reviewer-*, аудитор)
 * работает только тогда, когда роль пуста или не назвала класс.
 *
 * Здесь один источник правды для панели и API: `NODE_CAPABILITIES` называет
 * полный набор возможностей, `NODE_CLASSES` — что каждый класс вправе делать.
 * Ни панель, ни API не задают своих списков возможностей, иначе «судья не
 * пишет код» держалось бы на двух разных картах.
 *
 * Модуль чистый: ни файлов, ни структуры, ни DSH — только узел на входе и
 * класс/строка на выходе. Нормализация роли — та же, что у политики роли
 * (lib/role-policy.js): регистр, «ё» и лишние пробелы не важны.
 */
import { normalizeRole } from './role-policy.js';

/**
 * Все возможности узла: 14 имён. Значение — boolean у каждого класса.
 * Список заморожен: расширение возможно только заданием, а не случайной
 * правкой панели.
 *
 * 0772: добавлена возможность `analyze` для канонического read-only класса
 * `analyst`. Она не даёт записи, запуска, задач и правки структуры; старые 13
 * имён и их значения у существующих классов не менялись.
 */
export const NODE_CAPABILITIES = Object.freeze([
  'writeProductCode',
  'writeTests',
  'design',
  'review',
  'accept',
  'audit',
  'critique',
  'test',
  'release',
  'advise',
  'issueTasks',
  'spawn',
  'editStructure',
  /* 0772: явная read-only возможность аналитика, без write/exec-прав. */
  'analyze',
]);

/**
 * Возможности класса: все 13 полей, каждое boolean; посторонних ключей нет.
 * Объект замораживается — иначе класс «похудел» бы во время работы панели.
 */
function capabilitiesOf(allowed) {
  const granted = new Set(allowed);
  const value = {};
  for (const capability of NODE_CAPABILITIES) value[capability] = granted.has(capability);
  return Object.freeze(value);
}

/**
 * Один класс: id, человеческая подпись, kind (совместим с ANCHOR_KINDS) и
 * замороженные возможности. kind равен id: класс узла и вид якорей называют
 * одно и то же множество.
 */
function nodeClass(id, title, allowed) {
  return Object.freeze({
    id,
    title,
    kind: id,
    capabilities: capabilitiesOf(allowed),
  });
}

/**
 * Реестр классов: 14 записей. Матрица зафиксирована заданием 0311: судья не
 * пишет продуктовый код, ревьюер не проектирует, координатор не пишет код, а
 * выдаёт задачи, запускает узлы и правит структуру.
 *
 * 0344: таймкипер — наблюдатель времени. Его работа — смотреть на периоды
 * останова и писать координатору; продуктового кода, ревью и приёмки у него
 * нет ни одной возможности, и это не урезание, а определение класса.
 *
 * 0664: уборщик сессий — такой же служебный класс без единой возможности: он
 * не пишет код, не ревьюит, не принимает и не правит структуру, а по
 * расписанию запускает внешний скрипт уборки хранилища. Запись стоит в конце
   * реестра: новый класс не должен перехватывать прежние роли.
   *
   * 0772: аналитик — канонический read-only класс. Ему выдана только
   * возможность analyze; writeProductCode/writeTests/editStructure/spawn/
   * issueTasks/release у него отсутствуют. Класс не маппится в worker или
   * adviser и стоит в конце реестра, чтобы не перехватывать прежние роли.
 */
export const NODE_CLASSES = Object.freeze({
  coordinator: nodeClass('coordinator', 'Координатор', ['issueTasks', 'spawn', 'editStructure']),
  worker: nodeClass('worker', 'Исполнитель', ['writeProductCode', 'writeTests']),
  /*
   * 0321: в палитре класс называется «Дизайнер» (решение заказчика: дизайнер —
   * макеты и спецификация применения, код не пишет). Возможности не расширены:
   * design-only, как и матрица 0311.
   */
  designer: nodeClass('designer', 'Дизайнер', ['design']),
  reviewer: nodeClass('reviewer', 'Ревьюер', ['review']),
  judge: nodeClass('judge', 'Приёмщик', ['accept']),
  critic: nodeClass('critic', 'Критик', ['critique']),
  tester: nodeClass('tester', 'Тестировщик', ['test', 'writeTests']),
  release: nodeClass('release', 'Выпускающий', ['release']),
  auditor: nodeClass('auditor', 'Аудитор', ['audit']),
  adviser: nodeClass('adviser', 'Советник', ['advise']),
  security: nodeClass('security', 'Безопасность', ['audit']),
  timekeeper: nodeClass('timekeeper', 'Тайм-менеджер', []),
  /* 0664: уборщик сессий — служебный узел без возможностей, как таймкипер. */
  janitor: nodeClass('janitor', 'Уборщик сессий', []),
  /* 0772: канонический read-only аналитик (только analyze). */
  analyst: nodeClass('analyst', 'Аналитик', ['analyze']),
});

/**
 * Алиасы ролей ru/en. Ключи нормализованы один раз, при загрузке модуля:
 * сравнение идёт с normalizeRole(role), а не с сырым текстом.
 * «Приёмщик» после нормализации — «приемщик»: «ё» не различает роли.
 */
const ROLE_ALIASES = [
  ['координатор', 'coordinator'], ['coordinator', 'coordinator'],
  ['исполнитель', 'worker'], ['worker', 'worker'],
  ['проектировщик', 'designer'], ['дизайнер', 'designer'], ['designer', 'designer'],
  ['ревьюер', 'reviewer'], ['reviewer', 'reviewer'],
  ['приёмщик', 'judge'], ['приемщик', 'judge'], ['судья', 'judge'],
  ['judge', 'judge'], ['acceptor', 'judge'],
  ['критик', 'critic'], ['critic', 'critic'],
  ['тестировщик', 'tester'], ['tester', 'tester'],
  ['выпускающий', 'release'], ['release', 'release'],
  ['аудитор', 'auditor'], ['auditor', 'auditor'],
  ['советник', 'adviser'], ['собеседник', 'adviser'], ['adviser', 'adviser'],
  ['безопасность', 'security'], ['security', 'security'],
  ['тайм-менеджер', 'timekeeper'], ['тайм менеджер', 'timekeeper'],
  ['таймкипер', 'timekeeper'], ['timekeeper', 'timekeeper'],
  /* 0664: уборщик сессий — слова роли и класса, как у таймкипера. */
  ['уборщик', 'janitor'], ['уборщик сессий', 'janitor'], ['дворник', 'janitor'],
  ['janitor', 'janitor'], ['gc', 'janitor'],
  /* 0772: аналитик — канонический класс, а не worker/adviser. */
  ['аналитик', 'analyst'], ['analyst', 'analyst'],
];

const ROLE_INDEX = new Map();
for (const [alias, classId] of ROLE_ALIASES) {
  const key = normalizeRole(alias);
  if (!ROLE_INDEX.has(key)) ROLE_INDEX.set(key, classId);
}

/**
 * Legacy-id: совместимость с структурами, где роль пустая или названа иначе,
 * а узел всё равно узнаётся по адресу. Ровно три формы задания: coordinator,
 * reviewer* и auditor. Роль сильнее: сюда попадают только после неё.
 */
function legacyClassId(id) {
  const value = String(id === undefined || id === null ? '' : id).trim().toLowerCase();
  if (!value) return null;
  if (value === 'coordinator') return 'coordinator';
  if (value === 'auditor') return 'auditor';
  if (/^reviewer/u.test(value)) return 'reviewer';
  return null;
}

/** Найденный класс: форма ответа nodeClassOf для успеха. */
function found(classId, source) {
  return { ok: true, classId, klass: NODE_CLASSES[classId], source };
}

/** Отказ: класса нет, причина названа — unknown-role или no-role. */
function missing(reason) {
  return { ok: false, reason };
}

/**
 * 0664: класс, названный объявлением карточки — `type` палитры или `kind` вида.
 * Строка принимается, только если это имя класса из реестра: «worker-1» и
 * «janitor-backup» классом не становятся, а роль уже проверена выше.
 */
function declaredClassId(entry) {
  for (const field of ['type', 'kind']) {
    const value = normalizeRole(entry[field]);
    if (value && Object.hasOwn(NODE_CLASSES, value)) return value;
  }
  return null;
}

/**
 * Класс узла по роли, затем по объявленному type/kind карточки, затем по
 * legacy-id.
 *
 * @param node - карточка узла (plain object).
 * @returns { ok: true, classId, klass, source: 'role'|'type'|'id' } или
 *   { ok: false, reason: 'unknown-role'|'no-role' }. Неизвестная роль не
 *   угадывается: «погромист» — это unknown-role, а не молчаливый worker.
 */
export function nodeClassOf(node) {
  const entry = node && typeof node === 'object' && !Array.isArray(node) ? node : {};
  const role = normalizeRole(entry.role);
  if (role) {
    const byRole = ROLE_INDEX.get(role);
    if (byRole) return found(byRole, 'role');
    const byId = legacyClassId(entry.id);
    if (byId) return found(byId, 'id');
    return missing('unknown-role');
  }
  /* 0664: карточка палитры несёт класс в type, граф — в kind; роль сильнее. */
  const byDeclared = declaredClassId(entry);
  if (byDeclared) return found(byDeclared, 'type');
  const byId = legacyClassId(entry.id);
  if (byId) return found(byId, 'id');
  return missing('no-role');
}

/**
 * Строки панели: по одной на узел, в порядке узлов. Вход не мутируется —
 * панель и API получают копии ссылок на замороженные возможности, а не
 * собственный изменяемый список.
 *
 * @param nodes - массив узлов графа.
 * @returns [{ id, classId: string|null, title: string|null,
 *   capabilities: object|null, source: 'role'|'id'|'none', reason: string|null }].
 */
export function nodeClassRows(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  return list.map((node) => {
    const entry = node && typeof node === 'object' && !Array.isArray(node) ? node : {};
    const id = entry.id === undefined || entry.id === null ? '' : String(entry.id);
    const result = nodeClassOf(entry);
    if (!result.ok) {
      return { id, classId: null, title: null, capabilities: null, source: 'none', reason: result.reason };
    }
    const klass = result.klass;
    return {
      id,
      classId: klass.id,
      title: klass.title,
      capabilities: klass.capabilities,
      source: result.source,
      reason: null,
    };
  });
}
