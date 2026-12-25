/**
 * 0531: текст пробуждения и подготовка запуска после выноса.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveWakeSpawn, wakeText } from '../lib/exchange-wake-text.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('0531: wakeText собирает подпись ящика и адрес письма', () => {
  const box = temp('pg-0531-box-');
  const file = path.join(box, 'threads', 'alpha', 'one.md');
  const text = wakeText({
    file, from: 'structure', to: 'workflow', date: '2026-12-05T00:00:00Z', status: 'request', subject: 'тема',
  }, box);
  assert.match(text, /Новое сообщение в обмене: threads\/alpha\/one\.md/u);
  assert.ok(text.includes('Файл: ' + file.split(path.sep).join('/')));
  assert.match(text, /Тема: тема/u);
});

test('0531: пустой вход не бросает', () => {
  assert.equal(wakeText([]), '');
});

test('0531: resolveWakeSpawn на пустом входе — default', () => {
  assert.deepEqual(resolveWakeSpawn({}), { enabled: true, source: 'default' });
});

test('0531: resolveWakeSpawn переносит config/env/profile', () => {
  assert.deepEqual(resolveWakeSpawn({ config: { wakeSpawn: false } }), { enabled: false, source: 'config' });
  assert.deepEqual(resolveWakeSpawn({ env: { PG_PROJECT_GRAPH_WAKE_SPAWN: '0' } }), { enabled: false, source: 'env' });
  const profile = 'plugins:\n  - id: dsh-project-graph\n    config:\n      wakeSpawn: false\n';
  assert.deepEqual(resolveWakeSpawn({ profileText: profile }), { enabled: false, source: 'profile' });
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE WAKE TEXT TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE WAKE TEXT TEST OK: ' + passed + '/' + passed);
