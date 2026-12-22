/**
 * 0718: страж-стык «поле в панели ⇔ путь сохранения на сервере».
 *
 * Панель обещает расписание трём классам узлов: критику, тестировщику и
 * уборщику. Сервер обязан принимать время у каждого из них и писать его в
 * structure/graph.json, а узел без класса расписания — по-прежнему получать
 * 409, не меняя файл. Отдельная сверка читает исходник панели: строка
 * withSchedule в lib/client.js должна называть те же три класса (у уборщика —
 * isJanitorNode). Так «панель показывает поле, а сохранить нельзя» (0692–0717)
 * становится падающим тестом, а не живым дефектом.
 *
 * Временные root и store: живой ~/.dsh не трогается. Файл работает и как
 * обычный node-скрипт, и под node --test; провал даёт exit 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { addNode, createGraphRuntime, readGraph, updateNode } from '../lib/api.js';
import { saveSchedule } from '../lib/api/saves.js';

const CLIENT_SOURCE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'client.js');
const SCRIPT = 'plugin:session-gc';
const TIME_ZONE = 'Europe/Moscow';

/* Классы, которым панель показывает поле «запускать по расписанию» (nodeScheduleDraft). */
const SCHEDULE_CLASSES = [
  { id: 'critic-1', role: 'критик', panel: 'looksCritic' },
  { id: 'tester-1', role: 'тестировщик', panel: 'looksTester' },
  { id: 'janitor-1', role: 'уборщик', panel: 'isJanitorNode' },
];

const created = [];
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

/* Хранилище структуры — временное: если проект окажется не легаси, ~/.dsh цел. */
process.env.DSH_PROJECT_GRAPH_STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0718-store-'));
created.push(process.env.DSH_PROJECT_GRAPH_STORE);

/** Временный проект: structure/graph.json объявляет данные узлы. */
function project(nodes) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0718-root-'));
  created.push(root);
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'),
    JSON.stringify({ version: 1, nodes, edges: [] }, null, 2) + '\n', 'utf8');
  return root;
}

const runtimeOf = (root) => createGraphRuntime({ roots: [root], structureDir: 'structure' });
const graphFile = (root) => path.join(root, 'structure', 'graph.json');
const diskNode = (root, id) => JSON.parse(fs.readFileSync(graphFile(root), 'utf8'))
  .nodes.find((item) => item && item.id === id);
const readNode = (runtime, root, id) => readGraph(runtime, root).graph.nodes.find((item) => item.id === id);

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

/* ---------- серверный конец: класс узла ⇒ сохранение расписания ---------- */

test('C1.1 критик, тестировщик, уборщик: save 10:30 → 200, время в файле и в графе', () => {
  const root = project([
    { id: 'coordinator', role: 'координатор' },
    ...SCHEDULE_CLASSES.map(({ id, role }) => ({ id, role })),
  ]);
  const runtime = runtimeOf(root);
  for (const { id, role, panel } of SCHEDULE_CLASSES) {
    const saved = saveSchedule(runtime, root, { node: id, at: '10:30', timeZone: TIME_ZONE });
    assert.equal(saved.status, 200, 'сервер (lib/api/saves.js saveSchedule) отказал классу «' + role
      + '», хотя панель (lib/client.js withSchedule: ' + panel + ') показывает поле расписания: '
      + JSON.stringify(saved));
    assert.equal(saved.schedule.at, '10:30', 'сохранение «' + role + '» не вернуло новое время');
    assert.equal(saved.schedule.timeZone, TIME_ZONE);
    assert.deepEqual(diskNode(root, id).schedule, { at: '10:30', timeZone: TIME_ZONE },
      'расписание «' + role + '» не записано в structure/graph.json');
    assert.equal(readNode(runtime, root, id).schedule.at, '10:30',
      'расписание «' + role + '» не читается графом: ' + role);
  }
});

test('C1.2 узел без класса расписания: 409, файл не изменён', () => {
  const root = project([
    { id: 'coordinator', role: 'координатор' },
    { id: 'plain-1', role: 'исполнитель' },
    { id: 'stranger-1', role: 'погромист' },
  ]);
  const runtime = runtimeOf(root);
  const before = fs.readFileSync(graphFile(root), 'utf8');
  for (const id of ['plain-1', 'stranger-1']) {
    const refused = saveSchedule(runtime, root, { node: id, at: '10:30', timeZone: TIME_ZONE });
    assert.equal(refused.status, 409, 'узел «' + id + '» получил расписание без класса расписания: '
      + JSON.stringify(refused));
    assert.ok(refused.error, 'отказ 409 не назвал причину: ' + JSON.stringify(refused));
  }
  assert.equal(fs.readFileSync(graphFile(root), 'utf8'), before,
    'отказ 409 всё-таки изменил structure/graph.json');
  assert.equal(diskNode(root, 'plain-1').schedule, undefined);
  assert.equal(diskNode(root, 'stranger-1').schedule, undefined);
});

