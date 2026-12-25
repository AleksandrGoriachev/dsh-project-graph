/*
 * Задание 0384: сверка приёмщика в воротах запуска.
 *
 * Сверка 0381 (lib/contract.js: acceptorConsistency) написана, но не вызывалась:
 * расхождение между acceptorNode в TASK-META и ребром приёмки находили руками.
 * Здесь проверяется вызов в воротах: по умолчанию — предупреждение и запуск,
 * отказ только при enforcement.acceptorConsistency=fail, неверное значение —
 * отказ чтения конфига, без задания сверка не вызывается.
 *
 * Настоящий docs/subagent-workflow/** тест не трогает: блок enforcement пишется
 * во временный корень проекта. Записи прогонов идут во временное хранилище.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createRunTool, createSpawnTool } from '../lib/spawn.js';
import { listRuns } from '../lib/runs.js';
import { llmStub } from '../checks/support/llm-stub.mjs';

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

const tempDirs = [];
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const STORE = tempDir('pg-0384-store-');
process.env.DSH_PROJECT_GRAPH_STORE = STORE;
/* Карта движков: фикстурная, чтобы ~/.dsh/workflow/engine-roots.json не влиял. */
process.env.WF_ENGINE_ROOTS = path.join(tempDir('pg-0384-map-'), 'engine-roots.json');

const GRAPH = {
  version: 1,
  folders: [],
  models: { work: { provider: 'opencode', model: 'm' } },
  nodes: [
    { id: 'coordinator', role: 'координатор', model: 'work' },
    { id: 'worker', role: 'исполнитель', model: 'work' },
    { id: 'judge', role: 'приёмщик', model: 'work' },
  ],
  edges: [
    { from: 'coordinator', to: 'worker', kind: 'delegate' },
    { from: 'worker', to: 'judge', kind: 'review' },
  ],
};

/**
 * Проект с заданием 9001. acceptorNode по умолчанию расходится с графом
 * (граф назначает judge): так проверяется предупреждение, а не согласие.
 * acceptor называет того же judge, что и граф: расхождение задаёт именно
 * acceptorNode, а не вид узла, — старый путь acceptor ошибку больше не прячет.
 * enforcement === undefined — файла конфига нет, режим по умолчанию.
 */
function newProject({ acceptorNode = 'coordinator', acceptor = 'subagent:judge', enforcement } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0384-ws-')));
  tempDirs.push(root);
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify(GRAPH, null, 2));
  const taskDir = path.join(root, 'docs', 'tasks', '9001');
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, 'task.md'), '<!-- TASK-META\n' + JSON.stringify({
    id: '9001', version: 1, title: 'x', risk: 'medium', owner: 'заказчик',
    executor: 'subagent:worker', acceptorNode, acceptor,
    issuedBy: { kind: 'agent', session: 's', model: 'm' }, base: 'HEAD',
    criteria: 'criteria.json', allowedPaths: ['x'], protectedPaths: [],
  }, null, 2) + '\n-->\n');
  fs.writeFileSync(path.join(taskDir, 'criteria.json'), JSON.stringify({
    task: '9001',
    criteria: [{ id: 'C1', title: 'x', command: 'node -e "0"', cwd: '.', expect: { exitCode: 0 }, tags: ['fast'], covers: ['x'], timeoutMs: 1000 }],
  }, null, 2));
  if (enforcement !== undefined) {
    fs.mkdirSync(path.join(root, 'docs', 'subagent-workflow'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'subagent-workflow', 'workflow.config.json'),
      JSON.stringify({ version: 1, enforcement }, null, 2) + '\n');
  }
  return { root, taskDir, taskPath: 'docs/tasks/9001/task.md' };
}

function makeService(calls) {
  return {
    calls,
    getProvider: () => ({ name: 'spawn', capabilities: { agentOptions: true, agentPreset: true } }),
    resolveMaxDepth: () => 3,
    async startActivation(spec) {
      calls.push(spec);
      return {
        childId: 'child-' + calls.length,
        result: Promise.resolve({ output: [{ type: 'text', text: 'готово' }], stopReason: 'stop' }),
        dispose: async () => {},
      };
    },
  };
}

