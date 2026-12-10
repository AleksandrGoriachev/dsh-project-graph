#!/usr/bin/env node
/**
 * Маршруты обмена живут в отдельном модуле (задание 0433).
 *
 * Набор доказывает три вещи:
 *   1) lib/api/exchange-routes.js экспортирует handleExchangeRoutes;
 *   2) функция не перехватывает чужие пути: на чужой rel и на чужой метод —
 *      false и ни одного отправленного ответа;
 *   3) каждый из шести прежних маршрутов обработан модулем (true) и через
 *      createWebHandler отвечает так же, как прежний блок lib/api.js.
 *
 * 0438: маршруты моста добавлены в группы: send и ack — в POST, inbox — в GET;
 * их поведение проверяет test/exchange-bridge.test.mjs, а здесь снимок списков.
 *
 * Отдельно сторож распила (0611): диспетчер переехал в lib/api/router.js, и
 * вызовы handleExchangeRoutes живут там — по одному на POST- и GET-ветку.
 * Литералов девяти маршрутов в router.js нет; в lib/api.js нет ни литералов,
 * ни вызовов — обмен не возвращается в проводку. Поведенческие кейсы прежние.
 *
 * Моки HTTP и хранилище — те же, что в test/api.test.mjs: каждый тест получает
 * свой DSH_PROJECT_GRAPH_STORE и не трогает живой ~/.dsh.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { API_PREFIX, createGraphRuntime, createWebHandler, selectRoot } from '../lib/api.js';
import {
  EXCHANGE_BODY_ROOT_ROUTES, EXCHANGE_POST_ROUTES, handleExchangeRoutes,
} from '../lib/api/exchange-routes.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const API_SOURCE = path.join(here, '..', 'lib', 'api.js');
/* 0611: диспетчер и вызовы обмена переехали сюда. */
const ROUTER_SOURCE = path.join(here, '..', 'lib', 'api', 'router.js');

/** Девять литералов, которых в api.js быть не должно (C1). */
const ROUTE_LITERALS = [
  '/api/exchange/mark',
  '/api/exchange/wake',
  '/api/exchange/close',
  '/api/exchange-participants',
  '/api/exchange',
  '/api/exchange/scan',
  /* 0438: мост обмена — свои литералы только в модуле маршрутов, не в api.js. */
  '/api/exchange/send',
  '/api/exchange/ack',
  '/api/exchange/inbox',
];

async function withStore(body) {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  const store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0433-store-')), 'store');
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    return await body(store);
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
}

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

/** Письмо обмена с сегодняшней датой: окно внимания 14 суток не истекает. */
function letter(status = 'request', subject = 'тема') {
  return 'Format: dsh-exchange/1\nFrom: peer\nTo: structure\n'
    + 'Date: ' + new Date().toISOString() + '\nThread: critic-report\nStatus: ' + status + '\n'
    + 'Subject: ' + subject + '\n\nтело письма\n';
}

/** Временный проект: структура с объявленной папкой обмена и двумя письмами. */
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0433-root-'));
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1,
    models: { work: { provider: 'opencode', model: 'deepseek-v4.1-flash' } },
    nodes: [{ id: 'exchange-1', role: 'обмен', brief: 'общая папка', model: 'work' }],
    edges: [],
    folders: [{
      id: 'folder-1',
      box: { path: 'coordination', root: 'workspace' },
      exchange: { threads: ['critic-report'] },
      participants: ['structure', 'peer'],
      paths: { structure: root },
      orchestrator: 'exchange-1',
    }],
  }, null, 2));
  const dir = path.join(root, 'coordination', 'threads', 'critic-report');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'fresh.md'), letter('request', 'свежий вопрос'));
  fs.writeFileSync(path.join(dir, 'note.md'), letter('report', 'отчёт'));
  return root;
}

/** Вызов маршрута теми же моками, что test/api.test.mjs. */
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

function handlerFor(root) {
  return createWebHandler(createGraphRuntime({ roots: [root], me: 'structure' }));
}

