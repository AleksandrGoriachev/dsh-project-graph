/**
 * 0723/0736: граница отчёта — строка с меткой «Вердикт:» (целиком вердикт),
 * а не первое голое «fail».
 *
 * Живой docs/tester/2026-12-14.md: 13-я строка — голый «fail» в цитате
 * черновика, 39-я — настоящий «**Вердикт: fail**». reportBodyOf обязан
 * предпочесть метку; голая строка — запасной путь, когда метки нет во всём
 * тексте. С 0736 границей служит только строка, ЦЕЛИКОМ являющаяся вердиктом:
 * метка с хвостом рассуждений — префиксный фолбэк, он уступает голой строке.
 * Живой файл здесь не переписывается — проверка на строке-копии.
 */
import assert from 'node:assert/strict';
import { reportBodyOf } from '../lib/report-body.js';

const LABEL = '**Вердикт: fail**';
const LABEL_TAIL = '**Вердикт: fail** (exit 1, первое падение названо: api-default-consumes, 249 !== 248).';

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

test('живой случай: метка-целиком на 39-й строке побеждает голую fail на 13-й', () => {
  const text = LIVE_LINES.join('\n');
  const result = reportBodyOf(text);
  assert.equal(result.reason, 'verdict-label', 'причина: ' + result.reason);
  assert.equal(result.stripped, offsetOfLine(LIVE_LINES, 38), 'граница не на 39-й строке');
  assert.equal(result.body, LIVE_LINES.slice(38).join('\n'), 'тело начинается не с метки');
  assert.ok(result.body.startsWith('**Вердикт: fail**'), 'первая строка тела — не метка');
  assert.ok(!result.body.includes('\nfail\n'), 'голая fail из цитаты осталась в теле');
});

test('метка с хвостом не «целиком»: граница — голая fail на 13-й строке', () => {
  const lines = LIVE_LINES.slice();
  lines[38] = LABEL_TAIL;
  const result = reportBodyOf(lines.join('\n'));
  assert.equal(result.reason, 'verdict', 'причина: ' + result.reason);
  assert.equal(result.stripped, offsetOfLine(lines, 12), 'граница не на 13-й строке');
  assert.equal(result.body.split(/\r?\n/u)[0], 'fail', 'тело не с голой fail');
  assert.ok(result.body.includes(LABEL_TAIL), 'префиксная метка потеряна из тела');
});

test('«Verdict: fail. <рассуждения>» сверху — не граница, чистая fail внизу', () => {
  const lines = [
    'Verdict: fail. The summary lines from the log: сначала рассуждения модели.',
    'Ещё одна строка рассуждений о сводке.',
    'fail',
  ];
  const result = reportBodyOf(lines.join('\n'));
  assert.equal(result.reason, 'verdict', 'причина: ' + result.reason);
  assert.equal(result.stripped, offsetOfLine(lines, 2), 'граница не на чистой fail');
  assert.equal(result.body, 'fail', 'тело не равно чистой строке: ' + JSON.stringify(result.body));
});

test('текст только с голым fail — метки нет, работает запасной verdict', () => {
  const text = ['Проверял прогон.', 'fail', 'первое падение: api-default-consumes'].join('\n');
  const result = reportBodyOf(text);
  assert.equal(result.reason, 'verdict', 'причина: ' + result.reason);
  assert.equal(result.body, 'fail\nпервое падение: api-default-consumes', 'тело не с голой строки');
  assert.equal(result.stripped, 'Проверял прогон.\n'.length, 'stripped: ' + result.stripped);
});

test('метка-целиком и голая fail до неё — метка побеждает', () => {
  const lines = ['fail', 'между ними рассуждения', '**Вердикт: pass · 363/363**', 'ℹ tests 363'];
  const result = reportBodyOf(lines.join('\n'));
  assert.equal(result.reason, 'verdict-label', 'причина: ' + result.reason);
  assert.equal(result.stripped, offsetOfLine(lines, 2), 'граница не на строке с меткой');
  assert.equal(result.body, '**Вердикт: pass · 363/363**\nℹ tests 363', 'метка не стала границей');
});

test('метка-целиком побеждает голую fail и с точкой/вариантами Verdict:', () => {
  const variants = ['Verdict: pass', 'verdict: fail', '**Вердикт: fail.**', '**Вердикт: pass · 363/363**'];
  for (const label of variants) {
    const result = reportBodyOf('fail\n' + label);
    assert.equal(result.reason, 'verdict-label', 'метка ' + JSON.stringify(label) + ': ' + result.reason);
    assert.equal(result.body, label, 'тело для ' + JSON.stringify(label) + ': ' + JSON.stringify(result.body));
    assert.equal(result.stripped, 'fail\n'.length, 'stripped для ' + JSON.stringify(label));
  }
});

test('префиксная метка — фолбэк, когда строки-вердикта целиком нет', () => {
  const variants = ['**Вердикт — успех**', LABEL_TAIL];
  for (const label of variants) {
    const prefix = 'Прогон завершён.\n';
    const result = reportBodyOf(prefix + label);
    assert.equal(result.reason, 'verdict-label', 'метка ' + JSON.stringify(label) + ': ' + result.reason);
    assert.equal(result.body, label, 'тело для ' + JSON.stringify(label) + ': ' + JSON.stringify(result.body));
    assert.equal(result.stripped, prefix.length, 'stripped для ' + JSON.stringify(label));
  }
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('REPORT BODY LABEL ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
