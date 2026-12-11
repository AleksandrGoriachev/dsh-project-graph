#!/usr/bin/env node
/**
 * 0625: ответ стороны не зависит от порядка обхода ящика. ownFolderAnswer при
 * равных Date и mtime оставлял первое встреченное письмо; третий тай-брейк —
 * относительное имя: в одну минуту номер письма растёт, и отключение (--03)
 * новее квитанции (--02). Проверка — через createWebHandler, ящик в tmp
 * (DSH_PROJECT_GRAPH_STORE); живое хранилище ~/.dsh не трогается.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const STAMP = '2026-12-10T07-05';
const CONTRACT = STAMP + '--structure--01.md';
const RECEIPT = STAMP + '--structure--02.md';
const OFFLINE = STAMP + '--structure--03.md';
const SAME = '2026-12-10T07:05+03:00'; const WHEN = new Date('2026-12-10T04:05:00.000Z');
const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0625-store-'));
process.env.DSH_PROJECT_GRAPH_STORE = store;
const { API_PREFIX, createGraphRuntime, createWebHandler } = await import('../lib/api.js');

function letter(status, ref, date) {
  return ['Format: dsh-exchange/1', 'From: structure', 'To: peer', 'Date: ' + date, 'Thread: critic-report',
    'Status: ' + status, 'Session: session-0625', 'Ref: ' + ref, 'Subject: ' + status, '', 'тело письма', ''].join('\n');
}

/** Временный проект с ящиком: письма пишутся в порядке order, mtime у обоих WHEN. */
function project(order, acceptedDate = SAME, offlineDate = SAME) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0625-root-'));
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1, models: { work: { provider: 'opencode', model: 'deepseek-v4.1-flash' } },
    nodes: [{ id: 'exchange-1', role: 'обмен', brief: 'общая папка', model: 'work' }], edges: [],
    folders: [{
      id: 'folder-1', box: { path: 'coordination', root: 'workspace' },
      exchange: { threads: ['critic-report'], contract: CONTRACT },
      participants: ['structure', 'peer'], paths: { structure: root }, orchestrator: 'exchange-1',
    }],
  }, null, 2));
  const box = path.join(root, 'coordination');
  const thread = path.join(box, 'threads', 'critic-report');
  fs.mkdirSync(thread, { recursive: true });
  fs.writeFileSync(path.join(box, CONTRACT), ['Format: dsh-exchange-contract/1', 'Portal: ' + box,
    'Rev: 1', 'Initiator: structure', 'Invited: peer', 'Created: ' + STAMP, ''].join('\n'));
  const files = { accepted: path.join(thread, RECEIPT), offline: path.join(thread, OFFLINE) };
  const texts = {
    accepted: letter('accepted', CONTRACT, acceptedDate),
    offline: letter('disconnected', 'threads/critic-report/' + RECEIPT, offlineDate),
  };  for (const key of order) {
    fs.writeFileSync(files[key], texts[key]);
    fs.utimesSync(files[key], WHEN, WHEN);
  }
  return { root, thread };
}

function call(handler, body) {
  const res = { status: 0, body: null, writableEnded: false,
    writeHead(status) { this.status = status; },
    end(text) { this.body = JSON.parse(String(text)); this.writableEnded = true; } };
  const req = { method: 'POST', url: API_PREFIX + '/api/folder?action=disconnect',
    socket: { remoteAddress: '127.0.0.1' },
    on(event, fn) { if (event === 'data') fn(Buffer.from(JSON.stringify(body))); if (event === 'end') fn(); } };
  return Promise.resolve(handler(req, res)).then(() => res);
}

function handlerFor(root) {
  return createWebHandler(createGraphRuntime({ roots: [root], me: 'structure' }));
}

function disconnects(thread) {
  return fs.readdirSync(thread).filter((name) => /^Status: disconnected$/imu
    .test(fs.readFileSync(path.join(thread, name), 'utf8'))).length;
}
const roots = [];
let passed = 0; const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push(name);
    console.error('FAIL ' + name + ': ' + (error && error.message ? error.message : error));
  }
}

for (const order of [['accepted', 'offline'], ['offline', 'accepted']]) {
  await test('равные Date и mtime, запись ' + order.join('→') + ': отключение новее квитанции', async () => {
    const { root, thread } = project(order);
    roots.push(root);
    const res = await call(handlerFor(root), { root, id: 'folder-1' });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.alreadyDisconnected, true, 'ответ: ' + JSON.stringify(res.body));
    assert.match(String(res.body.receipt), /--structure--03\.md$/u, 'выбрано письмо отключения --03');
    assert.equal(disconnects(thread), 1, 'письмо отключения ровно одно');
  });
}

await test('разные Date: побеждает более позднее отключение', async () => {
  const { root, thread } = project(['accepted', 'offline'], '2026-12-10T07:05+03:00', '2026-12-10T07:07+03:00');
  roots.push(root);
  const res = await call(handlerFor(root), { root, id: 'folder-1' });
  assert.equal(res.body.alreadyDisconnected, true, 'ответ: ' + JSON.stringify(res.body));
  assert.equal(disconnects(thread), 1, 'письмо отключения ровно одно');
});

await test('разные Date: более поздняя квитанция снимает отключение', async () => {
  const { root, thread } = project(['offline', 'accepted'], '2026-12-10T07:07+03:00', '2026-12-10T07:05+03:00');
  roots.push(root);
  const res = await call(handlerFor(root), { root, id: 'folder-1' });
  assert.equal(res.body.alreadyDisconnected, false, 'ответ: ' + JSON.stringify(res.body));
  assert.equal(disconnects(thread), 2, 'новое отключение записано');
});

for (const root of roots) fs.rmSync(root, { recursive: true, force: true });
fs.rmSync(store, { recursive: true, force: true });

const total = passed + failures.length;
console.log('EXCHANGE ANSWER ORDER ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
if (failures.length > 0) process.exitCode = 1;
