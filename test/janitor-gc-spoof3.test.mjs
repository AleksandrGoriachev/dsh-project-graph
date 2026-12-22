#!/usr/bin/env node
/**
 * 0700: уборка — срок карантина и текущая сессия только из входа применения (C1).
 *
 * Ревью 0699 оставило два остатка «подделанного плана»: срок хранения
 * карантина applyPlan брал fallback-ом из plan.summary.trash, текущую сессию —
 * из plan.currentId. Здесь план подделывается целиком и исполняется на
 * настоящем дереве во временном каталоге:
 *
 *   1) подложные summary.trash.quarantineDays = 0 и 0.001 при входе
 *      quarantineDays: 7 → свежий день карантина не удалён;
 *   2) срок не задан → умолчание модуля (7 дней), а не подложное значение плана;
 *   3) вход сильнее плана: план просит 10000 дней, вход 7 → старый день удалён;
 *   4) подложный currentId: "" при env.DSH_SESSION_ID текущей сессии (замка
 *      нет, лог 30 минут) → текущая сессия не перенесена;
 *   5) законный случай: без env и без замка сессия переносится; подложный
 *      plan.currentId из плана не защищает.
 *
 * Живое ~/.dsh не читается: только os.tmpdir(). Печатает
 * JANITOR GC SPOOF3 OK: N/N или ... FAILED, код выхода 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULT_QUARANTINE_DAYS, applyPlan, collectPlan } from '../lib/janitor-gc.js';

const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
const TODAY = '2026-12-12';
const OLD_DAY = '2026-11-01';
const WS = 'ws-0700';
const TRASH = 'sessions-trash';
const LOG = 'session.v4.jsonl.zstd';
const CURRENT = 'session-live-current';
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
 * Сессия: каталог с логом в base. logAgeMs — возраст записи, archivedDays —
 * запись archivedAt в кэше проекта, lockMinutes — свежий session.lock.
 */
function makeSession(root, base, sid, options = {}) {
  const dir = path.join(base, WS, sid);
  fs.mkdirSync(dir, { recursive: true });
  const log = path.join(dir, LOG);
  fs.writeFileSync(log, 'log:' + sid + '\n');
  touch(log, NOW - options.logAgeMs);
  if (options.lockMinutes !== undefined) {
    const lock = path.join(dir, 'session.lock');
    fs.writeFileSync(lock, '');
    touch(lock, NOW - options.lockMinutes * 60000);
  }
  if (options.archivedDays !== undefined) {
    const id = sid.replace(/^session-/u, '');
    writeJson(path.join(root, 'storages', 'session_projcache', 'sessions', id + '.json'), {
      record: { rows: { archivedAt: { val: String(NOW - options.archivedDays * DAY) } } },
    });
  }
  return dir;
}
function writeRegistry(root, ids) {
  writeJson(path.join(root, 'storages', 'workspace.json'), { global: { archivedSessionIds: ids } });
}

