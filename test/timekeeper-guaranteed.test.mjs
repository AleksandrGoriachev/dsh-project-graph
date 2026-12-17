/**
 * 0407: уведомление таймкипера не зависит от очереди обмена.
 *
 * Смысл проверки — не форма письма, а факт: второй и обязательный канал теперь
 * собственный лог таймкипера (`<хранилище>/timekeeper-log.jsonl`), а не письмо
 * в ящик обмена. Живая сессия координатора остаётся первым каналом показа:
 * успех — запись лога с deliveredVia 'session'; отказ или отсутствие сессии —
 * запись с deliveredVia 'journal' и причиной. Письма в ящик обмена больше нет,
 * старые письма ветки timekeeper остаются историей и не удаляются. Журнальная
 * запись прогона kind:'timekeeper' несёт тот же канал. Дедупликация прежняя:
 * один момент активации — одна запись лога. Уведомление о конце останова
 * (`end`) приходит всегда, как и warn/start. Сбой лога не роняет тик:
 * предупреждение и продолжение.
 *
 * Каталог хранилища подменяется DSH_PROJECT_GRAPH_STORE (lib/store.js): тест не
 * читает и не меняет ~/.dsh. Журнал прогонов уводится PG_RUNS_DIR. DSH, сеть и
 * LLM не нужны: живая сессия — подставной handle, служба субагентов — счётчик,
 * который обязан остаться пустым (таймкипер не тратит прогон).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { monitorStateAt } from '../lib/schedule.js';
import { createScheduler } from '../lib/scheduler.js';
import { listRuns, runFilePath } from '../lib/runs.js';
import { TimekeeperLog, timekeeperLogFile } from '../lib/timekeeper-log.js';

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

/* 0417: временные каталоги кейсов убираются после прогона — как в соседних наборах. */
const tempDirs = [];
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

const SESSION = 'session-coordinator-0407';
const COORDINATOR = Object.freeze({
  id: 'coordinator',
  role: 'координатор',
  provider: 'opencode',
  model: 'deepseek-v4.1-flash',
  session: SESSION,
});

const PERIOD = Object.freeze({ start: '09:00', end: '13:00', leadMinutes: 30 });

/* Ярлык воркспейса по-прежнему задаётся картой участников (0365). */
const WS_LABEL = 'guaranteed-workspace';
const MONITOR = Object.freeze([{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [PERIOD] }]);

const WARN_TEXT = 'останов с 09:00 до 13:00, осталось 30 минут';
const START_TEXT = 'останов включён с 09:00 до 13:00';
const END_TEXT = 'останов снят с 13:00, можно продолжать';

/** Локальное «сегодня»: пояс машины, как у периодов монитора. */
const localAt = (hour, minute, day = 6) => new Date(2026, 10, day, hour, minute);

function keeper(monitor, extra = {}) {
  return { id: 'keeper', role: 'тайм-менеджер', ...(monitor === undefined ? {} : { monitor }), ...extra };
}

/** Песочница: временный каталог, проект и (по желанию) ящик обмена рядом. */
function makeSandbox() {
  const dir = tempDir('dsh-timekeeper-0407-');
  const project = path.join(dir, 'project');
  fs.mkdirSync(path.join(project, 'structure'), { recursive: true });
  return { dir, project };
}

function writeGraph(project, graph) {
  fs.writeFileSync(path.join(project, 'structure', 'graph.json'), JSON.stringify(graph, null, 2));
}

/** Журнал прогонов — временный каталог на время одного теста (PG_RUNS_DIR). */
async function withRunsDir(body) {
  const previous = process.env.PG_RUNS_DIR;
  const dir = tempDir('dsh-timekeeper-0407-runs-');
  process.env.PG_RUNS_DIR = dir;
  try {
    return await body(dir);
  } finally {
    if (previous === undefined) delete process.env.PG_RUNS_DIR;
    else process.env.PG_RUNS_DIR = previous;
  }
}

/**
 * Хранилище таймкипера — временный каталог на время одного теста.
 *
 * storeDir читает переменную в момент записи, поэтому подмена живёт ровно
 * внутри теста: настоящий ~/.dsh не трогается ни при каком тике.
 */
