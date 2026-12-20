/**
 * 0711: вердикт тестировщика принимается только числами из сводки лога.
 *
 * Окно tester-1 13.12 03:30 закрылось done с вердиктом «pass · 60/60», хотя в
 * логе полного прогона «ℹ tests 363», «ℹ pass 363»: число выдумано (57 файлов
 * + 3). Страж держит оба случая: совпадающее число принимается, выдуманное —
 * отвергается с причиной, где названы и вердикт, и сводка. Отдельно держится
 * цитата: без обеих строк сводки вердикт не принимается вовсе.
 */
import assert from 'node:assert/strict';
import { parseLogSummary, parseVerdict, validateTesterVerdict } from '../lib/tester-verdict.js';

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

/** Сводка лога, которую цитирует отчёт: полный прогон 363/363. */
const LOG_363 = ['ℹ tests 363', 'ℹ pass 363'].join('\n');

/** Отчёт тестировщика: текст, цитата сводки (если дана) и вердикт. */
function report(verdict, summary = LOG_363) {
  const lines = ['Прогон полного набора', '- node tools/test.mjs: exit 0', '- первое падение: нет'];
  if (summary) lines.push(summary);
  lines.push('Вердикт: ' + verdict);
  return lines.join('\n');
}

test('сводка лога: строки ℹ tests/ℹ pass читаются, символ и регистр вольные', () => {
  assert.deepEqual(parseLogSummary(LOG_363), { tests: 363, pass: 363 });
  assert.deepEqual(parseLogSummary('i tests 7\nI pass 7'), { tests: 7, pass: 7 }, 'без ℹ, регистр i');
  assert.deepEqual(parseLogSummary('tests 5\npass 4'), { tests: 5, pass: 4 }, 'строки без символа');
  assert.deepEqual(parseLogSummary('- `ℹ tests 12`\n- `ℹ pass 12`'), { tests: 12, pass: 12 },
    'цитата в списке и обратных кавычках');
  assert.deepEqual(parseLogSummary('сводки нет'), { tests: null, pass: null }, 'без сводки — null');
  assert.deepEqual(parseLogSummary('ℹ tests 363'), { tests: 363, pass: null }, 'одна строка — половина цитаты');
  assert.deepEqual(parseLogSummary(null), { tests: null, pass: null }, 'не строка — пусто');
});

test('вердикт: «pass · X/Y» и «pass X/Y»', () => {
  assert.deepEqual(parseVerdict('Вердикт: pass · 363/363'), { status: 'pass', pass: 363, total: 363 });
  assert.deepEqual(parseVerdict('Вердикт: pass 60/60'), { status: 'pass', pass: 60, total: 60 }, 'без точки');
  assert.deepEqual(parseVerdict('fail · 360/363'), { status: 'fail', pass: 360, total: 363 }, 'fail');
  assert.deepEqual(parseVerdict('ℹ pass 363'), { status: null, pass: null, total: null },
    'строка сводки — не вердикт');
  assert.deepEqual(parseVerdict(''), { status: null, pass: null, total: null });
});

test('0711 TAP выше сводки: строки # tests 6 / # fail 0 не читаются, берётся ℹ-блок 363', () => {
  const text = [
    'Вложенный прогон (TAP):',
    '# tests 6',
    '# pass 6',
    '# fail 0',
    'Итог полного прогона:',
    'ℹ tests 363',
    'ℹ pass 363',
    'Вердикт: pass · 363/363',
  ].join('\n');
  assert.deepEqual(parseLogSummary(text), { tests: 363, pass: 363 }, 'взято 6 из TAP-блока');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, true, 'отказ: ' + check.errors.join('; '));
});

