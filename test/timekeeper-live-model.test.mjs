#!/usr/bin/env node
/**
 * 0750: таймкипер сверяется с ЖИВОЙ моделью координатора и уведомляет только
 * запись monitor, которая эту модель покрывает.
 *
 * Прямые проверки timekeeperNoticesAt:
 * (а) монитор из A и B — уведомление только по записи координатора A;
 * (б) две записи opencode-go и opencode с одной моделью (дубль default-workspace) —
 *     ровно одно уведомление, а не по письму на запись;
 * (в) непокрытая модель C — ровно одно uncovered, без писем чужих записей.
 *
 * Настоящий планировщик с живым агентом координатора:
 * (г) граф указывает статическую модель A, agent.model.current() → B, оба окна
 *     активны, тик 09:05 (догоняющий путь) — ровно одно письмо B, без A;
 * (д) переключение модели между тиками: тот же живой агент, current() сначала A
 *     (тик 09:05 — одно письмо A), затем B (тик 09:06 — одно письмо B, без
 *     повторного A); статический маршрут графа намеренно противоположен живому
 *     и игнорируется.
 *
 * Живой агент: id, sessionId, cwd корня, running: true, sendMessage и
 * model: { current: () => route }; getAgents отдаёт его планировщику. Новый
 * экземпляр планировщика на тик проверяет устойчивый след. Временные каталоги
 * — только /tmp/pg-0750-* и убираются после прогона; сеть, LLM и живой ~/.dsh
 * не нужны и не трогаются.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createScheduler } from '../lib/scheduler.js';
import { TimekeeperLog } from '../lib/timekeeper-log.js';
import { timekeeperNoticesAt } from '../lib/timekeeper-notice.js';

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

/** Локальное «сегодня» — пояс машины, как у периодов монитора. */
const localAt = (hour, minute, day = 6) => new Date(2026, 10, day, hour, minute);
const period = (start, end) => ({ start, end, leadMinutes: 30 });
const record = (provider, model, periods = [period('09:00', '13:00')]) => ({ provider, model, periods });
const temp = (suffix) => fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0750-' + suffix + '-'));

const A = record('opencode', 'model-a');
const B = record('opencode', 'model-b');
const COORDINATOR_A = { provider: 'opencode', model: 'model-a' };
const COORDINATOR_B = { provider: 'opencode', model: 'model-b' };

/** Граф: статический координатор и таймкипер с монитором. */
function writeGraph(root, coordinator, monitor) {
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1,
    nodes: [
      { id: 'coordinator', role: 'координатор', ...coordinator },
      { id: 'timekeeper-1', role: 'тайм-менеджер', monitor },
    ],
  }, null, 2));
}

