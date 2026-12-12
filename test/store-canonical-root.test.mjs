/**
 * 0458: склад проекта — канонический корень, без слияния чужих проектов.
 *
 * Один и тот же корень в любой форме обязан дать ОДИН storeDir: хвостовой
 * разделитель, `.`/`..`, лишние слэши, симлинк, регистр буквы диска. Слияние
 * со старым складом разрешено только тогда, когда его graph.json доказывает тот
 * же канонический корень; чужой склад остаётся байт-в-байт нетронутым (ни
 * копирования, ни `superseded-by`). Свой склад поглощается копированием данных,
 * память чтения объединяется, повторный вызов ничего не дублирует.
 *
 * Стенд полностью изолирован: HOME/USERPROFILE и DSH_PROJECT_GRAPH_STORE
 * подменены временными каталогами; настоящий ~/.dsh только читается для сверки
 * до/после и в нём не появляется каталогов стенда.
 *
 *   node test/store-canonical-root.test.mjs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/* До подмены: настоящий дом и снимок его склада — только для сверки после. */
const realHome = process.env.HOME || os.homedir();
const realStore = path.join(realHome, '.dsh', 'project-graph');
const realBefore = directoryNames(realStore);

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0458-home-'));
const tempStore = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0458-store-'));
const previousEnv = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  STORE: process.env.DSH_PROJECT_GRAPH_STORE,
};
process.env.HOME = tempHome;
process.env.USERPROFILE = tempHome;
process.env.DSH_PROJECT_GRAPH_STORE = tempStore;

const store = await import('../lib/store.js');
const { adoptStore, canonicalRoot, storeDir, storeName } = store;
const DEFAULT_BASE = path.join(tempHome, '.dsh', 'project-graph');
fs.mkdirSync(DEFAULT_BASE, { recursive: true });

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

/** Top-level names of a directory; a missing directory means "nothing". */
function directoryNames(dir) {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

/** Every file of a tree with its bytes hashed; directories are not entries. */
function snapshotTree(dir) {
  const rows = [];
  const walk = (current, relative) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      const key = relative ? relative + '/' + entry.name : entry.name;
      if (entry.isDirectory()) walk(full, key);
      else rows.push(key + ':' + hashOf(fs.readFileSync(full)));
    }
  };
  walk(dir, '');
  return rows;
}

function hashOf(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function sha1(value) {
  return crypto.createHash('sha1').update(value).digest('hex');
}

const usedNames = new Set();

/** A project root of its own; its basename is remembered for the isolation check. */
function project(name) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0458-root-'));
  const root = path.join(parent, name);
  fs.mkdirSync(root, { recursive: true });
  usedNames.add(name);
  return root;
}

/** A sibling store `<basename>-<8 hex>` in an explicit store base. */
function sibling(base, readable, seed) {
  const dir = path.join(base, readable + '-' + sha1(seed).slice(0, 8));
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 1) + '\n', 'utf8');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

/** Run body with the store override removed, as the default layout is tested. */
async function withoutStoreEnv(body) {
  const previous = process.env[store.STORE_ENV];
  delete process.env[store.STORE_ENV];
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env[store.STORE_ENV];
    else process.env[store.STORE_ENV] = previous;
  }
}

/* ------------------------------------------------------------------ forms */

await test('c1: четыре формы одного корня дают один storeDir', async () => {
  await withoutStoreEnv(async () => {
    const root = project('forms-app');
    const linkParent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0458-link-'));
    const link = path.join(linkParent, 'link-to-app');
    fs.symlinkSync(root, link, 'dir');
    const forms = [
      root,
      root + path.sep,
      path.join(root, '.', 'nested', '..'),
      link,
    ];
    const dirs = forms.map((value) => storeDir(value));
    assert.equal(new Set(dirs).size, 1, 'один корень — один склад, получено: ' + JSON.stringify(dirs));
    assert.equal(dirs[0], path.join(DEFAULT_BASE, storeName(root)), 'склад — default layout от канонического имени');
    assert.equal(path.basename(dirs[0]), path.basename(root) + '-' + sha1(canonicalRoot(root)).slice(0, 8));
    assert.equal(fs.existsSync(dirs[0]), false, 'резолвер только называет склад, но не создаёт его');
  });
});

