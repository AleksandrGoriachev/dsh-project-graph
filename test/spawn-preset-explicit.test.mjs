/**
 * Задание 0752: явный agentPreset ребёнку.
 *
 * 0749 записал пресет родителя только в шапку служебной сессии. DSH монтирует
 * пресет ребёнку из spec.agentPreset, а не из шапки служебной сессии, поэтому
 * project_graph_spawn и project_graph_run передают пресет явно: узел важнее,
 * иначе пресет родителя — и только если провайдер объявляет agentPreset.
 * Без пресета и без возможности провайдера поле не передаётся.
 *
 * Запуск: node test/spawn-preset-explicit.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createRunTool, createSpawnTool } from '../lib/spawn.js';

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

/** Старые оставшиеся каталоги задачи /tmp/pg-0752-* — наши, их убираем. */
function cleanupStaleTemp() {
  try {
    for (const name of fs.readdirSync(os.tmpdir())) {
      if (!name.startsWith('pg-0752-')) continue;
      const item = path.join(os.tmpdir(), name);
      try {
        fs.rmSync(item, { recursive: true, force: true });
      } catch {
        /* чужой или уже исчезнувший каталог — не повод падать */
      }
    }
  } catch {
    /* нет доступа к os.tmpdir() — собственные каталоги всё равно уберём в finally */
  }
}

cleanupStaleTemp();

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

function makeProject(graph = GRAPH) {
  const dir = tempDir('pg-0752-project-');
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify(graph));
  return dir;
}

/** 0288: без службы llm маршрут узла не проверить — даём стаб с resolveCallConfig. */
function makeLlm() {
  return {
    async resolveCallConfig(config) {
      return { ...config };
    },
  };
}

function makeSubagents(calls, { capabilities = { agentOptions: true, agentPreset: true }, activation } = {}) {
  return {
    getProvider: () => ({ name: 'spawn', capabilities }),
    resolveMaxDepth: () => 1,
    async startActivation(spec) {
      calls.push(spec);
      return activation ? activation(spec) : { childId: 'child-0752' };
    },
  };
}

function makeRuntime(own) {
  const llm = makeLlm();
  const runtime = createGraphRuntime(
    { roots: [own], runsDir: tempDir('pg-0752-runs-') },
    { getLlm: () => llm },
  );
  return { runtime, llm };
}

function makeExec(parent) {
  return { agent: parent, signal: { aborted: false } };
}

await test('0752 spawn: пресет служебной сессии уходит в startActivation.agentPreset', async () => {
  const own = makeProject();
  const other = makeProject();
  const { runtime } = makeRuntime(own);
  const calls = [];
  const createCalls = [];
  const handle = {
    agent: {
      id: 'session-agent-0752',
      cwd: path.resolve(own),
      session: { header: { agentPreset: 'standard' } },
    },
    dispose: async () => {},
  };
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => makeSubagents(calls),
    probeCwd: () => other,
    createAgent: async (options) => {
      createCalls.push(options);
      return handle;
    },
  });
  const parent = { id: 'agent-parent-0752', session: { header: { agentPreset: 'standard' } } };
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own }, makeExec(parent));
  assert.equal(value.kind, 'activation', 'активация принята');
  assert.equal(createCalls.length, 1, 'служебная сессия создана в корне узла');
  assert.equal(createCalls[0].agentPreset, 'standard', 'служебная сессия получила пресет родителя');
  assert.equal(calls.length, 1, 'startActivation вызван один раз');
  assert.equal(calls[0].agentPreset, 'standard', 'ребёнок получил явный agentPreset');
  assert.equal(calls[0].parent, handle.agent, 'родитель — живой handle.agent');
});

await test('0752 spawn: родитель в корне узла — пресет без служебной сессии', async () => {
  const own = makeProject();
  const { runtime } = makeRuntime(own);
  const calls = [];
  const createCalls = [];
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => makeSubagents(calls),
    probeCwd: () => own,
    createAgent: async (options) => {
      createCalls.push(options);
      return { agent: { id: 'unexpected', cwd: path.resolve(own) } };
    },
  });
  const parent = { id: 'agent-parent-0752', session: { header: { agentPreset: 'standard' } } };
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own }, makeExec(parent));
  assert.equal(value.kind, 'activation', 'активация принята');
  assert.equal(createCalls.length, 0, 'служебная сессия не создаётся: родитель уже в корне');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].agentPreset, 'standard', 'ребёнок получил пресет родителя');
  assert.equal(calls[0].parent, parent, 'родитель — сам вызывающий агент');
});

