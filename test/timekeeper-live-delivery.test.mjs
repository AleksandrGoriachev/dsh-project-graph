/**
 * 0446: уведомление таймкипера доходит до живого координатора.
 *
 * Доказательство — не `ok: true`, а адресат: письмо попало в ту сессию, которую
 * назвал резолвер, и запись журнала прогона называет причину выбора как есть
 * (presence | binding | last-active | agents). Шесть случаев задания:
 *   1) presence-запись координатора + рабочая сессия → письмо ей;
 *   2) мёртвая привязка + presence нет + живой журнал → last-active;
 *   3) свежая живая привязка → binding;
 *   4) живых нет → журнал, дедупликация не съедена: следующий тик доставляет;
 *   5) агент с running:false без активности не получает вызов followup;
 *   6) занятый (running:true) и простаивающий (running:false, свежий журнал)
 *      получают письмо оба — «жив» не равно «выполняет ход»;
 *   7) 0579: пропущенный end (13:00, живых нет) остаётся в очереди и
 *      досылается на тике 13:05, когда фаза уже idle.
 *
 * Журнал сессий подменяется getActivity (mtime журнала, не createdAt), список
 * агентов — getAgents, часы — now. Хранилище лога и прогонов — временные
 * каталоги (DSH_PROJECT_GRAPH_STORE, PG_RUNS_DIR): настоящий ~/.dsh не трогается.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createScheduler } from '../lib/scheduler.js';
import { listRuns } from '../lib/runs.js';
import { TimekeeperLog } from '../lib/timekeeper-log.js';
import { readPending } from '../lib/timekeeper-pending.js';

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

/** Локальное «сегодня»: пояс машины, как у периодов монитора. */
const localAt = (hour, minute, day = 6) => new Date(2026, 10, day, hour, minute);

const BOUND = 'session-binding-0446';
const DEAD = 'session-dead-0446';
const LIVE = 'session-live-0446';
const FRESH = 'session-fresh-0446';
const BUSY = 'session-busy-0446';
const IDLE = 'session-idle-0446';
const WS_LABEL = 'live-delivery-workspace';
const PERIOD = Object.freeze({ start: '09:00', end: '13:00', leadMinutes: 30 });
const MONITOR = Object.freeze([{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [PERIOD] }]);
const WARN_TEXT = 'останов с 09:00 до 13:00, осталось 30 минут';

function coordinator(session) {
  return {
    id: 'coordinator',
    role: 'координатор',
    provider: 'opencode',
    model: 'deepseek-v4.1-flash',
    ...(session ? { session } : {}),
  };
}

function keeper() {
  return { id: 'keeper', role: 'тайм-менеджер', monitor: MONITOR };
}

function makeProject(graph) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0446-live-'));
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify(graph, null, 2));
  return dir;
}

