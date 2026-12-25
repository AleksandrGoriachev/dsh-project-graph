#!/usr/bin/env node
/**
 * 0696: CLI уборки сессий (C2).
 *
 * Чёрный ящик: tools/session-gc.mjs запускается на временном хранилище
 * (DSH_HOME), живое ~/.dsh не читается и не трогается. Проверки:
 *
 *   - по умолчанию — отчёт и ноль записи, --json — одна строка JSON;
 *   - --apply переносит только архивные неактивные обычные сессии и чистит
 *     только просроченный карантин; субагентская и неархивная не трогаются;
 *   - --bogus → exit 2 и перечень поддерживаемых аргументов;
 *   - --prune и --home отклоняются (exit 2) — их нет;
 *   - --subagent-days принимается ради совместимости с lib/janitor-run.js.
 *
 * 0741: CLI всегда scoped — фикстуры лежат в каталоге ключа projectKey от
 * временного корня воркспейса, прогон идёт с DSH_WORKSPACE_ROOT=этот корень.
 *
 * Печатает JANITOR GC CLI OK: N/N или ... FAILED, код выхода 1.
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

/** День карантина в формате уборки: YYYY-MM-DD для момента «N дней назад». */
function dayName(daysAgo) {
  return new Date(Date.now() - daysAgo * DAY).toISOString().slice(0, 10);
}

/**
 * Временное хранилище: одна архивная старая, неархивная, субагентская,
 * активная (замок) сессии и карантин из двух дней — просроченного и молодого.
 * Сессии лежат в каталоге ключа временного воркспейса.
 */
function buildHome(workspace) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0741-cli-'));
  const key = projectKey(workspace);
  const now = Date.now();
  const archived = [];

  const session = (base, sid, options = {}) => {
    const dir = path.join(base, key, sid);
    fs.mkdirSync(dir, { recursive: true });
    const log = path.join(dir, 'session.v4.jsonl.zstd');
    fs.writeFileSync(log, 'log:' + sid + '\n');
    touch(log, now - options.days * DAY);
    if (options.lock) {
      const lock = path.join(dir, 'session.lock');
      fs.writeFileSync(lock, '');
    }
    return dir;
  };

  const sessions = path.join(home, 'sessions');
  fs.mkdirSync(sessions, { recursive: true });
  session(sessions, 'session-archived-old', { days: 40 });
  archived.push('session-archived-old');
  writeJson(path.join(home, 'storages', 'session_projcache', 'sessions', 'archived-old.json'), {
    record: { rows: { archivedAt: { val: String(now - 40 * DAY) } } },
  });
  session(sessions, 'session-unarchived-old', { days: 60 });
  session(sessions, 'agent-subagent-old', { days: 90 });
  archived.push('agent-subagent-old');
  session(sessions, 'session-locked-old', { days: 40, lock: true });
  archived.push('session-locked-old');

  const oldTrashDay = dayName(10);
  const recentTrashDay = dayName(2);
  const oldTrash = path.join(home, 'sessions-trash', oldTrashDay);
  session(oldTrash, 'session-archived-oldtrash', { days: 40 });
  archived.push('session-archived-oldtrash');
  const recentTrash = path.join(home, 'sessions-trash', recentTrashDay);
  session(recentTrash, 'session-archived-newtrash', { days: 40 });
  archived.push('session-archived-newtrash');

  writeJson(path.join(home, 'storages', 'workspace.json'), {
    global: { archivedSessionIds: archived },
  });
  return { home, oldTrashDay, recentTrashDay, key };
}

/**
 * Хранилище ради флага срока: один архивный день карантина двухдневной
 * давности. При сроке 7 дней он цел, при сроке 1 день — просрочен.
 */
function buildQuarantineHome(workspace) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0741-cli-q-'));
  const key = projectKey(workspace);
  const day = dayName(2);
  const dir = path.join(home, 'sessions-trash', day, key, 'session-archived-two-days');
  fs.mkdirSync(dir, { recursive: true });
  const log = path.join(dir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(log, 'log\n');
  touch(log, Date.now() - 40 * DAY);
  writeJson(path.join(home, 'storages', 'workspace.json'), {
    global: { archivedSessionIds: ['session-archived-two-days'] },
  });
  return { home, day, key };
}

/** Запуск CLI на временном хранилище: живые переменные DSH не влияют. */
function run(home, workspace, args) {
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: REPO,
    encoding: 'utf8',
    env: { ...process.env, DSH_HOME: home, DSH_SESSION_ID: '', DSH_WORKSPACE_ROOT: workspace },
    timeout: 60000,
  });
}

