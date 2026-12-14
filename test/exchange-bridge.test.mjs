#!/usr/bin/env node
/**
 * Мост обмена (задание 0438): отправка, чтение входящих и квитанция.
 *
 * Набор доказывает на ВРЕМЕННЫХ каталогах и временном хранилище прочтения:
 *   1) письмо пишется в объявленный ящик и читается входящим у адресата;
 *   2) неизвестный адресат — отказ addressee-unresolved с подсказкой ярлыков,
 *      пустой — no-addressee, и отказ не пишет письмо;
 *   3) readInbox отдаёт только шапки (тел в ответе нет) и уважает limit,
 *      порядок — по дате убыванием;
 *   4) ackLetter пишет Status: ack с Reply-To на исходное и снимает исходное
 *      из непрочитанных через markExchangeSeen (проверка — scanExchange);
 *   5) путь вне объявленного ящика — отказ not-a-letter;
 *   6) три маршрута отвечают через createWebHandler (200 и 400), а GET inbox
 *      без ?limit= и с пустым ?limit= отдаёт умолчание 20 (не ноль), явный
 *      ?limit=0 остаётся нулём;
 *   7) все пути записи моста лежат внутри корня или объявленного ящика: в
 *      корне воркспейса мост не создаёт coordination.
 *
 * Ящик в наборе ОБЩИЙ и лежит вне обоих корней: это и есть предмет задания —
 * запись делает плагин, а агенту писать вне корня под workspace-write нельзя.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { API_PREFIX, createGraphRuntime, createWebHandler } from '../lib/api.js';
import { EXCHANGE_POST_ROUTES } from '../lib/api/exchange-routes.js';
import { ackLetter, readInbox, sendLetter } from '../lib/exchange/bridge.js';
import { parseHeader } from '../lib/exchange.js';
import { scanExchange } from '../lib/obligations.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const BRIDGE_SOURCE = path.join(here, '..', 'lib', 'exchange', 'bridge.js');
const ROUTES_SOURCE = path.join(here, '..', 'lib', 'api', 'exchange-routes.js');

/** Хранилище прочтения — временное: живой ~/.dsh набор не трогает. */
const STORE = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0438-store-')), 'store');
process.env.DSH_PROJECT_GRAPH_STORE = STORE;

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
    console.error('FAIL ' + name + ': ' + (error && error.message ? error.message : error));
  }
}

/** Границы ящика и корня считаются вложенностью путей, а не строкой. */
function inside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/**
 * Временный проект: два воркспейса a и b и ОДИН общий ящик рядом с ними,
 * объявленный структурой обеих сторон (box.root: shared). Структура у сторон
 * одна и та же — ящик разрешается в один каталог.
 */
function project() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0438-root-'));
  const a = path.join(base, 'a');
  const b = path.join(base, 'b');
  const box = path.join(base, 'coordination');
  fs.mkdirSync(path.join(a, 'structure'), { recursive: true });
  fs.mkdirSync(path.join(b, 'structure'), { recursive: true });
  fs.mkdirSync(path.join(box, 'threads', 'exchange'), { recursive: true });
  const graph = JSON.stringify({
    version: 1,
    nodes: [],
    edges: [],
    folders: [{
      id: 'folder-1',
      box: { path: 'coordination', root: 'shared' },
      participants: ['a', 'b'],
      paths: { a, b },
    }],
  }, null, 2);
  fs.writeFileSync(path.join(a, 'structure', 'graph.json'), graph);
  fs.writeFileSync(path.join(b, 'structure', 'graph.json'), graph);
  return { base, a, b, box };
}

/** Файлы писем под каталогом: считаются, чтобы отказ не выглядел записью. */
function letterFiles(dir) {
  const found = [];
  const walk = (current) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && /\.md$/iu.test(entry.name)) found.push(full);
    }
  };
  walk(dir);
  return found;
}

