/**
 * Задание 0762: служебные сессии спавна — привязка к Workspace и исключение
 * из auto-binding/атрибуции (P1 инцидента Ungrouped, 21–22.12.2026).
 *
 * Проверяется:
 *   - serviceSessionIds: свой корень, нормализация путей, запись без root,
 *     чужой корень, битые данные;
 *   - attachCreatedSession: успех, отсутствие реестра/Workspace/метода,
 *     отказ attachSession — warn и { attached:false } без исключений;
 *   - интеграция createSpawnTool: кросс-воркспейсный спавн привязывает
 *     созданную служебную сессию, run-запись несёт serviceSessionId (в
 *     running и после done), сбой attach не роняет активацию, same-workspace
 *     спавн attach не вызывает, startActivation получает прежние parent/cwd/preset;
 *   - bindSessions/attributeSessions не выбирают и не атрибутируют служебную
 *     сессию, чужой корень её не исключает.
 *
 * Запуск: node test/service-session.test.mjs
 * Временные каталоги — в os.tmpdir() с префиксом pg-0762-, удаляются в finally.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { attributeSessions, bindSessions } from '../lib/live.js';
import { listRuns } from '../lib/runs.js';
import { attachCreatedSession, serviceSessionIds } from '../lib/service-session.js';
import { createSpawnTool } from '../lib/spawn.js';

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

function makeProject(graph = GRAPH) {
  const dir = tempDir('pg-0762-project-');
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify(graph));
  return dir;
}

/** 0288: без службы llm маршрут узла не проверить — стаб с resolveCallConfig. */
function makeLlm() {
  return {
    async resolveCallConfig(config) {
      return { ...config };
    },
  };
}

function makeRuntime(own, getWorkspaceRegistry) {
  const llm = makeLlm();
  const options = { getLlm: () => llm };
  if (typeof getWorkspaceRegistry === 'function') options.getWorkspaceRegistry = getWorkspaceRegistry;
  const runtime = createGraphRuntime(
    { roots: [own], runsDir: tempDir('pg-0762-runs-') },
    options,
  );
  return { runtime, llm };
}

function makeSubagents(calls, activation) {
  return {
    getProvider: () => ({ name: 'spawn', capabilities: { agentOptions: true, agentPreset: true } }),
    resolveMaxDepth: () => 1,
    async startActivation(spec) {
      calls.push(spec);
      return activation ? activation(spec) : { childId: 'child-0762' };
    },
  };
}

function makeExec(parent) {
  return { agent: parent, signal: { aborted: false } };
}

/* ------------------------------------------------------------------ *
 * Unit: serviceSessionIds
 * ------------------------------------------------------------------ */

await test('serviceSessionIds: только свой корень, нормализация, запись без root, битые данные', async () => {
  const root = '/Work/Project';
  const ids = serviceSessionIds([
    { root: '/work/project/', serviceSessionId: 'session-a' },
    { root: 'C:\\Work\\Project\\', serviceSessionId: 'session-win' },
    { root: '/other', serviceSessionId: 'session-foreign' },
    { root, serviceSessionId: '  session-b  ' },
    { serviceSessionId: 'session-no-root' },
    { root, serviceSessionId: '' },
    { root, serviceSessionId: 42 },
    { root },
    null,
    'bad',
    [],
  ], root);
  assert.deepEqual([...ids].sort(), ['session-a', 'session-b', 'session-no-root'].sort(),
    'в набор входят только непустые id своего корня; запись без root допускается');
  assert.equal(ids.has('session-foreign'), false, 'чужой корень игнорируется');
  assert.equal(ids.has('session-win'), false, 'другой диск — чужой корень');

  const windowsRoot = 'C:\\Work\\Project';
  const winIds = serviceSessionIds([
    { root: 'c:/work/project/', serviceSessionId: 'session-win' },
    { root: '/work/project', serviceSessionId: 'session-unix' },
    { serviceSessionId: 'session-win-no-root' },
  ], windowsRoot);
  assert.deepEqual([...winIds].sort(), ['session-win-no-root', 'session-win'].sort(),
    'нормализация корня Windows и запись без root');

  for (const bad of [undefined, null, 'x', 42, {}, { 0: { serviceSessionId: 'x' } }]) {
    assert.equal(serviceSessionIds(bad, root).size, 0, 'не-массив → пустой Set');
  }
  assert.equal(serviceSessionIds([null, 'bad', [], {}, { root, serviceSessionId: 42 }], root).size, 0,
    'битые записи → пустой Set');
});

