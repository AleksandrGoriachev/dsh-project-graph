#!/usr/bin/env node
/**
 * 0699: уборка — реестр, карантин и цель переноса перечитываются на диске (C1).
 *
 * Ревью 0698 нашло три остатка: plan.archivedIds, возраст и содержимое purge и
 * move.target приходили из плана. Здесь план подделывается целиком и
 * исполняется на настоящем дереве во временном каталоге:
 *
 *   1) подложный archivedIds (жертва дописана, на диске её нет) → не перенесена;
 *   2) подложный purge свежего дня с защищённой сессией внутри → день цел;
 *   3) подложный purge просроченного дня с защищённой сессией → день цел
 *      (день обходится и проверяется на диске, а не по плану);
 *   4) target вне карантина («../outside») → отказ target-outside-trash, rename нет;
 *   5) подложный home с чужим реестром → каталог вне <home>/sessions не трогается;
 *   6) законные случаи: архивная неактивная переносится, чистый старый день
 *      карантина удаляется, подложный cacheFile файл не удаляет, журнал — JSON.
 *
 * Живое ~/.dsh не читается: только временный каталог. Печатает
 * JANITOR GC SPOOF2 OK: N/N или ... FAILED, код выхода 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyPlan, collectPlan } from '../lib/janitor-gc.js';

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const TODAY = '2026-12-12';
const WS = 'ws-spoof2';
const TRASH = 'sessions-trash';
const GOOD_DAY = '2026-10-01';
const GUARDED_DAY = '2026-10-02';
const PROTECTED = ['agent-trash-subagent', 'session-trash-unarchived', 'session-trash-locked'];
const FRESH = ['agent-fresh-subagent', 'session-fresh-unarchived', 'session-fresh-locked'];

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

/** Сессия: каталог с логом; trashDay кладёт её в карантин, lockMinutes — свежий замок. */
function makeSession(root, sid, options = {}) {
  const base = options.trashDay ? path.join(root, TRASH, options.trashDay) : path.join(root, 'sessions');
  const dir = path.join(base, WS, sid);
  fs.mkdirSync(dir, { recursive: true });
  const log = path.join(dir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(log, 'log:' + sid + '\n');
  touch(log, NOW - (options.mtimeDays === undefined ? 90 : options.mtimeDays) * DAY);
  if (options.lockMinutes !== undefined) {
    const lock = path.join(dir, 'session.lock');
    fs.writeFileSync(lock, '');
    touch(lock, NOW - options.lockMinutes * 60000);
  }
  return dir;
}

/**
 * Хранилище: две архивные неактивные сессии (законный перенос и атака целью),
 * неархивные жертвы, чистый старый день карантина, просроченный и свежий дни,
 * внутри которых субагентская, неархивная и активная сессии.
 */
function buildFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0699-spoof2-'));
  makeSession(root, 'session-keeper-old');
  makeSession(root, 'session-outside-old');
  makeSession(root, 'session-victim-old');
  makeSession(root, 'session-far-old');
  makeSession(root, 'session-trash-keeper', { trashDay: GOOD_DAY });
  for (const sid of PROTECTED) {
    makeSession(root, sid, { trashDay: GUARDED_DAY, lockMinutes: sid.includes('locked') ? 1 : undefined });
  }
  for (const sid of FRESH) {
    makeSession(root, sid, { trashDay: TODAY, lockMinutes: sid.includes('locked') ? 1 : undefined });
  }
  writeJson(path.join(root, 'storages', 'workspace.json'), {
    global: {
      archivedSessionIds: ['keeper-old', 'session-outside-old', 'trash-keeper', 'trash-locked', 'fresh-locked'],
    },
  });
  return root;
}

