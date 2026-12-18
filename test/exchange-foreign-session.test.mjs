/** 0738: щит доставки — чужая сессия не получает письмо; кэш сессий в /tmp/pg-0738-*. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExchangeWatcher } from '../lib/exchange-watch.js';
import { escalatePendingReads } from '../lib/exchange-pending-pass.js';
import { readPendingRead, writePendingRead } from '../lib/exchange-pending.js';
import { filterSessionsByRoot, foreignSession, sessionCwdOf } from '../lib/exchange-guard.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0738-'));
const created = [tempRoot];
process.on('exit', () => {
  for (const dir of created.splice(0)) try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
});
const cacheDir = path.join(tempRoot, 'cache');
const options = { sessionCacheDir: cacheDir };
function putCache(sessionId, cwd) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const rows = { workingDirectory: { val: { path: cwd } } };
  fs.writeFileSync(path.join(cacheDir, sessionId + '.json'), JSON.stringify({ record: { rows } }));
}

function hostAt(dir) {
  const structure = path.join(dir, 'structure');
  const workflow = path.join(dir, 'workflow');
  const foreign = path.join(dir, 'foreign');
  const box = path.join(dir, 'coordination');
  const thread = path.join(box, 'threads', 'critic');
  for (const item of [structure, workflow, foreign, thread]) fs.mkdirSync(item, { recursive: true });
  fs.writeFileSync(path.join(box, 'README.md'), [
    '# Канал', '',
    '| Сторона | Пространство | Что делает |',
    '| --- | --- | --- |',
    '| `workflow` | `' + workflow.replace(/\\/gu, '/') + '` | приёмник |',
    '| `structure` | `' + structure.replace(/\\/gu, '/') + '` | отправитель |',
    '', '',
  ].join('\n'));
  return { structure, workflow, foreign, box, thread };
}

function letterAt(host, name, status) {
  const file = path.join(host.thread, name);
  fs.writeFileSync(file, 'From: structure\nTo: workflow\nDate: ' + new Date().toISOString()
    + '\nThread: critic\nStatus: ' + status + '\nSubject: тест\n\nтекст\n');
  return file;
}

function agentOf(id) {
  const inbox = [];
  return { id, sessionId: id, inbox, async sendMessage(input) { inbox.push(input?.content?.[0]?.text || ''); } };
}

const NOW = new Date('2026-12-16T08:00:00Z');

/* (а) helper */

await test('0738-a: foreignSession различает внутри/вне/неизвестно и фильтрует', () => {
  const base = path.join(tempRoot, 'helper');
  const host = hostAt(base);
  putCache('session-inside', host.workflow);
  putCache('session-sub', path.join(host.workflow, 'sub'));
  putCache('session-outside', host.foreign);
  const inside = foreignSession('session-inside', host.workflow, options);
  assert.deepEqual(inside, { foreign: false, known: true, cwd: host.workflow });
  assert.equal(foreignSession('session-sub', host.workflow, options).foreign, false);
  const outside = foreignSession('session-outside', host.workflow, options);
  assert.deepEqual(outside, { foreign: true, known: true, cwd: host.foreign });
  assert.deepEqual(foreignSession('session-unknown', host.workflow, options),
    { foreign: false, known: false, cwd: '' });
  assert.equal(foreignSession('session-outside', '', options).foreign, false, 'пустой корень — прежнее поведение');
  assert.equal(sessionCwdOf('session-inside', options), host.workflow);
  assert.equal(sessionCwdOf('session-unknown', options), '');
  const filtered = filterSessionsByRoot(
    ['session-inside', 'session-outside', 'session-unknown'], host.workflow, options);
  assert.deepEqual(filtered.kept, ['session-inside', 'session-unknown']);
  assert.equal(filtered.dropped.length, 1);
  assert.equal(filtered.dropped[0].session, 'session-outside');
  assert.equal(filtered.dropped[0].cwd, host.foreign);
});
/* (б),(в) эскалация напрямую, по образцу exchange-pending-pass.test.mjs */
function escCtx(runtime, handle, controller) {
  const notes = [];
  const ctx = {
    runtime,
    options,
    liveAgents: () => (handle ? [handle] : []),
    noteDecision: (row) => notes.push(row),
    wakeThrottle: { fits: () => ({ allowed: true }), mark: () => {} },
    deliveryTimeoutMs: 500,
    getSessionController: () => controller || null,
    activityFor: () => new Map(),
    retryAfterMs: 1000,
    letterMarkedSeen: () => false,
  };
  return { ctx, notes };
}

function pendingFor(runtime, session, root, letter) {
  writePendingRead(runtime, [{ attempts: 0, sha256: '', session, root, letter, at: '2026-12-16T06:00:00Z' }]);
  return readPendingRead(runtime).map((entry) => ({ entry }));
}

await test('0738-b: эскалация в чужую сессию не отправляется и снимает pending', async () => {
  const host = hostAt(path.join(tempRoot, 'esc-foreign'));
  putCache('session-foreign', host.foreign);
  const runtime = { runsDir: path.join(tempRoot, 'runs-foreign') };
  const letter = letterAt(host, 'answer.md', 'answer');
  const handle = agentOf('session-foreign');
  let prompts = 0;
  const controller = { prompt: async () => { prompts += 1; return { accepted: true }; } };
  const { ctx, notes } = escCtx(runtime, handle, controller);
  const due = pendingFor(runtime, 'session-foreign', host.workflow, letter);
  await escalatePendingReads(ctx, due, NOW, { dirs: [host.box, host.structure, host.workflow] });
  assert.equal(handle.inbox.length, 0, 'handle.followup/sendMessage не вызваны');
  assert.equal(prompts, 0, 'controller.prompt не вызван');
  const row = notes.at(-1);
  assert.equal(row.branch, 'skip:foreign-session');
  assert.match(row.cause, /чужая сессия/u);
  assert.ok(row.cause.includes(host.foreign), 'cause называет cwd чужой сессии');
  assert.ok(row.cause.includes(host.workflow), 'cause называет корень адресата');
  assert.equal(row.session, 'session-foreign');
  assert.equal(readPendingRead(runtime).length, 0, 'запись pending удалена, а не обновлена');
});

