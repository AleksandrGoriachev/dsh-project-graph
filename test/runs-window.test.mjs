/**
 * Задание 0406: окно чтения прогонов и кэш по отпечатку файла.
 *
 * Стор читается панелью и наблюдателем обмена часто, а файл долгоживущего
 * корня бывает на тысячи записей. После правки lib/runs.js:
 *   - в память попадает только окно MAX_RECORDS_PER_ROOT (200) самых свежих
 *     записей корня — то же число, которым обрезка при записи ограничивает файл;
 *   - файл перечитывается только когда изменился его отпечаток (mtimeMs+size),
 *     а не один раз за жизнь процесса и не на каждый вызов;
 *   - после починки устаревших running отпечаток пересчитывается, иначе
 *     следующий вызов читал бы только что переписанный файл снова;
 *   - runStoreStats(runtime).loads считает фактические чтения: без счётчика
 *     кэш нечем доказать.
 *
 * Весь тест изолирован через runtime.runsDir (createGraphRuntime) во временном
 * каталоге; настоящее хранилище ~/.dsh не читается и не меняется.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { listRuns, noteRun, runFilePath, runStoreStats } from '../lib/runs.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try {
    body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

/** Окно памяти и обрезки при записи — одно и то же число (task.md, п.1). */
const WINDOW = 200;

function scratch() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pg-runs-window-'));
}

function projectIn(dir, name = 'project') {
  const project = path.join(dir, name);
  fs.mkdirSync(project, { recursive: true });
  return project;
}

/** Запись прогона, как её оставил бы прежний процесс или другой писатель. */
function row(root, node, state, since, extra = {}) {
  return { root, node, state, since, ...extra };
}

/** Положить файл прогонов корня, минуя стор: так выглядит файл на диске. */
function writeStore(runtime, root, rows) {
  const file = runFilePath(runtime, root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof rows === 'string' ? rows : JSON.stringify(rows, null, 2) + '\n', 'utf8');
  return file;
}

/** Явный сдвиг mtime файла: только так кэш по отпечатку доказуем. */
function bumpMtime(file, byMs = 60000) {
  const shifted = new Date(Date.now() + byMs);
  fs.utimesSync(file, shifted, shifted);
  return fs.statSync(file).mtimeMs;
}

function bytes(file) {
  return fs.readFileSync(file, 'utf8');
}

/** Перехват предупреждений: отсутствующий и битый файл предупреждать не должны. */
function captureWarnings(body) {
  const warnings = [];
  const saved = console.warn;
  try {
    console.warn = (message) => warnings.push(String(message));
    body();
  } finally {
    console.warn = saved;
  }
  return warnings;
}

test('0406: файл на 500 записей — в памяти окно 200 самых свежих по since', () => {
  const dir = scratch();
  const project = projectIn(dir);
  const runtime = createGraphRuntime({ roots: [project], runsDir: dir });
  const rows = [];
  for (let index = 1; index <= 500; index += 1) {
    rows.push(row(project, 'node-' + index, 'done', index, { finishedAt: index + 1000 }));
  }
  writeStore(runtime, project, rows);
  assert.equal(runStoreStats(runtime).loads, 0, 'до первого чтения файл не читался');

  const runs = listRuns(runtime, project);
  assert.equal(runs.length, WINDOW, 'в памяти только окно, а не весь файл');
  assert.equal(runStoreStats(runtime).loads, 1, 'первое чтение файла посчитано');

  /* Порядок listRuns — по since по убыванию; окно — 200 самых свежих. */
  assert.deepEqual(runs.map((run) => run.since),
    Array.from({ length: WINDOW }, (_, index) => 500 - index),
    'окно начинается с самой свежей записи и идёт по since');
  assert.equal(Math.min(...runs.map((run) => run.since)), 301, 'записи старше окна в память не попали');
  assert.equal(runs.find((run) => run.since === 300), undefined, 'запись на границе окна отброшена');
  assert.equal(runs[0].finishedAt, 1500, 'поля записи сохранены');

  /* Повторное чтение неизменного файла ничего не читает. */
  assert.deepEqual(listRuns(runtime, project), runs, 'повторное чтение отдаёт то же окно');
  assert.equal(runStoreStats(runtime).loads, 1, 'неизменный файл повторно не читается');
});

