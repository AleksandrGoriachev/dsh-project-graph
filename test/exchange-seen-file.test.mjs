/**
 * 0506: файловый слой памяти вручения после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  MIGRATION_MARKER_NAME, readDeliveredMemory, readSeenMemory, seenPath, writeMigrationMarker, writeSeenMemory,
} from '../lib/exchange-seen-file.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('0506: readSeenMemory на отсутствующем и битом файле — пустая карта', () => {
  const dir = tempDir('pg-0506-seen-');
  assert.equal(readSeenMemory(path.join(dir, 'missing.json')).size, 0);
  const broken = path.join(dir, 'broken.json');
  fs.writeFileSync(broken, '{не json');
  assert.equal(readSeenMemory(broken).size, 0);
});

test('0506: запись сохраняет значения как есть, чтение берёт только числовые', () => {
  const dir = tempDir('pg-0506-write-');
  const file = path.join(dir, 'exchange-watch-seen.json');
  writeSeenMemory(new Map([['a', 1], ['b', 2], ['bad', 'нет']]), file);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(raw, { a: 1, b: 2, bad: 'нет' }, 'запись не фильтрует и не приводит типы');
  const back = readSeenMemory(file);
  assert.equal(back.get('a'), 1);
  assert.equal(back.get('b'), 2);
  assert.equal(back.has('bad'), false, 'чтение оставляет только числовые');
});

test('0506: seenPath строит exchange-delivered.json в складе', () => {
  const store = tempDir('pg-0506-store-');
  assert.equal(seenPath({ runsDir: store }), path.join(store, 'exchange-delivered.json'));
});

test('0506: readDeliveredMemory читает legacy и маркер переживает повтор', () => {
  const dir = tempDir('pg-0506-delivered-');
  const primary = path.join(dir, 'exchange-delivered.json');
  const legacy = path.join(dir, 'exchange-seen.json');
  fs.writeFileSync(primary, JSON.stringify({ a: 30 }));
  fs.writeFileSync(legacy, JSON.stringify({ a: 10, b: 20 }));
  const first = readDeliveredMemory(primary, legacy);
  assert.deepEqual(first.rows, { a: 30, b: 20 });
  assert.equal(first.hasLegacy, true);
  assert.equal(first.merged, true);
  const marker = path.join(dir, MIGRATION_MARKER_NAME);
  writeMigrationMarker(marker);
  assert.ok(fs.existsSync(marker));
  assert.doesNotThrow(() => writeMigrationMarker(marker));
  const second = readDeliveredMemory(primary, legacy);
  assert.deepEqual(second.rows, { a: 30, b: 20 });
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE SEEN FILE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE SEEN FILE TEST OK: ' + passed + '/' + passed);
