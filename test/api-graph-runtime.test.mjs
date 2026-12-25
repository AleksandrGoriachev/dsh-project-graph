/*
 * 0607: создание рантайма вынесено из lib/api.js в lib/api/graph-runtime.js.
 * (а) тот же объект createGraphRuntime; (б) api.js ≤ 6010, модуль ≤ 180; (в) тел
 * перенесённых функций в api.js нет; (г) поля рантайма прежние.
 * 0759: проверка изоляции 0554 не зависит от PG_RUNS_DIR, которую драйвер
 * наборов (tools/test.mjs) выставляет каждому набору; на время сценария
 * переменная убирается и восстанавливается в finally.
 * Хранилище — временный DSH_PROJECT_GRAPH_STORE, живой ~/.dsh не трогается.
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

/* Хранилище — временный каталог: живой ~/.dsh не читается и не пишется. */
const created = [];
const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0607-store-'));
created.push(store);
process.env.DSH_PROJECT_GRAPH_STORE = store;
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

const api = await import('../lib/api.js');
const rt = await import('../lib/api/graph-runtime.js');
const API_FILE = fileURLToPath(new URL('../lib/api.js', import.meta.url));
const MODULE_FILE = fileURLToPath(new URL('../lib/api/graph-runtime.js', import.meta.url));
const lineCount = (file) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').length;
/* Что вынесено (задание 0607): тел этих функций в api.js не остаётся. */
const MOVED = ['readRuntimeService', 'reasonOf', 'createGraphRuntime'];
const tempDir = (prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
};
/** 0759: убрать/подменить PG_RUNS_DIR на время проверки и вернуть окружение. */
function withRunsDirEnv(value, body) {
  const previous = process.env.PG_RUNS_DIR;
  if (value === undefined) delete process.env.PG_RUNS_DIR;
  else process.env.PG_RUNS_DIR = value;
  try {
    return body();
  } finally {
    if (previous === undefined) delete process.env.PG_RUNS_DIR;
    else process.env.PG_RUNS_DIR = previous;
  }
}
await test('а: модуль импортируется, createGraphRuntime — тот же объект', () => {
  assert.equal(typeof rt.createGraphRuntime, 'function', 'экспорт модуля');
  assert.equal(typeof api.createGraphRuntime, 'function', 'экспорт api.js');
  assert.equal(api.createGraphRuntime, rt.createGraphRuntime, 'createGraphRuntime не переупакован');
  assert.equal(api.PLUGIN_VERSION, rt.PLUGIN_VERSION, 'версия плагина одна');
});
await test('б: lib/api.js ≤ 6010 строк, lib/api/graph-runtime.js ≤ 180', () => {
  const apiLines = lineCount(API_FILE);
  const moduleLines = lineCount(MODULE_FILE);
  assert.ok(apiLines <= 6010, 'lib/api.js: ' + apiLines + ' строк (потолок 6010)');
  assert.ok(moduleLines <= 180, 'lib/api/graph-runtime.js: ' + moduleLines + ' строк (потолок 180)');
});
await test('в: в lib/api.js нет тел перенесённых функций', () => {
  const source = fs.readFileSync(API_FILE, 'utf8');
  for (const name of MOVED) {
    assert.doesNotMatch(source, new RegExp('function ' + name + '\\s*\\(', 'u'), 'api.js не содержит тела ' + name);
  }
  for (const marker of [
    'Read a lazily provided service', 'Текст причины отказа службы',
    'Where the run store persists', 'workflowInstallSpec: !Object.hasOwn',
    'Build the static runtime of the plugin',
  ]) {
    assert.equal(source.includes(marker), false, 'api.js не содержит «' + marker + '»');
  }
});

/* ---------- (г) поведение: рантайм собирается из временного конфига ---------- */

await test('г: корни, папка структуры и каталог запусков — как прежде', () => {
  const root = tempDir('pg-0607-root-');
  const runsDir = path.join(root, 'runs');
  const runtime = api.createGraphRuntime({
    roots: [root, root + path.sep, 'relative/path'], structureDir: 'structure/', runsDir,
  });
  assert.deepEqual(runtime.roots, [path.resolve(root)], 'дубль со слэшем схлопнут, относительный пропущен');
  assert.equal(runtime.structureDir, 'structure', 'слэш на конце папки структуры снят');
  assert.equal(runtime.runsDir, path.resolve(runsDir), 'явный каталог запусков разрешён');
  assert.equal(runtime.defaultRoot, path.resolve(root), 'первый корень — корень по умолчанию');
  assert.deepEqual(runtime.plugin, { name: 'dsh-project-graph', version: api.PLUGIN_VERSION, graphVersion: 1 });
});
await test('г: временный корень изолирует запуски, регистрация исполнена', () => withRunsDirEnv(undefined, () => {
  const root = tempDir('pg-0607-temp-');
  const runtime = api.createGraphRuntime({ roots: [root] });
  assert.equal(runtime.runsDir, path.join(path.resolve(root), 'pg-runs-isolated'), '0554: временные корни изолированы');
  assert.equal(runtime.workflowInstallSpec, api.DEFAULT_WORKFLOW_INSTALL_SPEC, 'адрес выпуска из api.js');
  assert.equal(runtime.providerName, 'spawn');
  assert.deepEqual(runtime.allowedRoots(), [path.resolve(root)], 'allowedRoots отдаёт разрешённые корни');
}));
await test('г: второй аргумент — зависимости, а не профиль', () => {
  const root = tempDir('pg-0607-opt-');
  const llm = () => null;
  const runtime = api.createGraphRuntime(
    { roots: [root], participants: { structure: root } },
    { participants: { team: root }, getLlm: llm, providerName: 'child' },
  );
  assert.deepEqual(runtime.participants, { structure: root }, 'участники остаются из профиля');
  assert.deepEqual(runtime.warningParticipants, { team: root }, 'карта предупреждений живёт отдельно');
  assert.equal(runtime.getLlm, llm, 'служба llm подключена');
  assert.equal(runtime.providerName, 'child', 'имя провайдера из зависимостей');
});
await test('г: readRuntimeService и reasonOf ведут себя как прежде', () => {
  assert.equal(rt.readRuntimeService({ getX: () => 7 }, 'getX'), 7);
  assert.equal(rt.readRuntimeService({ getX() { throw new Error('нет области'); } }, 'getX'), null);
  assert.equal(rt.readRuntimeService({}, 'getX'), null);
  assert.equal(rt.reasonOf(new Error('сломалось')), 'сломалось');
  assert.equal(rt.reasonOf('текст'), 'текст');
});
const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('API GRAPH RUNTIME ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
