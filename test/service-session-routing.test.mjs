/**
 * Задание 0764: служебные сессии спавна — legacy, доставка адресату и видимость.
 *
 * Проверяется:
 *   - serviceSessionIds: прямой id, legacy по parentSession журнала ребёнка,
 *     свой/чужой корень, пусто без файла/zstd/битых данных, кэш;
 *   - serviceIdsFor: миграция legacy через noteRun без повторов;
 *   - pickLastActive/excludeServiceAgents/withoutServicePresence;
 *   - scheduler: служебная сессия не timekeeper-target и не rememberTarget;
 *   - digest.sendDigestToSession: служебная не получает prompt и fallback;
 *   - wakeWorkspaceSession: служебная не выбирается из runs/presence/agents;
 *   - spawn: origin:'side' для служебной сессии, обычная мета без origin.
 *
 * Запуск: node test/service-session-routing.test.mjs
 * Временные каталоги — в os.tmpdir() с префиксом pg-0764-routing-, удаляются в finally.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { createGraphRuntime } from '../lib/api.js';
import { sendDigestToSession } from '../lib/digest.js';
import { pickLastActive, wakeWorkspaceSession, writeSessionPresence } from '../lib/exchange-watch.js';
import { listRuns, noteRun } from '../lib/runs.js';
import { createScheduler } from '../lib/scheduler.js';
import {
  excludeServiceAgents, serviceIdsFor, serviceSessionIds, withoutServicePresence,
} from '../lib/service-session.js';
import { createAgentOptions, createSpawnTool } from '../lib/spawn.js';
import { readTarget, rememberTarget } from '../lib/timekeeper-target.js';

let passed = 0;
const failures = [];
const tempDirs = [];

async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** Временные runs/store: живой ~/.dsh тест не читает и не меняет. */
async function withStore(body) {
  const keys = ['PG_RUNS_DIR', 'DSH_PROJECT_GRAPH_STORE'];
  const previous = keys.map((key) => process.env[key]);
  keys.forEach((key) => {
    process.env[key] = tempDir('pg-0764-routing-' + key + '-');
  });
  try {
    return await body();
  } finally {
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  }
}

function writeJournal(sessionsDir, key, sessionId, header) {
  const dir = path.join(sessionsDir, key, sessionId);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  const record = { type: 'session', version: 4, id: sessionId, ...header };
  fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from(JSON.stringify(record) + '\n', 'utf8')));
  return file;
}

const SCHEDULE_GRAPH = {
  version: 1,
  nodes: [
    { id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'deepseek-v4.1-flash' },
    {
      id: 'keeper', role: 'тайм-менеджер',
      monitor: [{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [{ start: '09:00', end: '13:00', leadMinutes: 30 }] }],
    },
  ],
};

const SPAWN_GRAPH = {
  version: 1,
  models: {
    ds: { provider: 'opencode', model: 'deepseek-v4.1-flash' },
    glm: { provider: 'opencode', model: 'glm-5.3-flash', family: 'zhipu' },
  },
  nodes: [
    { id: 'coordinator', role: 'координатор', model: 'ds' },
    { id: 'lead', role: 'lead', model: 'ds' },
    { id: 'critic', role: 'acceptor', model: 'glm' },
    { id: 'idea', role: 'analyst' },
  ],
  edges: [
    { from: 'coordinator', to: 'lead', kind: 'delegate' },
    { from: 'lead', to: 'critic', kind: 'review' },
    { from: 'critic', to: 'coordinator', kind: 'report' },
    { from: 'idea', to: 'coordinator', kind: 'report' },
  ],
};

function makeProject(graph) {
  const dir = tempDir('pg-0764-routing-project-');
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify(graph));
  return dir;
}

const localAt = (hour, minute, day = 6) => new Date(2026, 10, day, hour, minute);

function makeRuntime(own, runsDir) {
  const llm = { async resolveCallConfig(config) { return { ...config }; } };
  return createGraphRuntime({ roots: [own], runsDir }, { getLlm: () => llm });
}

function makeSubagents(calls) {
  return {
    getProvider: () => ({ name: 'spawn', capabilities: { agentOptions: true, agentPreset: true } }),
    resolveMaxDepth: () => 1,
    async startActivation(spec) {
      calls.push(spec);
      return { childId: 'child-0764' };
    },
  };
}

