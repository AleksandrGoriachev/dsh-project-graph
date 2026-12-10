/**
 * 0535: TTL и повторная подача pending-read через явный ctx.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyPendingReadTtl, escalatePendingReads } from '../lib/exchange-pending-pass.js';
import { readPendingRead, writePendingRead } from '../lib/exchange-pending.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const NOW = new Date('2026-12-05T08:00:00Z');
function store() {
  const runsDir = temp('pg-0535-runs-');
  return { runtime: { runsDir }, runsDir };
}
function letterFile(root, name = 'answer.md') {
  const file = path.join(root, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, 'From: workflow\nTo: structure\nDate: 2026-12-05T07:00:00Z\nStatus: answer\n\nтело\n');
  return file;
}
function pending(ctx, entry) {
  writePendingRead(ctx.runtime, [{ attempts: 0, sha256: '', ...entry }]);
  return readPendingRead(ctx.runtime);
}

await test('0535: applyPendingReadTtl закрывает запись без кандидата', () => {
  const { runtime } = store();
  const root = temp('pg-0535-root-');
  const letter = letterFile(root);
  const ctx = {
    runtime,
    clockNow: () => NOW,
    escalationCandidate: () => null,
    closePendingReadEntries: () => 0,
  };
  pending(ctx, { session: 's1', root, letter, at: '2026-12-05T06:00:00Z' });
  assert.deepEqual(applyPendingReadTtl(ctx, NOW), []);
  assert.equal(readPendingRead(runtime).length, 0);
});

await test('0535: applyPendingReadTtl оставляет кандидата и отдаёт due', () => {
  const { runtime } = store();
  const root = temp('pg-0535-root-');
  const letter = letterFile(root);
  const ctx = {
    runtime,
    clockNow: () => NOW,
    escalationCandidate: (entry) => ({ entry }),
    closePendingReadEntries: () => 0,
  };
  pending(ctx, { session: 's1', root, letter, at: '2026-12-05T06:00:00Z' });
  const due = applyPendingReadTtl(ctx, NOW);
  assert.equal(due.length, 1);
  assert.equal(readPendingRead(runtime).length, 1);
});

await test('0535: escalate — пустой due', async () => {
  assert.deepEqual(await escalatePendingReads({}, [], NOW, {}), []);
});

await test('0535: escalate — skip:cooldown не тратит попытку', async () => {
  const { runtime } = store();
  const root = temp('pg-0535-root-');
  const letter = letterFile(root);
  const notes = [];
  const ctx = {
    runtime,
    liveAgents: () => [],
    noteDecision: (row) => notes.push(row),
    wakeThrottle: { fits: () => ({ allowed: false, cause: 'skip:cooldown', limit: 'box', waitMs: 10 }) },
    deliveryTimeoutMs: 10,
    getSessionController: () => null,
    activityFor: () => new Map(),
    retryAfterMs: 1000,
    letterMarkedSeen: () => false,
  };
  const entries = pending(ctx, { session: 's1', root, letter, at: '2026-12-05T06:00:00Z' });
  const due = entries.map((entry) => ({ entry }));
  await escalatePendingReads(ctx, due, NOW, { dirs: [root] });
  assert.equal(readPendingRead(runtime)[0].attempts, 0);
  assert.equal(notes.at(-1).branch, 'skip:cooldown');
});

await test('0535: escalate — отказ отправки растит attempts и ставит retryAt', async () => {
  const { runtime } = store();
  const root = temp('pg-0535-root-');
  const letter = letterFile(root);
  const notes = [];
  const ctx = {
    runtime,
    liveAgents: () => [],
    noteDecision: (row) => notes.push(row),
    wakeThrottle: { fits: () => ({ allowed: true }), mark: () => {} },
    deliveryTimeoutMs: 10,
    getSessionController: () => null,
    activityFor: () => new Map(),
    retryAfterMs: 1000,
    letterMarkedSeen: () => false,
  };
  const entries = pending(ctx, { session: 's1', root, letter, at: '2026-12-05T06:00:00Z' });
  await escalatePendingReads(ctx, entries.map((entry) => ({ entry })), NOW, { dirs: [root] });
  const row = readPendingRead(runtime)[0];
  assert.equal(row.attempts, 1);
  assert.ok(row.retryAt);
  assert.equal(notes.at(-1).branch, 'no-session');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE PENDING PASS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE PENDING PASS TEST OK: ' + passed + '/' + passed);
