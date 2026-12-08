/**
 * 0582: непокрытие монитора таймкипера — находка валидатора, а не тайна журнала.
 *
 * Набор проверяет прямой validateStructure и validationReport на временном
 * корне: чужой монитор даёт warning timekeeper-uncovered с адресом узла;
 * покрытие, пустой монитор, координатор без модели и отсутствие координатора —
 * молчание. Живой ~/.dsh не трогается, сеть и LLM не нужны.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { validateStructure, validationReport } from '../lib/structure-validator.js';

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

const PERIOD = Object.freeze({ start: '09:00', end: '13:00', leadMinutes: 30 });
const COORDINATOR = Object.freeze({ provider: 'opencode', model: 'model-a' });

/** Граф в форме lib/graph.js: координатор и таймкипер; монитор — как задан. */
function graphOf(coordinator, monitor) {
  const keeper = monitor === undefined
    ? { id: 'keeper', role: 'таймкипер' }
    : { id: 'keeper', role: 'таймкипер', monitor };
  return {
    version: 1,
    nodes: [{ id: 'coordinator', role: 'координатор', ...coordinator }, keeper],
    edges: [],
  };
}

function uncovered(result) {
  return result.findings.find((item) => item.code === 'timekeeper-uncovered');
}

await test('монитор на чужую модель — warning timekeeper-uncovered с адресом узла', () => {
  const result = validateStructure(graphOf(COORDINATOR, [
    { provider: 'opencode', model: 'model-b', periods: [PERIOD] },
  ]), {});
  const item = uncovered(result);
  assert.ok(item, 'находка есть: ' + JSON.stringify(result.findings));
  assert.equal(item.severity, 'warning');
  assert.equal(item.node, 'keeper');
  assert.equal(item.message, 'монитор не покрывает модель координатора: opencode/model-a');
  assert.deepEqual(item.fix, {
    kind: 'safe',
    code: 'monitor-add-model',
    description: 'Добавьте в monitor узла запись для opencode/model-a',
  });
  assert.equal(result.ok, true, 'предупреждение не блокирует запуск');
});

await test('монитор покрывает пару координатора — находки нет', () => {
  for (const monitor of [
    [{ provider: 'opencode', model: 'model-a', periods: [PERIOD] }],
    [{ periods: [PERIOD] }],
  ]) {
    assert.equal(uncovered(validateStructure(graphOf(COORDINATOR, monitor), {})), undefined);
  }
});

await test('пустой монитор и узел без монитора — находки нет', () => {
  assert.equal(uncovered(validateStructure(graphOf(COORDINATOR, []), {})), undefined);
  assert.equal(uncovered(validateStructure(graphOf(COORDINATOR, undefined), {})), undefined);
});

await test('у координатора нет модели или провайдера — находки нет', () => {
  for (const coordinator of [{ provider: 'opencode' }, {}, { model: 'model-a' }]) {
    const graph = graphOf(coordinator, [{ provider: 'opencode', model: 'model-b', periods: [PERIOD] }]);
    assert.equal(uncovered(validateStructure(graph, {})), undefined, JSON.stringify(coordinator));
  }
});

await test('координатора нет — находки нет', () => {
  const graph = {
    version: 1,
    nodes: [{ id: 'keeper', role: 'таймкипер', monitor: [{ provider: 'opencode', model: 'model-b', periods: [PERIOD] }] }],
    edges: [],
  };
  assert.equal(uncovered(validateStructure(graph, {})), undefined);
});

await test('validationReport: находка в общем findings и ok:true', () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-uncovered-0582-')));
  try {
    fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
    const graph = graphOf(COORDINATOR, [{ provider: 'opencode', model: 'model-b', periods: [PERIOD] }]);
    fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify(graph, null, 2));
    const report = validationReport(root, {});
    const item = report.findings.find((row) => row.code === 'timekeeper-uncovered' && row.node === 'keeper');
    assert.ok(item, 'находка в отчёте: ' + JSON.stringify(report.findings));
    assert.equal(item.severity, 'warning');
    assert.equal(report.ok, true, 'warning не делает структуру неисправной');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('STRUCTURE UNCOVERED TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
