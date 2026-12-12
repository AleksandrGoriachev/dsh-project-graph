/**
 * 0606: сохранения вынесены из lib/api.js в lib/api/saves.js.
 *
 * Тест держит требования задания:
 *   (а) модуль импортируется, четыре сохранения — функции, и api.js экспортирует
 *        те же объекты (api.saveSchedule === saves.saveSchedule и т. д.);
 *   (б) lib/api.js ≤ 5860 строк, lib/api/saves.js ≤ 420 (считается здесь);
 *   (в) в lib/api.js не осталось тел перенесённых функций и их помощников;
 *   (г) поведение прежнее: на временном хранилище (DSH_PROJECT_GRAPH_STORE)
 *        расписание узла сохраняется и читается, участники обмена пишутся в
 *        структуру и видны в ней.
 *
 * Проект — временные каталоги, живой ~/.dsh не трогается. Файл работает и как
 * обычный node-скрипт, и под node --test: провал даёт exit 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as api from '../lib/api.js';
import * as saves from '../lib/api/saves.js';
import { resolveStructure } from '../lib/store.js';

const NAMES = ['saveSchedule', 'setAnchorsMaxAgeDays', 'saveSessionBinding', 'saveExchangeParticipants'];
const API_FILE = fileURLToPath(new URL('../lib/api.js', import.meta.url));
const SAVES_FILE = fileURLToPath(new URL('../lib/api/saves.js', import.meta.url));
const lineCount = (file) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').length;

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

test('а: модуль сохранений импортируется и отдаёт четыре функции', () => {
  for (const name of NAMES) assert.equal(typeof saves[name], 'function', 'экспорт ' + name);
});

test('а: api.js экспортирует те же функции, что модуль, — тот же объект', () => {
  for (const name of NAMES) assert.equal(api[name], saves[name], name + ' не переупакован');
});

test('б: lib/api.js ≤ 5860 строк, lib/api/saves.js ≤ 420', () => {
  const apiLines = lineCount(API_FILE);
  const savesLines = lineCount(SAVES_FILE);
  assert.ok(apiLines <= 5860, 'lib/api.js: ' + apiLines + ' строк (потолок 5860)');
  assert.ok(savesLines <= 420, 'lib/api/saves.js: ' + savesLines + ' строк (потолок 420)');
});

test('в: в lib/api.js нет тел перенесённых функций', () => {
  const source = fs.readFileSync(API_FILE, 'utf8');
  for (const signature of [
    /export function saveSchedule\s*\(/u,
    /export function setAnchorsMaxAgeDays\s*\(/u,
    /export function saveSessionBinding\s*\(/u,
    /export function saveExchangeParticipants\s*\(/u,
    /function participantLabel\s*\(/u,
    /function folderParticipantLabels\s*\(/u,
    /function folderParticipantSetEqual\s*\(/u,
    /const hasStructure = read\.exists === true/u,
    /const known = typeof runtime\.allowedRoots === 'function'/u,
  ]) {
    assert.doesNotMatch(source, signature, 'api.js не содержит тела ' + signature);
  }
});

/* ---------- (г) поведение через публичные функции api.js ---------- */

const created = [];
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

test('г: расписание узла сохраняется и читается из хранилища', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0606-root-'));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0606-store-'));
  created.push(root, store);
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  const runtime = api.createGraphRuntime({ roots: [root], structureDir: 'structure' });
  const added = api.addNode(runtime, root, { id: 'critic-1', role: 'critic' });
  assert.equal(added.status, 200, JSON.stringify(added));
  const saved = api.saveSchedule(runtime, root, { node: 'critic-1', at: '23:30' });
  assert.equal(saved.status, 200, JSON.stringify(saved));
  assert.equal(saved.schedule.at, '23:30');
  const read = api.readGraph(runtime, root);
  const node = read.graph.nodes.find((item) => item.id === 'critic-1');
  assert.equal(node.schedule.at, '23:30', 'время узла в структуре');
});

test('г: участники обмена сохраняются и видны в структуре', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0606-root-'));
  const peer = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0606-peer-'));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0606-store-'));
  created.push(root, peer, store);
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  const runtime = api.createGraphRuntime({ roots: [root, peer], structureDir: 'structure' });
  const added = api.addNode(runtime, root, { id: 'exchange-1', role: 'обмен' });
  assert.equal(added.status, 200, JSON.stringify(added));
  const saved = api.saveExchangeParticipants(runtime, root, {
    node: 'exchange-1', participants: [root, peer],
  });
  assert.equal(saved.status, 200, JSON.stringify(saved));
  assert.deepEqual(saved.participants, [root, peer]);
  /* Папка обмена — не узел графа (folder-as-node), поэтому состав читается из
   * файла структуры, как в test/api.test.mjs. */
  const document = JSON.parse(fs.readFileSync(resolveStructure(root, 'structure').graphFile, 'utf8'));
  const node = document.nodes.find((item) => item.id === 'exchange-1');
  assert.deepEqual(node.participants, [root, peer], 'участники в структуре');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('API SAVES DOMAIN ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