function sentJson() {
  return {
    status: 0,
    body: null,
    writableEnded: false,
    writeHead(status) { this.status = status; },
    end(text) { this.body = JSON.parse(String(text)); this.writableEnded = true; },
  };
}

/**
 * Context для прямого вызова модуля. Приватные помощники api.js (sendJson,
 * readJsonBody, pathInsideRoot, samePath, строки участников) подменены моками;
 * всё остальное — настоящее: чистые модули exchange/exchange-watch/obligations
 * модуль импортирует сам, а selectRoot берётся из api.js.
 */
function directContext(root, { rel, method, body, search = '' }) {
  const runtime = createGraphRuntime({ roots: [root], me: 'structure' });
  const res = sentJson();
  const context = {
    runtime,
    req: {
      method,
      url: rel + search,
      socket: { remoteAddress: '127.0.0.1' },
      on() {},
    },
    res,
    url: new URL('http://127.0.0.1' + rel + search),
    rel,
    method,
    selection: { root },
    sendJson(target, status, value) { target.writeHead(status); target.end(JSON.stringify(value)); },
    readJsonBody: async () => (typeof body === 'string' ? body : JSON.stringify(body || {})),
    selectRoot,
    pathInsideRoot: () => true,
    samePath: () => true,
    exchangeMemberRows: () => [],
    exchangeSelfRow: () => null,
    exchangeUnresolvedWarnings: () => [],
    letterPathKey: (value) => String(value),
    exchangeUnread: () => ({ total: 0, stale: 0, folders: [] }),
    closeExchangeRequest: () => ({
      ok: true, reason: 'closed', replyTo: 'threads/critic-report/fresh.md',
      path: path.join(root, 'coordination', 'threads', 'critic-report', 'fresh--close.md'),
    }),
    saveExchangeParticipants: () => ({ status: 200, ok: true, written: [] }),
  };
  return { context, res };
}

/* ---------------------------------------------------------------- форма --- */

await test('модуль экспортирует handleExchangeRoutes и списки групп', async () => {
  assert.equal(typeof handleExchangeRoutes, 'function');
  /*
   * 0438: список POST вырос до шести имён — мост обмена добавил send и ack.
   * Снимок сравнивается целиком: пропавшее имя тоже обязано ронять набор.
   */
  assert.deepEqual([...EXCHANGE_POST_ROUTES].sort(), [
    '/api/exchange-participants', '/api/exchange/ack', '/api/exchange/close',
    '/api/exchange/mark', '/api/exchange/send', '/api/exchange/wake',
  ].sort());
  /* Список «корень в теле» — пять имён: mark остаётся вне его (корень в query). */
  assert.deepEqual([...EXCHANGE_BODY_ROOT_ROUTES].sort(), [
    '/api/exchange-participants', '/api/exchange/ack', '/api/exchange/close',
    '/api/exchange/send', '/api/exchange/wake',
  ].sort());
  /* Оба новых POST моста обязаны быть в обоих списках: иначе диспетчер api.js
   * отвергнет их без ?root= или не пропустит до проверки корня. */
  for (const rel of ['/api/exchange/send', '/api/exchange/ack']) {
    assert.ok(EXCHANGE_POST_ROUTES.includes(rel), 'POST-список знает ' + rel);
    assert.ok(EXCHANGE_BODY_ROOT_ROUTES.includes(rel), 'корень в теле у ' + rel);
  }
  assert.ok(EXCHANGE_POST_ROUTES.includes('/api/exchange/mark'), 'mark — прежний POST');
  assert.equal(EXCHANGE_BODY_ROOT_ROUTES.includes('/api/exchange/mark'), false,
    'mark корень в теле не несёт: он вычисляет его по путям писем');
});

/* ------------------------------------------------------- чужие маршруты --- */