function makeAgent(sessionId, extra = {}) {
  const agent = { sessionId, messages: [], followupCalls: 0, ...extra };
  agent.followup = (message) => {
    agent.followupCalls += 1;
    agent.messages.push(message);
  };
  return agent;
}

/* ------------------------------------------------------------------ *
 * serviceSessionIds: прямой id, legacy, корни, пустота, кэш
 * ------------------------------------------------------------------ */

await test('serviceSessionIds: legacy parent из журнала, свой/чужой корень, пусто без файла/zstd, кэш', async () => {
  const sessions = tempDir('pg-0764-routing-sessions-');
  const root = '/work/own-0764';
  writeJournal(sessions, 'ws-0764', 'child-legacy-1', { parentSession: 'session-legacy-1', cwd: root });
  const runs = [
    { root, serviceSessionId: 'session-direct', childId: 'child-direct' },
    { root, sessionSource: 'created', childId: 'child-legacy-1' },
    { root: '/work/other-0764', sessionSource: 'created', childId: 'child-legacy-1' },
    { root: '/work/other-0764', serviceSessionId: 'session-foreign-direct' },
    { root, sessionSource: 'created', childId: 'child-missing' },
    { root, sessionSource: 'parent', childId: 'child-legacy-1' },
    { root, sessionSource: 'created', childId: '' },
  ];
  const ids = serviceSessionIds(runs, root, { sessionsDir: sessions });
  assert.equal(ids.has('session-direct'), true, 'прямой serviceSessionId своего корня входит');
  assert.equal(ids.has('session-legacy-1'), true, 'legacy parentSession журнала ребёнка восстановлен');
  assert.equal(ids.has('session-foreign-direct'), false, 'чужой корень игнорируется');
  assert.equal(ids.size, 2, 'только два id своего корня');

  /* Кэш по sessionsDir+childId: новый заголовок не перечитывается. */
  writeJournal(sessions, 'ws-0764', 'child-legacy-1', { parentSession: 'session-changed', cwd: root });
  const cached = serviceSessionIds(
    [{ root, sessionSource: 'created', childId: 'child-legacy-1' }],
    root,
    { sessionsDir: sessions },
  );
  assert.deepEqual([...cached], ['session-legacy-1'], 'результат взят из кэша');

  const absent = serviceSessionIds(
    [{ root, sessionSource: 'created', childId: 'child-missing' }],
    root,
    { sessionsDir: sessions },
  );
  assert.equal(absent.size, 0, 'нет журнала — пусто, без исключения');

  const brokenFile = path.join(sessions, 'ws-0764', 'child-broken', 'session.v4.jsonl.zstd');
  fs.mkdirSync(path.dirname(brokenFile), { recursive: true });
  fs.writeFileSync(brokenFile, 'not a zstd journal');
  const broken = serviceSessionIds(
    [{ root, sessionSource: 'created', childId: 'child-broken' }],
    root,
    { sessionsDir: sessions },
  );
  assert.equal(broken.size, 0, 'битый журнал — пусто, без исключения');

  /* Нет zstd в этом Node: legacy не находится и не бросает. */
  const originalZstd = zlib.zstdDecompressSync;
  try {
    zlib.zstdDecompressSync = undefined;
    const noZstd = serviceSessionIds(
      [{ root, sessionSource: 'created', childId: 'child-legacy-1-no-zstd' }],
      root,
      { sessionsDir: sessions },
    );
    assert.equal(noZstd.size, 0, 'без zstd — пусто, без исключения');
  } finally {
    zlib.zstdDecompressSync = originalZstd;
  }

  const custom = serviceSessionIds(
    [{ root, sessionSource: 'created', childId: 'child-any' }],
    root,
    { legacyParentOf: (childId) => (childId === 'child-any' ? 'session-from-resolver' : '') },
  );
  assert.deepEqual([...custom], ['session-from-resolver'], 'legacyParentOf подменяет чтение журнала');
  assert.equal(serviceSessionIds(null, root, { sessionsDir: sessions }).size, 0, 'не-массив — пустой Set');
});

/* ------------------------------------------------------------------ *
 * serviceIdsFor: persist legacy и фильтр
 * ------------------------------------------------------------------ */

