#!/usr/bin/env node
/**
 * Задание 0770: приглашения и accept/disconnect/join по ревизии контракта.
 *
 * Проверяется:
 *  1. accepted/disconnected/join-квитанции несут Rev текущей ревизии контракта;
 *  2. legacy-письмо без Rev считается Rev 1 (для Rev 1 действует, для Rev 2+ нет);
 *  3. accepted прошлой Rev не действует: accept не отдаёт alreadyAccepted, а
 *     disconnect не находит действующей квитанции;
 *  4. accept/join/disconnect идемпотентны в пределах текущей Rev, после
 *     disconnect той же Rev новый accept пишет новую квитанцию;
 *  5. contract/update при новой Rev приглашает всех участников без ответа
 *     текущей Rev (кроме инициатора), ответ прошлой Rev не блокирует;
 *  6. квитанции другого контракта/папки не учитываются hasAnyReceipt и
 *     ownFolderAnswer.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { API_PREFIX, createGraphRuntime, createWebHandler } from '../lib/api.js';
import '../lib/api.js'; // Регистрирует помощников exchange-identity/exchange-folders.
import { hasAnyReceipt, ownFolderAnswer } from '../lib/api/exchange-folders.js';

let passed = 0;
const failures = [];
const cleanup = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

function call(handler, url, options = {}) {
  const res = {
    status: 0,
    body: null,
    writableEnded: false,
    writeHead(status) { this.status = status; },
    end(body) { this.body = JSON.parse(String(body)); this.writableEnded = true; },
  };
  const req = {
    method: options.method || 'GET',
    url,
    socket: { remoteAddress: '127.0.0.1' },
    on(event, fn) {
      if (event === 'data' && options.body !== undefined) fn(Buffer.from(String(options.body)));
      if (event === 'end') fn();
    },
  };
  return Promise.resolve(handler(req, res)).then(() => res);
}

function folderCall(handler, action, body) {
  return call(handler, API_PREFIX + '/api/folder?action=' + action, { method: 'POST', body: JSON.stringify(body) });
}

/** Два воркспейса и общий ящик над ними — та же раскладка, что в invitation.test. */
function host() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0770-rev-'));
  cleanup.push(parent);
  const structure = path.join(parent, 'dsh-project-graph');
  const workflow = path.join(parent, 'default-workspace');
  const school = path.join(parent, 'school');
  fs.mkdirSync(path.join(structure, 'structure'), { recursive: true });
  fs.mkdirSync(workflow, { recursive: true });
  fs.mkdirSync(school, { recursive: true });
  const box = path.join(parent, 'coordination');
  const thread = path.join(box, 'threads', 'critic-report');
  fs.mkdirSync(thread, { recursive: true });
  return { parent, structure, workflow, school, box, thread };
}

function writeGraph(root, folders = []) {
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1,
    nodes: [{ id: 'coordinator', role: 'координатор' }],
    edges: [],
    folders,
  }, null, 2));
}

function writeContract(box, { rev = 2, initiator = 'structure', invited = 'workflow' } = {}) {
  fs.writeFileSync(path.join(box, 'contract.md'), [
    'Format: dsh-exchange/1-contract',
    'Portal: coordination',
    'Rev: ' + rev,
    'Initiator: ' + initiator,
    'Invited: ' + invited,
    'Created: 2026-11-02T17:00+03:00',
    '',
  ].join('\n'));
}

function declaration(over = {}) {
  return {
    id: 'folder-1',
    box: { path: 'coordination', root: 'shared' },
    exchange: { threads: ['critic-report'], contract: 'contract.md' },
    participants: ['structure', 'workflow'],
    orchestrator: 'coordinator',
    ...over,
  };
}

function runtimeOf(roots, participants, me) {
  return createGraphRuntime({ roots, participants, me });
}

function letters(thread) {
  return fs.readdirSync(thread)
    .filter((name) => /\.md$/u.test(name))
    .map((name) => ({ name, text: fs.readFileSync(path.join(thread, name), 'utf8') }));
}

function letterWith(thread, status) {
  return letters(thread).find((item) => new RegExp('^Status: ' + status + '$', 'mu').test(item.text)) || null;
}

function countWith(thread, status) {
  return letters(thread).filter((item) => new RegExp('^Status: ' + status + '$', 'mu').test(item.text)).length;
}

