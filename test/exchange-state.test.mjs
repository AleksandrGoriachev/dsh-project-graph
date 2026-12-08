/**
 * 0487: единое прочтение обмена — union соседних хранилищ.
 *
 * Прочитано = sha256-отметка хотя бы в одном хранилище этого ящика. Числовая
 * отметка доставки не прочтение. Временный корень не смотрит чужой ящик.
 * Битые файлы — пустой Set без исключения.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  normalizeBox, readOwnSeenRows, readSeenUnion, siblingStores, storesWatchingBox, shouldWatchBox,
} from '../lib/exchange-state.js';
import { markExchangeSeen, scanExchange } from '../lib/obligations.js';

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

const created = [];
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

function store(parent, name, rows) {
  const dir = path.join(parent, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'exchange-seen.json'),
    typeof rows === 'string' ? rows : JSON.stringify(rows, null, 1) + '\n');
  return dir;
}

/* ------------------------------------------------------------------ */

await test('0487: union двух хранилищ видит письмо прочитанным', () => {
  const parent = tempDir('pg-0487-stores-');
  const box = path.join(parent, 'coordination', 'threads', 'exchange');
  fs.mkdirSync(box, { recursive: true });
  const letter54 = path.join(box, 'workflow--54.md');
  const letter55 = path.join(box, 'workflow--55.md');
  fs.writeFileSync(letter54, '54\n');
  fs.writeFileSync(letter55, '55\n');
  store(parent, 'store-a', { [letter54]: sha('54') });
  store(parent, 'store-b', { [letter55]: sha('55') });

  const union = readSeenUnion({ storeRoot: parent, box });
  assert.deepEqual([...union].sort(), [path.resolve(letter54), path.resolve(letter55)].sort());
  assert.equal(normalizeBox(box), path.resolve(box));
  const dirs = siblingStores(path.join(parent, 'store-a'));
  assert.deepEqual(dirs.map((dir) => path.basename(dir)).sort(), ['store-a', 'store-b']);
});

await test('0487: числовая доставка не считается прочтением', () => {
  const parent = tempDir('pg-0487-delivery-');
  const box = path.join(parent, 'box');
  fs.mkdirSync(box, { recursive: true });
  const letter = path.join(box, 'workflow--54.md');
  fs.writeFileSync(letter, '54\n');
  store(parent, 'store-a', { [letter]: 1234567890 });
  store(parent, 'store-b', { [letter]: 'delivered' });

  const union = readSeenUnion({ storeRoot: parent, box });
  assert.equal(union.size, 0, 'доставка попала в прочтение');
});

await test('0487: storesWatchingBox — только хранилища с отметками этого ящика', () => {
  const parent = tempDir('pg-0487-watch-');
  const box = path.join(parent, 'box');
  fs.mkdirSync(box, { recursive: true });
  const own = path.join(box, 'own.md');
  const foreign = path.join(parent, 'other-box', 'foreign.md');
  fs.mkdirSync(path.dirname(foreign), { recursive: true });
  fs.writeFileSync(own, 'own\n');
  fs.writeFileSync(foreign, 'foreign\n');
  const a = store(parent, 'store-a', { [own]: sha('own') });
  store(parent, 'store-b', { [foreign]: sha('foreign') });
  const rows = storesWatchingBox({ storeRoot: parent, box });
  assert.deepEqual(rows.map((row) => row.dir), [a]);
  assert.equal(rows[0].markers, 1);
});

await test('0487: временный корень не смотрит чужой ящик, свой — смотрит', () => {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0487-temp-'));
  created.push(temp);
  assert.equal(shouldWatchBox({ root: temp, box: path.join(temp, 'box') }), true);
  /* Штатный sibling внутри родителя корня — разрешён (общая папка соседей). */
  assert.equal(shouldWatchBox({ root: temp, box: path.join(path.dirname(temp), 'sibling-box') }), true);
  assert.equal(shouldWatchBox({ root: temp, box: '/var/tmp/other-box' }), false);
  assert.equal(shouldWatchBox({ root: '/opt/pg-project', box: '/srv/pg-shared' }), true);
});

