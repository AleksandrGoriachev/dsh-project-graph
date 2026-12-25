/**
 * Задание 0749: служебная сессия наследует пресет родителя.
 *
 * DSH создаёт сессию с дефолтным ограниченным набором инструментов, если
 * agents.create не получил meta.agentPreset. Тогда дочерний judge/reviewer
 * теряет bash/read/write/edit. Служебная сессия в корне узла должна получить
 * пресет родителя: session.header.agentPreset, запасной путь —
 * ctx.get('agentPresets').composedPreset(ctx). Без пресета meta не выдумывается,
 * прежнее поведение сохраняется.
 *
 * Запуск: node test/spawn-preset.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { apply } from '../lib/index.js';
import { agentPresetOf, createAgentOptions, createSpawnTool, SPAWN_TOOL_NAME } from '../lib/spawn.js';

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

/** Старые оставшиеся каталоги задачи /tmp/pg-0749-* — наши, их убираем. */
function cleanupStaleTemp() {
  try {
    for (const name of fs.readdirSync(os.tmpdir())) {
      if (!name.startsWith('pg-0749-')) continue;
      const dir = path.join(os.tmpdir(), name);
      try {
        if (fs.statSync(dir).isDirectory()) fs.rmSync(dir, { recursive: true, force: true });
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

function makeProject() {
  const dir = tempDir('pg-0749-project-');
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

function recordingSubagents(calls) {
  return {
    getProvider: () => ({ name: 'spawn', capabilities: { agentOptions: true } }),
    resolveMaxDepth: () => 1,
    async startActivation(spec) {
      calls.push(spec);
      return { childId: 'child-0749' };
    },
  };
}

function sessionFixture() {
  const own = makeProject();
  const other = makeProject();
  const llm = makeLlm();
  const runtime = createGraphRuntime({ roots: [own], runsDir: tempDir('pg-0749-runs-') }, { getLlm: () => llm });
  return { own, other, runtime, llm };
}

/** Факт хоста: кэш сессий, откуда readSessionCwd читает рабочий каталог. */
function writeSessionCache(dir, sessionId, cwd) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, sessionId + '.json'), JSON.stringify({
    record: { rows: { workingDirectory: { ver: 1, seq: 1, val: cwd } } },
  }));
}

function makeExec(parent) {
  return { agent: parent, signal: { aborted: false } };
}

const UUIDS = /^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

await test('0749 createAgentOptions: sessionId и meta по составу', async () => {
  const both = createAgentOptions('/r', 'standard');
  assert.match(both.sessionId, UUIDS, 'sessionId вида session-<uuid>');
  assert.deepEqual(both.meta, { cwd: '/r', agentPreset: 'standard' });

  const cwdOnly = createAgentOptions('/r');
  assert.match(cwdOnly.sessionId, UUIDS);
  assert.deepEqual(cwdOnly.meta, { cwd: '/r' });
  assert.equal('agentPreset' in cwdOnly.meta, false, 'без пресета agentPreset не выдумывается');

  const presetOnly = createAgentOptions(undefined, 'standard');
  assert.match(presetOnly.sessionId, UUIDS);
  assert.deepEqual(presetOnly.meta, { agentPreset: 'standard' });

  const neither = createAgentOptions();
  assert.match(neither.sessionId, UUIDS);
  assert.equal('meta' in neither, false, 'без cwd и пресета meta не передаётся');

  const empty = createAgentOptions('', '');
  assert.equal('meta' in empty, false, 'пустые значения не дают meta');
});

await test('0749 agentPresetOf: источники и устойчивость к ошибкам', async () => {
  assert.equal(agentPresetOf(null), '', 'нет родителя — пустая строка');
  assert.equal(agentPresetOf({ id: 'plain' }), '', 'plain-мок без полей не ломается');
  assert.equal(agentPresetOf({ session: { header: { agentPreset: 'standard' } } }), 'standard',
    'первый источник — session.header.agentPreset');
  assert.equal(agentPresetOf({ session: { header: { agentPreset: 'standard' } }, agentPreset: 'other' }),
    'standard', 'заголовок сессии важнее поля агента');
  assert.equal(agentPresetOf({ agentPreset: 'custom' }), 'custom', 'второй источник — parent.agentPreset');
  assert.equal(agentPresetOf({ ctx: { get: () => ({ composedPreset: () => 'standard' }) } }), 'standard',
    'запасной путь — composedPreset');
  assert.equal(agentPresetOf({ ctx: { get() { throw new Error('boom'); } } }), '',
    'ошибка источника не бросает наружу');
  assert.equal(agentPresetOf({ ctx: { get: () => ({ composedPreset() { throw new Error('boom'); } }) } }), '',
    'ошибка composedPreset не бросает наружу');
});

await test('0749 spawn: пресет родителя уходит в createAgent, родитель — handle.agent', async () => {
  const { own, other, runtime, llm } = sessionFixture();
  const handle = { agent: { id: 'session-agent-1', cwd: path.resolve(own) }, dispose: async () => {} };
  const createCalls = [];
  const calls = [];
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => recordingSubagents(calls),
    probeCwd: () => other,
    createAgent: async (options) => {
      createCalls.push(options);
      return handle;
    },
  });
  const parent = { id: 'agent-parent', session: { header: { agentPreset: 'standard' } } };
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own }, makeExec(parent));
  assert.equal(value.kind, 'activation', 'служебная сессия создана, активация принята');
  assert.equal(createCalls.length, 1, 'createAgent вызван один раз');
  assert.equal(createCalls[0].agentPreset, 'standard', 'createAgent получил пресет родителя');
  assert.equal(createCalls[0].cwd, path.resolve(own), 'cwd служебной сессии — корень узла');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].parent, handle.agent, 'родитель — живой handle.agent');
  assert.equal(llm.calls.length, 1, 'маршрут проверен через getLlm, а не model-unavailable');
});

