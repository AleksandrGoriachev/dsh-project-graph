/*
 * 0604: документ структуры вынесен из lib/api.js в lib/api/structure-doc.js.
 * (а) те же объекты экспортов; (б) api.js ≤ 6420, модуль ≤ 350; (в) в api.js
 * нет тел перенесённых функций; (г) сборка из черновика пишет граф. Живой
 * ~/.dsh не трогается: хранилище подменено временным каталогом.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as api from '../lib/api.js';
import * as doc from '../lib/api/structure-doc.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

/* Хранилище структуры — временный каталог, чтобы чистый проект не писал в ~/.dsh. */
const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0604-store-'));
process.env.DSH_PROJECT_GRAPH_STORE = store;
const created = [store];
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

const API_FILE = fileURLToPath(new URL('../lib/api.js', import.meta.url));
const DOC_FILE = fileURLToPath(new URL('../lib/api/structure-doc.js', import.meta.url));
const lineCount = (file) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').length;

await test('а: модуль импортируется и отдаёт три функции', () => {
  for (const name of ['checkDraft', 'buildGraphDocument', 'buildStructure']) {
    assert.equal(typeof doc[name], 'function', 'экспорт ' + name);
  }
});

await test('а: api.js экспортирует те же функции, что модуль, — тот же объект', () => {
  assert.equal(api.checkDraft, doc.checkDraft, 'checkDraft не переупакован');
  assert.equal(api.buildGraphDocument, doc.buildGraphDocument, 'buildGraphDocument не переупакован');
  assert.equal(api.buildStructure, doc.buildStructure, 'buildStructure не переупакован');
});

await test('б: lib/api.js ≤ 6420 строк, lib/api/structure-doc.js ≤ 350', () => {
  const apiLines = lineCount(API_FILE);
  const docLines = lineCount(DOC_FILE);
  assert.ok(apiLines <= 6420, 'lib/api.js: ' + apiLines + ' строк (потолок 6420)');
  assert.ok(docLines <= 350, 'lib/api/structure-doc.js: ' + docLines + ' строк (потолок 350)');
});

await test('в: в lib/api.js нет тел перенесённых функций', () => {
  const source = fs.readFileSync(API_FILE, 'utf8');
  for (const signature of [
    /function hasDeclaredCoordinator\s*\(/u,
    /function checkDraft\s*\(/u,
    /function buildGraphDocument\s*\(/u,
    /function buildStructure\s*\(/u,
    /function draftCapabilities\s*\(/u,
    /черновик должен быть JSON-объектом/u,
    /структура разбита на фрагменты/u,
  ]) {
    assert.doesNotMatch(source, signature, 'api.js не содержит тела ' + signature);
  }
});

/* ---------- (г) поведение через публичные функции api.js ---------- */

/* Службы рантайма, без которых checkDraft отверг бы черновик (как checkDeps в api.test). */
function checkDeps() {
  return {
    providerName: 'spawn',
    getLlm: () => ({
      listProviders: () => [{ id: 'opencode', name: 'OpenCode' }],
      listModels: () => [{ id: 'deepseek-v4.1-flash' }, { id: 'glm-5.3-flash' }],
    }),
    getSubagents: () => ({
      getProvider: (name) => (name === 'spawn' ? { name, capabilities: { agentOptions: true, agentPreset: true } } : undefined),
    }),
    getPresets: () => ({ resolve: async (id) => ({ id }), list: async () => [] }),
  };
}

const DRAFT = {
  version: 1,
  nodes: [{ id: 'a', role: 'lead', provider: 'opencode', model: 'deepseek-v4.1-flash' }],
  edges: [],
};

function makeRuntime() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0604-'));
  created.push(root);
  return { root, runtime: api.createGraphRuntime({ roots: [root], structureDir: 'structure' }, checkDeps()) };
}
await test('г: checkDraft принимает черновик без ошибок', async () => {
  const { runtime } = makeRuntime();
  const checked = await api.checkDraft(runtime, DRAFT);
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  assert.deepEqual(checked.errors, []);
});

await test('г: документ собран из черновика и записан в граф, повтор — 409', async () => {
  const { root, runtime } = makeRuntime();
  const document = api.buildGraphDocument(DRAFT);
  assert.deepEqual(document.nodes,
    [{ id: 'a', role: 'lead', provider: 'opencode', model: 'deepseek-v4.1-flash' }],
    'узел собран прямыми полями, без models{} и мусора');
  const built = await api.buildStructure(runtime, root, DRAFT);
  assert.equal(built.status, 200, JSON.stringify(built.error));
  assert.equal(built.file, 'structure/graph.json');
  const raw = JSON.parse(fs.readFileSync(path.join(store, 'graph.json'), 'utf8'));
  assert.equal(raw.models, undefined, 'models{} в файл не пишется');
  assert.deepEqual(raw.nodes, document.nodes, 'записан тот же документ');
  assert.equal((await api.buildStructure(runtime, root, DRAFT)).status, 409, 'без overwrite — отказ');
});
const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('API STRUCTURE DOC ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
