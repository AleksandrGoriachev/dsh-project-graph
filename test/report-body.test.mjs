/**
 * 0722/0723: файл отчёта тестера начинается с вердикта, а не с рассуждений модели.
 *
 * Живой docs/tester/2026-12-14.md начинался с 26 строк «The last pg-runs dirs…»,
 * вердикт стоял на 39-й строке. reportBodyOf отрезает преамбулу до вердикта;
 * без вердикта текст пишется как есть (ничего не теряем молча).
 *
 * 0723: приоритет у строки с меткой «Вердикт:» (причина 'verdict-label'); голая
 * строка pass/fail — запасной путь (причина 'verdict'), только если метки нет.
 *
 * Проверяется чистый разбор: рассуждения + вердикт в разной обёртке, текст без
 * вердикта, пустой текст и текст, который уже начинается с вердикта.
 */
import assert from 'node:assert/strict';
import { reportBodyOf } from '../lib/report-body.js';

const REASONING = [
  'The last pg-runs dirs are 04:17 — hmm, that seems too early if ui-ergonomics was the last suite.',
  'Actually the ordering: suites run alphabetically; the newest pg-runs dirs are 04:17.',
  'Fine — I will report the start time and note the end was not logged.',
].join('\n');

const AFTER = REASONING.length + 1;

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

/**
 * Общий случай: тело начинается с вердикта, преамбулы нет, отрезано ровно AFTER.
 * `reason` — ожидаемая причина: 'verdict-label' для метки, 'verdict' для голой строки.
 */
function assertCut(text, expected, reason) {
  const result = reportBodyOf(text);
  assert.equal(result.reason, reason, 'причина не ' + reason + ': ' + result.reason);
  assert.equal(result.body, expected, 'тело не с вердикта: ' + JSON.stringify(result.body));
  assert.equal(result.body.split(/\r?\n/u)[0].trim(), expected.split(/\r?\n/u)[0].trim(),
    'первая строка тела — не вердикт');
  assert.ok(!result.body.includes('The last pg-runs'), 'рассуждения остались в теле');
  assert.equal(result.stripped, AFTER, 'отрезано символов: ' + result.stripped + ', ждём ' + AFTER);
}

test('рассуждения + «**Вердикт: fail**» — граница по метке (verdict-label)', () => {
  assertCut(REASONING + '\n**Вердикт: fail**', '**Вердикт: fail**', 'verdict-label');
});

test('рассуждения + «fail» — голая строка как запасной путь (verdict)', () => {
  assertCut(REASONING + '\nfail', 'fail', 'verdict');
});

test('рассуждения + «PASS · 363/363» — тело с вердикта, улики после него сохранены', () => {
  assertCut(REASONING + '\nPASS · 363/363\nℹ tests 363\nℹ pass 363',
    'PASS · 363/363\nℹ tests 363\nℹ pass 363', 'verdict');
});

test('рассуждения + «Вердикт: успех» — русская метка тоже граница (verdict-label)', () => {
  assertCut(REASONING + '\nВердикт: успех', 'Вердикт: успех', 'verdict-label');
});

test('без вердикта — текст как есть и причина verdict-not-found', () => {
  const text = ['Прогон полного набора', '- node tools/test.mjs: exit 0', '- первое падение: нет'].join('\n');
  const result = reportBodyOf(text);
  assert.equal(result.reason, 'verdict-not-found', 'причина: ' + result.reason);
  assert.equal(result.body, text, 'текст без вердикта потерян');
  assert.equal(result.stripped, 0, 'нечего отрезать, а stripped: ' + result.stripped);
});

test('слово вердикта не в начале строки — это не вердикт', () => {
  const text = 'первое падение: нет; повторный прогон: pass';
  const result = reportBodyOf(text);
  assert.equal(result.reason, 'verdict-not-found', 'вердикт найден не в начале строки');
  assert.equal(result.body, text, 'текст потерян');
});

test('пустой текст — пустое тело и причина empty', () => {
  for (const text of ['', '   ', '\n\n\t\n', null, undefined]) {
    const result = reportBodyOf(text);
    assert.equal(result.reason, 'empty', 'причина для ' + JSON.stringify(text) + ': ' + result.reason);
    assert.equal(result.body, '', 'тело пустое');
    assert.equal(result.stripped, 0, 'stripped для пустого текста: ' + result.stripped);
  }
});

test('без преамбулы — текст не меняется, stripped 0', () => {
  const text = '**Вердикт: pass · 363/363**\nℹ tests 363\nℹ pass 363';
  const result = reportBodyOf(text);
  assert.equal(result.reason, 'verdict-label', 'причина: ' + result.reason);
  assert.equal(result.body, text, 'текст с вердикта в первой строке изменён');
  assert.equal(result.stripped, 0, 'отрезано символов: ' + result.stripped);
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('REPORT BODY ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
