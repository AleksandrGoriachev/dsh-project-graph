/**
 * 0564: собственное расписание — такой же маршрут запуска, как delegate.
 */
import assert from 'node:assert/strict';
import { validateStructure } from '../lib/structure-validator.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const NODE = (id, role, extra = {}) => ({ id, role, provider: 'opencode', model: 'deepseek-v4.1-flash', ...extra });
const EDGE = (from, to, kind) => ({ from, to, kind });
const codes = (result) => result.findings.map((item) => item.code);
const has = (result, code) => result.findings.some((item) => item.code === code);

function graph(testerExtra = {}, edges = []) {
  return {
    nodes: [NODE('coordinator', 'координатор'), NODE('tester-1', 'тестировщик', testerExtra)],
    edges: [EDGE('tester-1', 'coordinator', 'report'), ...edges],
  };
}

test('0564: tester с расписанием без delegate — no-route нет', () => {
  const result = validateStructure(graph({ schedule: { at: '04:00' } }), {});
  assert.equal(has(result, 'no-route'), false, JSON.stringify(codes(result)));
});

test('0564: tester без расписания и без delegate — no-route error', () => {
  const result = validateStructure(graph(), {});
  const row = result.findings.find((item) => item.code === 'no-route');
  assert.ok(row, JSON.stringify(codes(result)));
  assert.equal(row.severity, 'error');
  assert.match(row.message, /своего расписания нет/u);
  assert.match(row.fix.description || String(row.fix), /или задайте расписание/u);
});

test('0564: tester с расписанием и delegate — no-route нет', () => {
  const result = validateStructure(graph({ schedule: { at: '04:00' } },
    [EDGE('coordinator', 'tester-1', 'delegate')]), {});
  assert.equal(has(result, 'no-route'), false, JSON.stringify(codes(result)));
});

test('0564: расписание не отменяет приёмщика', () => {
  const result = validateStructure({
    nodes: [NODE('coordinator', 'координатор'), NODE('tester-1', 'тестировщик', { schedule: { at: '04:00' } })],
    edges: [],
  }, {});
  assert.equal(has(result, 'no-acceptor'), true, JSON.stringify(codes(result)));
});

test('0564: critic с расписанием ничего не меняет', () => {
  const result = validateStructure({
    nodes: [NODE('coordinator', 'координатор'), NODE('critic-1', 'критик', { schedule: { at: '04:00' } })],
    edges: [EDGE('critic-1', 'coordinator', 'report')],
  }, {});
  assert.equal(has(result, 'no-route'), false, JSON.stringify(codes(result)));
});

test('0564: пустое или не объектное расписание — не маршрут', () => {
  for (const schedule of [{ at: '' }, { at: '   ' }, null, '04:00']) {
    const result = validateStructure(graph({ schedule }), {});
    assert.equal(has(result, 'no-route'), true, JSON.stringify(schedule) + ': ' + JSON.stringify(codes(result)));
  }
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('SCHEDULED ROUTE READINESS ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('SCHEDULED ROUTE READINESS OK: ' + passed + '/' + passed);
