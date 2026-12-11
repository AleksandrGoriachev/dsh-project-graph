/**
 * 0426: дни недели в записи узла через API.
 *
 * Тест держит требования задания:
 *   C1 — валидатор маршрутов записи (readMonitorField в lib/api.js) принимает
 *        необязательное days у периода монитора по семантике 0425: непустой
 *        массив различных целых 1..7 (1 — понедельник, 7 — воскресенье), порядок
 *        в теле не важен, в файл поле уходит по возрастанию; поля нет — в
 *        периоде ключа нет и форма прежняя;
 *   битое поле (пустой массив, повтор, нецелое, 0, 8, не массив) — отказ с
 *   прежним кодом invalid-monitor, но текст называет адрес периода, поле days и
 *   перечень допустимых значений, а рецепт объясняет, как записать дни;
 *   проверка идёт после leadMinutes и до пересечения периодов, файл структуры
 *   при отказе не меняется;
 *   публичные addNode/updateNode доносят days до файла структуры, прочитанная
 *   структура отдаёт тот же монитор, а период без поля пишется прежней формой.
 *
 * Проект — временный каталог, хранилище — временный DSH_PROJECT_GRAPH_STORE
 * (образец test/api.test.mjs): прогон не трогает ни репозиторий, ни ~/.dsh.
 * Файл работает и как обычный node-скрипт, и под node --test: провал даёт exit 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addNode, createGraphRuntime, readGraph, updateNode } from '../lib/api.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try {
    body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

const STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-graph-store-0426-'));
process.env.DSH_PROJECT_GRAPH_STORE = STORE;

const created = [STORE];
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

/* Каталог-стенд службы llm: маршрут узла и маршрут монитора проверяются им же. */
function catalogDeps() {
  return {
    getLlm: () => ({
      listProviders: () => [{ id: 'opencode', name: 'OpenCode' }],
      listModels: () => [{ id: 'deepseek-v4.1-flash' }, { id: 'glm-5.3-flash' }],
    }),
  };
}

function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0426-'));
  created.push(root);
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1,
    nodes: [
      { id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'deepseek-v4.1-flash' },
      { id: 'worker-1', role: 'исполнитель', brief: 'делает работу' },
    ],
    edges: [],
  }, null, 2) + '\n');
  return root;
}

function makeRuntime(root) {
  return createGraphRuntime({ roots: [root] }, catalogDeps());
}

function graphFile(root) {
  return path.join(root, 'structure', 'graph.json');
}

function fileText(root) {
  return fs.readFileSync(graphFile(root), 'utf8');
}

function savedNode(root, id) {
  const document = JSON.parse(fileText(root));
  return document.nodes.find((node) => node && node.id === id) || null;
}

const PERIOD = { start: '09:00', end: '11:30', leadMinutes: 30 };

function monitorWith(periods) {
  return [{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods }];
}

function periodWith(extra) {
  return { ...PERIOD, ...extra };
}

/* ---------- запись дней: поле доходит до файла ---------- */

test('addNode: дни записаны по возрастанию в узел и в файл', () => {
  const root = makeProject();
  const runtime = makeRuntime(root);
  const days = [5, 1, 3];
  const created = addNode(runtime, root, {
    id: 'keeper-1', role: 'тайм-менеджер', monitor: monitorWith([periodWith({ days })]),
  });
  assert.equal(created.status, 200, JSON.stringify(created));
  const expected = [{ start: '09:00', end: '11:30', leadMinutes: 30, days: [1, 3, 5] }];
  assert.deepEqual(created.node.monitor[0].periods, expected, 'ответ сохранения называет записанные дни');
  assert.deepEqual(savedNode(root, 'keeper-1').monitor[0].periods, expected, 'файл структуры хранит дни');
  assert.deepEqual(days, [5, 1, 3], 'тело запроса не переписано валидатором');
  const read = readGraph(runtime, root);
  assert.deepEqual(read.errors, [], 'дни не ломают чтение структуры');
  assert.deepEqual(read.graph.nodes.find((node) => node.id === 'keeper-1').monitor[0].periods, expected,
    'прочитанная структура отдаёт тот же период');
});