await test('0487: markExchangeSeen сохраняет numeric/legacy своего файла и не копирует чужой union', () => {
  const root = tempDir('pg-0487-mark-');
  const box = path.join(root, 'box');
  fs.mkdirSync(box, { recursive: true });
  const ownLetter = path.join(box, 'own.md');
  const deliveredLetter = path.join(box, 'delivered.md');
  const siblingLetter = path.join(box, 'sibling.md');
  fs.writeFileSync(ownLetter, 'own\n');
  fs.writeFileSync(deliveredLetter, 'delivered\n');
  fs.writeFileSync(siblingLetter, 'sibling\n');
  const parent = tempDir('pg-0487-stores-');
  const store = path.join(parent, 'store-a');
  const siblingStore = path.join(parent, 'store-b');
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(siblingStore, { recursive: true });
  fs.writeFileSync(path.join(store, 'exchange-seen.json'), JSON.stringify({
    [deliveredLetter]: 690, legacy: 'x',
  }, null, 1));
  fs.writeFileSync(path.join(siblingStore, 'exchange-seen.json'), JSON.stringify({
    [siblingLetter]: sha('sibling'),
  }, null, 1));
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    const marked = markExchangeSeen({ root, paths: [ownLetter] });
    assert.equal(marked.marked, 1, JSON.stringify(marked));
    assert.equal(marked.written, true, JSON.stringify(marked));
    const own = readOwnSeenRows(store);
    assert.equal(own[ownLetter], sha('own\n'));
    assert.equal(own.legacy, 'x', 'legacy-запись стёрта');
    assert.equal(own[deliveredLetter], 690, 'числовая отметка доставки стёрта');
    assert.equal(own[siblingLetter], undefined, 'чужой union скопирован в своё хранилище');
    const raw = JSON.parse(fs.readFileSync(path.join(store, 'exchange-seen.json'), 'utf8'));
    assert.equal(raw[ownLetter], sha('own\n'));
    assert.equal(raw.legacy, 'x');
    assert.equal(raw[deliveredLetter], 690);
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
  /* Union по-прежнему видит чужую sha256-отметку. */
  const union = readSeenUnion({ storeRoot: store, box });
  assert.equal(union.has(path.resolve(siblingLetter)), true);
});

await test('0487: явный скан видит общий ящик рядом с временным корнем', () => {
  const root = tempDir('pg-0487-guard-');
  const other = tempDir('pg-0487-other-');
  const outside = path.join(path.dirname(root), 'coordination');
  fs.mkdirSync(path.join(outside, 'threads', 'exchange'), { recursive: true });
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  const graph = {
    version: 1,
    nodes: [{ id: 'coordinator', role: 'координатор', provider: 'probe', model: 'probe-1' }],
    edges: [],
    folders: [{
      id: 'folder-1',
      box: { path: 'coordination', root: 'shared' },
      participants: ['structure', 'workflow'],
      paths: { structure: root, workflow: other },
      me: 'structure',
    }],
  };
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify(graph, null, 2));
  fs.writeFileSync(path.join(outside, 'threads', 'exchange', '01.md'),
    'Format: dsh-exchange/1\nFrom: workflow\nTo: structure\nDate: 2026-12-03T22:00:00+03:00\n'
    + 'Thread: exchange\nStatus: report\nSubject: общее\n\nтекст\n');
  const scan = scanExchange({ root });
  assert.equal(scan.error, undefined, JSON.stringify(scan.error));
  assert.equal(scan.boxes.length, 1);
  assert.equal(path.resolve(scan.boxes[0].path), path.resolve(outside));
  assert.equal(scan.unread.length, 1, 'явный скан не увидел общее письмо');
});

await test('0487: битые файлы — пустой Set без исключения', () => {
  const parent = tempDir('pg-0487-broken-');
  const box = path.join(parent, 'box');
  fs.mkdirSync(box, { recursive: true });
  store(parent, 'store-broken', '{ not json');
  store(parent, 'runs', {});
  assert.equal(readSeenUnion({ storeRoot: parent, box }).size, 0);
  assert.deepEqual(storesWatchingBox({ storeRoot: parent, box }), []);
  const dirs = siblingStores(parent);
  assert.equal(dirs.length, 1);
  assert.deepEqual(dirs.map((dir) => path.basename(dir)), ['store-broken']);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('ИТОГ: ' + passed + '/' + (passed + failures.length) + ' проверок, провалов ' + failures.length);
  process.exit(1);
}
console.log('ИТОГ: ' + passed + '/' + passed + ' проверок пройдено');