/** Вызов маршрута теми же моками, что test/api.test.mjs. */
function call(handler, url, options = {}) {
  const res = {
    status: 0,
    body: null,
    writableEnded: false,
    writeHead(status) { this.status = status; },
    end(body) {
      try { this.body = JSON.parse(String(body)); } catch { this.body = String(body); }
      this.writableEnded = true;
    },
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

/* ------------------------------------------------------- форма и списки --- */

await test('bridge.js ≤ 400 строк, три маршрута зарегистрированы в модуле', async () => {
  const lines = fs.readFileSync(BRIDGE_SOURCE, 'utf8').split(/\r?\n/u).length;
  assert.ok(lines <= 400, 'мост должен быть ≤ 400 строк, сейчас ' + lines);
  const routes = fs.readFileSync(ROUTES_SOURCE, 'utf8');
  for (const literal of ["'/api/exchange/send'", "'/api/exchange/ack'", "'/api/exchange/inbox'"]) {
    assert.ok(routes.includes(literal), 'маршрут моста объявлен в модуле: ' + literal);
  }
  assert.ok(EXCHANGE_POST_ROUTES.includes('/api/exchange/send'), 'send — POST-маршрут модуля');
  assert.ok(EXCHANGE_POST_ROUTES.includes('/api/exchange/ack'), 'ack — POST-маршрут модуля');
});

/* ---------------------------------------------------- отправка и чтение --- */

await test('письмо пишется в ящик и читается входящим у адресата', async () => {
  const p = project();
  const written = sendLetter({
    root: p.a, to: 'b', subject: 'вопрос', body: 'тело вопроса',
    status: 'request', now: '2026-11-30T09:00:00Z',
  });
  assert.equal(written.ok, true, JSON.stringify(written));
  assert.ok(inside(p.box, written.path), 'письмо лежит в объявленном ящике');
  assert.equal(inside(p.a, written.path), false, 'ящик вне корня: пишет плагин, а не агент');
  const head = parseHeader(fs.readFileSync(written.path, 'utf8'));
  assert.equal(head.from, 'a');
  assert.equal(head.to, 'b');
  assert.equal(head.status, 'request');
  assert.equal(head.thread, 'exchange', 'ветка моста по умолчанию — exchange, не critic-report');
  const inbox = readInbox({ root: p.b, me: 'b' });
  assert.equal(inbox.ok, true, JSON.stringify(inbox));
  assert.equal(inbox.letters.length, 1, 'адресат читает письмо как входящее');
  assert.equal(inbox.letters[0].path, written.path);
  assert.equal(inbox.letters[0].subject, 'вопрос');
  assert.equal(inbox.letters[0].from, 'a');
  const foreign = readInbox({ root: p.a, me: 'a' });
  assert.equal(foreign.letters.length, 0, 'чужое письмо не входящее');
});

/* --------------------------------------------------------- отказы адреса --- */

await test('неизвестный адресат — отказ с подсказкой, письмо не пишется', async () => {
  const p = project();
  const before = letterFiles(p.box).length;
  const refused = sendLetter({ root: p.a, to: 'zzz', subject: 'x', body: 'y' });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'addressee-unresolved');
  assert.equal(Array.isArray(refused.suggestions), true, 'подсказка — списком');
  assert.ok(refused.suggestions.length > 0, 'есть ближайшие ярлыки');
  assert.match(refused.error, /Ближайшие ярлыки/u);
  assert.ok(refused.fix && refused.fix.length > 0, 'у отказа есть рецепт');
  assert.equal(letterFiles(p.box).length, before, 'отказ не записал письмо');
});

await test('пустой адресат — отказ no-addressee', async () => {
  const p = project();
  const refused = sendLetter({ root: p.a, to: '   ', subject: 'x', body: 'y' });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'no-addressee');
  assert.ok(refused.fix.length > 0);
});

/* -------------------------------------------------------- только шапки --- */

await test('readInbox отдаёт только шапки, порядок по дате, limit уважается', async () => {
  const p = project();
  for (const [hour, subject] of [['09', 'один'], ['10', 'два'], ['11', 'три']]) {
    const sent = sendLetter({
      root: p.a, to: 'b', subject: 'тема ' + subject, body: 'тело письма',
      status: 'request', now: '2026-11-30T' + hour + ':00:00Z',
    });
    assert.equal(sent.ok, true, JSON.stringify(sent));
  }
  const all = readInbox({ root: p.b, me: 'b' });
  assert.equal(all.letters.length, 3, 'по умолчанию отдаются все (не больше 20)');
  assert.deepEqual(all.letters.map((letter) => letter.subject), ['тема три', 'тема два', 'тема один'],
    'порядок — по дате убыванием');
  for (const letter of all.letters) {
    assert.deepEqual(Object.keys(letter).sort(),
      ['date', 'from', 'path', 'ref', 'replyTo', 'status', 'subject', 'thread', 'to'],
      'письмо отдаётся шапкой, лишних полей нет');
    assert.equal(Object.prototype.hasOwnProperty.call(letter, 'body'), false);
    assert.equal(JSON.stringify(letter).includes('тело письма'), false, 'тела в ответе нет');
  }
  const two = readInbox({ root: p.b, me: 'b', limit: 2 });
  assert.equal(two.letters.length, 2, 'limit уважается');
  assert.deepEqual(two.letters.map((letter) => letter.subject), ['тема три', 'тема два']);
});

