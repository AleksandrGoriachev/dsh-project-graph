/**
 * 0715: расписание узла-уборщика сохраняется из панели.
 *
 * Панель с 0692 показывает у узла-уборщика тот же переключатель «запускать по
 * расписанию», что у критика и тестировщика, но saveSchedule создавал
 * расписание только им и отвечал уборщику 409 «нет расписания». Тест гоняет
 * полный путь на временной структуре: уборщик без расписания → saveSchedule →
 * 200 и время в файле; повторный save меняет время; критик и тестировщик
 * по-прежнему получают расписание, обычный узел — по-прежнему 409. Плюс
 * дефолт 09:00 у нового узла-уборщика из палитры (addNode).
 *
 * Временные root и store: живой ~/.dsh не трогается. Файл работает и как
 * обычный node-скрипт, и под node --test; провал даёт exit 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { addNode, createGraphRuntime, readGraph } from '../lib/api.js';
import { saveSchedule } from '../lib/api/saves.js';

const created = [];
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

/* Хранилище структуры — временное: если проект окажется не легаси, ~/.dsh цел. */
process.env.DSH_PROJECT_GRAPH_STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0715-store-'));
created.push(process.env.DSH_PROJECT_GRAPH_STORE);

const SCRIPT = 'plugin:session-gc';

/** Временный проект: structure/graph.json объявляет данные узлы. */
function project(nodes) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0715-root-'));
  created.push(root);
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'),
    JSON.stringify({ version: 1, nodes, edges: [] }, null, 2) + '\n', 'utf8');
  return root;
}

function fixture() {
  return project([
    { id: 'coordinator', role: 'координатор' },
    { id: 'janitor-1', role: 'уборщик', janitor: { script: SCRIPT } },
    { id: 'critic-1', role: 'критик' },
    { id: 'tester-1', role: 'тестировщик' },
    { id: 'plain-1', role: 'исполнитель' },
  ]);
}

const diskNode = (root, id) => JSON.parse(fs.readFileSync(path.join(root, 'structure', 'graph.json'), 'utf8'))
  .nodes.find((item) => item && item.id === id);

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

/* ---------- уборщик ---------- */

test('C1 уборщик без расписания: save 10:30 → 200, время в файле и в графе', () => {
  const root = fixture();
  const runtime = createGraphRuntime({ roots: [root], structureDir: 'structure' });
  assert.equal(diskNode(root, 'janitor-1').schedule, undefined, 'у janitor-1 уже есть расписание');
  const saved = saveSchedule(runtime, root, { node: 'janitor-1', at: '10:30' });
  assert.equal(saved.status, 200, JSON.stringify(saved));
  assert.equal(saved.node, 'janitor-1');
  assert.equal(saved.schedule.at, '10:30');
  assert.equal(saved.schedule.timeZone, 'Europe/Moscow', 'умолчание часового пояса');
  const stored = diskNode(root, 'janitor-1').schedule;
  assert.deepEqual(stored, { at: '10:30', timeZone: 'Europe/Moscow' }, 'расписание в structure/graph.json');
  const read = readGraph(runtime, root).graph.nodes.find((item) => item.id === 'janitor-1');
  assert.equal(read.schedule.at, '10:30', 'сохранённое расписание не читается графом');
});

test('C1 повторный save 11:15 → 200, время обновилось, пояс остался', () => {
  const root = fixture();
  const runtime = createGraphRuntime({ roots: [root], structureDir: 'structure' });
  assert.equal(saveSchedule(runtime, root, { node: 'janitor-1', at: '10:30' }).status, 200);
  const saved = saveSchedule(runtime, root, { node: 'janitor-1', at: '11:15' });
  assert.equal(saved.status, 200, JSON.stringify(saved));
  assert.equal(saved.schedule.at, '11:15');
  assert.deepEqual(diskNode(root, 'janitor-1').schedule, { at: '11:15', timeZone: 'Europe/Moscow' });
});

test('C1 новый узел-уборщик из палитры получает дефолт 09:00', () => {
  const root = project([{ id: 'coordinator', role: 'координатор' }]);
  const runtime = createGraphRuntime({ roots: [root], structureDir: 'structure' });
  const added = addNode(runtime, root, { type: 'janitor', role: 'уборщик' });
  assert.equal(added.status, 200, JSON.stringify(added));
  assert.deepEqual(added.node.schedule, { at: '09:00', timeZone: 'Europe/Moscow' },
    'у нового уборщика нет дефолтного расписания');
  assert.deepEqual(diskNode(root, added.node.id).schedule, { at: '09:00', timeZone: 'Europe/Moscow' },
    'дефолтное расписание уборщика не записано в structure/graph.json');
});

/* ---------- прежнее поведение не сломано ---------- */

test('C1 тестировщик без расписания сохраняет его: 200 и время в файле', () => {
  const root = fixture();
  const runtime = createGraphRuntime({ roots: [root], structureDir: 'structure' });
  assert.equal(diskNode(root, 'tester-1').schedule, undefined, 'у tester-1 уже есть расписание');
  const saved = saveSchedule(runtime, root, { node: 'tester-1', at: '10:30' });
  assert.equal(saved.status, 200, JSON.stringify(saved));
  assert.equal(saved.schedule.at, '10:30');
  assert.equal(saved.schedule.timeZone, 'Europe/Moscow', 'умолчание часового пояса');
  assert.equal(diskNode(root, 'tester-1').schedule.at, '10:30', 'расписание тестировщика не записано в файл');
  const read = readGraph(runtime, root).graph.nodes.find((item) => item.id === 'tester-1');
  assert.equal(read.schedule.at, '10:30', 'сохранённое расписание тестировщика не читается графом');
});

test('C1 критик без расписания по-прежнему сохраняет его: 200', () => {
  const root = fixture();
  const runtime = createGraphRuntime({ roots: [root], structureDir: 'structure' });
  const saved = saveSchedule(runtime, root, { node: 'critic-1', at: '21:30' });
  assert.equal(saved.status, 200, JSON.stringify(saved));
  assert.equal(diskNode(root, 'critic-1').schedule.at, '21:30');
});

test('C1 обычный узел без расписания по-прежнему 409, файл не изменён', () => {
  const root = fixture();
  const runtime = createGraphRuntime({ roots: [root], structureDir: 'structure' });
  const refused = saveSchedule(runtime, root, { node: 'plain-1', at: '10:30' });
  assert.equal(refused.status, 409, JSON.stringify(refused));
  assert.match(refused.error, /нет расписания/u);
  assert.match(refused.fix, /уборщика/u, 'рецепт не называет уборщика');
  assert.equal(diskNode(root, 'plain-1').schedule, undefined, 'отказ всё-таки записал расписание');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('SCHEDULE JANITOR ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
