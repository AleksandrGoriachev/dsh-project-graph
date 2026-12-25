/**
 * 0447: монитор таймкипера — общая запись, видимое непокрытие и приём валидатором.
 *
 * Набор доказывает пять вещей задания:
 *   1. общая запись (без provider/model) переживает смену модели координатора
 *      между тиками и не даёт тишины;
 *   2. точная пара provider+model важнее общей при любом порядке записей;
 *   3. непустой монитор без совпадения даёт ровно одну запись uncovered на окно
 *      (второй тик того же окна — без дубля) и не даёт письма;
 *   4. пустой монитор — молчание без записи;
 *   5. запись без provider/model проходит валидатор структуры и читается обратно.
 *
 * Хранилище лога и журнал прогонов — временные каталоги (DSH_PROJECT_GRAPH_STORE,
 * PG_RUNS_DIR): настоящий ~/.dsh тест не трогает. DSH, сеть и LLM не нужны.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime, readGraph } from '../lib/api.js';
import { createScheduler } from '../lib/scheduler.js';
import { monitorEntryForModel, monitorUncoveredNotice } from '../lib/schedule.js';
import { validateStructure } from '../lib/structure-validator.js';
import { TimekeeperLog } from '../lib/timekeeper-log.js';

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

const SESSION = 'session-coordinator-0447';
const PERIOD = Object.freeze({ start: '09:00', end: '13:00', leadMinutes: 30 });
const LATE = Object.freeze({ start: '14:00', end: '15:00', leadMinutes: 30 });

/** Локальное «сегодня»: пояс машины, как у периодов монитора. */
const localAt = (hour, minute, day = 6) => new Date(2026, 10, day, hour, minute);

function coordinator(model = 'deepseek-v4.1-flash') {
  return { id: 'coordinator', role: 'координатор', provider: 'opencode', model, session: SESSION };
}

function keeper(monitor) {
  return { id: 'keeper', role: 'тайм-менеджер', ...(monitor === undefined ? {} : { monitor }) };
}

function graphOf(model, monitor) {
  return { version: 1, nodes: [coordinator(model), keeper(monitor)], edges: [] };
}

function makeProject(graph) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0447-'));
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  writeGraph(dir, graph);
  return dir;
}

function writeGraph(dir, graph) {
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify(graph, null, 2) + '\n');
}