/** Временные прогоны и хранилище: настоящий ~/.dsh тест не читает и не меняет. */
async function withRunsDir(body) {
  const previousRuns = process.env.PG_RUNS_DIR;
  const previousStore = process.env.DSH_PROJECT_GRAPH_STORE;
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0446-runs-'));
  process.env.PG_RUNS_DIR = runsDir;
  process.env.DSH_PROJECT_GRAPH_STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0446-store-'));
  try {
    return await body();
  } finally {
    if (previousRuns === undefined) delete process.env.PG_RUNS_DIR;
    else process.env.PG_RUNS_DIR = previousRuns;
    if (previousStore === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previousStore;
  }
}

/**
 * Подставная сессия: письмо остаётся в журнале handle, а не в хосте.
 * running задаётся явно только там, где случай этого требует.
 */
function makeAgent(sessionId, options = {}) {
  const handle = {
    sessionId,
    label: options.label || 'координатор: главный',
    messages: [],
    via: [],
    followupCalls: 0,
    ...(options.cwd ? { cwd: options.cwd } : {}),
    ...(options.running === undefined ? {} : { running: options.running }),
    followup(message) {
      this.followupCalls += 1;
      this.via.push('followup');
      this.messages.push(message);
    },
    send(message) {
      this.via.push('send');
      this.messages.push(message);
    },
    sendMessage(message) {
      this.via.push('sendMessage');
      this.messages.push(message);
    },
  };
  return handle;
}

function makeScheduler(dir, state) {
  const runtime = createGraphRuntime({ roots: [dir], participants: { [WS_LABEL]: dir } });
  const warnings = [];
  const scheduler = createScheduler({
    runtime,
    getAgents: () => ({ roots: () => state.agents }),
    /* Журнал сессий: id → mtime. Подменён, чтобы тест не читал ~/.dsh. */
    getActivity: () => new Map(Object.entries(state.activity || {})),
    getSubagents: () => ({
      getProvider: (name) => ({ name, capabilities: { agentOptions: true } }),
      async startActivation() {
        throw new Error('таймкипер не должен тратить прогон на LLM');
      },
    }),
    getParent: () => ({ id: 'parent-1' }),
    logger: { warn: (message) => warnings.push(String(message)) },
    now: () => localAt(8, 0),
  });
  return { runtime, scheduler, warnings };
}

function records(runtime, dir) {
  return listRuns(runtime, dir).filter((row) => row && row.root === dir);
}

function logRows(dir, now) {
  return new TimekeeperLog().read({ root: dir, now });
}

/** Presence-запись координатора в ящике воркспейса (как её пишет обмен). */
function writePresence(dir, workspace, sessionId, at) {
  const folder = path.join(dir, 'coordination', 'presence');
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(
    path.join(folder, workspace + '.json'),
    JSON.stringify({ version: 1, workspace, sessionId, at: at.toISOString() }, null, 1) + '\n',
    'utf8',
  );
}

/* ------------------------------------------------------------------------- *
 * 1. presence: запись координатора в ящике + рабочая сессия
 * ------------------------------------------------------------------------- */

await test('C1 presence: адресат назван presence-записью, письмо ушло ей', async () => {
  await withRunsDir(async () => {
    const dir = makeProject({ version: 1, nodes: [coordinator(undefined), keeper()] });
    writePresence(dir, WS_LABEL, FRESH, localAt(8, 25));
    const target = makeAgent(FRESH, { cwd: dir, running: false });
    const { runtime, scheduler } = makeScheduler(dir, { agents: [target], activity: {} });

    const launched = await scheduler.tick(localAt(8, 30));
    assert.equal(launched.length, 1, 'активация в живую сессию засчитана');
    assert.equal(launched[0].deliveredVia, 'session');
    assert.equal(target.messages.length, 1, 'письмо ушло сессии из presence');
    assert.equal(target.messages[0].content[0].text, WARN_TEXT);

    const rows = records(runtime, dir);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].state, 'done');
    assert.equal(rows[0].deliveredVia, 'session');
    assert.equal(rows[0].addressing, 'presence', 'причина выбора записана как есть');
    assert.equal(logRows(dir, localAt(8, 30))[0].deliveredVia, 'session');
  });
});

/* ------------------------------------------------------------------------- *
 * 2. мёртвая привязка + presence нет + живой журнал → last-active
 * ------------------------------------------------------------------------- */

await test('C1 мёртвая привязка: проигнорирована, адресат — последняя активная по журналу', async () => {
  await withRunsDir(async () => {
    const dir = makeProject({ version: 1, nodes: [coordinator(DEAD), keeper()] });
    const dead = makeAgent(DEAD, { cwd: dir, running: false });
    const live = makeAgent(LIVE, { cwd: dir, running: false });
    const state = {
      agents: [dead, live],
      /* Активность — mtime журнала: свежая у другой сессии, у привязки её нет. */
      activity: { [LIVE]: localAt(8, 28).getTime() },
    };
    const { runtime, scheduler } = makeScheduler(dir, state);

    const launched = await scheduler.tick(localAt(8, 30));
    assert.equal(launched.length, 1);
    assert.equal(launched[0].deliveredVia, 'session');
    assert.equal(live.messages.length, 1, 'письмо ушло живой сессии по журналу');
    assert.equal(dead.messages.length, 0, 'мёртвая привязка письма не получила');
    const rows = records(runtime, dir);
    assert.equal(rows[0].addressing, 'last-active', 'привязка проигнорирована, причина названа');
  });
});

/* ------------------------------------------------------------------------- *
 * 3. свежая и живая привязка → binding
 * ------------------------------------------------------------------------- */

