/**
 * 0651: критик видит свежий обмен, а ack ставится по фактическому адресату.
 * Дефекты workflow--114/--115: метка из имени каталога вместо карты участников и
 * wake.target = «[object Object]» вместо session-id.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readExchange } from '../lib/exchange.js';
import { markAck, reconcileRunAck, sessionIdOf } from '../lib/exchange-ack.js';
import { noteRun, listRuns } from '../lib/runs.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

/** Шапка письма обмена; extra — дополнительные строки шапки. */
function HEAD(from, to, date, extra = '') {
  return 'From: ' + from + '\nTo: ' + to + '\nDate: ' + date + '\nThread: t1\nStatus: answer\n' + extra + '\n';
}

/** Легаси-воркспейс: каталог обмена рядом с корнем, имя корня — default-workspace. */
function legacy() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0651-fresh-'));
  const root = path.join(parent, 'default-workspace');
  fs.mkdirSync(root, { recursive: true });
  const box = path.join(parent, 'coordination');
  fs.mkdirSync(path.join(box, 'threads'), { recursive: true });
  return { root, box };
}

/** Стенд сверки ack: объявленный ящик coordination и структура с папкой. */
function ackHost() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0651-ack-'));
  const box = path.join(root, 'coordination');
  const thread = path.join(box, 'threads', 'critic-report');
  fs.mkdirSync(thread, { recursive: true });
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  const folder = { id: 'folder-1', box: { path: 'coordination', root: 'workspace' },
    participants: ['structure', 'workflow'], orchestrator: 'coordinator' };
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1, nodes: [{ id: 'coordinator', role: 'координатор' }], folders: [folder], edges: [],
  }, null, 2));
  return { root, box, thread };
}

