/**
 * 0594: устаревший start не отправляется, дублей нет (живой дефект 09.12): (а) start
 * 04:00 доставлен — новый экземпляр 06:53 молчит; (б) устаревший at=04:00 в 07:00:56
 * start не шлёт, end один раз; (в) start и end одного окна — два ключа и две записи
 * журнала; (г) повторный тик после end молчит; (д) pruneSent убирает старое, свежее
 * хранит. Часы, реестр и хранилище — временные: настоящий ~/.dsh не трогается.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createScheduler } from '../lib/scheduler.js';
import { TimekeeperLog } from '../lib/timekeeper-log.js';
import { readPending } from '../lib/timekeeper-pending.js';
import { hasSent, markSent, pruneSent, readSent, sentFile } from '../lib/timekeeper-sent.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
/** Локальное «сегодня» (09.12.2026): пояс машины, как у периодов монитора. */
const localAt = (hour, minute, second = 0) => new Date(2026, 11, 9, hour, minute, second);
const SESSION = 'session-coordinator-0594';
const START_TEXT = 'останов включён с 04:00 до 07:00';
const END_TEXT = 'останов снят с 07:00, можно продолжать';
const DAY_MS = 24 * 60 * 60 * 1000;
/* Окно 04:00–07:00 без предупреждения: в тесте только start и end. */
const PERIODS = [{ start: '04:00', end: '07:00', leadMinutes: 0 }];
const MONITOR = [{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods: PERIODS }];
const makeProject = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-0594-project-'));
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  const nodes = [
    { id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'deepseek-v4.1-flash' },
    { id: 'timekeeper-1', role: 'тайм-менеджер', monitor: MONITOR },
  ];
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify({ version: 1, nodes }, null, 2));
  return dir;
};
/** Подставная живая сессия: письма остаются в её журнале, не в хосте. */
function makeAgent(dir) {
  /* running: true — сессия занята ходом; вручение ей разрешено (0446). */
  const agent = { sessionId: SESSION, cwd: dir, running: true, messages: [] };
  agent.followup = (message) => agent.messages.push(message);
  return agent;
}
function makeScheduler(dir, agents) {
  const runtime = createGraphRuntime({ roots: [dir] });
  const warnings = [];
  const scheduler = createScheduler({
    runtime,
    getAgents: () => ({ roots: () => agents, list: () => agents }),
    getActivity: () => new Map(),
    getSubagents: () => ({ getProvider: (name) => ({ name, capabilities: { agentOptions: true } }),
      async startActivation() { throw new Error('таймкипер не должен тратить прогон на LLM'); } }),
    getParent: () => ({ id: 'parent-1' }),
    logger: { warn: (message) => warnings.push(String(message)) },
    now: () => localAt(4, 0),
  });
  return { runtime, scheduler, warnings };
}
/** Временное хранилище и прогоны на один случай: настоящий ~/.dsh не трогается. */
async function inSandbox(body) {
  const previous = { store: process.env.DSH_PROJECT_GRAPH_STORE, runs: process.env.PG_RUNS_DIR };
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-0594-store-'));
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  process.env.PG_RUNS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-0594-runs-'));
  try { return await body(store); } finally {
    const back = (key, value) => { if (value === undefined) delete process.env[key]; else process.env[key] = value; };
    back('DSH_PROJECT_GRAPH_STORE', previous.store);
    back('PG_RUNS_DIR', previous.runs);
  }
}
const logRows = (dir, now) => new TimekeeperLog().read({ root: dir, now });
const textsOf = (agent) => agent.messages.map((message) => message.content[0].text);