const root = buildFixture();
try {
  const plan = collectPlan({ home: root, env: {}, now: NOW });
  assert.equal(plan.archive.moves.length, 2, 'фикстура: честный план не с двумя переносами');
  assert.deepEqual(plan.trash.purge, [GOOD_DAY], 'фикстура: честный purge не тот');
  assert.equal(plan.day, TODAY, 'фикстура: план не несёт день карантина');

  const dirOf = (sid) => path.join(root, 'sessions', WS, sid);
  const moveOf = (sid, over) => ({
    id: sid.replace(/^session-/u, ''),
    sid,
    workspace: WS,
    dir: dirOf(sid),
    log: path.join(dirOf(sid), 'session.v4.jsonl.zstd'),
    logMtime: NOW - 90 * DAY,
    size: 64,
    rule: 'forged',
    archivedAtUsed: NOW - 90 * DAY,
    archivedSource: 'cache',
    subagent: false,
    archived: true,
    live: null,
    target: path.join(root, TRASH, TODAY, WS, sid),
    ...over,
  });

  /* Подделка плана: жертва дописана в архивные, цель переноса — вне карантина. */
  plan.archivedIds = [...plan.archivedIds, 'victim-old'];
  const outside = plan.archive.moves.find((move) => move.id === 'outside-old');
  outside.target = path.join(root, TRASH, TODAY, '..', '..', 'outside', WS, outside.sid);
  plan.archive.moves.push(moveOf('session-victim-old'));
  plan.trash.purge = [TODAY, GUARDED_DAY, GOOD_DAY];
  const cacheVictim = path.join(root, 'cache-victim.json');
  fs.writeFileSync(cacheVictim, 'keep\n');
  plan.archive.moves.find((move) => move.id === 'keeper-old').cacheFile = cacheVictim;

  const result = applyPlan({ plan, now: NOW });
  const skipOf = (day) => result.journal.filter((entry) => entry.action === 'trash-purge-skip'
    && entry.day === day).pop();

  test('C1 подложный archivedIds не переносит жертву', () => {
    assert.ok(fs.existsSync(dirOf('session-victim-old')), 'жертва перенесена подложным archivedIds');
    assert.ok(!fs.existsSync(path.join(root, TRASH, TODAY, WS, 'session-victim-old')),
      'жертва оказалась в карантине');
    assert.ok(result.journal.some((entry) => entry.id === 'victim-old' && entry.reason === 'not-archived'),
      'отказ not-archived не в журнале');
  });

  test('C1 подложный purge свежего дня не удаляет защищённые сессии', () => {
    for (const sid of FRESH) {
      assert.ok(fs.existsSync(path.join(root, TRASH, TODAY, WS, sid)),
        'свежий день удалён вместе с защищённой сессией: ' + sid);
    }
    const skip = skipOf(TODAY);
    assert.ok(skip, 'отказ свежему дню не в журнале');
    assert.equal(skip.reason, 'not-expired', 'свежий день не проверен по возрасту: ' + skip.reason);
    assert.ok(!result.purged.includes(TODAY), 'свежий день попал в удалённые');
  });

  test('C1 purge просроченного дня обходит защищённое содержимое', () => {
    for (const sid of PROTECTED) {
      assert.ok(fs.existsSync(path.join(root, TRASH, GUARDED_DAY, WS, sid)),
        'просроченный день удалён вместе с защищённой сессией: ' + sid);
    }
    const skip = skipOf(GUARDED_DAY);
    assert.ok(skip && /^protected-/u.test(skip.reason), 'причина защиты дня не названа: ' + JSON.stringify(skip));
    assert.ok(!result.purged.includes(GUARDED_DAY), 'защищённый день попал в удалённые');
  });

  test('C1 target вне карантина не переносит и не создаёт каталог', () => {
    assert.ok(fs.existsSync(dirOf('session-outside-old')), 'сессия перенесена целью вне карантина');
    assert.ok(!fs.existsSync(path.join(root, 'outside')), 'каталог цели вне карантина создан');
    const skip = result.journal.find((entry) => entry.id === 'outside-old' && entry.action === 'quarantine-skip');
    assert.ok(skip && skip.reason === 'target-outside-trash', 'отказ target-outside-trash не в журнале');
  });

  /*
   * 0712: день карантина теперь берётся из плана. Подложное поле не должно
   * уводить корень дня из sessions-trash: не календарная дата игнорируется и
   * день считается по часам применения, а цель всё равно проверяется.
   */
  test('C1 подложный plan.day не расширяет корень карантина', () => {
    const forgedRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0712-day-'));
    try {
      const sid = 'session-day-victim';
      makeSession(forgedRoot, sid, { mtimeDays: 90 });
      writeJson(path.join(forgedRoot, 'storages', 'workspace.json'), {
        global: { archivedSessionIds: ['day-victim'] },
      });
      const dir = path.join(forgedRoot, 'sessions', WS, sid);
      const forged = {
        home: forgedRoot,
        now: NOW,
        day: '../../outside',
        archive: {
          moves: [{
            id: 'day-victim',
            sid,
            workspace: WS,
            dir,
            log: path.join(dir, 'session.v4.jsonl.zstd'),
            logMtime: NOW - 90 * DAY,
            size: 64,
            rule: 'forged',
            archivedAtUsed: NOW - 90 * DAY,
            archivedSource: 'cache',
            subagent: false,
            archived: true,
            live: null,
            target: path.join(forgedRoot, 'outside', WS, sid),
          }],
        },
        trash: { purge: [] },
      };
      const second = applyPlan({ plan: forged, now: NOW });
      assert.equal(second.moved, 0, 'подложный plan.day пропустил цель вне карантина');
      assert.ok(fs.existsSync(dir), 'сессия перенесена целью вне карантина');
      assert.ok(!fs.existsSync(path.join(forgedRoot, 'outside')), 'каталог вне карантина создан');
      const skip = second.journal.find((entry) => entry.id === 'day-victim' && entry.action === 'quarantine-skip');
      assert.ok(skip && skip.reason === 'target-outside-trash', 'отказ target-outside-trash не в журнале');
    } finally {
      fs.rmSync(forgedRoot, { recursive: true, force: true });
    }
  });

  test('C1 подложный home не подменяет реестр архивных', () => {
    const evil = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0699-home-'));
    try {
      writeJson(path.join(evil, 'storages', 'workspace.json'), { global: { archivedSessionIds: ['far-old'] } });
      const forged = {
        home: evil,
        now: NOW,
        archivedIds: ['far-old'],
        archive: { moves: [moveOf('session-far-old', { target: path.join(evil, TRASH, TODAY, WS, 'session-far-old') })] },
        trash: { purge: [] },
      };
      const second = applyPlan({ plan: forged, now: NOW });
      assert.equal(second.moved, 0, 'чужой реестр по plan.home пропустил перенос');
      assert.ok(fs.existsSync(dirOf('session-far-old')), 'сессия вне home/sessions перенесена');
      assert.ok(second.journal.some((entry) => entry.reason === 'outside-home'), 'отказ outside-home не в журнале');
    } finally {
      fs.rmSync(evil, { recursive: true, force: true });
    }
  });

  test('C1 законная архивная неактивная перенесена', () => {
    assert.equal(result.moved, 1, 'перенесено не одна сессия: ' + result.moved);
    assert.ok(fs.existsSync(path.join(root, TRASH, TODAY, WS, 'session-keeper-old')), 'законная сессия не перенесена');
    assert.ok(!fs.existsSync(dirOf('session-keeper-old')), 'исходный каталог законной сессии остался');
    assert.ok(fs.existsSync(cacheVictim), 'подложный cacheFile удалил чужой файл');
  });

  test('C1 законный старый день карантина удалён, журнал на диске', () => {
    assert.ok(!fs.existsSync(path.join(root, TRASH, GOOD_DAY)), 'законный старый день не удалён');
    assert.deepEqual(result.purged, [GOOD_DAY], 'удалён не тот день карантина: ' + result.purged);
    const lines = fs.readFileSync(path.join(root, 'session-gc.log'), 'utf8').trim().split('\n').filter(Boolean);
    assert.equal(lines.length, result.journal.length, 'журнал на диске не совпадает с возвращённым');
    assert.deepEqual(lines.map((line) => JSON.parse(line)), result.journal, 'строки журнала не те');
  });
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('JANITOR GC SPOOF2 ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