/** Карантин: свежий день (12 часов) и просроченный (41 день), оба без защиты. */
function buildTrashHome() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0700-trash-'));
  makeSession(root, path.join(root, TRASH, TODAY), 'session-fresh-idle', { logAgeMs: 40 * DAY });
  makeSession(root, path.join(root, TRASH, OLD_DAY), 'session-old-idle', { logAgeMs: 40 * DAY });
  writeRegistry(root, ['fresh-idle', 'old-idle']);
  return root;
}
/** Подложный план: purge свежего дня и подложный срок в сводке. */
function forgedTrashPlan(root, plantedDays) {
  const plan = collectPlan({ home: root, env: {}, now: NOW });
  plan.trash.purge = [TODAY];
  plan.summary.trash.quarantineDays = plantedDays;
  return plan;
}
/** Атака сроком: свежий день обязан остаться, отказ — not-expired в журнале. */
function runTrashAttack(plantedDays, input) {
  const root = buildTrashHome();
  try {
    const extra = input === undefined ? {} : { quarantineDays: input };
    const result = applyPlan({ plan: forgedTrashPlan(root, plantedDays), now: NOW, env: {}, ...extra });
    assert.ok(fs.existsSync(path.join(root, TRASH, TODAY)),
      'свежий день удалён подложным сроком ' + plantedDays);
    assert.deepEqual(result.purged, [], 'в удалённые попал свежий день');
    const skip = result.journal.find((entry) => entry.action === 'trash-purge-skip' && entry.day === TODAY);
    assert.ok(skip, 'отказ свежему дню не в журнале');
    assert.equal(skip.reason, 'not-expired', 'свежий день не проверен по сроку: ' + skip.reason);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/** Сессии: текущая без замка с логом 30 минут назад и оседлая архивная. */
function buildMoveHome() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0700-move-'));
  makeSession(root, path.join(root, 'sessions'), CURRENT, { logAgeMs: 30 * 60000, archivedDays: 40 });
  makeSession(root, path.join(root, 'sessions'), 'session-settled', { logAgeMs: 40 * DAY, archivedDays: 40 });
  writeRegistry(root, ['live-current', 'settled']);
  return root;
}
/** Подложный план: collectPlan без env, сверху currentId: "". */
function forgedMovePlan(root) {
  const plan = collectPlan({ home: root, env: {}, now: NOW });
  assert.equal(plan.archive.moves.length, 2, 'фикстура: честный план не с двумя переносами');
  plan.currentId = '';
  return plan;
}

test('C1 подложные quarantineDays=0 и 0.001 при входе 7 не удаляют свежий день', () => {
  runTrashAttack(0, 7);
  runTrashAttack(0.001, 7);
});
test('C1 без входа срок — умолчание модуля 7 дней, а не план', () => {
  assert.equal(DEFAULT_QUARANTINE_DAYS, 7, 'умолчание модуля изменилось');
  runTrashAttack(0.001, undefined);
});
test('C1 вход сильнее плана: старый день удалён при 7, план просил 10000', () => {
  const root = buildTrashHome();
  try {
    const plan = collectPlan({ home: root, env: {}, now: NOW });
    plan.trash.purge = [OLD_DAY];
    plan.summary.trash.quarantineDays = 10000;
    const result = applyPlan({ plan, now: NOW, env: {}, quarantineDays: 7 });
    assert.deepEqual(result.purged, [OLD_DAY], 'удалён не тот день: ' + result.purged);
    assert.ok(!fs.existsSync(path.join(root, TRASH, OLD_DAY)), 'просроченный день не удалён по входу 7');
    assert.ok(fs.existsSync(path.join(root, TRASH, TODAY)), 'свежий день удалён при входе 7');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('C1 подложный currentId="" не переносит текущую сессию из env', () => {
  const root = buildMoveHome();
  try {
    const result = applyPlan({ plan: forgedMovePlan(root), now: NOW, env: { DSH_SESSION_ID: CURRENT } });
    assert.equal(result.moved, 1, 'перенесено не одна оседлая сессия: ' + result.moved);
    assert.ok(fs.existsSync(path.join(root, 'sessions', WS, CURRENT)), 'текущая сессия перенесена');
    assert.ok(!fs.existsSync(path.join(root, TRASH, TODAY, WS, CURRENT)), 'текущая сессия в карантине');
    const skip = result.journal.find((entry) => entry.action === 'quarantine-skip'
      && entry.id === 'live-current');
    assert.ok(skip, 'отказ текущей сессии не в журнале');
    assert.equal(skip.reason, 'current-session', 'причина отказа не current-session: ' + skip.reason);
    assert.ok(fs.existsSync(path.join(root, TRASH, TODAY, WS, 'session-settled')), 'оседлая сессия не перенесена');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('C1 без env и без замка сессия переносится (законный случай)', () => {
  const root = buildMoveHome();
  try {
    const result = applyPlan({ plan: forgedMovePlan(root), now: NOW, env: {} });
    assert.equal(result.moved, 2, 'законные переносы не выполнены: ' + result.moved);
    assert.ok(fs.existsSync(path.join(root, TRASH, TODAY, WS, CURRENT)), 'сессия без env не перенесена');
    assert.ok(!fs.existsSync(path.join(root, 'sessions', WS, CURRENT)), 'исходный каталог остался');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
test('C1 подложный plan.currentId не защищает сессию', () => {
  const root = buildMoveHome();
  try {
    const plan = forgedMovePlan(root);
    plan.currentId = CURRENT;
    const result = applyPlan({ plan, now: NOW, env: {} });
    assert.equal(result.moved, 2, 'подложный plan.currentId защитил сессию: ' + result.moved);
    assert.ok(fs.existsSync(path.join(root, TRASH, TODAY, WS, CURRENT)), 'сессия не перенесена');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('JANITOR GC SPOOF3 ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
