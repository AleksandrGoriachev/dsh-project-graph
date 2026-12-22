#!/usr/bin/env node
/**
 * 0741: уборщик чистит только свой воркспейс (C1).
 *
 * Проверки на временном HOME и двух временных воркспейсах A и B (ключи —
 * projectKey): векторы projectKey; collectPlan({workspace:A}) видит сессии,
 * due/moves и purge только A; applyPlan переносит только A и удаляет только
 * <day>/<A>, чужой карантин B остаётся; подложный move из B отвергается
 * причиной foreign-workspace; CLI (--json/--apply) с DSH_WORKSPACE_ROOT=A и без
 * env, но cwd=A, считает и чистит только A; runJanitor передаёт
 * DSH_WORKSPACE_ROOT=root. Живое ~/.dsh не читается и не трогается.
 *
 * Печатает JANITOR SCOPE OK: N/N или ... FAILED, код выхода 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { projectKey } from '../lib/janitor-scope.js';
import { applyPlan, collectPlan } from '../lib/janitor-gc.js';
import { runJanitor } from '../lib/janitor-run.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CLI = path.join(REPO, 'tools', 'session-gc.mjs');
const DAY = 86400000;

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

function touch(file, milliseconds) {
  const at = new Date(milliseconds);
  fs.utimesSync(file, at, at);
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value));
}

function dayName(daysAgo) {
  return new Date(Date.now() - daysAgo * DAY).toISOString().slice(0, 10);
}

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0741-scope-'));
const wsA = path.join(base, 'ws-a');
const wsB = path.join(base, 'ws-b');
fs.mkdirSync(wsA, { recursive: true });
fs.mkdirSync(wsB, { recursive: true });
const keyA = projectKey(wsA);
const keyB = projectKey(wsB);

/** Сессия хранилища: каталог key/sid, файл лога старше archiveDays. */
function makeSession(home, key, sid, options = {}) {
  const root = options.trashDay
    ? path.join(home, 'sessions-trash', options.trashDay)
    : path.join(home, 'sessions');
  const dir = path.join(root, key, sid);
  fs.mkdirSync(dir, { recursive: true });
  const log = path.join(dir, 'session.v4.jsonl.zstd');
  fs.writeFileSync(log, 'log:' + sid + '\n');
  touch(log, Date.now() - (options.days === undefined ? 40 : options.days) * DAY);
  return dir;
}

/**
 * Свежее хранилище: старые архивные сессии A и B, старый карантин обоих в
 * одном дне, чужой день только с B и молодой карантин A.
 */
function buildHome() {
  const home = fs.mkdtempSync(path.join(base, 'home-'));
  const oldDay = dayName(10);
  const recentDay = dayName(2);
  const foreignDay = dayName(11);
  const archived = [];
  const add = (sid, key, options = {}) => {
    makeSession(home, key, sid, options);
    archived.push(sid);
  };
  add('session-a-old', keyA);
  add('session-b-old', keyB);
  add('session-a-trash', keyA, { trashDay: oldDay });
  add('session-b-trash', keyB, { trashDay: oldDay });
  add('session-b-only', keyB, { trashDay: foreignDay });
  add('session-a-recent', keyA, { trashDay: recentDay });
  writeJson(path.join(home, 'storages', 'workspace.json'), {
    global: { archivedSessionIds: archived },
  });
  return { home, oldDay, recentDay, foreignDay };
}

/** Есть ли сессия в карантине под нашим ключом (день ищем перебором). */
function trashHas(home, key, sid) {
  const trash = path.join(home, 'sessions-trash');
  if (!fs.existsSync(trash)) return false;
  return fs.readdirSync(trash).some((day) => fs.existsSync(path.join(trash, day, key, sid)));
}

function runCli(home, options, args) {
  const env = { ...process.env, DSH_HOME: home, DSH_SESSION_ID: '' };
  delete env.DSH_WORKSPACE_ROOT;
  if (options.workspace !== undefined) env.DSH_WORKSPACE_ROOT = options.workspace;
  return spawnSync(process.execPath, [CLI, ...args], {
    cwd: options.cwd || REPO,
    env,
    encoding: 'utf8',
    timeout: 60000,
  });
}