/*
 * R1 0438: отсутствие limit — это НЕ ноль. Маршрут зовёт searchParams.get,
 * который отдаёт null (параметра нет) или '' (?limit=), а Number(null)=0:
 * до правки панель без ?limit= получала пустой ящик. Здесь проверяются оба
 * входа (функция моста и GET-маршрут) и что явный 0 остаётся нулём.
 */
await test('inbox без limit отдаёт письма: отсутствие и пустое — умолчание 20, явный 0 — ноль', async () => {
  const p = project();
  for (let index = 0; index < 21; index += 1) {
    const sent = sendLetter({
      root: p.a, to: 'b', subject: 'письмо ' + index, body: 'тело письма',
      status: 'request', now: '2026-11-30T09:' + String(index).padStart(2, '0') + ':00Z',
    });
    assert.equal(sent.ok, true, JSON.stringify(sent));
  }
  /* Мост: отсутствие значения (undefined/null/'') — умолчание, а не 0. */
  for (const absent of [undefined, null, '']) {
    const direct = readInbox({ root: p.b, me: 'b', limit: absent });
    assert.equal(direct.ok, true, JSON.stringify(direct));
    assert.equal(direct.letters.length, 20,
      'limit=' + JSON.stringify(absent) + ' — умолчание 20, а не ноль');
  }
  const handler = createWebHandler(createGraphRuntime({ roots: [p.a, p.b], me: 'a' }));
  const query = API_PREFIX + '/api/exchange/inbox?root=' + encodeURIComponent(p.b) + '&me=b';
  const noLimit = await call(handler, query);
  assert.equal(noLimit.status, 200, JSON.stringify(noLimit.body));
  assert.equal(noLimit.body.ok, true);
  assert.equal(noLimit.body.letters.length, 20, 'GET inbox без limit отдаёт письма (умолчание 20)');
  const emptyLimit = await call(handler, query + '&limit=');
  assert.equal(emptyLimit.status, 200, JSON.stringify(emptyLimit.body));
  assert.equal(emptyLimit.body.letters.length, 20, 'пустой limit= — тоже умолчание, а не ноль');
  const zeroLimit = await call(handler, query + '&limit=0');
  assert.equal(zeroLimit.status, 200, JSON.stringify(zeroLimit.body));
  assert.equal(zeroLimit.body.letters.length, 0, 'явный limit=0 остаётся нулём');
  const twenty = await call(handler, query + '&limit=20');
  assert.equal(twenty.body.letters.length, 20, 'явный limit=20 — все двадцать');
});

/* ----------------------------------------------------------- квитанция --- */

await test('ackLetter пишет ack с Reply-To и снимает исходное из непрочитанных', async () => {
  const p = project();
  const written = sendLetter({
    root: p.a, to: 'b', subject: 'заявка', body: 'нужен ответ',
    status: 'request', now: '2026-11-30T09:00:00Z',
  });
  const before = scanExchange({ root: p.b }).unread.map((row) => path.resolve(row.path));
  assert.ok(before.includes(path.resolve(written.path)), 'исходное письмо не прочитано');
  const inbox = readInbox({ root: p.b, me: 'b' });
  const ack = ackLetter({
    root: p.b, path: inbox.letters[0].path, by: 'b', note: 'прочитал', now: '2026-11-30T09:30:00Z',
  });
  assert.equal(ack.ok, true, JSON.stringify(ack));
  assert.ok(inside(p.box, ack.path), 'квитанция в объявленном ящике');
  assert.equal(ack.replyTo, 'threads/exchange/' + path.basename(written.path),
    'Reply-To называет исходное письмо от папки ящика');
  const ackHead = parseHeader(fs.readFileSync(ack.path, 'utf8'));
  assert.equal(ackHead.status, 'ack');
  assert.equal(ackHead.from, 'b');
  assert.equal(ackHead.to, 'a');
  assert.equal(ackHead.replyTo, ack.replyTo);
  assert.ok(ack.marked >= 1, 'markExchangeSeen отметил исходное');
  const after = scanExchange({ root: p.b }).unread.map((row) => path.resolve(row.path));
  assert.equal(after.includes(path.resolve(written.path)), false, 'исходное снято из непрочитанных');
  const inboxA = readInbox({ root: p.a, me: 'a' });
  assert.equal(inboxA.letters.length, 1, 'квитанция пришла отправителю');
  assert.equal(inboxA.letters[0].status, 'ack');
  assert.equal(inboxA.letters[0].replyTo, ack.replyTo);
});