test('addNode: период без days пишется прежней формой — ключа нет', () => {
  const root = makeProject();
  const runtime = makeRuntime(root);
  const created = addNode(runtime, root, { id: 'keeper-2', role: 'тайм-менеджер', monitor: monitorWith([PERIOD]) });
  assert.equal(created.status, 200, JSON.stringify(created));
  const saved = savedNode(root, 'keeper-2').monitor[0].periods[0];
  assert.equal(Object.hasOwn(saved, 'days'), false, 'пустого days не выдумываем');
  assert.deepEqual(saved, { start: '09:00', end: '11:30', leadMinutes: 30 }, 'форма периода прежняя');
});

test('addNode: два периода — у одного дни есть, у другого нет', () => {
  const root = makeProject();
  const runtime = makeRuntime(root);
  const created = addNode(runtime, root, {
    id: 'keeper-3',
    role: 'тайм-менеджер',
    monitor: monitorWith([
      periodWith({ days: [2] }),
      periodWith({ start: '14:00', end: '15:00', leadMinutes: 0 }),
    ]),
  });
  assert.equal(created.status, 200, JSON.stringify(created));
  const periods = savedNode(root, 'keeper-3').monitor[0].periods;
  assert.deepEqual(periods[0], { start: '09:00', end: '11:30', leadMinutes: 30, days: [2] });
  assert.deepEqual(periods[1], { start: '14:00', end: '15:00', leadMinutes: 0 });
  assert.equal(Object.hasOwn(periods[1], 'days'), false, 'второй период без ключа days');
});

test('updateNode: дни дописываются и снимаются публичной правкой', () => {
  const root = makeProject();
  const runtime = makeRuntime(root);
  const added = updateNode(runtime, root, {
    id: 'worker-1', monitor: monitorWith([periodWith({ days: [4, 2] })]),
  });
  assert.equal(added.status, 200, JSON.stringify(added));
  assert.deepEqual(savedNode(root, 'worker-1').monitor[0].periods[0].days, [2, 4], 'дни в файле по возрастанию');
  /* Правка другого поля не теряет дни: ключа monitor в теле нет. */
  const untouched = updateNode(runtime, root, { id: 'worker-1', brief: 'новый бриф' });
  assert.equal(untouched.status, 200, JSON.stringify(untouched));
  assert.deepEqual(savedNode(root, 'worker-1').monitor[0].periods[0].days, [2, 4], 'правка брифа сохранила дни');
  /* Период, переписанный без days, возвращает прежнюю форму — ключа нет. */
  const stripped = updateNode(runtime, root, { id: 'worker-1', monitor: monitorWith([PERIOD]) });
  assert.equal(stripped.status, 200, JSON.stringify(stripped));
  const saved = savedNode(root, 'worker-1').monitor[0].periods[0];
  assert.equal(Object.hasOwn(saved, 'days'), false, 'поле days снято правкой');
  assert.deepEqual(saved, { start: '09:00', end: '11:30', leadMinutes: 30 });
});

/* ---------- битые дни: invalid-monitor, файл не меняется ---------- */

test('addNode: битые дни — 400 invalid-monitor с адресом, перечнем дней и рецептом', () => {
  const root = makeProject();
  const runtime = makeRuntime(root);
  const before = fileText(root);
  const cases = [
    { title: 'пустой массив', days: [] },
    { title: 'повтор', days: [1, 1] },
    { title: 'нецелое', days: [1.5] },
    { title: 'ноль', days: [0] },
    { title: 'восемь', days: [8] },
    { title: 'не массив', days: 3 },
    { title: 'строка', days: '1,2' },
    { title: 'объект', days: { 1: true } },
    { title: 'null', days: null },
    { title: 'булево в массиве', days: [true] },
  ];
  for (const item of cases) {
    const refused = addNode(runtime, root, {
      id: 'keeper-x', role: 'тайм-менеджер', monitor: monitorWith([periodWith({ days: item.days })]),
    });
    assert.equal(refused.status, 400, item.title + ': ' + JSON.stringify(refused));
    assert.equal(refused.code, 'invalid-monitor', item.title + ': код отказа прежний');
    assert.match(refused.error, /monitor\[0\]\.periods\[0\]\.days/u, item.title + ': отказ называет поле правки');
    assert.match(refused.error, /1\.\.7/u, item.title + ': назван перечень допустимых значений');
    assert.match(refused.error, /понедельник/u, item.title + ': перечень назван словами');
    assert.match(refused.error, /получено/u, item.title + ': назван полученный аргумент');
    assert.match(refused.fix, /\[1, 2, 3, 4, 5\]/u, item.title + ': рецепт объясняет, как записать дни');
    assert.match(refused.fix, /каждый день/u, item.title + ': рецепт называет поведение без поля');
    assert.equal(fileText(root), before, item.title + ': файл не тронут');
  }
  assert.equal(savedNode(root, 'keeper-x'), null, 'отказы не записали узел');
});

