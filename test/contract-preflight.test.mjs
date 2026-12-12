/*
 * Задание 0383: префлайт контракта задания перед запуском узла.
 *
 * Модуль lib/preflight.js спрашивает движковый task-preflight.mjs в режиме
 * контракта и возвращает его вердикт; lib/spawn.js отказывает запуску с
 * заданием, если движок назвал нехватки «для запуска». Настоящий
 * docs/subagent-workflow/** тест не трогает: движок представлен фикстурой во
 * временном каталоге — она повторяет документированный контракт
 * (--contract --audit --task --repo --json, коды 0/1/2 и JSON
 * { task, run: { ok, missing[] }, accept: { ok, missing[] } }).
 *
 * Ловушки задания проверяются отдельными кейсами:
 * - движок 2.6.112 режима контракта не знает — проверка обязана промолчать, не
 *   вызывая скрипт (маркер вызова не появляется), и запуск идёт;
 * - код 2 на флаги — это available:false, а не отказ контракта;
 * - код 1 с ответом в ожидаемой форме — отказ префлайта, а не «нет скрипта»;
 * - accept.missing на запуск не влияет;
 * - без задания префлайт не вызывается вовсе.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { checkTaskPreflight } from '../lib/preflight.js';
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

/* Записи прогонов — во временное хранилище, реальный стор не трогаем. */
const STORE = tempDir('pg-0383-store-');
process.env.DSH_PROJECT_GRAPH_STORE = STORE;
/* Карта движков: фикстурная, чтобы ~/.dsh/workflow/engine-roots.json не влиял. */
process.env.WF_ENGINE_ROOTS = path.join(tempDir('pg-0383-map-'), 'engine-roots.json');

/*
 * Подставной движок, который режим контракта объявляет (VERSION 2.6.115).
 * Ответ: run.ok по criteria.json задания, accept.missing непуст всегда — так
 * видно, что причины приёмки не влияют на запуск.
 */
const PREFLIGHT_OK = String.raw`/* Подставной движок: режим контракта (--contract --audit) объявлен. */
import fs from 'node:fs';
import path from 'node:path';

function arg(name) {
  const at = process.argv.indexOf(name);
  if (at === -1) return '';
  const value = process.argv[at + 1];
  return value === undefined ? '' : String(value);
}

const marker = process.env.PREFLIGHT_MARKER;
if (marker) fs.appendFileSync(marker, 'called\n');

const task = path.resolve(arg('--task'));
const missing = [];
const criteriaFile = path.join(task, 'criteria.json');
if (!fs.existsSync(criteriaFile)) {
  missing.push('criteria.json: файла нет в каталоге задания');
} else {
  let criteria = null;
  try { criteria = JSON.parse(fs.readFileSync(criteriaFile, 'utf8')); } catch { criteria = null; }
  if (!criteria) missing.push('criteria.json: файл не разбирается как JSON');
  else if (!Array.isArray(criteria.criteria) || criteria.criteria.length === 0) {
    missing.push('criteria.json: нет непустого списка criteria');
  }
}
const accept = { ok: false, missing: ['acceptance.json: нет подписи приёмщика'] };
if (missing.length > 0) {
  console.log(JSON.stringify({ task: path.basename(task), run: { ok: false, missing }, accept }, null, 2));
  process.exit(1);
}
console.log(JSON.stringify({ task: path.basename(task), run: { ok: true, missing: [] }, accept }, null, 2));
process.exit(0);
;`

/* Движок, который на флаги режима контракта отвечает кодом 2 (как 2.6.112). */
const PREFLIGHT_CODE_2 = String.raw`console.log('task-preflight: неизвестный флаг');
process.exit(2);
;`

/* Движок 2.6.112: режима контракта нет; если его всё же позовут — маркер будет. */
const PREFLIGHT_OLD = String.raw`import fs from 'node:fs';
const marker = process.env.PREFLIGHT_MARKER;
if (marker) fs.appendFileSync(marker, 'called\n');
console.log('PREFLIGHT: mustPass зелёные на базе');
process.exit(0);
;`

