/**
 * 0493: гигиена хранилищ — классификация, сухой план и консолидация.
 *
 * Живое хранилище не кандидат; дубль того же корня называется каноническим;
 * мёртвый тестовый каталог распознаётся по мёртвым ключам и возрасту; битый
 * graph.json — unknown. План не меняет диск; apply сливает union, сохраняет
 * numeric и переименовывает дубль вместо удаления.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { classifyStore, planHygiene, applyHygiene } from '../lib/store-hygiene.js';
import { storeName } from '../lib/store.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

const DAY = 24 * 60 * 60 * 1000;
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0493-'));
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');
const write = (dir, name, value) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), typeof value === 'string' ? value : JSON.stringify(value, null, 1));
};

function snapshot(dir) {
  const rows = {};
  const walk = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const file = path.join(current, entry.name);
      if (entry.isDirectory()) { rows[path.relative(dir, file) + '/'] = 'dir'; walk(file); }
      else rows[path.relative(dir, file)] = fs.readFileSync(file, 'utf8');
    }
  };
  walk(dir);
  return rows;
}

const liveRoot = fs.mkdtempSync(path.join(ROOT, 'live-'));
const canonical = path.join(ROOT, storeName(liveRoot));
write(canonical, 'graph.json', { version: 1, root: liveRoot });
write(canonical, 'exchange-seen.json', { [path.join(liveRoot, 'old.md')]: sha('old'), numeric: 123 });
write(canonical, 'exchange-pending-read.json', { version: 1, entries: [{ session: 's', letter: path.join(liveRoot, 'a.md') }] });

const duplicate = path.join(ROOT, 'old-name-' + path.basename(liveRoot));
write(duplicate, 'graph.json', { version: 1, root: liveRoot });
write(duplicate, 'exchange-seen.json', { [path.join(liveRoot, 'old.md')]: sha('different'), other: sha('other'), numeric: 999, legacy: 'x' });
write(duplicate, 'exchange-pending-read.json', { version: 1, entries: [{ session: 's', letter: path.join(liveRoot, 'a.md') }, { session: 's', letter: path.join(liveRoot, 'b.md') }] });

const dead = path.join(ROOT, 'dsh-graph-test-dead');
fs.mkdirSync(dead, { recursive: true });
write(dead, 'exchange-seen.json', { '/tmp/pg-0493-ghost.md': sha('ghost') });
const old = new Date(Date.now() - 30 * DAY);
fs.utimesSync(dead, old, old);

const unknown = path.join(ROOT, 'unknown');
write(unknown, 'graph.json', '{ broken');

test('0493: live, duplicate, dead, unknown', () => {
  assert.equal(classifyStore(canonical).kind, 'live');
  assert.equal(classifyStore(duplicate).kind, 'duplicate');
  const deadVerdict = classifyStore(dead, { now: Date.now(), olderThanMs: 7 * DAY });
  assert.equal(deadVerdict.kind, 'dead');
  assert.equal(classifyStore(unknown).kind, 'unknown');

  const plan = planHygiene({ storeRoot: ROOT, olderThanMs: 7 * DAY });
  assert.deepEqual(plan.dead.map((row) => row.dir), [dead]);
  assert.equal(plan.duplicates.length, 1);
  assert.equal(plan.duplicates[0].root, liveRoot);
  assert.equal(plan.duplicates[0].canonical, canonical);
  assert.deepEqual(plan.duplicates[0].others, [duplicate]);
  assert.equal(plan.totals.deadCount, 1);
  assert.ok(plan.totals.bytes > 0);
});

test('0493: два хранилища без graph с одним ящиком и общим префиксом — группа', () => {
  const boxRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0493-box-'));
  const box = path.join(boxRoot, 'threads', 'exchange');
  fs.mkdirSync(box, { recursive: true });
  const first = path.join(box, 'one.md');
  const second = path.join(box, 'two.md');
  const third = path.join(box, 'three.md');
  fs.writeFileSync(first, '1'); fs.writeFileSync(second, '2'); fs.writeFileSync(third, '3');
  const a = path.join(boxRoot, 'dsh-project-graph-aaaa1111');
  const b = path.join(boxRoot, 'dsh-project-graph-bbbb2222');
  write(a, 'exchange-seen.json', { [first]: sha('1'), [second]: sha('2'), [third]: sha('3') });
  write(b, 'exchange-seen.json', { [first]: sha('1') });
  const plan = planHygiene({ storeRoot: boxRoot, olderThanMs: 7 * DAY });
  assert.equal(plan.duplicates.length, 1, JSON.stringify(plan.duplicates));
  assert.deepEqual(plan.duplicates[0].others, [b]);
  assert.equal(path.basename(plan.duplicates[0].canonical), path.basename(a), 'канонический не с большим числом отметок');
  assert.equal(plan.duplicates[0].root, '');
  assert.equal(plan.duplicates[0].marks, 4);
  assert.deepEqual(plan.duplicates[0].boxes.map((boxDir) => path.resolve(boxDir)), [path.resolve(boxRoot)]);
});

test('0493: план не меняет диск', () => {
  const before = snapshot(ROOT);
  planHygiene({ storeRoot: ROOT, olderThanMs: 7 * DAY });
  assert.deepEqual(snapshot(ROOT), before);
});

test('0493: apply сливает union, сохраняет numeric и переименовывает дубль', () => {
  const result = applyHygiene({ storeRoot: ROOT, olderThanMs: 7 * DAY, date: '2099-01-01' });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(fs.existsSync(dead), false, 'мёртвый каталог не удалён');
  assert.equal(fs.existsSync(duplicate), false, 'дубль остался на старом месте');
  const renamed = duplicate + '.merged-2099-01-01';
  assert.equal(fs.existsSync(renamed), true, 'дубль не переименован');
  assert.equal(fs.existsSync(path.join(renamed, 'graph.json')), true, 'содержимое дубля потеряно');

  const seen = JSON.parse(fs.readFileSync(path.join(canonical, 'exchange-seen.json'), 'utf8'));
  assert.equal(seen[path.join(liveRoot, 'old.md')], sha('old'), 'union sha256 не сохранил канонический');
  assert.equal(seen.numeric, 123, 'numeric отметка канонического затёрта');
  assert.equal(seen.other, sha('other'), 'новая sha256-отметка не слита');
  assert.equal(seen.legacy, 'x', 'legacy-запись не слита');

  const pending = JSON.parse(fs.readFileSync(path.join(canonical, 'exchange-pending-read.json'), 'utf8'));
  assert.equal(pending.entries.length, 2, 'pending-read не объединён по session+letter');
  assert.ok(pending.entries.some((row) => row.letter === path.join(liveRoot, 'b.md')));
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('STORE HYGIENE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('STORE HYGIENE TEST OK: ' + passed + '/' + passed);
