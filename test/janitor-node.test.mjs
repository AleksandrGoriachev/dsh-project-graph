/**
 * 0664: узел janitor — класс, карточка палитры и уборка без модели.
 * Правило: без явного deleteDays --apply не передаётся (только отчёт), dryRun
 * по умолчанию тоже без записи, --prune и --home — никогда. Скрипт подставной:
 * пишет argv в файл временного воркспейса и печатает JSON; живой session-gc.mjs
 * и ~/.dsh не трогаются. 0741: скрипт получает DSH_WORKSPACE_ROOT = root.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { NODE_CAPABILITIES, NODE_CLASSES, nodeClassOf } from '../lib/node-classes.js';
import { SPECS, baseSpecOf, nodeKindOf } from '../lib/node-spec.js';
import { JANITOR_TIMEOUT_MS, janitorArgs, janitorConfig, runJanitor } from '../lib/janitor-run.js';
import { writeNodeReport } from '../lib/scheduler.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CLIENT = fs.readFileSync(path.join(REPO, 'lib', 'client.js'), 'utf8');
const SCHEDULER = fs.readFileSync(path.join(REPO, 'lib', 'scheduler.js'), 'utf8');
const AT = new Date('2026-12-11T10:00:00Z');
const REPORT = 'docs/janitor/2026-12-11.md';

/*
 * 0677: метка сборки проверяется без литерала конкретной сборки. Литерал
 * `"0568"` краснил этот тест после каждой правки клиента (0673, 0676).
 * Теперь проверяются объявление `const CLIENT_BUILD = "NNNN";`, формат (ровно
 * четыре цифры) и нижняя граница 568 — первая метка, где появился уборщик.
 */
const BUILD_MARK = /const CLIENT_BUILD = "([^"]*)";/u.exec(CLIENT);
const BUILD = { found: Boolean(BUILD_MARK), mark: BUILD_MARK ? BUILD_MARK[1] : null };

/** 0677: формат метки и нижняя граница; сравнения с литералом сборки нет. */
function checkBuildMark(build) {
  assert.ok(build.found, 'в клиентском исходнике нет объявления const CLIENT_BUILD = "<метка>";');
  assert.match(build.mark, /^\d{4}$/u, 'метка сборки не из четырёх цифр: ' + build.mark);
  assert.ok(Number(build.mark) >= 568,
    'метка сборки откатилась ниже 568 (первая метка с уборщиком): ' + build.mark);
}

/*
 * 0666: session-gc защищает живую сессию по DSH_SESSION_ID. Переменная задаётся
 * в тесте, чтобы проверка проброса не зависела от окружения прогона: без неё
 * мутация «убрать DSH_SESSION_ID из ENV_KEYS» осталась бы зелёной на чистом env.
 */
const SESSION_ID = 'session-0666-janitor-node';
process.env.DSH_SESSION_ID = SESSION_ID;

let passed = 0;
const failures = [];
const seen = new Set();
const REQUIRED_CHECKS = ['C1.12 метка сборки: четыре цифры и не ниже 568 (без литерала)',
  'C1.13 (е) ссылка plugin:session-gc разрешается в скрипт текущего плагина'];
async function test(name, body) {
  seen.add(name);
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

/** JSON-итог подставного скрипта: числа меняются только при --apply. */
const SUMMARY = 'const apply = process.argv.includes("--apply");\n'
  + 'console.log(JSON.stringify({ mode: apply ? "apply" : "dry-run", '
  + 'sessions: { total: 2025, subagent: 1484, top: 541, bytes: 573400000 }, '
  + 'archive: { archived: 12, subagentDue: 1484, archivedDue: 12, due: 1496, '
  + 'moved: apply ? 3 : 0, movedBytes: apply ? 207200000 : 0, limitHit: false }, '
  + 'trash: { purged: apply ? 2 : 0 } }));\n';

/** Временный воркспейс: корень отчёта и подставной скрипт, пишущий свои argv. */
function workspace() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-janitor-0664-'));
  const argsFile = path.join(dir, 'args.json');
  const script = path.join(dir, 'fake-gc.mjs');
  fs.writeFileSync(script,
    'import fs from "node:fs";\n'
      + 'fs.writeFileSync(' + JSON.stringify(argsFile) + ', JSON.stringify(process.argv.slice(2)));\n'
      + SUMMARY, 'utf8');
  return { dir, argsFile, script };
}

