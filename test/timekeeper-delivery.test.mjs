/**
 * 0407: уведомление таймкипера доставляется и не теряется.
 *
 * Смысл проверки — не форма письма, а факт: вручение — это живая сессия
 * координатора (первый канал показа) плюс обязательная запись в собственный лог
 * таймкипера. Письма в ящик обмена больше нет: обмен — для внешних воркспейсов.
 * Запись журнала прогонов (kind:'timekeeper') несёт канал полем deliveredVia:
 * 'session' при вручении в живую сессию и 'journal', когда уведомление осталось
 * в логе. Отказ обоих каналов — state 'error' с причиной в message. Повторный
 * тик того же момента (тот же момент активации) не дублирует ни запись лога, ни
 * запись журнала. Сбой лога или журнала не роняет тик: предупреждение и
 * продолжение.
 *
 * Хранилище лога подменяется DSH_PROJECT_GRAPH_STORE (lib/store.js), журнал
 * прогонов — PG_RUNS_DIR: настоящий ~/.dsh тест не читает и не меняет. DSH,
 * сеть и LLM не нужны: живая сессия координатора — подставной handle, служба
 * субагентов — счётчик, который обязан остаться пустым (таймкипер не тратит
 * прогон).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createScheduler } from '../lib/scheduler.js';
import { listRuns, runFilePath } from '../lib/runs.js';
import { TimekeeperLog } from '../lib/timekeeper-log.js';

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

/*
 * Привязка сессии задана явно: подставной handle — это и есть сессия
 * координатора. Побочный плюс — тик не сканирует журнал сессий, и проверка не
 * длится минутами.
 */
const SESSION = 'session-coordinator-0407';
const COORDINATOR = Object.freeze({
  id: 'coordinator',
  role: 'координатор',
  provider: 'opencode',
  model: 'deepseek-v4.1-flash',
  session: SESSION,
});

const PERIOD = Object.freeze({ start: '09:00', end: '13:00', leadMinutes: 30 });

/* Ярлык воркспейса остаётся в карте участников: он больше не адресат письма. */
const WS_LABEL = 'delivery-workspace';
const MONITOR = Object.freeze([{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [PERIOD] }]);

const WARN_TEXT = 'останов с 09:00 до 13:00, осталось 30 минут';
const START_TEXT = 'останов включён с 09:00 до 13:00';

/** Локальное «сегодня»: пояс машины, как у периодов монитора. */
const localAt = (hour, minute, day = 6) => new Date(2026, 10, day, hour, minute);

function keeper(monitor, extra = {}) {
  return { id: 'keeper', role: 'тайм-менеджер', ...(monitor === undefined ? {} : { monitor }), ...extra };
}

function makeProject(graph) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0407-delivery-'));
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify(graph, null, 2));
  return dir;
}

/**
 * Журнал прогонов — временный каталог на время одного теста.
 *
 * Каждый тест получает свой каталог: чужие записи не должны ни мешать, ни
 * скрывать дубликаты. Настоящий ~/.dsh не трогается.
 */
