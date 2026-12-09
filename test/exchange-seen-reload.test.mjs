/**
 * 0458: память вручений — файл, а не снимок процесса.
 *
 * Сторож обязан перечитывать память при изменении файла (сравнение mtime+size),
 * а не только на старте: внешняя правка подхватывается без перезапуска. Битый
 * файл не обнуляет память молча — прежние отметки остаются, причина названа в
 * журнале сторожа. Здесь же закреплены union (внешний файл не стирает отметки
 * процесса), появление файла после старта и прежняя миграция 0280.
 *
 * Стенд изолирован: HOME/USERPROFILE и DSH_PROJECT_GRAPH_STORE — временные
 * каталоги, склад прогонов тоже временный; настоящий ~/.dsh только читается для
 * сверки до/после.
 *
 *   node test/exchange-seen-reload.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const realHome = process.env.HOME || os.homedir();
const realStore = path.join(realHome, '.dsh', 'project-graph');
const realBefore = directoryNames(realStore);

const tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0458-seen-home-'));
const tempStore = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0458-seen-store-'));
const previousEnv = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
  STORE: process.env.DSH_PROJECT_GRAPH_STORE,
};
process.env.HOME = tempHome;
process.env.USERPROFILE = tempHome;
process.env.DSH_PROJECT_GRAPH_STORE = tempStore;

const { createExchangeWatcher } = await import('../lib/exchange-watch.js');

let passed = 0;
const failures = [];
async function atest(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

function directoryNames(dir) {
  try {
    return fs.readdirSync(dir).sort();
  } catch {
    return [];
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A watcher with an explicit memory file; nothing outside the temp tree is written. */
function stand(initial) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0458-seen-run-'));
  const seenFile = path.join(dir, 'exchange-delivered.json');
  if (initial !== undefined) {
    fs.writeFileSync(seenFile, typeof initial === 'string' ? initial : JSON.stringify(initial) + '\n', 'utf8');
  }
  const warnings = [];
  const runtime = {
    allowedRoots: () => [],
    exchange: [],
    participants: {},
    me: null,
    runs: new Map(),
    runsDir: dir,
  };
  const watcher = createExchangeWatcher({
    runtime,
    seenPath: seenFile,
    decisionsPath: path.join(dir, 'exchange-decisions.jsonl'),
    heartbeat: false,
    logger: { warn(message) { warnings.push(String(message)); } },
    getAgents: () => null,
  });
  return { dir, seenFile, warnings, watcher };
}

function writeSeen(file, value) {
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value) + '\n', 'utf8');
}

const memoryWarnings = (warnings) => warnings.filter((line) => /память вручений/u.test(line));

/* ------------------------------------------------------------------ reload */

await atest('c2: внешняя правка памяти подхватывается без перезапуска', async () => {
  const { seenFile, watcher } = stand({ '/a': 111 });
  await watcher.tick();
  assert.equal(watcher.seen.get('/a'), 111, 'старт читает память');
  assert.equal(watcher.seen.has('/b'), false);

  writeSeen(seenFile, { '/a': 111, '/b': 222 });
  await sleep(20);
  await watcher.tick();

  assert.equal(watcher.seen.get('/b'), 222, 'внешняя правка видна следующему проходу');
  assert.equal(watcher.seen.get('/a'), 111, 'прежняя отметка цела');
});

await atest('c2: более свежая внешняя отметка побеждает', async () => {
  const { seenFile, watcher } = stand({ '/a': 111, '/b': 222 });
  await watcher.tick();

  writeSeen(seenFile, { '/a': 999, '/c': 333 });
  await sleep(20);
  await watcher.tick();

  assert.equal(watcher.seen.get('/a'), 999, 'максимум по ключу');
  assert.equal(watcher.seen.get('/c'), 333, 'новый ключ добавлен');
  assert.equal(watcher.seen.get('/b'), 222, 'ключ, которого нет во внешнем файле, не потерян');
});

