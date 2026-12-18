/**
 * 0664: уборщик сессий — исполнение без модели.
 *
 * Узел класса janitor не вызывает LLM: по расписанию он запускает готовый
 * внешний скрипт уборки хранилища сессий (путь приходит из конфига узла, в
 * публикуемом коде абсолютных путей нет), разбирает его JSON-итог и отдаёт
 * текст отчёта обратно планировщику. 0702: вместо абсолютного пути в конфиге
 * допустима стабильная ссылка plugin:session-gc — scriptOf разрешает её в
 * tools/session-gc.mjs текущего каталога плагина при каждом запуске, поэтому
 * обновление плагина не делает карточку мёртвой. Файл отчёта и доставку письма делает
 * lib/scheduler.js теми же writeNodeReport/deliverReport, что у тестировщика:
 * этот модуль их не импортирует, а получает готовые функции в options.
 *
 * Главное правило (заявка tv1, задание 0664): узел ничего не удаляет без
 * явного deleteDays. Пусто в deleteDays — запуск БЕЗ --apply, только отчёт;
 * dryRun (по умолчанию true, первый прогон) — тоже без --apply. --apply
 * появляется лишь когда задан непустой положительный deleteDays и dryRun
 * равен false. --prune не передаётся никогда, --home — тоже: хранилище берёт
 * сам скрипт, узел не выбирает чужой домашний каталог.
 *
 * Запуск — ровно одна команда: execFile(process.execPath, [script, ...args])
 * с shell: false, таймаутом и только известными флагами из чисел конфига.
 *
 * Модуль чистый: ни scheduler, ни DSH, ни сети. Побочные действия (файл
 * отчёта, письмо, журнал прогона) приходят замыканиями планировщика; без них
 * прогон честно закрывается error с причиной, а не молчанием.
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { defaultJanitorScript } from './janitor-default.js';

/** Предел одного прогона скрипта: зависшая уборка не держит тик. */
export const JANITOR_TIMEOUT_MS = 120000;

/** Потолок вывода скрипта: отчёт — строка JSON, 4 МБ хватает с запасом. */
export const JANITOR_MAX_OUTPUT_BYTES = 4 * 1024 * 1024;

/** Переменные окружения прогона: PATH, HOME, хранилище DSH, id живой сессии и корень воркспейса. */
const ENV_KEYS = Object.freeze(['PATH', 'HOME', 'DSH_HOME', 'DSH_SESSION_ID', 'DSH_WORKSPACE_ROOT']);

/** Потолок переносов за прогон: скрипт не уносит хранилище одной командой. */
export const JANITOR_MAX_MOVES = 2000;

/** Сроки по умолчанию — из заявки tv1 и задания 0664. */
const DAYS = Object.freeze({ subagent: 7, archive: 14, quarantine: 7 });

/** Сколько знаков хвоста stderr попадает в причину ошибки. */
const TAIL_LIMIT = 300;

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Положительное целое из конфига: пусто — умолчание, явное число — как есть.
 * Дробь и мусор не превращаются в «сколько-то дней»: берётся умолчание.
 */
function daysOf(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.trunc(number);
}

/**
 * Срок удаления: только явное положительное число. Пусто/null/мусор — null,
 * то есть «не удалять»: ошибка конфига не должна разрешать запись по ошибке.
 */
