/**
 * 0756: плановый прогон получает отчёт из text-блоков ответа.
 *
 * DSH 0.3.0 AssistantOutputFold отдаёт content последнего assistant-сообщения
 * целиком, включая content-блоки type=reasoning. Планировщик склеивал все части
 * settled.output с .text, и длинные рассуждения перед отчётом валили запуск
 * «в ответе нет отчёта — только рассуждения». Здесь проверяется проводка watch:
 * reasoning исключается, остальные части с .text и строковый settled — как раньше.
 * Служба субагентов и часы подставные: DSH, таймер и живой провайдер не нужны.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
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
const SECTIONS = ['## Итог дня', '## Риски', '## Что делать дальше', '## Чего не хватило'];
/* Длиннее 300 знаков: такой преамбулы недостаточно для salvageReportBody. */
const REASONING = 'REASONING-ONLY-MARKER: '
  + 'Wait — let me check the day before writing the report. '.repeat(80);

function makeProject(graph) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-scheduler-reasoning-'));
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify(graph, null, 2));
  return dir;
}

function makeRuntime(dir) {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-scheduler-reasoning-runs-'));
  return createGraphRuntime({ roots: [dir], runsDir });
}

function scheduledGraph(overrides = {}) {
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
        ...overrides,
      },
    ],
    edges: [{ from: 'critic', to: 'coordinator', kind: 'report' }],
  };
}

function makeSubagents(options = {}) {
  const calls = [];
  return {
    calls,
    getProvider(name) {
      return options.provider || { name, capabilities: { agentOptions: true } };
    },
    resolveMaxDepth(configured) {
      return configured === undefined ? 1 : configured;
    },
    async startActivation(spec) {
      calls.push(spec);
      return options.onStart(spec, calls);
    },
  };
}

