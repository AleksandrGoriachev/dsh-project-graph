/**
 * Задание 0467: целостность структуры — маршрут приёмки, классовые исключения
 * и мёртвые узлы.
 *
 * Набор доказывает шесть дефектов аудита (docs/REPORT-2026-12-02-structure-integrity.md,
 * §2): каждая мутация живого графа даёт названную находку, а исправный граф
 * проходит. Сверяются два правила:
 *   - validateStructure (lib/structure-validator.js) — no-service-link,
 *     no-route, self-accept, role-class-mismatch;
 *   - expectedAcceptor/validateContract (lib/contract.js) — приёмщик выводится
 *     по маршруту: отчёт исполнителя → владелец → делегирование приёмки.
 *
 * Набор поведенческий и самодостаточный: только чистые функции на фикстурах,
 * без живого графа, диска и настоящего ~/.dsh. Выход: `ok <имя>` на каждом
 * тесте, `FAIL: <имя>` на упавшем, итог `STRUCTURE INTEGRITY OK: N/N` или
 * `STRUCTURE INTEGRITY FAILED: K из N` и exit 1.
 */
import assert from 'node:assert/strict';
import { expectedAcceptor, validateContract } from '../lib/contract.js';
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

/** Маршрут фикстур: каталог моделей в наборе не проверяется. */
const ROUTE = { provider: 'opencode-go', model: 'm' };

function node(id, role) {
  return { id, role, ...ROUTE };
}

function graphOf(nodes, edges) {
  return { version: 1, nodes, edges, folders: [] };
}

/**
 * Основа — живой граф заказчика (аудит §1) без единой правки данных: исполнитель
 * отчитывается координатору, координатор делегирует приёмку judge, ревьюер —
 * промежуточная проверка, designer с ролью «исполнитель» — расхождение данных.
 */
function healthy() {
  return graphOf(
    [
      node('coordinator', 'координатор'),
      node('worker', 'исполнитель'),
      node('judge', 'приёмщик'),
      node('designer', 'исполнитель'),
      node('critic', 'критик'),
      node('reviewer-1', 'ревьюер'),
      node('tester-1', 'тестировщик'),
      node('timekeeper-1', 'тайм-менеджер'),
      node('adviser-1', 'советник'),
      node('adviser-2', 'советник'),
    ],
    [
      { from: 'coordinator', to: 'worker', kind: 'delegate' },
      { from: 'coordinator', to: 'designer', kind: 'delegate' },
      { from: 'designer', to: 'coordinator', kind: 'report' },
      { from: 'judge', to: 'coordinator', kind: 'report' },
      { from: 'critic', to: 'coordinator', kind: 'report' },
      { from: 'coordinator', to: 'tester-1', kind: 'delegate' },
      { from: 'tester-1', to: 'coordinator', kind: 'report' },
      { from: 'timekeeper-1', to: 'coordinator', kind: 'report' },
      { from: 'coordinator', to: 'adviser-1', kind: 'peer' },
      { from: 'coordinator', to: 'adviser-2', kind: 'peer' },
      { from: 'worker', to: 'coordinator', kind: 'report' },
      { from: 'coordinator', to: 'reviewer-1', kind: 'delegate' },
      { from: 'reviewer-1', to: 'coordinator', kind: 'report' },
      { from: 'coordinator', to: 'judge', kind: 'delegate' },
    ],
  );
}

/** Копия с удалением одной связи: мутации не делят состояние между тестами. */
function withoutEdge(graph, from, to, kind) {
  return {
    ...graph,
    nodes: graph.nodes.map((item) => ({ ...item })),
    edges: graph.edges.filter((edge) => !(edge.from === from && edge.to === to && edge.kind === kind)),
  };
}

function withRole(graph, id, role) {
  return {
    ...graph,
    nodes: graph.nodes.map((item) => (item.id === id ? { ...item, role } : { ...item })),
    edges: graph.edges.map((edge) => ({ ...edge })),
  };
}

function findingsOf(result, code) {
  return (result.findings || []).filter((item) => item.code === code);
}

function oneOf(result, code, nodeId) {
  return (result.findings || []).find((item) => item.code === code
    && (nodeId === undefined || item.node === nodeId));
}

function errorsOf(result) {
  return (result.findings || []).filter((item) => item.severity === 'error');
}

/* ------------------------------------------------------------------------- *
 * 0. Исправный граф проходит: единственная находка — предупреждение данных
 * ------------------------------------------------------------------------- */

