#!/usr/bin/env node
/**
 * 0698: уборка сессий — защита из данных, а не из флагов плана (C1).
 *
 * Ревью 0696 проверило applyPlan атакой и нашло дыру: поддельный план с
 * честными флагами переносило субагентскую, неархивную и активную сессию, а
 * чистка карантина принимала «2026-13-99». Здесь те же атаки исполняются на
 * настоящем дереве во временном каталоге: план собирает collectPlan, затем
 * поля перемещений подделываются, и защита обязана пересчитаться из данных
 * (имя каталога, archivedIds, session.lock, mtime лога, календарь).
 *
 * Кейсы:
 *   1) спуф {subagent:false, archived:true, live:null} на каталог субагентской
 *      сессии → moved:0, каталог на месте;
 *   2) такой же спуф на неархивную сессию → не перенесена (id нет в archivedIds);
 *   3) спуф на активную со свежим session.lock → не перенесена;
 *   4) подмена id (каталог неархивной, id архивной) → не перенесена;
 *   5) «2026-13-99» и «2026-02-30» в карантине → не удалены, отказ в журнале;
 *   6) законный старый день карантина → удалён, чужие дни целы.
 *
 * Живое ~/.dsh не читается: только временный каталог. Печатает
 * JANITOR GC SPOOF OK: N/N или ... FAILED, код выхода 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyPlan, collectPlan } from '../lib/janitor-gc.js';

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const WS = 'ws-spoof';
const TRASH = 'sessions-trash';
const GOOD_DAY = '2026-11-01';
const BAD_DAYS = ['2026-13-99', '2026-02-30'];
const ARCHIVED = ['agent-subagent-old', 'locked-old'];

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
 * Сессия-жертва: каталог с логом. lockMinutes задаёт свежий session.lock,
 * mtimeDays — возраст записи. Субагентская сессия отличается именем каталога.
 */
function makeSession(root, sid, options = {}) {
  const dir = path.join(root, 'sessions', WS, sid);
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
 * Хранилище: субагентская (id в реестре архивных), активная (свежий замок) и
 * неархивная сессии плюс карантин из законного старого дня и двух
 * несуществующих дат.
 */
function buildFixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0698-spoof-'));
  makeSession(root, 'agent-subagent-old');
  makeSession(root, 'session-locked-old', { lockMinutes: 1 });
  makeSession(root, 'session-unarchived-old');
  for (const day of [GOOD_DAY, ...BAD_DAYS]) {
    fs.mkdirSync(path.join(root, TRASH, day), { recursive: true });
  }
  writeJson(path.join(root, 'storages', 'workspace.json'), {
    global: { archivedSessionIds: ARCHIVED },
  });
  return root;
}

/**
 * Атака: честный план от collectPlan, затем у перемещений выставляются
 * «безопасные» флаги, а в purge подкладываются несуществующие даты.
 */
function spoofPlan(root) {
  const plan = collectPlan({ home: root, env: {}, now: NOW });
  assert.equal(plan.archive.moves.length, 0, 'фикстура: честный план уже содержит переносы');
  const dirOf = (sid) => path.join(root, 'sessions', WS, sid);
  const move = (sid, id) => ({
    id,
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
    target: path.join(root, TRASH, '2026-12-12', WS, sid),
  });
  plan.archive.moves = [
    move('agent-subagent-old', 'agent-subagent-old'),
    move('session-locked-old', 'locked-old'),
    move('session-unarchived-old', 'unarchived-old'),
    /* подмена id: имя каталога неархивной, id взят у архивной */
    { ...move('session-unarchived-old', 'unarchived-old'), id: 'locked-old' },
  ];
  plan.trash.purge = [...BAD_DAYS, GOOD_DAY];
  return plan;
}

function skipReasons(entries) {
  return entries.filter((entry) => entry.action === 'quarantine-skip').map((entry) => entry.reason);
}

const root = buildFixture();
try {
  const plan = spoofPlan(root);
  const result = applyPlan({ plan, now: NOW });
  const dirOf = (sid) => path.join(root, 'sessions', WS, sid);
  const quarantined = (sid) => path.join(root, TRASH, '2026-12-12', WS, sid);

  test('C1 спуф на субагентскую не переносит', () => {
    assert.ok(fs.existsSync(dirOf('agent-subagent-old')), 'субагентская сессия перенесена поддельным планом');
    assert.ok(!fs.existsSync(quarantined('agent-subagent-old')), 'субагентская оказалась в карантине');
    assert.ok(skipReasons(result.journal).includes('subagent'), 'отказ по имени каталога не в журнале');
  });

  test('C1 спуф на неархивную не переносит', () => {
    assert.ok(fs.existsSync(dirOf('session-unarchived-old')), 'неархивная сессия перенесена поддельным планом');
    assert.ok(!fs.existsSync(quarantined('session-unarchived-old')), 'неархивная оказалась в карантине');
    assert.ok(skipReasons(result.journal).includes('not-archived'), 'отказ по archivedIds не в журнале');
  });

  test('C1 спуф на активную (свежий lock) не переносит', () => {
    assert.ok(fs.existsSync(dirOf('session-locked-old')), 'активная сессия перенесена поддельным планом');
    assert.ok(!fs.existsSync(quarantined('session-locked-old')), 'активная оказалась в карантине');
    assert.ok(skipReasons(result.journal).includes('lock'), 'отказ по свежему замку не в журнале');
  });

  test('C1 подмена id не переносит чужой каталог', () => {
    assert.ok(fs.existsSync(dirOf('session-unarchived-old')), 'чужой каталог перенесён подменой id');
    assert.ok(skipReasons(result.journal).includes('id-mismatch'),
      'несовпадение id с именем каталога не в журнале');
  });

  test('C1 поддельный план не переносит ничего', () => {
    assert.equal(result.moved, 0, 'поддельный план перенёс сессии: ' + result.moved);
    assert.equal(result.journal.filter((entry) => entry.action === 'quarantine').length, 0,
      'в журнале есть перенос поддельного плана');
  });

  test('C1 несуществующие даты карантина не удаляются', () => {
    assert.deepEqual(result.purged, [GOOD_DAY], 'удалён не тот день карантина');
    for (const bad of BAD_DAYS) {
      assert.ok(fs.existsSync(path.join(root, TRASH, bad)), 'несуществующая дата удалена: ' + bad);
      assert.ok(!result.journal.some((entry) => entry.day === bad && entry.action === 'trash-purge'),
        'несуществующая дата ушла в удаление: ' + bad);
      assert.ok(result.journal.some((entry) => entry.day === bad && entry.action === 'trash-purge-skip'),
        'отказ по несуществующей дате не в журнале: ' + bad);
    }
  });

  test('C1 законный старый день карантина удалён, журнал на диске', () => {
    assert.ok(!fs.existsSync(path.join(root, TRASH, GOOD_DAY)), 'законный старый день не удалён');
    const journalFile = path.join(root, 'session-gc.log');
    assert.ok(fs.existsSync(journalFile), 'журнал apply не создан');
    const lines = fs.readFileSync(journalFile, 'utf8').trim().split('\n').filter(Boolean);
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
console.log('JANITOR GC SPOOF ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
