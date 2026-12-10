/**
 * Задание 0462: советник не требует приёмщика, но требует связь.
 *
 * Класс adviser (реестр node-classes) — участник структуры, который даёт
 * советы, а не исполняет и не принимает работу. Правило «ровно один
 * приёмщик» к нему неприменимо (как к таймкиперу после 0344), иначе законная
 * peer-связь с координатором давала бы no-acceptor и блокировала запуски.
 * Взамен валидатор требует от советника связь peer/delegate с координатором:
 * висячий советник — ошибка no-adviser-link.
 *
 * Набор поведенческий и самодостаточный: только чистый validateStructure на
 * фикстурах-графах, без живого графа, диска и настоящего ~/.dsh.
 *
 * Вывод: `ok <имя>` на каждом пройденном тесте, `FAIL: <имя>` на упавшем,
 * итог `ADVISER TEST OK: N/N` или `ADVISER TEST FAILED: K из N` и exit 1.
 */
import assert from 'node:assert/strict';
import { validateStructure } from '../lib/structure-validator.js';

let passed = 0;
const failures = [];

function test(name, body) {
  try {
    body();
    passed += 1;
    console.log('ok: ' + name);
  } catch (error) {
    failures.push({ name, error });
  }
}

/** Маршрут фикстур: каталог моделей в этих тестах не проверяется. */
const ROUTE = { provider: 'opencode-go', model: 'm' };

function node(id, role) {
  return { id, role, ...ROUTE };
}

/** Граф в той же форме, что собирает lib/graph.js. */
function graphOf(nodes, edges = []) {
  return { version: 1, nodes, edges, folders: [] };
}

/** Исправная структура: координатор, исполнитель, приёмщик, связи замкнуты. */
function good() {
  return graphOf(
    [node('coordinator', 'координатор'), node('worker', 'исполнитель'), node('judge', 'приёмщик')],
    [
      { from: 'coordinator', to: 'worker', kind: 'delegate' },
      { from: 'worker', to: 'judge', kind: 'review' },
      { from: 'judge', to: 'coordinator', kind: 'report' },
    ],
  );
}

/** Исправная структура плюс советник; связь с координатором не задана. */
function withAdviser() {
  const graph = good();
  graph.nodes.push(node('adviser-1', 'советник'));
  return graph;
}

function codes(result) {
  return (result.findings || []).map((item) => item.code);
}

function errorsOf(result) {
  return (result.findings || []).filter((item) => item.severity === 'error');
}

function withCode(result, code) {
  return (result.findings || []).find((item) => item.code === code);
}

/* ------------------------------------------------------------------------- *
 * C1: советник с законной связью валиден
 * ------------------------------------------------------------------------- */

test('советник с ребром peer от координатора — валиден', () => {
  const graph = withAdviser();
  graph.edges.push({ from: 'coordinator', to: 'adviser-1', kind: 'peer' });
  const result = validateStructure(graph, {});
  assert.deepEqual(result.findings, [], 'находок нет, коды: ' + JSON.stringify(codes(result)));
  assert.equal(result.ok, true);
  assert.equal(withCode(result, 'no-acceptor'), undefined, 'приёмщик советнику не требуется');
});

test('советник с ребром delegate от координатора — валиден', () => {
  const graph = withAdviser();
  graph.edges.push({ from: 'coordinator', to: 'adviser-1', kind: 'delegate' });
  const result = validateStructure(graph, {});
  assert.deepEqual(result.findings, [], 'находок нет, коды: ' + JSON.stringify(codes(result)));
  assert.equal(result.ok, true);
});