function parseJson(result) {
  const lines = String(result.stdout || '').trim().split(/\r?\n/u).filter(Boolean);
  assert.equal(lines.length, 1, 'CLI напечатал не одну строку JSON: ' + lines.length);
  return JSON.parse(lines[0]);
}

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0741-cli-ws-'));
const fixture = buildHome(workspace);
const { home, key } = fixture;
try {
  test('C2 по умолчанию отчёт, ноль записи', () => {
    const result = run(home, workspace, []);
    assert.equal(result.status, 0, 'отчёт завершился не нулём: ' + result.stderr);
    assert.match(result.stdout, /режим: отчёт \(ничего не пишется\)/u, 'режим отчёта не назван');
    assert.match(result.stdout, /применить: node tools\/session-gc\.mjs --apply/u, 'нет подсказки про --apply');
    assert.ok(!fs.existsSync(path.join(home, 'session-gc.log')), 'журнал создан без --apply');
    assert.ok(fs.existsSync(path.join(home, 'sessions', key, 'session-archived-old')),
      'отчёт без --apply перенёс сессию');
  });

  test('C2 --json exit 0 и сводка', () => {
    const result = run(home, workspace, ['--json']);
    assert.equal(result.status, 0, 'JSON-отчёт упал: ' + result.stderr);
    const summary = parseJson(result);
    assert.equal(summary.mode, 'dry-run', 'режим в сводке не dry-run');
    assert.equal(summary.sessions.total, 4, 'счётчик сессий неверен');
    assert.equal(summary.sessions.subagent, 1, 'счётчик субагентских неверен');
    assert.equal(summary.archive.moves, 1, 'план переноса неверен');
    assert.deepEqual(summary.trash.purge, [fixture.oldTrashDay], 'к удалению не тот день карантина');
    assert.ok(!fs.existsSync(path.join(home, 'session-gc.log')), 'JSON-отчёт создал журнал');
  });

  test('C2 --apply переносит только разрешённое', () => {
    const result = run(home, workspace, ['--apply', '--json']);
    assert.equal(result.status, 0, 'применение упало: ' + result.stderr);
    const summary = parseJson(result);
    assert.equal(summary.mode, 'apply', 'режим в сводке не apply');
    assert.equal(summary.archive.moved, 1, 'перенесено не одна сессия плана');
    assert.equal(summary.trash.purged, 1, 'удалён не один день карантина');

    const today = new Date().toISOString().slice(0, 10);
    const target = path.join(home, 'sessions-trash', today, key, 'session-archived-old');
    assert.ok(fs.existsSync(target), 'архивная сессия не перенесена в карантин');
    assert.ok(!fs.existsSync(path.join(home, 'sessions', key, 'session-archived-old')),
      'исходный каталог перенесённой сессии остался');
    assert.ok(fs.existsSync(path.join(home, 'sessions', key, 'agent-subagent-old')),
      'субагентская сессия тронута уборкой');
    assert.ok(fs.existsSync(path.join(home, 'sessions', key, 'session-unarchived-old')),
      'неархивная сессия тронута уборкой');
    assert.ok(fs.existsSync(path.join(home, 'sessions', key, 'session-locked-old')),
      'активная сессия тронута уборкой');
    assert.ok(!fs.existsSync(path.join(home, 'sessions-trash', fixture.oldTrashDay)),
      'просроченный карантин не удалён');
    assert.ok(fs.existsSync(path.join(home, 'sessions-trash', fixture.recentTrashDay)),
      'молодой карантин удалён');

    const journalFile = path.join(home, 'session-gc.log');
    assert.ok(fs.existsSync(journalFile), 'с --apply журнал не создан');
    const entries = fs.readFileSync(journalFile, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    assert.equal(entries.length, 2, 'в журнале не 2 записи (перенос + чистка)');
    assert.deepEqual(entries.map((entry) => entry.action).sort(), ['quarantine', 'trash-purge'],
      'действия журнала не те');
  });

  test('C2 --subagent-days принимается для janitor-run', () => {
    const result = run(home, workspace, ['--json', '--subagent-days', '7', '--archive-days', '14',
      '--quarantine-days', '7', '--max', '2000']);
    assert.equal(result.status, 0, 'аргументы lib/janitor-run.js отклонены: ' + result.stderr);
    const summary = parseJson(result);
    assert.equal(summary.mode, 'dry-run', 'лишний прогон изменил режим');
  });

  test('C2 --quarantine-days применяет срок из флага', () => {
    const second = buildQuarantineHome(workspace);
    try {
      const report = run(second.home, workspace, ['--json', '--quarantine-days', '1']);
      assert.equal(report.status, 0, 'отчёт с флагом упал: ' + report.stderr);
      assert.deepEqual(parseJson(report).trash.purge, [second.day],
        'CLI не применил срок из флага в отчёте');
      assert.ok(fs.existsSync(path.join(second.home, 'sessions-trash', second.day)),
        'день удалён без --apply');
      const byDefault = run(second.home, workspace, ['--json']);
      assert.deepEqual(parseJson(byDefault).trash.purge, [],
        'при умолчании 7 дней двухдневный день попал в удаление');
      const applied = run(second.home, workspace, ['--apply', '--json', '--quarantine-days', '1']);
      assert.equal(applied.status, 0, 'применение с флагом упало: ' + applied.stderr);
      assert.equal(parseJson(applied).trash.purged, 1, 'CLI не удалил день по сроку из флага');
      assert.ok(!fs.existsSync(path.join(second.home, 'sessions-trash', second.day)),
        'день с флагом 1 день остался');
    } finally {
      fs.rmSync(second.home, { recursive: true, force: true });
    }
  });

  test('C2 --bogus exit 2 и перечень аргументов', () => {
    const result = run(home, workspace, ['--bogus']);
    assert.equal(result.status, 2, 'неизвестный аргумент не дал exit 2');
    assert.match(result.stderr, /--bogus/u, 'ошибка не называет аргумент');
    assert.match(result.stderr, /--archive-days/u, 'нет перечня поддерживаемых аргументов');
  });

  test('C2 --prune и --home отклоняются', () => {
    const prune = run(home, workspace, ['--prune']);
    assert.equal(prune.status, 2, '--prune не отклонён');
    assert.match(prune.stderr, /--prune/u, 'ошибка не называет --prune');
    const external = run(home, workspace, ['--home', path.join(home, 'other')]);
    assert.equal(external.status, 2, '--home не отклонён');
    assert.match(external.stderr, /--home/u, 'ошибка не называет --home');
  });

  test('C2 нечисловой срок отклоняется', () => {
    const result = run(home, workspace, ['--archive-days', '0']);
    assert.equal(result.status, 2, 'нулевой срок не отклонён');
    assert.match(result.stderr, /положительное число/u, 'ошибка не говорит про положительное число');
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
console.log('JANITOR GC CLI ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
