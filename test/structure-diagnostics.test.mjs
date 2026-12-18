/**
 * Задание 0379 — диагностика структуры: узел, поле, допустимые значения, ребро.
 *
 * Три отказа строятся в памяти и проверяются по тексту, а не по реализации:
 *   1) провайдер вне каталога без списка известных провайдеров — provider-missing
 *      называет узел, поле, допустимые значения и ближайшее совпадение;
 *   2) пустое поле model у запускаемого узла — model-missing уровня error;
 *   3) узел без приёмщика — no-acceptor перечисляет рёбра-кандидаты с видом связи.
 * Коды находок не переименованы: меняются текст и (для no-model) уровень.
 */
import assert from 'node:assert/strict';
import { FINDING_CODES, validateStructure } from '../lib/structure-validator.js';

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

/** Граф в той же форме, что собирает lib/graph.js; ничего не пишется на диск. */
function graphOf({ nodes, edges = [], models }) {
  return {
    version: 1,
    ...(models ? { models } : {}),
    nodes,
    folders: [],
    edges,
  };
}

function findingsOf(result, code) {
  return (result.findings || []).filter((item) => item.code === code);
}

function oneOf(result, code, node) {
  return (result.findings || []).find((item) => item.code === code && item.node === node);
}

function codes(result) {
  return (result.findings || []).map((item) => item.code);
}

/** Исправная структура с приёмщиком; связи замкнуты. */
function healthy({ provider = 'opencode-go', model = 'deepseek-v4.1-flash' } = {}) {
  return graphOf({
    nodes: [
      { id: 'coordinator', role: 'координатор', provider, model },
      { id: 'worker', role: 'исполнитель', provider, model },
      { id: 'judge', role: 'приёмщик', provider, model },
    ],
    edges: [
      { from: 'coordinator', to: 'worker', kind: 'delegate' },
      { from: 'worker', to: 'judge', kind: 'review' },
      { from: 'judge', to: 'coordinator', kind: 'report' },
    ],
  });
}

const CATALOG = { 'opencode-go': ['deepseek-v4.1-flash'] };

/* ------------------------------------------------------------------------- *
 * 1) Проверка маршрута узла: без списка провайдеров сверяемся с каталогом
 * ------------------------------------------------------------------------- */

await test('0379 C1: provider вне каталога без knownProviders — узел, поле, допустимые значения', () => {
  const graph = healthy();
  graph.nodes[1].provider = 'opencode';
  const result = validateStructure(graph, { forceModelCheck: true, models: CATALOG });
  const item = oneOf(result, 'provider-missing', 'worker');
  assert.ok(item, 'находка provider-missing есть, коды: ' + JSON.stringify(codes(result)));
  assert.equal(item.severity, 'error', 'принудительная проверка включена — это error');
  assert.match(item.message, /«worker»/u, 'назван узел');
  assert.match(item.message, /provider/u, 'названо поле');
  assert.match(item.message, /Допустимые значения provider: opencode-go/u, 'перечислены допустимые значения');
  assert.match(item.message, /Возможно, имелся в виду «opencode-go»/u, 'названо ближайшее совпадение');
  assert.match(item.message, /«opencode»/u, 'названо выбранное значение');
  assert.equal(result.ok, false);
});

await test('0379 C1: provider не задан, каталог есть — не молчим, а называем допустимые', () => {
  const graph = healthy();
  delete graph.nodes[1].provider;
  const result = validateStructure(graph, { forceModelCheck: true, models: CATALOG });
  const item = oneOf(result, 'provider-missing', 'worker');
  assert.ok(item, 'находка есть, коды: ' + JSON.stringify(codes(result)));
  assert.equal(item.severity, 'error');
  assert.match(item.message, /«worker»/u, 'назван узел');
  assert.match(item.message, /поле provider/u, 'названо поле');
  assert.match(item.message, /opencode-go/u, 'перечислены допустимые значения из каталога');
});

await test('0379 C1: без каталога и без списка провайдеров находка не выдумывается', () => {
  const graph = healthy();
  delete graph.nodes[1].provider;
  const result = validateStructure(graph, { forceModelCheck: true });
  assert.equal(findingsOf(result, 'provider-missing').length, 0, 'сверять не с чем — молчим');
});

/* ------------------------------------------------------------------------- *
 * 2) Пустое поле model у запускаемого узла — ошибка, не предупреждение
 * ------------------------------------------------------------------------- */

await test('0379 C1: no-model у запускаемого узла — error с узлом, полем, примером и последствием', () => {
  const graph = healthy();
  delete graph.nodes[1].model;
  const result = validateStructure(graph, {
    forceModelCheck: true,
    models: CATALOG,
    allowUnknownModel: ['worker'],
  });
  const item = oneOf(result, 'model-missing', 'worker');
  assert.ok(item, 'находка model-missing есть, коды: ' + JSON.stringify(codes(result)));
  assert.equal(item.severity, 'error', 'запускаемый узел без модели — ошибка, даже если узел разрешён');
  assert.equal(result.ok, false, 'ошибка блокирует структуру');
  assert.match(item.message, /«worker»/u, 'назван узел');
  assert.match(item.message, /поле model/u, 'названо поле');
  assert.match(item.message, /например «deepseek-v4\.1-flash»/u, 'назван пример значения');
  assert.match(item.message, /Последствие: .*не запускается/u, 'названо последствие');
});

