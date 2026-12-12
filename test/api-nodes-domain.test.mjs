/**
 * 0603: домен узлов вынесен из lib/api.js в lib/api/nodes.js.
 *
 * Тест держит требования задания:
 *   (а) модуль импортируется, addNode/updateNode/removeNode — функции, и api.js
 *        экспортирует те же объекты (api.addNode === nodes.addNode и т. д.);
 *   (б) lib/api.js ≤ 6850 строк, lib/api/nodes.js ≤ 950 (считается здесь);
 *   (в) в lib/api.js не осталось тел перенесённых функций — ни экспортов
 *        addNode/updateNode/removeNode, ни разбора полей узла;
 *   (г) поведение прежнее: на временном каталоге addNode добавляет узел,
 *        updateNode меняет поле, removeNode убирает узел и его связи через
 *        публичные функции api.js (базовый сценарий api.test).
 *
 * Проект — временный каталог, живой ~/.dsh не трогается. Файл работает и как
 * обычный node-скрипт, и под node --test: провал даёт exit 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as api from '../lib/api.js';
import * as nodes from '../lib/api/nodes.js';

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

const API_FILE = fileURLToPath(new URL('../lib/api.js', import.meta.url));
const NODES_FILE = fileURLToPath(new URL('../lib/api/nodes.js', import.meta.url));
const lineCount = (file) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').length;

test('а: модуль узлов импортируется и отдаёт три функции', () => {
  for (const name of ['addNode', 'updateNode', 'removeNode']) {
    assert.equal(typeof nodes[name], 'function', 'экспорт ' + name);
  }
});

test('а: api.js экспортирует те же функции, что модуль, — тот же объект', () => {
  assert.equal(api.addNode, nodes.addNode, 'addNode не переупакован');
  assert.equal(api.updateNode, nodes.updateNode, 'updateNode не переупакован');
  assert.equal(api.removeNode, nodes.removeNode, 'removeNode не переупакован');
});

test('б: lib/api.js ≤ 6850 строк, lib/api/nodes.js ≤ 950', () => {
  const apiLines = lineCount(API_FILE);
  const nodeLines = lineCount(NODES_FILE);
  assert.ok(apiLines <= 6850, 'lib/api.js: ' + apiLines + ' строк (потолок 6850)');
  assert.ok(nodeLines <= 950, 'lib/api/nodes.js: ' + nodeLines + ' строк (потолок 950)');
});

test('в: в lib/api.js нет тел перенесённых функций', () => {
  const source = fs.readFileSync(API_FILE, 'utf8');
  for (const signature of [
    /export function addNode\s*\(/u,
    /export function updateNode\s*\(/u,
    /export function removeNode\s*\(/u,
    /function readMonitorField\s*\(/u,
    /function readMonitorDaysField\s*\(/u,
    /function expandDocumentAliases\s*\(/u,
  ]) {
    assert.doesNotMatch(source, signature, 'api.js не содержит тела ' + signature);
  }
});

/* ---------- (г) поведение через публичные функции api.js ---------- */

function makeProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0603-'));
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'structure', 'graph.json'),
    JSON.stringify({ version: 1, nodes: [{ id: 'coordinator', role: 'координатор' }], edges: [] }, null, 2) + '\n',
  );
  return root;
}

const fileOf = (root) => path.join(root, 'structure', 'graph.json');
const savedNodes = (root) => JSON.parse(fs.readFileSync(fileOf(root), 'utf8')).nodes;
const created = [];
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

test('г: addNode добавляет узел в structure/graph.json', () => {
  const root = makeProject();
  created.push(root);
  const runtime = api.createGraphRuntime({ roots: [root], structureDir: 'structure' });
  const added = api.addNode(runtime, root, { type: 'worker', role: 'исполнитель', label: 'Исполнитель' });
  assert.equal(added.status, 200, JSON.stringify(added));
  assert.equal(added.node.id, 'worker-1', 'id выдан из type');
  const node = savedNodes(root).find((item) => item && item.id === 'worker-1');
  assert.equal(node.label, 'Исполнитель', 'узел в файле');
});

test('г: updateNode меняет поле узла', () => {
  const root = makeProject();
  created.push(root);
  const runtime = api.createGraphRuntime({ roots: [root], structureDir: 'structure' });
  assert.equal(api.addNode(runtime, root, { id: 'worker-1', role: 'исполнитель' }).status, 200);
  const edited = api.updateNode(runtime, root, { id: 'worker-1', brief: 'правит код' });
  assert.equal(edited.status, 200, JSON.stringify(edited));
  assert.equal(edited.node.brief, 'правит код', 'ответ — записанный узел');
  assert.equal(savedNodes(root).find((item) => item && item.id === 'worker-1').brief, 'правит код');
});

test('г: removeNode убирает узел, координатор остаётся', () => {
  const root = makeProject();
  created.push(root);
  const runtime = api.createGraphRuntime({ roots: [root], structureDir: 'structure' });
  assert.equal(api.addNode(runtime, root, { id: 'worker-1', role: 'исполнитель' }).status, 200);
  const removed = api.removeNode(runtime, root, { id: 'worker-1' });
  assert.equal(removed.status, 200, JSON.stringify(removed));
  assert.equal(removed.removed, 'worker-1');
  const left = savedNodes(root);
  assert.equal(left.some((item) => item && item.id === 'worker-1'), false, 'узла нет в файле');
  assert.ok(left.some((item) => item && item.id === 'coordinator'), 'координатор не удалён');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('API NODES DOMAIN ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
