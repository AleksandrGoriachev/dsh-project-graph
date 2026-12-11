/**
 * 0549: архивная сессия не поднимается эскалацией; firstNonArchived.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { firstNonArchived } from '../lib/exchange-archive.js';
import { readPendingRead, writePendingRead } from '../lib/exchange-pending.js';
import { escalatePendingReads } from '../lib/exchange-pending-pass.js';
import { createExchangeWatcher, decisionsPath } from '../lib/exchange-watch.js';
import { letterSha256 } from '../lib/exchange-io.js';

const ARCHIVED = 'session-aaaaaaaa-1111-1111-1111-111111111111';

function agent(id, cwd, label) {
  const inbox = [];
  return { id, sessionId: id, cwd, label, running: true, inbox, async sendMessage(message) { inbox.push(message && Array.isArray(message.content) ? message.content[0].text : String(message)); } };
}
function host() {
  const parent = temp('pg-0549-host-');
  const structure = path.join(parent, 'dsh-project-graph');
  const workflow = path.join(parent, 'default-workspace');
  fs.mkdirSync(structure, { recursive: true });
  fs.mkdirSync(workflow, { recursive: true });
  const box = path.join(parent, 'coordination');
  const thread = path.join(box, 'threads', 'critic-report');
  fs.mkdirSync(thread, { recursive: true });
  fs.writeFileSync(path.join(box, 'README.md'), ['# Канал', '', '| Сторона | Пространство | Что делает |', '| --- | --- | --- |',
    '| `workflow` | `' + workflow.replace(/\\/gu, '/') + '` | спека |', '| `structure` | `' + structure.replace(/\\/gu, '/') + '` | панель |', ''].join('\n'));
  return { structure, workflow, box, thread };
}

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

await test('0549-a: firstNonArchived — смешанный и все архивные', () => {
  const live = 'session-bbbbbbbb-2222-2222-2222-222222222222';
  assert.equal(firstNonArchived([{ sessionId: ARCHIVED }, { sessionId: live }], [ARCHIVED]).sessionId, live);
  assert.equal(firstNonArchived([{ sessionId: ARCHIVED }], new Set([ARCHIVED])), null);
});

function fixture(archived) {
  const root = temp('pg-0549-root-');
  const letter = path.join(root, 'answer.md');
  fs.writeFileSync(letter, 'From: workflow\nTo: structure\nDate: 2026-12-05T18:00:00Z\nStatus: answer\n\nтело\n');
  const runtime = { runsDir: temp('pg-0549-runs-') };
  const entry = { session: ARCHIVED, root, letter, sha256: '', at: '2026-12-05T17:00:00Z', attempts: 0 };
  writePendingRead(runtime, [entry]);
  const notes = [];
  const calls = [];
  const ctx = {
    runtime,
    liveAgents: () => [],
    activityFor: () => new Map(),
    wakeThrottle: { fits: () => ({ allowed: true }), mark: () => {} },
    deliveryTimeoutMs: 10,
    retryAfterMs: 1000,
    noteDecision: (row) => notes.push(row),
    letterMarkedSeen: () => false,
    getSessionController: () => ({ prompt: async (request) => { calls.push(request.sessionId); } }),
  };
  return { runtime, entry, ctx, notes, calls };
}

await test('0549-b: архивная эскалация не вызывает prompt, растёт attempts/retryAt', async () => {
  const f = fixture([ARCHIVED]);
  await escalatePendingReads(f.ctx, [{ entry: f.entry }], new Date('2026-12-05T19:00:00Z'), { dirs: [f.entry.root], archived: new Set([ARCHIVED]) });
  assert.deepEqual(f.calls, [], 'prompt не должен вызываться для архивной');
  const row = readPendingRead(f.runtime)[0];
  assert.equal(row.attempts, 1);
  assert.ok(row.retryAt);
  assert.ok(f.notes.some((note) => note.branch === 'skip:archived'));
});

await test('0549-c: без архива эскалация снова доставляет', async () => {
  const f = fixture([]);
  await escalatePendingReads(f.ctx, [{ entry: f.entry }], new Date('2026-12-05T19:00:00Z'), { dirs: [f.entry.root], archived: new Set() });
  assert.deepEqual(f.calls, [ARCHIVED], 'контроль: prompt вызван');
  assert.equal(readPendingRead(f.runtime)[0].retryAt, '');
});

await test('0549-M-c: архивная эскалация в проходе не зовёт prompt', async () => {
  const box = host();
  const runtime = { allowedRoots: () => [box.structure, box.workflow], exchange: [], participants: {}, runsDir: temp('pg-0549-runs-') };
  const calls = [];
  const letter = path.join(box.thread, 'answer.md');
  const text = 'From: structure\nTo: workflow\nDate: ' + new Date().toISOString() + '\nThread: critic-report\nStatus: answer\n\nтело\n';
  fs.writeFileSync(letter, text);
  const sha = letterSha256(text);
  const journal = decisionsPath(runtime);
  fs.mkdirSync(path.dirname(journal), { recursive: true });
  fs.writeFileSync(journal, JSON.stringify({ branch: 'delivered', letter: 'threads/critic-report/answer.md', sha256: sha }) + '\n');
  writePendingRead(runtime, [{ session: ARCHIVED, root: box.workflow, letter, sha256: sha, at: new Date(Date.now() - 31 * 60 * 1000).toISOString(), attempts: 0 }]);
  const watcher = createExchangeWatcher({
    runtime,
    getAgents: () => [],
    activityOf: () => new Map([[ARCHIVED, Date.now()]]),
    getArchivedSessions: () => [ARCHIVED],
    getSessionController: () => ({ prompt: async (request) => { calls.push(request.sessionId); } }),
  });
  await watcher.tick();
  assert.deepEqual(calls, [], 'архивную нельзя поднимать');
  const decisions = fs.existsSync(decisionsPath(runtime))
    ? fs.readFileSync(decisionsPath(runtime), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  assert.ok(decisions.some((item) => item.branch === 'skip:archived'), 'причина названа');
});


/* ------------------------------------------------------------------------ */
/*
 * 0549-M-d: presence в ящике называет АРХИВНУЮ сессию — она не становится
 * адресатом, письмо уходит живой. Мутация «убрать firstNonArchived из отбора
 * presence в проходе» обязана ронять этот кейс (проверено на копии).
 */