/* ------------------------------------------------------------------ *
 * Unit: attachCreatedSession
 * ------------------------------------------------------------------ */

await test('attachCreatedSession: успех — resolveByPath(cwd) и attachSession(id), без warn', async () => {
  const calls = [];
  const warned = [];
  const runtime = {
    getWorkspaceRegistry: () => ({
      async resolveByPath(cwd) {
        calls.push('resolve:' + cwd);
        return {
          async attachSession(id) {
            calls.push('attach:' + id);
          },
        };
      },
    }),
  };
  const result = await attachCreatedSession(runtime, 'session-service-1', '/work/root', (line) => warned.push(String(line)));
  assert.equal(result.attached, true, 'успешная привязка возвращает attached:true');
  assert.deepEqual(calls, ['resolve:/work/root', 'attach:session-service-1'],
    'вызваны resolveByPath(cwd) и attachSession(id)');
  assert.equal(warned.length, 0, 'успешная привязка не предупреждает');
});

await test('attachCreatedSession: отказы не бросают, warn называет id, cwd и причину', async () => {
  const base = '/work/root';

  const attachFailed = [];
  const failed = await attachCreatedSession({
    getWorkspaceRegistry: () => ({
      async resolveByPath() {
        return {
          async attachSession() {
            throw new Error('нет доступа');
          },
        };
      },
    }),
  }, 'session-service-2', base, (line) => attachFailed.push(String(line)));
  assert.equal(failed.attached, false, 'ошибка attachSession → attached:false');
  assert.match(attachFailed.join('\n'), /нет доступа/u, 'warn называет причину attachSession');
  assert.match(attachFailed.join('\n'), /session-service-2/u, 'warn называет id');
  assert.match(attachFailed.join('\n'), /\/work\/root/u, 'warn называет cwd');

  const resolveFailed = [];
  const resolveThrow = await attachCreatedSession({
    getWorkspaceRegistry: () => ({
      async resolveByPath() {
        throw new Error('реестр сломан');
      },
    }),
  }, 'session-service-3', base, (line) => resolveFailed.push(String(line)));
  assert.equal(resolveThrow.attached, false, 'ошибка resolveByPath → attached:false');
  assert.match(resolveFailed.join('\n'), /реестр сломан/u, 'warn называет причину resolveByPath');

  const noWorkspaceWarn = [];
  const noWorkspace = await attachCreatedSession({
    getWorkspaceRegistry: () => ({ async resolveByPath() { return undefined; } }),
  }, 'session-service-4', base, (line) => noWorkspaceWarn.push(String(line)));
  assert.equal(noWorkspace.attached, false, 'Workspace не найден → attached:false');
  assert.ok(noWorkspaceWarn.length > 0, 'Workspace не найден → warn');

  const noMethodWarn = [];
  const noMethod = await attachCreatedSession({
    getWorkspaceRegistry: () => ({ async resolveByPath() { return {}; } }),
  }, 'session-service-5', base, (line) => noMethodWarn.push(String(line)));
  assert.equal(noMethod.attached, false, 'у Workspace нет attachSession → attached:false');
  assert.ok(noMethodWarn.length > 0, 'нет метода → warn');

  const noRegistry = await attachCreatedSession({ getWorkspaceRegistry: () => null },
    'session-service-6', base, () => {});
  assert.equal(noRegistry.attached, false, 'нет реестра → attached:false без исключения');

  const hookFailed = [];
  const hookThrow = await attachCreatedSession({
    getWorkspaceRegistry: () => { throw new Error('хук недоступен'); },
  }, 'session-service-7', base, (line) => hookFailed.push(String(line)));
  assert.equal(hookThrow.attached, false, 'исключение getWorkspaceRegistry → attached:false');
  assert.match(hookFailed.join('\n'), /хук недоступен/u, 'warn называет причину сбоя хука');

  const noHook = await attachCreatedSession({}, 'session-service-8', base, () => {});
  assert.equal(noHook.attached, false, 'нет хука реестра → attached:false');
  const noRuntime = await attachCreatedSession(undefined, 'session-service-9', base, () => {});
  assert.equal(noRuntime.attached, false, 'нет runtime → attached:false');
  const noId = await attachCreatedSession({ getWorkspaceRegistry: () => ({}) }, '  ', base, () => {});
  assert.equal(noId.attached, false, 'пустой id → attached:false');
});

