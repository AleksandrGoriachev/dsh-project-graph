/**
 * 0519: телеметрия и heartbeat после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0519-home-'));
process.env.HOME = HOME;
process.env.USERPROFILE = HOME;
const {
  WATCH_TELEMETRY_PATH, heartbeatPath, heartbeatState, readHeartbeat, writeHeartbeat, writeTelemetry,
} = await import('../lib/exchange-telemetry.js?home=' + Date.now());

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const tmp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('0519: writeTelemetry не бросает при недоступном пути', () => {
  fs.writeFileSync(path.join(HOME, '.dsh'), 'не каталог\n');
  assert.doesNotThrow(() => writeTelemetry({ event: 'broken', x: 1 }));
  fs.rmSync(path.join(HOME, '.dsh'), { force: true });
  assert.doesNotThrow(() => writeTelemetry({ event: 'first' }));
});

test('0519: телеметрия вытесняет старые строки', () => {
  for (let index = 0; index < 3000; index += 1) writeTelemetry({ event: 'e', n: index, pad: 'x'.repeat(80) });
  const text = fs.readFileSync(WATCH_TELEMETRY_PATH, 'utf8');
  const lines = text.trim().split('\n');
  assert.ok(fs.statSync(WATCH_TELEMETRY_PATH).size < 200 * 1024, "файл вырос сверх лимита");
  assert.equal(text.includes("\"n\":0,"), false, "старые строки не вытеснены");
  assert.ok(lines.length > 0);
  assert.ok(JSON.parse(lines[lines.length - 1]).n >= 0);
  assert.ok(fs.statSync(WATCH_TELEMETRY_PATH).size < 200 * 1024);
});

test('0519: heartbeat — круговой рейс полей', () => {
  const dir = tmp('pg-0519-hb-');
  const file = path.join(dir, 'exchange-watch.json');
  const lastTickAt = new Date().toISOString();
  writeHeartbeat(file, {
    lastTickAt, scanned: 7, producer: 'test', pid: 123,
    unwatchedBoxes: ['/box/a'], addedBoxes: ['/box/b'], watchedCount: 2,
  });
  const row = readHeartbeat(file);
  assert.equal(row.lastTickAt, lastTickAt);
  assert.equal(row.scanned, 7);
  assert.equal(row.producer, 'test');
  assert.equal(row.pid, 123);
  assert.deepEqual(row.unwatchedBoxes, ['/box/a']);
  assert.deepEqual(row.addedBoxes, ['/box/b']);
  assert.equal(row.watchedCount, 2);
});

test('0519: heartbeatState alive/stale/no-heartbeat', () => {
  const dir = tmp('pg-0519-state-');
  const file = path.join(dir, 'exchange-watch.json');
  const now = Date.now();
  writeHeartbeat(file, { lastTickAt: new Date(now).toISOString(), scanned: 1 });
  assert.equal(heartbeatState({ file, now }).alive, true);
  assert.equal(heartbeatState({ file, now }).reason, 'alive');
  writeHeartbeat(file, { lastTickAt: new Date(now - 10 * 60 * 1000).toISOString() });
  const stale = heartbeatState({ file, now });
  assert.equal(stale.alive, false);
  assert.equal(stale.reason, 'stale-heartbeat');
  const missing = heartbeatState({ file: path.join(dir, 'absent.json'), now });
  assert.equal(missing.reason, 'no-heartbeat');
  assert.equal(missing.scanned, 0);
  assert.equal(missing.watchedCount, 0);
});

test('0519: heartbeatPath ведёт в хранилище прогонов', () => {
  const store = tmp('pg-0519-store-');
  assert.equal(heartbeatPath({ runsDir: store }), path.join(store, 'exchange-watch.json'));
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE TELEMETRY TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE TELEMETRY TEST OK: ' + passed + '/' + passed);
