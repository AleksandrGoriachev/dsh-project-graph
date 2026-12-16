/**
 * 0739: вердикт тестера при нескольких сводках лога.
 *
 * Отчёт tester-1 16.12 03:30 цитирует полный прогон (363/363) и следом
 * точечный (28/28); parseLogSummary брал последнее вхождение, и вердикт
 * 363/363 отвергался как расхождение с 28/28. Здесь держится сбор всех сводок
 * и приём вердикта при совпадении хотя бы с одной парой, строки драйвера
 * «TESTS FAILED: K из M», а также промпт про сводку только полного прогона.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  logSummaries,
  parseLogSummary,
  validateTesterVerdict,
} from '../lib/tester-verdict.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try {
    body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCHEDULER = fs.readFileSync(path.join(ROOT, 'lib', 'scheduler.js'), 'utf8');

test('полный 363/363 + точечный 28/28 при вердикте pass · 363/363 — ok, log 363/363', () => {
  const text = [
    'Полный прогон: `ℹ tests 363`, `ℹ pass 363`.',
    'Точечная проверка: `ℹ tests 28`, `ℹ pass 28`.',
    'Вердикт: pass · 363/363',
  ].join('\n');
  assert.deepEqual(logSummaries(text), [
    { tests: 363, pass: 363 },
    { tests: 28, pass: 28 },
  ], 'собраны не обе сводки по порядку');
  assert.deepEqual(parseLogSummary(text), { tests: 28, pass: 28 },
    'parseLogSummary должен сохранять последнее вхождение');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, true, 'отказ: ' + check.errors.join('; '));
  assert.deepEqual(check.errors, []);
  assert.deepEqual(check.log, { tests: 363, pass: 363 }, 'log не та совпавшая пара');
});

test('только точечный 28/28 при вердикте pass · 363/363 — отказ с числами обеих сторон', () => {
  const text = [
    'Точечная проверка: `ℹ tests 28`, `ℹ pass 28`.',
    'Вердикт: pass · 363/363',
  ].join('\n');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, false, 'расхождение принято');
  const message = check.errors.join('; ');
  assert.match(message, /не сходится со сводкой лога/u, 'нет причины расхождения: ' + message);
  assert.match(message, /363\/363/u, 'причина не называет вердикт: ' + message);
  assert.match(message, /28\/28/u, 'причина не называет сводку: ' + message);
});

test('несколько несогласных сводок: ошибка перечисляет все', () => {
  const text = [
    'Первая проверка: `ℹ tests 6`, `ℹ pass 6`.',
    'Вторая проверка: `ℹ tests 28`, `ℹ pass 28`.',
    'Вердикт: pass · 363/363',
  ].join('\n');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, false, 'расхождение принято');
  const message = check.errors.join('; ');
  assert.match(message, /363\/363/u, 'нет вердикта: ' + message);
  assert.match(message, /6\/6/u, 'нет первой сводки: ' + message);
  assert.match(message, /28\/28/u, 'нет второй сводки: ' + message);
});

test('драйвер «TESTS FAILED: 25 из 358» + голый fail — ok, 333/358', () => {
  const text = ['Итог драйвера: TESTS FAILED: 25 из 358', 'Вердикт: fail'].join('\n');
  assert.deepEqual(logSummaries(text), [{ tests: 358, pass: 333 }],
    'драйвер не дал пару 333/358');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, true, 'отказ: ' + check.errors.join('; '));
  assert.deepEqual(check.log, { tests: 358, pass: 333 });
});

test('драйвер + fail · 333/358 — ok', () => {
  const text = ['TESTS FAILED: 25 из 358', 'Вердикт: fail · 333/358'].join('\n');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, true, 'отказ: ' + check.errors.join('; '));
  assert.deepEqual(check.log, { tests: 358, pass: 333 });
});

test('драйвер + fail · 25/358 — отказ (драйвер даёт 333/358)', () => {
  const text = ['TESTS FAILED: 25 из 358', 'Вердикт: fail · 25/358'].join('\n');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, false, 'расхождение fail принято');
  const message = check.errors.join('; ');
  assert.match(message, /не сходится со сводкой лога/u, 'нет причины расхождения: ' + message);
  assert.match(message, /333\/358/u, 'причина не называет сводку: ' + message);
});

test('6/6 + 363/363 при вердикте pass · 363/363 — ok', () => {
  const text = [
    'Сначала: `ℹ tests 6`, `ℹ pass 6`.',
    'Потом: `ℹ tests 363`, `ℹ pass 363`.',
    'Вердикт: pass · 363/363',
  ].join('\n');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, true, 'отказ: ' + check.errors.join('; '));
  assert.deepEqual(check.log, { tests: 363, pass: 363 });
});

test('промпт тестера: сводка только полного прогона, точечные — без ℹ', () => {
  assert.ok(SCHEDULER.includes('только итогового полного прогона'),
    'промпт не требует сводку только полного прогона');
  assert.ok(SCHEDULER.includes('точечн'), 'промпт не говорит про точечные прогоны');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('TESTER VERDICT MULTI ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
