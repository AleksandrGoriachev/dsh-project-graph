/**
 * 0434: родитель в spec, а не только в request.
 *
 * Хост (startActivation) читает родителя как `spec.parent.id`: без spec.parent
 * чтение `.id` бросает TypeError, и с 17.11 каждый ночной прогон падал за 91–1399 мс
 * («Cannot read properties of undefined (reading 'id')»). Планировщик клал родителя
 * только в request, сторож обмена — тоже.
 *
 * Поддельная служба здесь ведёт себя как хост: без spec.parent она БРОСАЕТ ровно
 * этот TypeError. Поэтому набор доказывает форму вызова, а не доверяет ей на слово,
 * а контрольный случай строит прежнюю форму у самой службы (флаг legacySpec) —
 * продукт для доказательства не правится.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createExchangeWatcher } from '../lib/exchange-watch.js';
import { listRuns } from '../lib/runs.js';
import { createScheduler } from '../lib/scheduler.js';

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

const TYPE_ERROR_TEXT = "Cannot read properties of undefined (reading 'id')";
const at = (value) => new Date(value);
const FIRST = '2026-11-06T08:00:00+03:00';
const WINDOW = '2026-11-06T09:00:10+03:00';
const REPORT_BODY = [
  '## Итог дня',
  'узлы работали, критик собрал спеку дня',
  '',
  '## Риски',
  '- нет',
  '',
  '## Что делать дальше',
  '- держать расписание',
  '',
  '## Чего не хватило',
  '- нет',
].join('\n');

function activation(childId, text) {
  return {
    childId,
    result: Promise.resolve({ output: text ? [{ type: 'text', text }] : [], stopReason: 'stop' }),
    dispose: async () => {},
  };
}

/**
 * Служба субагентов, которая ведёт себя как хост: родителя читает из spec.parent.
 * legacySpec моделирует ПРЕЖНЮЮ форму вызова (родитель только внутри request):
 * служба получает собранный продуктом spec и убирает из него верхнее поле.
 */
function strictHost(options = {}) {
  const calls = [];
  return {
    calls,
    getProvider(name) {
      return { name, capabilities: { agentOptions: true } };
    },
    resolveMaxDepth(configured) {
      return configured === undefined ? 1 : configured;
    },
    async startActivation(spec) {
      const received = options.legacySpec ? { ...spec, parent: undefined } : spec;
      calls.push(received);
      if (!received || received.parent === undefined) throw new TypeError(TYPE_ERROR_TEXT);
      return activation(options.childId || ('child-' + calls.length), options.text);
    },
  };
}

function makeProject(graph) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-scheduler-0434-'));
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify(graph, null, 2));
  return dir;
}

function makeRuntime(dir) {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-scheduler-0434-runs-'));
  return createGraphRuntime({ roots: [dir], runsDir });
}

function scheduledGraph() {
  return {
    version: 1,
    models: { work: { provider: 'opencode', model: 'deepseek-v4.1-flash' } },
    nodes: [
      { id: 'coordinator', role: 'координатор', model: 'work' },
      {
        id: 'critic',
        role: 'критик',
        model: 'work',
        brief: 'разбирает итоги дня',
        schedule: { at: '09:00', timeZone: 'Europe/Moscow' },
      },
    ],
    edges: [{ from: 'critic', to: 'coordinator', kind: 'report' }],
  };
}

/** Живая сессия координатора: доставка идёт в неё, а не новым запуском. */
function liveAgent(dir) {
  return {
    id: 's-coordinator',
    sessionId: 's-coordinator',
    cwd: dir,
    label: 'координатор: coordinator',
    sendMessage: async () => {},
  };
}

function makeScheduler(runtime, subagents, parent, extra = {}) {
  return createScheduler({
    runtime,
    getSubagents: () => subagents,
    getParent: () => parent,
    now: () => at(FIRST),
    ...extra,
  });
}

function scheduleRuns(runtime, dir) {
  return listRuns(runtime, dir).filter((run) => run && run.node === 'critic' && run.kind === 'schedule');
}

function criticCalls(subagents) {
  return subagents.calls.filter((call) => String((call && call.label) || '').startsWith('критик:'));
}

