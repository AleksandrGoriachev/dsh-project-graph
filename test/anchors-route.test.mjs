/**
 * 0413: чтение проектных якорей — отдельный модуль lib/api/anchors-routes.js.
 *
 * Обработчик перенесён из lib/api.js дословно, поэтому тест проверяет именно
 * ПОВЕДЕНИЕ маршрута GET /api/anchors: те же коды (400/404/200), те же поля
 * ответа (ok, code, error, fix, revision, badge, policy, findings, approval,
 * freshness) и тот же порядок проверок. Хранилище структуры и корни проекта —
 * временные каталоги, домашняя папка не читается и не пишется.
 *
 * Зависимости маршрута подставлены так же, как их собирает api.js: selectRoot и
 * readGraph берутся настоящие (экспортируются api.js), sendJson — тот же по
 * смыслу ответчик JSON, поэтому ответ проходит реальный JSON-цикл и потеря
 * поля была бы видна.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime, readGraph, selectRoot } from '../lib/api.js';
import { handleAnchorsGet } from '../lib/api/anchors-routes.js';

/* Хранилище структуры — временный каталог: чтение графа не трогает ~/.dsh. */
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-anchors-route-'));
process.env.DSH_PROJECT_GRAPH_STORE = path.join(TEMP, 'store');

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

/** Временный корень проекта: свой каталог на каждый случай. */
function tempRoot(label) {
  return fs.mkdtempSync(path.join(TEMP, label + '-'));
}

/**
 * Ответчик JSON — то же, что sendJson в api.js: заголовки, тело, конец ответа.
 * Маршрут его не импортирует, а получает в deps, поэтому подстановка честная.
 */
function sendJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  if (res.writableEnded === true) return;
  if (typeof res.writeHead === 'function') {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(body.length),
      'Cache-Control': 'no-store',
    });
  }
  if (typeof res.end === 'function') res.end(body);
}

/** Подставной res: запоминает статус, шапки и разобранное тело ответа. */
function makeRes() {
  return {
    status: 0,
    headers: null,
    body: null,
    writableEnded: false,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers || null;
    },
    end(body) {
      this.body = body === undefined || body === null ? null : JSON.parse(String(body));
      this.writableEnded = true;
    },
  };
}

/** Один вызов маршрута: root undefined — запрос без параметра root. */
function getAnchors(runtime, root) {
  const url = new URL('http://127.0.0.1/api/anchors');
  if (root !== undefined) url.searchParams.set('root', root);
  const res = makeRes();
  handleAnchorsGet({
    runtime,
    url,
    res,
    deps: { selectRoot, sendJson, readGraph },
  });
  return res;
}

const ONTOLOGY_ANCHOR = {
  id: 'A1',
  claim: 'Воркер не пушит в общую ветку: результат забирает координатор.',
  check: 'git log --oneline -1',
  status: 'active',
  layer: 'project',
  sides: 'project',
  enforcedBy: 'nodes',
  appliesTo: { roles: ['worker'] },
};

/* (а) Пустой root: у runtime нет ни одного корня — 400 no-root, а не 500. */
test('(а) пустой root — 400 no-root, ответ называет причину и починку', () => {
  const runtime = createGraphRuntime({ roots: [] });
  const res = getAnchors(runtime);
  assert.equal(res.status, 400);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.code, 'no-root');
  assert.match(res.body.error, /ни одного корня/u);
  assert.equal(typeof res.body.fix, 'string');
  assert.ok(res.body.fix.length > 0);
  assert.match(res.headers['Content-Type'], /application\/json/u);
  /* 0307: поле revision присутствует в ответе всегда. */
  assert.deepEqual(res.body.revision, { status: 'none', pending: false });
  assert.equal('findings' in res.body, false);
});

/* (а2) Относительный путь корня — тот же отказ 400 no-root, корень не угадан. */
test('(а2) относительный root — 400 no-root: корень обязан быть абсолютным', () => {
  const runtime = createGraphRuntime({ roots: [tempRoot('rel')] });
  const res = getAnchors(runtime, 'structure');
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'no-root');
  assert.match(res.body.error, /абсолютн/u);
});

