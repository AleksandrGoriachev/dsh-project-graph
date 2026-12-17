/**
 * 0685: проверка узла перед эксплуатацией — каждый параметр подтверждён до запуска.
 *
 * Заказчик: «обеспечь полноценную проверку узлов перед выводом в эксплуатацию,
 * чтобы каждый параметр был проверен и подтверждён как работоспособный».
 * Сохранение узла проверяет форму (маршрут, расписание, поля), а работоспособность
 * (файл скрипта, симлинк, наличие node, модель, адресат отчёта) выяснялась только
 * при первом прогоне. Этот модуль спрашивает всё до прогона.
 *
 * Модуль чистый: node:fs/node:path плюс разборы расписания и классов узла, ни
 * сети, ни DSH, ни записи в структуру. Файловая система приходит окружением,
 * чтобы тест подменял её без временных файлов:
 *
 *   checkNode({ node, graph, env }) -> { verdict: 'ok'|'warn'|'fail', checks: [...] }
 *
 *   env.hasNode  boolean (или функция) — есть ли node, которым узел запускается;
 *   env.exists  (путь) -> boolean — путь существует;
 *   env.lstat   (путь) -> объект lstat или null — stat без перехода по симлинку;
 *   env.access  (путь) -> boolean — файл читаем.
 *
 * Каждая находка — { code, level, message, fix }: level 'ok'|'warn'|'fail',
 * message словами, fix — рецепт правки (пустой у ok). Правило вердикта: хоть
 * одна fail — 'fail'; иначе хоть одна warn — 'warn'; иначе 'ok'. Исключений
 * проверка не бросает: недоступный файл — находка, а не падение панели.
 *
 * 0702: скрипт уборки — либо абсолютный путь, либо стабильная ссылка
 * plugin:session-gc, которая проверяется тем же перебором кандидатов, что и
 * запуск. Абсолютный путь внутри каталога плагина с версией получает warn:
 * после обновления он станет мёртвым, а ссылка — нет.
 */
import fs from 'node:fs';
import path from 'node:path';

import { defaultJanitorScript, janitorCandidates } from './janitor-default.js';
import { nodeClassOf } from './node-classes.js';
import { isValidTimeZone, parseTimeOfDay } from './schedule.js';

/** Расширения, которые запускает node: иначе прогон — ошибка рантайма. */
const SCRIPT_EXTENSIONS = Object.freeze(['.mjs', '.js']);

/** 0702: стабильная ссылка на встроенный скрипт уборки. */
const PLUGIN_SCRIPT = 'plugin:session-gc';

/** 0702: каталог плагина с версией — после обновления путь в нём станет мёртвым. */
const VERSIONED_PLUGIN_DIR = /(?:^|[\\/])dsh-project-graph-\d+\.\d+\.\d+(?:[\\/]|$)/u;

/** 0725: имя скрипта уборки — по нему узнаётся устаревшая копия установщика. */
const JANITOR_SCRIPT_NAME = 'session-gc.mjs';

/** 0725: каталог, куда установщик кладёт внешнюю копию скрипта: <dsh-home>/tools. */
const INSTALLER_TOOLS_DIR = 'tools';

/** Карантин по умолчанию — тот же, что у чтения структуры и запуска уборщика. */
const QUARANTINE_DAYS = 7;

/** Служебные классы без модели: они не запускают LLM. */
const NO_MODEL_CLASSES = Object.freeze(['coordinator', 'timekeeper', 'janitor']);

/** Классы без обязательной исходящей связи report: у таймкипера свой маршрут. */
const REPORT_EXEMPT_CLASSES = Object.freeze(['timekeeper']);

/** Подписи служебных классов: отказ называет узел словами, а не кодом. */
const CLASS_TITLES = Object.freeze({
  coordinator: 'координатор',
  timekeeper: 'таймкипер',
  janitor: 'уборщик сессий',
});

/** Рецепт правки скрипта: один текст на все отказы файла. */
const SCRIPT_FIX = 'Задайте janitor.script абсолютным путём к существующему файлу .mjs или .js — '
  + 'например "/opt/dsh/session-gc.mjs" — или стабильной ссылкой "plugin:session-gc": она '
  + 'разрешается в скрипт текущего плагина при каждом запуске и переживает обновления. Симлинк '
  + 'не годится: запускается настоящий файл, а не ссылка.';

