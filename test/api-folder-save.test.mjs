/**
 * 0615: сохранение папки вынесено из lib/api.js в lib/api/folder-save.js. Тест
 * держит: (а) модуль импортируется, saveFolder — функция, api.saveFolder — тот
 * же объект; (б) api.js ≤ 1790, модуль ≤ 700; (в) в api.js нет тела saveFolder,
 * есть импорт и регистрация помощников; (г) поведение на временном каталоге —
 * папка создаётся через saveFolder и видна в структуре. Живое хранилище ~/.dsh
 * не трогается: DSH_PROJECT_GRAPH_STORE указывает на tmp. Провал — exit 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = fileURLToPath(new URL('..', import.meta.url));
const API_FILE = path.join(REPO, 'lib', 'api.js');
const MODULE_FILE = path.join(REPO, 'lib', 'api', 'folder-save.js');
const lineCount = (file) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').length;

/* Хранилище — временное; переменная ставится до загрузки lib/api.js. */
const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0615-store-'));
const previousStore = process.env.DSH_PROJECT_GRAPH_STORE;
process.env.DSH_PROJECT_GRAPH_STORE = store;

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

const api = await import('../lib/api.js');
const save = await import('../lib/api/folder-save.js');

await test('а: модуль отдаёт saveFolder и регистрацию, api.saveFolder — тот же объект', () => {
  assert.equal(typeof save.saveFolder, 'function', 'saveFolder модуля');
  assert.equal(typeof save.setFolderSaveDeps, 'function', 'setFolderSaveDeps модуля');
  assert.equal(typeof api.saveFolder, 'function', 'api.saveFolder');
  assert.equal(api.saveFolder, save.saveFolder, 'публичный экспорт — тот же объект функции');
});

await test('б: размеры — api.js ≤ 1790 строк, модуль ≤ 700', () => {
  const apiLines = lineCount(API_FILE);
  const moduleLines = lineCount(MODULE_FILE);
  assert.ok(apiLines <= 1790, 'lib/api.js: ' + apiLines + ' строк (потолок 1790)');
  assert.ok(moduleLines <= 700, 'модуль папки: ' + moduleLines + ' строк (потолок 700)');
});

await test('в: в api.js нет тела saveFolder, есть импорт и регистрация', () => {
  const source = fs.readFileSync(API_FILE, 'utf8');
  assert.doesNotMatch(source, /function\s+saveFolder\s*\(/u, 'api.js не содержит тела saveFolder');
  assert.match(source, /from '\.\/api\/folder-save\.js'/u, 'модуль импортируется в api.js');
  assert.match(source, /setFolderSaveDeps\(\{/u, 'регистрация исполнена');
});

/* Проект для поведения: структура в репозитории проекта, узлы — из api.test. */
function folderProject() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0615-folder-'));
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1,
    models: { work: { provider: 'opencode', model: 'deepseek-v4.1-flash' } },
    nodes: [
      { id: 'coordinator', role: 'координатор', model: 'work' },
      { id: 'worker', role: 'исполнитель', model: 'work' },
    ],
    edges: [{ from: 'coordinator', to: 'worker', kind: 'delegate' }],
    folders: [],
  }, null, 2));
  return root;
}

await test('г: saveFolder создаёт папку, и она видна в структуре', () => {
  const root = folderProject();
  const sibling = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0615-ws-'));
  try {
    const runtime = api.createGraphRuntime({
      roots: [root],
      participants: { structure: root, workflow: sibling, school: path.join(sibling, 'school') },
      me: 'structure',
    });
    const result = api.saveFolder(runtime, root, 'add', {
      folder: {
        id: 'folder-1',
        box: { path: 'coordination', root: 'workspace' },
        exchange: { contract: 'contract.md' },
        participants: ['structure', 'workflow'],
        orchestrator: 'coordinator',
      },
    });
    assert.equal(result.status, 200, 'папка создана: ' + JSON.stringify(result));
    assert.equal(result.folder.id, 'folder-1', 'id папки');
    assert.equal(result.contract.rev, 1, 'контракт Rev 1');

    const payload = api.readGraph(runtime, root);
    const folders = payload.graph && Array.isArray(payload.graph.folders) ? payload.graph.folders : [];
    const folder = folders.find((item) => item && item.id === 'folder-1');
    assert.ok(folder, 'папка видна в структуре: ' + JSON.stringify(folders));
    assert.deepEqual(folder.participants, ['structure', 'workflow'], 'участники сохранены');
    assert.equal(folder.orchestrator, 'coordinator', 'orchestrator сохранён');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(sibling, { recursive: true, force: true });
  }
});

fs.rmSync(store, { recursive: true, force: true });
if (previousStore === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
else process.env.DSH_PROJECT_GRAPH_STORE = previousStore;

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('API FOLDER SAVE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