/** Свои каталоги на каждый тест: чужие записи не должны ни мешать, ни скрывать дубли. */
async function withDirs(body) {
  const previousRuns = process.env.PG_RUNS_DIR;
  const previousStore = process.env.DSH_PROJECT_GRAPH_STORE;
  process.env.PG_RUNS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0447-runs-'));
  process.env.DSH_PROJECT_GRAPH_STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0447-store-'));
  try {
    return await body();
  } finally {
    if (previousRuns === undefined) delete process.env.PG_RUNS_DIR;
    else process.env.PG_RUNS_DIR = previousRuns;
    if (previousStore === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previousStore;
  }
}

function liveAgent(dir) {
  return {
    sessionId: SESSION,
    label: 'координатор: 0447',
    cwd: dir,
    messages: [],
    followup(message) { this.messages.push(message); },
    send(message) { this.messages.push(message); },
    sendMessage(message) { this.messages.push(message); },
  };
}

function makeScheduler(dir, agents) {
  const runtime = createGraphRuntime({ roots: [dir] });
  const warnings = [];
  const scheduler = createScheduler({
    runtime,
    getAgents: () => ({ roots: () => (Array.isArray(agents) ? agents : []) }),
    getSubagents: () => ({
      calls: [],
      getProvider: (name) => ({ name, capabilities: { agentOptions: true } }),
      async startActivation() { throw new Error('таймкипер не должен тратить прогон на LLM'); },
    }),
    getParent: () => ({ id: 'parent-1' }),
    logger: { warn: (message) => warnings.push(String(message)) },
    now: () => localAt(8, 0),
  });
  return { runtime, scheduler, warnings };
}

function logRows(dir, now = localAt(12, 0)) {
  return new TimekeeperLog().read({ root: dir, now });
}

function phases(dir, now = localAt(12, 0)) {
  return logRows(dir, now).map((row) => row && row.phase);
}

/* ---------- 1. общая запись и смена модели ---------- */

await test('C1.1 общая запись работает при смене модели координатора между тиками', async () => {
  await withDirs(async () => {
    const dir = makeProject(graphOf('model-one', [{ periods: [PERIOD] }]));
    const agent = liveAgent(dir);
    const { scheduler } = makeScheduler(dir, [agent]);

    const first = await scheduler.tick(localAt(8, 30));
    assert.equal(first.filter((item) => item && item.kind === 'timekeeper').length, 1,
      'общая запись покрывает первую модель: ' + JSON.stringify(first));
    assert.equal(agent.messages.length, 1, 'предупреждение доставлено живой сессии');

    /* Модель координатора сменилась, монитор не тронут — тишины быть не должно. */
    writeGraph(dir, graphOf('model-two', [{ periods: [PERIOD] }]));
    const second = await scheduler.tick(localAt(9, 0));
    assert.equal(second.filter((item) => item && item.kind === 'timekeeper').length, 1,
      'общая запись покрывает вторую модель: ' + JSON.stringify(second));
    assert.equal(agent.messages.length, 2, 'начало останова доставлено после смены модели');
    assert.deepEqual(phases(dir), ['warn', 'start'], 'в логе обе фазы, непокрытия нет');
  });
});

/* ---------- 2. точная запись важнее общей ---------- */

await test('C1.2 точная запись важнее общей при любом порядке', async () => {
  const exact = { provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [LATE] };
  const general = { periods: [PERIOD] };
  for (const monitor of [[general, exact], [exact, general]]) {
    assert.equal(monitorEntryForModel(monitor, 'opencode', 'deepseek-v4.1-flash'), exact,
      'точная пара выбрана независимо от порядка');
    assert.equal(monitorEntryForModel(monitor, 'opencode', 'другая'), general,
      'без точной пары остаётся общая запись');
  }
  /* Периоды точной записи — её, а не общей: в 08:30 предупреждения нет. */
  await withDirs(async () => {
    const dir = makeProject(graphOf('deepseek-v4.1-flash', [general, exact]));
    const agent = liveAgent(dir);
    const { scheduler } = makeScheduler(dir, [agent]);
    await scheduler.tick(localAt(8, 30));
    assert.equal(agent.messages.length, 0, 'общая запись не подменила периоды точной');
    await scheduler.tick(localAt(13, 30));
    assert.equal(agent.messages.length, 1, 'предупреждение точной записи доставлено');
    assert.deepEqual(phases(dir), ['warn']);
  });
});

/* ---------- 3. непокрытие: одна запись на окно, письма нет ---------- */

await test('C1.3 непустой монитор без совпадения: одна uncovered на окно и без письма', async () => {
  await withDirs(async () => {
    const dir = makeProject(graphOf('model-coordinator', [
      { provider: 'opencode', model: 'model-other', periods: [PERIOD] },
    ]));
    const agent = liveAgent(dir);
    const { scheduler } = makeScheduler(dir, [agent]);

    const launched = await scheduler.tick(localAt(8, 30));
    assert.equal(launched.filter((item) => item && item.kind === 'timekeeper').length, 0,
      'непокрытие не считается доставкой');
    assert.equal(agent.messages.length, 0, 'письма координатору нет');
    assert.deepEqual(phases(dir), ['uncovered'], 'одна запись uncovered');

    await scheduler.tick(localAt(8, 31));
    assert.deepEqual(phases(dir), ['uncovered'], 'второй тик того же окна без дубля');

    await scheduler.tick(localAt(9, 0));
    assert.deepEqual(phases(dir), ['uncovered', 'uncovered'], 'новое окно — новая запись');

    const row = logRows(dir)[0];
    assert.equal(row.text, 'монитор не покрывает модель координатора: opencode/model-coordinator');
    assert.equal(row.deliveredVia, 'journal', 'канал записи — только лог');
    const notice = monitorUncoveredNotice([{ periods: [PERIOD] }], 'opencode', 'model-x', localAt(8, 30));
    assert.match(notice.key, /^uncovered\u0000opencode\u0000model-x\u0000/u, 'ключ окна называет модель');
    assert.doesNotMatch(notice.key, /static/u, 'ключ окна — ближайшая активация, а не static');
    assert.match(monitorUncoveredNotice([{ periods: [] }], 'opencode', 'model-x', localAt(8, 30)).key,
      /static$/u, 'без активаций ключ static');
  });
});

/* ---------- 4. пустой монитор — молчание ---------- */

await test('C1.4 пустой монитор и узел без монитора: молчание без записи', async () => {
  await withDirs(async () => {
    const empty = makeProject(graphOf('deepseek-v4.1-flash', []));
    const emptyAgent = liveAgent(empty);
    const emptyScheduler = makeScheduler(empty, [emptyAgent]);
    await emptyScheduler.scheduler.tick(localAt(8, 30));
    await emptyScheduler.scheduler.tick(localAt(9, 0));
    assert.equal(emptyAgent.messages.length, 0, 'пустой монитор не пишет координатору');
    assert.deepEqual(logRows(empty), [], 'пустой монитор не оставляет записи');

    const none = makeProject(graphOf('deepseek-v4.1-flash', undefined));
    const noneAgent = liveAgent(none);
    const noneScheduler = makeScheduler(none, [noneAgent]);
    await noneScheduler.scheduler.tick(localAt(8, 30));
    assert.equal(noneAgent.messages.length, 0, 'узел без монитора молчит');
    assert.deepEqual(logRows(none), [], 'узел без монитора не оставляет записи');
  });
});

/* ---------- 5. запись без модели: валидатор структуры и чтение ---------- */

await test('C1.5 запись без provider/model проходит валидатор структуры и читается', async () => {
  await withDirs(async () => {
    const dir = makeProject(graphOf('deepseek-v4.1-flash', [{ periods: [PERIOD] }]));
    const runtime = createGraphRuntime({ roots: [dir] });
    const read = readGraph(runtime, dir);
    assert.deepEqual(read.errors, [], 'чтение структуры без ошибок: ' + JSON.stringify(read.errors));
    const node = read.graph.nodes.find((item) => item && item.id === 'keeper');
    assert.deepEqual(node.monitor, [{ periods: [PERIOD] }],
      'общая запись сохранена как есть, поля не подменены догадкой');
    const checked = validateStructure(read.graph);
    assert.equal(checked.ok, true,
      'валидатор структуры принял общую запись: ' + checked.findings.map((item) => item.code).join(','));
    assert.equal(monitorEntryForModel(node.monitor, 'opencode', 'любая-модель'),
      node.monitor[0], 'общая запись покрывает любую модель координатора');
  });
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('TIMEKEEPER MONITOR WILDCARD TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
