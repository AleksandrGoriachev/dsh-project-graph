/*
 * Задание 0404. Ожидание узла по childId: состояние, хвост и три исхода.
 *
 * Проверяется контракт ожидания: { childId, state: running|finished|unknown,
 * waitedMs, exitCode?, tail? }. state обязателен, running и unknown не
 * смешиваются: unknown — записи прогона нет вовсе, и ожидания не было; running —
 * запись есть и за waitMs не закрылась; finished — прогон закрыт, done даёт
 * exitCode 0, error — 1, tail — последние до 800 символов текста записи.
 *
 * Часы, пауза и чтение записей подменяются: тест не спит по-настоящему и не
 * зависит от стора, кроме одной сквозной проверки через createGraphRuntime.
 * Инструмент регистрируется registerRunTool на заглушке ctx.tools: lib/index.js
 * заданием не меняется.
 *
 * Запуск: node test/child-wait.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { ChildWait, createWaitTool, WAIT_TOOL_NAME } from '../lib/spawn/ChildWait.js';
import { registerRunTool } from '../lib/spawn.js';
import { noteRun } from '../lib/runs.js';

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
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

/** Часы и пауза одной парой: waitedMs считается по подменённым часам. */
function fakeTime(start = 1000) {
  let now = start;
  const sleep = async (ms) => { now += ms; };
  return { clock: () => now, sleep, advance: (ms) => { now += ms; } };
}

/** Чтение записей: счётчик вызовов — доказательство, что ожидания не было. */
function stubList(records) {
  const calls = { count: 0 };
  const list = () => { calls.count += 1; return records; };
  return { list, calls };
}

/* ------------------------------------------------------------------ *
 * Три состояния.
 * ------------------------------------------------------------------ */

await test('unknown: пустой список — state unknown, ожидание 0, паузы нет', async () => {
  const { list, calls } = stubList([]);
  const time = fakeTime();
  let sleeps = 0;
  const result = await ChildWait.wait({
    runtime: {}, root: '/r', childId: 'child-none', waitMs: 60000, pollMs: 10,
    list, sleep: async (ms) => { sleeps += 1; await time.sleep(ms); }, clock: time.clock,
  });
  assert.equal(result.state, 'unknown', 'пустая история — не running');
  assert.equal(result.waitedMs, 0, 'unknown не ждёт');
  assert.equal(sleeps, 0, 'пауза для unknown не зовётся');
  assert.equal(calls.count, 1, 'список прочитан один раз');
  assert.ok(!('exitCode' in result), 'у unknown нет exitCode');
});

await test('running: запись не меняется — state running и waitedMs не меньше заданного', async () => {
  const { list } = stubList([{ childId: 'child-live', state: 'running' }]);
  const time = fakeTime();
  let sleeps = 0;
  const result = await ChildWait.wait({
    runtime: {}, root: '/r', childId: 'child-live', waitMs: 200, pollMs: 50,
    list, sleep: async (ms) => { sleeps += 1; await time.sleep(ms); }, clock: time.clock,
  });
  assert.equal(result.state, 'running', 'running не выдумывает finished');
  assert.ok(result.waitedMs >= 200, 'ждали не меньше waitMs: ' + result.waitedMs);
  assert.ok(sleeps >= 1, 'опрос был');
  assert.ok(!('exitCode' in result), 'у running нет exitCode');
  assert.ok(!('tail' in result), 'у running нет хвоста закрытия');
});

await test('finished done: запись закрывается во время ожидания — exitCode 0 и хвост', async () => {
  const record = { childId: 'child-1', state: 'running' };
  let polls = 0;
  const time = fakeTime();
  const result = await ChildWait.wait({
    runtime: {}, root: '/r', childId: 'child-1', waitMs: 1000, pollMs: 100,
    list: () => [record],
    sleep: async (ms) => {
      await time.sleep(ms);
      polls += 1;
      if (polls === 2) {
        record.state = 'done';
        record.message = 'сделано: отчёт готов';
      }
    },
    clock: time.clock,
  });
  assert.equal(result.state, 'finished', 'закрытая запись — finished');
  assert.equal(result.exitCode, 0, 'done — код 0');
  assert.match(String(result.tail), /отчёт готов/u, 'хвост несёт текст записи');
  assert.equal(result.waitedMs, 200, 'waitedMs — фактическое ожидание');
});