await test('serviceIdsFor: legacy получает serviceSessionId через noteRun, повтор не плодит записей', async () => {
  const root = tempDir('pg-0764-routing-runs-root-');
  const sessions = tempDir('pg-0764-routing-runs-sessions-');
  const runtime = makeRuntime(root, tempDir('pg-0764-routing-runs-'));
  writeJournal(sessions, 'ws-0764', 'child-persist', { parentSession: 'session-legacy-persist', cwd: root });
  noteRun(runtime, {
    root,
    node: 'worker',
    since: 1000,
    state: 'error',
    report: 'r-0764',
    custom: 'keep',
    sessionSource: 'created',
    childId: 'child-persist',
  });
  const ids = serviceIdsFor(runtime, root, { sessionsDir: sessions });
  assert.equal(ids.has('session-legacy-persist'), true, 'legacy id найден');
  const records = listRuns(runtime, root).filter((record) => record.childId === 'child-persist');
  assert.equal(records.length, 1, 'запись одна');
  assert.equal(records[0].serviceSessionId, 'session-legacy-persist', 'id дописан в run-запись');
  assert.equal(records[0].state, 'error', 'состояние прогона не изменилось');
  assert.equal(records[0].report, 'r-0764', 'поля прогона не изменились');
  assert.equal(records[0].custom, 'keep', 'произвольные поля сохранены');

  const again = serviceIdsFor(runtime, root, { sessionsDir: sessions });
  assert.equal(again.has('session-legacy-persist'), true, 'повторный вызов видит id');
  const after = listRuns(runtime, root).filter((record) => record.childId === 'child-persist');
  assert.equal(after.length, 1, 'повторный вызов не плодит записей');

  const plain = serviceIdsFor(null, root, {
    runs: [{ root, serviceSessionId: 'session-only-runs' }],
    sessionsDir: sessions,
  });
  assert.equal(plain.has('session-only-runs'), true, 'options.runs работает без runtime');
});

await test('serviceIdsFor без файла и pickLastActive с excludeSessionIds', async () => {
  const root = tempDir('pg-0764-routing-pick-root-');
  const missing = path.join(tempDir('pg-0764-routing-pick-sessions-'), 'absent');
  const empty = serviceIdsFor(null, root, {
    runs: [{ root, sessionSource: 'created', childId: 'child-absent' }],
    sessionsDir: missing,
  });
  assert.equal(empty.size, 0, 'без файла serviceIdsFor пуст');

  const serviceAgent = { sessionId: 'session-pick-service', cwd: root };
  const normalAgent = { sessionId: 'session-pick-normal', cwd: root };
  const oldAgent = { sessionId: 'session-pick-old', cwd: root };
  const agents = [serviceAgent, normalAgent, oldAgent];
  const activity = new Map([
    ['session-pick-service', 300],
    ['session-pick-normal', 200],
    ['session-pick-old', 100],
  ]);
  const normal = pickLastActive(agents, root, activity, {
    now: 1000, excludeSessionIds: new Set(['session-pick-service']),
  });
  assert.equal(normal.agent.sessionId, 'session-pick-normal', 'Set исключает служебную до правил');
  const byArray = pickLastActive(agents, root, activity, {
    now: 1000, binding: 'session-pick-service', excludeSessionIds: ['session-pick-service'],
  });
  assert.equal(byArray.agent.sessionId, 'session-pick-normal', 'массив исключает и binding служебной');
  const old = pickLastActive(agents, root, activity, { now: 1000 });
  assert.equal(old.agent.sessionId, 'session-pick-service', 'без опции поведение прежнее');

  assert.deepEqual(
    excludeServiceAgents(agents, new Set(['session-pick-service'])).map((agent) => agent.sessionId),
    ['session-pick-normal', 'session-pick-old'],
    'excludeServiceAgents фильтрует по addressIdOf',
  );
  assert.equal(
    withoutServicePresence(new Set(['session-pick-service']), { sessionId: 'session-pick-service' }),
    null,
    'presence служебной сессии игнорируется',
  );
  assert.deepEqual(
    withoutServicePresence(new Set(['session-pick-service']), { sessionId: 'session-pick-normal' }),
    { sessionId: 'session-pick-normal' },
    'presence обычной сессии не меняется',
  );
  assert.equal(serviceIdsFor(undefined, root, {}).size, 0, 'пустой контекст serviceIdsFor не бросает');
  assert.equal(pickLastActive([], root, new Map()), null, 'пустой список pickLastActive не бросает');
});

/* ------------------------------------------------------------------ *
 * scheduler: timekeeper-target / rememberTarget
 * ------------------------------------------------------------------ */

