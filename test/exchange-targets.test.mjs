/**
 * 0529: прицеливание доставки после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  deliverableSessions, normalizeSession, preferPeerSession, spawnedSessionIds,
} from '../lib/exchange-targets.js';

const PAIR = 'session-12345678-1234-1234-1234-123456789abc';
const OTHER = 'session-aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('0529: normalizeSession', () => {
  assert.equal(normalizeSession(''), '');
  assert.equal(normalizeSession(null), '');
  assert.equal(normalizeSession(123), '');
  assert.equal(normalizeSession(PAIR), PAIR);
  assert.equal(normalizeSession(PAIR.slice('session-'.length)), PAIR);
  assert.equal(normalizeSession('  SESSION-ABC  '), 'session-ABC');
});

test('0529: preferPeerSession — пара первой, session-unknown не адресат', () => {
  const candidates = ['one', 'two', PAIR];
  const peers = new Map([['workflow', PAIR]]);
  assert.deepEqual(preferPeerSession(candidates, peers, 'workflow'), [PAIR, 'one', 'two']);
  assert.deepEqual(preferPeerSession(candidates, new Map([['workflow', 'session-unknown']]), 'workflow'), ['one', 'two', PAIR]);
  assert.deepEqual(preferPeerSession(candidates, new Map(), 'workflow'), ['one', 'two', PAIR]);
});

test('0529: spawnedSessionIds — нормальный и битый файл', () => {
  const dir = temp('pg-0529-launch-');
  const file = path.join(dir, 'launches.jsonl');
  fs.writeFileSync(file, '{"childId":"a"}\n{битая\n{"childId":"b"}\n');
  assert.deepEqual([...spawnedSessionIds(file)].sort(), ['a', 'b']);
  assert.equal(spawnedSessionIds(path.join(dir, 'missing.jsonl')).size, 0);
});

test('0529: deliverableSessions — отсев, пара первой, до трёх', () => {
  const candidates = ['dead', '', 'two', PAIR, 'four'];
  const result = deliverableSessions(candidates, new Set(['dead']), new Map([['wf', PAIR]]), 'wf');
  assert.deepEqual(result, [PAIR, 'two', 'four']);
  assert.ok(result.length <= 3);
  assert.deepEqual(deliverableSessions(candidates, new Set(), new Map(), 'wf').slice(0, 3), ['dead', 'two', PAIR]);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE TARGETS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE TARGETS TEST OK: ' + passed + '/' + passed);
