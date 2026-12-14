/**
 * 0617: чтение графа и поверхность обмена вынесены из lib/api.js в
 * lib/api/exchange-surface.js. Тест держит: (а) импорт, функции, тот же объект
 * exchangeUnread и прочих публичных экспортов; (б) api.js ≤ 1000 строк, модуль
 * ≤ 650; (в) в api.js нет тел перенесённых функций, импорт и регистрация deps
 * исполнены; (г) на временном каталоге exchangeUnread на пустом ящике отдаёт 0,
 * registerGraphWeb с фейковым ctx не бросает. Провал даёт exit 1; работает и
 * под node --test.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as api from '../lib/api.js';
import * as surface from '../lib/api/exchange-surface.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try {
    body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}
const API_FILE = fileURLToPath(new URL('../lib/api.js', import.meta.url));
const SURFACE_FILE = fileURLToPath(new URL('../lib/api/exchange-surface.js', import.meta.url));
const lineCount = (file) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').length;
/* Имена, тела которых перенесены. В api.js их объявлений быть не должно. */
const MOVED = [
  'readGraphStructure', 'workspaceStructureDocument', 'ensureWorkspaceStructure', 'attachExchangeReasons',
  'exchangeUnread', 'letterPathKey', 'letterHeaderField', 'locateExchangeLetter', 'ackReplyKeys',
  'findClosedAck', 'closeExchangeRequest', 'warn', 'registerGraphWeb',
];
/* Публичные экспорты api.js из перенесённого блока: те же объекты функций. */
const PUBLIC = [
  'workspaceStructureDocument', 'ensureWorkspaceStructure', 'exchangeUnread', 'closeExchangeRequest',
  'registerGraphWeb',
];

test('а: модуль импортируется и отдаёт функции', () => {
  for (const name of [...PUBLIC, 'setExchangeSurfaceDeps', 'letterPathKey']) {
    assert.equal(typeof surface[name], 'function', 'экспорт модуля ' + name);
  }
});

test('а: api.js отдаёт те же объекты функций', () => {
  for (const name of PUBLIC) {
    assert.equal(typeof api[name], 'function', 'публичный экспорт api.js: ' + name);
    assert.equal(api[name], surface[name], 'тот же объект функции: ' + name);
  }
  assert.equal(api.exchangeUnread, surface.exchangeUnread, 'exchangeUnread — один объект');
});

test('б: lib/api.js ≤ 1000 строк, модуль ≤ 650', () => {
  const apiLines = lineCount(API_FILE);
  const surfaceLines = lineCount(SURFACE_FILE);
  assert.ok(apiLines <= 1000, 'lib/api.js: ' + apiLines + ' строк (потолок 1000)');
  assert.ok(surfaceLines <= 650, 'exchange-surface: ' + surfaceLines + ' строк (потолок 650)');
});

test('в: в lib/api.js нет тел перенесённых функций', () => {
  const source = fs.readFileSync(API_FILE, 'utf8');
  for (const name of MOVED) {
    const declaration = new RegExp('function\\s+' + name + '\\s*\\(', 'u');
    assert.doesNotMatch(source, declaration, 'api.js не содержит тела ' + name);
  }
  assert.match(source, /from '\.\/api\/exchange-surface\.js'/u, 'модуль импортируется в api.js');
  assert.match(source, /export \{[^}]*exchangeUnread[^}]*\}/u, 'публичный экспорт exchangeUnread сохранён');
  assert.match(source, /setExchangeSurfaceDeps\(\{ API_PREFIX, ROUTE_WATCHDOG_MS \}\)/u,
    'регистрация deps исполнена в api.js');
});

test('г: exchangeUnread на пустом ящике отдаёт 0', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0617-unread-'));
  try {
    const unread = api.exchangeUnread({ root });
    assert.equal(unread.total, 0, 'на пустом каталоге total = 0');
    assert.ok(Array.isArray(unread.folders), 'folders — массив');
    assert.equal(typeof unread.stale, 'number', 'stale — число');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('г: registerGraphWeb с фейковым ctx не бросает', () => {
  const routes = new Map();
  const ctx = {
    webServer: {
      prefixes: routes,
      register(route) {
        routes.set(route.path, route);
        return () => routes.delete(route.path);
      },
    },
    logger: { warn() {} },
  };
  let route;
  assert.doesNotThrow(() => {
    route = api.registerGraphWeb(ctx, { allowedRoots: () => [] }, { watchdogMs: 20 });
  }, 'регистрация маршрута не бросает');
  assert.equal(route && route.path, api.API_PREFIX, 'маршрут занят префиксом панели');
  assert.equal(routes.has(api.API_PREFIX), true, 'маршрут лежит в таблице');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('API EXCHANGE SURFACE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