function writeLetter(boxDir, name, fields) {
  const thread = path.join(boxDir, 'threads', 'critic-report');
  fs.mkdirSync(thread, { recursive: true });
  fs.writeFileSync(path.join(thread, name), [
    'Format: dsh-exchange/1',
    'From: ' + (fields.from || 'workflow'),
    'To: ' + (fields.to || 'structure'),
    'Date: ' + (fields.date || '2026-12-01T10:00+03:00'),
    'Thread: critic-report',
    'Status: ' + fields.status,
    'Session: session-0770',
    'Ref: ' + fields.ref,
    ...(fields.rev === undefined ? [] : ['Rev: ' + fields.rev]),
    'Subject: квитанция',
    '',
    'тело',
    '',
  ].join('\n'));
}

/* 1. join пишет accepted-квитанцию с Rev и идемпотентен по текущей Rev. */
await test('join пишет Rev текущей Rev и повторный join не плодит квитанции', async () => {
  const h = host();
  writeGraph(h.workflow);
  writeContract(h.box, { rev: 2, initiator: 'structure', invited: 'workflow' });
  const handler = createWebHandler(runtimeOf(
    [h.structure, h.workflow],
    { structure: h.structure, workflow: h.workflow },
    'workflow',
  ));
  const body = {
    root: h.workflow,
    id: 'folder-1',
    box: path.resolve(h.box),
    participants: ['structure', 'workflow'],
    orchestrator: 'coordinator',
    session: '11111111-2222-3333-4444-555555555555',
  };
  const joined = await folderCall(handler, 'join', body);
  assert.equal(joined.status, 200, JSON.stringify(joined.body));
  const receipt = letterWith(h.thread, 'accepted');
  assert.ok(receipt, 'join пишет accepted');
  assert.match(receipt.text, /^Rev: 2$/m, 'join несёт Rev контракта');
  assert.equal(countWith(h.thread, 'accepted'), 1);

  const again = await folderCall(handler, 'join', body);
  assert.equal(again.status, 200, JSON.stringify(again.body));
  assert.equal(again.body.alreadyAccepted, true, 'повторный join говорит alreadyAccepted');
  assert.equal(again.body.receipt, joined.body.receipt, 'возвращается существующая квитанция');
  assert.equal(countWith(h.thread, 'accepted'), 1, 'второго accepted нет');
});

/* 2. accept/disconnect несут Rev, идемпотентны в пределах Rev; после disconnect новый accept. */
await test('accept/disconnect несут Rev и идемпотентны по текущей Rev', async () => {
  const h = host();
  writeGraph(h.workflow, [declaration()]);
  writeContract(h.box, { rev: 3, initiator: 'structure', invited: 'workflow' });
  const handler = createWebHandler(runtimeOf(
    [h.structure, h.workflow],
    { structure: h.structure, workflow: h.workflow },
    'workflow',
  ));

  const accepted = await folderCall(handler, 'accept', { root: h.workflow, id: 'folder-1', session: 'session-a1' });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(accepted.body.alreadyAccepted, false);
  let text = fs.readFileSync(path.join(h.box, accepted.body.receipt.split('/').join(path.sep)), 'utf8');
  assert.match(text, /^Rev: 3$/m, 'accept несёт Rev текущей ревизии');
  assert.equal(countWith(h.thread, 'accepted'), 1);

  const acceptedAgain = await folderCall(handler, 'accept', { root: h.workflow, id: 'folder-1', session: 'session-a2' });
  assert.equal(acceptedAgain.status, 200, JSON.stringify(acceptedAgain.body));
  assert.equal(acceptedAgain.body.alreadyAccepted, true, 'повторный accept по той же Rev');
  assert.equal(countWith(h.thread, 'accepted'), 1, 'второй accepted по той же Rev не пишется');

  const off = await folderCall(handler, 'disconnect', { root: h.workflow, id: 'folder-1', session: 'session-d1' });
  assert.equal(off.status, 200, JSON.stringify(off.body));
  assert.equal(off.body.alreadyDisconnected, false);
  text = fs.readFileSync(path.join(h.box, off.body.receipt.split('/').join(path.sep)), 'utf8');
  assert.match(text, /^Rev: 3$/m, 'disconnect несёт Rev текущей ревизии');
  assert.equal(countWith(h.thread, 'disconnected'), 1);

  const offAgain = await folderCall(handler, 'disconnect', { root: h.workflow, id: 'folder-1', session: 'session-d2' });
  assert.equal(offAgain.status, 200, JSON.stringify(offAgain.body));
  assert.equal(offAgain.body.alreadyDisconnected, true, 'повторный disconnect по той же Rev');
  assert.equal(countWith(h.thread, 'disconnected'), 1, 'второе disconnected по той же Rev не пишется');

  const rejoin = await folderCall(handler, 'accept', { root: h.workflow, id: 'folder-1', session: 'session-a3' });
  assert.equal(rejoin.status, 200, JSON.stringify(rejoin.body));
  assert.equal(rejoin.body.alreadyAccepted, false, 'после disconnect текущей Rev accept пишет новую квитанцию');
  assert.notEqual(rejoin.body.receipt, accepted.body.receipt);
  assert.equal(countWith(h.thread, 'accepted'), 2);
  text = fs.readFileSync(path.join(h.box, rejoin.body.receipt.split('/').join(path.sep)), 'utf8');
  assert.match(text, /^Rev: 3$/m);
});

