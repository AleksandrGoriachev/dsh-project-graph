/**
 * 0635: журнал таймкипера честно называет канал доставки. deliveredVia остаётся
 * транспортом ('session' — вручено в очередь сессии, 'journal' — только запись),
 * состояние доставки называется отдельно: deliveryState 'queued' + queuedAt у
 * session, 'logged' без queuedAt у journal. readAt не вводится: подтверждения
 * чтения нет. Хранилище подменяется DSH_PROJECT_GRAPH_STORE — ~/.dsh не трогаем.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TimekeeperLog, timekeeperLogFile } from '../lib/timekeeper-log.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const NOW = new Date(2026, 10, 20, 12, 0, 0);
const PERIOD = Object.freeze({ start: '09:00', end: '13:00', leadMinutes: 30 });
const ISO_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/u;
const makeRoot = () => fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-delivery-state-0635-'));

/** Хранилище — временный каталог на время одного теста. */
async function withStore(body) {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  process.env.DSH_PROJECT_GRAPH_STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-delivery-store-0635-'));
  try {
    return await body();
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
}

/** Одна и та же запись, меняется только канал: так видна вся разница. */
function append(log, root, deliveredVia) {
  return log.append({
    root, node: 'keeper', phase: 'warn', period: PERIOD,
    text: 'останов с 09:00 до 13:00, осталось 30 минут', deliveredVia, now: NOW,
  });
}

/** Строка, реально лежащая в файле: поля не только в ответе append. */
function diskRow(root) {
  const lines = fs.readFileSync(timekeeperLogFile(root), 'utf8').split(/\r?\n/u).filter(Boolean);
  assert.equal(lines.length, 1, 'одна запись — одна строка без обломков');
  return JSON.parse(lines[0]);
}

await test('(а) session: deliveryState queued, queuedAt ISO и не позже at', async () => {
  await withStore(async () => {
    const root = makeRoot();
    const log = new TimekeeperLog();
    const written = append(log, root, 'session');
    assert.equal(written.ok, true, JSON.stringify(written));
    const { record: entry } = written;
    assert.equal(entry.deliveredVia, 'session', 'deliveredVia остаётся каналом транспорта');
    assert.equal(entry.deliveryState, 'queued', 'в сессию — значит в очередь, а не прочитано');
    assert.match(entry.at, ISO_OFFSET, 'at — ISO со смещением машины');
    assert.match(entry.queuedAt, ISO_OFFSET, 'queuedAt — ISO со смещением, как at');
    assert.equal(Date.parse(entry.queuedAt), NOW.getTime(), 'queuedAt — момент вручения, а не записи строки');
    assert.equal(Date.parse(entry.queuedAt) <= Date.parse(entry.at), true, 'вручение не позже записи');
    assert.equal(Object.hasOwn(entry, 'reason'), false, 'у успешной доставки причины нет');
    assert.equal(diskRow(root).deliveryState, 'queued', 'поле легло в файл');
    assert.equal(log.read({ root, now: NOW })[0].deliveryState, 'queued');
  });
});

await test('(б) journal: deliveryState logged, queuedAt нет', async () => {
  await withStore(async () => {
    const root = makeRoot();
    const log = new TimekeeperLog();
    const written = append(log, root, 'journal');
    assert.equal(written.ok, true, JSON.stringify(written));
    const { record: entry } = written;
    assert.equal(entry.deliveredVia, 'journal', 'канал — журнал');
    assert.equal(entry.deliveryState, 'logged', 'только записано, никуда не вручено');
    assert.equal(Object.hasOwn(entry, 'queuedAt'), false, 'момент вручения в очередь не выдуман');
    assert.equal(entry.reason, 'живой сессии нет', 'честная причина журнальной записи');
    const fromDisk = diskRow(root);
    assert.equal(fromDisk.deliveryState, 'logged');
    assert.equal(Object.hasOwn(fromDisk, 'queuedAt'), false, 'на диске поля тоже нет');
  });
});

await test('(в,г) deliveredVia не переименован, чужой канал — отказ ok:false', async () => {
  await withStore(async () => {
    const log = new TimekeeperLog();
    const other = makeRoot();
    const refused = append(log, other, 'session-queue');
    assert.equal(refused.ok, false, 'чужой канал не принимается');
    assert.match(refused.reason, /session или journal/u);
    assert.equal(fs.existsSync(timekeeperLogFile(other)), false, 'отказ не пишет файл');
    const root = makeRoot();
    append(log, root, 'session');
    append(log, root, 'journal');
    const rows = log.read({ root, now: NOW });
    assert.deepEqual(rows.map((row) => row.deliveredVia), ['session', 'journal'], 'session и journal остались');
    assert.deepEqual(rows.map((row) => row.deliveryState), ['queued', 'logged']);
  });
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('TIMEKEEPER DELIVERY STATE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
