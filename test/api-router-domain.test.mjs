#!/usr/bin/env node
/**
 * Задание 0611: обработчик HTTP вынесен из lib/api.js в lib/api/router.js,
 * панельные чтения — в lib/api/router-panel.js.
 *
 * Доказываем: (а) createWebHandler — тот же объект в api.js и router.js;
 * (б) потолки api.js ≤4600, router.js ≤1000, router-panel.js ≤700; (в) в api.js
 * нет тела обработчика и помощников ответа; (г) маршруты отвечают как прежде,
 * а панельные ветки живут в панельном модуле, не в диспетчере.
 *
 * Моки req/res — как в test/api-exchange-routes.test.mjs; хранилище временное
 * (DSH_PROJECT_GRAPH_STORE), живой ~/.dsh не трогается, сеть не нужна.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';

import { API_PREFIX, createGraphRuntime, createWebHandler } from '../lib/api.js';
import { createWebHandler as routerCreateWebHandler } from '../lib/api/router.js';
import { handlePanelRoutes } from '../lib/api/router-panel.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.join(here, '..');
const sourceOf = (rel) => fs.readFileSync(path.join(projectRoot, rel), 'utf8');
/* Версия плагина живёт в манифесте: /api/release отдаёт release.current из него. */
const pluginVersion = JSON.parse(sourceOf('package.json')).version;
/* Логических строк столько же, сколько переводов строки в конце файла. */
const linesOf = (rel) => sourceOf(rel).split('\n').length - 1;

/** Временный проект: объявленный координатор в structure/graph.json. */
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0611-root-'));
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1,
    models: { work: { provider: 'opencode', model: 'deepseek-v4.1-flash' } },
    nodes: [{ id: 'coordinator', role: 'координатор', brief: 'ведёт работу', model: 'work' }],
    edges: [],
    folders: [],
  }, null, 2));
  return root;
}

/** Вызов маршрута без сети: фейковые req/res. */
function call(handler, url) {
  const res = {
    status: 0, body: null, writableEnded: false,
    writeHead(status) { this.status = status; },
    end(body) { this.body = JSON.parse(String(body)); this.writableEnded = true; },
  };
  const req = { method: 'GET', url, socket: { remoteAddress: '127.0.0.1' }, on() {} };
  return Promise.resolve(handler(req, res)).then(() => res);
}

/** Вызов с телом: поток данных, как у настоящего HTTP-запроса. */
function callWithBody(handler, method, url, body) {
  const res = {
    status: 0, body: null, writableEnded: false,
    writeHead(status) { this.status = status; },
    end(value) { this.body = JSON.parse(String(value)); this.writableEnded = true; },
  };
  const req = Readable.from(body === undefined ? [] : [Buffer.from(body)]);
  req.method = method;
  req.url = url;
  req.socket = { remoteAddress: '127.0.0.1' };
  return Promise.resolve(handler(req, res)).then(() => res);
}

const store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0611-store-')), 'store');
process.env.DSH_PROJECT_GRAPH_STORE = store;

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push(name);
    console.error('FAIL ' + name + ': ' + (error && error.message ? error.message : error));
  }
}

/* --------------------------------------------------------- экспорт и размер --- */
await test('createWebHandler — тот же объект в api.js и router.js', async () => {
  assert.equal(typeof createWebHandler, 'function', 'api.js экспортирует функцию');
  assert.equal(typeof routerCreateWebHandler, 'function', 'router.js экспортирует функцию');
  assert.equal(createWebHandler, routerCreateWebHandler, 'публичный экспорт api.js — объект модуля');
  assert.equal(typeof handlePanelRoutes, 'function', 'панельный модуль экспортирует handlePanelRoutes');
});

await test('потолок 1000/700/4600 соблюдён', async () => {
  assert.ok(linesOf('lib/api.js') <= 4600, 'api.js: ' + linesOf('lib/api.js') + ' > 4600');
  assert.ok(linesOf('lib/api/router.js') <= 1000, 'router.js: ' + linesOf('lib/api/router.js') + ' > 1000');
  assert.ok(linesOf('lib/api/router-panel.js') <= 700,
    'router-panel.js: ' + linesOf('lib/api/router-panel.js') + ' > 700');
});

await test('в api.js нет тела обработчика и помощников ответа', async () => {
  const api = sourceOf('lib/api.js');
  assert.equal(api.includes('function createWebHandler'), false, 'тело createWebHandler осталось в api.js');
  assert.equal(api.includes('function sendJson(res, status, value)'), false, 'sendJson остался в api.js');
  assert.equal(api.includes('function isLoopback(req)'), false, 'isLoopback остался в api.js');
  assert.ok(api.includes("from './api/router.js'"), 'api.js импортирует вынесенный обработчик');
});

