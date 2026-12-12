/**
 * 0407: уведомление таймкипера больше не адресуется через ящик обмена.
 *
 * История 0365 — письма двух воркспейсов в общем hub с To: coordinator — теперь
 * не воспроизводится: письма таймкипер не пишет вовсе. Его уведомление живёт в
 * собственном логе воркспейса (`<хранилище>/timekeeper-log.jsonl`), а старые
 * письма ветки timekeeper в ящике остаются историей и не удаляются.
 *
 * Проверка держит три вещи. Первое: у каждого воркспейса своя запись в
 * собственном хранилище, общий hub от тика не меняется. Второе: собственный
 * ящик воркспейса (объявленный путь внутри корня) тоже остаётся пустым — канала
 * письма больше нет. Третье: без объявленного ярлыка уведомление всё равно
 * приходит — адресация больше не гейт, потому что письма нет.
 *
 * Корни и hub — подкаталоги временного каталога теста; хранилище лога и журнал
 * прогонов подменяются переменными DSH_PROJECT_GRAPH_STORE и PG_RUNS_DIR.
 * Настоящий ~/.dsh не трогается. DSH, сеть и LLM не нужны: живой сессии
 * координатора нет, поэтому уведомление остаётся в логе.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createScheduler } from '../lib/scheduler.js';
import { listRuns } from '../lib/runs.js';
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

const SESSION = 'session-coordinator-0407';
const COORDINATOR = Object.freeze({
  id: 'coordinator',
  role: 'координатор',
  provider: 'opencode',
  model: 'deepseek-v4.1-flash',
  session: SESSION,
});

const PERIOD = Object.freeze({ start: '09:00', end: '13:00', leadMinutes: 30 });
const MONITOR = Object.freeze([{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [PERIOD] }]);

const WARN_TEXT = 'останов с 09:00 до 13:00, осталось 30 минут';

/** Локальное «сегодня»: пояс машины, как у периодов монитора. */
const localAt = (hour, minute, day = 6) => new Date(2026, 10, day, hour, minute);

function keeper(monitor, extra = {}) {
  return { id: 'keeper', role: 'тайм-менеджер', ...(monitor === undefined ? {} : { monitor }), ...extra };
}

/** Песочница теста: временный каталог и общий hub, которым владеют оба воркспейса. */
function makeSandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0407-addressing-'));
  const hub = path.join(dir, 'hub');
  fs.mkdirSync(hub, { recursive: true });
  return { dir, hub };
}

/** Воркспейс с объявленной структурой: одного координатора и таймкипера хватает. */
function makeWorkspace(dir, name) {
  const root = path.join(dir, name);
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  const graph = { version: 1, nodes: [COORDINATOR, keeper(MONITOR)] };
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify(graph, null, 2));
  return root;
}

/** Журнал прогонов — временный каталог на время одного теста (PG_RUNS_DIR). */
async function withRunsDir(body) {
  const previous = process.env.PG_RUNS_DIR;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0407-addressing-runs-'));
  process.env.PG_RUNS_DIR = dir;
  try {
    return await body(dir);
  } finally {
    if (previous === undefined) delete process.env.PG_RUNS_DIR;
    else process.env.PG_RUNS_DIR = previous;
  }
}

/** Хранилище одного воркспейса: подмена живёт ровно на время одного тика/чтения. */
async function inStore(store, body) {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
}

/** Новый каталог хранилища теста. */
function makeStore(name) {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-0407-addressing-store-' + name + '-'));
}

/**
 * Планировщик одного воркспейса. Живых сессий нет вовсе: уведомление сразу
 * остаётся в логе, поэтому факт виден в файле хранилища.
 */
function makeScheduler(root, config = {}) {
  const runtime = createGraphRuntime({ roots: [root], ...config });
  const warnings = [];
  const scheduler = createScheduler({
    runtime,
    getAgents: () => ({ roots: () => [] }),
    getParent: () => ({ id: 'parent-1' }),
    logger: { warn: (message) => warnings.push(String(message)) },
    now: () => localAt(8, 0),
  });
  return { runtime, scheduler, warnings };
}

/** Все письма под каталогом ящика: файл и текст, чтобы сравнивать историю. */
function messagesUnder(box) {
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
  walk(box);
  return found;
}

/** Записи журнала этого корня. */
function records(runtime, root) {
  return listRuns(runtime, root).filter((row) => row && row.root === root);
}

/* ------------------------------------------------------------------------- *
 * 1. Общий hub: писем больше нет, у каждого воркспейса своя запись лога
 * ------------------------------------------------------------------------- */

