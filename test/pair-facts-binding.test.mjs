/**
 * 0729: факт пары привязан к блоку своего тега.
 * Числа пары и тег v<previous> обязаны стоять в одном пункте/абзаце:
 * чужие числа и тег из другого пункта claim не закрывают. Ожидание — дата
 * без чисел; ожидание с числовым блоком краснеет.
 */
import assert from 'node:assert/strict';
import { pairFactState } from '../lib/pair-facts.js';

function state(previous, lines) {
  return pairFactState({ section: lines.join('\n'), previous });
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('claim 1.0.122 не закрывается числами пары 1.0.121 (чужой тег)', () => {
  const result = state('1.0.122', [
    '- **Пара 1.0.122 + 2.8.19 — проверка проведена.**',
    '- **Живая пара 1.0.121 + 2.8.19: числа.** Проба `pair-smoke` — 8/8;',
    '  gate — 77/77 на дереве тега `v1.0.121`.',
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.problem, 'проверка проведена без чисел своего тега');
});

test('claim 1.0.122 закрывается блоком с v1.0.122 и обоими счетами', () => {
  const result = state('1.0.122', [
    '- **Пара 1.0.122 + 2.8.19 — проверка проведена.**',
    '- **Живая пара 1.0.122 + 2.8.19: числа.** Проба `pair-smoke` —',
    '  8/8;',
    '  gate',
    '  77/77 на дереве тега `v1.0.122`.',
  ]);
  assert.equal(result.ok, true, result.problem || '');
  assert.equal(result.kind, 'fact');
});

test('числа и тег в разных пунктах (без пустой строки) — провал', () => {
  const result = state('1.0.122', [
    '- **Пара 1.0.122 + 2.8.19 — проверка проведена.**',
    '- **Живая пара 1.0.121 + 2.8.19: числа.** Проба `pair-smoke` — 8/8; gate — 77/77.',
    '- **Включает всё из 1.0.122.** Дерево тега `v1.0.122`.',
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.problem, 'проверка проведена без чисел своего тега');
});

test('ожидание с датой без чисел — ok/waiting', () => {
  const result = state('1.0.122', [
    '- **Пара 1.0.122 + 2.8.19 — проверка ожидается.** Запрос — 14.12.2026.',
  ]);
  assert.equal(result.ok, true, result.problem || '');
  assert.equal(result.kind, 'waiting');
});

test('ожидание с числовым блоком своей пары — провал', () => {
  const result = state('1.0.122', [
    '- **Пара 1.0.122 + 2.8.19 — проверка ожидается.** Запрос — 14.12.2026.',
    '- **Живая пара 1.0.122 + 2.8.19: числа.** Проба `pair-smoke` — 8/8;',
    '  gate — 77/77 на дереве тега `v1.0.122`.',
  ]);
  assert.equal(result.ok, false);
  assert.equal(result.problem, 'ожидание пары с числами');
});

test('ожидание с числами в своём пункте — провал', () => {
  const result = state('1.0.122', [
    '- **Пара 1.0.122 + 2.8.19 — проверка ожидается.** Запрос — 14.12.2026, попыток 3.',
  ]);
  assert.equal(result.ok, false);
  assert.match(String(result.problem), /маркер ожидания не должен содержать чисел/u);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('PAIR FACTS BINDING FAILED: ' + passed + '/' + (passed + failures.length));
  process.exit(1);
}
console.log('PAIR FACTS BINDING OK: ' + passed + '/' + passed);