await test('c1: канонизация снимает хвост, точки, лишние слэши и регистр диска', () => {
  const root = project('canon-app');
  const canonical = canonicalRoot(root);
  assert.equal(canonicalRoot(root + path.sep), canonical);
  assert.equal(canonicalRoot(root + path.sep + path.sep), canonical);
  assert.equal(canonicalRoot(path.join(root, '.', 'inner', '..')), canonical);
  assert.equal(canonicalRoot('C:\\Work\\App\\'), canonicalRoot('c:/Work/App'));
  assert.equal(canonicalRoot('c:/Work/App///'), canonicalRoot('c:/Work/App'));
  assert.equal(storeName('C:\\Work\\App\\'), storeName('c:/Work/App'));
  if (canonical !== path.parse(canonical).root) {
    assert.ok(!canonical.endsWith('/'), 'у канонического корня нет хвостового разделителя');
  }
});

/* ---------------------------------------------------------------- adoption */

await test('c1: склад с чужим graph.json-корнем не поглощается', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0458-base-'));
  const root = project('foreign-app');
  const other = project('foreign-other');
  const candidate = sibling(base, 'foreign-app', 'another-workspace');
  writeJson(path.join(candidate, 'graph.json'), { version: 1, nodes: [], edges: [], root: other });
  writeJson(path.join(candidate, 'exchange-seen.json'), { '/foreign': 'a'.repeat(64) });
  fs.writeFileSync(path.join(candidate, 'keep.txt'), 'keep me\n', 'utf8');
  const before = snapshotTree(candidate);

  const result = adoptStore(root, { base });

  assert.deepEqual(result.adopted, [], 'чужой склад не поглощён');
  assert.equal(fs.existsSync(path.join(candidate, 'superseded-by')), false, 'чужому складу не пишется superseded-by');
  assert.deepEqual(snapshotTree(candidate), before, 'чужой склад не изменился ни на байт');
  assert.equal(fs.existsSync(path.join(base, storeName(root))), false, 'целевой склад для чужого кандидата не создан');
});

await test('c1: свой склад поглощается: данные копируются, память union, superseded-by', async () => {
  const root = project('own-app');
  const target = path.join(DEFAULT_BASE, storeName(root));
  fs.mkdirSync(target, { recursive: true });
  writeJson(path.join(target, 'graph.json'), { version: 1, nodes: [{ id: 'coordinator' }], edges: [] });
  writeJson(path.join(target, 'exchange-seen.json'), { '/keep': 'c'.repeat(64) });

  const candidate = sibling(DEFAULT_BASE, 'own-app', 'old-form-of-root');
  writeJson(path.join(candidate, 'graph.json'), { version: 1, nodes: [{ id: 'old' }], edges: [], root });
  writeJson(path.join(candidate, 'links.json'), { version: 1, edges: [] });
  writeJson(path.join(candidate, 'exchange-seen.json'), {
    '/keep': 'd'.repeat(64),
    '/from-old': 'b'.repeat(64),
  });
  fs.writeFileSync(path.join(candidate, 'digest.json'), '{"version":1}\n', 'utf8');

  await withoutStoreEnv(async () => {
    assert.equal(storeDir(root), target, 'storeDir зовёт поглощение сам');
  });

  const memory = readJson(path.join(target, 'exchange-seen.json'));
  assert.deepEqual(Object.keys(memory).sort(), ['/from-old', '/keep'], 'память чтения — union');
  assert.equal(memory['/keep'], 'c'.repeat(64), 'своя отметка не перетёрта чужой формой');
  assert.equal(memory['/from-old'], 'b'.repeat(64), 'отметка старого склада перенесена');
  assert.deepEqual(readJson(path.join(target, 'links.json')), { version: 1, edges: [] }, 'данные скопированы');
  assert.equal(readJson(path.join(target, 'graph.json')).nodes[0].id, 'coordinator', 'канонический graph не затёрт');
  assert.equal(fs.existsSync(path.join(candidate, 'graph.json')), true, 'копирование, а не перенос');
  assert.equal(fs.readFileSync(path.join(candidate, 'superseded-by'), 'utf8').trim(), target, 'маркер называет канонический склад');
});