function makeScheduler(runtime, subagents, extra = {}) {
  return createScheduler({
    runtime,
    getSubagents: () => subagents,
    getParent: () => ({ id: 'parent-1' }),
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

function activationOutput(childId, output, stopReason = 'stop') {
  return {
    childId,
    result: Promise.resolve({ output, stopReason }),
    dispose: async () => {},
  };
}

function activationString(childId, text) {
  return {
    childId,
    result: Promise.resolve(text),
    dispose: async () => {},
  };
}

async function waitFor(check, timeoutMs = 5000) {
  const started = Date.now();
  for (;;) {
    const value = check();
    if (value) return value;
    if (Date.now() - started > timeoutMs) throw new Error('условие не наступило за ' + timeoutMs + ' мс');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Первый ошибочный прогон не должен нести reasoning даже в отрывке сообщения. */
function assertsCleanError(run) {
  assert.match(String(run.message || ''), /без отчёта/u, 'ошибка — прежняя: отчёта нет');
  assert.equal(/REASONING-ONLY-MARKER/u.test(String(run.message || '')), false,
    'reasoning попал в запись ошибки: ' + run.message);
  assert.ok(!run.report, 'отчёт не записан');
  assert.ok(!run.delivered, 'письмо не отправлено');
}

await test('0756: reasoning + text — окно done, reasoning не попал в файл и письмо', async () => {
  const dir = makeProject(scheduledGraph());
  const runtime = makeRuntime(dir);
  const subagents = makeSubagents({
    onStart(spec) {
      if (!String((spec && spec.label) || '').startsWith('критик:')) {
        return activationOutput('delivery-1', []);
      }
      return activationOutput('attempt-1', [
        { type: 'reasoning', text: REASONING },
        { type: 'text', text: REPORT_BODY },
      ]);
    },
  });
  const scheduler = makeScheduler(runtime, subagents);

  await scheduler.tick(at(FIRST));
  await scheduler.tick(at(WINDOW));
  const runs = await waitFor(() => {
    const list = scheduleRuns(runtime, dir);
    return list.some((run) => run.state === 'done') ? list : null;
  });
  const done = runs.find((run) => run.state === 'done');
  assert.equal(done.attempt, 1, 'первая попытка закрыла окно');
  assert.equal(done.report, 'docs/critic/2026-11-06.md');
  assert.ok(done.delivered, 'письмо записано');
  assert.deepEqual(done.awake, ['coordinator'], 'адресат поднят');
  assert.equal(criticCalls(subagents).length, 1, 'успешный прогон не повторяется');
  assert.ok(!runs.some((run) => run.state === 'error'), 'ошибок нет');

  const file = fs.readFileSync(path.join(dir, 'docs', 'critic', '2026-11-06.md'), 'utf8');
  assert.equal(file, REPORT_BODY + '\n', 'файл — ровно отчёт, без reasoning');
  for (const section of SECTIONS) assert.ok(file.includes(section), 'в файле нет раздела ' + section);

  const letter = fs.readFileSync(path.join(path.dirname(dir), 'coordination', done.delivered), 'utf8');
  for (const section of SECTIONS) assert.ok(letter.includes(section), 'в письме нет раздела ' + section);
  assert.ok(letter.includes(REPORT_BODY), 'письмо несёт отчёт целиком');
  assert.equal(letter.includes('REASONING-ONLY-MARKER'), false, 'reasoning попал в письмо');
});

await test('0756: только reasoning — по-прежнему error, отчёта и письма нет', async () => {
  const dir = makeProject(scheduledGraph());
  const runtime = makeRuntime(dir);
  const subagents = makeSubagents({
    onStart(spec) {
      if (!String((spec && spec.label) || '').startsWith('критик:')) {
        return activationOutput('delivery-1', []);
      }
      return activationOutput('reasoning-' + criticCalls(subagents).length, [
        { type: 'reasoning', text: REASONING },
      ]);
    },
  });
  const scheduler = makeScheduler(runtime, subagents);

  await scheduler.tick(at(FIRST));
  await scheduler.tick(at(WINDOW));
  const runs = await waitFor(() => {
    const list = scheduleRuns(runtime, dir);
    return list.length >= 2 && list.every((run) => run.state === 'error') ? list : null;
  });
  assert.equal(runs.length, 2, 'ретрай не изменился: две попытки и ни одной третьей');
  assert.equal(criticCalls(subagents).length, 2, 'потолок попыток соблюдён');
  assert.deepEqual(runs.map((run) => run.attempt).sort(), [1, 2], 'обе попытки названы номером');
  runs.forEach(assertsCleanError);
  assert.equal(fs.existsSync(path.join(dir, 'docs', 'critic', '2026-11-06.md')), false,
    'файл отчёта не появился');
  assert.deepEqual(await scheduler.tick(at('2026-11-06T09:02:00+03:00')), []);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(criticCalls(subagents).length, 2, 'догона и третьей попытки нет');
});

await test('0756: обычный text-блок — done, как раньше', async () => {
  const dir = makeProject(scheduledGraph());
  const runtime = makeRuntime(dir);
  const subagents = makeSubagents({
    onStart(spec) {
      if (!String((spec && spec.label) || '').startsWith('критик:')) {
        return activationOutput('delivery-1', []);
      }
      return activationOutput('attempt-1', [{ type: 'text', text: REPORT_BODY }]);
    },
  });
  const scheduler = makeScheduler(runtime, subagents);

  await scheduler.tick(at(FIRST));
  await scheduler.tick(at(WINDOW));
  const runs = await waitFor(() => {
    const list = scheduleRuns(runtime, dir);
    return list.some((run) => run.state === 'done') ? list : null;
  });
  const done = runs.find((run) => run.state === 'done');
  assert.equal(done.report, 'docs/critic/2026-11-06.md');
  assert.ok(done.delivered, 'письмо записано');
  assert.equal(criticCalls(subagents).length, 1);
  assert.equal(fs.readFileSync(path.join(dir, 'docs', 'critic', '2026-11-06.md'), 'utf8'),
    REPORT_BODY + '\n', 'файл — ровно отчёт');
});

for (const variant of [
  { name: 'строковый settled', make: (childId) => activationString(childId, REPORT_BODY) },
  { name: 'часть с .text без type', make: (childId) => activationOutput(childId, [{ text: REPORT_BODY }]) },
]) {
  await test('0756: ' + variant.name + ' — обрабатывается как раньше, done', async () => {
    const dir = makeProject(scheduledGraph());
    const runtime = makeRuntime(dir);
    const subagents = makeSubagents({
      onStart(spec) {
        if (!String((spec && spec.label) || '').startsWith('критик:')) {
          return activationOutput('delivery-1', []);
        }
        return variant.make('attempt-1');
      },
    });
    const scheduler = makeScheduler(runtime, subagents);

    await scheduler.tick(at(FIRST));
    await scheduler.tick(at(WINDOW));
    const runs = await waitFor(() => {
      const list = scheduleRuns(runtime, dir);
      return list.some((run) => run.state === 'done') ? list : null;
    });
    const done = runs.find((run) => run.state === 'done');
    assert.equal(done.report, 'docs/critic/2026-11-06.md');
    assert.ok(done.delivered, 'письмо записано');
    assert.equal(fs.readFileSync(path.join(dir, 'docs', 'critic', '2026-11-06.md'), 'utf8'),
      REPORT_BODY + '\n', 'файл — ровно отчёт');
  });
}

await test('0756: reasoning-only на первой попытке — повтор на запасной, затем done', async () => {
  const dir = makeProject(scheduledGraph());
  const runtime = makeRuntime(dir);
  const subagents = makeSubagents({
    onStart(spec) {
      if (!String((spec && spec.label) || '').startsWith('критик:')) {
        return activationOutput('delivery-1', []);
      }
      if (criticCalls(subagents).length === 1) {
        return activationOutput('attempt-1', [{ type: 'reasoning', text: REASONING }]);
      }
      return activationOutput('attempt-2', [
        { type: 'reasoning', text: REASONING },
        { type: 'text', text: REPORT_BODY },
      ]);
    },
  });
  const scheduler = makeScheduler(runtime, subagents);

  await scheduler.tick(at(FIRST));
  await scheduler.tick(at(WINDOW));
  const runs = await waitFor(() => {
    const list = scheduleRuns(runtime, dir);
    return list.some((run) => run.state === 'done') ? list : null;
  });
  const failed = runs.find((run) => run.state === 'error');
  const done = runs.find((run) => run.state === 'done');
  assert.ok(failed && done, 'в журнале и падение, и успех');
  assertsCleanError(failed);
  assert.equal(failed.attempt, 1);
  assert.equal(failed.model, 'deepseek-v4.1-flash', 'первая попытка — модель узла');
  assert.equal(done.attempt, 2);
  assert.equal(done.model, 'glm-5.3-flash', 'повтор — на запасной модели');
  assert.equal(done.report, 'docs/critic/2026-11-06.md');
  assert.ok(done.delivered, 'письмо записано');
  assert.equal(criticCalls(subagents).length, 2, 'ровно две попытки');
  assert.equal(fs.readFileSync(path.join(dir, 'docs', 'critic', '2026-11-06.md'), 'utf8'),
    REPORT_BODY + '\n', 'файл — ровно отчёт, reasoning не попал');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('SCHEDULER REASONING FILTER ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('SCHEDULER REASONING FILTER OK: ' + passed + '/' + passed);
