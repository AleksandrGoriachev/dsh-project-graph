/*
 * 0616: движок и проверка отчётов вынесены из lib/api.js в lib/api/engine.js.
 *
 * Тест держит требования задания:
 *   (а) модуль импортируется, selectRoot/readEngine/checkReviewArtifact — функции,
 *        и api.js экспортирует те же объекты (api.selectRoot === engine.selectRoot);
 *   (б) lib/api.js ≤ 1350 строк, lib/api/engine.js ≤ 550 (считается здесь);
 *   (в) в lib/api.js не осталось тел перенесённых функций и их помощников;
 *   (г) поведение прежнее: selectRoot на временном рантайме выбирает корень по
 *        запросу и отвергает чужой, uniqueStrings убирает повторы.
 *
 * Регистрация load-bearing: без setEngineDeps({ samePath }) selectRoot отказывает
 * понятной ошибкой, поэтому (г) краснеет — так проверяется, что api.js
 * регистрирует помощников, а не полагается на поднятие функции.
 *
 * Хранилище и карта движка — временные (DSH_PROJECT_GRAPH_STORE, WF_ENGINE_ROOTS):
 * живой ~/.dsh не читается и не пишется. Файл работает и как обычный
 * node-скрипт, и под node --test: провал даёт exit 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

/* Временные каталоги: живой ~/.dsh не трогается. */
const created = [];
const tempDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
};
const temp = tempDir('pg-0616-store-');
process.env.DSH_PROJECT_GRAPH_STORE = temp;
process.env.WF_ENGINE_ROOTS = path.join(tempDir('pg-0616-map-'), 'engine-roots.json');
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

const api = await import('../lib/api.js');
const engine = await import('../lib/api/engine.js');
const API_FILE = fileURLToPath(new URL('../lib/api.js', import.meta.url));
const MODULE_FILE = fileURLToPath(new URL('../lib/api/engine.js', import.meta.url));
const lineCount = (file) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').length;

/* Что вынесено (задание 0616): тел этих функций в api.js не остаётся. */
const MOVED = [
  'selectRoot', 'engineRootsFile', 'enginePathKey', 'sameEngineRoot', 'readEngineMap',
  'readEngineVersion', 'engineDeployedAt', 'configEngineRecord', 'absentEngine', 'mappedEngine',
  'readEngine', 'checkReviewArtifact', 'reviewCliCandidates', 'reviewSignatureProblem', 'uniqueStrings',
];

test('а: модуль импортируется и отдаёт функции движка', () => {
  for (const name of ['selectRoot', 'readEngine', 'checkReviewArtifact']) {
    assert.equal(typeof engine[name], 'function', 'экспорт модуля ' + name);
  }
});

test('а: api.js экспортирует те же функции, что модуль, — тот же объект', () => {
  for (const name of ['selectRoot', 'readEngine', 'checkReviewArtifact']) {
    assert.equal(typeof api[name], 'function', 'экспорт api.js ' + name);
    assert.equal(api[name], engine[name], name + ' не переупакован');
  }
});

test('б: lib/api.js ≤ 1350 строк, lib/api/engine.js ≤ 550', () => {
  const apiLines = lineCount(API_FILE);
  const moduleLines = lineCount(MODULE_FILE);
  assert.ok(apiLines <= 1350, 'lib/api.js: ' + apiLines + ' строк (потолок 1350)');
  assert.ok(moduleLines <= 550, 'lib/api/engine.js: ' + moduleLines + ' строк (потолок 550)');
});

test('в: в lib/api.js нет тел перенесённых функций', () => {
  const source = fs.readFileSync(API_FILE, 'utf8');
  for (const name of MOVED) {
    assert.doesNotMatch(source, new RegExp('function\\s+' + name + '\\s*\\(', 'u'), 'api.js не содержит тела ' + name);
  }
});

/* ---------- (г) поведение через публичные функции ---------- */

test('г: selectRoot выбирает корень по запросу и отвергает чужой', () => {
  const root = tempDir('pg-0616-root-');
  const runtime = api.createGraphRuntime({ roots: [root], structureDir: 'structure' });
  const chosen = api.selectRoot(runtime, root);
  assert.equal(chosen.error, null, JSON.stringify(chosen));
  assert.equal(chosen.root, root, 'корень по запросу');
  const fallback = api.selectRoot(runtime);
  assert.equal(fallback.root, root, 'корень по умолчанию');
  const foreign = api.selectRoot(runtime, os.tmpdir());
  assert.equal(foreign.root, null, 'чужой корень не выбран');
  assert.match(String(foreign.error), /вне разрешённого списка/u, 'причина отказа названа');
  assert.equal(api.selectRoot(runtime, 'relative/path').root, null, 'относительный путь отвергнут');
});

test('г: readEngine на временной карте отвечает absent, а не падает', () => {
  const root = tempDir('pg-0616-workspace-');
  const engineView = api.readEngine(root);
  assert.equal(engineView.installed, false, 'движка нет');
  assert.equal(engineView.mode, 'absent', 'режим absent');
  assert.equal(engineView.mapFile, process.env.WF_ENGINE_ROOTS, 'карта прочитана из WF_ENGINE_ROOTS');
});

test('г: uniqueStrings убирает повторы и пустые', () => {
  assert.deepEqual(engine.uniqueStrings(['a', 'a', ' b ', '', null, 'b']), ['a', 'b']);
  assert.deepEqual(engine.uniqueStrings([]), []);
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('API ENGINE DOMAIN ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