/** Живой координатор и временные хранилище/прогоны. */
function sandbox(root, initialRoute) {
  const store = temp('store');
  const runs = temp('runs');
  const previous = { store: process.env.DSH_PROJECT_GRAPH_STORE, runs: process.env.PG_RUNS_DIR };
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  process.env.PG_RUNS_DIR = runs;
  let route = initialRoute;
  const currentCalls = [];
  const sent = [];
  const agent = {
    id: 'live-coordinator', sessionId: 'live-coordinator', cwd: root,
    label: 'координатор: 0750', running: true,
    async sendMessage(message) {
      sent.push(message && Array.isArray(message.content) ? message.content[0].text : String(message));
    },
    model: {
      current() {
        currentCalls.push(route);
        return route;
      },
    },
  };
  /* Новый экземпляр планировщика на тик: проверяется устойчивый след, не память. */
  const make = (moment) => createScheduler({
    runtime: createGraphRuntime({ roots: [root] }),
    getAgents: () => ({ list: () => [agent] }),
    getActivity: () => new Map(),
    getParent: () => ({ id: 'parent-1' }),
    logger: { warn() {} },
    now: () => moment,
  });
  const setRoute = (next) => { route = next; };
  const rows = (moment) => new TimekeeperLog({ logger: { warn() {} } }).read({ root, now: moment });
  const restore = () => {
    if (previous.store === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous.store;
    if (previous.runs === undefined) delete process.env.PG_RUNS_DIR;
    else process.env.PG_RUNS_DIR = previous.runs;
    fs.rmSync(store, { recursive: true, force: true });
    fs.rmSync(runs, { recursive: true, force: true });
  };
  return { agent, sent, currentCalls, make, setRoute, rows, restore };
}

/** Воркспейс с графом; возвращает root и каталог-родителя для уборки. */
function workspace(coordinator, monitor) {
  const parent = temp('ws');
  const root = path.join(parent, 'root');
  writeGraph(root, coordinator, monitor);
  return { parent, root };
}

/* (а) 0750: A и B в мониторе — уведомляет только запись координатора A. */
await test('0750: монитор A/B — уведомление только по записи координатора A', () => {
  const notices = timekeeperNoticesAt([A, B], COORDINATOR_A, localAt(9, 0));
  assert.equal(notices.length, 1, 'одно уведомление, а не по записи на модель: ' + JSON.stringify(notices));
  assert.equal(notices[0].phase, 'start');
  assert.equal(notices[0].entry, A, 'уведомление принадлежит записи A');
  assert.match(notices[0].text, /opencode\/model-a/u, 'модель координатора названа: ' + notices[0].text);
  assert.doesNotMatch(notices[0].text, /model-b/u, 'чужая модель B не названа: ' + notices[0].text);
  const forB = timekeeperNoticesAt([A, B], COORDINATOR_B, localAt(9, 0));
  assert.equal(forB.length, 1, 'у координатора B своё одно уведомление');
  assert.equal(forB[0].entry, B, 'уведомление B принадлежит записи B');
});

/* (б) 0750: две записи с одной моделью (default-workspace) — ровно одно уведомление. */
await test('0750: дубль opencode-go и opencode с одной моделью — ровно одно уведомление', () => {
  const duplicate = [
    record('opencode-go', 'deepseek-v4.1-flash'),
    record('opencode', 'deepseek-v4.1-flash'),
  ];
  const notices = timekeeperNoticesAt(duplicate, { provider: 'opencode', model: 'deepseek-v4.1-flash' }, localAt(9, 0));
  assert.equal(notices.length, 1, 'одно письмо на окно, а не два: ' + JSON.stringify(notices));
  assert.equal(notices[0].phase, 'start');
  assert.equal(notices[0].entry, duplicate[0], 'выбрана первая покрывающая запись monitorEntryForModel');
  assert.match(notices[0].text, /opencode-go\/deepseek-v4\.1-flash/u,
    'текст называет выбранную запись: ' + notices[0].text);
  assert.doesNotMatch(notices[0].text, /opencode\/deepseek-v4\.1-flash/u,
    'вторая запись-дубль не уведомляет: ' + notices[0].text);
});

/* (в) 0750: непокрытая модель — ровно одно uncovered, без писем чужих записей. */
await test('0750: непокрытая модель — ровно одно uncovered', () => {
  const notices = timekeeperNoticesAt([A, B], { provider: 'opencode', model: 'model-c' }, localAt(9, 0));
  assert.equal(notices.length, 1, 'ровно одно uncovered: ' + JSON.stringify(notices));
  assert.equal(notices[0].phase, 'uncovered');
  assert.match(notices[0].text, /opencode\/model-c/u, 'названа непокрытая модель: ' + notices[0].text);
  assert.ok(!notices.some((notice) => notice.entry === A || notice.entry === B),
    'чужие записи не уведомляют при непокрытии');
  /* Окно идёт, но модель всё ещё не покрыта — по-прежнему одно uncovered. */
  const active = timekeeperNoticesAt([A, B], { provider: 'opencode', model: 'model-c' }, localAt(9, 5));
  assert.equal(active.length, 1, 'в активном окне чужих моделей — одно uncovered: ' + JSON.stringify(active));
  assert.equal(active[0].phase, 'uncovered');
});

/* (г) 0750: настоящий планировщик — живая модель B при статическом графе A. */
await test('0750: планировщик берёт живую модель B (тик 09:05 — одно письмо B, без A)', async () => {
  const { parent, root } = workspace({ id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'model-a' },
    [A, B]);
  const box = sandbox(root, COORDINATOR_B);
  try {
    await box.make(localAt(9, 5)).tick(localAt(9, 5));
    assert.equal(box.sent.length, 1, 'ровно одно письмо: ' + JSON.stringify(box.sent));
    assert.match(box.sent[0], /model-b/u, 'письмо называет живую модель B: ' + box.sent[0]);
    assert.doesNotMatch(box.sent[0], /model-a/u, 'статическая модель графа A не уведомляет: ' + box.sent[0]);
    const rows = box.rows(localAt(9, 6));
    assert.equal(rows.length, 1, 'одна запись журнала: ' + JSON.stringify(rows));
    assert.match(rows[0].text, /model-b/u, 'журнал — по живой модели B');
    assert.ok(box.currentCalls.length >= 1, 'agent.model.current() вызывался');
    assert.equal(box.currentCalls[0].model, 'model-b', 'источник модели — model.current()');
  } finally {
    box.restore();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

/* (д) 0750: переключение модели между тиками; статический маршрут графа игнорируется. */
await test('0750: переключение A→B между тиками — по письму на модель, без повтора A', async () => {
  /* Статический маршрут графа намеренно противоположен живой модели на каждом тике. */
  const { parent, root } = workspace({ id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'model-b' },
    [A, B]);
  const box = sandbox(root, COORDINATOR_A);
  try {
    await box.make(localAt(9, 5)).tick(localAt(9, 5));
    assert.equal(box.sent.length, 1, 'первый тик — одно письмо: ' + JSON.stringify(box.sent));
    assert.match(box.sent[0], /model-a/u, 'живая A названа: ' + box.sent[0]);
    assert.doesNotMatch(box.sent[0], /model-b/u, 'статическая B графа не уведомляет: ' + box.sent[0]);

    /* Тот же живой агент переключился на B; граф теперь статически указывает A. */
    box.setRoute(COORDINATOR_B);
    writeGraph(root, { id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'model-a' }, [A, B]);
    await box.make(localAt(9, 6)).tick(localAt(9, 6));
    assert.equal(box.sent.length, 2, 'второй тик — ещё одно письмо: ' + JSON.stringify(box.sent));
    assert.match(box.sent[1], /model-b/u, 'живая B названа: ' + box.sent[1]);
    assert.doesNotMatch(box.sent[1], /model-a/u, 'повторного A нет: ' + box.sent[1]);
    assert.ok(box.currentCalls.every((route) => route && typeof route.provider === 'string'
      && typeof route.model === 'string'), 'каждый вызов current() вернул маршрут');

    const rows = box.rows(localAt(9, 7));
    assert.equal(rows.length, 2, 'две записи журнала — по одной на модель: ' + JSON.stringify(rows.map((row) => row.text)));
    assert.match(rows[0].text, /model-a/u);
    assert.match(rows[1].text, /model-b/u);
    assert.equal(rows.filter((row) => /model-a/u.test(row.text)).length, 1, 'A не повторён');
    assert.equal(rows.filter((row) => /model-b/u.test(row.text)).length, 1, 'B один раз');
  } finally {
    box.restore();
    fs.rmSync(parent, { recursive: true, force: true });
  }
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('ПРОВАЛ: ' + failure.name);
  console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
}
console.log('TIMEKEEPER LIVE MODEL TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