/* ---------- круговой сценарий карточки уборщика ---------- */

function janitorCircle() {
  const root = project([{ id: 'coordinator', role: 'координатор' }]);
  const runtime = runtimeOf(root);
  const janitor = { script: SCRIPT, deleteDays: 14, dryRun: true };
  const added = addNode(runtime, root, { id: 'janitor-1', role: 'уборщик', janitor });
  assert.equal(added.status, 200, 'addNode не создал уборщика: ' + JSON.stringify(added));
  const saved = saveSchedule(runtime, root, { node: 'janitor-1', at: '10:30', timeZone: TIME_ZONE });
  assert.equal(saved.status, 200, 'saveSchedule не принял время уборщика: ' + JSON.stringify(saved));
  /* Карточка панели шлёт те же поля, что показала; расписание в теле — проверка «не потерять». */
  const updated = updateNode(runtime, root, {
    id: 'janitor-1', role: 'уборщик', janitor,
    schedule: { at: '10:30', timeZone: TIME_ZONE },
  });
  assert.equal(updated.status, 200, 'updateNode не сохранил карточку уборщика: ' + JSON.stringify(updated));
  return { root, runtime };
}

test('C1.3 addNode → save 10:30 → updateNode → readGraph: скрипт, сроки, dryRun и расписание целы', () => {
  const { root, runtime } = janitorCircle();
  const node = readNode(runtime, root, 'janitor-1');
  assert.equal(node.janitor.script, SCRIPT, 'скрипт уборщика потерян при сохранении карточки');
  assert.equal(node.janitor.deleteDays, 14, 'deleteDays уборщика потерян при сохранении карточки');
  assert.equal(node.janitor.dryRun, true, 'dryRun уборщика потерян при сохранении карточки');
  assert.equal(node.schedule.at, '10:30', 'расписание уборщика потеряно при сохранении карточки');
  assert.equal(node.schedule.timeZone, TIME_ZONE, 'часовой пояс уборщика потерян при сохранении карточки');
  assert.equal(diskNode(root, 'janitor-1').janitor.script, SCRIPT, 'скрипт уборщика не записан в файл');
  assert.equal(diskNode(root, 'janitor-1').schedule.at, '10:30', 'расписание уборщика не записано в файл');
});

test('C1.4 повторный save 11:15 меняет только at, прочие поля карточки целы', () => {
  const { root, runtime } = janitorCircle();
  const before = readNode(runtime, root, 'janitor-1');
  const saved = saveSchedule(runtime, root, { node: 'janitor-1', at: '11:15' });
  assert.equal(saved.status, 200, JSON.stringify(saved));
  assert.equal(saved.schedule.at, '11:15');
  assert.deepEqual(diskNode(root, 'janitor-1').schedule, { at: '11:15', timeZone: TIME_ZONE });
  const after = readNode(runtime, root, 'janitor-1');
  assert.deepEqual(after, { ...before, schedule: { ...before.schedule, at: '11:15' } },
    'повторное сохранение времени изменило не только at');
  assert.equal(after.janitor.script, SCRIPT);
});

/* ---------- панельный конец: те же три класса в withSchedule ---------- */

test('C1.5 панель показывает расписание тем же классам, что сервер принимает', () => {
  const lines = fs.readFileSync(CLIENT_SOURCE, 'utf8').split(/\r?\n/u);
  const at = lines.findIndex((line) => /withSchedule\s*:/u.test(line));
  assert.notEqual(at, -1, 'панель (lib/client.js) больше не объявляет withSchedule, а сервер '
    + '(lib/api/saves.js saveSchedule) принимает расписание критика, тестировщика и уборщика — концы разошлись');
  const window = lines.slice(Math.max(0, at - 2), at + 3).join('\n');
  const missing = SCHEDULE_CLASSES.filter(({ panel }) => !window.includes(panel));
  assert.deepEqual(missing, [], 'поле «запускать по расписанию» в панели (lib/client.js:'
    + (at + 1) + ' withSchedule) больше не показано классам '
    + missing.map(({ role, panel }) => '«' + role + '» (' + panel + ')').join(', ')
    + ', а сервер (lib/api/saves.js saveSchedule) их время принимает и пишет: ' + window.trim());
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('PANEL SERVER CONTRACT ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