test('исправный граф: ошибок нет; designer даёт только warn role-class-mismatch', () => {
  const result = validateStructure(healthy(), {});
  assert.equal(result.ok, true, 'ошибок приёмки нет: ' + JSON.stringify(errorsOf(result)));
  assert.deepEqual(errorsOf(result), []);
  assert.equal(result.findings.length, 1, 'находка ровно одна: ' + JSON.stringify(result.findings));
  const [item] = result.findings;
  assert.equal(item.code, 'role-class-mismatch');
  assert.equal(item.severity, 'warning');
  assert.equal(item.node, 'designer');
  assert.match(item.message, /worker/u, 'роль относит designer к классу worker');
  assert.match(item.message, /designer/u, 'имя узла называет класс designer');
});

test('граф без расхождения роли и класса валиден без единой находки', () => {
  const graph = withRole(healthy(), 'designer', 'дизайнер');
  const result = validateStructure(graph, {});
  assert.deepEqual(result.findings, [], 'находок нет: ' + JSON.stringify(result.findings));
  assert.equal(result.ok, true);
});

/* ------------------------------------------------------------------------- *
 * 1. Мутация «таймкипер без связи» → no-service-link
 * ------------------------------------------------------------------------- */

test('таймкипер без единой связи — warning no-service-link, ошибок нет', () => {
  const graph = withoutEdge(healthy(), 'timekeeper-1', 'coordinator', 'report');
  const result = validateStructure(graph, {});
  const item = oneOf(result, 'no-service-link', 'timekeeper-1');
  assert.ok(item, 'находка no-service-link: ' + JSON.stringify(result.findings.map((row) => row.code)));
  assert.equal(item.severity, 'warning', 'находка видна, но запуск не блокирует');
  assert.match(item.message, /report/u, 'названа связь «кому пишет»');
  assert.deepEqual(errorsOf(result), [], 'ошибок нет: ' + JSON.stringify(errorsOf(result)));
  assert.equal(result.ok, true);
});

/* ------------------------------------------------------------------------- *
 * 2. Мутация «координатор не делегирует worker» → no-route
 * ------------------------------------------------------------------------- */

test('узел без маршрута: координатор не делегирует worker — error no-route', () => {
  const graph = withoutEdge(healthy(), 'coordinator', 'worker', 'delegate');
  const result = validateStructure(graph, {});
  const item = oneOf(result, 'no-route', 'worker');
  assert.ok(item, 'находка no-route: ' + JSON.stringify(result.findings.map((row) => row.code)));
  assert.equal(item.severity, 'error');
  assert.match(item.message, /делегирует/u, 'сказано про делегирование');
  assert.equal(result.ok, false);
});

/* ------------------------------------------------------------------------- *
 * 3. Мутация «самоприёмка» → self-accept
 * ------------------------------------------------------------------------- */

test('самоприёмка: приёмщик = постановщик (judge с ролью координатора) — error self-accept', () => {
  const graph = withRole(healthy(), 'judge', 'координатор');
  const result = validateStructure(graph, {});
  const item = oneOf(result, 'self-accept', 'worker');
  assert.ok(item, 'находка self-accept: ' + JSON.stringify(result.findings.map((row) => row.code)));
  assert.equal(item.severity, 'error');
  assert.match(item.message, /постановщик/u, 'назван постановщик');
  assert.equal(result.ok, false);
});

test('самоприёмка: приёмщик = исполнитель (worker принимает сам себя) — error self-accept', () => {
  const graph = graphOf(
    [
      node('coordinator', 'координатор'),
      node('worker', 'исполнитель'),
      node('judge', 'приёмщик'),
    ],
    [
      { from: 'coordinator', to: 'worker', kind: 'delegate' },
      { from: 'worker', to: 'worker', kind: 'report' },
      { from: 'coordinator', to: 'judge', kind: 'delegate' },
    ],
  );
  const result = validateStructure(graph, {});
  const item = oneOf(result, 'self-accept', 'worker');
  assert.ok(item, 'находка self-accept: ' + JSON.stringify(result.findings.map((row) => row.code)));
  assert.equal(item.severity, 'error');
  assert.match(item.message, /исполнитель/u);
});

/* ------------------------------------------------------------------------- *
 * 4. Мутация «роль не соответствует классу» → warn role-class-mismatch
 * ------------------------------------------------------------------------- */

test('роль не соответствует классу — warning role-class-mismatch, запуск не блокирует', () => {
  const graph = withRole(healthy(), 'designer', 'исполнитель');
  const result = validateStructure(graph, {});
  const item = oneOf(result, 'role-class-mismatch', 'designer');
  assert.ok(item, 'находка role-class-mismatch: ' + JSON.stringify(result.findings.map((row) => row.code)));
  assert.equal(item.severity, 'warning');
  assert.equal(result.ok, true, 'предупреждение не блокирует');
});

