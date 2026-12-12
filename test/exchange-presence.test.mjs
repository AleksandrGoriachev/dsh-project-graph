/**
 * 0505: поведение presence после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  presenceForLetterBox, presenceFresh, presenceTarget, sessionPresencePath, writeSessionPresence,
} from '../lib/exchange-presence.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const DAY = 24 * 60 * 60 * 1000;

test('0505: sessionPresencePath проверяет имя и строит путь root-формы', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0505-path-'));
  assert.equal(sessionPresencePath(root, 'workflow'), path.join(root, 'coordination', 'presence', 'workflow.json'));
  for (const bad of ['', '  ', '.', '..', 'a/b', 'a\\b']) {
    assert.equal(sessionPresencePath(root, bad), '', 'принято имя: ' + JSON.stringify(bad));
  }
  assert.equal(sessionPresencePath('', 'workflow'), '');
});

test('0505: presenceFresh — TTL и isLive', () => {
  const fresh = { sessionId: 's1', workspace: 'ws', at: new Date().toISOString() };
  const old = { ...fresh, at: new Date(Date.now() - 2 * DAY).toISOString() };
  assert.equal(presenceFresh(fresh), true);
  assert.equal(presenceFresh(old), false);
  assert.equal(presenceFresh(old, { now: Date.now(), ttlMs: 3 * DAY }), true);
  assert.equal(presenceFresh(old, { isLive: true }), true);
  assert.equal(presenceFresh(old, { isLive: (record) => record.sessionId === 's1' }), true);
  assert.equal(presenceFresh(old, { isLive: new Set(['other']) }), false);
  assert.equal(presenceFresh({ ...fresh, at: 'not-a-date' }), false);
});

test('0505: presenceForLetterBox не принимает чужой воркспейс', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0505-box-'));
  const box = path.join(root, 'box');
  assert.ok(writeSessionPresence({ box, workspace: 'other', sessionId: 's-other' }));
  assert.equal(presenceForLetterBox({ boxDir: box, workspace: 'ws', isLive: true }), null);
  assert.ok(writeSessionPresence({ box, workspace: 'ws', sessionId: 's-ws' }));
  assert.deepEqual(presenceForLetterBox({ boxDir: box, workspace: 'ws', isLive: true }),
    { sessionId: 's-ws', reason: 'presence', at: JSON.parse(
      fs.readFileSync(path.join(box, 'presence', 'ws.json'), 'utf8'),
    ).at });
});

test('0505: presenceTarget отдаёт свежую живую запись', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0505-target-'));
  assert.ok(writeSessionPresence({ root, workspace: 'ws', sessionId: 's-ws' }));
  const target = presenceTarget({ root, workspace: 'ws', isLive: true });
  assert.equal(target.sessionId, 's-ws');
  assert.equal(target.reason, 'presence');
  assert.equal(presenceTarget({ root, workspace: 'other', isLive: true }), null);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE PRESENCE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE PRESENCE TEST OK: ' + passed + '/' + passed);