await test('панельные ветки — в router-panel.js, не в диспетчере', async () => {
  const panel = sourceOf('lib/api/router-panel.js');
  const router = sourceOf('lib/api/router.js');
  for (const rel of ['/api/graph', '/api/validation', '/api/critic-feed', '/api/activity', '/api/obligations']) {
    assert.ok(panel.includes("rel === '" + rel + "'"), rel + ' отвечает из панельного модуля');
    assert.equal(router.includes("rel === '" + rel + "'"), false, rel + ' не отвечает из router.js');
  }
  assert.ok(router.includes('handlePanelRoutes('), 'диспетчер зовёт панельный модуль');
});

/* --------------------------------------------------------------- поведение --- */
await test('GET /api/graph, /api/validation, /api/release, /api/activity', async () => {
  const root = project();
  const runtime = createGraphRuntime({ roots: [root], me: 'structure' });
  /* Проверка релиза не ходит в сеть: подменяем загрузчик ответом GitHub. */
  runtime.fetchStructureRelease = async () => ({
    ok: true,
    json: async () => ({ tag_name: 'v1.0.102', published_at: new Date().toISOString() }),
  });
  const handler = createWebHandler(runtime);
  const query = '?root=' + encodeURIComponent(root);

  const graph = await call(handler, API_PREFIX + '/api/graph' + query);
  assert.equal(graph.status, 200, JSON.stringify(graph.body));
  assert.equal(graph.body.plugin.name, 'dsh-project-graph');
  assert.equal(graph.body.root, root);
  assert.ok(Array.isArray(graph.body.graph.nodes), 'лента графа на месте');
  assert.equal(graph.body.graph.nodes.some((node) => node.id === 'coordinator'), true);

  const validation = await call(handler, API_PREFIX + '/api/validation' + query);
  assert.equal(validation.status, 200, JSON.stringify(validation.body));
  assert.equal(validation.body.root, root);
  assert.equal(typeof validation.body.ok, 'boolean');
  assert.ok(Array.isArray(validation.body.findings), 'находки валидатора — массив');
  const release = await call(handler, API_PREFIX + '/api/release' + query);
  assert.equal(release.status, 200, JSON.stringify(release.body));
  assert.equal(release.body.current, pluginVersion);
  assert.equal(typeof release.body.mode, 'string');
  /* Панельный маршрут из router-panel.js: активность читается по стора запусков. */
  const activity = await call(handler, API_PREFIX + '/api/activity' + query);
  assert.equal(activity.status, 200, JSON.stringify(activity.body));
  assert.equal(activity.body.ok, true);
  assert.ok(Array.isArray(activity.body.runs), 'runs — массив');
});

await test('0782: throw install-моста изолирован в router-panel — без 500 и error.message', async () => {
  const root = project();
  const runtime = createGraphRuntime({ roots: [root], me: 'structure' });
  runtime.fetchStructureRelease = async () => ({
    ok: true,
    json: async () => ({ tag_name: 'v1.0.102', published_at: new Date().toISOString() }),
  });
  runtime.nodeInstallPanelTarget = { workspace: 'example-workspace' };
  Object.defineProperty(runtime, 'nodeInstallService', {
    configurable: true,
    get() { throw new Error('SECRET_BOOM_INSTALL'); },
  });
  const handler = createWebHandler(runtime);
  const query = '?root=' + encodeURIComponent(root);
  const graph = await callWithBody(handler, 'GET', API_PREFIX + '/api/graph' + query);
  assert.equal(graph.status, 200, JSON.stringify(graph.body));
  assert.equal(graph.body.nodeInstall.state, 'error');
  assert.equal(graph.body.nodeInstall.code, 'install-unavailable');
  assert.equal(JSON.stringify(graph.body).includes('SECRET_BOOM_INSTALL'), false,
    'error.message не утекает в /api/graph');

  const post = await callWithBody(
    handler,
    'POST',
    API_PREFIX + '/api/node-install',
    JSON.stringify({ action: 'plan', operation: 'install' }),
  );
  assert.equal(post.status, 200, JSON.stringify(post.body));
  assert.deepEqual(post.body, { ok: false, code: 'install-unavailable' });
  assert.equal(JSON.stringify(post.body).includes('SECRET_BOOM_INSTALL'), false,
    'error.message не утекает в ответ POST');
});

const total = passed + failures.length;
console.log('API ROUTER DOMAIN ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
if (failures.length > 0) process.exitCode = 1;