/* 3. accepted прошлой Rev не действует: ни alreadyAccepted, ни основания для disconnect. */
await test('accepted старой Rev не даёт alreadyAccepted и не позволяет disconnect', async () => {
  const h = host();
  writeGraph(h.workflow, [declaration()]);
  writeContract(h.box, { rev: 3, initiator: 'structure', invited: 'workflow' });
  const old = '2026-11-01T10-00+03-00--workflow--01.md';
  writeLetter(h.box, old, {
    status: 'accepted', ref: 'contract.md', rev: 2, date: '2026-11-01T10:00+03:00',
  });
  const handler = createWebHandler(runtimeOf(
    [h.structure, h.workflow],
    { structure: h.structure, workflow: h.workflow },
    'workflow',
  ));

  const early = await folderCall(handler, 'disconnect', { root: h.workflow, id: 'folder-1', session: 'session-d' });
  assert.equal(early.status, 409, 'accepted прошлой Rev не даёт отключаться');
  assert.match(early.body.error, /нет квитанции/u);

  const accepted = await folderCall(handler, 'accept', { root: h.workflow, id: 'folder-1', session: 'session-a' });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(accepted.body.alreadyAccepted, false, 'старая accepted не действует');
  assert.notEqual(accepted.body.receipt, 'threads/critic-report/' + old);
  assert.equal(countWith(h.thread, 'accepted'), 2, 'старая и новая квитанции');
  const text = fs.readFileSync(path.join(h.box, accepted.body.receipt.split('/').join(path.sep)), 'utf8');
  assert.match(text, /^Rev: 3$/m, 'новая квитанция несёт текущую Rev');
});

/* 4. legacy-квитанция без Rev = Rev 1: для Rev 1 действует. */
await test('legacy accepted без Rev считается Rev 1 и действует для Rev 1', async () => {
  const h = host();
  writeGraph(h.workflow, [declaration()]);
  writeContract(h.box, { rev: 1, initiator: 'structure', invited: 'workflow' });
  const old = '2026-11-01T10-00+03-00--workflow--01.md';
  writeLetter(h.box, old, { status: 'accepted', ref: 'contract.md', date: '2026-11-01T10:00+03:00' });
  const handler = createWebHandler(runtimeOf(
    [h.structure, h.workflow],
    { structure: h.structure, workflow: h.workflow },
    'workflow',
  ));

  const accepted = await folderCall(handler, 'accept', { root: h.workflow, id: 'folder-1', session: 'session-a' });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  assert.equal(accepted.body.alreadyAccepted, true, 'legacy accepted действует для Rev 1');
  assert.equal(accepted.body.receipt, 'threads/critic-report/' + old);
  assert.equal(countWith(h.thread, 'accepted'), 1, 'новой квитанции нет');
});

