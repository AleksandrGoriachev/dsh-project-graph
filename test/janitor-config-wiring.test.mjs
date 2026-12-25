/**
 * 0665: проводка конфига janitor — граф → узел → API → панель → запуск.
 *
 * Проверяется то, чего не хватало после каркаса 0664: lib/graph.js читает
 * raw.janitor и кладёт проверенный объект в node.janitor с умолчаниями
 * (7/14/7, dryRun true, пустой deleteDays не появляется); updateNode принимает
 * поле правки janitor и снимает его null/пустым объектом; contract.js и
 * validation-models.js больше не требуют от уборщика приёмщика и маршрута
 * модели; NODE_KINDS содержит janitor; панель не требует provider+model.
 *
 * Запуск проверяется на temp-файлах с подменённым execFile: симлинк, .sh и
 * каталог отвергаются с причиной, а валидный скрипт запускается через
 * realpath с явными cwd/env/maxBuffer/killSignal. Живой ~/.dsh и настоящий
 * session-gc.mjs не трогаются.
 *
 * 0678: метка сборки проверяется без литерала конкретной сборки — формат
 * (ровно четыре цифры) и нижняя граница 568, как в janitor-node после 0677.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGraph } from '../lib/graph.js';
import { createGraphRuntime, readGraph, updateNode } from '../lib/api.js';
import { ACCEPTOR_EXEMPT } from '../lib/contract.js';
import { NODE_KINDS } from '../lib/node-spec.js';
import { validateStructure } from '../lib/structure-validator.js';
import { janitorConfig, runJanitor } from '../lib/janitor-run.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CLIENT = fs.readFileSync(path.join(REPO, 'lib', 'client.js'), 'utf8');
const SCRIPT = '/opt/dsh/session-gc.mjs';
const AT = new Date('2026-12-11T10:00:00Z');

/*
 * 0678: метка сборки проверяется без литерала конкретной сборки — иначе тест
 * краснел после каждой правки клиента. Теперь проверяются объявление
 * `const CLIENT_BUILD = "NNNN";`, формат (ровно четыре цифры) и нижняя граница
 * 568 — первая метка, где появился уборщик.
 */
const BUILD_MARK = /const CLIENT_BUILD = "([^"]*)";/u.exec(CLIENT);
const BUILD = { found: Boolean(BUILD_MARK), mark: BUILD_MARK ? BUILD_MARK[1] : null };

/** 0678: формат метки и нижняя граница; сравнения с литералом сборки нет. */
function checkBuildMark(build) {
  assert.ok(build.found, 'в клиентском исходнике нет объявления const CLIENT_BUILD = "<метка>";');
  assert.match(build.mark, /^\d{4}$/u, 'метка сборки не из четырёх цифр: ' + build.mark);
  assert.ok(Number(build.mark) >= 568,
    'метка сборки откатилась ниже 568 (первая метка с уборщиком): ' + build.mark);
}

/* 0666: проверка проброса DSH_SESSION_ID не зависит от окружения прогона. */
const SESSION_ID = 'session-0666-janitor-wiring';
process.env.DSH_SESSION_ID = SESSION_ID;

let passed = 0;
const failures = [];
const seen = new Set();
const REQUIRED_CHECKS = ['C1 метка сборки: четыре цифры и не ниже 568 (без литерала)'];
async function test(name, body) {
  seen.add(name);
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

/* Временный корень и хранилище: живой ~/.dsh не трогается. */
const STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-janitor-0665-store-'));
process.env.DSH_PROJECT_GRAPH_STORE = STORE;
const RUN_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-janitor-0665-run-'));
const created = [STORE, RUN_DIR];
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

const graphFile = (value) => ({ name: 'structure/graph.json', text: JSON.stringify(value) });

function buildJanitor(janitor) {
  return buildGraph([graphFile({
    version: 1,
    nodes: [{ id: 'janitor-1', type: 'janitor', role: 'уборщик сессий', ...(janitor === undefined ? {} : { janitor }) }],
    edges: [],
  })], {});
}

const codesOf = (graph) => graph.errors.map((error) => error.code);

function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-janitor-0665-root-'));
  created.push(root);
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1,
    nodes: [
      { id: 'coordinator', role: 'координатор' },
      { id: 'janitor-1', type: 'janitor', role: 'уборщик сессий' },
    ],
    edges: [],
  }, null, 2) + '\n');
  return root;
}

const readDisk = (root) => JSON.parse(fs.readFileSync(path.join(root, 'structure', 'graph.json'), 'utf8'));
const diskJanitor = (root) => readDisk(root).nodes.find((item) => item.id === 'janitor-1').janitor;

function writeScript(name, source) {
  const file = path.join(RUN_DIR, name);
  fs.writeFileSync(file, source, 'utf8');
  return file;
}

/* ---------- 1. граф читает конфиг уборщика ---------- */

