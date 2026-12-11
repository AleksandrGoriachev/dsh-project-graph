/**
 * The critic prompt (0638): the live graph of this very run is in the prompt —
 * node ids, roles, schedules, classes and every edge, including report. An empty
 * graph says "структура пуста"; message bodies and foreign paths never get in.
 */
import assert from 'node:assert/strict';
import { buildSchedulePrompt } from '../lib/scheduler.js';
import { buildStructureFacts } from '../lib/critic-structure.js';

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

function graphOf() {
  return {
    version: 1,
    nodes: [
      { id: 'coordinator', role: 'координатор' },
      { id: 'worker', role: 'исполнитель', prompt: 'прочитай <домашний>/other/graph.json' },
      { id: 'critic', role: 'критик', schedule: { at: '03:00', timeZone: 'Europe/Moscow' } },
    ],
    edges: [
      { from: 'worker', to: 'critic', kind: 'result' },
      { from: 'critic', to: 'coordinator', kind: 'report' },
    ],
  };
}

function promptOf(graph, facts = []) {
  return buildSchedulePrompt({
    graph,
    node: (graph.nodes || []).find((node) => node.id === 'critic') || { id: 'critic', role: 'критик' },
    now: NOW,
    runs: [],
    exchange: { facts },
    baseSpec: '',
  });
}

await test('в промпте есть заголовок блока и каждый id узла', () => {
  const prompt = promptOf(graphOf());
  assert.ok(prompt.includes('Структура проекта (живой граф этого прогона'), 'нет заголовка блока структуры');
  for (const id of ['coordinator', 'worker', 'critic']) assert.ok(prompt.includes(id), 'нет узла ' + id);
  assert.ok(prompt.includes('расписание 03:00 Europe/Moscow'), 'нет расписания узла');
  assert.ok(prompt.includes('класс critic'), 'нет класса узла');
});

await test('в промпте есть связи «from → to (kind)», включая report', () => {
  const prompt = promptOf(graphOf());
  assert.ok(prompt.includes('worker → critic (result)'), 'нет связи result');
  assert.ok(prompt.includes('critic → coordinator (report)'), 'нет связи report');
});

await test('сказано: живой граф этого прогона и других графов в проекте нет', () => {
  const prompt = promptOf(graphOf());
  assert.ok(prompt.includes('живой граф этого прогона'), 'граф не назван живым графом прогона');
  assert.ok(prompt.includes('других графов в проекте нет'), 'не сказано, что других графов нет');
  assert.ok(prompt.includes('ровно этот блок и факты прогона'), 'структура не привязана к блоку и фактам');
  assert.ok(!prompt.includes('структура только та, что в фактах прогона'), 'вернулась старая отсылка к пустым фактам');
});

await test('пустой граф: «структура пуста»', () => {
  const graph = { version: 1, nodes: [], edges: [] };
  assert.deepEqual(buildStructureFacts(graph), ['- структура пуста']);
  assert.ok(promptOf(graph).includes('- структура пуста'), 'промпт не говорит о пустой структуре');
});

await test('текст письма и чужой путь в промпт не попадают', () => {
  const prompt = promptOf(graphOf(), [
    { from: 'coordinator', to: 'critic', date: '2026-12-10T02:00:00+03:00', status: 'sent', text: 'СЕКРЕТ-0638', body: 'СЕКРЕТ-0638' },
  ]);
  assert.ok(prompt.includes('coordinator → critic'), 'шапка письма не попала как факт');
  assert.ok(!prompt.includes('СЕКРЕТ-0638'), 'текст письма попал в промпт');
  assert.ok(!prompt.includes('<домашний>/other/graph.json'), 'чужой путь попал в промпт');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('CRITIC PROMPT STRUCTURE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
