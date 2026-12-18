#!/usr/bin/env node
/**
 * 0750: таймкипер уведомляет по живой модели координатора и только по
 * покрывающей её записи monitor. 0588 (одно письмо на каждую запись) отменён
 * в части чужих моделей: координатор A при активном окне B больше ничего не
 * получает, одновременные окна A и B дают одно уведомление A.
 *
 * Прямые проверки timekeeperNoticesAt на подменённых часах: модель названа в
 * тексте, непокрытие модели координатора — одно на тик; пустой и битый монитор
 * не ломают соседние. Тики через настоящий планировщик доказывают текст в
 * журнале таймкипера; хранилище и прогоны — временные каталоги
 * (DSH_PROJECT_GRAPH_STORE, PG_RUNS_DIR), настоящий ~/.dsh не трогается.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createScheduler } from '../lib/scheduler.js';
import { TimekeeperLog } from '../lib/timekeeper-log.js';
import { timekeeperNoticeAt, timekeeperNoticesAt } from '../lib/timekeeper-notice.js';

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

/** Локальное «сегодня» — пояс машины, как у периодов монитора. */
const localAt = (hour, minute, day = 6) => new Date(2026, 10, day, hour, minute);
const period = (start, end) => ({ start, end, leadMinutes: 30 });
const record = (model, periods) => ({ provider: 'opencode', model, periods });
const A = record('model-a', [period('09:00', '13:00')]);
const B = record('model-b', [period('14:00', '18:00')]);
const COORDINATOR_A = { provider: 'opencode', model: 'model-a' };
const COORDINATOR_B = { provider: 'opencode', model: 'model-b' };

/** Тик настоящего планировщика: журнал таймкипера на временных каталогах. */
async function journalAt(monitor, at, coordinator = COORDINATOR_A) {
  const previous = { store: process.env.DSH_PROJECT_GRAPH_STORE, runs: process.env.PG_RUNS_DIR };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0750-'));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0750-store-'));
  const runs = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0750-runs-'));
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  process.env.PG_RUNS_DIR = runs;
  try {
    fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
    fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
      version: 1,
      nodes: [
        { id: 'coordinator', role: 'координатор', ...coordinator },
        { id: 'keeper', role: 'тайм-менеджер', monitor },
      ],
    }));
    const scheduler = createScheduler({
      runtime: createGraphRuntime({ roots: [root] }),
      getAgents: () => ({ roots: () => [] }),
      getActivity: () => new Map(),
      getParent: () => ({ id: 'parent-1' }),
      logger: { warn() {} },
      now: () => at,
    });
    await scheduler.tick(at);
    return new TimekeeperLog({ logger: { warn() {} } }).read({ root, now: at });
  } finally {
    if (previous.store === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous.store;
    if (previous.runs === undefined) delete process.env.PG_RUNS_DIR;
    else process.env.PG_RUNS_DIR = previous.runs;
    /* 0750: свои временные каталоги убираются после прогона. */
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(store, { recursive: true, force: true });
    fs.rmSync(runs, { recursive: true, force: true });
  }
}

/* (а) 09:05: окно A идёт, B ещё далеко — одно start-письмо для A. */
await test('0750: тик 09:05 — одно start-уведомление для A', async () => {
  const rows = await journalAt([A, B], localAt(9, 5));
  assert.equal(rows.length, 1, 'одно уведомление на тик: ' + JSON.stringify(rows));
  assert.equal(rows[0].phase, 'start');
  assert.equal(rows[0].text, 'останов включён с 09:00 до 13:00 для opencode/model-a');
  assert.equal(rows[0].start, '09:00');
  assert.equal(rows[0].end, '13:00');
});

/* (б) 14:05: окно A прошло, идёт B — координатор A молчит; координатор B получает своё B. */
await test('0750: тик 14:05 — чужое окно B не уведомляет A, а B получает одно письмо', async () => {
  const rowsA = await journalAt([A, B], localAt(14, 5));
  assert.deepEqual(rowsA, [], 'координатор A не получает окно чужой модели: ' + JSON.stringify(rowsA));
  assert.deepEqual(timekeeperNoticesAt([A, B], COORDINATOR_A, localAt(14, 5)), [],
    'прямой расчёт: у A нет активного окна');
  const rowsB = await journalAt([A, B], localAt(14, 5), COORDINATOR_B);
  assert.equal(rowsB.length, 1, 'одно уведомление для B: ' + JSON.stringify(rowsB));
  assert.equal(rowsB[0].phase, 'start');
  assert.match(rowsB[0].text, /model-b/u, 'модель B названа: ' + rowsB[0].text);
  assert.doesNotMatch(rowsB[0].text, /model-a/u, 'A в письме B нет: ' + rowsB[0].text);
  assert.equal(rowsB[0].start, '14:00');
});

