/**
 * 0579: очередь недоставленных уведомлений таймкипера — модуль и flush без графа.
 *
 * Дедупликация по key, успех удаляет запись, отказ (false и бросок) оставляет её
 * с attempts+1, пустая очередь не зовёт deliver, ttl вырезает просроченное,
 * битый файл читается как пустая очередь с причиной. Хранилище подменяется
 * переменной DSH_PROJECT_GRAPH_STORE: настоящий ~/.dsh не трогается. Доставка —
 * инъекция, поэтому планировщик, DSH, сеть и LLM не нужны.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { enqueuePending, flushPending, pendingFile, prunePending, readPending, removePending } from '../lib/timekeeper-pending.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

const ROOT = process.cwd();
const NOW = new Date(2026, 11, 8, 13, 5);
const DAY = 24 * 60 * 60 * 1000;
const iso = (date) => date.toISOString();
const entryOf = (key, extra = {}) => ({
  key, phase: 'end', text: 'останов снят с 13:00, можно продолжать',
  at: iso(NOW), queuedAt: iso(NOW), attempts: 0, ...extra,
});

/** Временное хранилище на один случай: файл очереди ни с кем не делится. */
async function inStore(body) {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  process.env.DSH_PROJECT_GRAPH_STORE = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-pending-'));
  try { return await body(); } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
}

await test('дедупликация по key: одна запись, attempts не растёт', async () => {
  await inStore(async () => {
    assert.equal(enqueuePending({ root: ROOT, entry: entryOf('dedup') }).added, true);
    assert.equal(enqueuePending({ root: ROOT, entry: entryOf('dedup', { attempts: 4 }) }).added, false);
    const queue = readPending({ root: ROOT });
    assert.equal(queue.ok, true);
    assert.equal(queue.entries.length, 1);
    assert.equal(queue.entries[0].attempts, 0, 'повторная постановка не растит attempts');
    const file = JSON.parse(fs.readFileSync(pendingFile(ROOT), 'utf8'));
    assert.equal(file.version, 1, 'формат файла — {version:1, entries:[…]}');
    assert.equal(file.entries.length, 1);
  });
});

await test('deliver успешен: запись удалена, delivered 1', async () => {
  await inStore(async () => {
    enqueuePending({ root: ROOT, entry: entryOf('ok') });
    const seen = [];
    const result = await flushPending({ root: ROOT, now: NOW, deliver: async (item) => { seen.push(item.key); return true; } });
    assert.deepEqual(seen, ['ok']);
    assert.equal(result.delivered, 1);
    assert.equal(result.failed, 0);
    assert.deepEqual(result.entries, []);
    assert.deepEqual(readPending({ root: ROOT }).entries, []);
    assert.equal(removePending({ root: ROOT, key: 'ok' }).removed, false, 'удалять уже нечего');
  });
});

await test('deliver отказал и бросил: запись осталась, attempts+1', async () => {
  await inStore(async () => {
    enqueuePending({ root: ROOT, entry: entryOf('refuse') });
    enqueuePending({ root: ROOT, entry: entryOf('throw') });
    const result = await flushPending({ root: ROOT, now: NOW, deliver: async (item) => {
      if (item.key === 'throw') throw new Error('нет адресата');
      return false;
    } });
    assert.equal(result.delivered, 0);
    assert.equal(result.failed, 2);
    assert.deepEqual(result.entries.map((item) => [item.key, item.attempts]), [['refuse', 1], ['throw', 1]]);
    const again = await flushPending({ root: ROOT, now: NOW, deliver: () => false });
    assert.equal(again.failed, 2);
    assert.deepEqual(readPending({ root: ROOT }).entries.map((item) => item.attempts), [2, 2]);
  });
});

await test('пустая очередь: deliver не вызывался', async () => {
  await inStore(async () => {
    let calls = 0;
    const result = await flushPending({ root: ROOT, now: NOW, deliver: () => { calls += 1; return true; } });
    assert.equal(calls, 0);
    assert.deepEqual(result, { delivered: 0, failed: 0, pruned: 0, entries: [] });
  });
});

await test('prunePending убирает запись старше ttl; flush тоже, без доставки', async () => {
  await inStore(async () => {
    const old = new Date(NOW.getTime() - 25 * 60 * 60 * 1000);
    enqueuePending({ root: ROOT, entry: entryOf('old', { at: iso(old), queuedAt: iso(old) }) });
    enqueuePending({ root: ROOT, entry: entryOf('fresh') });
    const pruned = prunePending({ root: ROOT, now: NOW, ttlMs: DAY });
    assert.equal(pruned.ok, true);
    assert.equal(pruned.pruned, 1);
    assert.deepEqual(pruned.entries.map((item) => item.key), ['fresh']);
    enqueuePending({ root: ROOT, entry: entryOf('old2', { at: iso(old), queuedAt: iso(old) }) });
    const flushed = await flushPending({ root: ROOT, now: NOW, deliver: () => true });
    assert.equal(flushed.pruned, 1, 'просроченное удаляется без доставки');
    assert.equal(flushed.delivered, 1);
    assert.deepEqual(readPending({ root: ROOT }).entries, []);
  });
});

await test('битый файл: пустая очередь, ok:false с причиной', async () => {
  await inStore(async () => {
    fs.mkdirSync(path.dirname(pendingFile(ROOT)), { recursive: true });
    fs.writeFileSync(pendingFile(ROOT), '{ это не json', 'utf8');
    const queue = readPending({ root: ROOT });
    assert.equal(queue.ok, false);
    assert.match(queue.reason, /повреждён|JSON/u);
    assert.deepEqual(queue.entries, []);
    const flushed = await flushPending({ root: ROOT, now: NOW, deliver: () => true });
    assert.deepEqual(flushed, { delivered: 0, failed: 0, pruned: 0, entries: [] });
  });
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('TIMEKEEPER PENDING OK: ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