await test('0549-M-d: архивный presence не становится адресатом', async () => {
  const box = host();
  const archivedAgent = agent(ARCHIVED, box.workflow, 'workflow');
  archivedAgent.running = false;
  const liveAgent = agent('session-bbbbbbbb-2222-2222-2222-222222222222', box.workflow, 'workflow');
  liveAgent.running = false;
  const { mkdirSync, writeFileSync: writePresence } = fs;
  const presenceDir = path.join(box.box, 'presence');
  mkdirSync(presenceDir, { recursive: true });
  writePresence(path.join(presenceDir, 'workflow.json'), JSON.stringify({
    version: 1, workspace: 'workflow', sessionId: ARCHIVED, at: new Date().toISOString(),
  }) + '\n');
  const runtime = {
    allowedRoots: () => [box.structure, box.workflow], exchange: [], participants: {}, runsDir: temp('pg-0549-runsw-'),
  };
  const watcher = createExchangeWatcher({
    runtime,
    seenPath: path.join(temp('pg-0549-seenw-'), 'seen.json'),
    getAgents: () => ({ list: () => [liveAgent, archivedAgent] }),
    activityOf: () => new Map([[ARCHIVED, Date.now()], [liveAgent.sessionId, Date.now()]]),
    getArchivedSessions: () => [ARCHIVED],
  });
  fs.writeFileSync(path.join(box.thread, 'presence-archive.md'),
    'From: structure\nTo: workflow\nDate: ' + new Date().toISOString() + '\nThread: critic-report\nStatus: request\n\nтело\n');
  await watcher.tick();
  assert.equal(archivedAgent.inbox.length, 0, 'архивная сессия не должна получать письмо');
  assert.equal(liveAgent.inbox.length, 1, 'письмо уходит живой сессии');
});

/* Контроль того же стенда: без архива письмо получает именно presence-сессия. */
await test('0549-M-d-контроль: без архива presence-сессия получает письмо', async () => {
  const box = host();
  const presenceAgent = agent(ARCHIVED, box.workflow, 'workflow');
  presenceAgent.running = false;
  fs.mkdirSync(path.join(box.box, 'presence'), { recursive: true });
  fs.writeFileSync(path.join(box.box, 'presence', 'workflow.json'), JSON.stringify({
    version: 1, workspace: 'workflow', sessionId: ARCHIVED, at: new Date().toISOString(),
  }) + '\n');
  const runtime = {
    allowedRoots: () => [box.structure, box.workflow], exchange: [], participants: {}, runsDir: temp('pg-0549-runsc-'),
  };
  const watcher = createExchangeWatcher({
    runtime,
    seenPath: path.join(temp('pg-0549-seenc-'), 'seen.json'),
    getAgents: () => ({ list: () => [presenceAgent] }),
    activityOf: () => new Map([[ARCHIVED, Date.now()]]),
    getArchivedSessions: () => [],
  });
  fs.writeFileSync(path.join(box.thread, 'presence-plain.md'),
    'From: structure\nTo: workflow\nDate: ' + new Date().toISOString() + '\nThread: critic-report\nStatus: request\n\nтело\n');
  await watcher.tick();
  assert.equal(presenceAgent.inbox.length, 1, 'контроль: без архива письмо доставляется этой сессии');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE ARCHIVE ESCALATION TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE ARCHIVE ESCALATION TEST OK: ' + passed + '/' + passed);