/* Ответ не в ожидаемой форме: JSON есть, run/accept нет. */
const PREFLIGHT_BAD_SHAPE = String.raw`console.log(JSON.stringify({ ok: true }));
process.exit(0);
;`

/** Движок проекта: <root>/docs/subagent-workflow с фикстурой префлайта. */
function writeEngine(root, { version = '2.6.115', script = PREFLIGHT_OK } = {}) {
  const engine = path.join(root, 'docs', 'subagent-workflow');
  fs.mkdirSync(path.join(engine, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(engine, 'VERSION'), version + '\n');
  fs.writeFileSync(path.join(engine, 'workflow.config.json'), JSON.stringify({ version: 1 }, null, 2) + '\n');
  if (script) fs.writeFileSync(path.join(engine, 'scripts', 'task-preflight.mjs'), script);
  return engine;
}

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

const META = () => '<!-- TASK-META\n' + JSON.stringify({
  id: '9001', version: 1, title: 'x', risk: 'medium', owner: 'заказчик',
  executor: 'subagent:worker', acceptor: 'subagent:judge', acceptorNode: 'judge',
  issuedBy: { kind: 'agent', session: 's', model: 'm' }, base: 'HEAD',
  criteria: 'criteria.json', allowedPaths: ['x'], protectedPaths: [],
}, null, 2) + '\n-->\n';

/** Проект с заданием 9001: структура, task.md и criteria.json. */
function newProject() {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0383-ws-')));
  tempDirs.push(root);
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify(GRAPH, null, 2));
  const taskDir = path.join(root, 'docs', 'tasks', '9001');
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, 'task.md'), META());
  fs.writeFileSync(path.join(taskDir, 'criteria.json'), JSON.stringify({
    task: '9001',
    criteria: [{ id: 'C1', title: 'x', command: 'node -e "0"', cwd: '.', expect: { exitCode: 0 }, tags: ['fast'], covers: ['x'], timeoutMs: 1000 }],
  }, null, 2));
  return { root, taskDir, taskPath: 'docs/tasks/9001/task.md' };
}