/** 0725: рецепт для устаревшей копии — ссылка на встроенный скрипт вместо пути. */
const SCRIPT_FIX_LEGACY = 'Задайте janitor.script стабильной ссылкой "plugin:session-gc": она '
  + 'разрешается в скрипт текущего плагина при каждом запуске и переживает обновления. Копия '
  + 'session-gc.mjs в каталоге tools вне плагина не обновляется вместе с плагином и не защищает '
  + 'субагентские сессии.';

/** Рецепт правки сроков уборки: числа дней, без строк и дробей. */
const DAYS_FIX = 'Сроки уборки — положительные целые числа дней: '
  + '"quarantineDays": 7, "deleteDays": 30 (удаление не раньше карантина).';

/** Рецепт правки адресата отчёта: исходящая связь report в структуре. */
const REPORT_FIX = 'Добавьте связь report от узла к тому, кто принимает его отчёт: '
  + '{ "from": "<узел>", "to": "coordinator", "kind": "report" } в structure/*.json.';

/** Строка без пробелов по краям; не-строка — пустая строка. */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Объект, а не массив и не null: одна проверка формы на весь модуль. */
function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Находка проверки: ровно четыре поля, fix у успеха пустой. */
function finding(code, level, message, fix = '') {
  return { code, level, message, fix };
}

const ok = (code, message) => finding(code, 'ok', message);
const warn = (code, message, fix) => finding(code, 'warn', message, fix);
const fail = (code, message, fix) => finding(code, 'fail', message, fix);

/** Вызов окружения без исключений: недоступность — false, а не падение. */
function attempt(fn, value, fallback) {
  try {
    return fn(value);
  } catch {
    return fallback;
  }
}

/**
 * Окружение по умолчанию: настоящая файловая система и текущий node.
 * Публичных путей наружу не отдаёт, только ответы на три вопроса проверки.
 */
function defaultEnv() {
  return Object.freeze({
    hasNode: Boolean(process && process.execPath),
    exists(target) {
      try {
        fs.accessSync(target, fs.constants.F_OK);
        return true;
      } catch {
        return false;
      }
    },
    lstat(target) {
      try {
        return fs.lstatSync(target);
      } catch {
        return null;
      }
    },
    access(target) {
      try {
        fs.accessSync(target, fs.constants.R_OK);
        return true;
      } catch {
        return false;
      }
    },
  });
}

/** Окружение из входа: не заданное поле берёт значение настоящего окружения. */
function readEnv(raw) {
  const fallback = defaultEnv();
  const source = isPlainObject(raw) ? raw : {};
  const hasNode = source.hasNode === undefined
    ? fallback.hasNode
    : (typeof source.hasNode === 'function' ? Boolean(attempt(source.hasNode, undefined, false)) : Boolean(source.hasNode));
  return {
    hasNode,
    exists: typeof source.exists === 'function' ? source.exists : fallback.exists,
    lstat: typeof source.lstat === 'function' ? source.lstat : fallback.lstat,
    access: typeof source.access === 'function' ? source.access : fallback.access,
  };
}

/** Класс узла по роли/type/kind: тот же реестр, что у панели и политики роли. */
function classIdOf(node) {
  try {
    const found = nodeClassOf(node);
    return found && found.ok === true ? found.classId : '';
  } catch {
    return '';
  }
}

/**
 * Канал узла: prompt или janitor. Пустое — узлу нечего исполнять, и это fail
 * ещё до маршрута: модель без роли запускать нечего.
 */
function roleCheck(node, id, hasPrompt, janitorField) {
  if (hasPrompt) return ok('role', 'роль подтверждена: у узла есть prompt со спекой');
  if (janitorField !== null) return ok('role', 'роль подтверждена: у узла есть канал уборки janitor');
  return fail('role',
    'у узла «' + id + '» нет ни prompt, ни janitor: узлу нечего исполнять',
    'Допишите prompt — роль и Definition of Done словами — или задайте janitor.script для канала уборки.');
}

/**
 * Маршрут модели: координатор, таймкипер и уборщик модель не запускают,
 * остальным нужны и provider, и model. Это проверка объявления, а не службы
 * llm: живая доступность пары спрашивается при сохранении (POST /api/node).
 */
function routeCheck(node, id, classId) {
  if (NO_MODEL_CLASSES.includes(classId)) {
    return ok('route', CLASS_TITLES[classId] + ' модель не запускает: маршрут не требуется');
  }
  const provider = text(node.provider);
  const model = text(node.model);
  const missing = [];
  if (!provider) missing.push('provider');
  if (!model) missing.push('model');
  if (missing.length === 0) {
    return ok('route', 'маршрут задан: ' + provider + '/' + model);
  }
  return fail('route',
    'у узла «' + id + '» не задан маршрут: нет ' + missing.join(' и '),
    'Выберите провайдера и модель из живого каталога — узел без обоих полей не запустится.');
}