await test('0379 C1: no-model у узла без связей остаётся предупреждением', () => {
  const graph = graphOf({
    nodes: [
      { id: 'coordinator', role: 'координатор', provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
      { id: 'draft', role: 'исполнитель', provider: 'opencode-go' },
    ],
  });
  const result = validateStructure(graph, {
    forceModelCheck: true,
    models: CATALOG,
    allowUnknownModel: ['draft'],
  });
  const item = oneOf(result, 'model-missing', 'draft');
  assert.ok(item, 'находка есть');
  assert.equal(item.severity, 'warning', 'узел без связей не запускают — уровень не поднимается');
  assert.match(item.message, /«draft»/u, 'назван узел');
  assert.match(item.message, /поле model/u, 'названо поле');
});

await test('0379 C1: no-model без разрешения остаётся error и у узла без связей', () => {
  const graph = graphOf({
    nodes: [
      { id: 'coordinator', role: 'координатор', provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
      { id: 'draft', role: 'исполнитель', provider: 'opencode-go' },
    ],
  });
  const result = validateStructure(graph, { forceModelCheck: true, models: CATALOG });
  const item = oneOf(result, 'model-missing', 'draft');
  assert.ok(item, 'находка есть');
  assert.equal(item.severity, 'error', 'различаемый случай не ослаблен');
});

/* ------------------------------------------------------------------------- *
 * 3) no-acceptor: конкретные рёбра-кандидаты из структуры
 * ------------------------------------------------------------------------- */

await test('0379 C1: no-acceptor перечисляет рёбра-кандидаты с видом связи', () => {
  const graph = graphOf({
    nodes: [
      { id: 'coordinator', role: 'координатор', provider: 'opencode-go', model: 'm' },
      { id: 'worker', role: 'исполнитель', provider: 'opencode-go', model: 'm' },
      { id: 'reviewer', role: 'ревьюер', provider: 'opencode-go', model: 'm' },
      { id: 'judge', role: 'приёмщик', provider: 'opencode-go', model: 'm' },
    ],
    edges: [
      { from: 'coordinator', to: 'worker', kind: 'delegate' },
      { from: 'reviewer', to: 'judge', kind: 'review' },
      { from: 'judge', to: 'coordinator', kind: 'report' },
    ],
  });
  const result = validateStructure(graph, {});
  const item = oneOf(result, 'no-acceptor', 'worker');
  assert.ok(item, 'находка no-acceptor есть, коды: ' + JSON.stringify(codes(result)));
  assert.equal(item.severity, 'error', 'отсутствие приёмщика остаётся ошибкой');
  assert.equal(result.ok, false);
  assert.match(item.message, /«worker»/u, 'назван узел');
  assert.match(item.message, /review\/report/u, 'названы допустимые виды связи');
  assert.match(item.message, /«worker» → «judge» \(review\)/u, 'ребро-кандидат с видом связи');
  assert.match(item.message, /\(report\)/u, 'второй допустимый вид связи тоже назван');
  assert.match(item.message, /Кандидаты из структуры/u, 'кандидаты построены по структуре');
  assert.equal(item.fix && item.fix.kind, 'choice', 'правка — выбор человека');
});

await test('0379 C1: no-acceptor без приёмщика в структуре не выдумывает ребро', () => {
  const graph = graphOf({
    nodes: [
      { id: 'coordinator', role: 'координатор', provider: 'opencode-go', model: 'm' },
      { id: 'worker', role: 'исполнитель', provider: 'opencode-go', model: 'm' },
    ],
  });
  const result = validateStructure(graph, {});
  const item = oneOf(result, 'no-acceptor', 'worker');
  assert.ok(item, 'находка есть');
  assert.match(item.message, /Кандидатов нет/u, 'честно сказано, что приёмщика нет');
  assert.doesNotMatch(item.message, /→/u, 'ребро не выдумано');
});

/* ------------------------------------------------------------------------- *
 * 4) Коды не переименованы
 * ------------------------------------------------------------------------- */

await test('0379: коды находок не переименованы', () => {
  for (const code of ['provider-missing', 'model-missing', 'no-acceptor']) {
    assert.ok(FINDING_CODES.includes(code), 'код на месте: ' + code);
  }
  assert.equal(FINDING_CODES.includes('no-model'), false, 'новый код не заведён: no-model — это model-missing');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : failure.error);
  }
  console.error('STRUCTURE-DIAGNOSTICS TEST FAILED: ' + failures.length + ' из ' + (passed + failures.length));
  process.exit(1);
}
console.log('STRUCTURE-DIAGNOSTICS TEST OK: ' + passed + '/' + passed);
