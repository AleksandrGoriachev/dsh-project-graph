/**
 * 0532: отправка и разбор писем после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { letterSha256, parseMessage, sendViaHandle } from '../lib/exchange-io.js';

const UUID = 'b8721a2a-456c-48a2-94cd-8030d895a8e8';
let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

await test('0532: letterSha256 стабилен и различает текст', () => {
  assert.equal(letterSha256('письмо'), letterSha256('письмо'));
  assert.notEqual(letterSha256('письмо'), letterSha256('другое'));
  assert.doesNotThrow(() => letterSha256(''));
  assert.equal(letterSha256(''), 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
});

await test('0532: parseMessage разбирает шапку и нормализует Session', () => {
  const text = 'From: structure\nTo: workflow\nDate: 2026-12-05T00:00:00+03:00\n'
    + 'Status: request\nSession: ' + UUID + '\nSubject: тема\n\nтело\n';
  const message = parseMessage(text, '/box/a.md');
  assert.equal(message.from, 'structure');
  assert.equal(message.to, 'workflow');
  assert.equal(message.status, 'request');
  assert.equal(message.session, 'session-' + UUID);
  assert.equal(message.file, '/box/a.md');
});

await test('0532: parseMessage без шапки — null', () => {
  assert.equal(parseMessage('просто текст', '/box/a.md'), null);
});

await test('0532: sendViaHandle передаёт текст в мок и возвращает ошибку результатом', async () => {
  const calls = [];
  const result = await sendViaHandle({
    followup: async (message) => { calls.push(message); },
  }, 'текст письма');
  assert.equal(result.ok, true);
  assert.equal(result.via, 'followup');
  assert.equal(calls.length, 1);
  assert.ok(JSON.stringify(calls[0]).includes('текст письма'));
  const failed = await sendViaHandle({
    followup: async () => { throw new Error('boom'); },
  }, 'x');
  assert.equal(failed.ok, false);
  assert.match(failed.errors[0], /boom/u);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE IO TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE IO TEST OK: ' + passed + '/' + passed);