function runtimeFor(root) {
  return { runsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0651-runs-')), allowedRoots: () => [root] };
}

function iso(msAgo) {
  return new Date(Date.now() - msAgo).toISOString();
}

/** Письмо-ответ с Reply-To на delivered: закрывает прогон, если автор — адресат. */
function reply(session, atAgo) {
  return [
    'Format: dsh-exchange/1', 'From: workflow', 'To: structure', 'Date: ' + iso(atAgo),
    'Thread: critic-report', 'Status: answer', 'Reply-To: threads/critic-report/delivered.md',
    ...(session ? ['Session: ' + session] : []), 'Subject: x', '', 'текст', '',
  ].join('\n');
}

function deliveredLetter() {
  return HEAD('structure', 'workflow', iso(90_000));
}

/** Прогон с delivered и заданным wake; возвращает runtime стенда. */
function noteAckRun(host, wake) {
  const runtime = runtimeFor(host.root);
  const finishedAt = Date.now() - 60_000;
  noteRun(runtime, {
    root: host.root, node: 'coordinator', state: 'done', since: finishedAt - 60_000,
    finishedAt, delivered: 'threads/critic-report/delivered.md', wake,
  });
  return runtime;
}

/* ---------- (а) метка и свежесть фактов по карте участников ---------- */
test('0651: readExchange берёт метку из карты участников и видит свежее письмо', () => {
  const { root, box } = legacy();
  fs.writeFileSync(path.join(box, 'threads', 'fresh--01.md'),
    HEAD('structure', 'workflow', '2026-12-11T09:00+03:00'));
  fs.writeFileSync(path.join(box, 'threads', 'old--01.md'),
    HEAD('structure', 'default-workspace', '2026-11-27T09:00+03:00'));
  const result = readExchange(root, { participants: { workflow: root } });
  assert.equal(result.label, 'workflow', 'метка — из карты участников, а не из имени каталога');
  assert.deepEqual(result.participants, ['workflow']);
  assert.equal(result.total, 1, 'факт — только письмо своей метке');
  assert.equal(result.facts[0].to, 'workflow', 'свежее письмо To: workflow видно');
  assert.ok(!result.facts.some((fact) => /old--01/u.test(fact.file)),
    'письмо To: default-workspace в факты не попало');
});

test('0651: без карты участников легаси-портал говорит именем каталога', () => {
  const { root, box } = legacy();
  fs.writeFileSync(path.join(box, 'threads', 'fresh--01.md'),
    HEAD('structure', 'workflow', '2026-12-11T09:00+03:00'));
  const result = readExchange(root, {});
  assert.equal(result.label, 'default-workspace', 'имя каталога остаётся запасным вариантом');
  assert.deepEqual(result.facts, [], 'чужая метка workflow без карты не факт');
});

/* ---------- (б) sessionIdOf: чистый session-id ---------- */
test('0651: sessionIdOf — объект session, строка, id обработчика', () => {
  assert.equal(sessionIdOf({ sessionId: 'session-direct' }), 'session-direct');
  assert.equal(sessionIdOf({ session: { id: 'session-object' } }), 'session-object');
  assert.equal(sessionIdOf({ session: { sessionId: 'session-nested' } }), 'session-nested');
  assert.equal(sessionIdOf({ session: 'session-string' }), 'session-string');
  assert.equal(sessionIdOf({ session: {}, id: 'child-9' }), 'child-9');
  assert.equal(sessionIdOf({ session: { id: {} }, id: 'child-9' }), 'child-9');
});

test('0651: sessionIdOf не выдаёт «[object Object]» и не падает на пустом', () => {
  assert.equal(sessionIdOf(null), '');
  assert.equal(sessionIdOf({}), '');
  assert.equal(sessionIdOf({ session: {} }), '');
  assert.equal(sessionIdOf({ session: { id: 42 } }), '');
  assert.notEqual(sessionIdOf({ session: { id: 'session-x' } }), '[object Object]');
});

/* ---------- (в) reconcileRunAck по Session/From ---------- */
test('0651: reconcileRunAck принимает письмо по Session = wake.target', () => {
  const host = ackHost();
  const runtime = noteAckRun(host, { node: 'coordinator', target: 'session-abc' });
  fs.writeFileSync(path.join(host.thread, 'delivered.md'), deliveredLetter());
  fs.writeFileSync(path.join(host.thread, 'reply.md'), reply('session-abc', 30_000));
  const report = reconcileRunAck({ runtime, root: host.root });
  assert.deepEqual([report.checked, report.acked], [1, 1], 'письмо с тем же Session закрыло прогон');
  const row = listRuns(runtime, host.root)[0];
  assert.equal(row.ack, 'threads/critic-report/reply.md', 'ack — путь письма от папки обмена');
  assert.equal(row.ackSource, 'file');
  assert.equal(row.ackBy, 'session-abc');
  assert.equal(row.ackByAddressee, true, 'ackByAddressee — по фактическому Session');
});

test('0651: wake.target «[object Object]» не совпадает ни с чем', () => {
  const host = ackHost();
  const runtime = noteAckRun(host, { node: 'coordinator', target: '[object Object]' });
  fs.writeFileSync(path.join(host.thread, 'delivered.md'), deliveredLetter());
  fs.writeFileSync(path.join(host.thread, 'reply.md'), reply('session-abc', 30_000));
  const report = reconcileRunAck({ runtime, root: host.root });
  assert.equal(report.acked, 0, 'мусорный target не доказательство');
  const row = listRuns(runtime, host.root)[0];
  assert.ok(!row.ack, 'ложный ack не выдуман');
  assert.equal(row.ackByAddressee, undefined);
});

test('0651: reconcileRunAck принимает письмо по From = wake.node', () => {
  const host = ackHost();
  const runtime = noteAckRun(host, { node: 'workflow', target: 'session-other' });
  fs.writeFileSync(path.join(host.thread, 'delivered.md'), deliveredLetter());
  fs.writeFileSync(path.join(host.thread, 'reply.md'), reply('session-different', 30_000));
  const report = reconcileRunAck({ runtime, root: host.root });
  assert.deepEqual([report.checked, report.acked], [1, 1], 'From = node закрывает прогон');
  const row = listRuns(runtime, host.root)[0];
  assert.equal(row.ackByAddressee, true);
  assert.equal(row.ackBy, 'session-different', 'кто ответил — факт письма');
});

/* ---------- (г) markAck: подтверждение адресата ---------- */
test('0651: markAck ставит ackByAddressee по Session письма', () => {
  const host = ackHost();
  const runtime = runtimeFor(host.root);
  noteRun(runtime, { root: host.root, node: 'coordinator', delivered: 'delivered.md', since: Date.now(),
    wake: { node: 'coordinator', target: 'session-abc' } });
  const row = markAck([host.root], runtime, { ref: 'delivered.md', session: 'session-abc' }, 'ack.md');
  assert.equal(row.ack, 'ack.md');
  assert.equal(row.ackBy, 'session-abc');
  assert.equal(row.ackByAddressee, true, 'Session совпал с wake.target');
});

test('0651: markAck узнаёт адресата и по From = wake.node', () => {
  const host = ackHost();
  const runtime = runtimeFor(host.root);
  noteRun(runtime, { root: host.root, node: 'coordinator', delivered: 'delivered.md', since: Date.now(),
    wake: { node: 'workflow', target: 'session-abc' } });
  const row = markAck([host.root], runtime, { ref: 'delivered.md', from: 'workflow' }, 'ack.md');
  assert.equal(row.ackByAddressee, true, 'From совпал с wake.node');
  assert.equal(row.ackBy, undefined, 'без Session поля ackBy нет');
});

test('0651: markAck с «[object Object]» адресата не подтверждает', () => {
  const host = ackHost();
  const runtime = runtimeFor(host.root);
  noteRun(runtime, { root: host.root, node: 'coordinator', delivered: 'delivered.md', since: Date.now(),
    wake: { node: 'coordinator', target: '[object Object]' } });
  const row = markAck([host.root], runtime, { ref: 'delivered.md', session: 'session-abc' }, 'ack.md');
  assert.equal(row.ackByAddressee, false, 'мусорный target не подтверждает адресата');
});

/* ---------- итог ---------- */
if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE FRESHNESS ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE FRESHNESS OK: ' + passed + '/' + passed);
