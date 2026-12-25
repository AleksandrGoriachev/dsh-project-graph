/**
 * Задание 0745: спавн и AgentHandle от ctx.agents.create.
 *
 * DSH 0.2.2-rc.5 возвращает из agents.create() AgentHandle { agent, dispose },
 * а id агента живёт в agent.id. Служебная сессия должна получить явный
 * sessionId вида 'session-<uuid>' и cwd в meta.cwd; родителем активации
 * становится живой handle.agent (тот самый объект хоста), а не обёртка handle.
 * Прежняя plain-форма { id } по-прежнему работает.
 *
 * Запуск: node test/spawn-agent-handle.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { apply } from '../lib/index.js';
import { createSpawnTool, SPAWN_TOOL_NAME } from '../lib/spawn.js';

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

const GRAPH = {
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

function makeProject() {
  const dir = tempDir('pg-0745-project-');
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify(GRAPH));
  return dir;
}

/** 0288: без службы llm маршрут узла не проверить — даём стаб с resolveCallConfig. */
function makeLlm() {
  const calls = [];
  return {
    calls,
    async resolveCallConfig(config) {
      calls.push(config);
      return { ...config };
    },
  };
}

function makeExec() {
  return { agent: { id: 'agent-parent' }, signal: { aborted: false } };
}

function recordingSubagents(calls) {
  return {
    getProvider: () => ({ name: 'spawn', capabilities: { agentOptions: true } }),
    resolveMaxDepth: () => 1,
    async startActivation(spec) {
      calls.push(spec);
      return { childId: 'child-0745' };
    },
  };
}

function sessionFixture() {
  const own = makeProject();
  const other = makeProject();
  const llm = makeLlm();
  const runtime = createGraphRuntime({ roots: [own], runsDir: tempDir('pg-0745-runs-') }, { getLlm: () => llm });
  return { own, other, runtime, llm };
}

/** Факт хоста: кэш сессий, откуда readSessionCwd читает рабочий каталог. */
function writeSessionCache(dir, sessionId, cwd) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, sessionId + '.json'), JSON.stringify({
    record: { rows: { workingDirectory: { ver: 1, seq: 1, val: cwd } } },
  }));
}

await test('0745 spawn: AgentHandle развёрнут, родитель — живой handle.agent', async () => {
  const { own, other, runtime, llm } = sessionFixture();
  const handle = { agent: { id: 'session-agent-1', cwd: path.resolve(own) }, dispose: async () => {} };
  const calls = [];
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => recordingSubagents(calls),
    probeCwd: () => other,
    createAgent: async () => handle,
  });
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own }, makeExec());
  assert.equal(value.kind, 'activation', 'AgentHandle развёрнут — активация принята');
  assert.equal(value.childId, 'child-0745');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].parent, handle.agent,
    'parent — ровно живой handle.agent, сравнение по ссылке');
  assert.notEqual(calls[0].parent, handle, 'обёртка handle родителем не становится');
  assert.equal(calls[0].parent.id, 'session-agent-1', 'id взят из agent.id');
  assert.equal(llm.calls.length, 1, 'маршрут проверен через getLlm, а не model-unavailable');
});

await test('0745 apply: agents.create получил sessionId и meta.cwd, parent — handle.agent', async () => {
  const own = makeProject();
  const other = makeProject();
  const cacheDir = tempDir('pg-0745-cache-');
  writeSessionCache(cacheDir, 'agent-parent', other);
  const store = tempDir('pg-0745-store-');
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  const created = [];
  const registered = [];
  const calls = [];
  const handle = { agent: { id: 'session-agent-1', cwd: path.resolve(own) }, dispose: async () => {} };
  const ctx = {
    inject(names, callback) {
      if (names.every((name) => name in ctx)) callback(ctx);
    },
    tools: { register(definition) { registered.push(definition); return () => {}; } },
    subagents: recordingSubagents(calls),
    agents: { async create(options) { created.push(options); return handle; } },
    llm: makeLlm(),
    webServer: { register() { return () => {}; } },
    effect(fn) { return fn(); },
    logger: { warn() {} },
  };
  try {
    apply(ctx, { roots: [own], sessionCacheDir: cacheDir, schedule: false, exchangeWatch: false });
    const spawnTool = registered.find((item) => item.name === SPAWN_TOOL_NAME);
    assert.ok(spawnTool, 'project_graph_spawn зарегистрирован');
    const value = await spawnTool.execute({ node: 'critic', prompt: 'проверь' }, makeExec());
    assert.equal(value.kind, 'activation');
    assert.equal(created.length, 1, 'ctx.agents.create вызван через проводку index.js');
    assert.match(created[0].sessionId, /^session-[0-9a-f-]+$/u,
      'хосту передан явный sessionId вида session-<uuid>');
    assert.equal(created[0].meta.cwd, path.resolve(own), 'cwd корня узла — в meta.cwd');
    assert.equal(created[0].cwd, undefined, 'cwd не передаётся верхним полем');
    assert.equal(created[0].label, undefined, 'label остаётся внутренним');
    assert.equal(created[0].reason, undefined, 'reason остаётся внутренним');
    assert.equal(calls[0].parent, handle.agent,
      'активация получила родителем живой handle.agent');
    assert.equal(calls[0].parent.id, 'session-agent-1');
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
});

await test('0745 spawn: plain-ответ { id } по-прежнему работает', async () => {
  const { own, other, runtime } = sessionFixture();
  const calls = [];
  const answer = { id: 'session-plain', cwd: path.resolve(own) };
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => recordingSubagents(calls),
    probeCwd: () => other,
    createAgent: async () => answer,
  });
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own }, makeExec());
  assert.equal(value.kind, 'activation', 'plain-форма ответа не сломана');
  assert.equal(calls[0].parent, answer, 'plain-ответ остаётся родителем как был');
  assert.equal(calls[0].parent.id, 'session-plain');
});

try {
  if (failures.length > 0) {
    for (const item of failures) {
      console.error('FAIL: ' + item.name);
      console.error(item.error);
    }
    console.error('SPAWN AGENT HANDLE TEST FAILED: ' + failures.length + ' из ' + (passed + failures.length));
    process.exitCode = 1;
  } else {
    console.log('SPAWN AGENT HANDLE TEST OK');
  }
} finally {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
}
