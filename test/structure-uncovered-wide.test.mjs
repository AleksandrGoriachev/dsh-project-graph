/**
 * 0609: непокрытие монитора считается по структуре, а не по каждому узлу.
 *
 * (а) один таймкипер с чужой моделью — прежняя находка с адресом узла;
 * (б) два таймкипера, один покрывает — тишина; (в) два, ни один не покрывает —
 * одна находка на первом узле; (г) пустой/отсутствующий монитор и координатор
 * без модели — тишина; (д) тот же набор на уровне предиката; (е) стенд
 * активации: чужой узел молчит, когда структура покрыта, и пишет uncovered,
 * когда не покрыта. Живой ~/.dsh не трогается: хранилище — временный каталог.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { monitorCoveredInStructure } from '../lib/schedule.js';
import { validateStructure } from '../lib/structure-validator.js';
import { createTimekeeperActivation } from '../lib/timekeeper-activate.js';

let passed = 0;
const failures = [];
const test = async (name, body) => {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
};

const PERIOD = Object.freeze({ start: '09:00', end: '13:00', leadMinutes: 30 });
const COORDINATOR = Object.freeze({ id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'deepseek-v4.1-flash' });
const FOREIGN = Object.freeze([{ provider: 'deepseek-official', model: 'deepseek-flash', periods: [PERIOD] }]);
const COVERING = Object.freeze([{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [PERIOD] }]);
const UNCOVERED_TEXT = 'монитор не покрывает модель координатора: opencode/deepseek-v4.1-flash';

const keeper = (id, monitor) => (monitor === undefined
  ? { id, role: 'таймкипер' }
  : { id, role: 'таймкипер', monitor });
const graphOf = (keepers, coordinator = COORDINATOR) => ({ version: 1, nodes: [coordinator, ...keepers], edges: [] });
const uncovered = (result) => result.findings.filter((item) => item.code === 'timekeeper-uncovered');

await test('а: один таймкипер с чужой моделью — одна находка с адресом узла', () => {
  const found = uncovered(validateStructure(graphOf([keeper('keeper', FOREIGN)]), {}));
  assert.equal(found.length, 1, 'ровно одна находка');
  assert.equal(found[0].severity, 'warning');
  assert.equal(found[0].node, 'keeper');
  assert.equal(found[0].message, UNCOVERED_TEXT);
  assert.deepEqual(found[0].fix, {
    kind: 'safe', code: 'monitor-add-model',
    description: 'Добавьте в monitor узла запись для opencode/deepseek-v4.1-flash',
  });
});

await test('б: два таймкипера, один покрывает модель координатора — находки нет', () => {
  const found = uncovered(validateStructure(graphOf([keeper('keeper-1', FOREIGN), keeper('keeper-2', COVERING)]), {}));
  assert.deepEqual(found, [], 'покрытие есть у keeper-2 — структура покрыта');
});

await test('в: два таймкипера, ни один не покрывает — одна находка на первом узле', () => {
  const found = uncovered(validateStructure(graphOf([keeper('keeper-1', FOREIGN), keeper('keeper-2', FOREIGN)]), {}));
  assert.equal(found.length, 1, 'одна находка, а не по одной на узел');
  assert.equal(found[0].node, 'keeper-1', 'адрес — первый узел с монитором');
  assert.equal(found[0].message, UNCOVERED_TEXT);
});

await test('г: пустой монитор, узел без монитора, координатор без модели — тишина', () => {
  assert.deepEqual(uncovered(validateStructure(graphOf([keeper('keeper-1', [])]), {})), []);
  assert.deepEqual(uncovered(validateStructure(graphOf([keeper('keeper-1')]), {})), []);
  for (const coordinator of [
    { id: 'coordinator', role: 'координатор', provider: 'opencode' },
    { id: 'coordinator', role: 'координатор' },
  ]) {
    const graph = graphOf([keeper('keeper-1', FOREIGN), keeper('keeper-2', FOREIGN)], coordinator);
    assert.deepEqual(uncovered(validateStructure(graph, {})), [], JSON.stringify(coordinator));
  }
});

await test('д: monitorCoveredInStructure — те же случаи на уровне предиката', () => {
  const pair = (nodes) => monitorCoveredInStructure(nodes, COORDINATOR.provider, COORDINATOR.model);
  assert.equal(pair([keeper('keeper', FOREIGN)]), false, 'чужой монитор не покрывает');
  assert.equal(pair([keeper('keeper-1', FOREIGN), keeper('keeper-2', COVERING)]), true, 'покрывает второй узел');
  assert.equal(pair([keeper('keeper', [{ periods: [PERIOD] }])]), true, 'общая запись — покрытие, как раньше');
  assert.equal(pair([keeper('keeper', [])]), false, 'пустой монитор');
  assert.equal(pair([keeper('keeper')]), false, 'монитора нет');
  assert.equal(pair([keeper('keeper-1', FOREIGN), keeper('keeper-2', FOREIGN)]), false, 'не покрывает никто');
  assert.equal(monitorCoveredInStructure([keeper('keeper', COVERING)], '', COORDINATOR.model), false, 'координатор без провайдера');
  assert.equal(monitorCoveredInStructure([keeper('keeper', COVERING)], COORDINATOR.provider, ''), false, 'координатор без модели');
  assert.equal(monitorCoveredInStructure(null, COORDINATOR.provider, COORDINATOR.model), false, 'узлов нет');
});

/** Хранилище и корень — временные: настоящий ~/.dsh тест не читает и не меняет. */
async function withStore(body) {
  const key = 'DSH_PROJECT_GRAPH_STORE';
  const previous = process.env[key];
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-0609-store-'));
  process.env[key] = store;
  try { return await body(); } finally {
    if (previous === undefined) delete process.env[key]; else process.env[key] = previous;
    fs.rmSync(store, { recursive: true, force: true });
  }
}