test('0406: изменённый файл виден следующему чтению, неизменный — из памяти', () => {
  const dir = scratch();
  const project = projectIn(dir);
  const runtime = createGraphRuntime({ roots: [project], runsDir: dir });
  writeStore(runtime, project, [row(project, 'worker', 'done', 100, { finishedAt: 200 })]);
  const before = listRuns(runtime, project);
  assert.equal(before.length, 1);
  assert.equal(runStoreStats(runtime).loads, 1);

  /* Другой процесс дописал прогон: файл изменился, и это видно. */
  const added = row(project, 'judge', 'error', 900, { finishedAt: 950, message: 'сломалось' });
  const file = writeStore(runtime, project, [
    row(project, 'worker', 'done', 100, { finishedAt: 200 }),
    added,
  ]);
  const stamped = bumpMtime(file);
  const after = listRuns(runtime, project);
  assert.equal(after.length, 2, 'новая запись видна без перезапуска');
  assert.equal(after[0].node, 'judge', 'свежая запись первая');
  assert.equal(after[0].message, 'сломалось');
  assert.equal(runStoreStats(runtime).loads, 2, 'изменённый файл прочитан ровно ещё раз');
  assert.equal(fs.statSync(file).mtimeMs, stamped, 'чтение не переписывает файл');

  /* И снова неизменный файл — кэш. */
  assert.equal(listRuns(runtime, project).length, 2);
  assert.equal(runStoreStats(runtime).loads, 2, 'после изменения кэш снова работает');
});

test('0406: битый JSON — пустой список и никаких исключений', () => {
  const dir = scratch();
  const project = projectIn(dir);
  const runtime = createGraphRuntime({ roots: [project], runsDir: dir });
  const file = writeStore(runtime, project, '{ это не JSON ');

  let runs = null;
  const warnings = captureWarnings(() => {
    runs = listRuns(runtime, project);
  });
  assert.deepEqual(runs, [], 'битый файл — пустая история');
  assert.deepEqual(warnings, [], 'битый файл не предупреждает: он чинится пустой историей');
  assert.equal(runStoreStats(runtime).loads, 1, 'битый файл всё равно прочитан один раз');
  assert.deepEqual(listRuns(runtime, project), [], 'повторный вызов не бросает');
  assert.equal(runStoreStats(runtime).loads, 1, 'битый файл повторно не читается');

  /* Починенный файл — новый отпечаток, и запись видна. */
  writeStore(runtime, project, [row(project, 'worker', 'done', 7, { finishedAt: 8 })]);
  bumpMtime(file);
  const fixed = listRuns(runtime, project);
  assert.equal(fixed.length, 1, 'починенный файл прочитан');
  assert.equal(fixed[0].node, 'worker');
  assert.equal(runStoreStats(runtime).loads, 2);
});

test('0406: чужие корни, записи без node и мусор отбрасываются', () => {
  const dir = scratch();
  const own = projectIn(dir, 'own');
  const foreign = projectIn(dir, 'foreign');
  const runtime = createGraphRuntime({ roots: [own, foreign], runsDir: dir });
  const foreignRow = row(foreign, 'judge', 'done', 50, { finishedAt: 60 });
  writeStore(runtime, own, [
    row(own, 'worker', 'done', 100, { finishedAt: 110 }),
    foreignRow,
    row(own, '', 'done', 120),
    { root: own, node: 'no-since', state: 'done' },
    null,
    'мусор',
  ]);

  const ownRuns = listRuns(runtime, own);
  assert.deepEqual(ownRuns.map((run) => run.node).sort(), ['no-since', 'worker'],
    'чужая запись и запись без node в память не попали');
  assert.equal(ownRuns.filter((run) => run.root === foreign).length, 0, 'чужой корень не виден');
  assert.equal(listRuns(runtime).filter((run) => run.root === foreign).length, 0,
    'в памяти процесса чужих записей нет');
  assert.equal(listRuns(runtime).length, 2, 'мусор в памяти не осел');
  assert.equal(fs.existsSync(runFilePath(runtime, foreign)), false, 'файл чужого корня не создан');
});