/* 5. Новая Rev (contract/update) приглашает всех без ответа текущей Rev. */
await test('update с новой Rev приглашает и ответивших только на прошлую Rev', async () => {
  const h = host();
  writeGraph(h.structure);
  const handler = createWebHandler(runtimeOf(
    [h.structure, h.workflow, h.school],
    { structure: h.structure, workflow: h.workflow, school: h.school },
    'structure',
  ));
  const created = await folderCall(handler, 'add', { root: h.structure, folder: declaration() });
  assert.equal(created.status, 200, JSON.stringify(created.body));
  assert.equal(created.body.contract.rev, 1);
  /* workflow ответил на Rev 1 (квитанция несёт Rev 1). */
  writeLetter(h.box, '2026-11-01T10-00+03-00--workflow--01.md', {
    status: 'accepted', ref: 'contract.md', rev: 1, date: '2026-11-01T10:00+03:00',
  });

  const updated = await folderCall(handler, 'update', {
    root: h.structure,
    folder: declaration({ participants: ['structure', 'workflow', 'school'] }),
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.body));
  assert.equal(updated.body.contract.rev, 2, 'состав изменился — Rev 2');
  const invites = letters(h.thread).filter((item) => /^Status: invitation$/mu.test(item.text)
    && /^Rev: 2$/mu.test(item.text));
  const byTo = new Map(invites.map((item) => [/^To: (.+)$/mu.exec(item.text)[1].trim(), item]));
  assert.ok(byTo.has('workflow'), 'ответивший только на Rev 1 приглашён снова');
  assert.ok(byTo.has('school'), 'новый участник приглашён');
  assert.equal(byTo.size, 2, 'инициатор не приглашается');
});

/* 6. Чужие контракты/папки не учитываются hasAnyReceipt и ownFolderAnswer. */
await test('квитанции другого контракта и другой папки не считаются ответом', async () => {
  const box = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0770-rev-box-'));
  cleanup.push(box);
  const old = '2026-11-01T10-00+03-00--workflow--01.md';
  const otherAccepted = '2026-11-01T11-00+03-00--workflow--02.md';
  writeLetter(box, old, { status: 'accepted', ref: 'contract-a.md', date: '2026-11-01T10:00+03:00' });
  writeLetter(box, otherAccepted, {
    status: 'accepted', ref: 'contract-b.md', rev: 2, date: '2026-11-01T11:00+03:00',
  });

  assert.equal(hasAnyReceipt(box, 'workflow', 'contract-a.md', 1), true, 'legacy без Rev — Rev 1');
  assert.equal(hasAnyReceipt(box, 'workflow', 'contract-a.md', 2), false, 'legacy не действует для Rev 2');
  assert.equal(hasAnyReceipt(box, 'workflow', 'contract-b.md', 2), true, 'своя квитанция другой папки');
  assert.equal(hasAnyReceipt(box, 'workflow', 'contract-a.md', 2), false, 'accepted других контрактов не считается');
  assert.equal(ownFolderAnswer(box, 'workflow', 'contract-a.md', 2), null, 'ответа на Rev 2 контракта A нет');
  assert.equal(ownFolderAnswer(box, 'workflow', 'contract-b.md', 2).status, 'accepted');

  /*
   * Отключение чужой папки не делает её ответом для контракта A: Ref ведёт на
   * квитанцию B, а acceptedPaths контракта A её не содержит.
   */
  const otherOff = '2026-11-01T12-00+03-00--workflow--03.md';
  writeLetter(box, otherOff, {
    status: 'disconnected', ref: 'threads/critic-report/' + otherAccepted, rev: 2,
    date: '2026-11-01T12:00+03:00',
  });
  assert.equal(ownFolderAnswer(box, 'workflow', 'contract-a.md', 2), null,
    'disconnected чужой папки не является ответом по контракту A');
  assert.equal(hasAnyReceipt(box, 'workflow', 'contract-a.md', 2), false);

  /* Отключение своей папки на текущей Rev — действующий ответ. */
  const ownAccepted = '2026-11-02T10-00+03-00--workflow--04.md';
  const ownOff = '2026-11-02T11-00+03-00--workflow--05.md';
  writeLetter(box, ownAccepted, {
    status: 'accepted', ref: 'contract-a.md', rev: 2, date: '2026-11-02T10:00+03:00',
  });
  writeLetter(box, ownOff, {
    status: 'disconnected', ref: 'threads/critic-report/' + ownAccepted, rev: 2,
    date: '2026-11-02T11:00+03:00',
  });
  const answer = ownFolderAnswer(box, 'workflow', 'contract-a.md', 2);
  assert.ok(answer, 'ответ есть');
  assert.equal(answer.status, 'disconnected', 'последний ответ — отключение текущей Rev');
  assert.equal(hasAnyReceipt(box, 'workflow', 'contract-a.md', 2), true);
});

for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const detail = failure.error && failure.error.message ? failure.error.message : String(failure.error);
  console.error('  ' + detail.split('\n').join('\n  '));
}
console.log('EXCHANGE REVISION RECEIPT TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