await test('C1 свежая привязка: используется coordinator.session, причина binding', async () => {
  await withRunsDir(async () => {
    const dir = makeProject({ version: 1, nodes: [coordinator(BOUND), keeper()] });
    const bound = makeAgent(BOUND, { cwd: dir, running: false });
    const other = makeAgent(LIVE, { cwd: dir, running: false });
    const state = {
      agents: [bound, other],
      activity: { [BOUND]: localAt(8, 29).getTime(), [LIVE]: localAt(8, 27).getTime() },
    };
    const { runtime, scheduler } = makeScheduler(dir, state);

    await scheduler.tick(localAt(8, 30));
    assert.equal(bound.messages.length, 1, 'свежая привязка получает письмо');
    assert.equal(other.messages.length, 0, 'другая живая сессия не перехватывает');
    assert.equal(records(runtime, dir)[0].addressing, 'binding');
  });
});

/* ------------------------------------------------------------------------- *
 * 4. живых нет: журнал; дедупликация не съедена — следующий тик доставляет
 * ------------------------------------------------------------------------- */

await test('C1 живых нет: journal с причиной, следующий тик находит сессию и доставляет', async () => {
  await withRunsDir(async () => {
    const dir = makeProject({ version: 1, nodes: [coordinator(undefined), keeper()] });
    const state = { agents: [], activity: {} };
    const { runtime, scheduler } = makeScheduler(dir, state);

    const first = await scheduler.tick(localAt(8, 30));
    assert.deepEqual(first, [], 'доставлять некому — session-активации нет');
    let rows = records(runtime, dir);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].state, 'done', 'уведомление осело в логе');
    assert.equal(rows[0].deliveredVia, 'journal');
    const log = logRows(dir, localAt(8, 30));
    assert.equal(log.length, 1, 'одна запись лога на момент');
    assert.equal(log[0].deliveredVia, 'journal');
    assert.match(log[0].reason, /нет живой сессии координатора/u, 'причина отказа названа');

    /* Дедупликация не съедена: та же активация, но сессия появилась. */
    const target = makeAgent(LIVE, { running: false, label: 'координатор: главный' });
    state.agents = [target];
    state.activity = { [LIVE]: localAt(8, 29).getTime() };
    const second = await scheduler.tick(localAt(8, 31));
    assert.equal(second.length, 1, 'следующий тик доставляет ту же активацию');
    assert.equal(second[0].deliveredVia, 'session');
    assert.equal(target.messages.length, 1);
    assert.equal(logRows(dir, localAt(8, 31)).length, 1, 'запись лога по-прежнему одна на момент');
    rows = records(runtime, dir);
    assert.equal(rows.length, 1, 'запись журнала одна, канал обновлён');
    assert.equal(rows[0].deliveredVia, 'session');
    assert.equal(rows[0].addressing, 'last-active');
  });
});

/* ------------------------------------------------------------------------- *
 * 5. running:false без активности: способ вручения не вызывается
 * ------------------------------------------------------------------------- */

await test('C1 мёртвый агент: followup не вызван, причина agent-not-live', async () => {
  await withRunsDir(async () => {
    const dir = makeProject({ version: 1, nodes: [coordinator(DEAD), keeper()] });
    const dead = makeAgent(DEAD, { cwd: dir, running: false });
    const state = { agents: [dead], activity: {} };
    const { runtime, scheduler, warnings } = makeScheduler(dir, state);

    const launched = await scheduler.tick(localAt(8, 30));
    assert.deepEqual(launched, [], 'мёртвому агенту вручение не засчитано');
    assert.equal(dead.followupCalls, 0, 'followup мёртвого агента не вызван');
    assert.equal(dead.messages.length, 0);
    assert.equal(dead.via.length, 0, 'ни один способ вручения не тронут');

    const rows = records(runtime, dir);
    assert.equal(rows[0].deliveredVia, 'journal');
    assert.equal(rows[0].addressing, 'agents', 'причина выбора названа');
    const log = logRows(dir, localAt(8, 30));
    assert.match(log[0].reason, /agent-not-live/u, 'отказ назван причиной');
    assert.ok(warnings.some((line) => /agent-not-live/u.test(line)), 'отказ назван в логе процесса: ' + warnings.join(' | '));
  });
});

/* ------------------------------------------------------------------------- *
 * 6. занятый прогоном и простаивающий с свежим журналом получают письмо
 * ------------------------------------------------------------------------- */

