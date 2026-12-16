/*
 * 0605: рут, пины и помощники запроса вынесены из lib/api.js в lib/api/runtime.js.
 * (а) те же объекты экспортов; (б) api.js ≤ 6150, модуль ≤ 400; (в) в api.js нет
 * тел перенесённых функций; (г) normalizeRoots и readJsonBody ведут себя как
 * прежде. Живой ~/.dsh не трогается: хранилище подменено временным каталогом.
 */
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

/* Хранилище — временный каталог: живой ~/.dsh не читается и не пишется. */
const created = [];
const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0605-store-'));
created.push(store);
process.env.DSH_PROJECT_GRAPH_STORE = store;
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

const api = await import('../lib/api.js');
const runtime = await import('../lib/api/runtime.js');

const API_FILE = fileURLToPath(new URL('../lib/api.js', import.meta.url));
const RUNTIME_FILE = fileURLToPath(new URL('../lib/api/runtime.js', import.meta.url));
const lineCount = (file) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').length;

/* Что вынесено (задание 0605): тел этих функций в api.js не остаётся. */
const MOVED = [
  'defaultPinsFile', 'readSessionPins', 'readLiveAgentRows', 'readJsonBody', 'remedyFor', 'withRemedy',
  'readPluginVersion', 'samePath', 'rootMismatch', 'rootMismatchAnswer', 'pathInsideRoot', 'normalizeRoots',
  'rootsFromRegistry', 'workspaceRegistry',
];

await test('а: модуль импортируется, вынесенные экспорты — функции', () => {
  for (const name of MOVED) assert.equal(typeof runtime[name], 'function', 'экспорт модуля ' + name);
});

await test('а: api.js отдаёт те же объекты, что модуль', () => {
  assert.equal(typeof api.remedyFor, 'function', 'api.remedyFor');
  assert.equal(typeof api.workspaceRegistry, 'function', 'api.workspaceRegistry');
  assert.equal(api.remedyFor, runtime.remedyFor, 'remedyFor не переупакован');
  assert.equal(api.workspaceRegistry, runtime.workspaceRegistry, 'workspaceRegistry не переупакован');
  assert.equal(typeof api.createGraphRuntime, 'function', 'createGraphRuntime остался в api.js');
});

await test('б: lib/api.js ≤ 6150 строк, lib/api/runtime.js ≤ 400', () => {
  const apiLines = lineCount(API_FILE);
  const runtimeLines = lineCount(RUNTIME_FILE);
  assert.ok(apiLines <= 6150, 'lib/api.js: ' + apiLines + ' строк (потолок 6150)');
  assert.ok(runtimeLines <= 400, 'lib/api/runtime.js: ' + runtimeLines + ' строк (потолок 400)');
});

await test('в: в lib/api.js нет тел перенесённых функций', () => {
  const source = fs.readFileSync(API_FILE, 'utf8');
  for (const name of MOVED) {
    assert.doesNotMatch(source, new RegExp('function ' + name + '\\s*\\(', 'u'), 'api.js не содержит тела ' + name);
  }
  for (const marker of [
    'session-pins.json', 'файл пинов не прочитан', 'тело запроса больше ', 'служба не умеет list()/roots()',
    'Исправьте файл structure/*.json и нажмите «Обновить».',
  ]) {
    assert.equal(source.includes(marker), false, 'api.js не содержит «' + marker + '»');
  }
});

/* ---------- (г) поведение перенесённых помощников ---------- */

await test('г: normalizeRoots разворачивает корни и отбрасывает относительные', () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0605-roots-'));
  const nested = path.join(base, 'nested');
  fs.mkdirSync(nested);
  created.push(base);
  const roots = runtime.normalizeRoots({ roots: [base, base + path.sep, 'relative/path'], root: nested });
  assert.deepEqual(roots, [path.resolve(base), path.resolve(nested)], 'дубль со слэшем схлопнут, относительный пропущен');
});

await test('г: readJsonBody собирает тело запроса из кусков', async () => {
  const req = new EventEmitter();
  const pending = runtime.readJsonBody(req);
  req.emit('data', Buffer.from('{"a":'));
  req.emit('data', '1}');
  req.emit('end');
  assert.equal(await pending, '{"a":1}');
});

await test('г: readJsonBody отказывает телу сверх лимита', async () => {
  const req = new EventEmitter();
  const pending = runtime.readJsonBody(req, 4);
  req.emit('data', Buffer.from('12345'));
  await assert.rejects(pending, (error) => error.status === 413);
});

await test('г: workspaceRegistry собирает метки участников и корней', () => {
  const base = path.join(os.tmpdir(), 'pg-0605-ws');
  const rows = api.workspaceRegistry({ participants: { split: base }, roots: [base, path.join(os.tmpdir(), 'pg-0605-other')] });
  assert.deepEqual(rows.map((row) => row.label), ['split', 'pg-0605-other']);
});

await test('г: remedyFor берёт рецепт из таблицы, зарегистрированной api.js', () => {
  assert.equal(api.remedyFor('invalid-json'), runtime.remedyFor('invalid-json'));
  assert.match(api.remedyFor('invalid-json'), /исправьте JSON/u);
  assert.match(api.remedyFor('код-которого-нет'), /structure\/\*\.json/u);
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('API RUNTIME DOMAIN ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