function makeSpawn(root) {
  const calls = [];
  const subagents = makeService(calls);
  const runtime = createGraphRuntime(
    { roots: [root], runsDir: path.join(STORE, 'runs-' + Math.random().toString(36).slice(2, 8)) },
    { getLlm: () => llmStub() },
  );
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => subagents,
    getAgentPresets: () => null,
    probeCwd: () => root,
    validateStructure: () => ({ findings: [] }),
  });
  return { tool, runtime, calls };
}

function makeRunTool(root) {
  const calls = [];
  const subagents = makeService(calls);
  const runtime = createGraphRuntime(
    { roots: [root], runsDir: path.join(STORE, 'runs-' + Math.random().toString(36).slice(2, 8)) },
    { getLlm: () => llmStub() },
  );
  const tool = createRunTool({ runtime, config: {}, getSubagents: () => subagents, getAgentPresets: () => null });
  return { tool, runtime, calls };
}

const EXEC = () => ({ agent: { id: 'agent-parent' }, signal: { aborted: false } });

/** Дать отработать завершению прогона: watch пишет done в микрозадаче. */
function settle() {
  return new Promise((resolve) => setTimeout(resolve, 30));
}

function rowsOf(runtime, root) {
  return listRuns(runtime, root).filter((row) => row.node === 'worker');
}

/* ------------------------------------------------------------------ *
 * Согласие: сверка молчит, поведение прежнее.
 * ------------------------------------------------------------------ */

await test('согласовано: запуск идёт, в записи прогона тишина', async () => {
  const { root, taskPath } = newProject({ acceptorNode: 'judge' });
  const { tool, runtime, calls } = makeSpawn(root);
  const value = await tool.execute({ node: 'worker', prompt: 'x', root, task: taskPath }, EXEC());
  assert.equal(value.kind, 'activation');
  assert.equal(calls.length, 1);
  await settle();
  const rows = rowsOf(runtime, root);
  assert.equal(rows.length, 1, 'прогон один: ' + JSON.stringify(rows.map((row) => row.state)));
  assert.equal(rows[0].state, 'done');
  assert.equal(rows[0].acceptorConsistency, undefined, 'при согласии сверка не пишет ничего');
});

/* ------------------------------------------------------------------ *
 * Расхождение в режиме по умолчанию: предупреждение, запуск идёт.
 * ------------------------------------------------------------------ */

await test('расхождение по умолчанию: запуск идёт, предупреждение в записи одно', async () => {
  const { root, taskPath } = newProject();
  const { tool, runtime, calls } = makeSpawn(root);
  const value = await tool.execute({ node: 'worker', prompt: 'x', root, task: taskPath }, EXEC());
  assert.equal(value.kind, 'activation', 'warn не блокирует запуск');
  assert.equal(calls.length, 1, 'startActivation вызван ровно один раз');
  await settle();
  const rows = rowsOf(runtime, root);
  assert.equal(rows.length, 1, 'одна запись прогона: ' + JSON.stringify(rows.map((row) => row.state)));
  const warning = rows[0].acceptorConsistency;
  assert.equal(typeof warning, 'string', 'факт расхождения записан: ' + JSON.stringify(rows[0]));
  assert.match(warning, /сверка приёмщика/u);
  assert.match(warning, /расхождение/u);
  assert.match(warning, /«coordinator»/u, 'текст сверки называет поле метаданных');
  assert.match(warning, /«judge»/u, 'текст сверки называет приёмщика графа');
  assert.match(warning, /поправьте acceptor/u, 'текст сверки несёт рецепт');
  assert.equal((warning.match(/сверка приёмщика/gu) || []).length, 1, 'предупреждение не дублируется');
});

/* ------------------------------------------------------------------ *
 * Расхождение в режиме fail: отказ до старта с текстом сверки.
 * ------------------------------------------------------------------ */

await test('расхождение в fail: отказ до старта с текстом сверки', async () => {
  const { root, taskPath } = newProject({ enforcement: { acceptorConsistency: 'fail' } });
  const { tool, runtime, calls } = makeSpawn(root);
  let error = null;
  try {
    await tool.execute({ node: 'worker', prompt: 'x', root, task: taskPath }, EXEC());
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'fail обязан отклонить запуск');
  assert.equal(error.code, 'task-contradicts-structure');
  assert.match(error.message, /расхождение/u, 'отказ несёт формулировку сверки');
  assert.match(error.message, /«coordinator»/u);
  assert.match(error.message, /«judge»/u);
  assert.match(error.message, /поправьте acceptor/u);
  assert.equal(calls.length, 0, 'startActivation не вызывается');
  assert.deepEqual(rowsOf(runtime, root), [], 'запись прогона не начинается');
});