await test('0738-c: эскалация в свою сессию доставлена, журнал называет её id', async () => {
  const host = hostAt(path.join(tempRoot, 'esc-own'));
  putCache('session-own', path.join(host.workflow, 'sub'));
  const runtime = { runsDir: path.join(tempRoot, 'runs-own') };
  const letter = letterAt(host, 'answer.md', 'answer');
  const handle = agentOf('session-own');
  const { ctx, notes } = escCtx(runtime, handle, null);
  const due = pendingFor(runtime, 'session-own', host.workflow, letter);
  await escalatePendingReads(ctx, due, NOW, { dirs: [host.box, host.structure, host.workflow] });
  assert.equal(handle.inbox.length, 1, 'своя сессия получила повторную подачу');
  const row = notes.at(-1);
  assert.equal(row.branch, 'delivered:escalation');
  assert.equal(row.session, 'session-own');
  const pending = readPendingRead(runtime);
  assert.equal(pending.length, 1);
  assert.equal(pending[0].attempts, 1);
});
/* (г) обычный проход через сторож */
function watcherFor(host, name, agents, activity, controller) {
  const runtime = {
    allowedRoots: () => [host.structure, host.workflow],
    exchange: [], participants: {}, me: null, runs: new Map(),
    runsDir: path.join(tempRoot, 'runs-' + name),
  };
  const decisions = path.join(tempRoot, 'decisions-' + name + '.jsonl');
  const watcher = createExchangeWatcher({
    runtime,
    sessionCacheDir: cacheDir,
    seenPath: path.join(tempRoot, 'seen-' + name + '.json'),
    decisionsPath: decisions,
    heartbeat: false,
    backlogMs: 24 * 60 * 60 * 1000,
    getAgents: () => ({ list: () => agents }),
    activityOf: (root) => (root === host.workflow ? activity : new Map()),
    getSessionController: () => controller || null,
  });
  const rows = () => {
    if (!fs.existsSync(decisions)) return [];
    return fs.readFileSync(decisions, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
  };
  return { watcher, rows };
}

await test('0738-g1: чужой handle не получает sendViaHandle, чужой кандидат не получает prompt', async () => {
  const host = hostAt(path.join(tempRoot, 'normal-foreign'));
  putCache('session-foreign', host.foreign);
  putCache('session-own', host.workflow);
  letterAt(host, 'request.md', 'request');
  const foreignHandle = agentOf('session-foreign');
  const prompts = [];
  const controller = { prompt: async (request) => { prompts.push(request); return { accepted: true }; } };
  const now = Date.now();
  const activity = new Map([['session-foreign', now], ['session-own', now - 1000]]);
  const { watcher, rows } = watcherFor(host, 'foreign', [foreignHandle], activity, controller);
  await watcher.tick();
  assert.equal(foreignHandle.inbox.length, 0, 'чужой handle не получил письмо');
  assert.equal(prompts.length, 1, 'вместо чужого выбран свой кандидат');
  assert.equal(prompts[0].sessionId, 'session-own');
  assert.ok(!prompts.some((item) => item.sessionId === 'session-foreign'), 'чужому кандидату prompt не звали');
  const delivered = rows().find((row) => row.branch === 'delivered');
  assert.ok(delivered, 'своя доставка записана');
  assert.equal(delivered.session, 'session-own', 'журнал называет фактическую сессию вручения');
});

await test('0738-g2: handle с объектом session — журнал пишет id, а не [object Object]', async () => {
  const host = hostAt(path.join(tempRoot, 'normal-object'));
  putCache('session-wf-object', host.workflow);
  letterAt(host, 'request.md', 'request');
  const inbox = [];
  const handle = {
    session: { id: 'session-wf-object' },
    cwd: host.workflow,
    async sendMessage(input) { inbox.push(input?.content?.[0]?.text || ''); },
  };
  const { watcher, rows } = watcherFor(host, 'object', [handle], new Map(), null);
  await watcher.tick();
  assert.equal(inbox.length, 1, 'письмо вручено handle');
  const row = rows().find((item) => item.branch === 'delivered');
  assert.ok(row, 'решение delivered записано');
  assert.equal(row.session, 'session-wf-object');
  assert.notEqual(row.session, '[object Object]');
});

await test('0738-g3: handle без id — в журнал не пишется root/target', async () => {
  const host = hostAt(path.join(tempRoot, 'normal-noid'));
  letterAt(host, 'request.md', 'request');
  const inbox = [];
  const handle = {
    cwd: host.workflow,
    async sendMessage(input) { inbox.push(input?.content?.[0]?.text || ''); },
  };
  const { watcher, rows } = watcherFor(host, 'noid', [handle], new Map(), null);
  await watcher.tick();
  assert.equal(inbox.length, 1, 'письмо вручено handle');
  const row = rows().find((item) => item.branch === 'delivered');
  assert.ok(row, 'решение delivered записано');
  assert.equal(row.session, undefined, 'без id сессии поле session не пишется');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE FOREIGN SESSION FAILED: ' + passed + '/' + (passed + failures.length));
  process.exit(1);
}
console.log('EXCHANGE FOREIGN SESSION OK: ' + passed + '/' + passed);