await test('0752 spawn: без пресета родителя поле agentPreset не передаётся', async () => {
  const own = makeProject();
  const other = makeProject();
  const { runtime } = makeRuntime(own);
  const calls = [];
  const handle = {
    agent: { id: 'session-agent-plain', cwd: path.resolve(own) },
    dispose: async () => {},
  };
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => makeSubagents(calls),
    probeCwd: () => other,
    createAgent: async () => handle,
  });
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own },
    makeExec({ id: 'agent-parent-plain' }));
  assert.equal(value.kind, 'activation');
  assert.equal(calls.length, 1);
  assert.equal('agentPreset' in calls[0], false, 'без источника пресета поле не передаётся');
  assert.equal(calls[0].parent, handle.agent);
});

await test('0752 spawn: провайдер без capabilities.agentPreset — поле не передаётся', async () => {
  const own = makeProject();
  const { runtime } = makeRuntime(own);
  const calls = [];
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => makeSubagents(calls, { capabilities: { agentOptions: true } }),
    probeCwd: () => own,
  });
  const parent = { id: 'agent-parent-0752', session: { header: { agentPreset: 'standard' } } };
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own }, makeExec(parent));
  assert.equal(value.kind, 'activation');
  assert.equal(calls.length, 1);
  assert.equal('agentPreset' in calls[0], false, 'провайдер без agentPreset поле не получает');
});

await test('0752 run: пресет родителя уходит в startActivation, status не сломан', async () => {
  const own = makeProject();
  const { runtime } = makeRuntime(own);
  const calls = [];
  const tool = createRunTool({
    runtime,
    config: {},
    getSubagents: () => makeSubagents(calls, {
      activation: () => ({
        childId: 'run-1',
        result: Promise.resolve({ output: [{ type: 'text', text: 'ok' }], stopReason: 'stop' }),
        dispose: async () => {},
      }),
    }),
  });
  const parent = { id: 'agent-parent-run', session: { header: { agentPreset: 'standard' } } };
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own }, makeExec(parent));
  assert.equal(value.status, 'ok', 'результат прогона не сломан');
  assert.equal(value.output, 'ok');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].agentPreset, 'standard', 'run передал явный agentPreset');
});

await test('0752 spawn: plan.preset важнее пресета родителя', async () => {
  const graph = {
    ...GRAPH,
    nodes: GRAPH.nodes.map((node) => (node.id === 'critic' ? { ...node, agentPreset: 'custom' } : node)),
  };
  const own = makeProject(graph);
  const { runtime } = makeRuntime(own);
  const calls = [];
  const resolved = [];
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => makeSubagents(calls),
    getAgentPresets: () => ({
      async resolve(id) {
        resolved.push(id);
        return { id, broken: false };
      },
      async list() {
        return [{ id: 'custom' }];
      },
    }),
    probeCwd: () => own,
  });
  const parent = { id: 'agent-parent-0752', session: { header: { agentPreset: 'standard' } } };
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own }, makeExec(parent));
  assert.equal(value.kind, 'activation');
  assert.deepEqual(resolved, ['custom'], 'пресет узла проверен службой пресетов');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].agentPreset, 'custom', 'plan.preset приоритетнее пресета родителя');
});

try {
  if (failures.length > 0) {
    for (const item of failures) {
      console.error('FAIL: ' + item.name);
      console.error(item.error);
    }
    console.error('SPAWN PRESET EXPLICIT TEST FAILED: ' + failures.length + ' из ' + (passed + failures.length));
    process.exitCode = 1;
  } else {
    console.log('SPAWN PRESET EXPLICIT TEST OK: ' + passed + '/' + passed);
  }
} finally {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
  cleanupStaleTemp();
}
