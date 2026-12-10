/**
 * 0623: цепочка запасных моделей различима.
 *
 * Проверяется чистое решение (scheduleAttemptModelInfo: модель, источник, причина)
 * и то, что lib/scheduler.js остался прежним фасадом: те же объекты реэкспортированы,
 * а строка прогона пишет источник и причину рядом с model.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_FALLBACK_MODEL,
  scheduleAttemptModel,
  scheduleAttemptModelInfo,
} from '../lib/schedule-attempt.js';
import * as scheduler from '../lib/scheduler.js';

const ULTIMATE_FALLBACK_MODEL = 'deepseek-v4.1-flash';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCHEDULER_SOURCE = fs.readFileSync(path.join(HERE, '..', 'lib', 'scheduler.js'), 'utf8');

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

await test('(а) attempt 1 — модель узла, источник node', () => {
  const node = { model: ' qwen3.8-flash ' };
  assert.deepEqual(scheduleAttemptModelInfo(node, 1), {
    model: 'qwen3.8-flash',
    source: 'node',
    reason: 'модель узла',
  }, 'первая попытка идёт объявленной моделью узла');
  assert.equal(scheduleAttemptModel(node, 1), 'qwen3.8-flash', 'фасад отдаёт ту же модель');
});

await test('(б) узел с fallbackModel — attempt 2 берёт его, причина называет объявленный', () => {
  const node = { model: 'qwen3.8-flash', fallbackModel: 'deepseek-v4.1-flash' };
  const info = scheduleAttemptModelInfo(node, 2);
  assert.equal(info.model, 'deepseek-v4.1-flash', 'вторая попытка — объявленный fallback');
  assert.equal(info.source, 'fallback', 'источник — запасная');
  assert.match(info.reason, /объявленный fallbackModel/u, 'причина называет объявленный fallback');
  assert.match(info.reason, /deepseek-v4\.1-flash/u, 'причина называет модель');
});

await test('(в) без fallbackModel — DEFAULT_FALLBACK_MODEL, источник fallback', () => {
  const info = scheduleAttemptModelInfo({ model: 'qwen3.8-flash' }, 2);
  assert.equal(info.model, DEFAULT_FALLBACK_MODEL, 'вторая попытка — запасная константа');
  assert.equal(info.source, 'fallback', 'источник — запасная константа');
  assert.match(info.reason, /DEFAULT_FALLBACK_MODEL/u, 'причина называет константу');
  assert.equal(scheduleAttemptModel({ model: 'qwen3.8-flash' }, 2), DEFAULT_FALLBACK_MODEL, 'фасад не изменился');
});

await test('(г) fallback совпал с моделью узла — ULTIMATE_FALLBACK_MODEL, причина про совпадение', () => {
  const info = scheduleAttemptModelInfo({ model: 'glm-5.3-flash', fallbackModel: 'glm-5.3-flash' }, 2);
  assert.equal(info.model, ULTIMATE_FALLBACK_MODEL, 'та же мёртвая модель не повторяется');
  assert.equal(info.source, 'ultimate', 'источник — последняя надежда');
  assert.match(info.reason, /совпал с моделью узла/u, 'причина объясняет замену');
  assert.notEqual(info.model, 'glm-5.3-flash', 'та же мёртвая модель не повторяется');
});

await test('(д) scheduler.js реэкспортирует те же объекты и пишет источник в строку прогона', () => {
  assert.equal(scheduler.scheduleAttemptModel, scheduleAttemptModel,
    'имя scheduleAttemptModel — тот же объект из lib/schedule-attempt.js');
  assert.equal(scheduler.DEFAULT_FALLBACK_MODEL, DEFAULT_FALLBACK_MODEL,
    'имя DEFAULT_FALLBACK_MODEL — та же константа');
  assert.doesNotMatch(SCHEDULER_SOURCE, /export function scheduleAttemptModel\b/u,
    'тело функции вынесено, в scheduler.js его нет');
  assert.match(SCHEDULER_SOURCE, /attemptModelSource: attemptModel\.source/u,
    'строка прогона пишет источник модели');
  assert.match(SCHEDULER_SOURCE, /attemptModelReason: attemptModel\.reason/u,
    'строка прогона пишет причину замены');
});

for (const failure of failures) {
  console.error('FAIL ' + failure.name + ': ' + (failure.error && failure.error.message));
}
if (failures.length > 0) {
  console.error('SCHEDULE ATTEMPT MODEL FAILED: ' + failures.length + ' из ' + (passed + failures.length));
  process.exit(1);
}
console.log('SCHEDULE ATTEMPT MODEL OK: ' + passed + '/' + passed);
