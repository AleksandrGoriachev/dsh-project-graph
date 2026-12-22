/**
 * 0661: ключ дедупликации различает ЗАПИСЬ монитора, а не маршрут.
 * 0750: уведомляет только запись, покрывающая живую модель координатора.
 *
 * История 11.12: заказчик получил два письма об одном окне — в structure/graph.json
 * у таймкипера две записи monitor с одинаковыми периодами. Отменённая 0660 убрала
 * provider/model из ключа и схлопнула окна РАЗНЫХ записей, сломав 0588. Правило:
 * окно опознаётся порядковым номером записи в monitor, а смена маршрута внутри
 * одной записи между тиками того же окна — это то же окно.
 *
 * 0750 отменяет часть 0588: две записи monitor с РАЗНЫМИ моделями больше не дают
 * двух писем — уведомление получает только выбранная monitorEntryForModel запись
 * для модели координатора. Дедуп окна (база root + узел + номер записи + момент +
 * фаза) при этом не меняется: он отвечает за повторы того же окна.
 *
 * Здесь проверяется база окна и все пути доставки:
 * (а) одна запись, смена провайдера/модели между тиками того же окна — одно письмо;
 * (б) повторный тик той же фазы — молчит;
 * (в) догоняющая доставка после доставки того же окна — молчит;
 * (г) запись очереди (late) для уже доставленного окна — не досылается;
 * (д) две записи монитора с разными моделями — одно уведомление по модели координатора (0750);
 * (е) ключ не содержит «[object Object]», провайдера и модели.
 *
 * Воркспейс — временный каталог /tmp/pg-0750-*; хранилище и журнал прогонов
 * подменяются переменными DSH_PROJECT_GRAPH_STORE и PG_RUNS_DIR. Живой ~/.dsh не
 * трогается, сеть и LLM не нужны: координатор — живая сессия с sendMessage из теста.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createScheduler } from '../lib/scheduler.js';
import { TimekeeperLog } from '../lib/timekeeper-log.js';
import { SENT_FILE } from '../lib/timekeeper-sent.js';
import { PENDING_FILE } from '../lib/timekeeper-pending.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const PERIOD = { start: '09:00', end: '13:00', leadMinutes: 30 };
const ROUTE_A = { provider: 'opencode', model: 'deepseek-v4.1-flash' };
const ROUTE_B = { provider: 'opencode-go', model: 'glm-5' };
const record = (route) => ({ ...route, periods: [PERIOD] });
const at = (hour, minute, second = 0) => new Date(2026, 10, 6, hour, minute, second);

/** Окно-фаза в ключе: root + узел + номер записи + момент активации + фаза. */
const baseKey = (root, phase = 'start', index = 0) =>
  [root, 'timekeeper-1', String(index), at(9, 0, 0).toISOString(), phase].join('\u0000');

function workspace(coordinator = ROUTE_A, monitor = [record(ROUTE_A)]) {
  const parent = temp('pg-0750-');
  const root = path.join(parent, 'ws');
  writeGraph(root, coordinator, monitor);
  return root;
}

/** Перезапись графа: тот же воркспейс, другой маршрут или другой монитор. */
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

