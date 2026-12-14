/**
 * Задание 0408: перечитывание файла прогонов сливает известные записи.
 *
 * Путь записи (persist) сливает запись файла с известной через mergeRecords, а
 * путь перечитывания (ensureLoaded) известный ключ пропускал целиком: финальная
 * версия того же прогона от другого писателя оставалась невидимой, пока процесс
 * жив (нашли ревью 0406, R1). Теперь известный ключ тоже сливается, и запись
 * файла — «другая» сторона слияния. Правило старшинства (preferNewer) и перенос
 * ack при этом не меняются:
 *   - running в памяти и done в файле с более поздним обновлением — побеждает done;
 *   - done в памяти с более поздним обновлением и running в файле — побеждает память;
 *   - более старый файл не затирает живую запись процесса;
 *   - точный тай (равные updatedAt и одинаковое состояние) — побеждает запись процесса;
 *   - ack из файла переходит в победителя, если своего ack у него нет;
 *   - окно 200 записей и счётчик фактических чтений (runStoreStats) целы.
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

/** Окно памяти и обрезки при записи — одно и то же число (задание 0406). */
const WINDOW = 200;

function scratch() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pg-runs-merge-'));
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
  fs.writeFileSync(file, JSON.stringify(rows, null, 2) + '\n', 'utf8');
  return file;
}

/** Явный сдвиг mtime файла: только так перечитывание по отпечатку доказуемо. */
function bumpMtime(file, byMs = 60000) {
  const shifted = new Date(Date.now() + byMs);
  fs.utimesSync(file, shifted, shifted);
  return fs.statSync(file).mtimeMs;
}

function byNode(runs, node) {
  return runs.find((run) => run.node === node);
}

test('0408: running в памяти и done в файле с более поздним обновлением — побеждает done', () => {
  const dir = scratch();
  const project = projectIn(dir);
  const runtime = createGraphRuntime({ roots: [project], runsDir: dir });
  noteRun(runtime, {
    root: project, node: 'worker', state: 'running', since: 1000,
    updatedAt: 5000, childId: 'c1',
  });
  assert.equal(byNode(listRuns(runtime, project), 'worker').state, 'running', 'живой прогон в памяти');

  /* Другой писатель завершил тот же прогон: файл изменён и новее памяти. */
  const file = writeStore(runtime, project, [
    row(project, 'worker', 'done', 1000, { updatedAt: 9000, finishedAt: 9500, childId: 'c1' }),
  ]);
  bumpMtime(file);

  const runs = listRuns(runtime, project);
  const worker = byNode(runs, 'worker');
  assert.equal(runs.length, 1, 'тот же прогон не задвоился');
  assert.equal(worker.state, 'done', 'финальное состояние из файла видно без перезапуска');
  assert.equal(worker.updatedAt, 9000, 'побеждает более позднее обновление');
  assert.equal(worker.finishedAt, 9500, 'поле финала перешло из файла');
  assert.equal(worker.since, 1000, 'срок запуска не съехал');
  assert.equal(worker.childId, 'c1', 'прочие поля записи сохранены');
  assert.equal(runStoreStats(runtime).loads, 2, 'изменённый файл прочитан ровно ещё раз');
});

test('0408: done в памяти с более поздним обновлением и running в файле — побеждает память', () => {
  const dir = scratch();
  const project = projectIn(dir);
  const runtime = createGraphRuntime({ roots: [project], runsDir: dir });
  noteRun(runtime, {
    root: project, node: 'worker', state: 'done', since: 2000,
    updatedAt: 9000, finishedAt: 9500,
  });

  /* Файл повторяет тот же ключ устаревшим running: живая запись не должна проиграть. */
  const file = writeStore(runtime, project, [
    row(project, 'worker', 'running', 2000, { updatedAt: 1000 }),
  ]);
  bumpMtime(file);

  /*
   * Счётчик чтений проверяется явно, а не через промежуточный вызов внутри
   * byNode (R2 задания 0408): до файла читать было нечего, после единственного
   * listRuns — ровно одно чтение.
   */
  assert.equal(runStoreStats(runtime).loads, 0, 'до первого чтения файла счётчик пуст');
  const loaded = listRuns(runtime, project);
  assert.equal(runStoreStats(runtime).loads, 1, 'первое чтение файла посчитано: loads === 1');
  const worker = byNode(loaded, 'worker');
  assert.equal(worker.state, 'done', 'финал памяти не снят более старым running из файла');
  assert.equal(worker.updatedAt, 9000, 'более позднее обновление памяти сохранено');
  assert.equal(worker.finishedAt, 9500);
});

