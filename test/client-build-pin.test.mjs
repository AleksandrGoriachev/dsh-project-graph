/**
 * 0677: страж метки сборки панели. Метка `CLIENT_BUILD` объявлена в
 * lib/client.js; тесты не привязываются к её конкретному значению — только
 * формат (ровно четыре цифры) и нижняя граница 568 (первая метка с уборщиком
 * сессий). Возврат литерала (`"0NNN"` в проверке исходника, `CLIENT_BUILD ===
 * "0NNN"`, assert.equal с меткой) краснит страж: exit 1.
 *
 * 0678: белая карта известного долга удалена — исключений больше нет, любой
 * литерал метки в любом тесте краснит страж, включая janitor-config-wiring.
 * Печать строки про долг убрана. Сам страж из перечисления исключён: он по
 * определению упоминает метку; вместо этого он проверяет себя отдельно —
 * белая карта и печать долга не должны вернуться в него самого.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const SELF = path.basename(fileURLToPath(import.meta.url));
const CLIENT = fs.readFileSync(path.join(REPO, 'lib', 'client.js'), 'utf8');
const MIN_BUILD = 568;
const DECLARATION = /const CLIENT_BUILD = "([^"]*)";/u;
const QUOTED_BUILD = /["'`]0\d{3}["'`]/u;
const EQUAL_BUILD = /assert\.(?:strictEqual|equal)\s*\([^)\n]*["'`]0\d{3}["'`]/u;
const SELF_SOURCE = fs.readFileSync(path.join(HERE, SELF), 'utf8');

/*
 * 0678: белая карта удалена навсегда. Токены собираются из частей, чтобы сама
 * проверка не находила себя в исходнике стража; убрать её молча нельзя — без
 * неё возврат карты и печати долга остались бы зелёными.
 */
const WHITE_CARD = 'KNOWN' + '_DEBT';
const DEBT_NOTICE = 'ДОЛГ ВНЕ' + ' КОНТРАКТА';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

/** Строки, где метка сравнивается с литералом: упомянут CLIENT_BUILD и есть "0NNN". */
function literalPins(source) {
  return source.split('\n').filter((line) => line.includes('CLIENT_BUILD') && QUOTED_BUILD.test(line));
}

const TESTS = fs.readdirSync(HERE)
  .filter((name) => name.endsWith('.test.mjs') && name !== SELF)
  .map((name) => ({ name, source: fs.readFileSync(path.join(HERE, name), 'utf8') }))
  .filter((file) => file.source.includes('CLIENT_BUILD'));

test('метка сборки: объявление, ровно четыре цифры, не ниже 568', () => {
  const found = DECLARATION.exec(CLIENT);
  assert.ok(found, 'в lib/client.js нет объявления const CLIENT_BUILD = "<метка>";');
  assert.match(found[1], /^\d{4}$/u, 'метка сборки не из четырёх цифр: ' + found[1]);
  assert.ok(Number(found[1]) >= MIN_BUILD,
    'метка сборки откатилась ниже ' + MIN_BUILD + ': ' + found[1]);
});

test('janitor-node: нет сравнения метки с литералом', () => {
  const file = TESTS.find((item) => item.name === 'janitor-node.test.mjs');
  assert.ok(file, 'test/janitor-node.test.mjs должен упоминать CLIENT_BUILD');
  assert.deepEqual(literalPins(file.source).map((line) => line.trim()), [],
    'в janitor-node вернулся литерал метки');
  assert.equal(EQUAL_BUILD.test(file.source), false,
    'в janitor-node assert.equal с литералом метки');
});

test('все тесты, упоминающие метку, не сравнивают её с литералом', () => {
  const problems = [];
  for (const file of TESTS) {
    const pins = literalPins(file.source);
    if (pins.length > 0) problems.push(file.name + ': литерал метки ×' + pins.length);
    if (EQUAL_BUILD.test(file.source)) problems.push(file.name + ': assert.equal с литералом метки');
  }
  assert.deepEqual(problems, [], problems.join('; '));
});

test('перечисление тестов с меткой не пусто и каждый проверяется', () => {
  assert.ok(TESTS.length > 0, 'перечисление тестов с CLIENT_BUILD пусто');
  for (const file of TESTS) {
    assert.ok(file.source.includes('CLIENT_BUILD'), file.name + ': в перечислении нет упоминания метки');
  }
});

test('белой карты нет: страж не содержит исключений и печати долга', () => {
  assert.equal(SELF_SOURCE.includes(WHITE_CARD), false,
    'в страж вернулась белая карта (' + WHITE_CARD + ')');
  assert.equal(SELF_SOURCE.includes(DEBT_NOTICE), false,
    'в страж вернулась печать «' + DEBT_NOTICE + '»');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('CLIENT BUILD PIN ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
