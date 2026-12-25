/**
 * 0736: вердикт тестера — inline-цитаты ℹ-строк, сводка драйвера и чистая
 * строка вердикта.
 *
 * Окно tester-1 16.12 03:30 процитировало `ℹ tests 363` и `ℹ pass 363` внутри
 * фразы в бэктиках — parseLogSummary искал строки целиком и отверг отчёт.
 * Отчёт 16.12 04:00 начинался «Verdict: fail. <рассуждения>», а чистый `fail`
 * стоял на 39-й строке; полный прогон через драйвер даёт только
 * «TESTS FAILED: 25 из 358» без общего ℹ-блока. Здесь держатся все три
 * исправления: inline-цитаты, строка драйвера (tests=M, pass=M-K), голый fail
 * и граница reportBodyOf по строке, целиком являющейся вердиктом.
 */
import assert from 'node:assert/strict';
import { parseLogSummary, parseVerdict, validateTesterVerdict } from '../lib/tester-verdict.js';
import { reportBodyOf } from '../lib/report-body.js';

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

test('inline-цитата в бэктиках: `ℹ tests 363`, `ℹ pass 363` + pass 363/363 — ok', () => {
  const text = [
    'В логе полного прогона есть `ℹ tests 363` и `ℹ pass 363` — обе строки дословно.',
    'Вердикт: pass · 363/363',
  ].join('\n');
  assert.deepEqual(parseLogSummary(text), { tests: 363, pass: 363 }, 'inline-цитата не прочитана');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, true, 'отказ: ' + check.errors.join('; '));
  assert.deepEqual(check.errors, []);
  assert.deepEqual(check.log, { tests: 363, pass: 363 });
  assert.deepEqual(check.verdict, { status: 'pass', pass: 363, total: 363 });
});

test('inline-цитаты: берётся последнее вхождение по отчёту', () => {
  const text = [
    'Сначала в логе было `ℹ tests 4` и `ℹ pass 4`.',
    'Итог полного набора: `ℹ tests 363`, `ℹ pass 363`.',
  ].join('\n');
  assert.deepEqual(parseLogSummary(text), { tests: 363, pass: 363 }, 'взято не последнее вхождение');
});

test('строка драйвера «TESTS FAILED: 25 из 358» + голый fail — ok, tests 358, pass 333', () => {
  const text = ['Итог драйвера: TESTS FAILED: 25 из 358', 'Вердикт: fail'].join('\n');
  assert.deepEqual(parseLogSummary(text), { tests: 358, pass: 333 }, 'сводка драйвера не прочитана');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, true, 'отказ: ' + check.errors.join('; '));
  assert.deepEqual(check.log, { tests: 358, pass: 333 });
  assert.deepEqual(check.verdict, { status: 'fail', pass: null, total: null });
});

test('fail · 333/358 + драйвер — ok (25 — упавшие, сводка даёт pass 333/358)', () => {
  const text = ['TESTS FAILED: 25 из 358', 'Вердикт: fail · 333/358'].join('\n');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, true, 'отказ: ' + check.errors.join('; '));
  assert.deepEqual(check.log, { tests: 358, pass: 333 });
  assert.deepEqual(check.verdict, { status: 'fail', pass: 333, total: 358 });
});

test('fail · 25/358 + драйвер — отказ: 25 ≠ pass 333 из сводки драйвера', () => {
  const text = ['TESTS FAILED: 25 из 358', 'Вердикт: fail · 25/358'].join('\n');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, false, 'расхождение чисел fail принято');
  assert.match(check.errors.join('; '), /не сходится со сводкой лога/u);
  assert.match(check.errors.join('; '), /333\/358/u, 'причина не называет сводку: ' + check.errors.join('; '));
});

test('ℹ-цитаты приоритетнее строки драйвера', () => {
  const text = [
    'В логе: `ℹ tests 4`, `ℹ pass 4`.',
    'TESTS FAILED: 25 из 358',
  ].join('\n');
  assert.deepEqual(parseLogSummary(text), { tests: 4, pass: 4 }, 'драйвер перебил ℹ-цитаты');
});

test('голый fail без сводки — ошибка «нет строк сводки»', () => {
  const check = validateTesterVerdict('Вердикт: fail');
  assert.equal(check.ok, false, 'fail без цитаты принят');
  assert.equal(check.errors.length, 1, 'причин: ' + check.errors.join('; '));
  assert.equal(check.errors[0], 'в отчёте нет строк сводки лога (ℹ tests N / ℹ pass M)');
});

test('pass · 4/4 при inline-цитате 363/363 — ошибка расхождения', () => {
  const text = [
    'В логе: `ℹ tests 363`, `ℹ pass 363`.',
    'Вердикт: pass · 4/4',
  ].join('\n');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, false, 'расхождение accepted');
  const message = check.errors.join('; ');
  assert.match(message, /не сходится со сводкой лога/u, 'нет причины расхождения: ' + message);
  assert.match(message, /4\/4/u, 'причина не называет вердикт: ' + message);
  assert.match(message, /363\/363/u, 'причина не называет сводку: ' + message);
});

test('голый pass без дробей — нет вердикта', () => {
  const text = ['В логе: `ℹ tests 4`, `ℹ pass 4`.', 'Вердикт: pass'].join('\n');
  assert.deepEqual(parseVerdict(text), { status: null, pass: null, total: null },
    'голый pass принят за вердикт');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, false, 'голый pass принят');
  assert.match(check.errors.join('; '), /нет вердикта/u);
});

test('plain-строки без ℹ — прежний фолбэк', () => {
  const text = ['tests 5', 'pass 4', 'Вердикт: fail · 4/5'].join('\n');
  assert.deepEqual(parseLogSummary(text), { tests: 5, pass: 4 }, 'plain-фолбэк сломан');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, true, 'отказ: ' + check.errors.join('; '));
  assert.deepEqual(check.log, { tests: 5, pass: 4 });
});

test('TAP «# tests 6» / «# fail 0» не читается', () => {
  const text = ['# tests 6', '# pass 6', '# fail 0', 'Вердикт: fail'].join('\n');
  assert.deepEqual(parseLogSummary(text), { tests: null, pass: null }, 'TAP-строки приняты за сводку');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, false, 'fail без сводки принят');
  assert.equal(check.errors[0], 'в отчёте нет строк сводки лога (ℹ tests N / ℹ pass M)');
});

test('reportBodyOf: «Verdict: fail. <рассуждения>…\\nfail» → body «fail»', () => {
  const lines = [
    'Verdict: fail. The summary lines from the log: рассуждения модели о сводке.',
    'Ещё одна строка рассуждений.',
    'fail',
  ];
  const result = reportBodyOf(lines.join('\n'));
  assert.equal(result.reason, 'verdict', 'причина: ' + result.reason);
  assert.equal(result.body, 'fail', 'тело не «fail»: ' + JSON.stringify(result.body));
  assert.equal(result.stripped, lines[0].length + 1 + lines[1].length + 1,
    'граница не на чистой строке вердикта');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('TESTER VERDICT INLINE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