/* ------------------------------------------------------------------ *
 * Неверное значение ключа: отказ чтения конфига с полем и перечнем.
 * ------------------------------------------------------------------ */

await test('неверное значение ключа: отказ с именем поля и допустимыми значениями', async () => {
  const { root, taskPath } = newProject({ enforcement: { acceptorConsistency: 'sometimes' } });
  const { tool, calls } = makeSpawn(root);
  let error = null;
  try {
    await tool.execute({ node: 'worker', prompt: 'x', root, task: taskPath }, EXEC());
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'неверное значение ключа обязано отказать');
  assert.equal(error.code, 'structure-invalid');
  assert.match(error.message, /enforcement\.acceptorConsistency/u);
  assert.match(error.message, /"sometimes"/u);
  assert.match(error.message, /допустимо warn\|fail/u);
  assert.equal(calls.length, 0);
});

/* ------------------------------------------------------------------ *
 * Нечитаемый файл задания: прежняя формулировка с acceptor сохранена.
 * ------------------------------------------------------------------ */

await test('нечитаемый файл задания: отказ называет acceptor и structure/*.json', async () => {
  const { root } = newProject();
  const { tool, calls } = makeSpawn(root);
  let error = null;
  try {
    /* Каталог вместо task.md: прежний validateTaskFile отвечал «не удалось прочитать». */
    await tool.execute({ node: 'worker', prompt: 'x', root, task: 'docs/tasks/9001' }, EXEC());
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'нечитаемый контракт обязан отказать');
  assert.equal(error.code, 'task-contradicts-structure');
  assert.match(error.message, /не удалось прочитать/u);
  assert.match(error.message, /acceptor/u, 'прежняя формулировка сохранена');
  assert.match(error.message, /structure\/\*\.json/u, 'прежняя формулировка сохранена');
  assert.equal(calls.length, 0);
});

/* ------------------------------------------------------------------ *
 * plan:true ничего не запускает, но контракт проверяется как раньше.
 * ------------------------------------------------------------------ */

await test('plan с расхождением: контракт проверяется как прежде', async () => {
  const { root, taskPath } = newProject();
  const { tool, calls } = makeSpawn(root);
  let error = null;
  try {
    await tool.execute({ node: 'worker', prompt: 'x', root, task: taskPath, plan: true }, EXEC());
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'plan тоже обязан проверять контракт');
  assert.equal(error.code, 'task-contradicts-structure');
  assert.match(error.message, /acceptor/u);
  assert.equal(calls.length, 0);
});

/* ------------------------------------------------------------------ *
 * Без задания сверка не вызывается: даже неверный ключ не мешает запуску.
 * ------------------------------------------------------------------ */

await test('без задания сверка не вызывается', async () => {
  const { root } = newProject({ enforcement: { acceptorConsistency: 'sometimes' } });
  const { tool, runtime, calls } = makeSpawn(root);
  const value = await tool.execute({ node: 'worker', prompt: 'x', root }, EXEC());
  assert.equal(value.kind, 'activation', 'без задания конфиг сверки не читается');
  assert.equal(calls.length, 1);
  await settle();
  const rows = rowsOf(runtime, root);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].acceptorConsistency, undefined);
});

/* ------------------------------------------------------------------ *
 * Ожидающий запуск идёт через те же ворота.
 * ------------------------------------------------------------------ */

await test('расхождение в warn: ожидающий запуск идёт и пишет предупреждение', async () => {
  const { root, taskPath } = newProject();
  const { tool, runtime, calls } = makeRunTool(root);
  const value = await tool.execute({ node: 'worker', prompt: 'x', root, task: taskPath }, EXEC());
  assert.equal(value.status, 'ok');
  assert.equal(calls.length, 1);
  const rows = rowsOf(runtime, root);
  assert.equal(rows.length, 1, 'одна запись прогона: ' + JSON.stringify(rows.map((row) => row.state)));
  assert.equal(rows[0].state, 'done');
  assert.match(String(rows[0].acceptorConsistency), /расхождение/u);
});

for (const dir of tempDirs) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp cleanup is best effort */ }
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('ACCEPTOR PREFLIGHT TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