await test('finished error: запись error — exitCode 1 и хвост ошибки', async () => {
  const time = fakeTime();
  const result = await ChildWait.wait({
    runtime: {}, root: '/r', childId: 'child-e',
    list: () => [{ childId: 'child-e', state: 'error', message: 'агент упал: таймаут' }],
    sleep: time.sleep, clock: time.clock, waitMs: 0,
  });
  assert.equal(result.state, 'finished');
  assert.equal(result.exitCode, 1, 'error — код 1');
  assert.match(String(result.tail), /агент упал/u);
  assert.equal(result.waitedMs, 0, 'закрытая запись не ждёт');
});

/* ------------------------------------------------------------------ *
 * Хвост и waitMs.
 * ------------------------------------------------------------------ */

await test('tail: последние 800 символов, пустой текст не бросает', async () => {
  const long = 'начало ' + 'x'.repeat(1000) + ' КОНЕЦ';
  const result = await ChildWait.wait({
    runtime: {}, root: '/r', childId: 'child-long', waitMs: 0,
    list: () => [{ childId: 'child-long', state: 'error', error: long }],
  });
  assert.equal(String(result.tail).length, 800, 'хвост обрезан до 800 символов');
  assert.ok(String(result.tail).endsWith('КОНЕЦ'), 'берутся последние символы');
  assert.equal(String(result.tail), long.slice(long.length - 800));

  const empty = await ChildWait.wait({
    runtime: {}, root: '/r', childId: 'child-empty', waitMs: 0,
    list: () => [{ childId: 'child-empty', state: 'done' }],
  });
  assert.equal(empty.state, 'finished');
  assert.equal(empty.exitCode, 0);
  assert.ok(!('tail' in empty), 'пустой текст — хвоста нет, а не исключение');
});

await test('waitMs: умолчание 30000, 0..60000, мусор — умолчание', () => {
  assert.equal(ChildWait.waitMsOf(undefined), 30000, 'нет значения — умолчание');
  assert.equal(ChildWait.waitMsOf(null), 30000, 'null — не числом');
  assert.equal(ChildWait.waitMsOf('мусор'), 30000, 'нечисловая строка — умолчание');
  assert.equal(ChildWait.waitMsOf(NaN), 30000, 'NaN — умолчание');
  assert.equal(ChildWait.waitMsOf(-1), 30000, 'отрицательное — умолчание');
  assert.equal(ChildWait.waitMsOf(0), 0, 'ноль — законное ожидание');
  assert.equal(ChildWait.waitMsOf(45000), 45000, 'в пределах нормы — как есть');
  assert.equal(ChildWait.waitMsOf(60000), 60000, 'потолок');
  assert.equal(ChildWait.waitMsOf(999999), 60000, 'большее обрезается до потолка');
  assert.equal(ChildWait.waitMsOf('12000'), 12000, 'числовая строка — число');
});

await test('waitMs: потолок 60000 соблюдён и в ожидании, а не только в числе', async () => {
  const time = fakeTime();
  let sleeps = 0;
  const result = await ChildWait.wait({
    runtime: {}, root: '/r', childId: 'child-cap', waitMs: 999999, pollMs: 250,
    list: () => [{ childId: 'child-cap', state: 'running' }],
    sleep: async (ms) => { sleeps += 1; await time.sleep(ms); },
    clock: time.clock,
  });
  assert.equal(result.state, 'running');
  assert.equal(result.waitedMs, 60000, 'ждали ровно потолок, не больше');
  assert.ok(sleeps <= 60000 / 250 + 2, 'опросов не больше, чем нужно');
});

/* ------------------------------------------------------------------ *
 * Определение инструмента и регистрация пары.
 * ------------------------------------------------------------------ */

