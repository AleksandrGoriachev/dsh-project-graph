#!/usr/bin/env node
/**
 * 0702: время применения уборки — только из входа, не из плана (C1).
 *
 * Ревью 0700 (НАХОДКА-1) и письмо workflow--139 назвали остаток: applyPlan
 * брал now как momentOf(source.now, momentOf(plan.now, Date.now())). Подложный
 * plan.now в будущее (+400 дней) обманывал перечитывание свежести замка/лога и
 * возраст дня карантина, поэтому свежий день удалялся вместе с активной
 * сессией. Здесь план подделывается целиком и исполняется на настоящем дереве
 * во временном каталоге:
 *
 *   1) +400 дней в plan.now не делает свежий замок старым — день с защищённой
 *      сессией остаётся, в журнале отказ protected-lock;
 *   2) +400 дней в plan.now не сокращает возраст свежего дня — not-expired;
 *   3) законный input.now работает: просроченный день удалён, свежий цел;
 *   4) вход сильнее плана: input.now старит день, даже если план говорит «свеж»;
 *      и наоборот, подложный plan.now не старит день при законном входе.
 *
 * Живое ~/.dsh не читается: только os.tmpdir(). Печатает
 * JANITOR GC SPOOF4 OK: N/N или ... FAILED, код выхода 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { applyPlan } from '../lib/janitor-gc.js';

const DAY = 86400000;
const BASE = Date.now();
const TRASH = 'sessions-trash';
const LOG = 'session.v4.jsonl.zstd';
const WS = 'ws-0702';
const dayOf = (milliseconds) => new Date(milliseconds).toISOString().slice(0, 10);
const FRESH = dayOf(BASE - DAY);
const OLD = dayOf(BASE - 30 * DAY);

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
function home() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0702-now-'));
}
function cleanup(root) {
  fs.rmSync(root, { recursive: true, force: true });
}

/** Сессия в карантине: лог и (если задан) свежий замок; id — архивный в реестре. */
function plantedSession(root, day) {
  const dir = path.join(root, TRASH, day, WS, 'session-locked');
  fs.mkdirSync(dir, { recursive: true });
  const log = path.join(dir, LOG);
  fs.writeFileSync(log, 'log\n');
  touch(log, BASE - 40 * DAY);
  const lock = path.join(dir, 'session.lock');
  fs.writeFileSync(lock, '');
  touch(lock, BASE - 60000);
  writeJson(path.join(root, 'storages', 'workspace.json'), { global: { archivedSessionIds: ['locked'] } });
}

/** Подложный план: home, подложный now и ровно заданные дни к удалению. */
function planOf(root, purge, plantedNow) {
  return { home: root, now: plantedNow, trash: { dir: path.join(root, TRASH), purge } };
}

test('C1 подложный plan.now +400 дней не делает свежий замок старым', () => {
  const root = home();
  try {
    plantedSession(root, OLD);
    const result = applyPlan({ plan: planOf(root, [OLD], BASE + 400 * DAY), env: {} });
    assert.ok(fs.existsSync(path.join(root, TRASH, OLD)), 'день с активной сессией удалён подложным временем');
    assert.deepEqual(result.purged, [], 'в удалённые попал защищённый день');
    const skip = result.journal.find((entry) => entry.action === 'trash-purge-skip' && entry.day === OLD);
    assert.ok(skip, 'отказ дню не в журнале');
    assert.equal(skip.reason, 'protected-lock', 'свежий замок не защитил: ' + skip.reason);
  } finally { cleanup(root); }
});

test('C1 подложный plan.now +400 дней не сокращает возраст свежего дня', () => {
  const root = home();
  try {
    fs.mkdirSync(path.join(root, TRASH, FRESH), { recursive: true });
    const result = applyPlan({ plan: planOf(root, [FRESH], BASE + 400 * DAY), env: {} });
    assert.ok(fs.existsSync(path.join(root, TRASH, FRESH)), 'свежий день удалён подложным временем');
    assert.deepEqual(result.purged, []);
    const skip = result.journal.find((entry) => entry.action === 'trash-purge-skip' && entry.day === FRESH);
    assert.equal(skip && skip.reason, 'not-expired', 'возраст дня посчитан не от часов');
  } finally { cleanup(root); }
});

test('C1 нечисловой input.now не старит день: null, строка и булево — часы', () => {
  for (const value of [null, '999999999999', false]) {
    const root = home();
    try {
      fs.mkdirSync(path.join(root, TRASH, FRESH), { recursive: true });
      const result = applyPlan({ plan: planOf(root, [FRESH], BASE + 400 * DAY), now: value, env: {} });
      assert.ok(fs.existsSync(path.join(root, TRASH, FRESH)), 'нечисло ' + JSON.stringify(value) + ' состарило день');
      assert.deepEqual(result.purged, []);
      const skip = result.journal.find((entry) => entry.action === 'trash-purge-skip' && entry.day === FRESH);
      assert.equal(skip && skip.reason, 'not-expired', 'нечисло ' + JSON.stringify(value) + ' стало временем');
    } finally { cleanup(root); }
  }
});

test('C1 законный input.now работает: просроченный день удалён, свежий цел', () => {
  const root = home();
  try {
    fs.mkdirSync(path.join(root, TRASH, OLD), { recursive: true });
    fs.mkdirSync(path.join(root, TRASH, FRESH), { recursive: true });
    const result = applyPlan({ plan: planOf(root, [OLD, FRESH], BASE + 400 * DAY), now: BASE, env: {} });
    assert.deepEqual(result.purged, [OLD], 'удалён не тот день: ' + result.purged);
    assert.ok(!fs.existsSync(path.join(root, TRASH, OLD)), 'просроченный день не удалён по входу');
    assert.ok(fs.existsSync(path.join(root, TRASH, FRESH)), 'свежий день удалён при законном входе');
  } finally { cleanup(root); }
});

test('C1 вход сильнее плана: план «свеж» не спасает от input.now +400 дней', () => {
  const root = home();
  try {
    fs.mkdirSync(path.join(root, TRASH, FRESH), { recursive: true });
    const result = applyPlan({ plan: planOf(root, [FRESH], BASE), now: BASE + 400 * DAY, env: {} });
    assert.deepEqual(result.purged, [FRESH], 'input.now не старит день: ' + result.purged);
    assert.ok(!fs.existsSync(path.join(root, TRASH, FRESH)), 'день не удалён по законному входу');
  } finally { cleanup(root); }
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('JANITOR GC SPOOF4 ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