await test('c1: склад без root, но с читаемым graph.json не противоречит и поглощается', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0458-base-'));
  const root = project('silent-app');
  const candidate = sibling(base, 'silent-app', 'silent-form');
  writeJson(path.join(candidate, 'graph.json'), { version: 1, nodes: [], edges: [] });
  writeJson(path.join(candidate, 'exchange-seen.json'), { '/silent': 'e'.repeat(64) });

  const result = adoptStore(root, { base });

  assert.equal(result.adopted.length, 1, 'читаемый graph.json без противоречия — свой склад');
  const target = path.join(base, storeName(root));
  assert.equal(readJson(path.join(target, 'exchange-seen.json'))['/silent'], 'e'.repeat(64));
  assert.equal(fs.existsSync(path.join(candidate, 'superseded-by')), true);
});

await test('c1: склад без читаемого graph.json не трогаем', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0458-base-'));
  const root = project('broken-app');
  const broken = sibling(base, 'broken-app', 'broken-form');
  fs.writeFileSync(path.join(broken, 'graph.json'), '{ not json', 'utf8');
  writeJson(path.join(broken, 'exchange-seen.json'), { '/broken': 'f'.repeat(64) });
  const missing = sibling(base, 'broken-app', 'missing-form');
  writeJson(path.join(missing, 'exchange-seen.json'), { '/missing': 'f'.repeat(64) });
  const before = snapshotTree(base);

  const result = adoptStore(root, { base });

  assert.deepEqual(result.adopted, []);
  assert.deepEqual(snapshotTree(base), before, 'нечитаемые склады остались нетронутыми');
  assert.equal(fs.existsSync(path.join(base, storeName(root))), false);
});

await test('c1: повторный вызов не дублирует данные и не переписывает память', async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0458-base-'));
  const root = project('repeat-app');
  const candidate = sibling(base, 'repeat-app', 'first-form');
  writeJson(path.join(candidate, 'graph.json'), { version: 1, nodes: [], edges: [], root });
  writeJson(path.join(candidate, 'exchange-seen.json'), { '/one': '1'.repeat(64) });

  const first = adoptStore(root, { base });
  assert.equal(first.adopted.length, 1, 'первый вызов поглощает свой склад');
  const target = path.join(base, storeName(root));
  const memoryAfterFirst = fs.readFileSync(path.join(target, 'exchange-seen.json'), 'utf8');
  const treeAfterFirst = snapshotTree(base);

  const second = adoptStore(root, { base });

  assert.deepEqual(second.adopted, [], 'повторный вызов ничего не поглощает');
  assert.equal(fs.readFileSync(path.join(target, 'exchange-seen.json'), 'utf8'), memoryAfterFirst, 'память не переписана');
  assert.deepEqual(snapshotTree(base), treeAfterFirst, 'ни одного нового/изменённого файла');
});

/* --------------------------------------------------------------- isolation */

await test('c1: прогон не создал ничего в настоящем ~/.dsh', () => {
  assert.equal(os.homedir(), tempHome, 'дом процесса — временный каталог стенда');
  assert.equal(process.env.DSH_PROJECT_GRAPH_STORE, tempStore, 'склад проекта — временный каталог стенда');
  const realAfter = directoryNames(realStore);
  const created = realAfter.filter((name) => !realBefore.includes(name));
  const ours = created.filter((name) => [...usedNames].some((base) => name.startsWith(base + '-')));
  assert.deepEqual(ours, [], 'в настоящем складе не появилось каталогов стенда: ' + JSON.stringify(ours));
});

/* -------------------------------------------------------------------- итог */

if (previousEnv.HOME === undefined) delete process.env.HOME;
else process.env.HOME = previousEnv.HOME;
if (previousEnv.USERPROFILE === undefined) delete process.env.USERPROFILE;
else process.env.USERPROFILE = previousEnv.USERPROFILE;
if (previousEnv.STORE === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
else process.env.DSH_PROJECT_GRAPH_STORE = previousEnv.STORE;

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.error('STORE CANONICAL ROOT TEST FAIL: ' + passed + '/' + (passed + failures.length));
  process.exit(1);
}
console.log('STORE CANONICAL ROOT TEST OK: ' + passed + '/' + passed);