/** Подставной скрипт с заданным поведением: печатает что угодно и выходит. */
function brokenScript(dir, name, source) {
  const file = path.join(dir, name);
  fs.writeFileSync(file, source, 'utf8');
  return file;
}

function node(script, extra = {}) {
  return {
    id: 'janitor', type: 'janitor', role: 'уборщик сессий',
    schedule: { at: '13:30', timeZone: 'Europe/Moscow' }, script, ...extra,
  };
}

/** Замыкания планировщика: настоящий писатель файла плюс запоминание вызовов. */
function capture() {
  const seen = { reports: [], deliveries: [], journal: [] };
  return {
    seen,
    hooks: {
      writeNodeReport(root, card, at, text, targets, dirName, thread, role) {
        const report = writeNodeReport(root, card, at, text, targets, dirName, thread, role);
        seen.reports.push({ report, text, targets, dirName, thread, role });
        return report;
      },
      async deliverReport(options) {
        seen.deliveries.push(options);
        return { delivered: 'exchange/2026-12-11--janitor--01.md', awake: ['coordinator'], problem: null };
      },
      noteRun(runtime, entry) { seen.journal.push(entry); },
    },
  };
}

/** Один прогон уборки; execFile подменён шпионом, поведение скрипта настоящее. */
async function perform(options) {
  const ws = workspace();
  const cap = capture();
  const execs = [];
  const spy = (command, args, opts, callback) => {
    execs.push({ command, args: [...args], options: { ...opts } });
    return execFile(command, args, opts, callback);
  };
  const result = await runJanitor({
    root: ws.dir,
    node: node(Object.hasOwn(options, 'script') ? options.script : ws.script, options.extra || {}),
    at: AT, graph: options.graph, runtime: {}, execFile: spy, ...cap.hooks,
  });
  const args = fs.existsSync(ws.argsFile) ? JSON.parse(fs.readFileSync(ws.argsFile, 'utf8')) : null;
  return { ws, cap, execs, result, args };
}

const ALL_RUNS = [];

/* ---------- 1. класс, вид и карточка ---------- */

await test('C1.1 класс janitor: подпись «Уборщик сессий», возможностей 0', () => {
  const klass = NODE_CLASSES.janitor;
  assert.ok(klass, 'класса janitor нет в реестре');
  assert.equal(klass.id, 'janitor');
  assert.equal(klass.kind, 'janitor');
  assert.equal(klass.title, 'Уборщик сессий');
  for (const capability of NODE_CAPABILITIES) {
    assert.equal(klass.capabilities[capability], false, 'возможность ' + capability + ' у уборщика false');
  }
});

await test('C1.2 класс выводится по типу, роли и алиасам', () => {
  assert.equal(nodeClassOf({ type: 'janitor' }).classId, 'janitor');
  for (const role of ['уборщик', 'уборщик сессий', 'дворник', 'janitor', 'gc']) {
    assert.equal(nodeClassOf({ role }).classId, 'janitor', 'класс по роли «' + role + '»');
  }
  assert.equal(nodeClassOf({ role: 'погромист' }).ok, false, 'чужая роль классом не становится');
});

await test('C1.3 вид janitor: спека, базовая спека и вывод по роли', () => {
  const spec = SPECS.janitor;
  assert.ok(spec, 'вида janitor нет в SPECS');
  assert.deepEqual([...spec.roles], ['уборщик', 'уборщик сессий', 'дворник', 'janitor']);
  assert.equal(spec.gates, 'optional');
  assert.equal(nodeKindOf({ kind: 'janitor' }), 'janitor');
  assert.equal(nodeKindOf({ id: 'gc-1', role: 'уборщик сессий' }), 'janitor');
  const base = baseSpecOf('janitor');
  for (const label of ['назначение:', 'вход:', 'что делает:', 'что НЕ делает:', 'выход:', 'готовность:', 'цена ошибки:', 'признак исполнения:']) {
    assert.ok(base.includes(label), 'в базовой спеке janitor нет раздела «' + label + '»');
  }
  assert.match(base, /без модели/u);
});