/* ------------------------------------------------------------------------- *
 * 5. Мутация «приёмщик через маршрут»: вывод по делегированию, не по отчёту
 * ------------------------------------------------------------------------- */

test('приёмщик выводится по маршруту: worker → координатор → judge', () => {
  const graph = healthy();
  for (const id of ['worker', 'designer', 'reviewer-1', 'tester-1']) {
    const found = expectedAcceptor(graph, id);
    assert.equal(found.ok, true, 'приёмщик выведен для «' + id + '»');
    assert.equal(found.acceptor, 'judge', 'приёмщик «' + id + '» — judge, а не владелец отчёта');
    assert.notEqual(found.acceptor, 'coordinator', 'координатор-постановщик подписантом не становится');
    assert.notEqual(found.acceptor, id, 'исполнитель не принимает сам себя');
  }
});

test('маршрут работает и без роли: узел узнаётся по адресу judge', () => {
  const graph = graphOf(
    [{ id: 'coordinator' }, { id: 'worker' }, { id: 'judge' }],
    [
      { from: 'coordinator', to: 'worker', kind: 'delegate' },
      { from: 'worker', to: 'coordinator', kind: 'report' },
      { from: 'coordinator', to: 'judge', kind: 'delegate' },
    ],
  );
  assert.equal(expectedAcceptor(graph, 'worker').acceptor, 'judge');
});

test('контракт с acceptorNode=judge проходит на живом маршруте без правки графа', () => {
  const problems = validateContract(healthy(), { executor: 'subagent:worker', acceptorNode: 'judge' });
  assert.deepEqual(problems, []);
});

test('ревьюер — промежуточная проверка, а не подписант', () => {
  const graph = graphOf(
    [
      node('coordinator', 'координатор'),
      node('worker', 'исполнитель'),
      node('reviewer-1', 'ревьюер'),
      node('judge', 'приёмщик'),
    ],
    [
      { from: 'coordinator', to: 'worker', kind: 'delegate' },
      { from: 'worker', to: 'reviewer-1', kind: 'report' },
      { from: 'reviewer-1', to: 'coordinator', kind: 'report' },
      { from: 'coordinator', to: 'judge', kind: 'delegate' },
    ],
  );
  const found = expectedAcceptor(graph, 'worker');
  assert.equal(found.acceptor, 'judge', 'подписывает judge, ревьюер не подписант');
  assert.equal(validateContract(graph, { executor: 'subagent:worker', acceptor: 'subagent:reviewer-1' }).length, 1,
    'контракт с ревьюером-подписантом отвергнут');
});

/* ------------------------------------------------------------------------- *
 * 6. Мутация «советник без связи» → no-adviser-link
 * ------------------------------------------------------------------------- */

test('советник без связи с координатором — error no-adviser-link', () => {
  const graph = withoutEdge(healthy(), 'coordinator', 'adviser-1', 'peer');
  const result = validateStructure(graph, {});
  const item = oneOf(result, 'no-adviser-link', 'adviser-1');
  assert.ok(item, 'находка no-adviser-link: ' + JSON.stringify(result.findings.map((row) => row.code)));
  assert.equal(item.severity, 'error');
  assert.equal(result.ok, false);
});

/* ------------------------------------------------------------------------- *
 * 7. Классовые исключения — из реестра: приёмщик не требуется
 * ------------------------------------------------------------------------- */

test('советник и таймкипер: «приёмщик не требуется», а не «нет приёмщика»', () => {
  const graph = healthy();
  for (const id of ['adviser-1', 'adviser-2', 'timekeeper-1']) {
    const found = expectedAcceptor(graph, id);
    assert.equal(found.ok, true, id + ': приёмщик не требуется');
    assert.equal(found.acceptor, null);
    assert.equal(found.required, false);
    assert.match(found.message, /приёмщик не требуется/u);
  }
});

test('таймкипер со связью report валиден: исключение не отменяет обязанность', () => {
  const result = validateStructure(healthy(), {});
  assert.equal(oneOf(result, 'no-service-link'), undefined);
  const keeper = result.findings.filter((item) => item.node === 'timekeeper-1');
  assert.deepEqual(keeper, [], 'у таймкипера нет ни ошибки, ни предупреждения');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL: ' + failure.name);
  console.error(failure.error && failure.error.stack ? failure.error.stack : failure.error);
}
if (failures.length > 0) {
  console.error('STRUCTURE INTEGRITY FAILED: ' + failures.length + ' из ' + total);
  process.exit(1);
}
console.log('STRUCTURE INTEGRITY OK: ' + passed + '/' + total);