/**
 * Расписание: существующий разбор lib/schedule.js — время строго HH:MM и
 * часовой пояс, который знает Intl. Отсутствие расписания — предупреждение,
 * а не ошибка: ручной узел запускается по поручению, и это допустимо.
 */
function scheduleChecks(node, id) {
  const schedule = node.schedule;
  if (schedule === undefined || schedule === null || schedule === '') {
    return [warn('schedule',
      'расписания нет: узел ручной, сама панель его по часам не запускает',
      'Чтобы узел запускался сам, задайте schedule: { "at": "09:00", "timeZone": "Europe/Moscow" }.')];
  }
  if (!isPlainObject(schedule)) {
    return [fail('schedule',
      'у узла «' + id + '» schedule должен быть объектом { at: "HH:MM", timeZone: "Europe/Moscow" }',
      'Передайте время и часовой пояс объектом: schedule.at и schedule.timeZone.')];
  }
  const at = text(schedule.at);
  const timeZone = text(schedule.timeZone);
  if (!parseTimeOfDay(at)) {
    return [fail('schedule',
      'у узла «' + id + '» schedule.at должен быть временем строго HH:MM, получено «' + (at || 'пусто') + '»',
      'Пишите время 24-часовым: "09:00", "18:30". «9:00» и «24:00» расписанием не являются.')];
  }
  if (!isValidTimeZone(timeZone)) {
    return [fail('schedule',
      'у узла «' + id + '» schedule.timeZone должен быть часовым поясом Intl, получено «'
        + (timeZone || 'пусто') + '»',
      'Укажите пояс из базы Intl, например "Europe/Moscow": иначе планировщик не знает, когда запускать.')];
  }
  return [ok('schedule', 'расписание: ежедневно в ' + at + ' (' + timeZone + ')')];
}

/**
 * 0702: стабильная ссылка plugin:session-gc — тот же перебор кандидатов, что у
 * запуска (defaultJanitorScript), но пробы файла берутся из окружения проверки:
 * тест подаёт своё дерево, API — настоящее. Ссылка обязана разрешиться в годный
 * файл; иначе fail с перечнем проверенных мест.
 */
function pluginScriptChecks(id, env) {
  let found = null;
  try {
    found = defaultJanitorScript({ probe: { lstat: env.lstat, access: env.access } });
  } catch {
    found = null;
  }
  if (!found || !found.script) {
    const places = found && Array.isArray(found.candidates) && found.candidates.length > 0
      ? found.candidates.join(', ')
      : 'каталог установленного плагина';
    return [fail('janitor-script',
      'у узла «' + id + '» встроенный скрипт уборки не найден: ' + places,
      (found && found.fix) || SCRIPT_FIX)];
  }
  return [ok('janitor-script',
    'встроенный скрипт уборки разрешается в годный файл: ' + found.script
      + ' — стабильная ссылка переживает обновления')];
}

/**
 * 0725: корень текущего плагина — каталог, в котором лежит этот модуль.
 * Кандидат по умолчанию из janitorCandidates — <корень>/tools/session-gc.mjs,
 * поэтому корень на два уровня выше. Пустой ответ значит «не знаем»: тогда
 * устаревшая копия не обвиняется, ложный fail хуже пропуска.
 */
function currentPluginRoot() {
  try {
    const candidate = janitorCandidates({})[0];
    return candidate ? path.dirname(path.dirname(candidate)) : '';
  } catch {
    return '';
  }
}

/** 0725: путь лежит вне каталога текущего плагина. */
function outsidePlugin(script) {
  const root = currentPluginRoot();
  if (!root) return false;
  const relative = path.relative(root, script);
  return relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative);
}

/**
 * 0725: устаревшая копия скрипта уборки. Копию узнаём по трём признакам: имя
 * session-gc.mjs, каталог tools (именно туда установщик кладёт внешнюю копию —
 * DSH_HOME/tools или HOME/.dsh/tools) и путь вне каталога текущего плагина.
 * Такой файл не обновляется вместе с плагином и не защищает субагентские
 * сессии. Свой скрипт с другим именем или вне tools остаётся допустимым:
 * абсолютный путь не запрещён, пример из рецепта (/opt/dsh/session-gc.mjs) —
 * осознанная установка человека, а не забытая копия установщика.
 */