await test('scheduler: служебная сессия первее в списке — не выбирается, выбирается обычная', async () => {
  await withStore(async () => {
    const dir = makeProject(SCHEDULE_GRAPH);
    const serviceId = 'session-sched-service';
    const normalId = 'session-sched-normal';
    const service = makeAgent(serviceId, { cwd: dir, running: true });
    const normal = makeAgent(normalId, { cwd: dir, running: true });
    const activity = new Map([
      [serviceId, localAt(8, 0).getTime() + 60000],
      [normalId, localAt(8, 0).getTime()],
    ]);
    const registry = {
      roots: () => [],
      list: () => [service, normal],
      get: (id) => (id === serviceId ? service : (id === normalId ? normal : undefined)),
    };
    const runtime = createGraphRuntime({ roots: [dir] });
    noteRun(runtime, {
      root: dir, node: 'worker', since: 1, state: 'done',
      sessionSource: 'created', serviceSessionId: serviceId, childId: 'child-sched',
    });
    const scheduler = createScheduler({
      runtime,
      getAgents: () => registry,
      getActivity: () => activity,
      getSubagents: () => ({ getProvider: (name) => ({ name, capabilities: { agentOptions: true } }) }),
      getParent: () => ({ id: 'parent-1' }),
      logger: { warn: () => {} },
      now: () => localAt(8, 0),
    });
    const launched = await scheduler.tick(localAt(13, 0));
    assert.equal(service.followupCalls, 0, 'служебная сессия не получила письмо');
    assert.equal(normal.followupCalls, 1, 'обычная сессия получила письмо');
    assert.equal(launched.length, 1, 'одна доставка');
    assert.equal(launched[0].deliveredVia, 'session', 'доставка в живую сессию');
    const memory = readTarget({ root: dir, nodeId: 'coordinator' });
    assert.equal(memory && memory.sessionId, normalId, 'rememberTarget получил обычную, не служебную');
  });
});

await test('scheduler: память на служебную сессию не выбирается и забывается', async () => {
  await withStore(async () => {
    const dir = makeProject(SCHEDULE_GRAPH);
    const serviceId = 'session-sched-memory-service';
    const service = makeAgent(serviceId, { cwd: dir, running: true });
    rememberTarget({ root: dir, nodeId: 'coordinator', sessionId: serviceId, at: localAt(4, 0) });
    const activity = new Map([[serviceId, localAt(8, 0).getTime()]]);
    const registry = {
      roots: () => [],
      list: () => [service],
      get: (id) => (id === serviceId ? service : undefined),
    };
    const runtime = createGraphRuntime({ roots: [dir] });
    noteRun(runtime, {
      root: dir, node: 'worker', since: 2, state: 'done',
      sessionSource: 'created', serviceSessionId: serviceId, childId: 'child-sched-memory',
    });
    const scheduler = createScheduler({
      runtime,
      getAgents: () => registry,
      getActivity: () => activity,
      getSubagents: () => ({ getProvider: (name) => ({ name, capabilities: { agentOptions: true } }) }),
      getParent: () => ({ id: 'parent-1' }),
      logger: { warn: () => {} },
      now: () => localAt(8, 0),
    });
    const launched = await scheduler.tick(localAt(13, 0));
    assert.equal(service.followupCalls, 0, 'служебная сессия из памяти не выбрана');
    assert.equal(launched.some((item) => item && item.deliveredVia === 'session'), false,
      'доставки в сессию нет');
    assert.equal(readTarget({ root: dir, nodeId: 'coordinator' }), null,
      'служебная память забыта');
  });
});

/* ------------------------------------------------------------------ *
 * digest
 * ------------------------------------------------------------------ */

