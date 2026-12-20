import assert from 'node:assert/strict';
import { acceptorConsistency, expectedAcceptor, parseTaskMeta, validateContract } from '../lib/contract.js';

/*
 * Задание 0381: сверка приёмщика. Граф — источник, поле acceptor в TASK-META —
 * проверяемый кэш. Сверка называет расхождение, оба значения и рецепт: какое поле
 * поправить и какое ребро добавить, но не меняет решения прежних проверок.
 */

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

const GRAPH = {
  nodes: [
    { id: 'coordinator', role: 'координатор' },
    { id: 'worker', role: 'исполнитель' },
    { id: 'designer', role: 'дизайнер' },
    { id: 'judge', role: 'приёмщик' },
  ],
  edges: [
    { from: 'coordinator', to: 'worker', kind: 'delegate' },
    { from: 'worker', to: 'judge', kind: 'review' },
    { from: 'coordinator', to: 'designer', kind: 'delegate' },
    { from: 'designer', to: 'coordinator', kind: 'report' },
  ],
};

const CHAIN = {
  nodes: [
    { id: 'worker', role: 'исполнитель' },
    { id: 'reviewer-1', role: 'ревьюер' },
    { id: 'judge', role: 'приёмщик' },
  ],
  edges: [
    { from: 'worker', to: 'reviewer-1', kind: 'report' },
    { from: 'reviewer-1', to: 'judge', kind: 'review' },
  ],
};

const meta = (executor, acceptor) => ({ executor, acceptor });

test('согласовано: метаданные называют приёмщика графа, subagent: снимается', () => {
  const result = acceptorConsistency(GRAPH, meta('subagent:worker', 'subagent:judge'));
  assert.equal(result.ok, true);
  assert.equal(result.code, 'agreed');
  assert.equal(result.metaAcceptor, 'judge');
  assert.equal(result.graphAcceptor, 'judge');
  assert.match(result.message, /согласовано/u);
  assert.match(result.message, /«judge»/u);
  assert.match(result.message, /worker → judge/u);
});

test('согласовано на цепочке: граф ведёт через ревьюера к подписанту', () => {
  const result = acceptorConsistency(CHAIN, meta('subagent:worker', 'subagent:judge'));
  assert.equal(result.ok, true);
  assert.equal(result.code, 'agreed');
  assert.equal(result.graphAcceptor, 'judge');
  assert.equal(result.kind, 'report');
});

test('метаданные называют приёмщика, которого нет среди целей рёбер приёмки', () => {
  const result = acceptorConsistency(GRAPH, meta('subagent:worker', 'subagent:designer'));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'meta-not-acceptance-target');
  assert.match(result.message, /«designer»/u);
  assert.match(result.message, /«judge»/u);
  assert.match(result.message, /поправьте acceptor/u);
  assert.match(result.message, /добавьте ребро worker → designer/u);
});

test('ребро есть, а метаданные приёмщика не называют', () => {
  const result = acceptorConsistency(GRAPH, { executor: 'subagent:worker' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'graph-edge-without-meta');
  assert.equal(result.metaAcceptor, '');
  assert.match(result.message, /«judge»/u);
  assert.match(result.message, /acceptor/u);
  assert.match(result.message, /"acceptor": "subagent:judge"/u);
  assert.match(result.message, /ребро worker → judge/u);
});

test('метаданные называют узел, но ребро ведёт от другого узла', () => {
  const result = acceptorConsistency(GRAPH, meta('subagent:worker', 'subagent:coordinator'));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'edge-from-another-node');
  assert.match(result.message, /«coordinator»/u);
  assert.match(result.message, /«designer»/u);
  assert.match(result.message, /«worker»/u);
  assert.match(result.message, /«judge»/u);
  assert.match(result.message, /поправьте acceptor/u);
  assert.match(result.message, /добавьте ребро worker → coordinator/u);
});

test('ревьюер в метаданных вместо подписанта назван отдельно: цепочка не подменяется', () => {
  const result = acceptorConsistency(CHAIN, meta('subagent:worker', 'subagent:reviewer-1'));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'intermediate-reviewer');
  assert.match(result.message, /«reviewer-1»/u);
  assert.match(result.message, /«judge»/u);
  assert.match(result.message, /reviewer-1 → judge/u);
  assert.match(result.message, /поправьте acceptor/u);
});

test('без ребра и без метаданных приёмщика нет: названа дыра, а не согласие', () => {
  const bare = { nodes: [{ id: 'worker', role: 'исполнитель' }], edges: [] };
  const result = acceptorConsistency(bare, { executor: 'subagent:worker' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'no-acceptor');
  assert.match(result.message, /ни граф, ни метаданные/u);
  assert.match(result.message, /добавьте ребро worker/u);
});

test('исполнителя нет в графе: сверка невозможна, оба значения названы', () => {
  const result = acceptorConsistency(GRAPH, meta('subagent:ghost', 'subagent:judge'));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'no-executor');
  assert.match(result.message, /«ghost»/u);
  assert.match(result.message, /«judge»/u);
  assert.match(result.message, /поправьте executor/u);
});

test('у исполнителя нет ребра приёмки, а метаданные кого-то называют', () => {
  const result = acceptorConsistency(GRAPH, meta('subagent:coordinator', 'subagent:designer'));
  assert.equal(result.ok, false);
  assert.equal(result.code, 'meta-not-acceptance-target');
  assert.match(result.message, /«designer»/u);
  assert.match(result.message, /нет ребра приёмки/u);
  assert.match(result.message, /добавьте ребро coordinator → designer/u);
});

test('TASK-META задания 0381 читается и сверяется по id узла', () => {
  const text = '<!-- TASK-META\n' + JSON.stringify({
    executor: 'subagent:worker',
    acceptor: 'subagent:judge',
    acceptorNode: 'judge',
  }) + '\n-->\n';
  const parsed = parseTaskMeta(text);
  const result = acceptorConsistency(GRAPH, parsed);
  assert.equal(result.ok, true);
  assert.equal(result.code, 'agreed');
});

test('сверка не меняет прежнее решение контракта', () => {
  const problems = validateContract(GRAPH, meta('subagent:worker', 'subagent:coordinator'));
  assert.equal(problems.length, 1);
  assert.match(problems[0], /acceptor=coordinator, структура — judge/u);
});

test('сверка чистая: граф и метаданные не меняются', () => {
  const graph = structuredClone(GRAPH);
  const task = meta('subagent:worker', 'subagent:designer');
  const graphBefore = JSON.stringify(graph);
  const metaBefore = JSON.stringify(task);
  acceptorConsistency(graph, task);
  assert.equal(JSON.stringify(graph), graphBefore);
  assert.equal(JSON.stringify(task), metaBefore);
});

test('сверка согласуется с уже вычисленным приёмщиком графа', () => {
  const expected = expectedAcceptor(GRAPH, 'worker');
  assert.equal(expected.ok, true);
  const result = acceptorConsistency(GRAPH, meta('subagent:worker', expected.acceptor));
  assert.equal(result.code, 'agreed');
  assert.equal(result.graphAcceptor, expected.acceptor);
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('ACCEPTOR CONSISTENCY TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