test('0408: точный тай — та же запись в памяти и в файле, побеждает запись процесса', () => {
  const dir = scratch();
  const project = projectIn(dir);
  const runtime = createGraphRuntime({ roots: [project], runsDir: dir });
  noteRun(runtime, {
    root: project, node: 'worker', state: 'done', since: 4000,
    updatedAt: 8000, finishedAt: 8100, message: 'тело процесса',
  });

  /*
   * Другой писатель оставил ту же запись: равные updatedAt и то же состояние.
   * Тело победителя различимо намеренно — на равных полях проверка молчала бы
   * о том, кто выиграл, и гарантия держалась бы только порядком аргументов
   * mergeRecords, а не правилом старшинства.
   */
  const file = writeStore(runtime, project, [
    row(project, 'worker', 'done', 4000, {
      updatedAt: 8000, finishedAt: 8100, message: 'тело файла',
    }),
  ]);
  bumpMtime(file);

  const loaded = listRuns(runtime, project);
  assert.equal(runStoreStats(runtime).loads, 1, 'файл перечитан ровно один раз: тай проверен');
  assert.equal(loaded.length, 1, 'запись не задвоилась при тае');
  const worker = byNode(loaded, 'worker');
  assert.equal(worker.state, 'done', 'состояние тая то же');
  assert.equal(worker.updatedAt, 8000, 'момент тая тот же');
  assert.equal(worker.finishedAt, 8100, 'финал победителя сохранён');
  assert.equal(worker.message, 'тело процесса', 'при точном тае побеждает запись процесса');

  /* Чтение не пишет: файл остаётся как был, тай решается только в памяти. */
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(onDisk.length, 1, 'файл не получил вторую запись');
  assert.equal(onDisk[0].message, 'тело файла', 'перечитывание не переписывает файл');
});

test('0408: более старый файл не затирает живую запись процесса', () => {
  const dir = scratch();
  const project = projectIn(dir);
  const runtime = createGraphRuntime({ roots: [project], runsDir: dir });
  noteRun(runtime, {
    root: project, node: 'worker', state: 'done', since: 500,
    updatedAt: 9000, finishedAt: 9100,
  });

  /* То же состояние, но файл старше: побеждает память (preferNewer не переписан). */
  const file = writeStore(runtime, project, [
    row(project, 'worker', 'done', 500, { updatedAt: 1000, finishedAt: 1100, message: 'старое' }),
  ]);
  bumpMtime(file);

  const worker = byNode(listRuns(runtime, project), 'worker');
  assert.equal(worker.state, 'done');
  assert.equal(worker.updatedAt, 9000, 'старый файл не затирает живую запись процесса');
  assert.equal(worker.finishedAt, 9100, 'поле финала осталось из памяти');
  assert.equal(worker.message, undefined, 'тело победителя не смешано со старым файлом');
});