/** Один вызов активации для узла nodeId; возвращает журнальные записи. */
async function activate(graph, nodeId, at) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-0609-root-'));
  const log = [];
  const activateTimekeeper = createTimekeeperActivation({
    coordinatorNodeOf: (g) => g.nodes.find((node) => node.id === 'coordinator') || null,
    coordinatorHandle: () => null,
    deliverToHandle: async () => ({ ok: false, errors: ['нет получателя'] }),
    writeTimekeeperLog: (dir, node, state) => {
      log.push({ node: node.id, phase: state.state });
      return { ok: true };
    },
    recordTimekeeper: () => {},
    timekeeperNotice: () => '',
    noticeKey: () => 'key-' + log.length,
    warn: () => {},
    sentNotices: new Set(),
    loggedNotices: new Set(),
    uncoveredNotices: new Set(),
    withTimeout: (promise) => promise,
    WAKE_DELIVERY_TIMEOUT_MS: 1000,
    errorText: (error) => String(error && error.message ? error.message : error),
  });
  try {
    await activateTimekeeper(root, graph.nodes.find((node) => node.id === nodeId), graph, at);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  return log;
}

await test('е: активация молчит, когда структура покрыта, и пишет uncovered без покрытия', async () => {
  await withStore(async () => {
    const at = new Date(2026, 11, 9, 8, 0);
    const covered = await activate(graphOf([keeper('keeper-1', FOREIGN), keeper('keeper-2', COVERING)]), 'keeper-1', at);
    assert.deepEqual(covered, [], 'структура покрыта — uncovered не отправляется и не пишется');
    const lone = await activate(graphOf([keeper('keeper-1', FOREIGN)]), 'keeper-1', at);
    assert.deepEqual(lone, [{ node: 'keeper-1', phase: 'uncovered' }], 'прежнее непокрытие цело');
  });
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('STRUCTURE UNCOVERED WIDE OK: ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