await test('два воркспейса с общим hub: писем нет, у каждого своя запись лога', async () => {
  await withRunsDir(async () => {
    const { dir, hub } = makeSandbox();
    const structure = makeWorkspace(dir, 'structure');
    const workflow = makeWorkspace(dir, 'workflow');
    /* Старое письмо ветки timekeeper: история, которая должна остаться. */
    const oldThread = path.join(hub, 'threads', 'timekeeper');
    fs.mkdirSync(oldThread, { recursive: true });
    const oldText = 'From: structure\nTo: workflow\nThread: timekeeper\nStatus: request\n\nстарое уведомление\n';
    const oldFile = path.join(oldThread, '2026-11-05T09-00-00+03-00--old--01.md');
    fs.writeFileSync(oldFile, oldText, 'utf8');

    const participants = { structure, workflow };
    const first = makeScheduler(structure, { exchange: [hub], participants });
    const second = makeScheduler(workflow, { exchange: [hub], participants });
    const storeA = makeStore('a');
    const storeB = makeStore('b');

    const firstTick = await inStore(storeA, () => first.scheduler.tick(localAt(8, 30)));
    const secondTick = await inStore(storeB, () => second.scheduler.tick(localAt(8, 30)));
    assert.deepEqual(firstTick, [], 'живой сессии нет — session-активацией это не считается');
    assert.deepEqual(secondTick, [], 'и у второго воркспейса тоже');

    /* Письма нет: hub не изменился, старое письмо — прежнее. */
    const letters = messagesUnder(hub);
    assert.equal(letters.length, 1, 'в hub только старое письмо');
    assert.equal(letters[0].file, oldFile, 'старое письмо ветки timekeeper остаётся историей');
    assert.equal(letters[0].text, oldText, 'старое письмо не переписано и не удалено');

    /* У каждого воркспейса свой файл лога в своём хранилище. */
    const files = [];
    for (const [store, root] of [[storeA, structure], [storeB, workflow]]) {
      await inStore(store, async () => {
        const file = timekeeperLogFile(root);
        files.push(file);
        assert.equal(path.dirname(file), store, 'лог воркспейса — в его каталоге хранилища');
        assert.equal(fs.existsSync(file), true, 'файл лога создан');
        const rows = new TimekeeperLog().read({ root, now: localAt(8, 30) });
        assert.equal(rows.length, 1, 'одна запись лога на активацию');
        assert.equal(rows[0].node, 'keeper');
        assert.equal(rows[0].phase, 'warn');
        assert.equal(rows[0].text, WARN_TEXT);
        assert.equal(rows[0].deliveredVia, 'journal', 'без живой сессии канал — лог');
        assert.match(rows[0].reason, /нет живой сессии координатора/u);
      });
    }
    assert.notEqual(files[0], files[1],
      'у воркспейсов разные файлы лога, а не один общий на адресацию');

    for (const [root, carried] of [[structure, first], [workflow, second]]) {
      const rows = records(carried.runtime, root);
      assert.equal(rows.length, 1, 'одна запись журнала на активацию');
      assert.equal(rows[0].kind, 'timekeeper');
      assert.equal(rows[0].state, 'done', 'уведомление осело в логе — доставка done');
      assert.equal(rows[0].deliveredVia, 'journal', 'канал не изменился: лог');
    }
  });
});

/* ------------------------------------------------------------------------- *
 * 2. Собственный ящик корня: он и общий hub остаются пустыми
 * ------------------------------------------------------------------------- */

await test('собственный ящик воркспейса пуст: канала письма больше нет', async () => {
  await withRunsDir(async () => {
    const { dir, hub } = makeSandbox();
    const structure = makeWorkspace(dir, 'structure');
    const workflow = makeWorkspace(dir, 'workflow');
    const ownBox = path.join(structure, 'exchange');
    fs.mkdirSync(ownBox, { recursive: true });
    const participants = { structure, workflow };
    const first = makeScheduler(structure, { exchange: [hub, ownBox], participants });
    const second = makeScheduler(workflow, { exchange: [hub], participants });
    const storeA = makeStore('own-a');
    const storeB = makeStore('own-b');

    await inStore(storeA, () => first.scheduler.tick(localAt(8, 30)));
    await inStore(storeB, () => second.scheduler.tick(localAt(8, 30)));

    assert.equal(messagesUnder(ownBox).length, 0, 'собственный ящик воркспейса не тронут');
    assert.equal(messagesUnder(hub).length, 0, 'в общий hub ничего не попало');

    await inStore(storeA, () => {
      const rows = new TimekeeperLog().read({ root: structure, now: localAt(8, 30) });
      assert.equal(rows.length, 1, 'активация первого воркспейса записана в его лог');
      assert.equal(rows[0].deliveredVia, 'journal', 'канал — лог, как и у всех без сессии');
    });
    const rows = records(first.runtime, structure);
    assert.equal(rows.length, 1, 'активация первого воркспейса записана');
    assert.equal(rows[0].state, 'done');
    assert.equal(rows[0].deliveredVia, 'journal');
  });
});

/* ------------------------------------------------------------------------- *
 * 3. Ярлыка нет: уведомление всё равно приходит — адресация больше не гейт
 * ------------------------------------------------------------------------- */

await test('без ярлыка уведомление приходит: письма нет, запись лога есть', async () => {
  await withRunsDir(async () => {
    const { dir, hub } = makeSandbox();
    const root = makeWorkspace(dir, 'no-label-workspace');
    const carried = makeScheduler(root, { exchange: [hub] });
    const store = makeStore('no-label');

    await inStore(store, () => carried.scheduler.tick(localAt(8, 30)));
    assert.equal(messagesUnder(hub).length, 0, 'письмо в hub не пишется — адрес не нужен');

    await inStore(store, () => {
      const rows = new TimekeeperLog().read({ root, now: localAt(8, 30) });
      assert.equal(rows.length, 1, 'уведомление в логе, а не потеряно из-за адресата');
      assert.equal(rows[0].text, WARN_TEXT);
      assert.equal(rows[0].deliveredVia, 'journal');
      assert.match(rows[0].reason, /нет живой сессии координатора/u);
    });

    const rows = records(carried.runtime, root);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].deliveredVia, 'journal');
  });
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('TIMEKEEPER-ADDRESSING TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