await test('digest: служебная свежайшая не получает prompt и fallback, обычная получает', async () => {
  const root = tempDir('pg-0764-routing-digest-');
  const serviceId = 'session-digest-service';
  const normalId = 'session-digest-normal';
  const runs = [{
    root, node: 'worker', since: 1, state: 'done',
    sessionSource: 'created', serviceSessionId: serviceId, childId: 'child-digest',
  }];
  const sessions = new Map([[serviceId, 300], [normalId, 200]]);
  const prompted = [];
  const controller = { async prompt(request) { prompted.push(request.sessionId); } };
  const sent = await sendDigestToSession({
    root,
    text: 'требуют хода 1',
    sessions,
    runs,
    now: 400,
    getSessionController: () => controller,
    getAgents: () => [],
  });
  assert.equal(sent.sent, true);
  assert.equal(sent.via, 'session');
  assert.equal(sent.sessionId, normalId, 'prompt получила обычная сессия');
  assert.deepEqual(prompted, [normalId], 'служебная сессия prompt не получила');

  const onlyService = await sendDigestToSession({
    root,
    text: 'требуют хода 1',
    sessions: new Map([[serviceId, 300]]),
    runs,
    now: 400,
    getSessionController: () => controller,
    getAgents: () => [],
  });
  assert.equal(onlyService.sent, false, 'только служебная — доставлять некому');
  assert.equal(onlyService.reason, 'no-session');

  let serviceCalls = 0;
  const serviceAgent = {
    sessionId: serviceId,
    cwd: root,
    async sendMessage() { serviceCalls += 1; },
  };
  const received = [];
  const normalAgent = {
    sessionId: normalId,
    cwd: root,
    async sendMessage(input) { received.push(input.content?.[0]?.text); },
  };
  const fallback = await sendDigestToSession({
    root,
    text: 'требуют хода 2',
    sessions,
    runs,
    now: 400,
    getSessionController: () => null,
    getAgents: () => ({ roots: () => [serviceAgent, normalAgent] }),
  });
  assert.equal(fallback.sent, true, 'fallback доставил строку');
  assert.equal(fallback.via, 'agent');
  assert.equal(fallback.sessionId, normalId, 'fallback выбрал обычную');
  assert.equal(serviceCalls, 0, 'служебная fallback-сообщение не получила');
  assert.deepEqual(received, ['требуют хода 2']);
});

/* ------------------------------------------------------------------ *
 * wakeWorkspaceSession
 * ------------------------------------------------------------------ */

await test('wakeWorkspaceSession: service-id в runs/presence/agents не выбирается, обычная выбирается', async () => {
  const previousHome = process.env.HOME;
  const home = tempDir('pg-0764-routing-home-');
  process.env.HOME = home;
  try {
    const root = tempDir('pg-0764-routing-wake-');
    const now = Date.now();
    const serviceId = 'session-wake-service';
    const normalId = 'session-wake-normal';
    const service = { sessionId: serviceId, cwd: root, running: true };
    const normal = { sessionId: normalId, cwd: root, running: true };
    const runs = [{
      root, node: 'worker', since: 1, state: 'done',
      sessionSource: 'created', serviceSessionId: serviceId, childId: 'child-wake',
    }];
    writeSessionPresence({
      root, workspace: 'wf', sessionId: serviceId, at: new Date(now), now,
    });
    const prompted = [];
    const controller = { async prompt(request) { prompted.push(request.sessionId); } };
    const woke = await wakeWorkspaceSession({
      root,
      workspace: 'wf',
      now,
      runs,
      getAgents: () => ({ roots: () => [service, normal] }),
      getArchivedSessions: () => [],
      getSessionController: () => controller,
    });
    assert.equal(woke.woken, true, 'пробуждение состоялось');
    assert.equal(woke.target, normalId, 'служебный presence и агент не выбраны');
    assert.deepEqual(prompted, [normalId], 'prompt получила обычная сессия');

    const onlyService = await wakeWorkspaceSession({
      root,
      workspace: 'wf',
      now,
      runs,
      getAgents: () => ({ roots: () => [service] }),
      getArchivedSessions: () => [],
      getSessionController: () => controller,
    });
    assert.equal(onlyService.woken, false, 'только служебная — пробуждения нет');
    assert.notEqual(onlyService.target, serviceId, 'служебная цель не выбрана');

    writeSessionPresence({
      root, workspace: 'wf', sessionId: normalId, at: new Date(now), now,
    });
    prompted.length = 0;
    const byPresence = await wakeWorkspaceSession({
      root,
      workspace: 'wf',
      now,
      getAgents: () => ({ roots: () => [] }),
      getArchivedSessions: () => [],
      getSessionController: () => controller,
    });
    assert.equal(byPresence.woken, true);
    assert.equal(byPresence.reason, 'presence', 'presence-путь не сломан');
    assert.equal(byPresence.target, normalId);
    assert.deepEqual(prompted, [normalId]);

    fs.rmSync(path.join(root, 'coordination'), { recursive: true, force: true });
    const sessionsDir = path.join(home, '.dsh', 'sessions');
    const serviceFile = writeJournal(sessionsDir, 'ws-0764', serviceId, { cwd: root });
    const normalFile = writeJournal(sessionsDir, 'ws-0764', normalId, { cwd: root });
    const serviceTime = new Date(now - 1000);
    const normalTime = new Date(now - 5000);
    fs.utimesSync(serviceFile, serviceTime, serviceTime);
    fs.utimesSync(normalFile, normalTime, normalTime);
    prompted.length = 0;
    const byActivity = await wakeWorkspaceSession({
      root,
      workspace: 'wf',
      now,
      runs,
      getAgents: () => ({ roots: () => [] }),
      getArchivedSessions: () => [],
      getSessionController: () => controller,
    });
    assert.equal(byActivity.woken, true);
    assert.equal(byActivity.reason, 'last-active', 'activityOf-путь не сломан');
    assert.equal(byActivity.target, normalId, 'служебная активность не выбрана');
    assert.deepEqual(prompted, [normalId]);
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
  }
});