function legacyInstallerCopy(script) {
  if (path.basename(script) !== JANITOR_SCRIPT_NAME) return false;
  if (path.basename(path.dirname(script)) !== INSTALLER_TOOLS_DIR) return false;
  return outsidePlugin(script);
}

/**
 * Файл скрипта уборки: абсолютный путь, .mjs/.js, существует, не симлинк,
 * читаем. Порядок тот же, что у запуска (lib/janitor-run.js): сначала lstat
 * без перехода по ссылке, потом существование и чтение. Стабильная ссылка
 * проверяется отдельно; абсолютный путь внутри каталога плагина с версией
 * получает warn — после обновления он станет мёртвым. 0725: копия установщика
 * вне плагина — fail с рецептом на стабильную ссылку.
 */
function janitorScriptChecks(janitor, env, id) {
  const script = text(janitor && janitor.script);
  if (!script) {
    return [fail('janitor-script',
      'у узла «' + id + '» не задан janitor.script: уборщику нечем запускать скрипт уборки', SCRIPT_FIX)];
  }
  if (script === PLUGIN_SCRIPT) return pluginScriptChecks(id, env);
  if (!path.isAbsolute(script)) {
    return [fail('janitor-script',
      'у узла «' + id + '» janitor.script должен быть абсолютным путём или ровно строкой '
        + '"plugin:session-gc", получено «' + script + '»', SCRIPT_FIX)];
  }
  if (!SCRIPT_EXTENSIONS.includes(path.extname(script).toLowerCase())) {
    return [fail('janitor-script',
      'у узла «' + id + '» janitor.script должен указывать на файл .mjs или .js, получено «' + script + '»',
      SCRIPT_FIX)];
  }
  const stats = attempt(env.lstat, script, null);
  if (!stats) {
    return [fail('janitor-script', 'скрипт уборки не найден: ' + script, SCRIPT_FIX)];
  }
  if (typeof stats.isSymbolicLink === 'function' && stats.isSymbolicLink()) {
    return [fail('janitor-script', 'скрипт уборки — символическая ссылка: ' + script, SCRIPT_FIX)];
  }
  if (typeof stats.isFile === 'function' && !stats.isFile()) {
    return [fail('janitor-script', 'скрипт уборки не файл: ' + script, SCRIPT_FIX)];
  }
  if (attempt(env.exists, script, false) !== true) {
    return [fail('janitor-script', 'скрипт уборки не найден: ' + script, SCRIPT_FIX)];
  }
  if (attempt(env.access, script, false) !== true) {
    return [fail('janitor-script',
      'скрипт уборки не читается: ' + script,
      'Проверьте права на файл: уборщик запускает его тем же пользователем, что и панель.')];
  }
  const checks = [ok('janitor-script', 'скрипт уборки на месте, не симлинк и читается: ' + script)];
  if (VERSIONED_PLUGIN_DIR.test(script)) {
    checks.push(warn('janitor-script-versioned',
      'путь с версией: после обновления плагина станет мёртвым — задайте plugin:session-gc: ' + script,
      'Замените абсолютный путь с версией плагина на стабильную ссылку "plugin:session-gc": '
        + 'она разрешается в скрипт текущего плагина при каждом запуске и переживает обновления.'));
    return checks;
  }
  if (legacyInstallerCopy(script)) {
    return [fail('janitor-script-legacy',
      'скрипт уборки — устаревшая копия вне плагина: ' + script
        + ' — она не обновляется вместе с плагином и не защищает субагентские сессии',
      SCRIPT_FIX_LEGACY)];
  }
  return checks;
}

/** Срок поля janitor: положительное целое; иное значение — находка вызывающего. */
function daysProblem(value) {
  return !Number.isInteger(value) || value <= 0;
}

/**
 * Сроки уборки: перенос и удаление — положительные целые дни, удаление не
 * раньше карантина. Ноль и дробь — fail (это не «сколько-то дней»), удаление
 * раньше карантина — warn с числами: файлы исчезнут до конца проверки.
 */
