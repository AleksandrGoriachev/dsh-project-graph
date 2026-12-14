/**
 * 0491: срок жизни записей pending-read.
 *
 * auto:false — только TTL или исчезнувшее письмо; auto:true не удаляется никогда;
 * запись без at стареет только по missing; вход не мутируется; пустой список.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { prunePendingRead } from '../lib/pending-read-prune.js';
import { markPendingRead, pendingReadPath, readPendingRead } from '../lib/exchange-watch.js';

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

const NOW = Date.UTC(2026, 11, 4, 0, 0, 0);
const DAY = 24 * 60 * 60 * 1000;
const iso = (offset) => new Date(NOW - offset).toISOString();
const existing = (letter) => !String(letter).includes('missing');
const entry = (session, letter, extra = {}) => ({ session, root: '/repo', letter, at: iso(DAY), attempts: 0, ...extra });

await test('0491: auto:false по TTL и missing, auto:true неприкосновенна', () => {
  const entries = [
    entry('s', '/box/old.md', { auto: false, at: iso(8 * DAY) }),
    entry('s', '/box/fresh.md', { auto: false, at: iso(1 * DAY) }),
    entry('s', '/box/missing.md', { auto: false, at: iso(1 * DAY) }),
    entry('s', '/box/old-auto.md', { auto: true, at: iso(100 * DAY) }),
    entry('s', '/box/missing-auto.md', { auto: true, at: iso(1 * DAY) }),
    entry('s', '/box/no-at.md', { auto: false, at: '' }),
    entry('s', '/box/no-at-missing.md', { auto: false, at: '' }),
    entry('s', '/box/no-at-auto.md', { auto: true, at: '' }),
  ];
  const before = JSON.stringify(entries);
  const result = prunePendingRead({ entries, now: NOW, ttlMs: 7 * DAY, exists: existing });
  assert.deepEqual(result.reasons, { ttl: 1, missing: 2 }, JSON.stringify(result.reasons));
  assert.deepEqual(result.removed.map((row) => row.letter).sort(), [
    '/box/missing.md', '/box/no-at-missing.md', '/box/old.md',
  ].sort());
  assert.deepEqual(result.removed.map((row) => row.reason).sort(), ['missing', 'missing', 'ttl']);
  assert.equal(result.kept.length, 5);
  assert.ok(result.kept.some((row) => row.letter === '/box/old-auto.md'), 'старая auto:true удалена');
  assert.ok(result.kept.some((row) => row.letter === '/box/missing-auto.md'), 'auto:true с исчезнувшим письмом удалена');
  assert.ok(result.kept.some((row) => row.letter === '/box/no-at.md'), 'без at и живое письмо удалено');
  assert.ok(result.kept.some((row) => row.letter === '/box/no-at-auto.md'), 'без at auto:true удалено');
  assert.equal(JSON.stringify(entries), before, 'вход мутирован');
});

await test('0491: битые записи и ошибка exists не бросают', () => {
  const entries = [null, 'bad', entry('s', '/box/boom.md', { auto: false }), entry('s', '/box/ok.md', { auto: false })];
  const result = prunePendingRead({
    entries,
    now: NOW,
    exists: (letter) => {
      if (String(letter).includes('boom')) throw new Error('disk');
      return true;
    },
  });
  assert.equal(result.kept.length, 4);
  assert.equal(result.removed.length, 0);
  assert.equal(result.kept[0], null);
});

await test('0491: пустой список', () => {
  const empty = prunePendingRead({ entries: [], now: NOW, exists: existing });
  assert.deepEqual(empty.kept, []);
  assert.deepEqual(empty.removed, []);
  assert.deepEqual(empty.reasons, { ttl: 0, missing: 0 });
  const absent = prunePendingRead({ now: NOW });
  assert.deepEqual(absent.kept, []);
  assert.deepEqual(absent.removed, []);
});

await test('0491: markPendingRead чистит файл и возвращает pruned', () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0491-runs-'));
  const runtime = { runsDir };
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0491-box-'));
  const existingLetter = path.join(box, 'existing.md');
  fs.writeFileSync(existingLetter, 'x\n');
  const missingLetter = path.join(box, 'missing.md');
  const entries = [
    entry('s', existingLetter, { auto: false, at: iso(8 * DAY) }),
    entry('s', missingLetter, { auto: false, at: iso(1 * DAY) }),
    entry('s', missingLetter, { auto: true, at: iso(100 * DAY) }),
  ];
  const file = pendingReadPath(runtime);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, entries }, null, 1) + '\n');
  const result = markPendingRead({ runtime, sessionId: 's', now: NOW });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.pruned, 2);
  assert.equal(result.written, true);
  const left = readPendingRead(runtime);
  assert.equal(left.length, 1);
  assert.equal(left[0].auto, true);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('PENDING-READ PRUNE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('PENDING-READ PRUNE TEST OK: ' + passed + '/' + passed);
