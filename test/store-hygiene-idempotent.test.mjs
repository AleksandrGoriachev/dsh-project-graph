/**
 * 0495: архивные имена и идемпотентность консолидации.
 *
 * Коллизия разрешается суффиксом -2/-3, а не перезаписью. Каталог
 * <имя>.merged-YYYY-MM-DD и ...-N — archived, не кандидат. Повторный apply
 * ничего не переименовывает и не удаляет.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyHygiene, archivedName, classifyStore, planHygiene } from '../lib/store-hygiene.js';
import { storeName } from '../lib/store.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

const DAY = 24 * 60 * 60 * 1000;
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex');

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

function writeJson(dir, name, value) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, name), JSON.stringify(value, null, 1) + '\n');
}

function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0495-'));
  const live = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0495-live-'));
  const canonical = path.join(base, storeName(live));
  writeJson(canonical, 'graph.json', { version: 1, root: live });
  writeJson(canonical, 'exchange-seen.json', { '/tmp/old.md': sha('old'), numeric: 7 });
  const duplicate = path.join(base, 'old-name-' + path.basename(live));
  writeJson(duplicate, 'graph.json', { version: 1, root: live });
  writeJson(duplicate, 'exchange-seen.json', { '/tmp/new.md': sha('new') });
  const dead = path.join(base, 'dsh-graph-dead');
  fs.mkdirSync(dead, { recursive: true });
  writeJson(dead, 'exchange-seen.json', { '/tmp/ghost.md': sha('ghost') });
  const old = new Date(Date.now() - 30 * DAY);
  fs.utimesSync(dead, old, old);
  return { base, canonical, duplicate, dead };
}

test('0495: архивное имя берёт первый свободный суффикс', () => {
  const date = '2026-12-04';
  const first = archivedName('dup', date, new Set());
  assert.equal(first, 'dup.merged-2026-12-04');
  assert.equal(archivedName('dup', date, new Set([first])), 'dup.merged-2026-12-04-2');
  assert.equal(archivedName('dup', date, new Set([first, first + '-2'])), 'dup.merged-2026-12-04-3');
  assert.equal(archivedName('dup', date, (name) => name === first), 'dup.merged-2026-12-04-2');
});

test('0495: archived не кандидат и не dead/duplicate', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0495-archive-'));
  assert.equal(classifyStore(dir + '.merged-2026-12-04').kind, 'archived');
  assert.equal(classifyStore(dir + '.merged-2026-12-04-2').kind, 'archived');
  const archive = dir + '.merged-2026-12-04';
  fs.mkdirSync(archive, { recursive: true });
  writeJson(archive, 'exchange-seen.json', { '/tmp/ghost.md': sha('x') });
  const plan = planHygiene({ storeRoot: path.dirname(dir), olderThanMs: 7 * DAY });
  assert.equal(plan.dead.some((row) => row.dir === archive), false);
  assert.equal(plan.duplicates.some((row) => row.others.includes(archive)), false);
});

test('0495: коллизия имени разрешается суффиксом -3', () => {
  const { base, duplicate } = fixture();
  const date = '2099-01-01';
  fs.mkdirSync(duplicate + '.merged-' + date, { recursive: true });
  fs.mkdirSync(duplicate + '.merged-' + date + '-2', { recursive: true });
  const result = applyHygiene({ storeRoot: base, olderThanMs: 7 * DAY, date });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.renamed.length, 1);
  assert.equal(path.basename(result.renamed[0].to), path.basename(duplicate) + '.merged-' + date + '-3');
  assert.equal(result.renamed[0].suffix, 3);
});

test('0495: повторный apply — no-op без изменений на диске', () => {
  const { base, duplicate } = fixture();
  const date = '2099-01-01';
  const first = applyHygiene({ storeRoot: base, olderThanMs: 7 * DAY, date });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.renamed.length, 1);
  assert.equal(fs.existsSync(duplicate), false);
  const afterFirst = snapshot(base);
  const second = applyHygiene({ storeRoot: base, olderThanMs: 7 * DAY, date });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(second.renamed.length, 0, 'повтор переименовал');
  assert.equal(second.deleted.length, 0, 'повтор удалил');
  assert.deepEqual(snapshot(base), afterFirst, 'повтор изменил диск');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('STORE HYGIENE IDEMPOTENT TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('STORE HYGIENE IDEMPOTENT TEST OK: ' + passed + '/' + passed);
