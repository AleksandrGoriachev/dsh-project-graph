#!/usr/bin/env node
/**
 * 0685: POST /api/node/check отвечает отчётом, форма узла прежняя.
 *
 * Приложение поднимается в тестовом каталоге: структура проекта — временный
 * файл, живой ~/.dsh не трогается. Маршрут ничего не пишет, поэтому после
 * запросов файл структуры обязан остаться байт-в-байт прежним.
 *
 * Держим: годный узел — 200 и verdict ok; негодный — 400 и verdict fail с
 * находками; ошибки формы — 400 теми же текстами, что у сохранения; чужой id —
 * 404. Печать: NODE CHECK API OK: N/N; провал — exit 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { API_PREFIX, createGraphRuntime, createWebHandler } from '../lib/api.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

const created = [];
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

/** Структура проекта: координатор, два исполнителя и уборщик с report-связями. */
function document(script) {
  return {
    version: 1,
    nodes: [
      {
        id: 'coordinator',
        role: 'координатор',
        prompt: 'Роль: координатор. Definition of Done: итог собран и отдан заказчику.',
        schedule: { at: '10:00', timeZone: 'Europe/Moscow' },
      },
      {
        id: 'worker-1',
        role: 'исполнитель',
        prompt: 'Роль: исполнитель. Definition of Done: правка проверена тестом.',
        provider: 'p1',
        model: 'm1',
        schedule: { at: '09:00', timeZone: 'Europe/Moscow' },
      },
      {
        id: 'worker-2',
        role: 'исполнитель',
        prompt: 'Роль: исполнитель. Definition of Done: правка проверена тестом.',
        provider: 'p1',
        model: 'm1',
      },
      {
        id: 'janitor-1',
        role: 'уборщик сессий',
        janitor: { script, deleteDays: 30, quarantineDays: 7 },
        schedule: { at: '03:00', timeZone: 'Europe/Moscow' },
      },
    ],
    edges: [
      { from: 'worker-1', to: 'coordinator', kind: 'report' },
      { from: 'worker-2', to: 'coordinator', kind: 'report' },
      { from: 'janitor-1', to: 'coordinator', kind: 'report' },
      { from: 'coordinator', to: 'worker-1', kind: 'report' },
      { from: 'coordinator', to: 'worker-1', kind: 'delegate' },
      { from: 'coordinator', to: 'worker-2', kind: 'delegate' },
    ],
  };
}

/** Проект с файлом структуры; скрипт уборки по умолчанию — настоящий файл проекта. */
function project(options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-0685-'));
  created.push(root);
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  const script = options.script || path.join(root, 'session-gc.mjs');
  if (options.script === undefined) fs.writeFileSync(script, 'export const ok = true;\n');
  const text = JSON.stringify(document(script), null, 2) + '\n';
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), text);
  return { root, script, text, file: path.join(root, 'structure', 'graph.json') };
}

function call(handler, url, body, method = 'POST') {
  const res = {
    status: 0,
    body: null,
    writableEnded: false,
    writeHead(status) { this.status = status; },
    end(text) { this.body = JSON.parse(String(text)); this.writableEnded = true; },
  };
  const req = {
    method,
    url,
    socket: { remoteAddress: '127.0.0.1' },
    on(event, fn) {
      if (event === 'data' && body !== undefined) fn(Buffer.from(String(body)));
      if (event === 'end') fn();
    },
  };
  return Promise.resolve(handler(req, res)).then(() => res);
}

const checkUrl = (root) => API_PREFIX + '/api/node/check?root=' + encodeURIComponent(root);
const handlerOf = (root) => createWebHandler(createGraphRuntime({ roots: [root] }));
const levelOf = (body, code) =>
  (body.checks || []).find((item) => item && item.code === code) || null;