/** (а) start 04:00 доставлен; новый экземпляр в 06:53 второго start не шлёт. */
await test('(а) start 04:00 доставлен — новый экземпляр 06:53 второго start не шлёт', async () => {
  await inSandbox(async () => {
    const dir = makeProject(); const first = makeAgent(dir);
    assert.equal((await makeScheduler(dir, [first]).scheduler.tick(localAt(4, 0, 10))).length, 1, 'start доставлен');
    assert.deepEqual(textsOf(first), [START_TEXT]);
    const before = logRows(dir, localAt(4, 0, 10));
    assert.deepEqual([before.length, before[0].phase, before[0].deliveredVia], [1, 'start', 'session'], 'одна запись журнала');
    /* Новый экземпляр активации (перезапуск) того же окна. */
    const second = makeAgent(dir);
    assert.deepEqual(await makeScheduler(dir, [second]).scheduler.tick(localAt(6, 53, 56)), [], 'догоняющего start нет');
    assert.deepEqual(textsOf(second), [], 'второго письма нет');
    assert.equal(logRows(dir, localAt(6, 53, 56)).length, 1, 'второй записи журнала нет');
  });
});
/** (б) устаревший at=04:00 в 07:00:56: start не уходит, end один раз. */
await test('(б) активация с устаревшим at=04:00 в 07:00:56 — start нет, end один раз', async () => {
  await inSandbox(async () => {
    const dir = makeProject();
    /* 04:00 — живых сессий нет: start осел в журнале и в очереди. */
    await makeScheduler(dir, []).scheduler.tick(localAt(4, 0, 10));
    const queued = readPending({ root: dir }).entries;
    assert.deepEqual([queued.length, queued[0].phase, queued[0].at], [1, 'start', localAt(4, 0).toISOString()],
      'start 04:00 ждёт в очереди');
    /* 07:00:56 — сессия есть, но очередь тянет start 04:00 за закрытое окно. */
    const target = makeAgent(dir);
    const live = makeScheduler(dir, [target]);
    const launched = await live.scheduler.tick(localAt(7, 0, 56));
    assert.deepEqual(textsOf(target), [END_TEXT], 'только снятие окна, устаревшего start нет');
    assert.equal(launched.length, 1, 'одна живая активация — end');
    assert.deepEqual(readPending({ root: dir }).entries, [], 'устаревшая запись снята с очереди');
    const rows = logRows(dir, localAt(7, 0, 56));
    assert.equal(rows.filter((row) => row.phase === 'start' && row.deliveredVia === 'session').length, 0,
      'start после снятия не доставлен');
    assert.equal(rows.filter((row) => row.phase === 'end' && row.deliveredVia === 'session').length, 1,
      'end доставлен ровно один раз');
    assert.ok(live.warnings.some((line) => /устаревшее уведомление/u.test(line)), 'причина названа: ' + live.warnings.join(' | '));
  });
});
/** (в) start и end одного окна — два ключа, обе доставки в журнале. */
await test('(в) start и end одного окна — два ключа, обе доставки', async () => {
  await inSandbox(async () => {
    const dir = makeProject(); const target = makeAgent(dir);
    const built = makeScheduler(dir, [target]);
    await built.scheduler.tick(localAt(4, 0, 10));
    await built.scheduler.tick(localAt(7, 0, 10));
    assert.deepEqual(textsOf(target), [START_TEXT, END_TEXT], 'дедупликация не съела end после start');
    const rows = logRows(dir, localAt(7, 0, 10));
    assert.deepEqual(rows.map((row) => [row.phase, row.deliveredVia]), [['start', 'session'], ['end', 'session']],
      'две записи журнала, обе в сессию');
  });
});
/** (г) повторный тик после end — тишина, в том числе из нового экземпляра. */
await test('(г) повторный тик после end — тишина', async () => {
  await inSandbox(async () => {
    const dir = makeProject(); const target = makeAgent(dir);
    const built = makeScheduler(dir, [target]);
    await built.scheduler.tick(localAt(7, 0, 10));
    assert.deepEqual(textsOf(target), [END_TEXT], 'снятие окна доставлено');
    await built.scheduler.tick(localAt(7, 0, 40));
    assert.equal(target.messages.length, 1, 'повтора end нет');
    assert.equal(logRows(dir, localAt(7, 0, 40)).length, 1, 'второй записи журнала нет');
    const again = makeAgent(dir);
    await makeScheduler(dir, [again]).scheduler.tick(localAt(7, 0, 50));
    assert.deepEqual(textsOf(again), [], 'новый экземпляр помнит отправленный end');
    assert.equal(logRows(dir, localAt(7, 0, 50)).length, 1);
  });
});
/** (д) pruneSent убирает просроченное и не трогает свежее. */
await test('(д) pruneSent убирает старое, свежее оставляет', async () => {
  await inSandbox(async (store) => {
    const now = localAt(7, 0);
    assert.equal(markSent(store, 'old-key', new Date(now.getTime() - 4 * DAY_MS)).ok, true);
    assert.equal(markSent(store, 'fresh-key', now).ok, true);
    const file = JSON.parse(fs.readFileSync(sentFile(store), 'utf8'));
    assert.equal(file.version, 1, 'формат файла — {version:1, keys:{…}}');
    assert.deepEqual(Object.keys(file.keys).sort(), ['fresh-key', 'old-key']);
    assert.equal(hasSent(store, 'old-key'), true, 'старое ещё видно до уборки');
    const pruned = pruneSent(store, { now, ttlMs: DAY_MS });
    assert.deepEqual([pruned.ok, pruned.pruned], [true, 1], 'просроченное убрано');
    assert.deepEqual(Object.keys(readSent(store).keys), ['fresh-key']);
    assert.deepEqual([hasSent(store, 'old-key'), hasSent(store, 'fresh-key')], [false, true], 'свежее не тронуто');
    assert.equal(pruneSent(store, { now }).pruned, 0, 'TTL по умолчанию — трое суток');
  });
});
const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('TIMEKEEPER STALE START OK: ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
