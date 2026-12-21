#!/usr/bin/env node
/**
 * 0696: уборка сессий — гарантии защиты (C1).
 *
 * Проверки исполняют настоящий lib/janitor-gc.js на фикстуре во временном
 * каталоге: живое хранилище не читается и не трогается. Каждая гарантия
 * задания — отдельная фикстура:
 *
 *   - активная (свежий session.lock), недавняя запись лога и текущая сессия
 *     (DSH_SESSION_ID) не переносятся;
 *   - неархивная старая обычная сессия не переносятся и не удаляется;
 *   - субагентская старая сессия не переносится и не чистится, только счётчик;
 *   - архивная старая неактивная переносится, лимит max соблюдается;
 *   - карантин: дата старше срока удаляется, моложе и недатированная — нет;
 *     день с субагентской, неархивной или активной сессией защищён;
 *   - без apply дерево байт-в-байт прежнее и журнала нет; с apply переносится
 *     ровно план, журнал — строки JSON;
 *   - план несёт день карантина (plan.day), цель построена по нему, и
 *     применение на следующий день переносит по дню плана, а не по своим часам.
 *
 * 0698: сборка плана дополнительно проверяется на данные для повторной
 * защиты (archivedIds, dir/sid/log/logMtime у переносов); прежние гарантии
 * и их число не меняются.
 *
 * Печатает JANITOR GC OK: N/N или ... FAILED, код выхода 1.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyPlan, collectPlan } from '../lib/janitor-gc.js';

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const WS = 'ws-alpha';
const CURRENT = 'session-current';
const ENV = { DSH_SESSION_ID: CURRENT };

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

function touch(file, milliseconds) {
  const at = new Date(milliseconds);
  fs.utimesSync(file, at, at);
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

/**
 * Сессия фикстуры: каталог, файл лога, при необходимости замок и запись
 * archivedAt в кэше проекта. trashDay кладёт сессию в карантин.
 */
function makeSession(root, sid, options = {}) {
  const workspace = options.workspace || WS;
  const base = options.trashDay
    ? path.join(root, 'sessions-trash', options.trashDay)
    : path.join(root, 'sessions');
  const dir = path.join(base, workspace, sid);
  fs.mkdirSync(dir, { recursive: true });
  const log = path.join(dir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(log, 'log:' + sid + '\n');
  const ago = options.mtimeMinutes !== undefined
    ? options.mtimeMinutes * 60000
    : (options.mtimeDays === undefined ? 30 : options.mtimeDays) * DAY;
  touch(log, NOW - ago);
  if (options.lockMinutes !== undefined) {
    const lock = path.join(dir, 'session.lock');
    fs.writeFileSync(lock, '');
    touch(lock, NOW - options.lockMinutes * 60000);
  }
  if (options.archivedDays !== undefined) {
    const id = sid.replace(/^session-/, '');
    writeJson(path.join(root, 'storages', 'session_projcache', 'sessions', id + '.json'), {
      record: { rows: { archivedAt: { val: String(NOW - options.archivedDays * DAY) } } },
    });
  }
  return dir;
}

/**
 * Полная фикстура одного хранилища: пять архивных старых, граничные случаи
 * защиты и карантин с датированными, недатированными и защищёнными днями.
 */
function buildFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0696-gc-'));
  fs.mkdirSync(path.join(root, 'storages'), { recursive: true });
  const archived = [];
  const session = (sid, options = {}) => {
    const dir = makeSession(root, sid, options);
    if (options.archived) archived.push(sid.replace(/^session-/, ''));
    return dir;
  };

  session('session-archived-old-1', { archived: true, archivedDays: 40, mtimeDays: 50 });
  session('session-archived-old-2', { archived: true, archivedDays: 30, mtimeDays: 40 });
  session('session-archived-old-3', { archived: true, mtimeDays: 45 });
  session('session-archived-old-4', { archived: true, archivedDays: 60, mtimeDays: 70 });
  session('session-archived-old-5', { archived: true, archivedDays: 20, mtimeDays: 25 });
  session('session-archived-new', { archived: true, archivedDays: 2, mtimeDays: 30 });
  session('session-unarchived-old', { mtimeDays: 90 });
  session('session-locked-old', { archived: true, archivedDays: 40, mtimeDays: 50, lockMinutes: 1 });
  session('session-recent-write', { archived: true, archivedDays: 40, mtimeMinutes: 1 });
  session(CURRENT, { archived: true, archivedDays: 40, mtimeDays: 50, workspace: 'ws-beta' });
  session('agent-subagent-old', { archived: true, archivedDays: 90, mtimeDays: 90 });

  session('session-archived-oldtrash', { archived: true, archivedDays: 40, mtimeDays: 50, trashDay: '2026-11-01' });
  session('agent-subagent-oldtrash', { archived: true, archivedDays: 90, mtimeDays: 90, trashDay: '2026-11-02' });
  session('session-unarchived-oldtrash', { mtimeDays: 90, trashDay: '2026-11-03' });
  session('session-locked-oldtrash', { archived: true, archivedDays: 40, mtimeDays: 50, lockMinutes: 1, trashDay: '2026-11-04' });
  session('session-archived-newtrash', { archived: true, archivedDays: 40, mtimeDays: 50, trashDay: '2026-12-10' });
  session('session-archived-keepme', { archived: true, archivedDays: 40, mtimeDays: 50, trashDay: 'not-a-date' });
  fs.writeFileSync(path.join(root, 'sessions-trash', '2026-11-01', 'marker.txt'), 'x\n');

  /* В реестре встречаются id и с префиксом, и без: оба вида обязаны работать. */
  writeJson(path.join(root, 'storages', 'workspace.json'), {
    global: { archivedSessionIds: archived.map((id, index) => (index % 2 === 0 ? 'session-' + id : id)) },
  });
  return root;
}

