/**
 * 0593: таймкипер находит адресата, когда сессия простаивает часами.
 * А: память + registry.get → `end` в сессию (`remembered`). Б: без памяти,
 * registry.list даёт сессию с cwd внутри корня (`agents-list`). В: только чужая
 * сессия → журнал. Г: память на исчезнувшую сессию забывается. Д: объект без
 * followup/send/sendMessage не выбирается. Реестр и часы подменены, хранилище —
 * временные каталоги: настоящий ~/.dsh цел.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createScheduler } from '../lib/scheduler.js';
import { listRuns } from '../lib/runs.js';
import { TimekeeperLog } from '../lib/timekeeper-log.js';
import { readTarget, rememberTarget, targetFile } from '../lib/timekeeper-target.js';

let passed = 0;
const failures = [];
const test = async (name, body) => {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
};
const localAt = (hour, minute, day = 6) => new Date(2026, 10, day, hour, minute);
const IDLE = 'session-idle-0593';
const COORDINATOR = 'coordinator';
const END_TEXT = 'останов снят с 13:00, можно продолжать';
const PERIOD = Object.freeze({ start: '09:00', end: '13:00', leadMinutes: 30 });
const MONITOR = Object.freeze([{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [PERIOD] }]);

function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0593-'));
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  const nodes = [{ id: COORDINATOR, role: 'координатор', provider: 'opencode', model: 'deepseek-v4.1-flash' }, { id: 'keeper', role: 'тайм-менеджер', monitor: MONITOR }];  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify({ version: 1, nodes }, null, 2));
  return dir;
}
/** Временные прогоны и хранилище: настоящий ~/.dsh тест не читает и не меняет. */
async function withStore(body) {
  const keys = ['PG_RUNS_DIR', 'DSH_PROJECT_GRAPH_STORE'];
  const previous = keys.map((key) => process.env[key]);
  keys.forEach((key) => { process.env[key] = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-0593-' + key + '-')); });
  try { return await body(); } finally {
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  }
}
/** Подставная простаивающая сессия: письма остаются в её журнале, не в хосте. */
function makeAgent(sessionId, extra = {}) {
  const agent = { sessionId, messages: [], followupCalls: 0, ...extra };
  agent.followup = (message) => { agent.followupCalls += 1; agent.messages.push(message); };
  return agent;
}

/** Память указывает на сессию — как след успешной доставки в 04:00. */
const remember = (dir, sessionId) => rememberTarget({
  root: dir, nodeId: COORDINATOR, sessionId, at: localAt(4, 0),
});
const memoryOf = (dir) => readTarget({ root: dir, nodeId: COORDINATOR });
const memoryFile = (dir) => JSON.parse(fs.readFileSync(targetFile({ root: dir }), 'utf8'));
function makeScheduler(dir, registry) {
  const runtime = createGraphRuntime({ roots: [dir] });
  const scheduler = createScheduler({
    runtime,
    getAgents: () => registry,
    getActivity: () => new Map(),
    getSubagents: () => ({ getProvider: (name) => ({ name, capabilities: { agentOptions: true } }) }),
    getParent: () => ({ id: 'parent-1' }),
    logger: { warn: () => {} },
    now: () => localAt(8, 0),
  });
  return { runtime, scheduler };
}

/** Один тик 13:00 (конец периода): что доставлено, что в журнале, что в прогонах. */
async function tick13(dir, registry) {
  const { runtime, scheduler } = makeScheduler(dir, registry);
  const launched = await scheduler.tick(localAt(13, 0));
  const log = new TimekeeperLog().read({ root: dir, now: localAt(13, 0) });
  const rows = listRuns(runtime, dir).filter((row) => row && row.root === dir);
  return { launched, log, rows };
}

await test('А: память последней доставки → end в простаивающую сессию, remembered', async () => {
  await withStore(async () => {
    const dir = makeProject();
    const idle = makeAgent(IDLE);
    remember(dir, IDLE);
    const { launched, log, rows } = await tick13(dir, { roots: () => [], get: (id) => (id === IDLE ? idle : undefined) });
    assert.equal(launched.length, 1, 'активация в живую сессию засчитана');
    assert.equal(launched[0].deliveredVia, 'session');
    assert.equal(idle.followupCalls, 1, 'письмо ушло сессии из памяти');
    assert.equal(idle.messages[0].content[0].text, END_TEXT);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].state, 'done');
    assert.equal(rows[0].deliveredVia, 'session');
    assert.equal(rows[0].addressing, 'remembered', 'причина выбора записана как есть');
    assert.equal(log[0].deliveredVia, 'session', 'в журнал таймкипера ушёл канал session');
    assert.equal(memoryOf(dir).sessionId, IDLE, 'память жива и указывает на ту же сессию');
  });
});