await test('чужой rel — false и ни одного отправленного ответа', async () => {
  const root = project();
  for (const rel of ['/api/other', '/api/exchange/status', '/api/exchange/mark/extra', '/api/nexchange']) {
    const { context, res } = directContext(root, { rel, method: 'POST', body: { root } });
    assert.equal(await handleExchangeRoutes(context), false, 'чужой rel не перехвачен: ' + rel);
    assert.equal(res.writableEnded, false, 'чужой rel ничего не отправил: ' + rel);
    assert.equal(res.status, 0, 'чужой rel не выставил статус: ' + rel);
  }
});

await test('чужой метод — false без отправки: mark только POST, scan только GET', async () => {
  const root = project();
  const cases = [
    { rel: '/api/exchange/mark', method: 'GET' },
    { rel: '/api/exchange/wake', method: 'GET' },
    { rel: '/api/exchange/close', method: 'PUT' },
    { rel: '/api/exchange-participants', method: 'DELETE' },
    { rel: '/api/exchange', method: 'POST' },
    { rel: '/api/exchange/scan', method: 'POST' },
  ];
  for (const item of cases) {
    const { context, res } = directContext(root, { ...item, body: { root } });
    assert.equal(await handleExchangeRoutes(context), false, item.rel + ' ' + item.method);
    assert.equal(res.writableEnded, false, 'метод не тот — ответа нет: ' + item.rel);
  }
});

/* ------------------------------------------- каждый маршрут: true и ответ --- */

await test('POST /api/exchange/mark — true и прежний ответ об отметке', async () => {
  await withStore(async () => {
    const root = project();
    const file = path.join(root, 'coordination', 'threads', 'critic-report', 'fresh.md');
    const { context, res } = directContext(root, {
      rel: '/api/exchange/mark', method: 'POST', body: { root, letters: [file] },
    });
    assert.equal(await handleExchangeRoutes(context), true, 'mark обработан модулем');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { ok: true, marked: 1, skipped: 0, written: true });
    /* Интеграция: тот же ответ через createWebHandler. */
    const web = await call(handlerFor(root), API_PREFIX + '/api/exchange/mark', {
      method: 'POST', body: JSON.stringify({ root, letters: [file] }),
    });
    assert.equal(web.status, 200, JSON.stringify(web.body));
    assert.deepEqual(web.body, { ok: true, marked: 1, skipped: 0, written: false },
      'повторная отметка в том же хранилище не пишет файл заново');
  });
});

await test('POST /api/exchange/wake — true и прежний ответ пробуждения', async () => {
  const root = project();
  const { context, res } = directContext(root, {
    rel: '/api/exchange/wake', method: 'POST', body: { root },
  });
  assert.equal(await handleExchangeRoutes(context), true, 'wake обработан модулем');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, false, 'без живой сессии пробуждение не состоялось');
  const web = await call(handlerFor(root), API_PREFIX + '/api/exchange/wake', {
    method: 'POST', body: JSON.stringify({ root }),
  });
  assert.equal(web.status, 200, JSON.stringify(web.body));
  assert.equal(web.body.ok, false);
});

await test('POST /api/exchange/close — true и прежний ответ закрытия', async () => {
  await withStore(async () => {
    const root = project();
    const { context, res } = directContext(root, {
      rel: '/api/exchange/close', method: 'POST',
      body: { root, path: 'coordination/threads/critic-report/fresh.md' },
    });
    assert.equal(await handleExchangeRoutes(context), true, 'close обработан модулем');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.match(res.body.replyTo, /threads\/critic-report\/fresh\.md/u);
    const web = await call(handlerFor(root), API_PREFIX + '/api/exchange/close', {
      method: 'POST', body: JSON.stringify({ root, path: 'coordination/threads/critic-report/fresh.md' }),
    });
    assert.equal(web.status, 200, JSON.stringify(web.body));
    assert.equal(web.body.ok, true);
    assert.match(web.body.replyTo, /threads\/critic-report\/fresh\.md/u);
  });
});