test('updateNode: битые дни — 400, файл и прежний монитор не тронуты', () => {
  const root = makeProject();
  const runtime = makeRuntime(root);
  const created = addNode(runtime, root, {
    id: 'keeper-4', role: 'тайм-менеджер', monitor: monitorWith([periodWith({ days: [1] })]),
  });
  assert.equal(created.status, 200, JSON.stringify(created));
  const before = fileText(root);
  for (const days of [[], [2, 2], [9], [1.5], '1']) {
    const refused = updateNode(runtime, root, {
      id: 'keeper-4', monitor: monitorWith([periodWith({ days })]),
    });
    assert.equal(refused.status, 400, 'days ' + JSON.stringify(days) + ': ' + JSON.stringify(refused));
    assert.equal(refused.code, 'invalid-monitor', 'days ' + JSON.stringify(days) + ': код отказа');
    assert.match(refused.error, /\.periods\[0\]\.days/u, 'days ' + JSON.stringify(days) + ': адрес поля');
    assert.equal(fileText(root), before, 'days ' + JSON.stringify(days) + ': файл не тронут');
  }
  assert.deepEqual(savedNode(root, 'keeper-4').monitor[0].periods[0].days, [1], 'прежние дни остались');
});

test('порядок проверок: дни после leadMinutes и до пересечения периодов', () => {
  const root = makeProject();
  const runtime = makeRuntime(root);
  const before = fileText(root);
  const lead = addNode(runtime, root, {
    id: 'keeper-5',
    role: 'тайм-менеджер',
    monitor: monitorWith([periodWith({ leadMinutes: 900, days: [0] })]),
  });
  assert.equal(lead.status, 400, JSON.stringify(lead));
  assert.match(lead.error, /\.leadMinutes/u, 'битый lead называется раньше битых дней');
  assert.equal(/\bdays\b/u.test(lead.error), false, 'битые дни не подменяют отказ о leadMinutes');
  const overlap = addNode(runtime, root, {
    id: 'keeper-6',
    role: 'тайм-менеджер',
    monitor: monitorWith([
      periodWith({ days: [0] }),
      periodWith({ start: '11:00', end: '12:00', leadMinutes: 0 }),
    ]),
  });
  assert.equal(overlap.status, 400, JSON.stringify(overlap));
  assert.match(overlap.error, /\.periods\[0\]\.days/u, 'битые дни отсекают период до проверки пересечения');
  assert.equal(/пересекаются/u.test(overlap.error), false, 'отказ о днях не подменён пересечением');
  assert.equal(fileText(root), before, 'отказы не меняют файл');
});

/* ---------- монитор без дней: поведение прежнее ---------- */

test('addNode: узел без монитора пишется как раньше — поля нет', () => {
  const root = makeProject();
  const runtime = makeRuntime(root);
  const created = addNode(runtime, root, { id: 'plain-1', role: 'исполнитель' });
  assert.equal(created.status, 200, JSON.stringify(created));
  assert.equal(Object.hasOwn(created.node, 'monitor'), false, 'в ответе поля нет');
  assert.equal(Object.hasOwn(savedNode(root, 'plain-1'), 'monitor'), false, 'в файле поля нет');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('API MONITOR DAYS TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