try {
  await test('projectKey: векторы DSH и границы', () => {
    assert.equal(projectKey('/srv/example/Documents/deepseek-harness/dsh-project-graph'),
      '--srv-example-Documents-deepseek-harness-dsh-project-graph--');
    assert.equal(projectKey('/srv/example/Documents/deepseek-harness/TV Kanban'),
      '--srv-example-Documents-deepseek-harness-TV~0020Kanban--');
    assert.equal(projectKey('C:\\Users\\Goryachev\\x'), '--C-Users-Goryachev-x--');
    assert.equal(projectKey('/'), '--root--', 'корень не стал root');
    assert.equal(projectKey('/a~b'), '--a~007Eb--', 'тильда не закодирована ~007E');
    assert.throws(() => projectKey(''), 'пустой путь не ошибка');
    assert.throws(() => projectKey(null), TypeError, 'нестроковый путь не TypeError');
  });

  await test('collectPlan: sessions/due/moves/purge только A', () => {
    const { home, oldDay, recentDay, foreignDay } = buildHome();
    const plan = collectPlan({ home, env: {}, now: Date.now(), workspace: wsA });
    assert.equal(plan.workspaceKey, keyA, 'ключ scope в плане неверен');
    assert.deepEqual(plan.sessions.map((s) => s.sid), ['session-a-old'], 'в план попали чужие сессии');
    assert.deepEqual(plan.archive.due.map((s) => s.sid), ['session-a-old']);
    assert.deepEqual(plan.archive.moves.map((m) => m.sid), ['session-a-old']);
    assert.ok(plan.archive.moves.every((m) => m.workspace === keyA), 'move не нашего воркспейса');
    assert.deepEqual(plan.trash.purge, [oldDay], 'purge не только наш старый день');
    assert.ok(!plan.trash.purge.includes(recentDay), 'молодой карантин попал в purge');
    assert.ok(!plan.trash.purge.includes(foreignDay), 'чужой день попал в purge');
  });

  await test('applyPlan: переносит только A, карантин B цел', () => {
    const { home, oldDay, foreignDay } = buildHome();
    const now = Date.now();
    const plan = collectPlan({ home, env: {}, now, workspace: wsA });
    const result = applyPlan({ plan, env: {}, now });
    assert.equal(result.moved, 1, 'перенесено не одна сессия A');
    assert.deepEqual(result.purged, [oldDay], 'очищен не один наш день');
    assert.ok(trashHas(home, keyA, 'session-a-old'), 'A не перенесена в свой карантин');
    assert.ok(!fs.existsSync(path.join(home, 'sessions', keyA, 'session-a-old')));
    assert.ok(fs.existsSync(path.join(home, 'sessions', keyB, 'session-b-old')), 'сессия B тронута');
    assert.ok(!fs.existsSync(path.join(home, 'sessions-trash', oldDay, keyA)), 'наша подпапка дня осталась');
    assert.ok(fs.existsSync(path.join(home, 'sessions-trash', oldDay, keyB, 'session-b-trash')),
      'карантин B в том же дне удалён');
    assert.ok(fs.existsSync(path.join(home, 'sessions-trash', foreignDay, keyB, 'session-b-only')),
      'чужой день тронут');
    assert.ok(result.journal.some((e) => e.action === 'trash-purge' && e.day === oldDay),
      'чистка дня не в журнале');
  });

  await test('applyPlan: подложный move из B — foreign-workspace, B цел', () => {
    const { home } = buildHome();
    const now = Date.now();
    const planA = collectPlan({ home, env: {}, now, workspace: wsA });
    const planB = collectPlan({ home, env: {}, now, workspace: wsB });
    assert.equal(planB.archive.moves.length, 1, 'фикстура: у B нет move');
    /* Цель — внутри нашего карантина: отказ обязан дать именно foreign-workspace. */
    const forged = {
      ...planB.archive.moves[0],
      target: path.join(home, 'sessions-trash', planA.day, keyA, 'session-b-old'),
    };
    planA.archive.moves = [forged];
    const result = applyPlan({ plan: planA, env: {}, now });
    assert.equal(result.moved, 0, 'чужой move выполнен');
    assert.ok(result.journal.some((e) => e.action === 'quarantine-skip'
      && e.reason === 'foreign-workspace'), 'отказа foreign-workspace нет в журнале');
    assert.ok(fs.existsSync(path.join(home, 'sessions', keyB, 'session-b-old')), 'сессия B тронута');
    assert.ok(!trashHas(home, keyA, 'session-b-old'), 'сессия B оказалась в нашем карантине');
  });

  await test('CLI --json: DSH_WORKSPACE_ROOT=A и cwd=A видят только A', () => {
    const { home, oldDay } = buildHome();
    for (const options of [{ workspace: wsA }, { cwd: wsA }]) {
      const result = runCli(home, options, ['--json']);
      assert.equal(result.status, 0, 'CLI упал: ' + result.stderr);
      const lines = String(result.stdout).trim().split(/\r?\n/u).filter(Boolean);
      assert.equal(lines.length, 1, 'CLI напечатал не одну строку JSON');
      const summary = JSON.parse(lines[0]);
      assert.equal(summary.sessions.total, 1, 'в сводку попали чужие сессии');
      assert.equal(summary.archive.moves, 1, 'план переноса неверен');
      assert.deepEqual(summary.trash.purge, [oldDay], 'purge не наш день');
      assert.equal(summary.archive.oldest[0].workspace, keyA, 'oldest не нашего воркспейса');
    }
  });

  await test('CLI --apply не трогает B', () => {
    const { home, oldDay, foreignDay } = buildHome();
    const result = runCli(home, { workspace: wsA }, ['--apply', '--json']);
    assert.equal(result.status, 0, 'CLI упал: ' + result.stderr);
    const summary = JSON.parse(String(result.stdout).trim());
    assert.equal(summary.archive.moved, 1, 'перенесено не одна сессия A');
    assert.equal(summary.trash.purged, 1, 'очищен не один день');
    assert.ok(trashHas(home, keyA, 'session-a-old'), 'A не перенесена');
    assert.ok(fs.existsSync(path.join(home, 'sessions', keyB, 'session-b-old')), 'сессия B тронута');
    assert.ok(!fs.existsSync(path.join(home, 'sessions-trash', oldDay, keyA)), 'A-подпапка дня осталась');
    assert.ok(fs.existsSync(path.join(home, 'sessions-trash', oldDay, keyB, 'session-b-trash')),
      'карантин B удалён');
    assert.ok(fs.existsSync(path.join(home, 'sessions-trash', foreignDay, keyB, 'session-b-only')),
      'чужой день тронут');
  });

  await test('runJanitor передаёт DSH_WORKSPACE_ROOT=root', async () => {
    const wsRoot = path.join(base, 'janitor-ws');
    fs.mkdirSync(wsRoot, { recursive: true });
    const envFile = path.join(base, 'janitor-env.json');
    const script = path.join(base, 'fake-gc.mjs');
    fs.writeFileSync(script,
      'import fs from "node:fs";\n'
      + 'fs.writeFileSync(' + JSON.stringify(envFile)
      + ', JSON.stringify({ root: process.env.DSH_WORKSPACE_ROOT }));\n'
      + 'console.log(JSON.stringify({ sessions: { total: 1 } }));\n', 'utf8');
    const result = await runJanitor({
      root: wsRoot,
      node: { id: 'janitor', type: 'janitor', role: 'уборщик сессий', script },
      at: new Date(),
      graph: { edges: [] },
      runtime: {},
      writeNodeReport: () => 'docs/janitor/report.md',
      async deliverReport() { return { delivered: 'exchange/report.md', problem: null }; },
    });
    assert.equal(result.state, 'done', 'прогон не done: ' + (result.message || ''));
    const seen = JSON.parse(fs.readFileSync(envFile, 'utf8'));
    assert.equal(seen.root, path.resolve(wsRoot), 'DSH_WORKSPACE_ROOT не равен root');
  });
} finally {
  fs.rmSync(base, { recursive: true, force: true });
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('JANITOR SCOPE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