test('0408: ack из файла переходит в победившую запись, если у неё своего ack нет', () => {
  const dir = scratch();
  const project = projectIn(dir);
  const runtime = createGraphRuntime({ roots: [project], runsDir: dir });
  const delivered = 'threads/critic-report/letter.md';
  noteRun(runtime, {
    root: project, node: 'workflow', kind: 'exchange', since: 3000,
    state: 'done', updatedAt: 9000, delivered,
  });

  /* Подтверждение записал другой процесс: оно факт о письме, а не о прогоне. */
  const file = writeStore(runtime, project, [
    row(project, 'workflow', 'done', 3000, {
      kind: 'exchange', updatedAt: 4000, delivered,
      ack: 'threads/critic-report/ack.md',
      ackAt: '2026-11-28T06:00:00+03:00',
      ackBy: 'judge',
      ackByAddressee: 'worker',
    }),
  ]);
  bumpMtime(file);

  const workflow = byNode(listRuns(runtime, project), 'workflow');
  assert.equal(workflow.updatedAt, 9000, 'побеждает более свежая запись памяти');
  assert.equal(workflow.delivered, delivered, 'тело победителя сохранено');
  assert.equal(workflow.ack, 'threads/critic-report/ack.md', 'ack не потерян при слиянии');
  assert.equal(workflow.ackAt, '2026-11-28T06:00:00+03:00', 'время подтверждения перешло');
  assert.equal(workflow.ackBy, 'judge', 'кто ответил, перешло');
  assert.equal(workflow.ackByAddressee, 'worker', 'адресат ответа перешёл');

  /* Свой ack победителя не подменяется чужим. */
  const second = createGraphRuntime({ roots: [project], runsDir: dir });
  noteRun(second, {
    root: project, node: 'workflow', kind: 'exchange', since: 3001,
    state: 'done', updatedAt: 9000, delivered,
    ack: 'threads/critic-report/own-ack.md', ackAt: '2026-11-28T06:05:00+03:00',
  });
  const secondFile = writeStore(second, project, [
    row(project, 'workflow', 'done', 3001, {
      kind: 'exchange', updatedAt: 4000, delivered, ack: 'threads/critic-report/other-ack.md',
    }),
  ]);
  bumpMtime(secondFile);
  assert.equal(byNode(listRuns(second, project), 'workflow').ack,
    'threads/critic-report/own-ack.md', 'свой ack победителя сильнее чужого');
});

test('0408: окно 200 и счётчик чтений не сломаны, слияние видно по runStoreStats', () => {
  const dir = scratch();
  const project = projectIn(dir);
  const runtime = createGraphRuntime({ roots: [project], runsDir: dir });
  const first = [];
  for (let index = 1; index <= 250; index += 1) {
    first.push(row(project, 'node-' + index, 'done', index, { updatedAt: 1000 + index }));
  }
  const file = writeStore(runtime, project, first);
  const loaded = listRuns(runtime, project);
  assert.equal(loaded.length, WINDOW, 'в памяти окно, а не весь файл');
  assert.equal(runStoreStats(runtime).loads, 1, 'первое чтение посчитано');
  assert.equal(Math.min(...loaded.map((run) => run.since)), 51, 'окно начинается с 51-й записи');

  /* Другой писатель обновил известный ключ и дописал свежий прогон. */
  const second = first.map((item) => (item.since === 250
    ? row(project, 'node-250', 'error', 250, { updatedAt: 9999, finishedAt: 9999, message: 'сломалось' })
    : item));
  second.push(row(project, 'fresh', 'done', 260, { updatedAt: 5000, finishedAt: 5100 }));
  writeStore(runtime, project, second);
  bumpMtime(file);

  const reloaded = listRuns(runtime, project);
  assert.equal(runStoreStats(runtime).loads, 2, 'перечитывание изменённого файла видно по счётчику');
  assert.equal(reloaded.length, WINDOW, 'окно остаётся окном и после слияния');
  assert.equal(byNode(reloaded, 'node-250').state, 'error', 'слияние известного ключа видно');
  assert.equal(byNode(reloaded, 'node-250').message, 'сломалось');
  assert.equal(reloaded[0].node, 'fresh', 'свежий прогон другой стороны в окне первым');
  assert.equal(reloaded.some((run) => run.since === 51), false, 'вытесненная запись не вернулась');
  assert.equal(Math.min(...reloaded.map((run) => run.since)), 52, 'окно сдвинулось на одну запись');

  /* Неизменный файл — снова кэш, а не чтение на каждый вызов. */
  assert.deepEqual(listRuns(runtime, project), reloaded, 'повторный вызов отдаёт то же окно');
  assert.equal(runStoreStats(runtime).loads, 2, 'неизменный файл повторно не читается');
});

if (failures.length > 0) {
  console.log('RUNS-MERGE TEST FAILED: ' + passed + '/' + (passed + failures.length));
  for (const failure of failures) {
    console.log('FAIL ' + failure.name);
    console.log('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
  }
  process.exit(1);
}
console.log('RUNS-MERGE TEST OK: ' + passed + '/' + passed);