/* ------------------------------------------------------- путь вне ящика --- */

await test('путь вне объявленного ящика — отказ not-a-letter', async () => {
  const p = project();
  const letter = 'From: a\nTo: b\nDate: 2026-11-30T09:00:00Z\nThread: exchange\nStatus: request\n\nтело\n';
  const outside = path.join(p.base, 'loose.md');
  fs.writeFileSync(outside, letter);
  const refused = ackLetter({ root: p.b, path: outside, by: 'b' });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'not-a-letter', 'файл вне ящика — не письмо моста');
  const inRoot = path.join(p.a, 'notes.md');
  fs.writeFileSync(inRoot, letter);
  const refusedRoot = ackLetter({ root: p.b, path: inRoot, by: 'b' });
  assert.equal(refusedRoot.code, 'not-a-letter', 'корень воркспейса — не ящик обмена');
  const missing = ackLetter({ root: p.b, path: path.join(p.box, 'threads', 'nope.md'), by: 'b' });
  assert.equal(missing.code, 'not-a-letter', 'несуществующий путь — тоже отказ');
});

/* -------------------------------------------------------------- маршруты --- */

await test('три маршрута отвечают через createWebHandler: 200 и 400', async () => {
  const p = project();
  const handler = createWebHandler(createGraphRuntime({ roots: [p.a, p.b], me: 'a' }));
  const sent = await call(handler, API_PREFIX + '/api/exchange/send', {
    method: 'POST',
    body: JSON.stringify({ root: p.a, to: 'b', subject: 'по мосту', body: 'тело', status: 'request' }),
  });
  assert.equal(sent.status, 200, JSON.stringify(sent.body));
  assert.equal(sent.body.ok, true);
  assert.ok(inside(p.box, sent.body.path), 'маршрут пишет в объявленный ящик');
  const badAddressee = await call(handler, API_PREFIX + '/api/exchange/send', {
    method: 'POST', body: JSON.stringify({ root: p.a, to: 'zzz' }),
  });
  assert.equal(badAddressee.status, 400, 'неизвестный адресат — 400');
  assert.equal(badAddressee.body.code, 'addressee-unresolved');
  const badBody = await call(handler, API_PREFIX + '/api/exchange/send', { method: 'POST', body: '{' });
  assert.equal(badBody.status, 400, 'битое тело — 400');
  assert.equal(badBody.body.code, 'bad-request');
  const inbox = await call(handler,
    API_PREFIX + '/api/exchange/inbox?root=' + encodeURIComponent(p.b) + '&me=b&limit=1');
  assert.equal(inbox.status, 200, JSON.stringify(inbox.body));
  assert.equal(inbox.body.ok, true);
  assert.equal(inbox.body.letters.length, 1, 'GET inbox уважает limit');
  const ack = await call(handler, API_PREFIX + '/api/exchange/ack', {
    method: 'POST', body: JSON.stringify({ root: p.b, path: inbox.body.letters[0].path, by: 'b' }),
  });
  assert.equal(ack.status, 200, JSON.stringify(ack.body));
  assert.equal(ack.body.ok, true);
  assert.equal(ack.body.replyTo, 'threads/exchange/' + path.basename(inbox.body.letters[0].path));
});

/* ----------------------------------------------------- границы записи --- */

await test('все пути записи моста — внутри корня или объявленного ящика', async () => {
  const p = project();
  const written = [];
  for (const subject of ['первое', 'второе']) {
    const sent = sendLetter({ root: p.a, to: 'b', subject, body: 'тело', now: '2026-11-30T09:00:00Z' });
    assert.equal(sent.ok, true, JSON.stringify(sent));
    written.push(sent.path);
  }
  const inbox = readInbox({ root: p.b, me: 'b' });
  const ack = ackLetter({ root: p.b, path: inbox.letters[0].path, by: 'b', now: '2026-11-30T09:00:00Z' });
  assert.equal(ack.ok, true, JSON.stringify(ack));
  written.push(ack.path);
  for (const file of written) {
    const allowed = inside(p.box, file) || inside(p.a, file) || inside(p.b, file);
    assert.ok(allowed, 'путь записи внутри корня или объявленного ящика: ' + file);
  }
  assert.equal(fs.existsSync(path.join(p.a, 'coordination')), false, 'в корень отправителя мост не пишет');
  assert.equal(fs.existsSync(path.join(p.b, 'coordination')), false, 'в корень адресата мост не пишет');
});

const total = passed + failures.length;
console.log('EXCHANGE BRIDGE TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
if (failures.length > 0) process.exitCode = 1;