test('peer в обратную сторону (советник → координатор) тоже связь', () => {
  const graph = withAdviser();
  graph.edges.push({ from: 'adviser-1', to: 'coordinator', kind: 'peer' });
  const result = validateStructure(graph, {});
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

/* ------------------------------------------------------------------------- *
 * C1: советник без связи с координатором — ошибка про связь, не про приёмщика
 * ------------------------------------------------------------------------- */

test('советник без единой связи — error no-adviser-link о координаторе', () => {
  const result = validateStructure(withAdviser(), {});
  const item = withCode(result, 'no-adviser-link');
  assert.ok(item, 'находка no-adviser-link: ' + JSON.stringify(codes(result)));
  assert.equal(item.node, 'adviser-1');
  assert.equal(item.severity, 'error');
  assert.equal(result.ok, false);
  assert.match(item.message, /координатор/u, 'назван координатор');
  assert.match(item.message, /связ/u, 'сказано про отсутствие связи');
  assert.doesNotMatch(item.message, /приёмщик|no-acceptor/u, 'это не жалоба на приёмщика');
  assert.equal(item.fix && item.fix.kind, 'choice', 'правка — выбор человека');
});

test('советник связан с координатором только через report — no-adviser-link', () => {
  const graph = withAdviser();
  graph.edges.push({ from: 'adviser-1', to: 'coordinator', kind: 'report' });
  const result = validateStructure(graph, {});
  const item = withCode(result, 'no-adviser-link');
  assert.ok(item, 'связь report не считается связью советника: ' + JSON.stringify(codes(result)));
  assert.equal(item.node, 'adviser-1');
});

test('peer с обычным исполнителем — не связь с координатором', () => {
  const graph = withAdviser();
  graph.edges.push({ from: 'worker', to: 'adviser-1', kind: 'peer' });
  const result = validateStructure(graph, {});
  const item = withCode(result, 'no-adviser-link');
  assert.ok(item, 'peer не с координатором не закрывает требование: ' + JSON.stringify(codes(result)));
  assert.equal(item.node, 'adviser-1');
});

/* ------------------------------------------------------------------------- *
 * C1: другим классам послабления нет
 * ------------------------------------------------------------------------- */

test('обычный исполнитель без приёмщика — по-прежнему error no-acceptor', () => {
  const graph = graphOf(
    [node('coordinator', 'координатор'), node('worker', 'исполнитель')],
    [{ from: 'coordinator', to: 'worker', kind: 'delegate' }],
  );
  const result = validateStructure(graph, {});
  const item = withCode(result, 'no-acceptor');
  assert.ok(item, 'код no-acceptor: ' + JSON.stringify(codes(result)));
  assert.equal(item.node, 'worker');
  assert.equal(item.severity, 'error');
  assert.equal(result.ok, false);
  assert.equal(withCode(result, 'no-adviser-link'), undefined, 'советников в структуре нет');
});

test('исполнитель с двумя приёмщиками — по-прежнему error multi-acceptor', () => {
  const graph = good();
  graph.edges.push({ from: 'worker', to: 'coordinator', kind: 'report' });
  const result = validateStructure(graph, {});
  const item = withCode(result, 'multi-acceptor');
  assert.ok(item, 'код multi-acceptor: ' + JSON.stringify(codes(result)));
  assert.equal(item.node, 'worker');
  assert.equal(item.severity, 'error');
  assert.equal(result.ok, false);
  assert.match(item.message, /judge/u, 'назван первый приёмщик');
  assert.match(item.message, /coordinator/u, 'назван второй приёмщик');
});

test('структура без советников — валидна как раньше', () => {
  const result = validateStructure(good(), {});
  assert.deepEqual(result.findings, []);
  assert.equal(result.ok, true);
});

test('peer у исполнителя не заменяет приёмщика: послабление только по классу', () => {
  const graph = graphOf(
    [node('coordinator', 'координатор'), node('worker-2', 'исполнитель')],
    [{ from: 'coordinator', to: 'worker-2', kind: 'peer' }],
  );
  const result = validateStructure(graph, {});
  const item = withCode(result, 'no-acceptor');
  assert.ok(item, 'peer у исполнителя не заменяет приёмщика: ' + JSON.stringify(codes(result)));
  assert.equal(item.node, 'worker-2');
  assert.equal(withCode(result, 'no-adviser-link'), undefined);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : failure.error);
  }
  console.error('ADVISER TEST FAILED: ' + failures.length + ' из ' + (passed + failures.length));
  process.exit(1);
}
console.log('ADVISER TEST OK: ' + passed + '/' + passed);