await test('attachCreatedSession: warn по умолчанию — console.warn с меткой плагина', async () => {
  const original = console.warn;
  const captured = [];
  console.warn = (line) => captured.push(String(line));
  try {
    const result = await attachCreatedSession({
      getWorkspaceRegistry: () => ({ async resolveByPath() { return undefined; } }),
    }, 'session-default-0762', '/work/default');
    assert.equal(result.attached, false);
  } finally {
    console.warn = original;
  }
  assert.equal(captured.length, 1, 'сработал default warn');
  assert.match(captured[0], /^\s*\[dsh-project-graph\]/u, 'метка плагина в предупреждении');
  assert.match(captured[0], /session-default-0762/u, 'id в предупреждении');
  assert.match(captured[0], /\/work\/default/u, 'cwd в предупреждении');
  assert.match(captured[0], /не привязана к Workspace/u, 'причина в предупреждении');
});

/* ------------------------------------------------------------------ *
 * Интеграция: createSpawnTool
 * ------------------------------------------------------------------ */

await test('0762 spawn: кросс-воркспейсный спавн привязывает созданную сессию и пишет serviceSessionId', async () => {
  const own = makeProject();
  const other = makeProject();
  const resolveCalls = [];
  const attachCalls = [];
  const registry = {
    async resolveByPath(cwd) {
      resolveCalls.push(cwd);
      return {
        async attachSession(id) {
          attachCalls.push(id);
        },
      };
    },
  };
  const { runtime } = makeRuntime(own, () => registry);
  const calls = [];
  const createCalls = [];
  const handle = {
    agent: {
      id: 'session-service-0762',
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
  const parent = { id: 'agent-parent-0762', session: { header: { agentPreset: 'standard' } } };
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own }, makeExec(parent));

  assert.equal(value.kind, 'activation', 'активация принята');
  assert.equal(value.childId, 'child-0762', 'форма успешного ответа прежняя');
  assert.equal(createCalls.length, 1, 'служебная сессия создана в корне узла');
  assert.equal(createCalls[0].cwd, path.resolve(own), 'служебная сессия создана с cwd корня');
  assert.deepEqual(resolveCalls, [path.resolve(own)], 'resolveByPath получил корень узла');
  assert.deepEqual(attachCalls, ['session-service-0762'], 'attachSession получил id созданной сессии');
  assert.equal(calls.length, 1, 'startActivation вызван один раз');
  assert.equal(calls[0].parent, handle.agent, 'parent — созданная служебная сессия');
  assert.equal(calls[0].cwd, path.resolve(own), 'cwd ребёнка — корень узла');
  assert.equal(calls[0].agentPreset, 'standard', 'preset ребёнка не изменился');

  const records = listRuns(runtime, own).filter((record) => record.childId === 'child-0762');
  assert.ok(records.length > 0, 'run-запись ребёнка найдена');
  assert.equal(records[0].serviceSessionId, 'session-service-0762', 'run-запись несёт serviceSessionId');
  assert.equal(records[0].sessionSource, 'created', 'sessionSource прежний');
});

await test('0762 spawn: сбой attach не роняет активацию и не теряет serviceSessionId', async () => {
  const own = makeProject();
  const other = makeProject();
  const registry = {
    async resolveByPath() {
      return {
        async attachSession() {
          throw new Error('attach недоступен');
        },
      };
    },
  };
  const { runtime } = makeRuntime(own, () => registry);
  const calls = [];
  const handle = {
    agent: { id: 'session-service-fail-0762', cwd: path.resolve(own) },
    dispose: async () => {},
  };
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => makeSubagents(calls),
    probeCwd: () => other,
    createAgent: async () => handle,
  });
  const original = console.warn;
  const warnings = [];
  console.warn = (line) => warnings.push(String(line));
  let value;
  try {
    value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own },
      makeExec({ id: 'agent-parent-fail-0762' }));
  } finally {
    console.warn = original;
  }

  assert.equal(value.kind, 'activation', 'сбой attach не отменяет активацию');
  assert.equal(calls.length, 1, 'startActivation всё равно вызван');
  const attachWarning = warnings.filter((line) => line.includes('session-service-fail-0762'));
  assert.ok(attachWarning.length > 0, 'сбой attach залогирован warn');
  assert.match(attachWarning.join('\n'), /attach недоступен/u, 'warn называет причину');

  const records = listRuns(runtime, own).filter((record) => record.childId === 'child-0762');
  assert.ok(records.length > 0, 'run-запись создана');
  assert.equal(records[0].serviceSessionId, 'session-service-fail-0762',
    'serviceSessionId пишется даже при сбое attach');
});

