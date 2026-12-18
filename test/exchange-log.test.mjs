/**
 * 0504: построитель warn обмена — префикс, сообщение как есть, no-op и
 * устойчивость к ошибке логгера.
 */
import assert from 'node:assert/strict';
import { EXCHANGE_LOG_PREFIX, makeExchangeWarn } from '../lib/exchange-log.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0504: префикс и сообщение как есть', () => {
  const calls = [];
  const warn = makeExchangeWarn({ warn: (message) => calls.push(message) });
  assert.equal(EXCHANGE_LOG_PREFIX, '[dsh-project-graph] ');
  warn('письмо ждёт разбора');
  assert.deepEqual(calls, ['[dsh-project-graph] письмо ждёт разбора']);
});

test('0504: без логгера — no-op', () => {
  assert.doesNotThrow(() => makeExchangeWarn(undefined)('x'));
  assert.doesNotThrow(() => makeExchangeWarn(null)('x'));
  assert.doesNotThrow(() => makeExchangeWarn({})('x'));
});

test('0504: logger.warn бросает — ошибка не выносится', () => {
  const warn = makeExchangeWarn({ warn() { throw new Error('logger down'); } });
  assert.doesNotThrow(() => warn('x'));
});

test('0504: logger.warn не функция — no-op', () => {
  assert.doesNotThrow(() => makeExchangeWarn({ warn: 'нет' })('x'));
});

test('0504: пустое сообщение тоже передаётся с префиксом', () => {
  const calls = [];
  makeExchangeWarn({ warn: (message) => calls.push(message) })('');
  assert.deepEqual(calls, ['[dsh-project-graph] ']);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE LOG TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE LOG TEST OK: ' + passed + '/' + passed);
