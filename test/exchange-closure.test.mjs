/**
 * 0576: ответ закрывает входящее. Правило живёт в lib/exchange-closure.js, читатели —
 * сканер обмена (scanExchange) и turn-режим check-exchange. Контроли: без адреса, не
 * наш статус и чужой ответ ничего не закрывают. Временные каталоги только в os.tmpdir.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { answerClosureSet, replyAddressElements, resolveReplyAddress } from '../lib/exchange-closure.js';
import { scanExchange } from '../lib/obligations.js';

const created = [];
const tempDir = (prefix) => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix)); created.push(dir); return dir; };
process.on('exit', () => { for (const dir of created.splice(0)) { try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный */ } } });
/** Временный проект: структура с папкой (me: structure) и ящик обмена. */
function project() {
  const root = tempDir('pg-0576-closure-');
  for (const dir of ['structure', 'coordination/threads/exchange']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  const folder = { id: 'folder-1', box: { path: 'coordination', root: 'workspace' }, participants: ['structure', 'workflow'], me: 'structure' };
  const graph = { version: 1, nodes: [{ id: 'worker', role: 'исполнитель', provider: 'probe', model: 'probe-1' }], edges: [], folders: [folder], obligations: [] };
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify(graph, null, 2) + '\n');
  process.env.DSH_PROJECT_GRAPH_STORE = path.join(root, 'store'); /* своё хранилище прочтения */
  return root;
}

/** Письмо dsh-exchange/1 в ящик; rel — путь от корня ящика (coordination). */
function letter(root, rel, fields = {}) {
  const head = ['Format: dsh-exchange/1', 'From: ' + (fields.from || 'workflow'), 'To: ' + (fields.to || 'structure'),
    'Date: 2026-12-08T01:00:00+03:00', 'Thread: exchange', 'Status: ' + (fields.status || 'request'),
    ...(fields.replyTo ? ['Reply-To: ' + fields.replyTo] : []), ...(fields.ref ? ['Ref: ' + fields.ref] : []), 'Subject: тема', ''].join('\n');
  const file = path.join(root, 'coordination', rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, head + 'тело письма\n');
  return file;
}

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) {
    failures.push({ name, error });
    console.error('FAIL ' + name + ': ' + (error && error.message ? error.message : error));
  }
}

await test('0576: список адресов — разделители, trim, пустые и повторы', () => {
  assert.deepEqual(replyAddressElements('a;b,c'), ['a', 'b', 'c']);
  assert.deepEqual(replyAddressElements(' ; a , a; ; b '), ['a', 'b']);
  assert.deepEqual(replyAddressElements(''), []);
  assert.deepEqual(replyAddressElements(undefined), []);
});

await test('0576: разрешение адреса — абсолютный, голое имя, от ящика, несуществующий', () => {
  const root = project();
  const box = path.join(root, 'coordination');
  const request = letter(root, 'threads/exchange/req.md');
  const answer = letter(root, 'ack.md', { from: 'structure', to: 'workflow', status: 'answer' });
  const nearby = { value: 'req.md', boxPath: box, letterPath: path.join(box, 'threads', 'exchange', 'a.md') };
  assert.equal(resolveReplyAddress({ value: request, boxPath: box, letterPath: answer }), path.resolve(request));
  assert.equal(resolveReplyAddress(nearby), path.resolve(request), 'голое имя — из каталога письма');
  assert.equal(resolveReplyAddress({ value: 'threads/exchange/req.md', boxPath: box, letterPath: answer }), path.resolve(request));
  assert.equal(resolveReplyAddress({ value: 'nowhere.md', boxPath: box, letterPath: answer }), '');
});

await test('0576: наш answer с Reply-To (голое имя) снимает входящее', () => {
  const root = project();
  letter(root, 'threads/exchange/req.md');
  letter(root, 'threads/exchange/answer.md', { from: 'structure', to: 'workflow', status: 'answer', replyTo: 'req.md' });
  const scan = scanExchange({ root });
  assert.equal(scan.unread.length, 0, 'ответ закрывает входящее');
  assert.equal(scan.boxes[0].seen, 1, 'письмо ушло в seen, а не пропало');
  const closure = answerClosureSet({ boxPath: path.join(root, 'coordination'), me: 'structure' });
  assert.deepEqual([closure.answers, closure.closed.size], [1, 1]);
});

await test('0576: наш answer без Reply-To и Ref ничего не закрывает', () => {
  const root = project();
  letter(root, 'threads/exchange/req.md');
  letter(root, 'threads/exchange/answer.md', { from: 'structure', to: 'workflow', status: 'answer' });
  assert.equal(scanExchange({ root }).unread.length, 1, 'правило не глушит всё');
});

await test('0576: Ref со списком двух адресов закрывает оба письма', () => {
  const root = project();
  letter(root, 'threads/exchange/req-1.md');
  letter(root, 'threads/exchange/req-2.md', { status: 'question' });
  letter(root, 'threads/exchange/ack.md', { from: 'structure', to: 'workflow', status: 'ack', ref: 'req-1.md, missing.md; req-2.md' });
  assert.equal(scanExchange({ root }).unread.length, 0);
});

await test('0576: наш request — не closing status и не закрывает', () => {
  const root = project();
  const request = letter(root, 'threads/exchange/req.md');
  letter(root, 'threads/exchange/ours.md', { from: 'structure', to: 'workflow', status: 'request', replyTo: 'req.md' });
  const scan = scanExchange({ root });
  assert.deepEqual(scan.unread.map((row) => row.path), [path.resolve(request)]);
});

await test('0576: answer не от нас (From: workflow) не закрывает', () => {
  const root = project();
  const request = letter(root, 'threads/exchange/req.md');
  letter(root, 'threads/exchange/foreign.md', { from: 'workflow', to: 'structure', status: 'answer', replyTo: 'req.md' });
  assert.ok(scanExchange({ root }).unread.some((row) => row.path === path.resolve(request)), 'заявка осталась непрочитанной');
});

await test('0576: неразрешимый Reply-To не закрывает и не роняет скан', () => {
  const root = project();
  letter(root, 'threads/exchange/req.md');
  letter(root, 'threads/exchange/answer.md', { from: 'structure', to: 'workflow', status: 'answer', replyTo: 'threads/exchange/nowhere.md' });
  const scan = scanExchange({ root });
  assert.equal(scan.unread.length, 1);
  assert.equal(scan.error, undefined, 'скан не упал');
});

console.log(failures.length === 0
  ? 'EXCHANGE CLOSURE OK: ' + passed + ' проверок — ответ закрывает входящее'
  : 'EXCHANGE CLOSURE FAILED: ' + failures.length + ' из ' + (passed + failures.length));
process.exit(failures.length === 0 ? 0 : 1);