await atest('c2: битый файл не обнуляет память и называет причину', async () => {
  const { seenFile, warnings, watcher } = stand({ '/a': 111, '/keep': 222 });
  await watcher.tick();
  assert.equal(watcher.seen.size, 2);

  writeSeen(seenFile, '{ broken json');
  await sleep(20);
  await watcher.tick();

  assert.equal(watcher.seen.get('/a'), 111, 'память процесса не обнулена');
  assert.equal(watcher.seen.get('/keep'), 222, 'вторая отметка цела');
  assert.equal(fs.readFileSync(seenFile, 'utf8'), '{ broken json', 'битый файл не перезаписан молча');
  assert.equal(memoryWarnings(warnings).length, 1, 'причина названа один раз: ' + JSON.stringify(warnings));

  await sleep(20);
  await watcher.tick();
  assert.equal(memoryWarnings(warnings).length, 1, 'повторный тик не повторяет предупреждение на тот же файл');
});

await atest('c2: внешний файл-подмножество не стирает отметки процесса', async () => {
  const { seenFile, watcher } = stand({ '/a': 111, '/b': 222 });
  await watcher.tick();

  writeSeen(seenFile, { '/a': 111 });
  await sleep(20);
  await watcher.tick();

  assert.equal(watcher.seen.get('/b'), 222, 'отметка процесса пережила внешнюю урезанную запись');
  const repaired = JSON.parse(fs.readFileSync(seenFile, 'utf8'));
  assert.equal(repaired['/b'], 222, 'union записан обратно в файл');
});

await atest('c2: файл, появившийся после старта, читается без перезапуска', async () => {
  const { seenFile, watcher } = stand(undefined);
  await watcher.tick();
  assert.equal(watcher.seen.size, 0, 'памяти ещё нет');

  writeSeen(seenFile, { '/late': 444 });
  await sleep(20);
  await watcher.tick();
  assert.equal(watcher.seen.get('/late'), 444, 'появившийся файл подхвачен');
});

await atest('c2: удалённый файл не стирает память молча', async () => {
  const { seenFile, warnings, watcher } = stand({ '/a': 111 });
  await watcher.tick();

  fs.rmSync(seenFile, { force: true });
  await sleep(20);
  await watcher.tick();

  assert.equal(watcher.seen.get('/a'), 111, 'память процесса осталась');
  assert.ok(memoryWarnings(warnings).length >= 1, 'пропажа файла названа, а не проглочена');
});

/* ---------------------------------------------------------------- migration */

await atest('c2: прежняя память 0280 всё ещё мигрируется', async () => {
  const { dir, seenFile, watcher } = stand(undefined);
  const legacy = path.join(dir, ['exchange', 'seen.json'].join('-'));
  writeSeen(legacy, { '/legacy': 777 });

  await watcher.tick();

  assert.equal(watcher.seen.get('/legacy'), 777, 'прежняя отметка прочитана');
  assert.equal(fs.readFileSync(seenFile, 'utf8').includes('"\/legacy":777') || JSON.parse(fs.readFileSync(seenFile, 'utf8'))['/legacy'] === 777, true, 'память персистится в новый файл');
  assert.equal(fs.existsSync(path.join(dir, 'exchange-delivered.migrated.json')), true, 'маркер миграции поставлен');
  assert.equal(JSON.parse(fs.readFileSync(legacy, 'utf8'))['/legacy'], 777, 'прежний файл не переписан');
});

/* --------------------------------------------------------------- isolation */

await atest('c2: прогон не создал ничего в настоящем ~/.dsh', () => {
  assert.equal(os.homedir(), tempHome, 'дом процесса — временный каталог стенда');
  assert.equal(process.env.DSH_PROJECT_GRAPH_STORE, tempStore, 'склад проекта — временный каталог стенда');
  const realAfter = directoryNames(realStore);
  const created = realAfter.filter((name) => !realBefore.includes(name));
  const ours = created.filter((name) => /0458/u.test(name));
  assert.deepEqual(ours, [], 'в настоящем складе не появилось каталогов стенда: ' + JSON.stringify(ours));
});

/* -------------------------------------------------------------------- итог */

if (previousEnv.HOME === undefined) delete process.env.HOME;
else process.env.HOME = previousEnv.HOME;
if (previousEnv.USERPROFILE === undefined) delete process.env.USERPROFILE;
else process.env.USERPROFILE = previousEnv.USERPROFILE;
if (previousEnv.STORE === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
else process.env.DSH_PROJECT_GRAPH_STORE = previousEnv.STORE;

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.error('SEEN RELOAD TEST FAIL: ' + passed + '/' + (passed + failures.length));
  process.exit(1);
}
console.log('SEEN RELOAD TEST OK: ' + passed + '/' + passed);
