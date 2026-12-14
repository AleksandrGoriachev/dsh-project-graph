/**
 * 0723: граница отчёта — строка с меткой «Вердикт:», а не первое голое «fail».
 *
 * Живой docs/tester/2026-12-14.md: 13-я строка — голый «fail» в цитате
 * черновика, 39-я — настоящий «**Вердикт: fail**». reportBodyOf обязан
 * предпочесть метку; голая строка — запасной путь, когда метки нет во всём
 * тексте. Живой файл здесь не переписывается — проверка на строке-копии.
 */
import assert from 'node:assert/strict';
import { reportBodyOf } from '../lib/report-body.js';

const LABEL = '**Вердикт: fail** (exit 1, первое падение названо: api-default-consumes, 249 !== 248).';

/** Живой случай: строки 1–12 — рассуждения, 13-я — голый fail из цитаты, 39-я — метка. */
const LIVE_LINES = [];
for (let i = 1; i <= 12; i += 1) LIVE_LINES.push('Рассуждение ' + i + ': разбираю лог прогона.');
LIVE_LINES.push('fail');
for (let i = 14; i <= 38; i += 1) LIVE_LINES.push('Рассуждение ' + i + ': черновик отчёта и улики.');
LIVE_LINES.push(LABEL);
LIVE_LINES.push('**Команда:** `node tools/test.mjs` — **exit 1**.');

/** Смещение начала строки с индексом index (0-based) в склеенном через \n тексте. */
function offsetOfLine(lines, index) {
  return lines.slice(0, index).join('\n').length + (index === 0 ? 0 : 1);
}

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

test('живой случай: граница на 39-й строке с меткой, а не на 13-й голой fail', () => {
  const text = LIVE_LINES.join('\n');
  const result = reportBodyOf(text);
  assert.equal(result.reason, 'verdict-label', 'причина: ' + result.reason);
  assert.equal(result.stripped, offsetOfLine(LIVE_LINES, 38), 'граница не на 39-й строке');
  assert.equal(result.body, LIVE_LINES.slice(38).join('\n'), 'тело начинается не с метки');
  assert.ok(result.body.startsWith('**Вердикт: fail**'), 'первая строка тела — не метка');
  assert.ok(!result.body.includes('\nfail\n'), 'голая fail из цитаты осталась в теле');
});

test('текст только с голым fail — метки нет, работает запасной verdict', () => {
  const text = ['Проверял прогон.', 'fail', 'первое падение: api-default-consumes'].join('\n');
  const result = reportBodyOf(text);
  assert.equal(result.reason, 'verdict', 'причина: ' + result.reason);
  assert.equal(result.body, 'fail\nпервое падение: api-default-consumes', 'тело не с голой строки');
  assert.equal(result.stripped, 'Проверял прогон.\n'.length, 'stripped: ' + result.stripped);
});

test('метка и голая fail до неё — метка побеждает', () => {
  const lines = ['fail', 'между ними рассуждения', '**Вердикт: pass · 363/363**', 'ℹ tests 363'];
  const result = reportBodyOf(lines.join('\n'));
  assert.equal(result.reason, 'verdict-label', 'причина: ' + result.reason);
  assert.equal(result.stripped, offsetOfLine(lines, 2), 'граница не на строке с меткой');
  assert.equal(result.body, '**Вердикт: pass · 363/363**\nℹ tests 363', 'метка не стала границей');
});

test('варианты метки: Verdict:, вердикт:, «Вердикт —», **-обёртка — все граница', () => {
  const variants = ['Verdict: pass', 'verdict: fail', '**Вердикт — успех**', '**Вердикт: pass · 363/363**'];
  for (const label of variants) {
    const result = reportBodyOf('fail\n' + label);
    assert.equal(result.reason, 'verdict-label', 'метка ' + JSON.stringify(label) + ': ' + result.reason);
    assert.equal(result.body, label, 'тело для ' + JSON.stringify(label) + ': ' + JSON.stringify(result.body));
    assert.equal(result.stripped, 'fail\n'.length, 'stripped для ' + JSON.stringify(label));
  }
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('REPORT BODY LABEL ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