await test('C1 граф: валидный janitor доходит до узла с умолчаниями', () => {
  const graph = buildJanitor({ script: SCRIPT, subagentDays: 5 });
  assert.deepEqual(graph.errors, []);
  const node = graph.graph.nodes.find((item) => item.id === 'janitor-1');
  assert.deepEqual(node.janitor, {
    script: SCRIPT, subagentDays: 5, archiveDays: 14, quarantineDays: 7, dryRun: true,
  });
  assert.equal(Object.hasOwn(node.janitor, 'deleteDays'), false, 'пусто в deleteDays — поле не задано');
  const config = janitorConfig(node);
  assert.equal(config.script, SCRIPT, 'конфиг запуска читает node.janitor, а не теряет его');
  assert.equal(config.deleteDays, null, 'без deleteDays узел ничего не удаляет');
  assert.equal(config.dryRun, true, 'по умолчанию dryRun истинен');
});

await test('C1 граф: битый janitor — ошибки с адресом поля и рецептом', () => {
  const relative = buildJanitor({ script: 'tools/session-gc.mjs' });
  assert.deepEqual(codesOf(relative), ['invalid-janitor-script']);
  assert.match(relative.errors[0].message, /абсолютн/u);
  assert.equal(relative.errors[0].file, 'structure/graph.json');
  assert.equal(relative.errors[0].node, 'janitor-1');
  assert.ok(relative.errors[0].fix, 'у ошибки есть рецепт правки');
  assert.equal(relative.graph.nodes.find((item) => item.id === 'janitor-1').janitor, undefined);

  const shell = buildJanitor({ script: '/opt/dsh/job.sh' });
  assert.deepEqual(codesOf(shell), ['invalid-janitor-script']);
  assert.match(shell.errors[0].message, /\.mjs или \.js/u);

  const days = buildJanitor({ script: SCRIPT, deleteDays: 'x' });
  assert.deepEqual(codesOf(days), ['invalid-janitor-delete-days']);
  assert.match(days.errors[0].message, /deleteDays/u);

  const term = buildJanitor({ script: SCRIPT, subagentDays: -1 });
  assert.deepEqual(codesOf(term), ['invalid-janitor-days']);

  const dry = buildJanitor({ script: SCRIPT, dryRun: 'yes' });
  assert.deepEqual(codesOf(dry), ['invalid-janitor-dry-run']);
});

/* ---------- 2. API принимает поле janitor ---------- */

await test('C1 updateNode: janitor принимается, null и {} снимают поле', () => {
  const root = makeProject();
  const runtime = createGraphRuntime({ roots: [root] }, {});
  const saved = updateNode(runtime, root, { id: 'janitor-1', janitor: { script: SCRIPT, deleteDays: 30, dryRun: false } });
  assert.equal(saved.status, 200, JSON.stringify(saved));
  assert.equal(saved.node.janitor.script, SCRIPT);
  assert.equal(saved.node.janitor.deleteDays, 30);
  assert.equal(saved.node.janitor.dryRun, false);
  const read = readGraph(runtime, root);
  assert.deepEqual(read.errors, []);
  assert.equal(read.graph.nodes.find((item) => item.id === 'janitor-1').janitor.script, SCRIPT,
    'прочитанная структура отдаёт записанный конфиг');

  const refused = updateNode(runtime, root, { id: 'janitor-1', janitor: { script: '/opt/dsh/job.sh' } });
  assert.equal(refused.status, 400, 'кривой janitor отклонён');
  assert.ok(refused.fix, 'отказ называет рецепт правки');
  assert.equal(diskJanitor(root).script, SCRIPT, 'отказ не тронул файл');

  const removed = updateNode(runtime, root, { id: 'janitor-1', janitor: null });
  assert.equal(removed.status, 200);
  assert.equal(Object.hasOwn(removed.node, 'janitor'), false, 'null снимает конфиг');
  updateNode(runtime, root, { id: 'janitor-1', janitor: { script: SCRIPT } });
  const cleared = updateNode(runtime, root, { id: 'janitor-1', janitor: {} });
  assert.equal(cleared.status, 200);
  assert.equal(Object.hasOwn(cleared.node, 'janitor'), false, 'пустой объект снимает конфиг');

  const nothing = updateNode(runtime, root, { id: 'janitor-1' });
  assert.equal(nothing.status, 400, 'пустая правка по-прежнему «нечего менять»');
  assert.match(nothing.error, /нечего менять/u);
});

/* ---------- 3. контракт, виды и валидатор ---------- */

await test('C1 contract: janitor без приёмщика, с обязанностью report', () => {
  assert.deepEqual(ACCEPTOR_EXEMPT.janitor,
    { classId: 'janitor', title: 'уборщик сессий', link: 'report' });
  assert.ok(NODE_KINDS.includes('janitor'), 'janitor в публичном списке видов');
  assert.equal(NODE_KINDS[NODE_KINDS.length - 1], 'janitor', 'janitor добавлен последним');
});

