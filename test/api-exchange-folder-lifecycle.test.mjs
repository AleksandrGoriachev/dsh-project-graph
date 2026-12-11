/**
 * 0614: отключение и подготовка папки вынесены из lib/api.js в
 * lib/api/exchange-folder-lifecycle.js. Тест держит: (а) импорт, функции и
 * регистрацию deps; (б) api.js ≤ 2400, модуль ≤ 450; (в) в api.js нет тел
 * перенесённых функций; (г) нормализацию папки и причину отказа записи.
 * Провал даёт exit 1; работает и под node --test.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import '../lib/api.js';
import * as lifecycle from '../lib/api/exchange-folder-lifecycle.js';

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
const MODULE_FILE = fileURLToPath(new URL('../lib/api/exchange-folder-lifecycle.js', import.meta.url));
const lineCount = (file) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').length;
/* Имена, тела которых перенесены. В api.js их объявлений быть не должно. */
const MOVED = (
  'declineFolder normalizeFolderInput inheritFolderExchange folderWriteProblem '
  + 'materializeFolderOrchestrator'
).split(' ');

test('а: модуль импортируется и отдаёт функции', () => {
  for (const name of MOVED.concat(['setFolderLifecycleDeps'])) {
    assert.equal(typeof lifecycle[name], 'function', 'экспорт ' + name);
  }
});

test('б: lib/api.js ≤ 2400 строк, модуль ≤ 450', () => {
  const apiLines = lineCount(API_FILE);
  const moduleLines = lineCount(MODULE_FILE);
  assert.ok(apiLines <= 2400, 'lib/api.js: ' + apiLines + ' строк (потолок 2400)');
  assert.ok(moduleLines <= 450, 'модуль папки: ' + moduleLines + ' строк (потолок 450)');
});

test('в: в lib/api.js нет тел перенесённых функций', () => {
  const source = fs.readFileSync(API_FILE, 'utf8');
  for (const name of MOVED) {
    const declaration = new RegExp('function\\s+' + name + '\\s*\\(', 'u');
    assert.doesNotMatch(source, declaration, 'api.js не содержит тела ' + name);
  }
  assert.match(source, /from '\.\/api\/exchange-folder-lifecycle\.js'/u, 'модуль импортируется в api.js');
  assert.match(source, /setFolderLifecycleDeps\(\{/u, 'регистрация исполнена');
});

test('г: normalizeFolderInput отдаёт нормализованные поля', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0614-norm-'));
  try {
    const alpha = path.join(root, 'alpha');
    const beta = path.join(root, 'beta');
    const runtime = { structureDir: 'structure', participants: { alpha, beta } };
    const payload = { graph: { nodes: [{ id: 'coordinator', role: 'coordinator' }] } };
    const raw = {
      id: ' folder-2 ',
      box: ' coordination ',
      exchange: { threads: [' critic-report '], contract: ' contract.md ' },
      participants: [' alpha '],
      orchestrator: ' coordinator ',
      brief: ' договор ',
    };
    const result = lifecycle.normalizeFolderInput(runtime, root, payload, raw);
    assert.ok(result && result.folder, 'папка нормализована: ' + JSON.stringify(result));
    const { folder } = result;
    assert.equal(folder.id, 'folder-2', 'id обрезан');
    assert.deepEqual(folder.box, { path: 'coordination', root: 'shared' }, 'box из строки — path/root');
    assert.deepEqual(folder.exchange, { threads: ['critic-report'], contract: 'contract.md' }, 'exchange обрезан');
    assert.deepEqual(folder.participants, ['alpha'], 'участники — метки реестра');
    assert.equal(folder.orchestrator, 'coordinator', 'orchestrator обрезан');
    assert.equal(folder.brief, 'договор', 'brief обрезан');
    assert.equal(folder.paths.alpha, path.resolve(alpha), 'путь участника из реестра');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('г: folderWriteProblem на временном каталоге называет причину отказа', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0614-write-'));
  try {
    const problem = lifecycle.folderWriteProblem({ structureDir: 'structure' }, root, 'structure/graph.json', '{ не json');
    assert.ok(problem, 'битая запись не проходит');
    assert.equal(problem.status, 409, 'код отказа');
    assert.match(problem.error, /недействительна/u, 'причина названа: ' + problem.error);
    assert.ok(problem.fix, 'есть рецепт');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('API FOLDER LIFECYCLE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