function janitorDaysChecks(janitor, id) {
  const checks = [];
  for (const [field, label] of [
    ['subagentDays', 'срок субагентских'],
    ['archiveDays', 'срок архивных'],
    ['quarantineDays', 'карантин'],
  ]) {
    const value = janitor[field];
    if (value === undefined || value === null) continue;
    if (daysProblem(value)) {
      checks.push(fail('janitor-days',
        'у узла «' + id + '» janitor.' + field + ' (' + label + ') должен быть положительным целым числом дней, '
          + 'получено ' + JSON.stringify(value),
        DAYS_FIX));
    }
  }
  const deleteDays = janitor.deleteDays;
  const deleteGiven = deleteDays !== undefined && deleteDays !== null && deleteDays !== '';
  if (deleteGiven && daysProblem(deleteDays)) {
    checks.push(fail('janitor-days',
      'у узла «' + id + '» janitor.deleteDays должен быть положительным целым числом дней, получено '
        + JSON.stringify(deleteDays),
      DAYS_FIX));
    return checks;
  }
  const quarantine = Number.isInteger(janitor.quarantineDays) && janitor.quarantineDays > 0
    ? janitor.quarantineDays
    : QUARANTINE_DAYS;
  if (!deleteGiven) {
    checks.push(ok('janitor-days',
      'удаление не задано: уборщик переносит и отчитывается, но ничего не удаляет'));
    return checks;
  }
  if (deleteDays < quarantine) {
    checks.push(warn('janitor-days',
      'у узла «' + id + '» удаление через ' + deleteDays + ' дн. раньше карантина ' + quarantine
        + ' дн.: файлы исчезнут до конца карантина',
      'Поставьте janitor.deleteDays не меньше janitor.quarantineDays (' + quarantine + ').'));
    return checks;
  }
  checks.push(ok('janitor-days',
    'сроки согласованы: удаление через ' + deleteDays + ' дн. при карантине ' + quarantine + ' дн.'));
  return checks;
}

/**
 * Адрес отчёта: исходящая связь report в графе. Таймкиперу она не нужна —
 * он пишет координатору своим маршрутом (lib/scheduler.js).
 */
function reportCheck(node, graph, id, classId) {
  if (REPORT_EXEMPT_CLASSES.includes(classId)) {
    return ok('report', 'таймкипер пишет координатору своим маршрутом: исходящая связь report не нужна');
  }
  const edges = Array.isArray(graph.edges) ? graph.edges : [];
  const report = edges.find((edge) => isPlainObject(edge)
    && text(edge.from) === text(node.id) && text(edge.kind) === 'report');
  if (report) {
    return ok('report', 'отчёт уходит по связи report: ' + id + ' → ' + text(report.to));
  }
  return fail('report',
    'у узла «' + id + '» нет исходящей связи report: результат некому отдать',
    REPORT_FIX);
}

/** Рантайм узла: без node не запускается ни прогон, ни скрипт уборки. */
function runtimeCheck(env, id, isJanitor) {
  if (env.hasNode === true) {
    return ok('node-runtime', 'node найден: узлу есть чем запускаться');
  }
  return fail('node-runtime',
    isJanitor
      ? 'узел «' + id + '»: node не найден — уборщику нечем запускать скрипт уборки'
      : 'узел «' + id + '»: node не найден — прогон запустить нечем',
    'Установите Node.js 20 или новее: без node не стартует ни один узел.');
}

/** Вердикт: fail сильнее warn, warn сильнее ok. */
function verdictOf(checks) {
  if (checks.some((item) => item.level === 'fail')) return 'fail';
  if (checks.some((item) => item.level === 'warn')) return 'warn';
  return 'ok';
}

/**
 * Проверить узел до эксплуатации.
 *
 * @param input - { node, graph, env }: объявление узла, граф (для связей) и
 *   окружение файловой системы; любое поле можно опустить — проверка честно
 *   назовёт то, чего не хватает, вместо исключения.
 * @returns { verdict: 'ok'|'warn'|'fail', checks: [{ code, level, message, fix }] }.
 */
export function checkNode(input = {}) {
  const source = isPlainObject(input) ? input : {};
  const node = isPlainObject(source.node) ? source.node : {};
  const graph = isPlainObject(source.graph) ? source.graph : {};
  const env = readEnv(source.env);
  const id = text(node.id) || '(без id)';
  const classId = classIdOf(node);
  const hasPrompt = Boolean(text(node.prompt));
  const janitorField = isPlainObject(node.janitor) ? node.janitor : null;
  const isJanitor = classId === 'janitor' || (janitorField !== null && !hasPrompt);

  const checks = [roleCheck(node, id, hasPrompt, janitorField)];
  checks.push(routeCheck(node, id, classId));
  checks.push(...scheduleChecks(node, id));
  if (isJanitor) {
    checks.push(...janitorScriptChecks(janitorField, env, id));
    checks.push(...janitorDaysChecks(janitorField || {}, id));
  }
  checks.push(reportCheck(node, graph, id, classId));
  checks.push(runtimeCheck(env, id, isJanitor));

  return { verdict: verdictOf(checks), checks };
}
