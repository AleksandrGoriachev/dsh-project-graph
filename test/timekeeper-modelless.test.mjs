/**
 * 0476: таймкипер без модели.
 *
 * Валидатор структуры не требует provider/model у timekeeper; маршрут запуска
 * такого узла не собирается (существующий отказ node-without-model); уведомления
 * warn/start/end считаются из monitor и времени, ложатся в журнал, в idle тишина;
 * monitor читается обратно без подмены. Без живого DSH и ~/.dsh.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime, readGraph } from '../lib/api.js';
import { buildGraph } from '../lib/graph.js';
import { validateStructure } from '../lib/structure-validator.js';
import { resolveNodePlan } from '../lib/spawn.js';
import { createScheduler } from '../lib/scheduler.js';
import { TimekeeperLog } from '../lib/timekeeper-log.js';
import { monitorStateAt } from '../lib/schedule.js';
import { timekeeperNoticeAt } from '../lib/timekeeper-notice.js';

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

const LOCAL = (hour, minute, day = 6) => new Date(2026, 10, day, hour, minute);
const PERIOD = { start: '09:00', end: '13:00', leadMinutes: 30 };
const COORDINATOR = { id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'deepseek-v4.1-flash' };
const MONITOR = [{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [PERIOD] }];
/* Узел без provider/model: именно он должен быть валиден и работать. */
const KEEPER = { id: 'timekeeper-1', role: 'тайм-менеджер', monitor: MONITOR };

function project(graph) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-0476-'));
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify(graph, null, 2));
  return dir;
}

function built(graph) {
  return buildGraph([{ name: 'graph.json', text: JSON.stringify(graph) }], { dirName: 'structure' });
}

