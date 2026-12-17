/**
 * 0539: память прочтения и кандидаты эскалации через ctx.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  closePendingReadEntries, escalationCandidate, letterMarkedSeen, readReadMarkRows,
} from '../lib/exchange-read-marks.js';
import { letterSha256 } from '../lib/exchange-io.js';
import { readPendingRead, writePendingRead } from '../lib/exchange-pending.js';
import { SEEN_FILE } from '../lib/obligations.js';
import { storeDir as projectStoreDir } from '../lib/store.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const HEADER = 'From: workflow\nTo: structure\nDate: 2026-12-05T07:00:00Z\nStatus: answer\n\nтело\n';

test('0539: readReadMarkRows — нет/битый файл пустая карта', () => {
  const root = temp('pg-0539-root-');
  assert.deepEqual(readReadMarkRows({}, root), {});
  const dir = projectStoreDir(root);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SEEN_FILE), '{битый');
  assert.deepEqual(readReadMarkRows({}, root), {});
});

test('0539: letterMarkedSeen — истина/ложь', () => {
  const root = temp('pg-0539-root-');
  const letter = path.join(root, 'a.md');
  fs.writeFileSync(letter, HEADER);
  const sha = letterSha256(HEADER);
  const dir = projectStoreDir(root);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, SEEN_FILE), JSON.stringify({ [path.resolve(letter)]: sha }));
  assert.equal(letterMarkedSeen({}, { root, letter }, sha), true);
  assert.equal(letterMarkedSeen({}, { root, letter: path.join(root, 'b.md') }, 'deadbeef'), false);
});

test('0539: escalationCandidate — null без вручения и объект с ним', () => {
  const root = temp('pg-0539-root-');
  const letter = path.join(root, 'answer.md');
  fs.writeFileSync(letter, HEADER);
  const sha = letterSha256(HEADER);
  const entry = { root, letter, sha256: sha, at: '2026-12-05T06:00:00Z', attempts: 0 };
  const now = Date.parse('2026-12-05T08:00:00Z');
  assert.equal(escalationCandidate({ deliveredSha: new Map() }, entry, now), null);
  const ctx = { deliveredSha: new Map([[sha, { letter }]]) };
  const candidate = escalationCandidate(ctx, entry, now);
  assert.equal(candidate.letter, letter);
  assert.equal(candidate.sha256, sha);
});

test('0539: closePendingReadEntries закрывает и идемпотентен', () => {
  const root = temp('pg-0539-root-');
  const runsDir = temp('pg-0539-runs-');
  const letter = path.join(root, 'a.md');
  fs.writeFileSync(letter, HEADER);
  const runtime = { runsDir };
  const entry = { session: 's1', root, letter, sha256: '', at: '2026-12-05T06:00:00Z', attempts: 0 };
  writePendingRead(runtime, [entry]);
  const ctx = { runtime };
  assert.equal(closePendingReadEntries(ctx, [entry]), 1);
  assert.equal(readPendingRead(runtime).length, 0);
  closePendingReadEntries(ctx, [entry]);
  assert.equal(readPendingRead(runtime).length, 0);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE READ MARKS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE READ MARKS TEST OK: ' + passed + '/' + passed);
