/**
 * 0512: память pending-read после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  PENDING_READ_ESCALATION_MAX, markPendingRead, pendingReadPath, readPendingRead,
} from '../lib/exchange-pending.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
function temp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }
function writeFile(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 1) + '\n');
}
function entry(letter, session = 's1', auto = true) {
  return { session, root: path.dirname(letter), letter, sha256: 'x', at: new Date().toISOString(), attempts: 0, retryAt: '', auto };
}
function withStore(runtime, fn) {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  process.env.DSH_PROJECT_GRAPH_STORE = runtime.runsDir;
  try { return fn(); } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
}

test('0512: путь, константа и чтение отсутствующего/битого/мусора', () => {
  const store = temp('pg-0512-store-');
  const runtime = { runsDir: store };
  assert.equal(pendingReadPath(runtime), path.join(store, 'exchange-pending-read.json'));
  assert.equal(PENDING_READ_ESCALATION_MAX, 2);
  assert.deepEqual(readPendingRead(runtime), []);
  const file = pendingReadPath(runtime);
  writeFile(file, '{битый');
  assert.deepEqual(readPendingRead(runtime), []);
  const letter = path.join(store, 'box', 'one.md');
  writeFile(letter, 'письмо');
  writeFile(file, { version: 1, entries: [null, 'мусор', { session: '', letter }, entry(letter)] });
  const rows = readPendingRead(runtime);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].letter, letter);
});

test('0512: без runtime/сессии — ok:false', () => {
  assert.equal(markPendingRead({}).ok, false);
  assert.match(markPendingRead({ runtime: { runsDir: temp('pg-0512-x-') } }).error, /сессии/iu);
});

test('0512: auto:false не отмечается и остаётся', () => {
  const store = temp('pg-0512-false-');
  const runtime = { runsDir: store };
  const letter = path.join(store, 'box', 'false.md');
  writeFile(letter, 'письмо');
  writeFile(pendingReadPath(runtime), { version: 1, entries: [entry(letter, 's1', false)] });
  const result = withStore(runtime, () => markPendingRead({ runtime, sessionId: 's1' }));
  assert.equal(result.ok, true);
  assert.equal(result.marked, 0);
  assert.equal(readPendingRead(runtime).length, 1);
});

test('0512: auto:true отмечается и удаляется', () => {
  const store = temp('pg-0512-true-');
  const runtime = { runsDir: store };
  const letter = path.join(store, 'box', 'true.md');
  writeFile(letter, 'письмо');
  writeFile(pendingReadPath(runtime), { version: 1, entries: [entry(letter)] });
  const result = withStore(runtime, () => markPendingRead({ runtime, sessionId: 's1' }));
  assert.equal(result.ok, true);
  assert.equal(result.marked, 1);
  assert.deepEqual(readPendingRead(runtime), []);
  assert.ok(fs.readFileSync(path.join(store, 'exchange-seen.json'), 'utf8').includes(path.resolve(letter)));
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE PENDING TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE PENDING TEST OK: ' + passed + '/' + passed);