async function withStore(body) {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  const dir = tempDir('dsh-timekeeper-0407-store-');
  process.env.DSH_PROJECT_GRAPH_STORE = dir;
  try {
    return await body(dir);
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
}

/** Живая сессия координатора: письмо остаётся в журнале handle, не в хосте. */
function coordinatorAgent(cwd) {
  return {
    sessionId: SESSION,
    label: 'координатор: главный',
    cwd,
    messages: [],
    followup(message) {
      this.messages.push(message);
    },
  };
}

function makeScheduler(project, agents, runtimeConfig = {}) {
  const runtime = createGraphRuntime({
    roots: [project],
    participants: { [WS_LABEL]: project },
    ...runtimeConfig,
  });
  const warnings = [];
  const subagentCalls = [];
  const scheduler = createScheduler({
    runtime,
    getAgents: () => ({ roots: () => (Array.isArray(agents) ? agents : []) }),
    getSubagents: () => ({
      calls: subagentCalls,
      getProvider: (name) => ({ name, capabilities: { agentOptions: true } }),
      async startActivation() {
        throw new Error('таймкипер не должен тратить прогон на LLM');
      },
    }),
    getParent: () => ({ id: 'parent-1' }),
    logger: { warn: (message) => warnings.push(String(message)) },
    now: () => localAt(8, 0),
  });
  return { runtime, scheduler, warnings, subagentCalls };
}

/** Записи журнала прогонов этого корня: память процесса и файл обязаны совпадать. */
function records(runtime, project) {
  return listRuns(runtime, project).filter((row) => row && row.root === project);
}

function fileRecords(runsDir, project) {
  const file = runFilePath({ runsDir }, project);
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  return rows.filter((row) => row && row.root === project);
}

/** Записи собственного лога таймкипера на момент теста. */
function logRows(project, now) {
  return new TimekeeperLog().read({ root: project, now });
}

/** Письма в ящике обмена песочницы: ящик — coordination рядом с проектом. */
function boxMessages(dir) {
  const found = [];
  const walk = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /\.md$/iu.test(entry.name)) {
        found.push({ file: full, text: fs.readFileSync(full, 'utf8') });
      }
    }
  };
  walk(path.join(dir, 'coordination'));
  return found;
}

/* ------------------------------------------------------------------------- *
 * 1. Живой сессии нет и очередь обмена непуста: уведомление в логе, письма нет
 * ------------------------------------------------------------------------- */