/* (б) Корень вне файловой системы — 404 no-root, а не 200 пустого проекта. */
test('(б) несуществующий корень — 404 no-root', () => {
  const missing = path.join(TEMP, 'missing-root');
  fs.rmSync(missing, { recursive: true, force: true });
  assert.equal(fs.existsSync(missing), false);
  const runtime = createGraphRuntime({ roots: [missing] });
  const res = getAnchors(runtime, missing);
  assert.equal(res.status, 404);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.code, 'no-root');
  assert.match(res.body.error, /корень не найден/u);
  assert.ok(res.body.error.includes(missing), 'отказ называет сам корень');
  assert.deepEqual(res.body.revision, { status: 'none', pending: false });
});

/* (в) Корень есть, файла якорей нет — 200 exists:false: пустота это ответ. */
test('(в) корень без файла якорей — 200, exists:false, findings и revision', () => {
  const root = tempRoot('empty');
  const runtime = createGraphRuntime({ roots: [root] });
  const res = getAnchors(runtime, root);
  assert.equal(res.status, 200);
  const body = res.body;
  assert.equal(body.ok, true);
  assert.equal(body.root, root);
  assert.equal(body.path, path.join(root, 'docs', 'anchors.json'));
  assert.equal(body.rel, 'docs/anchors.json');
  assert.equal(body.exists, false);
  assert.equal(body.doc, null);
  assert.equal(body.hash, '');
  assert.ok(Array.isArray(body.findings), 'findings — массив');
  assert.equal(body.findings.length, 1);
  assert.equal(body.findings[0].code, 'anchors-missing');
  assert.ok(body.approval && body.approval.present === false, 'статус подписи в том же ответе');
  assert.ok(body.badge && body.badge.counts && body.badge.counts.anchors === 0);
  assert.ok(body.policy && Number.isInteger(body.policy.maxAgeDays));
  assert.ok(body.revision && body.revision.pending === false);
  assert.equal(typeof body.revision.status, 'string');
  assert.ok(body.freshness && Array.isArray(body.freshness.anchors));
  assert.ok(body.plugin && typeof body.plugin === 'object');
});

/* (г) Валидный документ якорей — 200 exists:true, находок нет, значок видит якорь. */
test('(г) корень с валидными якорями — 200, exists:true, findings массив', () => {
  const root = tempRoot('valid');
  const raw = JSON.stringify({ version: 3, anchors: [ONTOLOGY_ANCHOR] }, null, 2) + '\n';
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'anchors.json'), raw);
  const runtime = createGraphRuntime({ roots: [root] });
  const res = getAnchors(runtime, root);
  assert.equal(res.status, 200);
  const body = res.body;
  assert.equal(body.ok, true);
  assert.equal(body.exists, true);
  assert.ok(Array.isArray(body.findings), 'findings — массив');
  assert.deepEqual(body.findings, [], 'валидный манифест не даёт находок');
  assert.equal(body.doc.version, 3);
  assert.equal(body.doc.anchors[0].id, 'A1');
  assert.equal(body.hash, crypto.createHash('sha256').update(raw, 'utf8').digest('hex'));
  assert.equal(body.approval.present, false);
  assert.equal(body.badge.counts.anchors, 1, 'значок считает объявленный якорь');
  assert.ok(Number.isInteger(body.policy.maxAgeDays));
  assert.equal(body.freshness.anchors.length, 1);
  assert.equal(body.freshness.anchors[0].id, 'A1');
  assert.equal(body.revision.pending, false);
});

/* (д) Битый документ — по-прежнему 200: находка это данные, а не сломанный маршрут. */
test('(д) нечитаемый документ якорей — 200, exists:true, находка в findings', () => {
  const root = tempRoot('broken');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'anchors.json'), '{ не json', 'utf8');
  const runtime = createGraphRuntime({ roots: [root] });
  const res = getAnchors(runtime, root);
  assert.equal(res.status, 200);
  assert.equal(res.body.ok, true);
  assert.equal(res.body.exists, true);
  assert.equal(res.body.doc, null);
  assert.equal(res.body.findings.length, 1);
  assert.equal(res.body.findings[0].code, 'anchors-json');
  assert.equal(typeof res.body.hash, 'string');
  assert.equal(res.body.badge.state, 'error', 'битому документу нельзя доверять');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : failure.error);
  }
  console.error('ANCHORS ROUTE TEST FAILED: ' + failures.length + ' из ' + (passed + failures.length));
  process.exit(1);
}
console.log('ANCHORS ROUTE TEST OK: ' + passed + '/' + passed);