await test('0762 spawn: same-workspace спавн attach не вызывает и serviceSessionId не пишет', async () => {
  const own = makeProject();
  const resolveCalls = [];
  const attachCalls = [];
  const registry = {
    async resolveByPath(cwd) {
      resolveCalls.push(cwd);
      return {};
    },
    async attachSession(id) {
      attachCalls.push(id);
    },
  };
  const { runtime } = makeRuntime(own, () => registry);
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
  const parent = { id: 'agent-parent-same-0762', session: { header: { agentPreset: 'standard' } } };
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own }, makeExec(parent));

  assert.equal(value.kind, 'activation', 'активация принята');
  assert.equal(createCalls.length, 0, 'служебная сессия не создаётся: родитель уже в корне');
  assert.equal(resolveCalls.length, 0, 'resolveByPath не вызывается');
  assert.equal(attachCalls.length, 0, 'attachSession не вызывается');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].parent, parent, 'parent — сам вызывающий агент');
  assert.equal(calls[0].cwd, path.resolve(own), 'cwd ребёнка — корень узла');
  assert.equal(calls[0].agentPreset, 'standard', 'preset ребёнка не изменился');

  const records = listRuns(runtime, own).filter((record) => record.childId === 'child-0762');
  assert.ok(records.length > 0, 'run-запись найдена');
  assert.equal('serviceSessionId' in records[0], false, 'обычный спавн не пишет serviceSessionId');
});

await test('0762 spawn: serviceSessionId сохраняется на переходе running → done', async () => {
  const own = makeProject();
  const other = makeProject();
  const registry = {
    async resolveByPath() {
      return { async attachSession() {} };
    },
  };
  const { runtime } = makeRuntime(own, () => registry);
  const calls = [];
  const handle = {
    agent: { id: 'session-service-done-0762', cwd: path.resolve(own) },
    dispose: async () => {},
  };
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => makeSubagents(calls, () => ({
      childId: 'child-done-0762',
      result: Promise.resolve({ output: [{ type: 'text', text: 'ok' }], stopReason: 'stop' }),
      dispose: async () => {},
    })),
    probeCwd: () => other,
    createAgent: async () => handle,
  });
  const value = await tool.execute({ node: 'critic', prompt: 'проверь', root: own },
    makeExec({ id: 'agent-parent-done-0762' }));
  assert.equal(value.kind, 'activation');

  let done = null;
  for (let attempt = 0; attempt < 100 && !done; attempt += 1) {
    done = listRuns(runtime, own)
      .find((record) => record.childId === 'child-done-0762' && record.state === 'done');
    if (!done) await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.ok(done, 'run-запись закрылась в done');
  assert.equal(done.serviceSessionId, 'session-service-done-0762',
    'serviceSessionId пережил переход running → done');
});

/* ------------------------------------------------------------------ *
 * Проекции: bindSessions и attributeSessions
 * ------------------------------------------------------------------ */

const ROOT = '/work/root';
const NODES = [
  { id: 'coordinator', role: 'координатор' },
  { id: 'worker', role: 'исполнитель' },
];
const FOLDERS = [{ id: 'folder-1', orchestrator: 'coordinator' }];