/* ------------------------------------------------------------------ *
 * spawn: origin side
 * ------------------------------------------------------------------ */

await test('spawn: createAgentOptions без origin прежний, origin side в meta', () => {
  const plain = createAgentOptions('/work/root-0764', 'standard');
  assert.equal(plain.meta.cwd, '/work/root-0764');
  assert.equal(plain.meta.agentPreset, 'standard');
  assert.equal('origin' in plain.meta, false, 'без origin meta прежняя');
  assert.equal('meta' in createAgentOptions(), false, 'без cwd/preset/origin meta отсутствует');
  const side = createAgentOptions('/work/root-0764', 'standard', 'side');
  assert.equal(side.meta.origin, 'side', 'origin side добавлен в meta');
  assert.equal(side.meta.cwd, '/work/root-0764');
  assert.equal(side.meta.agentPreset, 'standard');
});

await test('spawn: служебная ветка передаёт origin side, same-workspace — нет', async () => {
  const own = makeProject(SPAWN_GRAPH);
  const other = makeProject(SPAWN_GRAPH);
  const createCalls = [];
  const activationCalls = [];
  const handle = {
    agent: { id: 'session-service-spawn-0764', cwd: path.resolve(own) },
    dispose: async () => {},
  };
  const tool = createSpawnTool({
    runtime: makeRuntime(own, tempDir('pg-0764-routing-spawn-runs-')),
    config: {},
    getSubagents: () => makeSubagents(activationCalls),
    probeCwd: () => other,
    createAgent: async (options) => {
      createCalls.push(options);
      return handle;
    },
  });
  const parent = { id: 'agent-parent-0764', session: { header: { agentPreset: 'standard' } } };
  const result = await tool.execute(
    { node: 'critic', prompt: 'проверь', root: own },
    { agent: parent, signal: { aborted: false } },
  );
  assert.equal(result.kind, 'activation');
  assert.equal(createCalls.length, 1, 'служебная сессия создана');
  assert.equal(createCalls[0].origin, 'side', 'служебная ветка передала origin side');
  assert.equal(activationCalls.length, 1, 'активация запущена');
  assert.equal(activationCalls[0].parent, handle.agent, 'parent — служебная сессия');

  const sameOwn = makeProject(SPAWN_GRAPH);
  const sameCreate = [];
  const sameActivation = [];
  const sameTool = createSpawnTool({
    runtime: makeRuntime(sameOwn, tempDir('pg-0764-routing-spawn-same-runs-')),
    config: {},
    getSubagents: () => makeSubagents(sameActivation),
    probeCwd: () => sameOwn,
    createAgent: async (options) => {
      sameCreate.push(options);
      return handle;
    },
  });
  const sameParent = { id: 'agent-parent-same-0764', session: { header: { agentPreset: 'standard' } } };
  const sameResult = await sameTool.execute(
    { node: 'critic', prompt: 'проверь', root: sameOwn },
    { agent: sameParent, signal: { aborted: false } },
  );
  assert.equal(sameResult.kind, 'activation');
  assert.equal(sameCreate.length, 0, 'same-workspace не создаёт служебную сессию');
  assert.equal(sameActivation.length, 1);
  assert.equal(sameActivation[0].parent, sameParent, 'parent — вызывающий агент');
});

let exitCode = 0;
try {
  if (failures.length > 0) {
    exitCode = 1;
    for (const item of failures) {
      console.error('FAIL: ' + item.name);
      console.error(item.error);
    }
    console.error('SERVICE SESSION ROUTING TEST FAILED: ' + failures.length + ' из ' + (passed + failures.length));
  } else {
    console.log('SERVICE SESSION ROUTING TEST OK: ' + passed + '/' + passed);
  }
} finally {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(exitCode);