await test('Б: без памяти — сессия из list() с cwd внутри корня, agents-list', async () => {
  await withStore(async () => {
    const dir = makeProject();
    const idle = makeAgent(IDLE, { cwd: dir });
    const { launched, log, rows } = await tick13(dir, { roots: () => [], list: () => [idle] });
    assert.equal(launched.length, 1);
    assert.equal(launched[0].deliveredVia, 'session');
    assert.equal(idle.messages.length, 1, 'письмо ушло сессии, найденной по списку');
    assert.equal(idle.messages[0].content[0].text, END_TEXT);
    assert.equal(rows[0].addressing, 'agents-list');
    assert.equal(log[0].deliveredVia, 'session');
    assert.equal(memoryOf(dir).sessionId, IDLE, 'путь по списку запомнил адресата');
  });
});

await test('В: чужая сессия (cwd вне корня) не выбирается — доставка в журнал', async () => {
  await withStore(async () => {
    const dir = makeProject();
    const stranger = makeAgent('session-stranger', { cwd: path.join(os.tmpdir(), 'dsh-0593-other-workspace') });
    const { launched, log, rows } = await tick13(dir, { roots: () => [], list: () => [stranger] });
    assert.deepEqual(launched, [], 'доставлять некому — session-активации нет');
    assert.equal(stranger.followupCalls, 0, 'чужой сессии письма нет');
    assert.equal(log[0].deliveredVia, 'journal');
    assert.match(log[0].reason, /нет живой сессии координатора/u);
    assert.equal(rows[0].deliveredVia, 'journal');
    assert.equal(memoryOf(dir), null, 'чужой адрес не запомнен');
  });
});

await test('Г: память на отсутствующую в реестре сессию забывается', async () => {
  await withStore(async () => {
    const dir = makeProject();
    remember(dir, IDLE);
    const { launched, log, rows } = await tick13(dir, { roots: () => [], get: () => undefined });
    assert.deepEqual(launched, [], 'мёртвая привязка письма не получает');
    assert.equal(log[0].deliveredVia, 'journal', 'попытка осела в журнал таймкипера');
    assert.match(log[0].reason, /нет живой сессии координатора/u);
    assert.equal(rows[0].deliveredVia, 'journal');
    assert.equal(memoryOf(dir), null, 'память забыта');
    assert.deepEqual(memoryFile(dir).targets, {}, 'файл обновлён: целей не осталось');
  });
});

await test('Д: объект без способов вручения не выбирается ни памятью, ни списком', async () => {
  await withStore(async () => {
    const dir = makeProject();
    /* Ни followup, ни send, ни sendMessage: мёртвая привязка. */
    const silent = { sessionId: IDLE, messages: [] };
    remember(dir, IDLE);
    const registry = { roots: () => [], get: () => silent, list: () => [{ ...silent, cwd: dir }] };
    const { launched, log, rows } = await tick13(dir, registry);
    assert.deepEqual(launched, [], 'объекту без методов вручение не засчитано');
    assert.equal(log[0].deliveredVia, 'journal');
    assert.match(log[0].reason, /нет живой сессии координатора/u);
    assert.equal(rows[0].deliveredVia, 'journal');
    assert.equal(memoryOf(dir), null, 'мёртвая память не осталась подсказкой');
  });
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('TIMEKEEPER IDLE TARGET OK: ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