test('0406: running из файла по-прежнему закрывается ошибкой при первом чтении', () => {
  const dir = scratch();
  const project = projectIn(dir);
  const runtime = createGraphRuntime({ roots: [project], runsDir: dir });
  const file = writeStore(runtime, project, [
    row(project, 'judge', 'running', 100, { childId: 'child-1' }),
    row(project, 'worker', 'done', 200, { finishedAt: 300 }),
  ]);

  const runs = listRuns(runtime, project);
  const judge = runs.find((run) => run.node === 'judge');
  assert.equal(judge.state, 'error', 'running от умершего процесса не живой прогон');
  assert.match(judge.message, /перезапуск/iu, 'причина названа перезапуском');
  assert.equal(judge.since, 100, 'срок запуска не съехал');
  assert.equal(judge.childId, 'child-1', 'прочие поля записи сохранены');
  assert.deepEqual(runs.find((run) => run.node === 'worker'),
    row(project, 'worker', 'done', 200, { finishedAt: 300 }), 'запись done не тронута');

  /* Починка переписала файл: отпечаток пересчитан, второй вызов не читает его. */
  assert.equal(runStoreStats(runtime).loads, 1, 'первое чтение посчитано');
  assert.equal(listRuns(runtime, project).find((run) => run.node === 'judge').state, 'error',
    'в памяти тоже error: узел свободен');
  assert.equal(runStoreStats(runtime).loads, 1, 'переписанный починкой файл повторно не читается');
  const disk = JSON.parse(bytes(file));
  assert.equal(disk[0].state, 'error', 'починка записана в файл');
  assert.match(disk[0].message, /перезапуск/iu);
  assert.deepEqual(disk[1], row(project, 'worker', 'done', 200, { finishedAt: 300 }),
    'порядок и прочие записи файла прежние');
  assert.equal(fs.existsSync(file + '.lock'), false, 'замок снят после починки');
});

test('0406: отсутствующий файл — пустой список без предупреждения', () => {
  const dir = scratch();
  const project = projectIn(dir);
  const runtime = createGraphRuntime({ roots: [project], runsDir: dir });
  const file = runFilePath(runtime, project);
  assert.equal(fs.existsSync(file), false, 'файла ещё нет');

  let runs = null;
  const warnings = captureWarnings(() => {
    runs = listRuns(runtime, project);
  });
  assert.deepEqual(runs, [], 'нет файла — пустая история');
  assert.deepEqual(warnings, [], 'отсутствие файла не предупреждает');
  assert.equal(runStoreStats(runtime).loads, 0, 'читать было нечего');
  assert.deepEqual(listRuns(runtime, project), [], 'и во второй раз тоже пусто');
  assert.equal(runStoreStats(runtime).loads, 0);

  /* Файл появился (другой процесс записал): кэш не прячет его. */
  writeStore(runtime, project, [row(project, 'worker', 'done', 5, { finishedAt: 6 })]);
  const runsNow = listRuns(runtime, project);
  assert.equal(runsNow.length, 1, 'появившийся файл прочитан');
  assert.equal(runsNow[0].node, 'worker');
  assert.equal(runStoreStats(runtime).loads, 1);
});

test('0406: старые записи не возвращаются следующей записью', () => {
  const dir = scratch();
  const project = projectIn(dir);
  const runtime = createGraphRuntime({ roots: [project], runsDir: dir });
  const rows = [];
  for (let index = 1; index <= 500; index += 1) {
    rows.push(row(project, 'node-' + index, 'done', index, { finishedAt: index + 1000 }));
  }
  const file = writeStore(runtime, project, rows);
  assert.equal(listRuns(runtime, project).length, WINDOW, 'загружено окно');

  /* Новый прогон: окно сдвигается, самые старые из памяти уходят навсегда. */
  noteRun(runtime, { root: project, node: 'fresh', state: 'done', since: 600, finishedAt: 700 });
  const runs = listRuns(runtime, project);
  assert.equal(runs.length, WINDOW, 'память держит окно и после записи');
  assert.equal(runs[0].node, 'fresh', 'свежая запись в окне');
  assert.equal(runs.filter((run) => run.since === 301).length, 0, 'вытесненная запись не вернулась из файла');

  const disk = JSON.parse(bytes(file));
  assert.equal(disk.length, WINDOW, 'файл обрезан тем же окном при записи');
  assert.equal(disk.some((item) => item.since === 301), false, 'старой записи нет и в файле');
  assert.equal(disk.some((item) => item.since === 600), true, 'новый прогон записан');

  /* Новый runtime читает тот же результат: вытесненное не воскресает. */
  const restarted = createGraphRuntime({ roots: [project], runsDir: dir });
  const reloaded = listRuns(restarted, project);
  assert.equal(reloaded.length, WINDOW, 'после перезапуска окно прежнее');
  assert.equal(reloaded.some((run) => run.since === 301), false, 'вытесненная запись не воскресла');
  assert.equal(runStoreStats(restarted).loads, 1, 'новый runtime читает файл один раз');
});

if (failures.length > 0) {
  console.log('RUNS-WINDOW TEST FAILED: ' + (passed + failures.length - failures.length)
    + '/' + (passed + failures.length));
  for (const failure of failures) {
    console.log('FAIL ' + failure.name);
    console.log('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
  }
  process.exit(1);
}
console.log('RUNS-WINDOW TEST OK: ' + passed + '/' + passed);
