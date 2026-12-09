/**
 * 0547: архивная сессия не выбирается адресатом пробуждения.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deliverableSessions } from '../lib/exchange-targets.js';
import { createExchangeWatcher, decisionsPath, pickLastActive, wakeWorkspaceSession } from '../lib/exchange-watch.js';
import { readArchivedSessions, toArchivedSet } from '../lib/exchange-archive.js';

const FRESH = 'session-11111111-1111-1111-1111-111111111111';
const OLD = 'session-22222222-2222-2222-2222-222222222222';
const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0547-root-'));
const sessions = [
  { sessionId: FRESH, cwd: ROOT, running: true },
  { sessionId: OLD, cwd: ROOT, running: true },
];
const activity = new Map([[FRESH, 200], [OLD, 100]]);


function host() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0547-host-'));
  const structure = path.join(parent, 'dsh-project-graph');
  const workflow = path.join(parent, 'default-workspace');
  fs.mkdirSync(structure, { recursive: true });
  fs.mkdirSync(workflow, { recursive: true });
  const box = path.join(parent, 'coordination');
  const thread = path.join(box, 'threads', 'critic-report');
  fs.mkdirSync(thread, { recursive: true });
  fs.writeFileSync(path.join(box, 'README.md'), [
    '# Канал', '', '| Сторона | Пространство | Что делает |', '| --- | --- | --- |',
    '| `workflow` | `' + workflow.replace(/\\/gu, '/') + '` | спека |',
    '| `structure` | `' + structure.replace(/\\/gu, '/') + '` | панель |', '',
  ].join('\n'));
  return { structure, workflow, box, thread };
}

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

await test('0547-a: pickLastActive пропускает архивную свежайшую', () => {
  const pick = pickLastActive(sessions, ROOT, activity, { archived: [FRESH] });
  assert.equal(pick.agent.sessionId, OLD, 'архивная сессия не должна выбираться');
});

await test('0547-b: deliverableSessions выбрасывает архивную', () => {
  const list = deliverableSessions([FRESH, OLD], new Set(), new Map(), 'wf', new Set([FRESH]));
  assert.deepEqual(list, [OLD]);
});

await test('0547-c/d/e: wakeWorkspaceSession и архив', async () => {
  const realHome = process.env.HOME;
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0547-home-'));
  process.env.HOME = home;
  try {
    const needle = ROOT.replace(/:/gu, '').replace(/\//gu, '-');
    const workspace = path.join(home, '.dsh', 'sessions', 'ws-' + needle);
    for (const [id, stamp] of [[FRESH, 100000], [OLD, 300000]]) {
      const dir = path.join(workspace, id);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, 'session.v4.jsonl.zstd');
      fs.writeFileSync(file, 'x');
      const at = new Date(Date.now() - stamp);
      fs.utimesSync(file, at, at);
    }
    const calls = [];
    const controller = { prompt: async (request) => { calls.push(request.sessionId); } };
    const input = (archived) => ({
      root: ROOT,
      workspace: 'wf',
      getAgents: () => [],
      getArchivedSessions: () => archived,
      getSessionController: () => controller,
    });
    assert.deepEqual(await wakeWorkspaceSession(input([FRESH])), { woken: true, reason: 'last-active', target: OLD });
    assert.deepEqual(calls, [OLD], 'prompt получил не архивную сессию');
    calls.length = 0;
    assert.deepEqual(await wakeWorkspaceSession(input([FRESH, OLD])), { woken: false, reason: 'skip:all-archived' });
    assert.equal(calls.length, 0, 'архивную нельзя поднимать');
    calls.length = 0;
    assert.deepEqual(await wakeWorkspaceSession(input([])), { woken: true, reason: 'last-active', target: FRESH });
    assert.deepEqual(calls, [FRESH], 'пустой архив — прежнее поведение');
  } finally {
    process.env.HOME = realHome;
  }
});

await test('0547: отсутствие сервиса — пустой архив', () => {
  assert.deepEqual(readArchivedSessions({ get: () => null }), []);
  assert.deepEqual([...toArchivedSet(undefined)], []);
});

await test('0547-spawn: все журнальные сессии архивные — spawn не зовётся', async () => {
  const box = host();
  const runtime = { allowedRoots: () => [box.structure, box.workflow], exchange: [], participants: {}, runsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0547-runs-')) };
  let spawns = 0;
  const watcher = createExchangeWatcher({
    runtime,
    getAgents: () => [],
    activityOf: () => new Map([[FRESH, 100]]),
    getArchivedSessions: () => [FRESH],
    getSubagents: () => ({ startActivation: async () => { spawns += 1; return { childId: 'new' }; } }),
    getParent: () => ({ id: 'p' }),
    wakeSpawn: true,
    sessionCacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0547-cache-')),
  });
  fs.writeFileSync(path.join(box.thread, 'a.md'), 'From: structure\nTo: workflow\nDate: 2026-12-05T10:00:00Z\nStatus: request\n\nтело\n');
  await watcher.tick();
  assert.equal(spawns, 0, 'архивную нельзя возобновлять');
  const rows = fs.readFileSync(decisionsPath(runtime), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(rows.some((row) => row.branch === 'skip:all-archived'), 'причина названа в журнале');
});

await test('0547-spawn: есть не архивная — возобновляется она', async () => {
  const box = host();
  const runtime = { allowedRoots: () => [box.structure, box.workflow], exchange: [], participants: {}, runsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0547-runs-')) };
  let resumed = '';
  const watcher = createExchangeWatcher({
    runtime,
    getAgents: () => [],
    activityOf: () => new Map([[FRESH, 100], [OLD, 50]]),
    getArchivedSessions: () => [FRESH],
    getSubagents: () => ({ startActivation: async (input) => { resumed = input.childId || ''; return { childId: 'new' }; } }),
    getParent: () => ({ id: 'p' }),
    wakeSpawn: true,
    sessionCacheDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0547-cache-')),
  });
  fs.writeFileSync(path.join(box.thread, 'a.md'), 'From: structure\nTo: workflow\nDate: 2026-12-05T10:00:00Z\nStatus: request\n\nтело\n');
  await watcher.tick();
  assert.equal(resumed, OLD, 'возобновляется не архивная сессия');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE ARCHIVE WAKE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE ARCHIVE WAKE TEST OK: ' + passed + '/' + passed);
