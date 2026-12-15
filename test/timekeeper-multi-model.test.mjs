#!/usr/bin/env node
/**
 * 0588: один таймкипер — расписания НЕСКОЛЬКИХ моделей.
 *
 * Прямые проверки timekeeperNoticesAt на подменённых часах: каждая запись
 * monitor живёт своим окном, письмо — на каждое активное окно, модель названа в
 * тексте; непокрытие модели координатора — одно на тик; пустой и битый монитор
 * не ломают соседние. Два тика через настоящий планировщик доказывают текст в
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

/** Тик настоящего планировщика: журнал таймкипера на временных каталогах. */
async function journalAt(monitor, at) {
  const previous = { store: process.env.DSH_PROJECT_GRAPH_STORE, runs: process.env.PG_RUNS_DIR };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0588-'));
  process.env.DSH_PROJECT_GRAPH_STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0588-store-'));
  process.env.PG_RUNS_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0588-runs-'));
  try {
    fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
    fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
      version: 1,
      nodes: [
        { id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'model-a' },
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
  }
}

/* (а) 09:05: окно A идёт, B ещё далеко — одно start-письмо для A. */
await test('0588: тик 09:05 — одно start-уведомление для A', async () => {
  const rows = await journalAt([A, B], localAt(9, 5));
  assert.equal(rows.length, 1, 'одно уведомление на тик: ' + JSON.stringify(rows));
  assert.equal(rows[0].phase, 'start');
  assert.equal(rows[0].text, 'останов включён с 09:00 до 13:00 для opencode/model-a');
  assert.equal(rows[0].start, '09:00');
  assert.equal(rows[0].end, '13:00');
});

/* (б) 14:05: окно A прошло, идёт B — письмо называет B, не A. */
await test('0588: тик 14:05 — уведомление для B, без A', async () => {
  const rows = await journalAt([A, B], localAt(14, 5));
  assert.equal(rows.length, 1, 'одно уведомление на тик: ' + JSON.stringify(rows));
  assert.equal(rows[0].phase, 'start');
  assert.match(rows[0].text, /model-b/u, 'модель B названа: ' + rows[0].text);
  assert.doesNotMatch(rows[0].text, /model-a/u, 'A в письме B нет: ' + rows[0].text);
  assert.equal(rows[0].start, '14:00');
});

/* (в) Одновременные окна двух моделей — два уведомления и два письма в тике. */
await test('0588: одновременные окна A и B — два уведомления', async () => {
  const both = [record('model-a', [period('09:00', '13:00')]), record('model-b', [period('09:00', '13:00')])];
  const notices = timekeeperNoticesAt(both, COORDINATOR_A, localAt(9, 0));
  assert.equal(notices.length, 2, 'по уведомлению на окно: ' + JSON.stringify(notices.map((n) => n.text)));
  assert.deepEqual(notices.map((n) => n.phase), ['start', 'start']);
  assert.notEqual(notices[0].key, notices[1].key, 'ключи разных моделей различаются');
  assert.notEqual(notices[0].entry, notices[1].entry, 'у каждой модели своя запись');
  const rows = await journalAt(both, new Date(localAt(9, 0).getTime() + 30_000));
  assert.equal(rows.length, 2, 'два уведомления в одном тике: ' + JSON.stringify(rows.map((row) => row.text)));
  const texts = rows.map((row) => row.text).join(' | ');
  assert.match(texts, /model-a/u);
  assert.match(texts, /model-b/u);
});

/* (г) Координатор с моделью C, которой нет в мониторе — одно uncovered. */
await test('0588: модель C не покрыта — ровно одно uncovered', () => {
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
await test('0588: пустой и битый монитор не ломают соседние записи', () => {
  assert.deepEqual(timekeeperNoticesAt([], COORDINATOR_A, localAt(9, 0)), [], 'пустой — тишина');
  assert.deepEqual(timekeeperNoticesAt(undefined, COORDINATOR_A, localAt(9, 0)), [], 'нет поля — тишина');
  const mixed = [A, record('', [period('09:00', '13:00')]), { provider: 'opencode', model: 'model-x', periods: [] }];
  const notices = timekeeperNoticesAt(mixed, COORDINATOR_A, localAt(9, 0));
  assert.equal(notices.length, 1, 'битые записи пропущены: ' + JSON.stringify(notices));
  assert.equal(notices[0].entry, mixed[0], 'уведомление принадлежит записи A');
  assert.equal(notices[0].text, 'останов включён с 09:00 до 13:00', 'одна запись — прежний текст');
});

/* (е) timekeeperNoticeAt — первое уведомление списка (совместимость). */
await test('0588: timekeeperNoticeAt возвращает первое уведомление', () => {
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