/** Песочница: своё хранилище и журнал прогонов, живая сессия координатора. */
function sandbox(root) {
  const store = temp('pg-0750-store-');
  const runs = temp('pg-0750-runs-');
  const previous = { store: process.env.DSH_PROJECT_GRAPH_STORE, runs: process.env.PG_RUNS_DIR };
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  process.env.PG_RUNS_DIR = runs;
  const agents = [];
  const sent = [];
  const agent = {
    id: 's-coord', sessionId: 's-coord', cwd: root, label: 'coordinator', running: true,
    async sendMessage(message) {
      sent.push(message && Array.isArray(message.content) ? message.content[0].text : String(message));
    },
  };
  /* Новый экземпляр планировщика на тик: проверяется устойчивый след, а не память. */
  const make = () => createScheduler({
    runtime: createGraphRuntime({ roots: [root] }),
    getAgents: () => ({ list: () => agents.slice() }),
    getParent: () => ({ id: 'parent-1' }),
    logger: { warn: () => {} },
    now: () => at(9, 0, 8),
  });
  const log = (now = at(9, 0, 8)) => new TimekeeperLog().read({ root, now });
  const sentKeys = () => Object.keys(JSON.parse(fs.readFileSync(path.join(store, SENT_FILE), 'utf8')).keys).sort();
  const pending = () => JSON.parse(fs.readFileSync(path.join(store, PENDING_FILE), 'utf8')).entries;
  const restore = () => {
    if (previous.store === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous.store;
    if (previous.runs === undefined) delete process.env.PG_RUNS_DIR;
    else process.env.PG_RUNS_DIR = previous.runs;
    /* 0750: свои временные каталоги убираются после прогона. */
    fs.rmSync(path.dirname(root), { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
    fs.rmSync(runs, { recursive: true, force: true });
  };
  return { store, agents, agent, sent, make, log, sentKeys, pending, restore };
}

await test('(а) одна запись, смена провайдера/модели между тиками окна — одно письмо', async () => {
  const root = workspace(ROUTE_A, [record(ROUTE_A)]);
  const box = sandbox(root);
  try {
    box.agents.push(box.agent);
    await box.make().tick(at(9, 0, 8));
    assert.equal(box.sent.length, 1, 'первый тик: одно письмо');
    /* Тот же индекс записи монитора, но маршрут сменился — окно осталось тем же. */
    writeGraph(root, ROUTE_B, [record(ROUTE_B)]);
    await box.make().tick(at(9, 0, 8));
    assert.equal(box.sent.length, 1, 'смена маршрута не рождает второго письма: ' + JSON.stringify(box.sent));
    assert.equal(box.log(at(9, 0, 8)).length, 1, 'и второй журнальной строки нет');
  } finally { box.restore(); }
});

await test('(б) повторный тик той же фазы — молчит', async () => {
  const root = workspace();
  const box = sandbox(root);
  try {
    box.agents.push(box.agent);
    await box.make().tick(at(9, 0, 8));
    await box.make().tick(at(9, 0, 8));
    assert.equal(box.sent.length, 1, 'повторной доставки нет');
    assert.equal(box.log(at(9, 0, 8)).length, 1, 'второй журнальной строки нет');
  } finally { box.restore(); }
});

await test('(в) догоняющая доставка после доставки того же окна — молчит', async () => {
  const root = workspace(ROUTE_A, [record(ROUTE_A)]);
  const box = sandbox(root);
  try {
    box.agents.push(box.agent);
    await box.make().tick(at(9, 0, 8));
    assert.equal(box.sent.length, 1);
    /* 09:23 — окно уже идёт, а маршрут сменился: догоняющий путь обязан молчать. */
    writeGraph(root, ROUTE_B, [record(ROUTE_B)]);
    await box.make().tick(at(9, 23));
    assert.equal(box.sent.length, 1, 'догоняющего письма нет: ' + JSON.stringify(box.sent));
    assert.equal(box.log(at(9, 23)).length, 1, 'и второй журнальной строки нет');
  } finally { box.restore(); }
});

await test('(г) запись очереди (late) для уже доставленного окна не досылается', async () => {
  const root = workspace();
  const box = sandbox(root);
  try {
    /* След: окно старта записи 0 уже доставлено. Очередь: запись под суффиксом catchup. */
    fs.writeFileSync(path.join(box.store, SENT_FILE), JSON.stringify({
      version: 1, keys: { [baseKey(root)]: at(9, 0, 8).toISOString() },
    }));
    fs.writeFileSync(path.join(box.store, PENDING_FILE), JSON.stringify({
      version: 1,
      entries: [{
        key: baseKey(root) + '\u0000catchup', phase: 'start',
        text: 'останов включён с 09:00 до 13:00',
        at: at(9, 0, 0).toISOString(), queuedAt: at(9, 0, 8).toISOString(), attempts: 0,
      }],
    }));
    box.agents.push(box.agent);
    await box.make().tick(at(9, 23));
    assert.equal(box.sent.length, 0, 'поздней доставки нет: ' + JSON.stringify(box.sent));
    assert.equal(box.log(at(9, 23)).length, 0, 'новой журнальной строки нет');
    assert.deepEqual(box.pending(), [], 'запись очереди снята как доставленная');
  } finally { box.restore(); }
});

/* (д) 0750: две записи monitor с РАЗНЫМИ моделями дают одно письмо, а не два. */
await test('(д) две записи монитора с разными моделями — одно уведомление по модели координатора', async () => {
  const monitor = [record(ROUTE_A), record(ROUTE_B)];
  const root = workspace(ROUTE_A, monitor);
  const box = sandbox(root);
  try {
    box.agents.push(box.agent);
    await box.make().tick(at(9, 0, 8));
    assert.equal(box.sent.length, 1, 'одно письмо на тик: ' + JSON.stringify(box.sent));
    assert.match(box.sent[0], /opencode\/deepseek-v4\.1-flash/u, 'маршрут координатора A назван');
    assert.doesNotMatch(box.sent[0], /opencode-go\/glm-5/u, 'чужая запись B не уведомляет');
    const rows = box.log(at(9, 0, 8));
    assert.equal(rows.length, 1, 'одна строка журнала: ' + JSON.stringify(rows));
    assert.match(rows[0].text, /opencode\/deepseek-v4\.1-flash/u, 'журнал — по записи A');
    assert.doesNotMatch(rows[0].text, /glm-5/u, 'журнал не упоминает чужую модель');
  } finally { box.restore(); }
});

await test('(е) ключ не содержит [object Object], провайдера и модели', async () => {
  const root = workspace();
  const box = sandbox(root);
  try {
    box.agents.push(box.agent);
    await box.make().tick(at(9, 0, 8));
    const keys = box.sentKeys();
    const base = baseKey(root);
    assert.deepEqual(keys, [base, base + '\u0000journal'].sort(), 'ключ = root+узел+номер записи+момент+фаза');
    assert.equal(keys[0].split('\u0000').length, 5, 'пять полей, маршрута нет');
    for (const key of keys) {
      assert.equal(key.includes('[object Object]'), false, 'объект в ключ не попадает');
      assert.equal(key.includes('opencode'), false, 'провайдер в ключ не попадает');
      assert.equal(key.includes('deepseek'), false, 'модель в ключ не попадает');
      assert.equal(key.includes('glm-5'), false, 'чужая модель в ключ не попадает');
    }
  } finally { box.restore(); }
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('TIMEKEEPER DEDUP ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('TIMEKEEPER DEDUP OK: ' + passed + '/' + passed);
