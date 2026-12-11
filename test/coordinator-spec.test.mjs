/**
 * 0571: спека координатора у каждого шаблона и в сиде.
 */
import assert from 'node:assert/strict';
import { COORDINATOR_SEED, COORDINATOR_SPEC } from '../lib/graph.js';
import { MIXED_STARTER_GRAPH, STARTER_GRAPH, TEAM_STARTER_GRAPH, workspaceStructureDocument } from '../lib/api.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0571: спека содержит DoD, долг обмена и правила источников', () => {
  assert.match(COORDINATOR_SPEC, /Definition of Done/u);
  assert.match(COORDINATOR_SPEC, /Долг обмена — это обязательство/u);
  assert.match(COORDINATOR_SPEC, /со ссылкой на источник/u);
  assert.match(COORDINATOR_SPEC, /не подтверждено/u);
  assert.match(COORDINATOR_SPEC, /При нехватке фактов/u);
  assert.match(COORDINATOR_SPEC, /\[факт\] \/ \[вывод\] \/ \[догадка\]/u);
});

test('0571: сид координатора несёт ту же спеку', () => {
  assert.equal(COORDINATOR_SEED.prompt, COORDINATOR_SPEC);
});

test('0571: все шаблоны с координатором несут тот же текст', () => {
  for (const graph of [STARTER_GRAPH, MIXED_STARTER_GRAPH, TEAM_STARTER_GRAPH]) {
    const node = graph.nodes.find((item) => item.id === 'coordinator');
    assert.ok(node, 'в шаблоне нет координатора');
    assert.equal(node.prompt, COORDINATOR_SPEC);
  }
});

test('0571: документ стартовой структуры несёт спеку координатора', () => {
  const document = workspaceStructureDocument();
  assert.equal(document.nodes[0].prompt, COORDINATOR_SPEC);
  assert.match(document.nodes[0].prompt, /Definition of Done/u);
});

test('0571: стартовая структура содержит непустой prompt координатора', () => {
  const node = STARTER_GRAPH.nodes.find((item) => item.id === 'coordinator');
  assert.ok(node && typeof node.prompt === 'string' && node.prompt.trim());
});

test('0571: спеки других узлов не изменены', () => {
  const worker = STARTER_GRAPH.nodes.find((item) => item.id === 'worker');
  assert.match(worker.prompt, /Роль: исполнитель/u);
  assert.notEqual(worker.prompt, COORDINATOR_SPEC);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('COORDINATOR SPEC TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('COORDINATOR SPEC TEST OK: ' + passed + '/' + passed);