async function withRunsDir(body) {
  const previous = process.env.PG_RUNS_DIR;
  const previousStore = process.env.DSH_PROJECT_GRAPH_STORE;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0407-delivery-runs-'));
  /*
   * Своё хранилище лога на каждый тест: у каждого свой корень и своя история,
   * иначе записи соседних тестов складывались бы в один файл. Настоящий ~/.dsh
   * не трогается ни при каком тике.
   */
  process.env.PG_RUNS_DIR = dir;
  process.env.DSH_PROJECT_GRAPH_STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0407-delivery-store-'));
  try {
    return await body(dir);
  } finally {
    if (previous === undefined) delete process.env.PG_RUNS_DIR;
    else process.env.PG_RUNS_DIR = previous;
    if (previousStore === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previousStore;
  }
}

/**
 * Живая сессия координатора: все три способа вручения на месте, но письмо
 * падает в журнал handle, а не в хост. Порядок способов проверяется по via:
 * deliverToHandle идёт followup → send(next-turn) → sendMessage.
 */
function coordinatorAgent(cwd, label = 'координатор: главный') {
  return {
    sessionId: SESSION,
    label,
    cwd,
    messages: [],
    via: [],
    followup(message) {
      this.via.push('followup');
      this.messages.push(message);
    },
    send(message) {
      this.via.push('send');
      this.messages.push(message);
    },
    sendMessage(message) {
      this.via.push('sendMessage');
      this.messages.push(message);
    },
  };
}

/** Сессия есть, но каждый способ вручения бросает: хост отвечает отказом. */
function brokenAgent(cwd, label = 'координатор: сломанный') {
  return {
    sessionId: SESSION,
    label,
    cwd,
    attempts: 0,
    followup() {
      this.attempts += 1;
      throw new Error('хост отказал: сессия закрыта');
    },
    send() {
      this.attempts += 1;
      throw new Error('send не принял письмо');
    },
    sendMessage() {
      this.attempts += 1;
      throw new Error('sendMessage не принял письмо');
    },
  };
}

function makeScheduler(dir, agents, runtimeConfig = {}) {
  const runtime = createGraphRuntime({
    roots: [dir],
    participants: { [WS_LABEL]: dir },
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

/** Записи журнала этого корня: память процесса и файл обязаны совпадать. */
function records(runtime, dir) {
  return listRuns(runtime, dir).filter((row) => row && row.root === dir);
}

/** Файл прогонов — источник для панели после перезапуска, а не только память. */
function fileRecords(runsDir, dir) {
  const file = runFilePath({ runsDir }, dir);
  const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
  return rows.filter((row) => row && row.root === dir);
}

/** Записи собственного лога таймкипера на момент теста. */
function logRows(dir, now) {
  return new TimekeeperLog().read({ root: dir, now });
}

/** Файлы писем в ящике обмена теста: папка coordination внутри временного каталога. */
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
      else if (entry.isFile() && /\.md$/iu.test(entry.name)) found.push(full);
    }
  };
  walk(path.join(dir, 'coordination'));
  return found;
}

/* ------------------------------------------------------------------------- *
 * 1. Живая сессия: письмо уходит, лог и журнал несут канал session
 * ------------------------------------------------------------------------- */

await test('C1 успех: письмо доставлено, запись лога и журнала с каналом session', async () => {
  await withRunsDir(async (runsDir) => {
    const dir = makeProject({ version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
    const agent = coordinatorAgent(dir);
    const { runtime, scheduler, subagentCalls } = makeScheduler(dir, [agent]);

    const launched = await scheduler.tick(localAt(8, 30));
    assert.equal(agent.messages.length, 1, 'одно письмо координатору');
    assert.equal(agent.messages[0].content[0].text, WARN_TEXT);
    assert.deepEqual(agent.via, ['followup'], 'первое письмо идёт первым способом, без повторов');
    assert.equal(launched.length, 1, 'активация названа в ответе тика');
    assert.equal(launched[0].kind, 'timekeeper');
    assert.equal(launched[0].deliveredVia, 'session', 'канал доставки — живая сессия');

    const log = logRows(dir, localAt(8, 30));
    assert.equal(log.length, 1, 'запись лога есть и при успехе');
    assert.equal(log[0].phase, 'warn');
    assert.equal(log[0].deliveredVia, 'session');
    assert.equal(log[0].text, WARN_TEXT);
    assert.equal(boxMessages(dir).length, 0, 'письма в ящик обмена нет');

    const rows = records(runtime, dir);
    assert.equal(rows.length, 1, 'одна запись журнала на активацию');
    const record = rows[0];
    assert.equal(record.kind, 'timekeeper', 'вид записи — timekeeper');
    assert.equal(record.node, 'keeper');
    assert.equal(record.state, 'done', 'доставка — done');
    assert.equal(record.deliveredVia, 'session', 'запись называет канал: живая сессия');
    assert.equal(record.message, WARN_TEXT, 'в сообщении записи — текст уведомления');
    assert.equal(record.text, WARN_TEXT, 'текст уведомления сохранён полем text');
    assert.equal(record.phase, 'warn');
    assert.equal(record.since, localAt(8, 30).getTime(), 'запись привязана к моменту активации');
    assert.equal(record.activationAt, localAt(8, 30).toISOString());

    const persisted = fileRecords(runsDir, dir).filter((row) => row.kind === 'timekeeper');
    assert.equal(persisted.length, 1, 'запись переживает перезапуск: она в файле прогонов');
    assert.equal(persisted[0].deliveredVia, 'session');
    assert.equal(persisted[0].text, WARN_TEXT);
    assert.equal(subagentCalls.length, 0, 'таймкипер не тратит прогон на LLM');
  });
});

/* ------------------------------------------------------------------------- *
 * 2. Дедупликация: тот же момент — одна запись лога и одна запись журнала
 * ------------------------------------------------------------------------- */

await test('C1 дедупликация: повторный тик того же момента не дублирует ни лог, ни журнал', async () => {
  await withRunsDir(async (runsDir) => {
    const dir = makeProject({ version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
    const agent = coordinatorAgent(dir);
    const { runtime, scheduler } = makeScheduler(dir, [agent]);

    await scheduler.tick(localAt(8, 30));
    await scheduler.tick(localAt(8, 30));
    await scheduler.tick(localAt(8, 45));
    assert.equal(agent.messages.length, 1, 'повтор того же момента письмо не дублирует');
    assert.equal(logRows(dir, localAt(8, 45)).length, 1, 'и запись лога не плодит');
    assert.equal(records(runtime, dir).length, 1, 'и вторую запись журнала тоже');

    /* Следующая фаза — другая активация: у неё свой момент, письмо и запись. */
    await scheduler.tick(localAt(9, 0));
    await scheduler.tick(localAt(9, 0));
    assert.equal(agent.messages.length, 2, 'начало останова — второе письмо');
    assert.equal(agent.messages[1].content[0].text, START_TEXT);
    const log = logRows(dir, localAt(9, 0));
    assert.equal(log.length, 2, 'у каждой активации своя запись лога');
    assert.equal(log[1].phase, 'start');
    assert.equal(log[1].text, START_TEXT);
    const rows = records(runtime, dir);
    assert.equal(rows.length, 2, 'у каждой активации своя запись журнала');
    const start = rows.find((row) => row.phase === 'start');
    assert.ok(start, 'запись фазы start есть');
    assert.equal(start.state, 'done');
    assert.equal(start.text, START_TEXT);
    assert.equal(start.since, localAt(9, 0).getTime(), 'ключ — момент активации, а не тик');

    assert.equal(fileRecords(runsDir, dir).filter((row) => row.kind === 'timekeeper').length, 2,
      'файл прогонов тоже без дублей');
  });
});

/* ------------------------------------------------------------------------- *
 * 3. Живой сессии нет: уведомление в логе, письма в ящик нет
 * ------------------------------------------------------------------------- */

await test('C1 нет живой сессии: запись лога journal с причиной, письма в ящик нет', async () => {
  await withRunsDir(async (runsDir) => {
    const dir = makeProject({ version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
    const box = path.join(dir, 'coordination');
    fs.mkdirSync(box, { recursive: true });
    const { runtime, scheduler, warnings } = makeScheduler(dir, [], { exchange: [box] });

    const launched = await scheduler.tick(localAt(8, 30));
    assert.deepEqual(launched, [], 'в живую сессию письма не было — session-активацией это не считается');

    /* Ящик обмена больше не канал таймкипера: письма там нет. */
    assert.equal(boxMessages(dir).length, 0, 'письмо в ящик обмена не пишется');

    const log = logRows(dir, localAt(8, 30));
    assert.equal(log.length, 1, 'запись лога — факт доставки');
    assert.equal(log[0].phase, 'warn');
    assert.equal(log[0].deliveredVia, 'journal', 'канал лога: живой сессии нет');
    assert.match(log[0].reason, /нет живой сессии координатора/u, 'причина отказа названа');
    assert.equal(log[0].text, WARN_TEXT);

    let rows = records(runtime, dir);
    assert.equal(rows.length, 1, 'факт активации всё равно записан');
    assert.equal(rows[0].kind, 'timekeeper');
    assert.equal(rows[0].state, 'done', 'уведомление осело в логе — доставка done');
    assert.equal(rows[0].deliveredVia, 'journal', 'канал назван в записи');
    assert.equal(rows[0].text, WARN_TEXT, 'текст уведомления не потерян');
    assert.equal(rows[0].since, localAt(8, 30).getTime());
    assert.ok(
      warnings.some((line) => /живой сессии координатора нет/u.test(line)),
      'причина отказа живой сессии названа предупреждением: ' + warnings.join(' | '),
    );

    /* Повторный тик пишет ту же запись (тот же момент), а не вторую. */
    await scheduler.tick(localAt(8, 31));
    rows = records(runtime, dir);
    assert.equal(rows.length, 1, 'повтор того же момента не дублирует запись');
    assert.equal(rows[0].deliveredVia, 'journal');
    assert.equal(logRows(dir, localAt(8, 31)).length, 1, 'и лог не дублируется');
    assert.equal(fileRecords(runsDir, dir).filter((row) => row.kind === 'timekeeper').length, 1,
      'в файле тоже одна запись');
  });
});

/* ------------------------------------------------------------------------- *
 * 4. Сессия есть, но вручение бросает: лог получает причину, письма нет
 * ------------------------------------------------------------------------- */

await test('C1 отказ всех способов сессии: запись лога journal с причиной, письма в ящик нет', async () => {
  await withRunsDir(async (runsDir) => {
    const dir = makeProject({ version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
    const box = path.join(dir, 'coordination');
    fs.mkdirSync(box, { recursive: true });
    const agent = brokenAgent(dir);
    const { runtime, scheduler, warnings } = makeScheduler(dir, [agent], { exchange: [box] });

    const launched = await scheduler.tick(localAt(8, 30));
    assert.deepEqual(launched, [], 'недоставленное в сессию письмо активацией не считается');
    assert.equal(agent.attempts, 3, 'живая сессия пробовала все три способа вручения');

    /* Отказы способов не теряются: каждый назван предупреждением. */
    const logText = warnings.join(' | ');
    assert.match(logText, /followup: хост отказал: сессия закрыта/u, 'назван отказ followup: ' + logText);
    assert.match(logText, /send: send не принял письмо/u, 'назван отказ send: ' + logText);
    assert.match(logText, /sendMessage: sendMessage не принял письмо/u, 'назван отказ sendMessage: ' + logText);

    /* Второй канал — лог: причина отказа сессии сохранена в записи. */
    assert.equal(boxMessages(dir).length, 0, 'письма в ящик обмена нет');
    const log = logRows(dir, localAt(8, 30));
    assert.equal(log.length, 1, 'запись лога после отказа сессии');
    assert.equal(log[0].deliveredVia, 'journal');
    assert.match(log[0].reason, /followup: хост отказал/u, 'причина отказа сохранена в логе');

    const rows = records(runtime, dir);
    assert.equal(rows.length, 1, 'доставка видна в журнале, а не только в логе процесса');
    assert.equal(rows[0].kind, 'timekeeper');
    assert.equal(rows[0].state, 'done', 'уведомление осело в логе — доставка done');
    assert.equal(rows[0].deliveredVia, 'journal', 'канал назван: живая сессия отказала');
    assert.equal(rows[0].text, WARN_TEXT);

    /* Отказ не превращается в поток записей: тот же момент — та же запись. */
    await scheduler.tick(localAt(8, 31));
    assert.equal(records(runtime, dir).length, 1, 'повторный тик не плодит записи');
    assert.equal(logRows(dir, localAt(8, 31)).length, 1, 'и лог не дублируется');
    assert.equal(fileRecords(runsDir, dir).filter((row) => row.kind === 'timekeeper').length, 1);
  });
});

/* ------------------------------------------------------------------------- *
 * 5. Оба канала отказали: журнал state error с причиной, тик выжил
 * ------------------------------------------------------------------------- */

await test('C1 оба канала отказали: журнал state error с причиной, исключения нет', async () => {
  await withRunsDir(async (runsDir) => {
    {
      /*
       * Хранилище лога объявлено, но запись в него невозможна: на его месте
       * лежит файл. Отказ детерминирован и не зависит от прав файловой системы.
       */
      const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0407-delivery-broken-'));
      const blocked = path.join(parent, 'store-is-a-file');
      fs.writeFileSync(blocked, 'не каталог', 'utf8');
      const store = process.env.DSH_PROJECT_GRAPH_STORE;
      process.env.DSH_PROJECT_GRAPH_STORE = blocked;
      try {
        const dir = makeProject({ version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
        const box = path.join(dir, 'coordination');
        fs.mkdirSync(box, { recursive: true });
        const { runtime, scheduler, warnings } = makeScheduler(dir, [], { exchange: [box] });

        const launched = await scheduler.tick(localAt(8, 30));
        assert.deepEqual(launched, [], 'доставлять некуда — session-активации нет');
        assert.ok(
          warnings.some((line) => /лог таймкипера: запись .* не удалась/u.test(line)),
          'сбой лога назван предупреждением: ' + warnings.join(' | '),
        );

        const rows = records(runtime, dir);
        assert.equal(rows.length, 1, 'журнал пишется всегда, даже когда оба канала отказали');
        assert.equal(rows[0].kind, 'timekeeper');
        assert.equal(rows[0].state, 'error');
        assert.equal(rows[0].deliveredVia, 'journal', 'канал назван: ни сессии, ни лога');
        assert.match(rows[0].message, /нет живой сессии координатора/u, 'причина отказа сессии в message');
        assert.match(rows[0].message, /лог таймкипера не записан/u, 'и причина отказа лога тоже');
        assert.equal(rows[0].text, WARN_TEXT, 'текст уведомления не потерян и при полном отказе');

        assert.equal(boxMessages(dir).length, 0, 'письма в ящике нет');

        await scheduler.tick(localAt(8, 31));
        assert.equal(records(runtime, dir).length, 1, 'повтор того же момента не плодит записи');
        /* Выборка из файла — тем же фильтром, что у соседних проверок (R2 0407). */
        const persisted = fileRecords(runsDir, dir).filter((row) => row.kind === 'timekeeper');
        assert.equal(persisted.length, 1, 'в файле тоже одна запись');
        assert.equal(persisted[0].deliveredVia, 'journal', 'канал виден и в файле прогонов');
      } finally {
        if (store === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
        else process.env.DSH_PROJECT_GRAPH_STORE = store;
      }
    }
  });
});

/* ------------------------------------------------------------------------- *
 * 6. Сбой журнала прогонов не роняет тик: письмо и лог всё равно есть
 * ------------------------------------------------------------------------- */

await test('C1 сбой журнала: предупреждение, письмо и запись лога на месте, тик не падает', async () => {
  await withRunsDir(async () => {
    const dir = makeProject({ version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
    const agent = coordinatorAgent(dir);

    /*
     * Стор ломается на чтении пути: noteRun обязан не уронить тик. Геттер стоит
     * на runtime, а не на файловой системе: отказ детерминирован на любой машине.
     */
    const runtime = createGraphRuntime({ roots: [dir] });
    Object.defineProperty(runtime, 'runsDir', {
      configurable: true,
      get() {
        throw new Error('стор прогонов недоступен');
      },
    });
    const warnings = [];
    const broken = createScheduler({
      runtime,
      getAgents: () => ({ roots: () => [agent] }),
      getParent: () => ({ id: 'parent-1' }),
      logger: { warn: (message) => warnings.push(String(message)) },
      now: () => localAt(8, 0),
    });

    const launched = await broken.tick(localAt(8, 30));
    assert.equal(agent.messages.length, 1, 'письмо доставлено, несмотря на сбой журнала');
    assert.equal(launched.length, 1, 'активация засчитана: журнал — история, а не гейт');
    assert.equal(logRows(dir, localAt(8, 30)).length, 1, 'лог таймкипера пишется независимо от журнала');
    assert.ok(
      warnings.some((line) => /запись в журнал прогонов не удалась/u.test(line)),
      'сбой журнала назван предупреждением таймкипера: ' + warnings.join(' | '),
    );
    assert.ok(
      warnings.some((line) => /стор прогонов недоступен/u.test(line)),
      'причина сбоя названа: ' + warnings.join(' | '),
    );
  });
});

/* ------------------------------------------------------------------------- *
 * 7. Бронь карты прогонов: запись бросает, тик выживает, лог на месте
 * ------------------------------------------------------------------------- */

await test('C1 запись бросает: предупреждение от таймкипера, лог всё равно пишется', async () => {
  await withRunsDir(async () => {
    const dir = makeProject({ version: 1, nodes: [COORDINATOR, keeper(MONITOR)] });
    const agent = coordinatorAgent(dir);
    const { runtime, scheduler, warnings } = makeScheduler(dir, [agent]);

    /*
     * Карта прогонов недоступна — noteRun бросает уже из mapOf. Прикрытие
     * recordTimekeeper обязано превратить это в предупреждение, а тик — выжить.
     */
    Object.defineProperty(runtime, 'runs', {
      configurable: true,
      get() {
        throw new Error('карта прогонов недоступна');
      },
    });

    const launched = await scheduler.tick(localAt(8, 30));
    assert.equal(agent.messages.length, 1, 'письмо доставлено, несмотря на сбой записи');
    assert.equal(launched.length, 1, 'активация засчитана');
    assert.equal(logRows(dir, localAt(8, 30)).length, 1, 'лог не зависит от журнала прогонов');
    assert.ok(
      warnings.some((line) => /запись в журнал прогонов не удалась/u.test(line)),
      'сбой записи назван предупреждением: ' + warnings.join(' | '),
    );
    assert.ok(
      warnings.some((line) => /карта прогонов недоступна/u.test(line)),
      'причина сбоя названа: ' + warnings.join(' | '),
    );
  });
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('TIMEKEEPER-DELIVERY TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
