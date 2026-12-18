/**
 * 0533: подтверждения приёма после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { markAck, reconcileRunAck } from '../lib/exchange-ack.js';
import { noteRun } from '../lib/runs.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0533-root-'));
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0533-runs-'));
  return { root, runtime: { runsDir, allowedRoots: () => [root] } };
}

test('0533: markAck заполняет слот и повтор идемпотентен', () => {
  const { root, runtime } = fixture();
  noteRun(runtime, { root, node: 'worker', delivered: 'delivered.md', since: Date.now() });
  const first = markAck([root], runtime, { ref: 'delivered.md', session: 'session-x' }, 'ack.md');
  assert.equal(first.ack, 'ack.md');
  assert.equal(first.ackBy, 'session-x');
  const second = markAck([root], runtime, { ref: 'delivered.md' }, 'other.md');
  assert.equal(second.ack, 'ack.md');
});

test('0533: reconcileRunAck на пустом входе — отчёт без исключения', () => {
  const report = reconcileRunAck({});
  assert.ok(Array.isArray(report.rows));
  assert.equal(report.checked, 0);
  assert.equal(report.acked, 0);
});

test('0533: reconcile без ответа ставит ackCheckedAt и не ставит ложный ack', () => {
  const { root, runtime } = fixture();
  const since = Date.now() - 2 * 60 * 60 * 1000;
  noteRun(runtime, { root, node: 'worker', delivered: 'delivered.md', since, finishedAt: since });
  const report = reconcileRunAck({ runtime, root, now: Date.now() });
  assert.equal(report.checked, 1);
  assert.equal(report.acked, 0);
  const row = report.rows[0];
  assert.equal(row.ack, null);
  assert.ok(row.ackCheckedAt);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE ACK TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE ACK TEST OK: ' + passed + '/' + passed);