await test('C1.4 карточка в палитре и ветка планировщика (исходный поиск)', () => {
  assert.ok(CLIENT.includes('type: "janitor"'), 'карточки type: "janitor" нет в NODE_LIBRARY');
  assert.ok(CLIENT.includes('label: "Уборщик сессий"'), 'подпись карточки не «Уборщик сессий»');
  assert.ok(CLIENT.includes('icon: "🧹"'), 'иконка карточки — метла');
  assert.ok(CLIENT.includes('role: "уборщик сессий"'), 'роль карточки — «уборщик сессий»');
  assert.ok(CLIENT.includes('schedule: { at: "13:30", timeZone: "Europe/Moscow" }'), 'у карточки нет расписания 13:30');
  assert.ok(CLIENT.includes('kind: "report", from: "node", to: "coordinator"'), 'у карточки нет связи report → coordinator');
  assert.ok(SCHEDULER.includes("import { runJanitor } from './janitor-run.js';"), 'планировщик не импортирует runJanitor');
  assert.ok(SCHEDULER.includes("nodeClassOf(node).classId === 'janitor'"), 'в планировщике нет ветки узла janitor');
});

/* ---------- 2. аргументы в четырёх случаях ---------- */

await test('C1.5 аргументы: пусто deleteDays и dryRun — без --apply, --prune и --home', () => {
  const base = ['--json', '--subagent-days', '7', '--archive-days', '14', '--quarantine-days', '7', '--max', '2000'];
  assert.deepEqual([...janitorArgs(janitorConfig(node('/tmp/x.mjs')))], base, 'пустой deleteDays');
  assert.deepEqual([...janitorArgs(janitorConfig(node('/tmp/x.mjs', { dryRun: true, deleteDays: 30 })))], base, 'dryRun');
  assert.deepEqual([...janitorArgs(janitorConfig(node('/tmp/x.mjs', { deleteDays: 30, dryRun: false })))],
    ['--json', '--apply', '--subagent-days', '7', '--archive-days', '14', '--quarantine-days', '7', '--max', '2000'],
    'явный deleteDays включает --apply');
  assert.deepEqual([...janitorArgs(janitorConfig(node('/tmp/x.mjs', { deleteDays: 30, dryRun: false, subagentDays: 5, archiveDays: 21, quarantineDays: 3 })))],
    ['--json', '--apply', '--subagent-days', '5', '--archive-days', '21', '--quarantine-days', '3', '--max', '2000'],
    'сроки берутся из конфига');
});

