/**
 * 0559: доставка только принявшим (0048), контроль — инициатор.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { API_PREFIX, createGraphRuntime, createWebHandler } from '../lib/api.js';
import { createExchangeWatcher } from '../lib/exchange-watch.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function project() {
  const parent = temp('acc-0559-');
  const root = path.join(parent, 'dsh-project-graph');
  const peer = path.join(parent, 'default-workspace');
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.mkdirSync(peer, { recursive: true });
  const box = path.join(parent, 'coordination');
  const thread = path.join(box, 'threads', 'critic-report');
  fs.mkdirSync(thread, { recursive: true });
  fs.writeFileSync(path.join(box, 'README.md'), '# Канал\n');
  fs.writeFileSync(path.join(box, 'contract.md'), [
    'Format: dsh-exchange/1-contract', 'Portal: coordination', 'Rev: 1',
    'Initiator: structure', 'Invited: workflow', 'Created: 2026-11-02T00:00+03:00', '',
  ].join('\n'));
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1,
    nodes: [{ id: 'coordinator', role: 'координатор' }],
    edges: [],
    folders: [{
      id: 'folder-1', box: { path: 'coordination', root: 'shared' },
      exchange: { threads: ['critic-report'], contract: 'contract.md' },
      participants: ['structure', 'workflow'], orchestrator: 'coordinator',
    }],
  }, null, 2));
  return { parent, root, peer, box, thread };
}

function runtimeFor(box, extra = {}) {
  return createGraphRuntime({
    roots: [box.root, box.peer],
    participants: { structure: box.root, workflow: box.peer },
    exchange: [],
    ...extra,
  }, { providerName: 'spawn' });
}

async function post(handler, url, body) {
  return new Promise((resolve, reject) => {
    const payload = Buffer.from(JSON.stringify(body || {}));
    const req = { method: 'POST', url, headers: { host: 'localhost', 'content-type': 'application/json' },
      on(event, cb) { if (event === 'data') cb(payload); if (event === 'end') cb(); } };
    const chunks = [];
    const res = {
      statusCode: 200, headers: {},
      setHeader(name, value) { this.headers[name] = value; },
      writeHead(status, headers) { this.statusCode = status; Object.assign(this.headers, headers || {}); },
      write(chunk) { chunks.push(Buffer.from(chunk)); },
      end(chunk) { if (chunk) chunks.push(Buffer.from(chunk)); resolve({ status: this.statusCode, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }); },
      on() {},
    };
    handler(req, res).catch(reject);
  });
}


const LETTER = (from, to) => ['From: ' + from, 'To: ' + to, 'Date: 2026-11-02T12:00+03:00',
  'Thread: critic-report', 'Status: request', 'Session: session-0000', '', 'тело', ''].join('\n');

function watcherFor(box, delivered) {
  return createExchangeWatcher({
    runtime: runtimeFor(box),
    getAgents: () => ({ list: () => [] }),
    getSessionController: () => ({ prompt: async (request) => { delivered.push(request.sessionId); return { accepted: true }; } }),
    activityOf: (root) => (root === box.root ? new Map([['session-local', Date.now()]]) : new Map([['session-peer', Date.now()]])),
    seenPath: path.join(os.tmpdir(), 'seen-0559-' + Date.now() + '-' + Math.random() + '.json'),
    sessionCacheDir: temp('cache-0559-'),
  });
}

await test('0559: приглашённый не принял — prompt не вызван, письмо в ящике', async () => {
  const box = project();
  const file = path.join(box.thread, 'invited.md');
  fs.writeFileSync(file, LETTER('structure', 'workflow'));
  const delivered = [];
  const watcher = watcherFor(box, delivered);
  await watcher.tick();
  assert.equal(delivered.length, 0, 'до квитанции не доставляем');
  assert.equal(fs.existsSync(file), true, 'письмо остаётся в ящике');
});

await test('0559: после квитанции — ровно один prompt в сессию workflow', async () => {
  const box = project();
  fs.writeFileSync(path.join(box.thread, 'invited.md'), LETTER('structure', 'workflow'));
  const delivered = [];
  const watcher = watcherFor(box, delivered);
  await watcher.tick();
  const accepted = await post(createWebHandler(runtimeFor(box, { me: 'workflow' })),
    API_PREFIX + '/api/folder?action=accept&root=' + encodeURIComponent(box.root), { id: 'folder-1' });
  assert.equal(accepted.status, 200);
  const afterAccept = [];
  await watcherFor(box, afterAccept).tick(new Date(Date.now() + 5000));
  assert.equal(afterAccept.filter((id) => id !== 'session-local').length, 1, 'одно вручение сессии принявшей стороны');
});

await test('0559: контроль 0048 — инициатор получает и без квитанции', async () => {
  const box = project();
  const file = path.join(box.thread, 'initiator.md');
  fs.writeFileSync(file, LETTER('workflow', 'structure'));
  const delivered = [];
  await watcherFor(box, delivered).tick();
  assert.deepEqual(delivered, ['session-local'], 'инициатор accepted по определению');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE ACCEPTANCE GATE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE ACCEPTANCE GATE TEST OK: ' + passed + '/' + passed);
