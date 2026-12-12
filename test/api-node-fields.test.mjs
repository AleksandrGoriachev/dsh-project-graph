/**
 * 0583: набор полей узла координатора под замком в API-пути (кейс 0323).
 *
 * Сид-замок (test/coordinator-node-fields.test.mjs) проверяет результат
 * ensureCoordinator напрямую; здесь тот же контракт доказывается через HTTP:
 * GET /api/graph нового корня создаёт store-граф с явным координатором, и
 * узел, прочитанный из этого файла, обязан иметь только поля сида плюс
 * допустимые сверху implicit/provider/model. Негативный контроль strayFields
 * доказывает, что проверка ловит прилипшее поле, а не «всегда зелёная».
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime, createWebHandler, API_PREFIX } from '../lib/api.js';
import { resolveStructure } from '../lib/store.js';

/*
 * Своё хранилище на каждый прогон: реальный ~/.dsh не трогается, общий
 * каталог склеил бы разные проекты в один (как в test/api.test.mjs).
 */
async function withStore(body) {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-graph-store-'));
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    return await body(store);
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
}

/** Чистый проект без структуры: первый GET создаёт store-граф. */
function makeProject() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-graph-'));
}

function call(handler, url) {
  const res = {
    status: 0,
    body: null,
    writableEnded: false,
    writeHead(status) { this.status = status; },
    end(body) { this.body = JSON.parse(String(body)); this.writableEnded = true; },
  };
  const req = {
    method: 'GET',
    url,
    socket: { remoteAddress: '127.0.0.1' },
    on(event, fn) { if (event === 'end') fn(); },
  };
  return Promise.resolve(handler(req, res)).then(() => res);
}

const REQUIRED = ['brief', 'id', 'prompt', 'role'];
const ALLOWED = ['brief', 'id', 'implicit', 'model', 'prompt', 'provider', 'role'];

/** Поля узла вне списка допустимых: [] — чисто, ['rogue'] — прилипло чужое. */
function strayFields(node) {
  return Object.keys(node).filter((key) => !ALLOWED.includes(key));
}

/** Пройти API-путь и вернуть документ, прочитанный из созданного store-графа. */
async function probe(body) {
  return withStore(async (store) => {
    const project = makeProject();
    const target = resolveStructure(project);
    assert.equal(target.mode, 'store', 'чистый проект пишет в хранилище');
    assert.equal(fs.existsSync(target.graphFile), false, 'store-графа ещё нет');

    const handler = createWebHandler(createGraphRuntime({ roots: [project] }));
    const res = await call(handler, API_PREFIX + '/api/graph');
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.ok(String(res.body.dir).startsWith(store), 'структура в хранилище: ' + res.body.dir);
    assert.ok(fs.existsSync(target.graphFile), 'store-граф создан: ' + target.graphFile);

    const document = JSON.parse(fs.readFileSync(target.graphFile, 'utf8'));
    return body({ project, target, document, res });
  });
}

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

await test('0583: store-граф содержит явного координатора', () => probe(async ({ project, document }) => {
  assert.equal(fs.existsSync(path.join(project, 'structure')), false, 'repo проекта не тронут');
  const nodes = document.nodes.filter((node) => node && node.id === 'coordinator');
  assert.equal(nodes.length, 1, 'узел coordinator ровно один');
  assert.equal(document.nodes.length, 1, 'явный координатор, без repo-структуры');
}));

await test('0583: обязательные поля узла на месте', () => probe(async ({ document }) => {
  const node = document.nodes.find((item) => item && item.id === 'coordinator');
  assert.ok(node, 'координатор не добавлен');
  assert.equal(node.id, 'coordinator');
  assert.equal(node.role, 'координатор');
  const missing = REQUIRED.filter((key) => typeof node[key] !== 'string' || node[key].trim().length === 0);
  assert.deepEqual(missing, [], 'пустые обязательные поля: ' + missing.join(', '));
}));

await test('0583: посторонних полей у узла из API нет', () => probe(async ({ document }) => {
  const node = document.nodes.find((item) => item && item.id === 'coordinator');
  const stray = strayFields(node);
  assert.deepEqual(stray, [], 'посторонние поля узла координатора: ' + stray.join(', '));
}));

await test('0583: негативный контроль — прилипшее поле ловится по имени', () => probe(async ({ document }) => {
  const node = document.nodes.find((item) => item && item.id === 'coordinator');
  assert.deepEqual(strayFields({ ...node, rogue: 1 }), ['rogue'], 'rogue не поймано');
  for (const name of ['rogue', 'seed', 'route', 'promptText']) {
    assert.deepEqual(strayFields({ ...node, [name]: 1 }), [name], name + ' не поймано');
  }
}));

await test('0583: легальные сверху поля implicit/provider/model не нарушение', () => probe(async ({ document }) => {
  const node = document.nodes.find((item) => item && item.id === 'coordinator');
  for (const extra of ['implicit', 'provider', 'model']) {
    assert.deepEqual(strayFields({ ...node, [extra]: 1 }), [], 'поле ' + extra + ' ложно нарушение');
  }
  assert.deepEqual(strayFields({ ...node, implicit: true, provider: 'p', model: 'm' }), []);
}));

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    const detail = failure.error && failure.error.message ? failure.error.message : String(failure.error);
    console.error('  ' + detail.split('\n').join('\n  '));
  }
  console.log('API NODE FIELDS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('API NODE FIELDS TEST OK: ' + passed + '/' + passed);