function planOf(root, options = {}) {
  return collectPlan({ home: root, env: ENV, now: NOW, ...options });
}

function moveIds(plan) {
  return plan.archive.moves.map((move) => move.sid);
}

function dueIds(plan) {
  return plan.archive.due.map((session) => session.sid);
}

/** Снимок дерева: пути, вид и sha1 содержимого файлов (байт-в-байт). */
function snapshot(root) {
  const rows = [];
  const walk = (directory, relative) => {
    const entries = fs.readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => left.name.localeCompare(right.name));
    for (const entry of entries) {
      const child = relative ? relative + '/' + entry.name : entry.name;
      const full = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        rows.push({ path: child, type: 'dir' });
        walk(full, child);
      } else if (entry.isFile()) {
        const hash = crypto.createHash('sha1').update(fs.readFileSync(full)).digest('hex');
        rows.push({ path: child, type: 'file', hash });
      } else {
        rows.push({ path: child, type: 'other' });
      }
    }
  };
  walk(root, '');
  return rows;
}

/** Файловые операции записи, которых не должно быть без apply. */
function guardedFs() {
  const forbidden = new Set(['renameSync', 'rmSync', 'appendFileSync', 'unlinkSync', 'mkdirSync']);
  return new Proxy(fs, {
    get(target, property) {
      if (forbidden.has(property)) {
        return () => { throw new Error('запись без apply: ' + String(property)); };
      }
      return target[property];
    },
  });
}

