/**
 * The daily critic prompt (0622): the four report sections, the «own workspace»
 * rule and the plain statement that test fixtures and examples are not the
 * graph. A non-critic scheduled node keeps its own spec and gets no sections.
 */
import assert from 'node:assert/strict';
import { buildSchedulePrompt } from '../lib/scheduler.js';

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

const NOW = new Date('2026-12-10T03:00:00+03:00');
const HOUR = 3600_000;
const SECTIONS = ['## Итог дня', '## Риски', '## Что делать дальше', '## Чего не хватило'];

function criticPrompt() {
  const graph = {
    version: 1,
    nodes: [
      { id: 'coordinator', role: 'координатор' },
      { id: 'critic', role: 'критик', schedule: { at: '03:00', timeZone: 'Europe/Moscow' } },
    ],
    edges: [{ from: 'critic', to: 'coordinator', kind: 'report' }],
  };
  return buildSchedulePrompt({
    graph,
    node: graph.nodes[1],
    now: NOW,
    runs: [
      { node: 'critic', state: 'error', since: NOW.getTime() - HOUR, message: 'в ответе нет отчёта — только рассуждения' },
      { node: 'worker', state: 'done', since: NOW.getTime() - 2 * HOUR },
    ],
    exchange: { facts: [] },
    baseSpec: '',
  });
}

await test('промпт критика: все четыре раздела отчёта на месте', () => {
  const prompt = criticPrompt();
  for (const section of SECTIONS) assert.ok(prompt.includes(section), 'нет раздела ' + section);
});

await test('промпт критика: прямо сказано «только свой воркспейс»', () => {
  assert.ok(criticPrompt().includes('только свой воркспейс'), 'нет строки про свой воркспейс');
});

await test('промпт критика: фикстуры и примеры — не граф и не структура', () => {
  const prompt = criticPrompt();
  assert.ok(prompt.includes('фикстур'), 'нет прямого упоминания тестовых фикстур');
  assert.ok(prompt.includes('не граф'), 'фикстуры не названы «не графом»');
  assert.ok(prompt.includes('фактах прогона'), 'структура не привязана к фактам прогона');
});

await test('не-критик: своя спека, без четырёх разделов критика', () => {
  const graph = {
    version: 1,
    nodes: [
      { id: 'critic', role: 'критик', schedule: { at: '03:00', timeZone: 'Europe/Moscow' } },
      { id: 'tester-1', role: 'тестировщик', prompt: 'СПЕКА ТЕСТЕРА: прогони набор тестов и верни exit-коды.', schedule: { at: '03:00', timeZone: 'Europe/Moscow' } },
    ],
    edges: [{ from: 'critic', to: 'coordinator', kind: 'report' }],
  };
  const prompt = buildSchedulePrompt({
    graph,
    node: graph.nodes[1],
    now: NOW,
    runs: [{ node: 'critic', state: 'error', since: NOW.getTime() - HOUR }],
    exchange: { facts: [] },
    baseSpec: '',
  });
  assert.ok(prompt.includes('СПЕКА ТЕСТЕРА: прогони набор тестов'), 'спека тестера не попала в промпт');
  for (const section of SECTIONS) assert.ok(!prompt.includes(section), 'у тестера не должно быть раздела ' + section);
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('CRITIC PROMPT WORKSPACE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