await test('C1 занятый и простаивающий: running:true и running:false со свежим журналом получают письмо', async () => {
  await withRunsDir(async () => {
    /* Занятый прогоном: running true, активности в журнале может не быть. */
    const busyDir = makeProject({ version: 1, nodes: [coordinator(undefined), keeper()] });
    const busy = makeAgent(BUSY, { cwd: busyDir, running: true });
    const busyScheduler = makeScheduler(busyDir, { agents: [busy], activity: {} });
    const busyLaunched = await busyScheduler.scheduler.tick(localAt(8, 30));
    assert.equal(busyLaunched.length, 1, 'занятый координатор получает письмо');
    assert.equal(busy.messages.length, 1);
    assert.equal(busy.messages[0].content[0].text, WARN_TEXT);
    assert.equal(records(busyScheduler.runtime, busyDir)[0].deliveredVia, 'session');

    /* Простаивающий: running false, но журнал писался только что — живой. Без cwd,
       чтобы принадлежность воркспейсу доказывал именно журнал. */
    const idleDir = makeProject({ version: 1, nodes: [coordinator(undefined), keeper()] });
    const idle = makeAgent(IDLE, { running: false, label: 'координатор: главный' });
    const idleScheduler = makeScheduler(idleDir, {
      agents: [idle],
      activity: { [IDLE]: localAt(8, 29).getTime() },
    });
    const idleLaunched = await idleScheduler.scheduler.tick(localAt(8, 30));
    assert.equal(idleLaunched.length, 1, 'простаивающая живая сессия получает письмо');
    assert.equal(idle.messages.length, 1);
    assert.equal(idle.messages[0].content[0].text, WARN_TEXT);
    assert.equal(records(idleScheduler.runtime, idleDir)[0].addressing, 'last-active');
  });
});

/* ------------------------------------------------------------------------- *
 * 7. 0579: пропущенное уведомление досылается после конца периода
 * ------------------------------------------------------------------------- */

await test('C1 пропущенный end: очередь, затем доставка простаивающей сессии после периода', async () => {
  await withRunsDir(async () => {
    const dir = makeProject({ version: 1, nodes: [coordinator(undefined), keeper()] });
    const state = { agents: [], activity: {} };
    const { runtime, scheduler } = makeScheduler(dir, state);
    const END_TEXT = 'останов снят с 13:00, можно продолжать';

    /* 13:00 — конец периода, живых сессий нет: письмо не вручено, но не потеряно. */
    const first = await scheduler.tick(localAt(13, 0));
    assert.deepEqual(first, [], 'доставлять некому — session-активации нет');
    const firstLog = logRows(dir, localAt(13, 0));
    assert.equal(firstLog.length, 1);
    assert.equal(firstLog[0].deliveredVia, 'journal', 'попытка осела в лог');
    const queued = readPending({ root: dir });
    assert.equal(queued.ok, true);
    assert.equal(queued.entries.length, 1, 'end остался в очереди недоставленных');
    assert.equal(queued.entries[0].phase, 'end');
    assert.equal(queued.entries[0].attempts, 0);

    /* 13:05 — фаза idle, но живая простаивающая сессия: очередь досылает. */
    const target = makeAgent(IDLE, { running: false, label: 'координатор: главный' });
    state.agents = [target];
    state.activity = { [IDLE]: localAt(13, 4).getTime() };
    const second = await scheduler.tick(localAt(13, 5));
    assert.deepEqual(second, [], 'фаза idle: новой session-активации нет');
    assert.equal(target.messages.length, 1, 'пропущенное уведомление досылается после периода');
    assert.equal(target.messages[0].content[0].text, END_TEXT, 'дослано именно снятие останова');
    assert.deepEqual(readPending({ root: dir }).entries, [], 'очередь пуста после доставки');

    const log = logRows(dir, localAt(13, 5));
    assert.equal(log.length, 2, 'две записи: попытка и поздняя доставка');
    assert.deepEqual(log.map((row) => row.deliveredVia), ['journal', 'session']);
    assert.equal(log[1].phase, 'end');
    assert.equal(log[1].text, END_TEXT);
    assert.equal(records(runtime, dir).length, 1, 'запись журнала прогона по-прежнему одна');
  });
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('TIMEKEEPER LIVE DELIVERY OK: ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
