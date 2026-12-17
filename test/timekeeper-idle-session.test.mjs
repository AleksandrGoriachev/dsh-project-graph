/**
 * 0580: резолвер находит простаивающую сессию координатора через реестр агентов.
 * A: сессия зарегистрирована (`agents.get`), но не в `roots()`; свежий журнал → `end`
 * доставлен, причина `agents-get`. B: реестр не знает id → журнал. C: running:false
 * вне PRESENCE_TTL_MS → `agent-not-live`, журнал (0446: в мёртвую привязку не пишем).
 * Реестр, журнал активности и часы подменены; хранилище — временные каталоги (~/.dsh цел).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createScheduler } from '../lib/scheduler.js';
import { listRuns } from '../lib/runs.js';
import { TimekeeperLog } from '../lib/timekeeper-log.js';

let passed = 0;
const failures = [];
const test = async (name, body) => {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
};
/** Локальное «сегодня»: пояс машины, как у периодов монитора. */
const localAt = (hour, minute, day = 6) => new Date(2026, 10, day, hour, minute);
const IDLE = 'session-idle-0580';
const END_TEXT = 'останов снят с 13:00, можно продолжать';
const PERIOD = Object.freeze({ start: '09:00', end: '13:00', leadMinutes: 30 });
const MONITOR = Object.freeze([{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [PERIOD] }]);
function makeProject() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0580-'));
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  const nodes = [
    { id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'deepseek-v4.1-flash' },
    { id: 'keeper', role: 'тайм-менеджер', monitor: MONITOR },
  ];
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify({ version: 1, nodes }, null, 2));
  return dir;
}
/** Временные прогоны и хранилище: настоящий ~/.dsh тест не трогает. */
async function withRunsDir(body) {
  const keys = ['PG_RUNS_DIR', 'DSH_PROJECT_GRAPH_STORE'];
  const prev = keys.map((key) => process.env[key]);
  keys.forEach((key) => {
    process.env[key] = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-0580-' + key + '-'));
  });
  try { return await body(); } finally {
    keys.forEach((key, index) => {
      if (prev[index] === undefined) delete process.env[key];
      else process.env[key] = prev[index];
    });
  }
}

/** Подставная простаивающая сессия: письма остаются в её журнале, не в хосте. */
function makeAgent(sessionId) {
  const agent = { sessionId, running: false, messages: [], followupCalls: 0 };
  agent.followup = (message) => { agent.followupCalls += 1; agent.messages.push(message); };
  return agent;
}
function makeScheduler(dir, state) {
  const runtime = createGraphRuntime({ roots: [dir] });
  const warnings = [];
  const scheduler = createScheduler({
    runtime,
    /* Живых корней нет: простаивающая сессия находится только через get(id). */
    getAgents: () => ({ roots: () => state.agents || [], get: (id) => state.lookup(id) }),
    getActivity: () => new Map(Object.entries(state.activity || {})),
    getSubagents: () => ({
      getProvider: (name) => ({ name, capabilities: { agentOptions: true } }),
      async startActivation() { throw new Error('таймкипер не должен тратить прогон на LLM'); },
    }),
    getParent: () => ({ id: 'parent-1' }),
    logger: { warn: (message) => warnings.push(String(message)) },
    now: () => localAt(8, 0),
  });
  return { runtime, scheduler, warnings };
}

const records = (runtime, dir) => listRuns(runtime, dir).filter((row) => row && row.root === dir);
const logRows = (dir) => new TimekeeperLog().read({ root: dir, now: localAt(13, 0) });
/** Один тик 13:00 (конец периода) на свежем проекте; возвращает факты прогона. */
async function runCase(state) {
  const dir = makeProject();
  const built = makeScheduler(dir, state);
  const launched = await built.scheduler.tick(localAt(13, 0));
  return { launched, log: logRows(dir), rows: records(built.runtime, dir), warnings: built.warnings };
}
await test('A: реестр вернул простаивающую сессию — end доставлен, причина agents-get', async () => {
  await withRunsDir(async () => {
    const idle = makeAgent(IDLE);
    const { launched, log, rows } = await runCase({
      agents: [], activity: { [IDLE]: localAt(12, 58).getTime() }, lookup: () => idle,
    });
    assert.equal(launched.length, 1, 'активация в живую сессию засчитана');
    assert.equal(launched[0].deliveredVia, 'session');
    assert.equal(idle.messages.length, 1, 'письмо ушло простаивающей сессии из реестра');
    assert.equal(idle.messages[0].content[0].text, END_TEXT);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].state, 'done');
    assert.equal(rows[0].deliveredVia, 'session');
    assert.equal(rows[0].addressing, 'agents-get', 'причина выбора записана как есть');
    assert.equal(log[0].deliveredVia, 'session');
  });
});
await test('B: get(id) → undefined — доставки нет, журнал journal', async () => {
  await withRunsDir(async () => {
    const idle = makeAgent(IDLE);
    const { launched, log, rows } = await runCase({
      agents: [], activity: { [IDLE]: localAt(12, 58).getTime() }, lookup: () => undefined,
    });
    assert.deepEqual(launched, [], 'доставлять некому — session-активации нет');
    assert.equal(idle.messages.length, 0, 'неподтверждённый id письма не получает');
    assert.equal(log.length, 1);
    assert.equal(log[0].deliveredVia, 'journal', 'попытка осела в журнал таймкипера');
    assert.match(log[0].reason, /нет живой сессии координатора/u);
    assert.equal(rows[0].deliveredVia, 'journal');
  });
});
await test('C: простаивающая сессия вне PRESENCE_TTL_MS — agent-not-live, журнал', async () => {
  await withRunsDir(async () => {
    const stale = makeAgent(IDLE);
    const { launched, log, rows, warnings } = await runCase({
      agents: [], activity: { [IDLE]: localAt(12, 58, 4).getTime() }, lookup: () => stale,
    });
    assert.deepEqual(launched, [], 'мёртвой привязке вручение не засчитано');
    assert.equal(stale.followupCalls, 0, 'followup не вызван');
    assert.equal(stale.messages.length, 0, 'письмо в мёртвую привязку не записано');
    assert.equal(log[0].deliveredVia, 'journal');
    assert.match(log[0].reason, /agent-not-live/u, 'отказ назван причиной');
    assert.ok(warnings.some((line) => /agent-not-live/u.test(line)), 'отказ назван в логе процесса');
    assert.equal(rows[0].deliveredVia, 'journal');
  });
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('TIMEKEEPER IDLE SESSION OK: ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