await test('POST /api/exchange-participants — true и прежний ответ сохранения', async () => {
  const root = project();
  const { context, res } = directContext(root, {
    rel: '/api/exchange-participants', method: 'POST',
    body: { root, node: 'exchange-1', participants: [root] },
  });
  assert.equal(await handleExchangeRoutes(context), true, 'participants обработан модулем');
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  const web = await call(handlerFor(root), API_PREFIX + '/api/exchange-participants', {
    method: 'POST', body: JSON.stringify({ root, node: 'exchange-1', participants: [root] }),
  });
  assert.equal(web.status, 200, JSON.stringify(web.body));
  assert.deepEqual(web.body.written, [path.join(root, 'docs', 'exchange.md')]);
  const structure = JSON.parse(fs.readFileSync(path.join(root, 'structure', 'graph.json'), 'utf8'));
  assert.deepEqual(structure.nodes[0].participants, [root], 'участники записаны в структуру');
});

await test('GET /api/exchange — true и прежняя форма фактов', async () => {
  const root = project();
  const { context, res } = directContext(root, {
    rel: '/api/exchange', method: 'GET', search: '?root=' + encodeURIComponent(root),
  });
  assert.equal(await handleExchangeRoutes(context), true, 'exchange обработан модулем');
  assert.equal(res.status, 200);
  assert.equal(Array.isArray(res.body.folders), true);
  const web = await call(handlerFor(root), API_PREFIX + '/api/exchange?root=' + encodeURIComponent(root));
  assert.equal(web.status, 200, JSON.stringify(web.body));
  assert.equal(web.body.folders.length, 1, 'объявленная папка — одна запись');
  assert.equal(web.body.folders[0].id, 'folder-1');
  assert.equal(Array.isArray(web.body.facts), true);
  assert.equal(web.body.facts.length, 2, 'оба письма — факты');
  assert.equal(Array.isArray(web.body.warnings), true);
});

await test('GET /api/exchange/scan — true и прежний ответ сканера', async () => {
  await withStore(async () => {
    const root = project();
    const { context, res } = directContext(root, {
      rel: '/api/exchange/scan', method: 'GET', search: '?root=' + encodeURIComponent(root),
    });
    assert.equal(await handleExchangeRoutes(context), true, 'scan обработан модулем');
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(Array.isArray(res.body.unread), true);
    const web = await call(handlerFor(root), API_PREFIX + '/api/exchange/scan?root=' + encodeURIComponent(root));
    assert.equal(web.status, 200, JSON.stringify(web.body));
    assert.equal(web.body.ok, true);
    assert.equal(web.body.unread.length, 2, 'оба письма этому воркспейсу не прочитаны');
    const paths = web.body.unread.map((item) => item.path).sort();
    assert.match(paths[0], /fresh\.md$/u);
    assert.match(paths[1], /note\.md$/u);
  });
});

/* --------------------------------------- сторож распила: router.js (0611) --- */

await test('в router.js нет литералов девяти маршрутов и есть вызов модуля', async () => {
  const router = fs.readFileSync(ROUTER_SOURCE, 'utf8');
  for (const literal of ROUTE_LITERALS) {
    assert.equal(router.includes("'" + literal + "'"), false, 'литерал остался в router.js: ' + literal);
  }
  const calls = router.match(/await handleExchangeRoutes\(/gu) || [];
  assert.equal(calls.length, 2,
    'вызов стоит в POST- и GET-ветке диспетчера: один общий вызов невозможен без переноса чужих проверок');
  assert.ok(router.includes("from './exchange-routes.js'"), 'модуль обмена импортируется в router.js');
  /*
   * api.js больше не диспетчер: ни литералов, ни вызовов. Страж остаётся
   * осмысленным — обмен не может вернуться в проводку незаметно.
   */
  const api = fs.readFileSync(API_SOURCE, 'utf8');
  for (const literal of ROUTE_LITERALS) {
    assert.equal(api.includes("'" + literal + "'"), false, 'литерал вернулся в api.js: ' + literal);
  }
  assert.equal((api.match(/handleExchangeRoutes\(/gu) || []).length, 0,
    'в api.js нет ни одного вызова модуля обмена');
});

const total = passed + failures.length;
console.log('API EXCHANGE ROUTES TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
if (failures.length > 0) process.exitCode = 1;