async function withDirs(body) {
  const previousStore = process.env.DSH_PROJECT_GRAPH_STORE;
  process.env.DSH_PROJECT_GRAPH_STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-0476-store-'));
  try {
    return await body();
  } finally {
    if (previousStore === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previousStore;
  }
}

function schedulerFor(dir, agent) {
  const calls = [];
  const scheduler = createScheduler({
    runtime: createGraphRuntime({ roots: [dir] }),
    getAgents: () => ({ roots: () => (agent ? [agent] : []) }),
    getSubagents: () => ({
      calls,
      getProvider: (name) => ({ name, capabilities: { agentOptions: true } }),
      async startActivation(spec) {
        calls.push(spec);
        throw new Error('таймкипер не должен запускать модель');
      },
    }),
    getParent: () => ({ id: 'parent-1' }),
    now: () => LOCAL(8, 0),
  });
  return { scheduler, calls };
}

function liveAgent(dir) {
  return {
    sessionId: 'coordinator-session',
    label: 'координатор: 0476',
    cwd: dir,
    messages: [],
    followup(message) { this.messages.push(message); },
    send(message) { this.messages.push(message); },
    sendMessage(message) { this.messages.push(message); },
  };
}

/* ------------------------------------------------------------------ */

await test('0476: узел timekeeper без provider/model валиден, model-missing нет', () => {
  const graph = built({ version: 1, nodes: [COORDINATOR, KEEPER] });
  assert.deepEqual(graph.errors, [], 'сборка графа: ' + JSON.stringify(graph.errors));
  const checked = validateStructure(graph.graph, { knownProviders: ['opencode'], forceModelCheck: true });
  const codes = checked.findings.map((item) => item.code);
  assert.ok(!codes.includes('model-missing'), 'model-missing у безмодельного таймкипера: ' + codes.join(','));
  assert.ok(!codes.includes('provider-missing'), 'provider-missing у безмодельного таймкипера: ' + codes.join(','));
  assert.equal(checked.ok, true, 'структура valid: ' + JSON.stringify(checked.findings));
});

await test('0476: timekeeper с моделью проверяется как обычный узел', () => {
  const withModel = {
    id: 'timekeeper-2', role: 'тайм-менеджер', provider: 'ghost', model: 'm', monitor: MONITOR,
  };
  const checked = validateStructure(built({ version: 1, nodes: [COORDINATOR, withModel] }).graph,
    { knownProviders: ['opencode'], forceModelCheck: true });
  const codes = checked.findings.map((item) => item.code);
  assert.ok(codes.includes('provider-missing'),
    'неизвестный провайдер таймкипера не проверен: ' + JSON.stringify(checked.findings));
});

await test('0476: маршрут запуска безмодельного таймкипера — отказ', () => {
  /*
   * R2/0476: контракт просил код timekeeper-modelless, но RouteResolver.js вне
   * allowedPaths. Фактический отказ уже есть — node-without-model; это
   * зафиксированное отклонение, отдельный код — follow-up.
   */
  const graph = built({ version: 1, nodes: [COORDINATOR, KEEPER] }).graph;
  const plan = resolveNodePlan(graph, KEEPER.id);
  assert.equal(plan.ok, false, 'план запуска не должен собираться: ' + JSON.stringify(plan));
  assert.equal(plan.code, 'node-without-model', 'код отказа маршрута называет отсутствие модели');
  assert.match(plan.message, /не задана модель/u);
});

await test('0476: уведомления warn/start/end идут без модели узла, idle молчит', async () => {
  await withDirs(async () => {
    const dir = project({ version: 1, nodes: [COORDINATOR, KEEPER] });
    const agent = liveAgent(dir);
    const { scheduler, calls } = schedulerFor(dir, agent);

    await scheduler.tick(LOCAL(7, 0));
    assert.equal(agent.messages.length, 0, 'idle не пишет координатору');
    assert.deepEqual(new TimekeeperLog().read({ root: dir, now: LOCAL(7, 1) }), [], 'idle не пишет в журнал');

    await scheduler.tick(LOCAL(8, 30));
    assert.equal(agent.messages.length, 1, 'warn доставлен');
    assert.match(agent.messages[0].content[0].text, /останов с 09:00 до 13:00, осталось 30 минут/u);

    await scheduler.tick(LOCAL(9, 0));
    assert.equal(agent.messages.length, 2, 'start доставлен');
    assert.match(agent.messages[1].content[0].text, /останов включён/u);

    await scheduler.tick(LOCAL(13, 0));
    assert.equal(agent.messages.length, 3, 'end доставлен');
    assert.match(agent.messages[2].content[0].text, /останов снят/u);

    const rows = new TimekeeperLog().read({ root: dir, now: LOCAL(13, 1) });
    assert.deepEqual(rows.map((row) => row.phase), ['warn', 'start', 'end'], 'фазы в журнале');
    assert.ok(rows.every((row) => row.node === KEEPER.id), 'записи журнала — от timekeeper-1');
    assert.equal(calls.length, 0, 'модель для таймкипера не запускалась');
  });
});

await test('0476: таймкипер без модели не зависит от модели узла (noticeAt — только monitor/время)', () => {
  const coordinator = { provider: 'opencode', model: 'deepseek-v4.1-flash' };
  const warn = timekeeperNoticeAt(MONITOR, coordinator, LOCAL(8, 30));
  assert.equal(warn.phase, 'warn');
  assert.match(warn.text, /осталось 30 минут/u);
  assert.equal(timekeeperNoticeAt(MONITOR, coordinator, LOCAL(9, 30)).phase, 'idle', 'inside — тишина');
  assert.equal(timekeeperNoticeAt([], coordinator, LOCAL(8, 30)).phase, 'idle', 'пустой monitor — тишина');
  assert.equal(timekeeperNoticeAt(MONITOR, { provider: 'opencode', model: 'other' }, LOCAL(8, 30)).phase, 'uncovered',
    'чужая модель координатора — видимое непокрытие, письма нет');
  assert.equal(monitorStateAt(MONITOR[0], LOCAL(9, 0)).state, 'start');
});

await test('0476: monitor без модели читается обратно без подмены', () => {
  const dir = project({ version: 1, nodes: [COORDINATOR, KEEPER] });
  const runtime = createGraphRuntime({ roots: [dir] });
  const read = readGraph(runtime, dir);
  assert.deepEqual(read.errors, [], 'чтение структуры: ' + JSON.stringify(read.errors));
  const node = read.graph.nodes.find((item) => item && item.id === KEEPER.id);
  assert.equal(node.provider, undefined, 'provider у узла не появился');
  assert.equal(node.model, undefined, 'model у узла не появился');
  assert.deepEqual(node.monitor, MONITOR, 'monitor прочитан как записан');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('ПРОВАЛ: ' + failure.name);
  console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
}
console.log('TIMEKEEPER MODELLESS TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