await test('bindSessions: свежая служебная сессия не binding, выбирается обычная; чужой корень не исключает', async () => {
  const sessions = [
    { id: 'session-service', at: 3000, running: true },
    { id: 'session-real', at: 2000, running: false },
  ];
  const runs = [{
    root: ROOT,
    node: 'worker',
    state: 'done',
    finishedAt: 2900,
    childId: 'child-1',
    sessionSource: 'created',
    serviceSessionId: 'session-service',
  }];
  const bound = bindSessions({
    root: ROOT,
    sessions,
    nodes: NODES,
    folders: FOLDERS,
    agents: [],
    pins: {},
    runs,
  });
  assert.ok(bound.binding, 'binding найден');
  assert.equal(bound.binding.session, 'session-real', 'служебная сессия не выбирается как binding');
  assert.equal(bound.binding.node, 'coordinator', 'binding принадлежит оркестратору');
  assert.equal(bound.binding.source, 'auto', 'источник binding — авто');

  const otherRoot = bindSessions({
    root: '/work/other',
    sessions,
    nodes: NODES,
    folders: FOLDERS,
    agents: [],
    pins: {},
    runs,
  });
  assert.equal(otherRoot.binding && otherRoot.binding.session, 'session-service',
    'чужой корень записей не исключает сессию');

  /* Фильтр стоит до всех правил: label/pin не могут выбрать служебную сессию. */
  const labelAttempt = bindSessions({
    root: ROOT,
    sessions,
    nodes: NODES,
    folders: FOLDERS,
    agents: [{ id: 'session-service', node: 'coordinator' }],
    pins: {},
    runs,
  });
  assert.equal(labelAttempt.binding && labelAttempt.binding.session, 'session-real',
    'правило label не выбирает служебную сессию');
  assert.equal(labelAttempt.binding && labelAttempt.binding.source, 'auto',
    'label не сработал по отфильтрованной сессии');

  const pinnedNodes = NODES.map((node) => (node.id === 'coordinator'
    ? { ...node, session: 'session-service' } : node));
  const pinAttempt = bindSessions({
    root: ROOT,
    sessions,
    nodes: pinnedNodes,
    folders: FOLDERS,
    agents: [],
    pins: { [ROOT]: { node: 'coordinator', session: 'session-service' } },
    runs,
  });
  assert.equal(pinAttempt.binding && pinAttempt.binding.session, 'session-real',
    'ни declared pin, ни pin из файла не выбирают служебную сессию');
  assert.equal(pinAttempt.binding && pinAttempt.binding.source, 'auto', 'binding ушёл в auto');

  const noRootRun = bindSessions({
    root: ROOT,
    sessions,
    nodes: NODES,
    folders: FOLDERS,
    agents: [],
    pins: {},
    runs: [{ serviceSessionId: 'session-service' }],
  });
  assert.equal(noRootRun.binding && noRootRun.binding.session, 'session-real',
    'запись без root допускается и исключает служебную сессию');
});

await test('attributeSessions: служебная сессия не попадает в items/unattributed', async () => {
  const sessions = [
    { id: 'session-service', at: 3000, running: true },
    { id: 'session-real', at: 2000, running: true },
  ];
  const runs = [{
    root: ROOT,
    node: 'coordinator',
    state: 'done',
    finishedAt: 3900,
    childId: 'child-1',
    serviceSessionId: 'session-service',
  }];
  const binding = { node: 'coordinator', session: 'session-real', at: 2000 };
  const attributed = attributeSessions({
    root: ROOT,
    sessions,
    nodes: NODES,
    binding,
    agents: [{ id: 'session-service', label: 'coordinator', node: 'coordinator' }],
    runs,
  });
  assert.ok(!attributed.items.some((item) => item.id === 'session-service'),
    'служебная сессия отсутствует в items');
  assert.ok(!attributed.unattributed.some((item) => item.id === 'session-service'),
    'служебная сессия отсутствует в unattributed');
  const real = attributed.items.find((item) => item.id === 'session-real');
  assert.ok(real && real.node === 'coordinator' && real.source === 'binding',
    'обычная сессия получает binding как раньше');

  const bare = attributeSessions({
    root: ROOT,
    sessions,
    nodes: NODES,
    binding: null,
    agents: [],
    runs,
  });
  assert.ok(!bare.items.some((item) => item.id === 'session-service'),
    'без binding служебная сессия тоже отсутствует в items');
  assert.ok(!bare.unattributed.some((item) => item.id === 'session-service'),
    'без binding служебная сессия не всплывает как unattributed');
});

try {
  if (failures.length > 0) {
    for (const item of failures) {
      console.error('FAIL: ' + item.name);
      console.error(item.error);
    }
    console.error('SERVICE SESSION TEST FAILED: ' + failures.length + ' из ' + (passed + failures.length));
    process.exitCode = 1;
  } else {
    console.log('SERVICE SESSION TEST OK: ' + passed + '/' + passed);
  }
} finally {
  for (const dir of tempDirs) fs.rmSync(dir, { recursive: true, force: true });
}
