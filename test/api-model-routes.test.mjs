#!/usr/bin/env node
/**
 * Домен моделей и маршрутов вынесен из lib/api.js (задание 0602).
 *
 * Набор доказывает четыре вещи:
 *   1) lib/api/model-routes.js экспортирует checkModelAvailability и
 *      attachModelRoutes — модуль пригоден к прямому импорту;
 *   2) api.js по-прежнему отдаёт checkModelAvailability — это та же функция;
 *   3) поведение прежнее: модель в каталоге — ok, каталога нет — отказ,
 *      attachModelRoutes дописывает узлу modelRoute по каталогу службы llm;
 *   4) распил реальный: в api.js нет тел перенесённых функций, api.js ≤ 7600
 *      строк, model-routes.js ≤ 650.
 *
 * Моки — как в test/node-route-check.test.mjs: каталог живёт в службе llm
 * (getLlm), поэтому подмены getLlm достаточно. Живой ~/.dsh не трогается.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { attachModelRoutes, checkModelAvailability } from '../lib/api/model-routes.js';
import * as api from '../lib/api.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const API_SOURCE = path.join(ROOT, 'lib', 'api.js');
const MODULE_SOURCE = path.join(ROOT, 'lib', 'api', 'model-routes.js');

/* Каталог службы llm: p1/m1 и p1/m2 объявлены. */
const CATALOG = [{ id: 'p1', name: 'Provider One' }];
const MODELS = [{ id: 'm1' }, { id: 'm2' }];

function llm(resolve) {
  return {
    listProviders: () => CATALOG,
    listModels: () => MODELS,
    resolveCallConfig: resolve || (async (config) => ({ ...config })),
  };
}

/** Строки так же, как их считает tools/size-guard.mjs: split по переводу строки. */
function lineCount(file) {
  return fs.readFileSync(file, 'utf8').split(/\r?\n/u).length;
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

/* ------------------------------------------------------------- импорт --- */

await test('0602: модуль экспортирует проверку доступности и привязку маршрутов', () => {
  assert.equal(typeof checkModelAvailability, 'function');
  assert.equal(typeof attachModelRoutes, 'function');
});

await test('0602: api.js экспортирует ту же функцию checkModelAvailability', () => {
  assert.equal(typeof api.checkModelAvailability, 'function', 'публичный экспорт api.js жив');
  assert.equal(api.checkModelAvailability, checkModelAvailability, 'это та же функция, а не копия');
});

/* --------------------------------------------------------- поведение --- */

await test('0602: модель в каталоге — ok, отказ службы — model-unavailable', async () => {
  const ok = await checkModelAvailability({ getLlm: () => llm() }, 'p1', 'm1');
  assert.deepEqual(ok, { ok: true });
  const refused = await checkModelAvailability(
    { getLlm: () => llm(async () => { throw new Error('p1/m2 is not available'); }) }, 'p1', 'm2',
  );
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'model-unavailable');
  assert.match(refused.error, /not available/u, 'отказ службы не переписан');
  assert.ok(refused.fix, 'отказ несёт рецепт');
});

await test('0602: каталог недоступен — отказ, а не выдуманный ответ', async () => {
  for (const runtime of [{}, { getLlm: () => null }, { getLlm: () => { throw new Error('inactive context'); } }]) {
    const verdict = await checkModelAvailability(runtime, 'p1', 'm1');
    assert.equal(verdict.ok, false);
    assert.equal(verdict.code, 'llm-unavailable');
    assert.ok(verdict.fix, 'отказ называет, что делать');
  }
});

await test('0602: attachModelRoutes дописывает modelRoute узла по каталогу', async () => {
  const payload = { graph: { models: {}, nodes: [{ id: 'worker', provider: 'p1', model: 'm1' }, { id: 'bare' }] } };
  const result = attachModelRoutes(payload, { getLlm: () => llm() });
  assert.equal(result, payload, 'та же лента, а не копия');
  assert.equal(payload.graph.nodes[0].modelRoute.status, 'available');
  assert.equal(payload.graph.nodes[0].modelRoute.provider, 'p1');
  assert.equal(payload.graph.nodes[1].modelRoute, null, 'узел без модели маршрута не получает');
  const blind = { graph: { nodes: [{ id: 'worker', provider: 'p1', model: 'm1' }] } };
  attachModelRoutes(blind, {});
  assert.equal(blind.graph.nodes[0].modelRoute.status, 'unknown', 'без службы llm статус честный');
});

/* ------------------------------------------------------------- распил --- */

/* Тела перенесённых функций в api.js не остаются: иначе распил только на бумаге. */
const MOVED = [
  'routeText', 'nodeModelCount', 'aliasMap', 'nodeRoute', 'expandRoutePatch', 'plannedNodeRoute',
  'catalogProviders', 'catalogRefusal', 'availabilityVerifier', 'nodeAvailabilityVerdict',
  'checkModelAvailability', 'catalogProvider', 'catalogModel', 'readModelCatalog',
  'readModelCatalogNow', 'modelRouteFor', 'applyModelRoutes', 'attachModelRoutes',
];

await test('0602: в api.js нет тел перенесённых функций, модуль подключён', () => {
  const source = fs.readFileSync(API_SOURCE, 'utf8');
  for (const name of MOVED) {
    assert.equal(new RegExp('function\\s+' + name + '\\s*\\(', 'u').test(source), false,
      'тело осталось в api.js: ' + name);
  }
  assert.ok(source.includes("from './api/model-routes.js'"), 'api.js импортирует домен');
  assert.ok(source.includes('export { checkModelAvailability };'), 'публичный экспорт сохранён');
  assert.ok(source.includes('setModelRouteDeps({'), 'api.js регистрирует помощники домена');
  assert.ok(/setGraphReader\(\(runtime, root\) => attachModelRoutes\(/u.test(source),
    'регистрация читателя графа осталась при загрузке модуля');
});

await test('0602: api.js ≤ 7600 строк, model-routes.js ≤ 650', () => {
  const apiLines = lineCount(API_SOURCE);
  const moduleLines = lineCount(MODULE_SOURCE);
  assert.ok(apiLines <= 7600, 'api.js ' + apiLines + ' > 7600: распил не уменьшил файл');
  assert.ok(moduleLines <= 650, 'model-routes.js ' + moduleLines + ' > 650');
});

const total = passed + failures.length;
console.log('API MODEL ROUTES ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
if (failures.length > 0) process.exitCode = 1;