await test('C2 без живой сессии при непустой очереди: запись лога journal, нового письма нет', async () => {
  await withStore(async (store) => {
    await withRunsDir(async (runsDir) => {
      const { dir, project } = makeSandbox();
      writeGraph(project, { version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
      /* Очередь обмена непуста: старое письмо ветки timekeeper уже лежит. */
      const box = path.join(dir, 'coordination');
      const thread = path.join(box, 'threads', 'timekeeper');
      fs.mkdirSync(thread, { recursive: true });
      const oldLetter = 'From: ' + WS_LABEL + '\nTo: ' + WS_LABEL + '\nThread: timekeeper\nStatus: request\n\nстарое уведомление\n';
      const oldFile = path.join(thread, '2026-11-05T09-00-00+03-00--old--01.md');
      fs.writeFileSync(oldFile, oldLetter, 'utf8');

      const { runtime, scheduler } = makeScheduler(project, [], { exchange: [box] });
      const launched = await scheduler.tick(localAt(8, 30));
      assert.deepEqual(launched, [], 'в живую сессию письма не было — session-активацией это не считается');

      /* Письмо в ящик не создаётся: очередь обмена больше не канал таймкипера. */
      const letters = boxMessages(dir);
      assert.equal(letters.length, 1, 'в ящике только старое письмо — нового нет');
      assert.equal(letters[0].file, oldFile, 'старое письмо ветки timekeeper остаётся историей');
      assert.equal(letters[0].text, oldLetter, 'старое письмо не переписано и не удалено');

      /* Запись лога — факт доставки, причина отказа сессии названа. */
      const rows = logRows(project, localAt(8, 30));
      assert.equal(rows.length, 1, 'одна запись лога на активацию');
      const entry = rows[0];
      assert.match(entry.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/u, 'at — ISO со смещением машины');
      assert.equal(entry.node, 'keeper');
      assert.equal(entry.phase, 'warn');
      assert.equal(entry.start, '09:00');
      assert.equal(entry.end, '13:00');
      assert.equal(entry.text, WARN_TEXT);
      assert.equal(entry.deliveredVia, 'journal', 'канал лога: живой сессии нет');
      assert.match(entry.reason, /нет живой сессии координатора/u, 'причина отказа названа в записи');
      assert.equal(fs.existsSync(timekeeperLogFile(project)), true, 'лог лежит в каталоге хранилища');
      assert.equal(path.dirname(timekeeperLogFile(project)), store, 'каталог хранилища — подменённый тестом');

      /* Журнальная запись прогона остаётся как была (0360/0363). */
      const runRows = records(runtime, project);
      assert.equal(runRows.length, 1, 'одна запись журнала на активацию');
      assert.equal(runRows[0].kind, 'timekeeper');
      assert.equal(runRows[0].state, 'done', 'уведомление осело в логе — доставка состоялась');
      assert.equal(runRows[0].deliveredVia, 'journal', 'канал назван в журнале');
      assert.equal(runRows[0].text, WARN_TEXT);
      assert.equal(Object.hasOwn(runRows[0], 'reason'), false, 'лог записан — причины отказа в записи нет');
      assert.equal(runRows[0].phase, 'warn');
      assert.equal(runRows[0].since, localAt(8, 30).getTime(), 'запись привязана к моменту активации');

      const persisted = fileRecords(runsDir, project).filter((row) => row.kind === 'timekeeper');
      assert.equal(persisted.length, 1, 'журнал переживает перезапуск');
      assert.equal(persisted[0].deliveredVia, 'journal', 'канал виден и в файле прогонов');
    });
  });
});

/* ------------------------------------------------------------------------- *
 * 2. Живая сессия есть: канал session, письма в ящике нет
 * ------------------------------------------------------------------------- */

await test('C2 живая сессия есть: лог с каналом session, письма в ящик нет', async () => {
  await withStore(async () => {
    await withRunsDir(async () => {
      const { dir, project } = makeSandbox();
      writeGraph(project, { version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
      const agent = coordinatorAgent(project);
      const { runtime, scheduler } = makeScheduler(project, [agent], { exchange: [path.join(dir, 'coordination')] });

      const launched = await scheduler.tick(localAt(8, 30));
      assert.equal(launched.length, 1, 'активация в живую сессию названа в ответе тика');
      assert.equal(launched[0].deliveredVia, 'session');
      assert.equal(agent.messages.length, 1, 'одно письмо координатору');
      assert.equal(agent.messages[0].content[0].text, WARN_TEXT);
      assert.equal(boxMessages(dir).length, 0, 'живой сессии достаточно — письма в ящик нет вовсе');

      const rows = logRows(project, localAt(8, 30));
      assert.equal(rows.length, 1, 'лог пишется и при успехе');
      assert.equal(rows[0].deliveredVia, 'session');
      assert.equal(rows[0].text, WARN_TEXT);
      assert.equal(Object.hasOwn(rows[0], 'reason'), false, 'при успехе причины отказа нет');

      const runRows = records(runtime, project);
      assert.equal(runRows.length, 1);
      assert.equal(runRows[0].state, 'done');
      assert.equal(runRows[0].deliveredVia, 'session');
    });
  });
});

/* ------------------------------------------------------------------------- *
 * 3. Фазы warn → start → end: уведомление о возобновлении приходит всегда
 * ------------------------------------------------------------------------- */

await test('C2 фазы warn, start и end дают три записи лога, end — всегда', async () => {
  await withStore(async () => {
    await withRunsDir(async () => {
      const { project } = makeSandbox();
      writeGraph(project, { version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
      const { scheduler } = makeScheduler(project, []);

      await scheduler.tick(localAt(8, 30));
      await scheduler.tick(localAt(9, 0));
      await scheduler.tick(localAt(9, 30));
      const launchedEnd = await scheduler.tick(localAt(13, 0));
      assert.deepEqual(launchedEnd, [], 'конец останова — не session-активация, но лог обязателен');

      const rows = logRows(project, localAt(13, 1));
      assert.deepEqual(rows.map((row) => row.phase), ['warn', 'start', 'end'], 'три фазы — три записи');
      assert.deepEqual(rows.map((row) => row.text), [WARN_TEXT, START_TEXT, END_TEXT], 'у каждой фазы свой текст');
      assert.equal(rows[2].start, '09:00', 'окно периода сохранено в записи конца');
      assert.equal(rows[2].end, '13:00');
      assert.equal(rows[2].deliveredVia, 'journal', 'без живой сессии — лог');
      assert.match(rows[2].reason, /нет живой сессии координатора/u);
    });
  });
});

/* ------------------------------------------------------------------------- *
 * 4. Дедупликация: один момент активации — одна запись лога
 * ------------------------------------------------------------------------- */

await test('C2 дедупликация: повторные тики момента не плодят записей лога', async () => {
  await withStore(async () => {
    await withRunsDir(async (runsDir) => {
      const { project } = makeSandbox();
      writeGraph(project, { version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
      const { runtime, scheduler } = makeScheduler(project, []);

      await scheduler.tick(localAt(8, 30));
      await scheduler.tick(localAt(8, 30));
      await scheduler.tick(localAt(8, 45));
      assert.equal(logRows(project, localAt(8, 45)).length, 1, 'повтор того же момента лог не дублирует');
      assert.equal(records(runtime, project).length, 1, 'и вторую запись журнала не плодит');

      await scheduler.tick(localAt(9, 0));
      await scheduler.tick(localAt(9, 0));
      const rows = logRows(project, localAt(9, 0));
      assert.equal(rows.length, 2, 'начало останова — вторая запись');
      assert.equal(rows[1].phase, 'start');
      assert.equal(rows[1].text, START_TEXT);
      assert.equal(records(runtime, project).length, 2, 'у каждой активации своя запись журнала');
      assert.equal(
        fileRecords(runsDir, project).filter((row) => row.kind === 'timekeeper').length,
        2,
        'файл прогонов тоже без дублей',
      );
    });
  });
});

/* ------------------------------------------------------------------------- *
 * 5. Сбой лога не роняет тик: предупреждение и продолжение
 * ------------------------------------------------------------------------- */

await test('C2 сбой лога: тик выживает, причина названа, запись журнала — error', async () => {
  const parent = tempDir('dsh-timekeeper-0407-broken-');
  const blocked = path.join(parent, 'store-is-a-file');
  fs.writeFileSync(blocked, 'не каталог', 'utf8');
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  process.env.DSH_PROJECT_GRAPH_STORE = blocked;
  try {
    await withRunsDir(async () => {
      const { project } = makeSandbox();
      writeGraph(project, { version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
      const { runtime, scheduler, warnings } = makeScheduler(project, []);

      const launched = await scheduler.tick(localAt(8, 30));
      assert.deepEqual(launched, [], 'доставлять некуда — session-активации нет');
      assert.ok(
        warnings.some((line) => /лог таймкипера: запись .* не удалась/u.test(line)),
        'сбой лога назван предупреждением: ' + warnings.join(' | '),
      );

      const runRows = records(runtime, project);
      assert.equal(runRows.length, 1, 'журнал прогонов пишется и при отказе лога');
      assert.equal(runRows[0].state, 'error', 'уведомление никуда не осело — отказ');
      assert.equal(runRows[0].deliveredVia, 'journal');
      assert.match(runRows[0].message, /нет живой сессии координатора/u, 'причина отказа сессии названа');
      assert.match(runRows[0].message, /лог таймкипера не записан/u, 'и причина отказа лога названа');

      await assert.doesNotReject(async () => scheduler.tick(localAt(8, 31)), 'тик не падает из-за лога');
      assert.equal(records(runtime, project).length, 1, 'повторный тик того же момента не плодит записей');
    });
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
});

/* ------------------------------------------------------------------------- *
 * 6. Остаток минут предупреждения округляется вверх (0363, п. 5)
 * ------------------------------------------------------------------------- */

await test('C2 предупреждение за минуту: остаток округлён вверх, а не до нуля', () => {
  const record = { provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [PERIOD] };
  const justBefore = monitorStateAt(record, new Date(2026, 10, 6, 8, 59, 40));
  assert.equal(justBefore.state, 'warn');
  assert.equal(justBefore.minutesLeft, 1, '20 секунд до останова — «1 минута», а не «0 минут»');
  assert.equal(monitorStateAt(record, localAt(8, 30)).minutesLeft, 30, 'ровно 30 минут остаются 30');
  assert.equal(monitorStateAt(record, localAt(8, 45)).minutesLeft, 15);
});

/* ------------------------------------------------------------------------- *
 * 7. 0412: отказ лога при живой сессии — доставка состоялась, причина в записи
 * ------------------------------------------------------------------------- */

await test('C1 отказ лога при живой сессии: доставка состоялась, причина отказа — в журнальной записи', async () => {
  /* 0417 R1: в пути хранилища пробел — обрывок пути не должен попасть в причину. */
  const parent = tempDir('dsh-timekeeper-0412-broken with space-');
  const blocked = path.join(parent, 'store-is-a-file');
  fs.writeFileSync(blocked, 'не каталог', 'utf8');
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  process.env.DSH_PROJECT_GRAPH_STORE = blocked;
  try {
    await withRunsDir(async () => {
      const { project } = makeSandbox();
      writeGraph(project, { version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
      const agent = coordinatorAgent(project);
      const { runtime, scheduler, warnings } = makeScheduler(project, [agent]);

      const launched = await scheduler.tick(localAt(8, 30));
      assert.equal(launched.length, 1, 'письмо ушло в живую сессию');
      assert.equal(launched[0].deliveredVia, 'session', 'канал ответа тика не изменился');
      assert.equal(agent.messages.length, 1, 'одно письмо координатору');
      assert.equal(agent.messages[0].content[0].text, WARN_TEXT, 'текст уведомления не изменён');
      assert.ok(
        warnings.some((line) => /лог таймкипера: запись .* не удалась/u.test(line)),
        'сбой лога назван предупреждением: ' + warnings.join(' | '),
      );

      /* Доставка не демотирована: state и deliveredVia прежние, причина — полем reason. */
      const runRows = records(runtime, project);
      assert.equal(runRows.length, 1, 'одна запись журнала на активацию');
      assert.equal(runRows[0].kind, 'timekeeper');
      assert.equal(runRows[0].state, 'done', 'отказ лога не превращает доставку в ошибку');
      assert.equal(runRows[0].deliveredVia, 'session', 'канал остаётся session');
      assert.equal(runRows[0].text, WARN_TEXT, 'текст уведомления в записи не изменён');
      assert.equal(typeof runRows[0].reason, 'string', 'причина отказа лога — полем reason');
      assert.match(runRows[0].reason, /лог таймкипера не записан/u, 'отказ лога назван причиной');
      assert.match(
        runRows[0].reason,
        /mkdir|file already exists|EEXIST|ENOTDIR|EACCES|EPERM/u,
        'в причине — сам отказ fs, а не только факт его отсутствия',
      );
      assert.equal(String(runRows[0].reason).includes(parent), false, 'путь пользователя в причину не попал');
      assert.equal(String(runRows[0].reason).includes(blocked), false, 'и путь хранилища тоже');
      /* 0417 R1: путь с пробелом убран целиком — обрывка «… with space-…\store» нет. */
      assert.equal(String(runRows[0].reason).includes('store-is-a-file'), false, 'имя каталога хранилища не осталось');
      assert.equal(/[\\/]/u.test(String(runRows[0].reason)), false, 'сегментов пути в причине нет: ' + String(runRows[0].reason));
      assert.equal(fs.existsSync(timekeeperLogFile(project)), false, 'лога нет, но доставка состоялась');
    });
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
});

/* ------------------------------------------------------------------------- *
 * 8. 0412: лог записан — поля reason в журнальной записи нет
 * ------------------------------------------------------------------------- */

await test('C1 лог записан: поля reason в журнальной записи нет', async () => {
  await withStore(async () => {
    await withRunsDir(async () => {
      const { project } = makeSandbox();
      writeGraph(project, { version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
      const agent = coordinatorAgent(project);
      const { runtime, scheduler, warnings } = makeScheduler(project, [agent]);

      const launched = await scheduler.tick(localAt(8, 30));
      assert.equal(launched.length, 1, 'письмо ушло в живую сессию');
      assert.equal(warnings.length, 0, 'отказов нет — предупреждений нет');

      const runRows = records(runtime, project);
      assert.equal(runRows.length, 1, 'одна запись журнала');
      assert.equal(runRows[0].state, 'done');
      assert.equal(runRows[0].deliveredVia, 'session');
      assert.equal(Object.hasOwn(runRows[0], 'reason'), false, 'успешная запись лога причину не оставляет');

      const rows = logRows(project, localAt(8, 30));
      assert.equal(rows.length, 1, 'лог записан');
      assert.equal(Object.hasOwn(rows[0], 'reason'), false, 'и в записи лога причины нет');
    });
  });
});

/* 0417: временные каталоги после кейсов убираются; отказ уборки не роняет проверку. */
for (const dir of tempDirs) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp cleanup is best effort */ }
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('TIMEKEEPER-GUARANTEED TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
