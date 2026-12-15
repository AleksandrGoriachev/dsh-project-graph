/**
 * 0727: семантика пары «<previous> + 2.8.<n>» в lib/pair-facts.js.
 * Многострочный факт собирается по блоку; claim без чисел своего тега и
 * «не ожидается» вместо ожидания краснеют.
 * 0729: факт привязан к блоку с тегом v<previous>; числа без своего тега
 * (и тег из другого пункта) claim не закрывают.
 */
import assert from 'node:assert/strict';
import { pairFactState } from '../lib/pair-facts.js';

const PREVIOUS = '1.0.121';

function state(lines) {
  return pairFactState({ section: lines.join('\n'), previous: PREVIOUS });
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('многострочный факт: pair-smoke 8/8 и gate 77/77 на разных строках', () => {
  const result = state([
    '- **Пара 1.0.121 + 2.8.19 — проверка проведена.**',
    '- **Живая пара 1.0.121 + 2.8.19: числа.** Проба `pair-smoke` — все проверки,',
    '  8/8;',
    '  gate',
    '  77/77 на дереве тега `v1.0.121`.',
  ]);
  assert.equal(result.ok, true, result.problem || '');
  assert.equal(result.kind, 'fact');
});

test('claim «проверка проведена» без чисел — провал', () => {
  const result = state(['- **Пара 1.0.121 + 2.8.19 — проверка проведена.** Дата проверки — 14.12.2026.']);
  assert.equal(result.ok, false);
  assert.equal(result.problem, 'проверка проведена без чисел своего тега');
});

test('только «не ожидается» без чисел и без ожидания — провал', () => {
  const result = state(['- **Пара 1.0.121 + 2.8.18 — отдельной проверки не ожидается.** Дата — 14.12.2026.']);
  assert.equal(result.ok, false);
  assert.equal(result.problem, 'нет ни факта пары с числами, ни маркера ожидания');
});

test('claim вместе с «не ожидается» без чисел — провал', () => {
  const result = state([
    '- **Пара 1.0.121 + 2.8.19 — проверка проведена.** Пара 1.0.121 + 2.8.18 — отдельной проверки не ожидается. Дата — 14.12.2026.',
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.problem, 'проверка проведена без чисел своего тега');
});

test('ожидание с датой без чисел — ok/waiting', () => {
  const result = state(['- **Пара 1.0.121 + 2.8.19 — проверка ожидается.** Запрос — 14.12.2026.']);
  assert.equal(result.ok, true, result.problem || '');
  assert.equal(result.kind, 'waiting');
});

test('ожидание без даты — провал', () => {
  const result = state(['- **Пара 1.0.121 + 2.8.19 — проверка ожидается.**']);
  assert.equal(result.ok, false);
  assert.equal(result.problem, 'в ожидании нет даты запроса');
});

test('ожидание с посторонним числом — провал', () => {
  const result = state(['- **Пара 1.0.121 + 2.8.19 — проверка ожидается.** Запрос — 14.12.2026, попыток 3.']);
  assert.equal(result.ok, false);
  assert.match(String(result.problem), /маркер ожидания не должен содержать чисел/u);
});

test('факт и ожидание одновременно — провал', () => {
  const result = state([
    '- **Пара 1.0.121 + 2.8.19 — проверка проведена.**',
    '- **Пара 1.0.121 + 2.8.19 — проверка ожидается.** Запрос — 14.12.2026.',
    '- **Живая пара: числа.** `pair-smoke`',
    '  8/8;',
    '  gate',
    '  77/77 на дереве тега `v1.0.121`.',
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.problem, 'ожидание пары с числами');
});

test('числа есть, но без v<previous> в том же блоке — провал', () => {
  const result = state([
    '- **Пара 1.0.121 + 2.8.19 — проверка проведена.**',
    '- **Живая пара: числа.** Проба `pair-smoke` — все проверки,',
    '  8/8;',
    '  gate',
    '  77/77 на дереве тега `v1.0.120`.',
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.problem, 'проверка проведена без чисел своего тега');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('PAIR FACTS FAILED: ' + passed + '/' + (passed + failures.length));
  process.exit(1);
}
console.log('PAIR FACTS OK: ' + passed + '/' + passed);
