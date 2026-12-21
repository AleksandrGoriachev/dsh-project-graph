/**
 * 0401: сверка приёмщика идёт по acceptorNode, а не по acceptor.
 *
 * Проверки чистых функций на объектах: граф и метаданные — литералы, сеть и
 * продуктовые файлы не нужны. Отдельно проверяется validateTaskFile на временном
 * задании: файл читается с диска, поэтому каталог создаётся во временном месте.
 *
 * Инвариант 2 задания: контракт без acceptorNode ведёт себя как раньше — те же
 * коды и тексты расхождений; это проверяют последние тесты.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acceptorConsistency, validateContract, validateTaskFile } from '../lib/contract.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

const GRAPH = {
  nodes: [
    { id: 'coordinator', role: 'координатор' },
    { id: 'worker', role: 'исполнитель' },
    { id: 'judge', role: 'приёмщик' },
  ],
  edges: [
    { from: 'coordinator', to: 'worker', kind: 'delegate' },
    { from: 'worker', to: 'judge', kind: 'review' },
  ],
};

/* Цепочка с промежуточным ревьюером: worker → reviewer-1 → judge. */
const CHAIN = {
  nodes: [
    { id: 'worker', role: 'исполнитель' },
    { id: 'reviewer-1', role: 'ревьюер' },
    { id: 'judge', role: 'приёмщик' },
  ],
  edges: [
    { from: 'worker', to: 'reviewer-1', kind: 'review' },
    { from: 'reviewer-1', to: 'judge', kind: 'report' },
  ],
};

test('acceptorNode назван, acceptor — чужой узел: согласие по узлу', () => {
  const result = acceptorConsistency(GRAPH, {
    executor: 'subagent:worker',
    acceptorNode: ' judge ',
    acceptor: 'subagent:coordinator',
  });
  assert.equal(result.ok, true);
  assert.equal(result.code, 'agreed');
  assert.equal(result.metaAcceptorNode, 'judge');
  assert.equal(result.metaAcceptor, 'coordinator', 'поле metaAcceptor остаётся как было');
  assert.equal(result.graphAcceptor, 'judge');
});

test('acceptorNode совпадает с графом, acceptor пуст: вид не обязателен', () => {
  const result = acceptorConsistency(GRAPH, { executor: 'subagent:worker', acceptorNode: 'judge' });
  assert.equal(result.ok, true);
  assert.equal(result.code, 'agreed');
  assert.equal(result.graphAcceptor, 'judge');
});

test('acceptorNode расходится с ребром: расхождение называет поле и оба значения', () => {
  const result = acceptorConsistency(GRAPH, { executor: 'subagent:worker', acceptorNode: 'coordinator' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'meta-not-acceptance-target');
  assert.match(result.message, /acceptorNode/u, 'текст называет поле acceptorNode');
  assert.match(result.message, /«coordinator»/u, 'значение из контракта');
  assert.match(result.message, /«judge»/u, 'значение из графа');
});

test('acceptorNode называет промежуточного ревьюера: рецепт про acceptorNode', () => {
  const result = acceptorConsistency(CHAIN, { executor: 'subagent:worker', acceptorNode: 'reviewer-1' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'intermediate-reviewer');
  assert.match(result.message, /acceptorNode/u);
  assert.match(result.message, /«reviewer-1»/u);
  assert.match(result.message, /«judge»/u);
  assert.match(result.message, /поправьте acceptorNode в TASK-META/u, 'рецепт называет поле acceptorNode');
});

test('validateContract: расхождение по acceptorNode, тексты называют поле', () => {
  const problems = validateContract(GRAPH, {
    executor: 'subagent:worker',
    acceptorNode: 'coordinator',
    acceptor: 'subagent:judge',
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /acceptorNode=coordinator/u);
  assert.match(problems[0], /структура — judge/u);
});

test('старый контракт без acceptorNode: согласие по acceptor, прежний код', () => {
  const result = acceptorConsistency(GRAPH, { executor: 'subagent:worker', acceptor: 'subagent:judge' });
  assert.equal(result.ok, true);
  assert.equal(result.code, 'agreed');
  assert.equal(result.metaAcceptorNode, '', 'нового поля нет — metaAcceptorNode пуст');
});

test('старый контракт без acceptorNode: расхождение прежним текстом, без acceptorNode', () => {
  const result = acceptorConsistency(GRAPH, { executor: 'subagent:worker', acceptor: 'subagent:coordinator' });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'meta-not-acceptance-target');
  assert.match(result.message, /«coordinator»/u);
  assert.match(result.message, /«judge»/u);
  assert.doesNotMatch(result.message, /acceptorNode/u, 'старый текст не переписан на новое поле');
  assert.match(result.message, /поправьте acceptor на «subagent:judge»/u, 'рецепт старого текста — без «в TASK-META»');
  assert.doesNotMatch(result.message, /acceptor в TASK-META на/u, 'слово «в TASK-META» в старый рецепт не добавлено');
});

test('старый контракт: validateContract держит прежний текст acceptor=', () => {
  const problems = validateContract(GRAPH, { executor: 'subagent:worker', acceptor: 'subagent:coordinator' });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /acceptor=coordinator, структура — judge/u);
  assert.doesNotMatch(problems[0], /acceptorNode/u);
});

test('validateTaskFile находит расхождение по acceptorNode при верном acceptor', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-acceptor-node-'));
  try {
    const dir = path.join(root, 'docs', 'tasks', '9001');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, 'task.md');
    fs.writeFileSync(file, '<!-- TASK-META\n' + JSON.stringify({
      executor: 'subagent:worker',
      acceptorNode: 'coordinator',
      acceptor: 'subagent:judge',
    }) + '\n-->\n');
    const problems = validateTaskFile(GRAPH, file);
    assert.equal(problems.length, 1, 'acceptorNode расходится — контракт не проходит');
    assert.match(problems[0], /acceptorNode=coordinator/u);
    assert.match(problems[0], /структура — judge/u);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('сверка чистая: входы не меняются', () => {
  const graph = structuredClone(GRAPH);
  const task = { executor: 'subagent:worker', acceptorNode: 'judge', acceptor: 'subagent:coordinator' };
  const graphBefore = JSON.stringify(graph);
  const taskBefore = JSON.stringify(task);
  acceptorConsistency(graph, task);
  validateContract(graph, task);
  assert.equal(JSON.stringify(graph), graphBefore);
  assert.equal(JSON.stringify(task), taskBefore);
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('ACCEPTOR NODE TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