/* ---------- годный узел: отчёт с каждым параметром ---------- */
await test('годный узел: 200, verdict ok, найден каждый параметр', async () => {
  const { root } = project();
  const res = await call(handlerOf(root), checkUrl(root), JSON.stringify({ node: 'worker-1' }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.verdict, 'ok', JSON.stringify(res.body));
  assert.ok(Array.isArray(res.body.checks), 'checks не массив');
  for (const code of ['role', 'route', 'schedule', 'report', 'node-runtime']) {
    const item = levelOf(res.body, code);
    assert.ok(item, 'в отчёте нет проверки ' + code);
    assert.equal(item.level, 'ok', code + ': ' + JSON.stringify(item));
    assert.equal(typeof item.message, 'string');
    assert.ok(item.message.length > 0, code + ': пустое сообщение');
    assert.equal(typeof item.fix, 'string', code + ': fix не строка');
  }
});

await test('годный уборщик: 200, файл скрипта проверен по-настоящему', async () => {
  const { root, script } = project();
  const res = await call(handlerOf(root), checkUrl(root), JSON.stringify({ node: { id: 'janitor-1' } }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.verdict, 'ok', JSON.stringify(res.body));
  assert.equal(levelOf(res.body, 'janitor-script').level, 'ok', 'скрипт проекта не признан');
  assert.match(levelOf(res.body, 'janitor-script').message, new RegExp(script.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u'));
});

await test('нет расписания: 200 и warn «ручной узел»', async () => {
  const { root } = project();
  const res = await call(handlerOf(root), checkUrl(root), JSON.stringify({ node: 'worker-2' }));
  assert.equal(res.status, 200, JSON.stringify(res.body));
  assert.equal(res.body.verdict, 'warn', JSON.stringify(res.body));
  assert.equal(levelOf(res.body, 'schedule').level, 'warn', 'ручной узел не предупреждён');
});

/* ---------- негодный узел: 400 и причины ---------- */
await test('уборщик с несуществующим скриптом: 400, verdict fail', async () => {
  const { root } = project({ script: '/nonexistent/session-gc.mjs' });
  const res = await call(handlerOf(root), checkUrl(root), JSON.stringify({ node: 'janitor-1' }));
  assert.equal(res.status, 400, 'негодный узел принят: ' + JSON.stringify(res.body));
  assert.equal(res.body.verdict, 'fail', JSON.stringify(res.body));
  const item = levelOf(res.body, 'janitor-script');
  assert.ok(item, 'нет находки janitor-script');
  assert.equal(item.level, 'fail');
  assert.match(item.message, /не найден/u);
  assert.ok(item.fix.length > 0, 'у отказа нет рецепта');
  assert.match(res.body.error, /не годен/u, 'отказ не называет вердикт');
});

/* ---------- форма запроса: те же отказы, что у сохранения ---------- */
await test('тело без node: 400 и тот же текст, что у сохранения', async () => {
  const { root } = project();
  const res = await call(handlerOf(root), checkUrl(root), JSON.stringify({}));
  assert.equal(res.status, 400, JSON.stringify(res.body));
  assert.match(res.body.error, /не указан узел/u, 'отказ не повторяет текст сохранения');
  assert.ok(res.body.fix, 'у отказа нет рецепта');
});

await test('тело не JSON: 400 тем же текстом, что у сохранения', async () => {
  const { root } = project();
  const res = await call(handlerOf(root), checkUrl(root), '{плохой json');
  assert.equal(res.status, 400);
  assert.match(res.body.error, /узел не разбирается как JSON/u, JSON.stringify(res.body));
});

await test('чужой и недопустимый id: 404 тем же текстом, что у сохранения', async () => {
  const { root } = project();
  for (const id of ['nobody', 'плохой id']) {
    const res = await call(handlerOf(root), checkUrl(root), JSON.stringify({ node: id }));
    assert.equal(res.status, 404, id + ': ' + JSON.stringify(res.body));
    assert.match(res.body.error, /нет в структуре/u, 'отказ не повторяет текст сохранения');
  }
});

/* ---------- проверка не пишет в структуру ---------- */
await test('проверка ничего не пишет: файл структуры байт-в-байт прежний', async () => {
  const { root, text, file } = project();
  const handler = handlerOf(root);
  await call(handler, checkUrl(root), JSON.stringify({ node: 'worker-1' }));
  await call(handler, checkUrl(root), JSON.stringify({ node: 'janitor-1' }));
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'структура переписана проверкой');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('NODE CHECK API FAILED: ' + passed + '/' + (passed + failures.length));
  process.exit(1);
}
console.log('NODE CHECK API OK: ' + passed + '/' + passed);