test('0711 только TAP-блок: # tests 6 — не сводка, вердикт 6/6 отвергнут', () => {
  const text = ['# tests 6', '# fail 0', 'Вердикт: pass · 6/6'].join('\n');
  assert.deepEqual(parseLogSummary(text), { tests: null, pass: null }, 'TAP-строки приняты за сводку');
  const check = validateTesterVerdict(text);
  assert.equal(check.ok, false, 'вердикт 6/6 принят без сводки репортера');
  assert.equal(check.errors[0], 'в отчёте нет строк сводки лога (ℹ tests N / ℹ pass M)');
});

test('0711 несколько ℹ-блоков: берётся последний', () => {
  const text = ['ℹ tests 6', 'ℹ pass 6', 'ℹ tests 363', 'ℹ pass 363', 'Вердикт: pass · 363/363'].join('\n');
  assert.deepEqual(parseLogSummary(text), { tests: 363, pass: 363 }, 'взят не последний ℹ-блок');
  assert.equal(validateTesterVerdict(text).ok, true);
});

test('0711 совпадающее число: «pass · 363/363» + цитаты 363/363 — принят', () => {
  const check = validateTesterVerdict(report('pass · 363/363'));
  assert.equal(check.ok, true, 'отказ: ' + check.errors.join('; '));
  assert.deepEqual(check.errors, []);
  assert.deepEqual(check.log, { tests: 363, pass: 363 });
  assert.deepEqual(check.verdict, { status: 'pass', pass: 363, total: 363 });
});

test('0711 выдуманное число: «pass · 60/60» при сводке 363/363 — отказ с расхождением', () => {
  const check = validateTesterVerdict(report('pass · 60/60'));
  assert.equal(check.ok, false, 'выдуманное число принято');
  const message = check.errors.join('; ');
  assert.match(message, /не сходится со сводкой лога/u, 'нет причины про расхождение: ' + message);
  assert.match(message, /60\/60/u, 'причина не называет вердикт: ' + message);
  assert.match(message, /363\/363/u, 'причина не называет сводку лога: ' + message);
});

test('0711 вердикт без цитат сводки — отказ', () => {
  const check = validateTesterVerdict(report('pass · 363/363', ''));
  assert.equal(check.ok, false, 'вердикт без цитаты принят');
  assert.equal(check.errors[0], 'в отчёте нет строк сводки лога (ℹ tests N / ℹ pass M)');
});

test('0711 одна строка сводки — цитаты нет, отказ', () => {
  const check = validateTesterVerdict(report('pass · 363/363', 'ℹ tests 363'));
  assert.equal(check.ok, false, 'одной строки сводки хватило');
  assert.match(check.errors.join('; '), /нет строк сводки лога/u);
});

test('0711 fail с совпадающими числами: «fail · 360/363» + цитаты 360/363 — принят', () => {
  const check = validateTesterVerdict(report('fail · 360/363', ['ℹ tests 363', 'ℹ pass 360'].join('\n')));
  assert.equal(check.ok, true, 'отказ: ' + check.errors.join('; '));
  assert.deepEqual(check.verdict, { status: 'fail', pass: 360, total: 363 });
});

test('0711 pass с потерями: «pass · 360/363» при сводке 360/363 — отказ', () => {
  const check = validateTesterVerdict(report('pass · 360/363', ['ℹ tests 363', 'ℹ pass 360'].join('\n')));
  assert.equal(check.ok, false, 'частичный pass принят');
  assert.match(check.errors.join('; '), /частичн/u, 'нет причины про неполный pass');
});

test('0711 мусор без сводки и вердикта — отказ', () => {
  const check = validateTesterVerdict('всё хорошо, тесты прошли, замечаний нет');
  assert.equal(check.ok, false, 'мусор принят');
  assert.equal(check.errors.length, 2, 'причин две: ' + check.errors.join('; '));
  assert.match(check.errors.join('; '), /сводки лога/u);
  assert.match(check.errors.join('; '), /нет вердикта/u);
  assert.equal(validateTesterVerdict(undefined).ok, false, 'не строка — отказ');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('TESTER VERDICT ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
