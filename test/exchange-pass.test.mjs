/**
 * 0541: главный проход через явный ctx.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runPass, tick } from '../lib/exchange-pass.js';
import { readPendingRead } from '../lib/exchange-pending.js';
import { listRuns } from '../lib/runs.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function ctxOf(runtime, overrides = {}) {
  const base = path.join(runtime.runsDir, 'journal.jsonl');
  const seen = path.join(runtime.runsDir, 'seen.json');
  const journalPassCtx = {
    decisionsPathOf: () => base,
    seenPathOf: () => seen,
    decisionSeen: new Set(),
    letterBranches: new Map(),
    deliveredSha: new Map(),
    seen: new Map(),
    decisionsLoaded: false,
    lastScanJournalAt: 0,
    lastScanWatermark: '',
    SCAN_JOURNAL_MIN_MS: 60000,
    SEEN_LIMIT: 1000,
    seenLoaded: false,
    seenDirty: false,
    seenStamp: '',
    seenWarned: '',
    warn: () => {},
  };
  return {
    runtime,
    journalPassCtx,
    pendingPassCtx: { runtime, clockNow: () => new Date(), escalationCandidate: () => null, closePendingReadEntries: () => 0 },
    clockNow: () => new Date(),
    now: () => new Date(),
    roots: () => [],
    seen: new Map(),
    passes: 0,
    lastPassAt: 0,
    stopped: false,
    ticking: false,
    tickStartedAt: 0,
    lastScanned: 0,
    lastUnwatchedBoxes: [],
    lastUnwatched: [],
    lastAddedBoxes: [],
    lastWatchedBoxCount: 0,
    lastUnwatchedSignature: '',
    lastAddedSignature: '',
    zeroRootsWarned: false,
    seenDirty: false,
    beat: () => {},
    warn: () => {},
    writeTelemetry: () => {},
    ...overrides,
  };
}

await test('0541: runPass на пустом корне возвращает []', async () => {
  const runtime = { runsDir: temp('pg-0541-runs-'), allowedRoots: () => [] };
  const ctx = ctxOf(runtime);
  const first = await runPass(ctx, new Date());
  const second = await runPass(ctx, new Date());
  assert.deepEqual(first, []);
  assert.deepEqual(second, []);
  assert.equal(readPendingRead(runtime).length, 0);
  assert.equal(listRuns(runtime).length, 0);
});

await test('0541: tick возвращает результат прохода', async () => {
  const ctx = ctxOf({ runsDir: temp('pg-0541-runs-'), allowedRoots: () => [] });
  assert.deepEqual(await tick(ctx, new Date()), []);
});

await test('0541: сломанная телеметрия не роняет проход', async () => {
  const ctx = ctxOf({ runsDir: temp('pg-0541-runs-'), allowedRoots: () => [] }, {
    writeTelemetry: () => { throw new Error('telemetry down'); },
  });
  assert.deepEqual(await runPass(ctx, new Date()), []);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE PASS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE PASS TEST OK: ' + passed + '/' + passed);