await test('C1.6 (а) deleteDays пуст: скрипт без --apply, отчёт записан и доставлен', async () => {
  const run = await perform({ graph: { edges: [{ from: 'janitor', to: 'coordinator', kind: 'report' }] } });
  ALL_RUNS.push(run.args);
  assert.equal(run.result.state, 'done', 'прогон не done: ' + run.result.message);
  assert.deepEqual(run.args, ['--json', '--subagent-days', '7', '--archive-days', '14', '--quarantine-days', '7', '--max', '2000']);
  assert.equal(run.execs.length, 1, 'скрипт запускается ровно один раз');
  const exec = run.execs[0];
  assert.equal(exec.command, process.execPath, 'скрипт запускается тем же node');
  /* 0665: запускается realpath — настоящий файл, а не подменяемый путь. */
  assert.equal(exec.args[0], fs.realpathSync(run.ws.script), 'первый аргумент — realpath скрипта');
  assert.deepEqual(exec.args.slice(1), run.args, 'argv скрипта — собранные флаги');
  assert.equal(exec.options.shell, false, 'shell отключён: чужой скрипт не проходит через оболочку');
  assert.equal(exec.options.timeout, JANITOR_TIMEOUT_MS, 'таймаут прогона');
  assert.equal(exec.options.killSignal, 'SIGKILL', 'таймаут убивает прогон SIGKILL');
  assert.equal(exec.options.maxBuffer, 4 * 1024 * 1024, 'потолок вывода назван явно');
  assert.equal(exec.options.cwd, run.ws.dir, 'рабочий каталог — корень воркспейса');
  /*
   * 0666: скрипт получает ровно известные переменные и только реально заданные;
   * DSH_SESSION_ID — по ней session-gc защищает живую сессию от уборки.
   * 0741: DSH_WORKSPACE_ROOT — корень воркспейса (path.resolve(root)), чтобы
   * уборщик чистил только свой воркспейс.
   */
  const expectedEnv = Object.fromEntries(['PATH', 'HOME', 'DSH_HOME', 'DSH_SESSION_ID']
    .filter((key) => process.env[key] !== undefined)
    .map((key) => [key, process.env[key]]));
  expectedEnv.DSH_WORKSPACE_ROOT = path.resolve(run.ws.dir);
  assert.deepEqual(exec.options.env, expectedEnv,
    'скрипт получает только PATH/HOME/DSH_HOME/DSH_SESSION_ID/DSH_WORKSPACE_ROOT и только заданные');
  assert.equal(exec.options.env.PATH, process.env.PATH, 'PATH прокинут из окружения хоста');
  assert.equal(exec.options.env.DSH_SESSION_ID, SESSION_ID,
    'DSH_SESSION_ID прокинут: по нему session-gc защищает живую сессию');
  assert.equal(exec.options.env.DSH_WORKSPACE_ROOT, path.resolve(run.ws.dir),
    'DSH_WORKSPACE_ROOT прокинут: уборщик чистит только свой воркспейс');
  assert.equal(exec.options.windowsHide, true, 'окно не показывается');
  assert.equal(run.result.report, REPORT, 'файл отчёта — docs/janitor/<день>.md');
  assert.ok(fs.existsSync(path.join(run.ws.dir, REPORT)), 'файла отчёта нет');
  const body = fs.readFileSync(path.join(run.ws.dir, REPORT), 'utf8');
  assert.equal(body.split(/\r?\n/u)[0], 'режим: отчёт (ничего не пишется)',
    'файл отчёта начинается не с результата, а с шапки письма');
  for (const field of ['From', 'To', 'Date', 'Thread', 'Status', 'Subject']) {
    assert.equal(new RegExp('^' + field + ':', 'mu').test(body), false, 'шапка письма попала в файл: ' + field);
  }
  assert.match(body, /сессий было: 2025/u, 'в отчёте нет числа «было»');
  assert.match(body, /к переносу по сроку: 12/u, 'к переносу — archivedDue, а не due с защищёнными');
  assert.match(body, /субагентских по сроку: 1484 — не переносятся \(защищены\)/u,
    'защищённые не названы отдельной строкой');
  assert.match(body, /перенесено в карантин: 0/u, 'сухой прогон ничего не переносит');
  assert.match(body, /режим: отчёт/u, 'режим отчёта не назван');
  assert.equal(run.cap.seen.reports[0].dirName, 'janitor');
  assert.equal(run.cap.seen.reports[0].thread, 'janitor-report');
  assert.equal(run.cap.seen.deliveries.length, 1, 'письмо отчёта не доставлено');
  assert.equal(run.cap.seen.deliveries[0].thread, 'janitor-report');
  assert.deepEqual(run.cap.seen.deliveries[0].targets, ['coordinator']);
  assert.equal(run.cap.seen.journal[0].kind, 'janitor', 'журнал прогона не вида janitor');
  assert.equal(run.cap.seen.journal[0].state, 'done');
});

await test('C1.7 (б) deleteDays задан, dryRun не задан: без --apply', async () => {
  const run = await perform({ extra: { deleteDays: 30 } });
  ALL_RUNS.push(run.args);
  assert.equal(run.result.state, 'done', 'прогон не done: ' + run.result.message);
  assert.equal(run.args.includes('--apply'), false, 'по умолчанию dryRun — запись запрещена');
  assert.deepEqual(run.args, ['--json', '--subagent-days', '7', '--archive-days', '14', '--quarantine-days', '7', '--max', '2000']);
});