await test('0749 apply: agents.create получил meta.agentPreset и meta.cwd из цепочки index.js', async () => {
  const own = makeProject();
  const other = makeProject();
  const cacheDir = tempDir('pg-0749-cache-');
  writeSessionCache(cacheDir, 'agent-parent', other);
  const store = tempDir('pg-0749-store-');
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
    const parent = { id: 'agent-parent', session: { header: { agentPreset: 'standard' } } };
    const value = await spawnTool.execute({ node: 'critic', prompt: 'проверь' }, makeExec(parent));
    assert.equal(value.kind, 'activation');
    assert.equal(created.length, 1, 'ctx.agents.create вызван через проводку index.js');
    assert.equal(created[0].meta.agentPreset, 'standard', 'meta.agentPreset — пресет родителя');
    assert.equal(created[0].meta.cwd, path.resolve(own), 'meta.cwd — корень узла');
    assert.match(created[0].sessionId, UUIDS, 'sessionId — uuid');
    assert.equal(calls[0].parent, handle.agent, 'активация получила родителем живой handle.agent');
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
});

await test('0749 fallback: родитель без header, composedPreset даёт пресет', async () => {
  const { own, other, runtime } = sessionFixture();
  const createCalls = [];
  const calls = [];
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => recordingSubagents(calls),
    probeCwd: () => other,
    createAgent: async (options) => {
      createCalls.push(options);
      return { id: 'session-plain', cwd: path.resolve(own) };
    },
  });
  const seen = [];
  const ctx = {
    get(name) {
      if (name !== 'agentPresets') return undefined;
      return { composedPreset(given) { seen.push(given); return 'standard'; } };
    },
  };
  const parent = { id: 'agent-parent', ctx };
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own }, makeExec(parent));
  assert.equal(value.kind, 'activation');
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].agentPreset, 'standard', 'пресет получен запасным путём composedPreset');
  assert.equal(seen.length, 1, 'composedPreset вызван один раз');
  assert.equal(seen[0], ctx, 'composedPreset получил контекст родителя');
});

await test('0749 spawn: родитель без пресета — agentPreset пустой, поведение прежнее', async () => {
  const { own, other, runtime } = sessionFixture();
  const createCalls = [];
  const calls = [];
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => recordingSubagents(calls),
    probeCwd: () => other,
    createAgent: async (options) => {
      createCalls.push(options);
      return { id: 'session-plain', cwd: path.resolve(own) };
    },
  });
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own },
    makeExec({ id: 'agent-parent' }));
  assert.equal(value.kind, 'activation', 'plain-родитель без полей не ломает запуск');
  assert.equal(createCalls.length, 1);
  assert.equal(createCalls[0].agentPreset, '', 'без источника пресет пустой');
});

try {
  if (failures.length > 0) {
    for (const item of failures) {
      console.error('FAIL: ' + item.name);
      console.error(item.error);
    }
    console.error('SPAWN PRESET TEST FAILED: ' + failures.length + ' из ' + (passed + failures.length));
    process.exitCode = 1;
  } else {
    console.log('SPAWN PRESET TEST OK');
  }
} finally {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
  cleanupStaleTemp();
}