const dryRoot = buildFixture();
const applyRoot = buildFixture();
try {
  const plan = planOf(dryRoot);

  test('C1 свежий session.lock не переносится', () => {
    const session = plan.sessions.find((item) => item.sid === 'session-locked-old');
    assert.ok(session, 'сессия с замком не найдена в отчёте');
    assert.equal(session.live, 'lock', 'причина активности не названа');
    assert.ok(!moveIds(plan).includes('session-locked-old'), 'сессия со свежим замком попала в перенос');
    assert.ok(!dueIds(plan).includes('session-locked-old'), 'сессия со свежим замком попала в должные');
  });

  test('C1 недавняя запись лога не переносится', () => {
    const session = plan.sessions.find((item) => item.sid === 'session-recent-write');
    assert.equal(session.live, 'recent-write', 'причина «недавняя запись» не найдена');
    assert.ok(!dueIds(plan).includes('session-recent-write'), 'недавняя сессия попала в должные');
  });

  test('C1 текущая сессия (DSH_SESSION_ID) не переносится', () => {
    const session = plan.sessions.find((item) => item.sid === CURRENT);
    assert.equal(session.live, 'current-session', 'текущая сессия не защищена DSH_SESSION_ID');
    assert.ok(!dueIds(plan).includes(CURRENT), 'текущая сессия попала в должные');
  });

  test('C1 неархивная старая не переносится', () => {
    const session = plan.sessions.find((item) => item.sid === 'session-unarchived-old');
    assert.equal(session.archived, false, 'неархивная сессия помечена архивной');
    assert.ok(!dueIds(plan).includes('session-unarchived-old'), 'неархивная старая попала в перенос');
    assert.ok(!moveIds(plan).includes('session-unarchived-old'), 'неархивная старая попала в план');
  });

  test('C1 субагентская старая не переносится, но считается', () => {
    const session = plan.sessions.find((item) => item.sid === 'agent-subagent-old');
    assert.equal(session.subagent, true, 'субагентская сессия не распознана');
    assert.ok(!dueIds(plan).includes('agent-subagent-old'), 'субагентская сессия попала в должные');
    assert.equal(plan.summary.sessions.subagent, 1, 'счётчик субагентских сессий неверен');
  });

  test('C1 архивная старая неактивная переносится', () => {
    assert.deepEqual(dueIds(plan).sort(), [
      'session-archived-old-1', 'session-archived-old-2', 'session-archived-old-3',
      'session-archived-old-4', 'session-archived-old-5',
    ], 'состав должных архивных сессий неверен');
    assert.equal(plan.archive.moves.length, 5, 'все должные должны попасть в план');
    assert.equal(plan.archive.limitHit, false, 'лимит сработал без причины');
    assert.ok(Array.isArray(plan.archivedIds) && plan.archivedIds.includes('archived-old-1'),
      'план не несёт id реестра архивных для повторной проверки');
    assert.equal(plan.currentId, CURRENT, 'план не несёт текущую сессию');
    for (const move of plan.archive.moves) {
      assert.equal(move.dir, path.join(dryRoot, 'sessions', WS, move.sid), 'перенос без каталога сессии');
      assert.equal(move.sid, path.basename(move.dir), 'sid не совпадает с именем каталога');
      assert.equal(move.log, path.join(move.dir, 'session.v4.jsonl.zstd'), 'перенос без файла лога');
      assert.ok(Number.isFinite(move.logMtime) && move.logMtime > 0, 'перенос без mtime лога');
      assert.ok(plan.archivedIds.includes(move.id), 'id переноса нет в plan.archivedIds');
    }
  });

  test('C1 лимит max ограничивает и отмечается', () => {
    const limited = planOf(dryRoot, { max: 2 });
    assert.equal(limited.archive.moves.length, 2, 'лимит переносов не соблюдён');
    assert.equal(limited.archive.due.length, 5, 'должные посчитаны неверно при лимите');
    assert.equal(limited.archive.limitHit, true, 'превышение лимита не отмечено');
  });

  test('C1 карантин: срок и защита дней', () => {
    assert.deepEqual(plan.trash.purge, ['2026-11-01'], 'к удалению не тот день карантина');
    assert.ok(!plan.trash.purge.includes('2026-12-10'), 'молодой карантин попал в удаление');
    assert.ok(!plan.trash.purge.includes('not-a-date'), 'недатированный каталог попал в удаление');
    assert.deepEqual(plan.trash.protected.sort(), ['2026-11-02', '2026-11-03', '2026-11-04'],
      'защищённые дни карантина (субагент/неархив/замок) не отмечены');
  });

  test('C1 план несёт день карантина, цель построена по нему', () => {
    assert.equal(plan.day, '2026-12-12', 'план не несёт день карантина прогона');
    const dayRoot = path.join(dryRoot, 'sessions-trash', plan.day);
    for (const move of plan.archive.moves) {
      assert.equal(path.dirname(path.dirname(move.target)), dayRoot,
        'цель переноса построена не по дню плана: ' + move.target);
    }
  });

  test('C1 план построен днём раньше, применение после полуночи — по дню плана', () => {
    const lateRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0696-gc-late-'));
    try {
      makeSession(lateRoot, 'session-midnight', { mtimeDays: 50 });
      writeJson(path.join(lateRoot, 'storages', 'workspace.json'), {
        global: { archivedSessionIds: ['midnight'] },
      });
      const built = collectPlan({ home: lateRoot, env: ENV, now: NOW });
      assert.equal(built.day, '2026-12-12', 'план построен не по дню постройки');
      assert.equal(built.archive.moves.length, 1, 'фикстура: в плане не одна сессия');
      /* Применение — следующий календарный день: свои часы дали бы 2026-12-13 и отвергли бы цель. */
      const result = applyPlan({ plan: built, env: ENV, now: NOW + DAY });
      assert.equal(result.moved, 1, 'цель отвергнута при применении на следующий день');
      const landed = path.join(lateRoot, 'sessions-trash', built.day, WS, 'session-midnight');
      assert.ok(fs.existsSync(landed), 'сессия не легла в день карантина из плана: ' + landed);
    } finally {
      fs.rmSync(lateRoot, { recursive: true, force: true });
    }
  });

  test('C1 без apply дерево байт-в-байт прежнее и журнала нет', () => {
    const before = snapshot(dryRoot);
    planOf(dryRoot, { fs: guardedFs() });
    const after = snapshot(dryRoot);
    assert.deepEqual(after, before, 'отчёт без apply изменил дерево хранилища');
    assert.ok(!fs.existsSync(path.join(dryRoot, 'session-gc.log')), 'журнал создан без apply');
  });

  test('C1 с apply переносится ровно план, журнал — только при apply', () => {
    const applied = planOf(applyRoot);
    const targets = applied.archive.moves.map((move) => ({
      sid: move.sid,
      dir: move.dir,
      target: move.target,
      cacheFile: move.cacheFile,
    }));
    const cached = targets.filter((item) => fs.existsSync(item.cacheFile)).map((item) => item.cacheFile);
    assert.ok(cached.length >= 4, 'фикстура не создала кэш archivedAt');

    const result = applyPlan({ plan: applied });
    assert.equal(result.moved, 5, 'перенесено не 5 сессий из плана');
    assert.deepEqual(result.purged, ['2026-11-01'], 'удалён не тот день карантина');
    assert.equal(result.journal.length, 6, 'журнал: 5 переносов + 1 чистка');
    for (const item of targets) {
      assert.ok(!fs.existsSync(item.dir), 'исходный каталог остался: ' + item.sid);
      assert.ok(fs.existsSync(item.target), 'нет перенесённого каталога: ' + item.sid);
    }
    for (const cacheFile of cached) assert.ok(!fs.existsSync(cacheFile), 'кэш перенесённой сессии остался');

    assert.ok(fs.existsSync(path.join(applyRoot, 'sessions', WS, 'agent-subagent-old')),
      'субагентская сессия удалена уборкой');
    assert.ok(fs.existsSync(path.join(applyRoot, 'sessions', WS, 'session-unarchived-old')),
      'неархивная сессия удалена уборкой');
    assert.ok(fs.existsSync(path.join(applyRoot, 'sessions', WS, 'session-locked-old')),
      'активная сессия удалена уборкой');
    assert.ok(fs.existsSync(path.join(applyRoot, 'sessions-trash', '2026-11-02', WS, 'agent-subagent-oldtrash')),
      'карантин с субагентской сессией очищен');
    assert.ok(fs.existsSync(path.join(applyRoot, 'sessions-trash', '2026-11-03', WS, 'session-unarchived-oldtrash')),
      'карантин с неархивной сессией очищен');
    assert.ok(fs.existsSync(path.join(applyRoot, 'sessions-trash', '2026-11-04', WS, 'session-locked-oldtrash')),
      'карантин с активной сессией очищен');
    assert.ok(fs.existsSync(path.join(applyRoot, 'sessions-trash', '2026-12-10')),
      'молодой карантин удалён');
    assert.ok(!fs.existsSync(path.join(applyRoot, 'sessions-trash', '2026-11-01')),
      'просроченный карантин не удалён');

    const lines = fs.readFileSync(path.join(applyRoot, 'session-gc.log'), 'utf8').trim().split('\n');
    const entries = lines.map((line) => JSON.parse(line));
    assert.equal(entries.filter((entry) => entry.action === 'quarantine').length, 5, 'в журнале не 5 переносов');
    assert.equal(entries.filter((entry) => entry.action === 'trash-purge').length, 1, 'в журнале не 1 чистка');
    assert.match(entries[0].date, /^\d{4}-\d{2}-\d{2}T/u, 'в журнале нет даты архивной сессии');
  });
} finally {
  fs.rmSync(dryRoot, { recursive: true, force: true });
  fs.rmSync(applyRoot, { recursive: true, force: true });
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('JANITOR GC ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
