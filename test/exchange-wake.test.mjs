/**
 * 0528: решение о пробуждении после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import { isWakeAnswer, shouldWake, wakeDecision } from '../lib/exchange-wake.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0528: shouldWake — долг будит, реакция нет, пустой нет', () => {
  for (const status of ['request', 'question', 'proposal', 'report', 'invitation', 'неизвестный']) {
    assert.equal(shouldWake(status), true, status);
  }
  for (const status of ['answer', 'ack', 'agreed', 'rejected', 'declined', 'unknown']) {
    assert.equal(shouldWake(status), false, status);
  }
  assert.equal(shouldWake(''), false);
  assert.equal(shouldWake(null), false);
  assert.equal(shouldWake('  ReQuEsT '), true);
});

test('0528: isWakeAnswer — только ответ на собственный вопрос', () => {
  assert.equal(isWakeAnswer({ replyToAuthor: 'structure' }, 'structure'), true);
  assert.equal(isWakeAnswer({ replyToAuthor: 'workflow' }, 'structure'), false);
  assert.equal(isWakeAnswer({}, 'structure'), false);
  assert.equal(isWakeAnswer({ replyToAuthor: 'STRUCTURE' }, ' Structure '), true);
});

test('0528: wakeDecision закрепляет ветку «будит»', () => {
  const decision = wakeDecision({ status: 'request', from: 'workflow' }, { self: 'structure', idle: true });
  assert.deepEqual(decision, { wake: true, cause: 'delivered:wake' });
});

test('0528: wakeDecision закрепляет ветку «не будит»', () => {
  const decision = wakeDecision({ status: 'answer', from: 'workflow' }, { self: 'structure', idle: true });
  assert.deepEqual(decision, { wake: false, cause: 'skip:no-wake' });
});

test('0528: answer на свой вопрос будит, на answer — нет', () => {
  const context = { self: 'structure', idle: true };
  const ownQuestion = wakeDecision({
    status: 'answer', from: 'workflow', replyToAuthor: 'structure', replyToStatus: 'question',
  }, context);
  assert.deepEqual(ownQuestion, { wake: true, cause: 'delivered:wake-answer' });
  const onAnswer = wakeDecision({
    status: 'answer', from: 'workflow', replyToAuthor: 'structure', replyToStatus: 'answer',
  }, context);
  assert.deepEqual(onAnswer, { wake: false, cause: 'skip:no-wake' });
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE WAKE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE WAKE TEST OK: ' + passed + '/' + passed);