/** Инструмент спавна с подставной службой субагентов; активации считаются. */
function makeSpawn(root) {
  const calls = [];
  const subagents = {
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

/** Ожидающий запуск с той же подставной службой. */
function makeRunTool(root) {
  const calls = [];
  const subagents = {
    calls,
    getProvider: () => ({ name: 'spawn', capabilities: { agentOptions: true, agentPreset: true } }),
    resolveMaxDepth: () => 3,
    async startActivation(spec) {
      calls.push(spec);
      return {
        childId: 'run-1',
        result: Promise.resolve({ output: [{ type: 'text', text: 'готово' }], stopReason: 'stop' }),
        dispose: async () => {},
      };
    },
  };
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

/* ------------------------------------------------------------------ *
 * Модуль: вердикт движка, доступность и форма ответа.
 * ------------------------------------------------------------------ */

await test('валидный контракт: available, run.ok, accept.missing не мешает', () => {
  const { root, taskDir } = newProject();
  writeEngine(root);
  const result = checkTaskPreflight(root, taskDir);
  assert.equal(result.available, true, JSON.stringify(result.errors));
  assert.equal(result.code, 0);
  assert.equal(result.run.ok, true);
  assert.deepEqual(result.run.missing, []);
  assert.equal(result.accept.ok, false, 'приёмка не готова — это её дело');
  assert.ok(result.accept.missing.length > 0, 'причины приёмки возвращаются как есть');
  assert.deepEqual(result.errors, []);
});

await test('нехватка полей: run.ok ложно, причина названа по файлу', () => {
  const { root, taskDir } = newProject();
  writeEngine(root);
  fs.rmSync(path.join(taskDir, 'criteria.json'));
  const result = checkTaskPreflight(root, taskDir);
  assert.equal(result.available, true);
  assert.equal(result.code, 1, 'код 1 — отказ префлайта, а не отсутствие скрипта');
  assert.equal(result.run.ok, false);
  assert.ok(result.run.missing.some((row) => /criteria\.json/u.test(row)),
    'отказ обязан назвать файл: ' + JSON.stringify(result.run.missing));
});

await test('код 2 на флаги: available:false, run — «мнения нет», без исключения', () => {
  const { root, taskDir } = newProject();
  writeEngine(root, { script: PREFLIGHT_CODE_2 });
  let result;
  assert.doesNotThrow(() => { result = checkTaskPreflight(root, taskDir); });
  assert.equal(result.available, false);
  assert.equal(result.code, 2);
  assert.equal(result.run.ok, true, 'недоступный префлайт не отказывает контракту');
  assert.ok(result.errors.some((row) => /кодом 2/u.test(row)),
    'причина обязана назвать код 2: ' + JSON.stringify(result.errors));
});

await test('нет скрипта: available:false и названный путь', () => {
  const { root, taskDir } = newProject();
  const result = checkTaskPreflight(root, taskDir);
  assert.equal(result.available, false);
  assert.equal(result.code, null);
  assert.ok(result.errors.some((row) => /task-preflight\.mjs/u.test(row)),
    'причина обязана назвать скрипт: ' + JSON.stringify(result.errors));
});

await test('ответ не в ожидаемой форме: available:false', () => {
  const { root, taskDir } = newProject();
  writeEngine(root, { script: PREFLIGHT_BAD_SHAPE });
  const result = checkTaskPreflight(root, taskDir);
  assert.equal(result.available, false);
  assert.ok(result.errors.some((row) => /ожидаемой форме/u.test(row)),
    'причина обязана назвать форму: ' + JSON.stringify(result.errors));
});

await test('движок 2.6.112: режима контракта нет — скрипт не вызывается', () => {
  const { root, taskDir } = newProject();
  writeEngine(root, { version: '2.6.112', script: PREFLIGHT_OLD });
  const marker = path.join(tempDir('pg-0383-marker-'), 'called.txt');
  const previous = process.env.PREFLIGHT_MARKER;
  process.env.PREFLIGHT_MARKER = marker;
  let result;
  try {
    result = checkTaskPreflight(root, taskDir);
  } finally {
    if (previous === undefined) delete process.env.PREFLIGHT_MARKER;
    else process.env.PREFLIGHT_MARKER = previous;
  }
  assert.equal(result.available, false);
  assert.ok(result.errors.some((row) => /не объявляет/u.test(row)), JSON.stringify(result.errors));
  assert.equal(fs.existsSync(marker), false, 'недоступная проверка не запускает mustPass старого движка');
});

/* ------------------------------------------------------------------ *
 * Ворота запуска: спавн с заданием и без.
 * ------------------------------------------------------------------ */

await test('спавн с валидным контрактом: активация идёт, accept.missing не влияет', async () => {
  const { root, taskPath } = newProject();
  writeEngine(root);
  const { tool, calls } = makeSpawn(root);
  const value = await tool.execute({ node: 'worker', prompt: 'x', root, task: taskPath }, EXEC());
  assert.equal(value.kind, 'activation');
  assert.equal(value.childId, 'child-1');
  assert.equal(calls.length, 1, 'startActivation вызван ровно один раз');
});

await test('спавн при нехватке: отказ task-preflight до старта, причины перечислены', async () => {
  const { root, taskDir, taskPath } = newProject();
  writeEngine(root);
  fs.rmSync(path.join(taskDir, 'criteria.json'));
  const { tool, calls } = makeSpawn(root);
  let error = null;
  try {
    await tool.execute({ node: 'worker', prompt: 'x', root, task: taskPath }, EXEC());
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'запуск при нехватке обязан быть отклонён');
  assert.equal(error.code, 'task-preflight');
  assert.equal(calls.length, 0, 'startActivation не вызывается');
  assert.match(error.message, /criteria\.json/u, 'отказ называет файл: ' + error.message);
  assert.match(error.message, /Правьте контракт задания/u);
  assert.match(error.message, /accept/u, 'отказ отличает причины запуска от причин приёмки');
});

await test('спавн при код 2: запуск идёт, факт «недоступен» — один раз в журнале', async () => {
  const { root, taskPath } = newProject();
  writeEngine(root, { script: PREFLIGHT_CODE_2 });
  const { tool, runtime, calls } = makeSpawn(root);
  const value = await tool.execute({ node: 'worker', prompt: 'x', root, task: taskPath }, EXEC());
  assert.equal(value.kind, 'activation');
  assert.equal(calls.length, 1);
  await settle();
  const rows = listRuns(runtime, root).filter((row) => row.node === 'worker');
  assert.equal(rows.length, 1, 'прогон один: ' + JSON.stringify(rows.map((row) => row.state)));
  assert.ok(rows[0].preflight, 'факт «недоступен» записан в журнал прогона');
  assert.match(String(rows[0].preflight), /недоступен/u);
  assert.match(String(rows[0].preflight), /кодом 2/u);
  assert.equal(rows[0].state, 'done');
});

await test('спавн на движке 2.6.112: молчаливая уступка, запуск идёт, скрипт не зовут', async () => {
  const { root, taskPath } = newProject();
  writeEngine(root, { version: '2.6.112', script: PREFLIGHT_OLD });
  const marker = path.join(tempDir('pg-0383-marker-'), 'called.txt');
  const previous = process.env.PREFLIGHT_MARKER;
  process.env.PREFLIGHT_MARKER = marker;
  try {
    const { tool, runtime, calls } = makeSpawn(root);
    const value = await tool.execute({ node: 'worker', prompt: 'x', root, task: taskPath }, EXEC());
    assert.equal(value.kind, 'activation');
    assert.equal(calls.length, 1);
    assert.equal(fs.existsSync(marker), false, 'старый движок не вызывается вовсе');
    await settle();
    const rows = listRuns(runtime, root).filter((row) => row.node === 'worker');
    assert.equal(rows.length, 1);
    assert.ok(rows[0].preflight, 'факт недоступности записан один раз');
    assert.match(String(rows[0].preflight), /не объявляет/u);
  } finally {
    if (previous === undefined) delete process.env.PREFLIGHT_MARKER;
    else process.env.PREFLIGHT_MARKER = previous;
  }
});

await test('спавн без задания: префлайт не вызывается', async () => {
  const { root } = newProject();
  writeEngine(root);
  const marker = path.join(tempDir('pg-0383-marker-'), 'called.txt');
  const previous = process.env.PREFLIGHT_MARKER;
  process.env.PREFLIGHT_MARKER = marker;
  try {
    const { tool, calls } = makeSpawn(root);
    const value = await tool.execute({ node: 'worker', prompt: 'x', root }, EXEC());
    assert.equal(value.kind, 'activation');
    assert.equal(calls.length, 1);
    assert.equal(fs.existsSync(marker), false, 'без задания префлайт не спрашивается');
  } finally {
    if (previous === undefined) delete process.env.PREFLIGHT_MARKER;
    else process.env.PREFLIGHT_MARKER = previous;
  }
});

await test('ожидающий запуск при нехватке: тот же отказ task-preflight', async () => {
  const { root, taskDir, taskPath } = newProject();
  writeEngine(root);
  fs.rmSync(path.join(taskDir, 'criteria.json'));
  const { tool, calls } = makeRunTool(root);
  let error = null;
  try {
    await tool.execute({ node: 'worker', prompt: 'x', root, task: taskPath }, EXEC());
  } catch (caught) {
    error = caught;
  }
  assert.ok(error, 'run обязан отказать до старта');
  assert.equal(error.code, 'task-preflight');
  assert.equal(calls.length, 0);
});

for (const dir of tempDirs) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp cleanup is best effort */ }
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('CONTRACT PREFLIGHT TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
