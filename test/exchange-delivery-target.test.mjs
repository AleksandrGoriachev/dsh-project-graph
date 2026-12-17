/**
 * 0486: адресат обмена и честная автоотметка «прочитано».
 *
 * Приоритет presence → живая сессия узла → шина. Автоотметка разрешена только
 * presence/node; запись с auto:false (шина) переживает markPendingRead, пока её
 * не отметят явно. Повтор идемпотентен.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  deliveryVerdict, mayAutoMarkRead, chooseDeliveryTarget,
} from '../lib/exchange-delivery-target.js';
import { markPendingRead, pendingReadPath, readPendingRead } from '../lib/exchange-watch.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

const created = [];
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

function pendingFile(runtime, entries) {
  const file = pendingReadPath(runtime);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ version: 1, entries }, null, 1) + '\n');
}

function entry({ root, letter, auto = true }) {
  return { session: 's-work', root, letter, sha256: '', at: new Date().toISOString(), attempts: 0, auto };
}

/* ------------------------------------------------------------------ */

await test('0486: presence выбирается первой', () => {
  const choice = chooseDeliveryTarget({
    presenceSession: 's-presence',
    nodeSessions: ['s-node-1', 's-node-2'],
    fallbackSession: 's-bus',
  });
  assert.deepEqual(choice, { session: 's-presence', kind: 'presence', reason: 'presence-session' });
});

await test('0486: без presence — живая сессия узла; иначе шина', () => {
  const node = chooseDeliveryTarget({
    presenceSession: '',
    nodeSessions: ['s-node-1', 's-node-2'],
    fallbackSession: 's-bus',
  });
  assert.equal(node.session, 's-node-1');
  assert.equal(node.kind, 'node');

  const bus = chooseDeliveryTarget({ presenceSession: '', nodeSessions: [], fallbackSession: 's-bus' });
  assert.deepEqual(bus, { session: 's-bus', kind: 'bus', reason: 'bus-fallback' });
  const none = chooseDeliveryTarget({});
  assert.equal(none.session, '');
  assert.equal(none.kind, 'bus');
});

await test('0486: автоотметка только presence/node', () => {
  assert.equal(mayAutoMarkRead({ kind: 'presence' }), true);
  assert.equal(mayAutoMarkRead({ kind: 'node' }), true);
  assert.equal(mayAutoMarkRead({ kind: 'bus' }), false);
  assert.deepEqual(deliveryVerdict({ delivered: true, kind: 'bus' }), { ok: true, autoRead: false });
  assert.deepEqual(deliveryVerdict({ delivered: true, kind: 'presence' }), { ok: true, autoRead: true });
  assert.deepEqual(deliveryVerdict({ delivered: false, kind: 'node' }), { ok: false, autoRead: false });
});

await test('0486: письмо шине после markPendingRead остаётся непрочитанным', async () => {
  const root = tempDir('pg-0486-root-');
  const runtime = { runsDir: tempDir('pg-0486-runs-') };
  const letter = path.join(root, 'bus-letter.md');
  fs.writeFileSync(letter, 'bus\n');
  pendingFile(runtime, [entry({ root, letter, auto: false })]);

  const first = markPendingRead({ runtime, sessionId: 's-work' });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.marked, 0);
  assert.equal(first.written, false);
  const after = readPendingRead(runtime);
  assert.equal(after.length, 1, 'запись шины удалена');
  assert.equal(after[0].auto, false);

  const second = markPendingRead({ runtime, sessionId: 's-work' });
  assert.equal(second.marked, 0);
  assert.equal(readPendingRead(runtime).length, 1, 'автоотметка удалила запись шины');
});

await test('0486: письмо собственной сессии отмечается и снимается', async () => {
  const root = tempDir('pg-0486-root-');
  const runtime = { runsDir: tempDir('pg-0486-runs-') };
  const letter = path.join(root, 'own-letter.md');
  fs.writeFileSync(letter, 'own\n');
  pendingFile(runtime, [entry({ root, letter, auto: true })]);
  const store = tempDir('pg-0486-store-');
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    const first = markPendingRead({ runtime, sessionId: 's-work' });
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.equal(first.marked, 1);
    assert.equal(readPendingRead(runtime).length, 0, 'отмеченная запись не снята');

    const second = markPendingRead({ runtime, sessionId: 's-work' });
    assert.equal(second.ok, true);
    assert.equal(second.marked, 0);
    assert.equal(readPendingRead(runtime).length, 0);
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('ИТОГ: ' + passed + '/' + (passed + failures.length) + ' проверок, провалов ' + failures.length);
  process.exit(1);
}
console.log('ИТОГ: ' + passed + '/' + passed + ' проверок пройдено');