await test('C1.8 (в) deleteDays и dryRun: false: --apply есть, --prune нет', async () => {
  const run = await perform({ extra: { deleteDays: 30, dryRun: false } });
  ALL_RUNS.push(run.args);
  assert.equal(run.result.state, 'done', 'прогон не done: ' + run.result.message);
  assert.deepEqual(run.args, ['--json', '--apply', '--subagent-days', '7', '--archive-days', '14', '--quarantine-days', '7', '--max', '2000']);
  assert.match(fs.readFileSync(path.join(run.ws.dir, REPORT), 'utf8'), /перенесено в карантин: 3 \(207,2 МБ\)/u,
    'отчёт не называет перенос и объём');
  for (const args of ALL_RUNS) {
    assert.equal(args.includes('--prune'), false, '--prune не передаётся никогда');
    assert.equal(args.includes('--home'), false, '--home не передаётся никогда');
  }
});

/* ---------- 3. отказы ---------- */

await test('C1.9 (г) пустой script: error с причиной, скрипт не запускается', async () => {
  const run = await perform({ script: '' });
  assert.equal(run.result.state, 'error');
  assert.match(run.result.message, /не задан путь к скрипту уборки/u);
  assert.equal(run.execs.length, 0, 'без пути скрипт не запускается');
  assert.equal(fs.existsSync(run.ws.argsFile), false, 'скрипт всё-таки был запущен');
  assert.equal(run.cap.seen.reports.length, 0, 'отчёт без прогона не выдумывается');
  assert.equal(run.cap.seen.journal[0].state, 'error');
  assert.match(run.cap.seen.journal[0].message, /не задан путь к скрипту уборки/u);
});

await test('C1.10 (д) скрипт печатает не JSON или падает: error с кодом и хвостом', async () => {
  const noise = await perform({ script: brokenScript(workspace().dir, 'noise.mjs', 'console.log("не json вовсе");\n') });
  assert.equal(noise.result.state, 'error');
  assert.match(noise.result.message, /ответ скрипта не JSON/u);
  assert.equal(noise.cap.seen.reports.length, 0);
  const fail = await perform({ script: brokenScript(workspace().dir, 'boom.mjs', 'console.error("boom 0664: уборка упала");\nprocess.exit(3);\n') });
  assert.equal(fail.result.state, 'error');
  assert.match(fail.result.message, /с кодом 3/u, 'причина не называет код выхода');
  assert.match(fail.result.message, /boom 0664/u, 'причина не называет хвост stderr');
});

await test('C1.11 путь к скрипту: относительный и несуществующий — error', async () => {
  const relative = await perform({ script: 'tools/session-gc.mjs' });
  assert.equal(relative.result.state, 'error');
  assert.match(relative.result.message, /абсолютным/u);
  assert.equal(relative.execs.length, 0);
  const missing = await perform({ script: path.join(workspace().dir, 'нет-такого.mjs') });
  assert.equal(missing.result.state, 'error');
  assert.match(missing.result.message, /не найден/u);
});

await test('C1.13 (е) ссылка plugin:session-gc разрешается в скрипт текущего плагина', async () => {
  const seen = [];
  const spy = (command, args, options, callback) => {
    seen.push({ command, args: [...args], options: { ...options } });
    callback(null, '{"sessions":{"total":0}}', '');
  };
  const result = await runJanitor({
    root: REPO, node: node('plugin:session-gc'), at: AT, graph: { edges: [] }, execFile: spy,
    writeNodeReport: () => REPORT,
    async deliverReport() { return { delivered: 'exchange/2026-12-11--janitor--01.md', problem: null }; },
  });
  assert.equal(result.state, 'done', result.message || '');
  assert.equal(seen.length, 1, 'ссылка не запускает скрипт');
  assert.equal(seen[0].args[0], fs.realpathSync(path.join(REPO, 'tools', 'session-gc.mjs')),
    'ссылка разрешилась не в tools/session-gc.mjs текущего плагина');
});

/* ---------- 4. метка сборки ---------- */

await test('C1.12 метка сборки: четыре цифры и не ниже 568 (без литерала)', () => {
  checkBuildMark(BUILD);
});

/* ---------- итог ---------- */

/* 0677: обязательные проверки нельзя потерять молча — без блока проверки метки прогон краснеет. */
for (const name of REQUIRED_CHECKS) {
  if (!seen.has(name)) failures.push({ name, error: new Error('обязательная проверка не выполнялась') });
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('JANITOR NODE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