await test('инструмент: имя, обязательный childId, три значения state, подсказка', () => {
  const tool = createWaitTool({ runtime: {}, config: {} });
  assert.equal(tool.name, 'project_graph_wait');
  assert.equal(tool.name, WAIT_TOOL_NAME);
  assert.deepEqual(tool.parameters.required, ['childId'], 'childId обязателен');
  assert.deepEqual(
    tool.output.schema.properties.state.enum,
    ['running', 'finished', 'unknown'],
    'три различаемых состояния',
  );
  assert.deepEqual(tool.output.schema.required, ['childId', 'state', 'waitedMs']);
  assert.match(tool.description, /project_graph_spawn/u, 'подсказка называет запуск без ожидания');
  assert.match(tool.description, /не больше двух раз/u, 'подсказка ограничивает повтор ожидания');
  assert.equal(tool.isConcurrencySafe(), true);

  const finished = tool.output.render({}, { childId: 'c1', state: 'finished', waitedMs: 5, exitCode: 0, tail: 'итог' });
  assert.match(finished[0].text, /finished|завершён/u, 'рендер называет состояние');
  assert.match(finished[0].text, /5 мс/u, 'рендер называет ожидание');
  assert.match(finished[0].text, /итог/u, 'рендер называет хвост');
  const unknown = tool.output.render({}, { childId: 'c2', state: 'unknown', waitedMs: 0 });
  assert.match(unknown[0].text, /unknown/u);
});

await test('registerRunTool: заглушка ctx.tools получает оба инструмента', () => {
  const registered = [];
  const ctx = {
    tools: { register(definition) { registered.push(definition); return definition; } },
  };
  const runtime = { roots: [], runs: new Map() };
  const returned = registerRunTool(ctx, runtime, {});
  assert.equal(registered.length, 2, 'зарегистрированы два инструмента');
  const names = registered.map((definition) => definition.name).sort();
  assert.deepEqual(names, ['project_graph_run', 'project_graph_wait']);
  assert.equal(returned.name, 'project_graph_run', 'прежний ответ сохранён');
});

/* ------------------------------------------------------------------ *
 * Сквозная проверка: стор прогонов и инструмент через runtime.
 * ------------------------------------------------------------------ */

await test('инструмент на сторе: running без ожидания, done с хвостом, unknown', async () => {
  const root = tempDir('pg-0404-ws-');
  const runtime = createGraphRuntime(
    { roots: [root], runsDir: path.join(root, 'runs') },
    { getLlm: () => null },
  );
  noteRun(runtime, { root, node: 'worker', state: 'running', since: 1000, childId: 'child-live' });
  noteRun(runtime, {
    root,
    node: 'worker',
    state: 'done',
    since: 1001,
    childId: 'child-done',
    message: 'готово: задача закрыта',
  });
  const tool = createWaitTool({ runtime, config: {} });

  const running = await tool.execute({ root, childId: 'child-live', waitMs: 0 }, {});
  assert.equal(running.state, 'running', 'живая запись — running');
  /* Часы настоящие: между вызовами может пройти миллисекунда — важно, что не ждали. */
  assert.ok(running.waitedMs < 50, 'waitMs 0 — не ждали: ' + running.waitedMs);

  const done = await tool.execute({ childId: 'child-done', waitMs: 0 }, {});
  assert.equal(done.state, 'finished', 'корень один — root необязателен');
  assert.equal(done.exitCode, 0);
  assert.match(String(done.tail), /задача закрыта/u);

  const missing = await tool.execute({ root, childId: 'child-none', waitMs: 0 }, {});
  assert.equal(missing.state, 'unknown');
  assert.equal(missing.waitedMs, 0);

  await assert.rejects(
    () => tool.execute({ root, childId: '', waitMs: 0 }, {}),
    (error) => error && error.code === 'child-id-required',
    'пустой childId — отказ',
  );
  await assert.rejects(
    () => tool.execute({ root: tempDir('pg-0404-other-'), childId: 'child-done', waitMs: 0 }, {}),
    (error) => error && error.code === 'root-not-allowed',
    'чужой корень — отказ',
  );
});

/* ------------------------------------------------------------------ *
 * Итог: временные каталоги убираются, отчёт печатается один раз.
 * ------------------------------------------------------------------ */

for (const dir of tempDirs) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* очистка — best effort */ }
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('CHILD WAIT TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