/* (в) Одновременные окна A и B — координатор A получает ровно одно уведомление A. */
await test('0750: одновременные окна A и B — одно уведомление A, а не два', async () => {
  const both = [record('model-a', [period('09:00', '13:00')]), record('model-b', [period('09:00', '13:00')])];
  const notices = timekeeperNoticesAt(both, COORDINATOR_A, localAt(9, 0));
  assert.equal(notices.length, 1, 'одно уведомление на координатора: ' + JSON.stringify(notices.map((n) => n.text)));
  assert.equal(notices[0].phase, 'start');
  assert.equal(notices[0].entry, both[0], 'уведомление принадлежит записи A');
  assert.match(notices[0].text, /opencode\/model-a/u, 'модель A названа: ' + notices[0].text);
  assert.doesNotMatch(notices[0].text, /model-b/u, 'чужая модель B не названа: ' + notices[0].text);
  const noticesB = timekeeperNoticesAt(both, COORDINATOR_B, localAt(9, 0));
  assert.equal(noticesB.length, 1, 'для координатора B — своё одно: ' + JSON.stringify(noticesB));
  assert.equal(noticesB[0].entry, both[1], 'уведомление принадлежит записи B');
  const rows = await journalAt(both, new Date(localAt(9, 0).getTime() + 30_000));
  assert.equal(rows.length, 1, 'одно уведомление в тике: ' + JSON.stringify(rows.map((row) => row.text)));
  assert.match(rows[0].text, /model-a/u);
  assert.doesNotMatch(rows[0].text, /model-b/u, 'чужое окно B не доставлено');
});

/* (г) Координатор с моделью C, которой нет в мониторе — одно uncovered. */
await test('0750: модель C не покрыта — ровно одно uncovered', () => {
  const notices = timekeeperNoticesAt([A, B], { provider: 'opencode', model: 'model-c' }, localAt(8, 0));
  assert.equal(notices.length, 1, 'одно непокрытие: ' + JSON.stringify(notices));
  assert.equal(notices[0].phase, 'uncovered');
  assert.equal(notices[0].text, 'монитор не покрывает модель координатора: opencode/model-c');
  assert.match(notices[0].key, /^uncovered\u0000opencode\u0000model-c\u0000/u, 'ключ называет модель');
  /* Одна чужая запись, окно уже идёт — прежнее «непокрытие», без догоняющего письма. */
  const lone = timekeeperNoticeAt([record('model-x', [period('09:00', '13:00')])],
    { provider: 'opencode', model: 'model-c' }, localAt(9, 5));
  assert.equal(lone.phase, 'uncovered', 'одна запись без совпадения — uncovered');
});

/* (д) Пустой монитор молчит; запись без модели не мешает остальным. */
await test('0750: пустой и битый монитор не ломают соседние записи', () => {
  assert.deepEqual(timekeeperNoticesAt([], COORDINATOR_A, localAt(9, 0)), [], 'пустой — тишина');
  assert.deepEqual(timekeeperNoticesAt(undefined, COORDINATOR_A, localAt(9, 0)), [], 'нет поля — тишина');
  const mixed = [A, record('', [period('09:00', '13:00')]), { provider: 'opencode', model: 'model-x', periods: [] }];
  const notices = timekeeperNoticesAt(mixed, COORDINATOR_A, localAt(9, 0));
  assert.equal(notices.length, 1, 'битые записи пропущены: ' + JSON.stringify(notices));
  assert.equal(notices[0].entry, mixed[0], 'уведомление принадлежит записи A');
  assert.equal(notices[0].text, 'останов включён с 09:00 до 13:00', 'одна запись — прежний текст');
});

/* (е) timekeeperNoticeAt — первое уведомление списка (совместимость). */
await test('0750: timekeeperNoticeAt возвращает первое уведомление', () => {
  const single = [A];
  const one = timekeeperNoticeAt(single, COORDINATOR_A, localAt(9, 0));
  assert.equal(one.phase, 'start');
  assert.equal(one.text, 'останов включён с 09:00 до 13:00', 'одиночная запись — прежний текст');
  assert.deepEqual(one, timekeeperNoticesAt(single, COORDINATOR_A, localAt(9, 0))[0], 'та же запись, что первая в списке');
  const multi = timekeeperNoticesAt([A, B], COORDINATOR_A, localAt(9, 0));
  assert.deepEqual(timekeeperNoticeAt([A, B], COORDINATOR_A, localAt(9, 0)), multi[0], 'обёртка — первое из списка');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('ПРОВАЛ: ' + failure.name);
  console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
}
console.log('TIMEKEEPER MULTI MODEL ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