await test('C1 validation-models: janitor не требует provider и model', () => {
  const findings = validateStructure({
    nodes: [
      { id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'deepseek-v4.1-flash' },
      { id: 'janitor-1', type: 'janitor', role: 'уборщик сессий' },
      { id: 'janitor-2', type: 'janitor', role: 'уборщик сессий', provider: 'opencode' },
    ],
    edges: [],
  }, { knownProviders: ['opencode'], forceModelCheck: true }).findings;
  for (const id of ['janitor-1', 'janitor-2']) {
    assert.deepEqual(findings.filter((item) => item.node === id && /^(provider|model)-missing$/u.test(item.code)), [],
      'безмодельный janitor не получает provider-missing/model-missing');
  }
});

await test('C1 панель: маршрут для janitor не обязателен (исходный поиск)', () => {
  assert.ok(CLIENT.includes('function isJanitorNode(node) { return isKindNode(node, "janitor"); }'));
  assert.ok(CLIENT.includes('const noModel = isTimekeeperNode({ id: draft.id, type: draft.type, role }) || isJanitorNode({ id: draft.id, type: draft.type, role });'));
  assert.ok(CLIENT.includes('if (!exchange && !noModel) {'));
  assert.ok(CLIENT.includes('provider: exchange || noModel ? ""'));
  assert.ok(CLIENT.includes('без модели — уборщик запускает готовый скрипт, модель ему не нужна'));
});

/* ---------- 4. запуск ужесточён ---------- */

const hooks = {
  writeNodeReport: () => 'docs/janitor/2026-12-11.md',
  async deliverReport() { return { delivered: 'exchange/2026-12-11--janitor--01.md', problem: null }; },
};

const runWith = (script, extra = {}) => runJanitor({
  root: RUN_DIR, node: { id: 'janitor', janitor: { script, ...extra } },
  graph: { edges: [] }, at: AT, ...hooks,
});

await test('C1 запуск: симлинк, .sh и каталог отвергаются с причиной', async () => {
  const real = writeScript('real-gc.mjs', 'console.log(JSON.stringify({ sessions: { total: 2 } }));\n');
  const link = path.join(RUN_DIR, 'link-gc.mjs');
  fs.symlinkSync(real, link);
  const symlink = await runWith(link);
  assert.equal(symlink.state, 'error');
  assert.match(symlink.message, /символическ/u, 'симлинк не должен запускаться');

  const shell = await runWith(writeScript('job.sh', 'echo no\n'));
  assert.equal(shell.state, 'error');
  assert.match(shell.message, /\.mjs или \.js/u);

  const dir = path.join(RUN_DIR, 'folder.mjs');
  fs.mkdirSync(dir);
  const notFile = await runWith(dir);
  assert.equal(notFile.state, 'error');
  assert.match(notFile.message, /не файл/u);
});

await test('C1 запуск: realpath, cwd, env, maxBuffer и killSignal заданы явно', async () => {
  const real = writeScript('spy-gc.mjs', 'console.log(JSON.stringify({ sessions: { total: 3 } }));\n');
  const seen = [];
  const spy = (command, args, options, callback) => {
    seen.push({ command, args: [...args], options: { ...options } });
    callback(null, '{"sessions":{"total":3}}', '');
  };
  const result = await runJanitor({
    root: RUN_DIR, node: { id: 'janitor', janitor: { script: real, dryRun: true } },
    graph: { edges: [] }, at: AT, execFile: spy, ...hooks,
  });
  assert.equal(result.state, 'done', result.message || '');
  assert.equal(seen.length, 1, 'скрипт запускается ровно один раз');
  const run = seen[0];
  assert.equal(run.command, process.execPath);
  assert.equal(run.args[0], fs.realpathSync(real), 'запускается realpath, а не объявленный путь');
  assert.equal(run.options.cwd, RUN_DIR, 'рабочий каталог — корень воркспейса');
  assert.equal(run.options.timeout, 120000);
  assert.equal(run.options.killSignal, 'SIGKILL');
  assert.equal(run.options.maxBuffer, 4 * 1024 * 1024);
  assert.equal(run.options.shell, false);
  /* 0666: только PATH/HOME/DSH_HOME/DSH_SESSION_ID и только реально заданные. */
  const expectedEnv = Object.fromEntries(['PATH', 'HOME', 'DSH_HOME', 'DSH_SESSION_ID']
    .filter((key) => process.env[key] !== undefined)
    .map((key) => [key, process.env[key]]));
  assert.deepEqual(run.options.env, expectedEnv,
    'лишних переменных окружения нет: только PATH/HOME/DSH_HOME/DSH_SESSION_ID');
  assert.equal(run.options.env.PATH, process.env.PATH);
  assert.equal(run.options.env.DSH_SESSION_ID, SESSION_ID,
    'DSH_SESSION_ID прокинут: по нему session-gc защищает живую сессию');
});

/* ---------- 5. метка сборки ---------- */

await test('C1 метка сборки: четыре цифры и не ниже 568 (без литерала)', () => {
  checkBuildMark(BUILD);
});

/* ---------- итог ---------- */

/* 0678: обязательные проверки нельзя потерять молча — без блока метки прогон краснеет. */
for (const name of REQUIRED_CHECKS) {
  if (!seen.has(name)) failures.push({ name, error: new Error('обязательная проверка не выполнялась') });
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('JANITOR WIRING ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