async function waitFor(check, timeoutMs = 3000) {
  const started = Date.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error('условие не наступило за ' + timeoutMs + ' мс');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/* ---------- планировщик ---------- */

await test('0434 планировщик: плановый прогон доходит до активации, spec.parent — живой родитель', async () => {
  const dir = makeProject(scheduledGraph());
  const runtime = makeRuntime(dir);
  const parent = { id: 'parent-live', cwd: dir };
  const host = strictHost({ text: REPORT_BODY });
  /* Живая сессия координатора: успех прогона не зависит от второго запуска. */
  const scheduler = makeScheduler(runtime, host, parent, { getAgents: () => ({ roots: () => [liveAgent(dir)] }) });

  await scheduler.tick(at(FIRST));
  await scheduler.tick(at(WINDOW));
  const runs = await waitFor(() => {
    const list = scheduleRuns(runtime, dir);
    return list.some((run) => run.childId || run.state === 'error') ? list : null;
  });
  const run = runs.find((row) => row.childId || row.state === 'error');
  assert.notEqual(run.state, 'error', 'прогон не упал: ' + String(run.message || ''));
  assert.ok(['running', 'done'].includes(run.state), 'состояние после активации: ' + run.state);

  const call = criticCalls(host)[0];
  assert.ok(call, 'активация критика была: ' + JSON.stringify(host.calls.map((item) => item.label)));
  assert.equal(call.parent, parent, 'spec.parent — тот же живой родитель');
  assert.equal(call.parent, parent, 'старый путь request.parent сохранён');
  assert.equal(run.childId, 'child-1', 'childId активации записан в прогон');
});

await test('0434 контроль: без parent в spec тот же прогон падает с причиной про родителя', async () => {
  const dir = makeProject(scheduledGraph());
  const runtime = makeRuntime(dir);
  const parent = { id: 'parent-live', cwd: dir };
  /* Прежняя форма вызова: родитель остаётся только внутри request. */
  const host = strictHost({ legacySpec: true, text: REPORT_BODY });
  const scheduler = makeScheduler(runtime, host, parent, { getAgents: () => ({ roots: () => [liveAgent(dir)] }) });

  await scheduler.tick(at(FIRST));
  await scheduler.tick(at(WINDOW));
  const runs = await waitFor(() => {
    const list = scheduleRuns(runtime, dir);
    return list.some((run) => run.state === 'error') ? list : null;
  });
  const failed = runs.find((row) => row.state === 'error');
  assert.ok(!failed.childId, 'активации не было');
  assert.match(String(failed.message), /хост не получил родителя: spec\.parent не передан/u,
    'причина названа человеку: ' + failed.message);
  assert.match(String(failed.message), /reading 'id'/u, 'исходный текст TypeError сохранён: ' + failed.message);
  const call = criticCalls(host)[0];
  assert.ok(call, 'служба была вызвана');
  assert.equal(call.parent, undefined, 'в spec родителя не было — это и есть ловимая форма');
  assert.equal('request' in call, false, 'вложенного request в спеке нет: дефект был только в пропавшем parent');
});

/* ---------- сторож обмена ---------- */

const LETTER_HEAD = (from, to, date) => 'From: ' + from + '\nTo: ' + to + '\nDate: ' + date
  + '\nThread: critic-report\nStatus: request\n\n';

/** Два воркспейса и общий ящик уровнем выше — как на хосте. */
function exchangeHost() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-watch-0434-'));
  const structure = path.join(parent, 'dsh-project-graph');
  const workflow = path.join(parent, 'default-workspace');
  fs.mkdirSync(structure, { recursive: true });
  fs.mkdirSync(workflow, { recursive: true });
  const box = path.join(parent, 'coordination');
  const thread = path.join(box, 'threads', 'critic-report');
  fs.mkdirSync(thread, { recursive: true });
  fs.writeFileSync(path.join(box, 'README.md'), [
    '# Канал',
    '',
    '| Сторона | Пространство | Что делает |',
    '| --- | --- | --- |',
    '| `workflow` | `' + workflow.replace(/\\/gu, '/') + '` | спека |',
    '| `structure` | `' + structure.replace(/\\/gu, '/') + '` | панель |',
    '',
  ].join('\n'));
  return { parent, structure, workflow, box, thread };
}

await test('0434 сторож обмена: активация собирается с parent верхним полем', async () => {
  const box = exchangeHost();
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-watch-0434-runs-'));
  const runtime = { allowedRoots: () => [box.structure, box.workflow], exchange: [], participants: {}, me: null, runs: new Map(), runsDir };
  const parent = { id: 'parent-live', cwd: box.structure };
  const host = strictHost({ childId: 'child-9' });
  /* Хост пишет фактический рабочий каталог сессии в свой кэш — берём оттуда. */
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-cache-0434-'));
  fs.writeFileSync(path.join(cache, 'child-9.json'), JSON.stringify({
    record: { rows: { workingDirectory: { val: { path: box.workflow } } } },
  }));
  const watcher = createExchangeWatcher({
    runtime,
    config: { wakeSpawn: true },
    sessionCacheDir: cache,
    getAgents: () => ({ list: () => [] }),
    getParent: () => parent,
    getSubagents: () => host,
    activityOf: () => new Map(),
  });
  fs.writeFileSync(path.join(box.thread, 'to-workflow.md'),
    LETTER_HEAD('structure', 'workflow', '2026-11-01T13:31+03:00'));
  const delivered = await watcher.tick();
  assert.equal(delivered.length, 1, 'письмо вручено одним пробуждением');

  assert.equal(host.calls.length, 1, 'адресат поднят один раз');
  assert.equal(host.calls[0].parent, parent, 'parent верхним полем рядом с request');
  assert.equal(host.calls[0].parent, parent, 'старый путь request.parent сохранён');
  assert.match(String(host.calls[0].label), /^exchange:/u, 'это запуск сторожа');

  const runs = [...runtime.runs.values()];
  assert.equal(runs[0].state, 'done', 'прогон сторожа закрыт');
  assert.equal(runs[0].wake.reason, 'spawn', 'адресат поднят запуском');
  assert.equal(runs[0].wake.target, 'child-9', 'childId активации в записи');
});

/* ---------- итог ---------- */

if (failures.length > 0) {
  console.error('ПРОВАЛЕНО: ' + failures.length + ' из ' + (passed + failures.length));
  for (const failure of failures) console.error('  ✗ ' + failure.name + '\n    ' + (failure.error && failure.error.stack || failure.error));
  process.exit(1);
}
console.log('0434 scheduler-parent-spec: ' + passed + ' проверок — ок');