function deleteDaysOf(value) {
  if (value === undefined || value === null || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return null;
  return Math.trunc(number);
}

/** dryRun: поле не задано — true (первый прогон без записи); false — запись. */
function dryRunOf(entry) {
  return entry.dryRun === false ? false : true;
}

/**
 * Конфиг узла: script, schedule.at, quarantineDays/subagentDays/archiveDays,
 * deleteDays и dryRun. Числа нормализованы, отсутствующие — умолчаниями.
 *
 * 0665: с чтения структуры конфиг лежит полем узла node.janitor (lib/graph.js
 * кладёт туда проверенный объект), поэтому nested-форма главнее. Плоская форма
 * (поля прямо на узле) остаётся запасной: так конфиг передавали до 0665, и
 * прямые вызовы runJanitor не должны ломаться.
 *
 * @param node - узел графа (или карточка узла).
 * @returns замороженный объект конфига.
 */
export function janitorConfig(node) {
  const entry = isPlainObject(node) ? node : {};
  const source = isPlainObject(entry.janitor) ? entry.janitor : entry;
  const schedule = isPlainObject(entry.schedule) ? entry.schedule : {};
  return Object.freeze({
    script: text(source.script),
    scheduleAt: text(schedule.at),
    subagentDays: daysOf(source.subagentDays, DAYS.subagent),
    archiveDays: daysOf(source.archiveDays, DAYS.archive),
    quarantineDays: daysOf(source.quarantineDays, DAYS.quarantine),
    deleteDays: deleteDaysOf(source.deleteDays),
    dryRun: dryRunOf(source),
  });
}

/**
 * Аргументы одной команды. Всегда --json; сроки и --max — из конфига.
 * --apply только при явном deleteDays и dryRun: false. --prune и --home не
 * передаются никогда: прунинг не реализуется, чужой домашний каталог не
 * выбирается.
 */
export function janitorArgs(config) {
  const value = config || {};
  const apply = value.deleteDays !== null && value.deleteDays !== undefined
    && value.dryRun !== true;
  const args = ['--json'];
  if (apply) args.push('--apply');
  args.push('--subagent-days', String(value.subagentDays),
    '--archive-days', String(value.archiveDays),
    '--quarantine-days', String(value.quarantineDays),
    '--max', String(JANITOR_MAX_MOVES));
  return Object.freeze(args);
}

/** Расширения, которые запускает node: иначе прогон — ошибка рантайма, не уборка. */
const SCRIPT_EXTENSIONS = Object.freeze(['.mjs', '.js']);

/** 0702: стабильная ссылка на встроенный скрипт уборки (резолвится при каждом запуске). */
const PLUGIN_SCRIPT = 'plugin:session-gc';

/**
 * 0702: разрешение стабильной ссылки. Первый годный кандидат defaultJanitorScript
 * (первым идёт tools/session-gc.mjs текущего каталога плагина) и есть скрипт;
 * не разрешился — причина с перечнем проверенных мест и рецептом.
 */
function resolvePluginScript() {
  let found;
  try {
    found = defaultJanitorScript();
  } catch {
    return { error: 'встроенный скрипт уборки не найден: каталог плагина не читается' };
  }
  if (!found || !found.script) {
    const places = found && Array.isArray(found.candidates) && found.candidates.length > 0
      ? found.candidates.join(', ')
      : 'каталог установленного плагина';
    return {
      error: 'встроенный скрипт уборки не найден: ' + places
        + (found && found.fix ? '. ' + found.fix : ''),
    };
  }
  return { script: found.script };
}

/**
 * Путь к скрипту: непустой, абсолютный, расширение .mjs/.js, не симлинк и
 * существующий файл; иначе причина отказа без запуска. Стабильная ссылка
 * plugin:session-gc разрешается в путь текущего плагина и дальше проверяется
 * как обычный файл.
 *
 * 0665: форма проверяется здесь ещё раз (граф проверяет её при сохранении):
 * конфиг мог прийти плоской формой в обход графа или файл могли подменить
 * после чтения. Симлинк отвергается явно: lstat не идёт по ссылке, а
 * запускается realpath, чтобы node получил настоящий файл, а не подменяемый
 * путь в общей папке.
 */
function scriptOf(config) {
  let declared = text(config && config.script);
  if (!declared) return { error: 'не задан путь к скрипту уборки' };
  if (declared === PLUGIN_SCRIPT) {
    const resolved = resolvePluginScript();
    if (resolved.error) return resolved;
    declared = resolved.script;
  }
  if (!path.isAbsolute(declared)) {
    return { error: 'путь к скрипту уборки должен быть абсолютным: ' + declared };
  }
  const extension = path.extname(declared).toLowerCase();
  if (!SCRIPT_EXTENSIONS.includes(extension)) {
    return { error: 'скрипт уборки должен быть файлом .mjs или .js: ' + declared };
  }
  let stats;
  try {
    stats = fs.lstatSync(declared);
  } catch {
    return { error: 'скрипт уборки не найден: ' + declared };
  }
  if (stats.isSymbolicLink()) {
    return { error: 'скрипт уборки — символическая ссылка: ' + declared };
  }
  if (!stats.isFile()) {
    return { error: 'скрипт уборки не файл: ' + declared };
  }
  let real;
  try {
    real = fs.realpathSync(declared);
  } catch {
    return { error: 'скрипт уборки не читается: ' + declared };
  }
  return { script: real };
}

/**
 * Окружение прогона: только PATH, HOME, DSH_HOME, DSH_SESSION_ID и
 * DSH_WORKSPACE_ROOT; токены провайдеров не отдаются. Корень воркспейса —
 * path.resolve(root), если root задан: уборщик чистит только свой воркспейс.
 */
function launchEnv(root) {
  const env = {};
  for (const key of ENV_KEYS) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  const workspace = text(root);
  if (workspace) env.DSH_WORKSPACE_ROOT = path.resolve(workspace);
  return env;
}

/** Хвост текста без переводов строк: причина ошибки, а не лог целиком. */
function tail(value, limit = TAIL_LIMIT) {
  const all = String(value === undefined || value === null ? '' : value)
    .replace(/\s+/gu, ' ').trim();
  if (all.length <= limit) return all;
  return '…' + all.slice(all.length - limit);
}

/** Один прогон скрипта: всегда разрешается, ошибку разбирает вызывающий. */
function execute(exec, command, args, options) {
  return new Promise((resolve) => {
    exec(command, args, options, (error, stdout, stderr) => {
      resolve({
        error: error || null,
        stdout: stdout === undefined || stdout === null ? '' : String(stdout),
        stderr: stderr === undefined || stderr === null ? '' : String(stderr),
      });
    });
  });
}

/** Значение по пути «a.b.c»; undefined, если ветки нет. */
function valueAt(source, dotted) {
  let current = source;
  for (const part of String(dotted).split('.')) {
    if (!isPlainObject(current)) return undefined;
    current = current[part];
  }
  return current;
}

/** Первое числовое значение из путей: у скриптов бывает и плоская, и вложенная форма. */
function firstNumber(source, paths) {
  for (const dotted of paths) {
    const value = valueAt(source, dotted);
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return null;
}

/** Счётчик из путей: список (например, удалённые дни) считается по длине. */
function firstCount(source, paths) {
  for (const dotted of paths) {
    const value = valueAt(source, dotted);
    if (Array.isArray(value)) return value.length;
  }
  return firstNumber(source, paths);
}

/** Первая непустая строка из путей. */
function firstText(source, paths) {
  for (const dotted of paths) {
    const value = valueAt(source, dotted);
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return '';
}

/** Размер в мегабайтах: один знак после запятой, десятичная запятая. */
function megabytes(bytes) {
  return (bytes / 1e6).toFixed(1).replace('.', ',') + ' МБ';
}

/**
 * Текст отчёта из JSON-итога скрипта: по одной строке на поле, без выдуманных
 * чисел. Поле, которого в ответе нет, не печатается: «0» вместо неизвестного
 * числа читался бы как факт.
 *
 * @param summary - разобранный JSON скрипта.
 * @param apply - был ли прогон с --apply (режим назван явно).
 * @returns строки отчёта.
 */
export function janitorReportText(summary, apply = false) {
  const source = isPlainObject(summary) ? summary : {};
  const lines = [];
  const mode = firstText(source, ['mode']);
  const writing = mode ? /apply|запис/iu.test(mode) : apply === true;
  lines.push('режим: ' + (writing ? 'ЗАПИСЬ' : 'отчёт (ничего не пишется)'));

  const before = firstNumber(source, ['before', 'sessions.total', 'total']);
  const moved = firstNumber(source, ['moved', 'archive.moved', 'movedSessions']);
  const freed = firstNumber(source, ['freedBytes', 'movedBytes', 'archive.movedBytes']);
  const deleted = firstCount(source, ['deleted', 'trash.deleted']);
  const purged = firstCount(source, ['trash.purged', 'trashPurged']);
  const due = firstNumber(source, ['archive.archivedDue'])
    ?? firstNumber(source, ['archive.due', 'due']);
  /*
   * 0704: защищённые субагентские сессии не переносятся никогда. Старый скрипт
   * кладёт их в archive.due и отдельно считает archive.subagentDue — без этой
   * строки «к переносу по сроку: 90» читалось бы как 90 ждущих уборки.
   */
  const subagentDue = firstNumber(source, ['archive.subagentDue']);
  /*
   * 0734: встроенный скрипт плагина не отдаёт archive.subagentDue, но отдаёт
   * sessions.subagent — общее число субагентских сессий. Без этой строки
   * защищённые субагентские снова читались бы как обычные.
   */
  const subagent = firstNumber(source, ['sessions.subagent']);
  const limitHit = valueAt(source, 'limitHit') !== undefined
    ? valueAt(source, 'limitHit')
    : valueAt(source, 'archive.limitHit');
  const totalBytes = firstNumber(source, ['sessions.bytes', 'bytes']);
  const after = firstNumber(source, ['after']);
  const error = firstText(source, ['error']);

  if (before !== null) lines.push('сессий было: ' + before);
  if (totalBytes !== null) lines.push('объём сессий: ' + megabytes(totalBytes));
  if (due !== null) {
    lines.push('к переносу по сроку: ' + due + (limitHit === true ? ' (лимит ' + JANITOR_MAX_MOVES + ' достигнут)' : ''));
  }
  if (subagentDue !== null && subagentDue > 0) {
    lines.push('субагентских по сроку: ' + subagentDue + ' — не переносятся (защищены)');
  } else if (subagent !== null && subagent > 0) {
    lines.push('субагентских: ' + subagent + ' — не переносятся (защищены)');
  }
  if (moved !== null) lines.push('перенесено в карантин: ' + moved + (freed !== null ? ' (' + megabytes(freed) + ')' : ''));
  const removed = deleted !== null ? deleted : purged;
  if (removed !== null) lines.push('удалено из карантина: ' + removed);
  const finalCount = after !== null
    ? after
    : (before !== null && moved !== null ? before - moved : null);
  if (finalCount !== null) lines.push('сессий стало: ' + finalCount);
  if (error) lines.push('ошибка: ' + error);
  return lines.join('\n');
}

/** Отчётные адресаты узла: рёбра report из графа, иначе координатор. */
function targetsOf(graph, nodeId) {
  const edges = isPlainObject(graph) && Array.isArray(graph.edges) ? graph.edges : [];
  const targets = [];
  for (const edge of edges) {
    if (!isPlainObject(edge) || edge.from !== nodeId || edge.kind !== 'report') continue;
    const to = text(edge.to);
    if (to && !targets.includes(to)) targets.push(to);
  }
  return targets.length > 0 ? targets : ['coordinator'];
}

/**
 * Один прогон уборки по расписанию.
 *
 * Порядок: конфиг → аргументы → проверка пути → скрипт → JSON → текст →
 * файл отчёта → письмо → журнал. Прогон никогда не бросает: причина отказа
 * возвращается в message и пишется в журнал состоянием error.
 *
 * @param options.root - корень проекта (для отчёта и журнала).
 * @param options.node - узел графа (конфиг: script, schedule, сроки, dryRun).
 * @param options.at - момент запуска (Date).
 * @param options.graph - граф (рёбра report для адресатов).
 * @param options.runtime - рантайм планировщика (журнал прогонов).
 * @param options.writeNodeReport - писатель файла отчёта планировщика.
 * @param options.deliverReport - доставка письма планировщика.
 * @param options.noteRun - запись журнала прогонов.
 * @param options.getParent - живой родитель для доставки (необязателен).
 * @param options.execFile - подмена execFile (тесты); по умолчанию настоящий.
 * @param options.since - начало прогона (мс), по умолчанию сейчас.
 * @returns { root, node, kind: 'janitor', state, since, due, report?, delivered?, message? }
 */
export async function runJanitor(options) {
  const entry = isPlainObject(options) ? options : {};
  const node = isPlainObject(entry.node) ? entry.node : {};
  const root = typeof entry.root === 'string' ? entry.root : '';
  const nodeId = text(node.id) || 'janitor';
  const at = entry.at instanceof Date ? entry.at : new Date();
  const since = Number.isFinite(entry.since) ? Math.trunc(entry.since) : Date.now();
  const exec = typeof entry.execFile === 'function' ? entry.execFile : execFile;
  const config = janitorConfig(node);
  const args = janitorArgs(config);
  let report = null;
  let delivered = null;

  const journal = (state, message) => {
    if (typeof entry.noteRun !== 'function' || !entry.runtime) return;
    try {
      entry.noteRun(entry.runtime, {
        root,
        node: nodeId,
        kind: 'janitor',
        since,
        finishedAt: Date.now(),
        state,
        ...(report ? { report } : {}),
        ...(delivered ? { delivered } : {}),
        ...(message ? { message } : {}),
      });
    } catch {
      /* журнал — не повод потерять прогон: причина уже в ответе */
    }
  };

  const failed = (message) => {
    journal('error', message);
    return {
      root, node: nodeId, kind: 'janitor', state: 'error', since,
      due: at instanceof Date ? at.toISOString() : '', message, args: [...args],
    };
  };

  if (!root) return failed('не задан корень проекта для отчёта уборки');
  const declared = scriptOf(config);
  if (declared.error) return failed(declared.error);

  let run;
  try {
    /*
     * 0665: cwd — корень воркспейса (скрипт не зависит от того, откуда поднят
     * хост), env — только PATH/HOME/DSH_HOME/DSH_SESSION_ID/DSH_WORKSPACE_ROOT,
     * вывод ограничен maxBuffer, а таймаут убивает прогон SIGKILL: игнорируемый
     * SIGTERM не оставит уборку жить после отказа. shell:false — чужой скрипт
     * не проходит через оболочку.
     */
    run = await execute(exec, process.execPath, [declared.script, ...args], {
      cwd: root,
      env: launchEnv(root),
      timeout: JANITOR_TIMEOUT_MS,
      killSignal: 'SIGKILL',
      maxBuffer: JANITOR_MAX_OUTPUT_BYTES,
      shell: false,
      windowsHide: true,
    });
  } catch (error) {
    return failed('скрипт уборки не запустился: ' + (error && error.message ? error.message : String(error)));
  }
  const stopped = run.error && (run.error.killed === true || run.error.signal === 'SIGKILL'
    || run.error.signal === 'SIGTERM');
  if (stopped) {
    const detail = tail(run.stderr);
    return failed('скрипт уборки не ответил за ' + JANITOR_TIMEOUT_MS + ' мс и был остановлен'
      + (detail ? ': ' + detail : ''));
  }
  if (run.error) {
    const code = run.error.code === undefined || run.error.code === null ? '—' : String(run.error.code);
    const detail = tail(run.stderr) || tail(run.error.message);
    return failed('скрипт уборки завершился с кодом ' + code
      + (detail ? ': ' + detail : ' (stderr пуст)'));
  }
  const lines = run.stdout.split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  if (lines.length !== 1) {
    return failed('ответ скрипта не JSON: ожидалась одна строка, получено ' + lines.length);
  }
  let summary;
  try {
    summary = JSON.parse(lines[0]);
  } catch {
    return failed('ответ скрипта не JSON: ' + tail(lines[0], 120));
  }
  if (!isPlainObject(summary)) return failed('ответ скрипта не JSON: ожидался объект');

  const apply = config.deleteDays !== null && config.dryRun !== true;
  const body = janitorReportText(summary, apply);
  const targets = targetsOf(entry.graph, nodeId);
  if (typeof entry.writeNodeReport !== 'function') {
    return failed('отчёт не записан: планировщик не передал writeNodeReport');
  }
  try {
    report = entry.writeNodeReport(root, node, at, body, targets, 'janitor', 'janitor-report', 'уборщик');
  } catch (error) {
    return failed('отчёт не записан: ' + (error && error.message ? error.message : String(error)));
  }
  let problem = null;
  if (typeof entry.deliverReport === 'function') {
    let parent = null;
    try {
      parent = typeof entry.getParent === 'function' ? entry.getParent(root) : (entry.parent || null);
    } catch {
      parent = null;
    }
    try {
      const delivery = await entry.deliverReport({
        root,
        targets,
        report,
        summary: body,
        graph: entry.graph,
        parent,
        from: nodeId,
        thread: 'janitor-report',
        subject: 'отчёт ' + nodeId + ' за ' + String(report).replace(/^.*\//u, '').replace(/\.md$/u, ''),
        at,
        timeZone: isPlainObject(node.schedule) ? node.schedule.timeZone : undefined,
      });
      if (delivery && typeof delivery === 'object') {
        delivered = delivery.delivered || null;
        problem = delivery.problem || null;
      }
    } catch (error) {
      problem = 'сообщение в ящик не записано: ' + (error && error.message ? error.message : String(error));
    }
  }
  if (!delivered && !problem) problem = 'письмо отчёта не доставлено: нет deliverReport у планировщика';

  const state = problem ? 'error' : 'done';
  journal(state, problem || '');
  return {
    root, node: nodeId, kind: 'janitor', state, since,
    due: at.toISOString(),
    report,
    ...(delivered ? { delivered } : {}),
    ...(problem ? { message: problem } : {}),
    args: [...args],
  };
}
