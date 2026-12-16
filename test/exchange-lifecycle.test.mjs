/**
 * 0540: жизненный цикл сторожа через явный ctx.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { heartbeat, createHeartbeatTimer, start } from '../lib/exchange-lifecycle.js';
import { createExchangeWatcher } from '../lib/exchange-watch.js';
import { listRuns } from '../lib/runs.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
function baseCtx(extra = {}) {
  const ctx = {
    runtime: { runsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0540-runs-')) },
    roots: () => [],
    seen: new Map(),
    watchSince: 0,
    passes: 0,
    lastPassAt: 0,
    lastUnwatchedBoxes: [],
    lastAddedBoxes: [],
    lastWatchedBoxCount: 0,
    lastScanned: 0,
    heartbeatTimer: null,
    heartbeatFile: '/tmp/heartbeat.json',
    heartbeatMs: 1000,
    tickMs: 1000,
    backlogMs: 0,
    spawnWhenAsleep: false,
    wakeSource: 'config',
    beat: () => {},
    clockNow: () => new Date(),
    setInterval: () => ({ unref: () => {} }),
    clearInterval: () => {},
    loadSeen: () => {},
    writeTelemetry: () => {},
    tick: async () => [],
    warn: () => {},
    lastError: '',
    timer: null,
    stopped: false,
    ...extra,
  };
  return ctx;
}

await test('0540: heartbeat пишет запись и не бросает', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0540-root-'));
  const ctx = baseCtx({ roots: () => [root] });
  assert.doesNotThrow(() => heartbeat(ctx, 'running'));
  assert.equal(listRuns(ctx.runtime, root).length, 1);
  assert.doesNotThrow(() => heartbeat(ctx, 'running', 'msg'));
});

await test('0540: createHeartbeatTimer использует подставной интервал', () => {
  let calls = 0;
  const ctx = baseCtx({ setInterval: () => { calls += 1; return { unref: () => {} }; } });
  const timer = createHeartbeatTimer(ctx);
  assert.ok(timer);
  assert.equal(calls, 1);
});

await test('0540: start идемпотентен и возвращает остановку', () => {
  let intervals = 0;
  let cleared = 0;
  const ctx = baseCtx({
    setInterval: () => { intervals += 1; return { unref: () => {} }; },
    clearInterval: () => { cleared += 1; },
  });
  const stop = start(ctx);
  assert.equal(intervals, 2);
  const second = start(ctx);
  assert.equal(intervals, 2);
  second();
  stop();
  assert.equal(cleared, 2);
  assert.equal(ctx.timer, null);
  assert.equal(ctx.stopped, true);
});

await test('0540: watcher.start() не бросает и стартует через lifecycle', () => {
  const runtime = {
    allowedRoots: () => [],
    runsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0540-watch-')),
    participants: {},
    exchange: [],
  };
  const realSet = globalThis.setInterval;
  const realClear = globalThis.clearInterval;
  let intervals = 0;
  globalThis.setInterval = () => { intervals += 1; return { unref: () => {} }; };
  globalThis.clearInterval = () => {};
  try {
    const watcher = createExchangeWatcher({ runtime, heartbeat: false, tickMs: 100000 });
    assert.equal(typeof watcher.start, 'function');
    assert.equal(typeof watcher.startHeartbeat, 'function');
    let stop = null;
    assert.doesNotThrow(() => { stop = watcher.start(); });
    assert.equal(intervals, 1);
    assert.doesNotThrow(() => stop());
  } finally {
    globalThis.setInterval = realSet;
    globalThis.clearInterval = realClear;
  }
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE LIFECYCLE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE LIFECYCLE TEST OK: ' + passed + '/' + passed);
