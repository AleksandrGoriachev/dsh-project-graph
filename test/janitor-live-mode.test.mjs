#!/usr/bin/env node
/**
 * 0725: уборщик в рабочем режиме (C2).
 *
 * Реальный tools/session-gc.mjs запускается на временном хранилище (DSH_HOME):
 * живое ~/.dsh не читается и не трогается. Проверки:
 *   - --apply --subagent-days 7 --archive-days 14 --quarantine-days 7 --max N
 *     переносит только старую архивную обычную сессию;
 *   - активная (свежий session.lock), субагентская, неархивная свежая и
 *     архивная моложе срока остаются на месте;
 *   - повторный прогон ничего не переносит и не дописывает журнал;
 *   - --json даёт ровно один объект.
 *
 * 0741: CLI всегда scoped — фикстура лежит в каталоге ключа projectKey от
 * временного корня воркспейса, прогон с DSH_WORKSPACE_ROOT=этот корень.
 *
 * Печатает JANITOR LIVE MODE OK: N/N или ... FAILED, код выхода 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { projectKey } from '../lib/janitor-scope.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CLI = path.join(REPO, 'tools', 'session-gc.mjs');
const DAY = 86400000;
const ARGS = ['--apply', '--json', '--subagent-days', '7', '--archive-days', '14',
  '--quarantine-days', '7', '--max', '5'];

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

function session(base, key, sid, options = {}) {
  const dir = path.join(base, key, sid);
  fs.mkdirSync(dir, { recursive: true });
  const log = path.join(dir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(log, 'log:' + sid + '\n');
  touch(log, Date.now() - options.days * DAY);
  if (options.lock) fs.writeFileSync(path.join(dir, 'session.lock'), '');
  return dir;
}

/** Временное хранилище: одна сессия к переносу, остальные защищены каждая своим признаком. */
function buildHome(workspace) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0741-live-'));
  const key = projectKey(workspace);
  const sessions = path.join(home, 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  const archived = [];
  const archivedOne = (sid, days, options = {}) => {
    session(sessions, key, sid, { days, ...options });
    archived.push(sid);
  };
  archivedOne('session-archived-old', 40);
  archivedOne('session-archived-recent', 5);
  archivedOne('session-locked-old', 40, { lock: true });
  archivedOne('agent-subagent-old', 90);
  session(sessions, key, 'session-unarchived-old', { days: 60 });
  session(sessions, key, 'session-unarchived-fresh', { days: 0 });
  writeJson(path.join(home, 'storages', 'workspace.json'), {
    global: { archivedSessionIds: archived },
  });
  return { home, key };
}

function run(home, workspace, args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, DSH_HOME: home, DSH_SESSION_ID: '', DSH_WORKSPACE_ROOT: workspace },
    timeout: 60000,
  });
}

/** Ответ CLI: exit 0 и ровно одна строка с JSON-объектом. */
function parseJson(result) {
  assert.equal(result.status, 0, 'CLI упал: ' + (result.stderr || result.stdout));
  const lines = String(result.stdout || '').trim().split(/\r?\n/u).filter(Boolean);
  assert.equal(lines.length, 1, 'CLI напечатал не одну строку JSON: ' + lines.length);
  const summary = JSON.parse(lines[0]);
  assert.ok(summary && typeof summary === 'object' && !Array.isArray(summary), 'JSON не объект');
  return summary;
}

/** Каталог перенесённой сессии в карантине, если он есть. */
function movedTarget(home, key) {
  const trash = path.join(home, 'sessions-trash');
  if (!fs.existsSync(trash)) return null;
  for (const day of fs.readdirSync(trash)) {
    const target = path.join(trash, day, key, 'session-archived-old');
    if (fs.existsSync(target)) return target;
  }
  return null;
}

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0741-live-ws-'));
const fixture = buildHome(workspace);
const { home, key } = fixture;
const source = (sid) => path.join(home, 'sessions', key, sid);
try {
  test('C2 --apply: старая архивная сессия перенесена', () => {
    const summary = parseJson(run(home, workspace, ARGS));
    assert.equal(summary.mode, 'apply', 'режим в сводке не apply');
    assert.equal(summary.archive.moved, 1, 'перенесено не одна сессия плана');
    assert.equal(summary.archive.due, 1, 'в план попала не одна сессия');
    assert.ok(movedTarget(home, key), 'архивная сессия не оказалась в карантине');
    assert.ok(!fs.existsSync(source('session-archived-old')), 'исходный каталог перенесённой сессии остался');
  });

  test('C2 --apply: активная, субагентская, неархивная и свежая защищены', () => {
    for (const sid of ['session-locked-old', 'agent-subagent-old', 'session-unarchived-old',
      'session-unarchived-fresh', 'session-archived-recent']) {
      assert.ok(fs.existsSync(source(sid)), 'сессия ' + sid + ' тронута уборкой');
    }
  });

  test('C2 журнал: одна запись о переносе', () => {
    const journal = path.join(home, 'session-gc.log');
    assert.ok(fs.existsSync(journal), 'с --apply журнал не создан');
    const entries = fs.readFileSync(journal, 'utf8').trim().split('\n')
      .filter(Boolean).map((line) => JSON.parse(line));
    assert.equal(entries.length, 1, 'в журнале не одна запись');
    assert.equal(entries[0].action, 'quarantine', 'действие журнала не quarantine');
    assert.equal(entries[0].id, 'archived-old', 'журнал называет не ту сессию');
  });

  test('C2 повторный --apply: ничего не переносится и журнал не растёт', () => {
    const before = fs.readFileSync(path.join(home, 'session-gc.log'), 'utf8');
    const summary = parseJson(run(home, workspace, ARGS));
    assert.equal(summary.mode, 'apply');
    assert.equal(summary.archive.moved, 0, 'повторный прогон что-то перенёс');
    assert.equal(summary.archive.due, 0, 'повторный прогон нашёл сессии к переносу');
    assert.equal(summary.trash.purged, 0, 'повторный прогон удалил карантин');
    assert.ok(movedTarget(home, key), 'перенесённая сессия исчезла из карантина');
    assert.equal(fs.readFileSync(path.join(home, 'session-gc.log'), 'utf8'), before,
      'журнал дописан на пустом прогоне');
  });
} finally {
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(workspace, { recursive: true, force: true });
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('JANITOR LIVE MODE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
