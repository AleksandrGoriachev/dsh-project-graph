/**
 * 0563: панель исполняет единый загрузчик /api/graph + /api/validation.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8');

function loadBundle() {
  let registered = null;
  const window = { __ModuleLoader__: { load: (entry) => { registered = entry; } } };
  const require = (id) => {
    if (id === 'react') {
      return { createElement: () => null, Component: class Component { constructor(props) { this.props = props; this.state = {}; } setState() {} } };
    }
    throw new Error('unexpected require: ' + id);
  };
  new Function('window', source)(window);
  assert.ok(registered);
  return registered.factory(require);
}

function harness(module, fetchImpl, rootValue = () => null) {
  const calls = [];
  const unavailable = [];
  const ref = { current: null };
  let current = null;
  const state = (value) => { current = typeof value === 'function' ? value(current) : value; };
  const setPayload = module.__payloadSetter({
    fetchJson: (url) => { calls.push(url); return fetchImpl(url); },
    state,
    unavailable: (value) => unavailable.push(value),
    root: rootValue,
    rootRef: ref,
  });
  return { calls, unavailable, ref, setPayload, get current() { return current; } };
}

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

await test('0563: mount-корень из ответа графа, а не из замыкания', async () => {
  const module = loadBundle();
  const h = harness(module, () => Promise.resolve({ ok: true, findings: [] }));
  const pending = h.setPayload({ root: '/x', graph: { nodes: [] } });
  assert.ok(pending, 'запрос валidaции должен начаться');
  await pending;
  assert.deepEqual(h.calls, ['/api/validation?root=%2Fx']);
  assert.equal(h.ref.current, '/x');
});

await test('0563: пустой корень — запроса нет и unavailable не поднимается', async () => {
  const module = loadBundle();
  const h = harness(module, () => Promise.resolve({ ok: true }));
  assert.equal(h.setPayload({ graph: {} }), null);
  assert.deepEqual(h.calls, []);
  assert.deepEqual(h.unavailable, [false]);
});

await test('0563: смена воркспейса — запрос за /y, не за /x', async () => {
  const module = loadBundle();
  const h = harness(module, () => Promise.resolve({ ok: true }));
  await h.setPayload({ root: '/x', graph: {} });
  await h.setPayload({ root: '/y', graph: {} });
  assert.deepEqual(h.calls, ['/api/validation?root=%2Fx', '/api/validation?root=%2Fy']);
});

await test('0563: ошибка проверки — unavailable(true), validation не выставлен', async () => {
  const module = loadBundle();
  const h = harness(module, () => Promise.reject(new Error('500')));
  const pending = h.setPayload({ root: '/x', graph: {} });
  assert.ok(pending);
  await pending;
  assert.equal(h.unavailable.includes(true), true);
  assert.equal(h.current.validation, null);
});

await test('0563: находки и чип', () => {
  const module = loadBundle();
  const findings = module.__validatorFindings({ ok: false, findings: [{ code: 'no-acceptor', severity: 'error', node: 'tester-1' }] });
  assert.equal(findings.length, 1);
  const bad = module.__validatorChipText('error', findings);
  assert.notEqual(bad, 'структура исправна');
  assert.match(bad, /запуск заблокирован/u);
  assert.equal(module.__validatorChipText('ok', []), 'структура исправна');
  assert.equal(module.__validatorChipText('unavailable', []), 'проверка недоступна');
});

await test('0649: метка сборки в формате', () => {
  const match = /const CLIENT_BUILD = "([^"]*)"/u.exec(source);
  assert.ok(match, 'в исходнике должна быть строка const CLIENT_BUILD = "<число>"');
  assert.match(match[1], /^\d{4}$/u, 'метка сборки — четыре цифры: ' + match[1]);
  assert.notEqual(match[1], '0356', 'метка сборки не равна прежней нижней границе');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('PANEL VALIDATION SOURCE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('PANEL VALIDATION SOURCE TEST OK: ' + passed + '/' + passed);
