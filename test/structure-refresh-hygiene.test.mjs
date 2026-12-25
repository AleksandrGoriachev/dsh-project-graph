/**
 * 0797/0798 — Structure refresh-hygiene.
 *
 * Через loadBundle (без сети, React DOM и живого store): один in-flight цикл
 * load/refreshGraph; лёгкий refresh читает только /api/graph, а штатный
 * payloadSetter инициирует /api/validation; таймаут/abort снимает busy и даёт
 * понятную ошибку; после ошибки ручной refresh снова работает. Верхняя
 * «Обновить» и refresh панелей Inventory/Node-install идут лёгким путём.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CLIENT_SOURCE = fs.readFileSync(path.join(REPO, 'lib', 'client.js'), 'utf8');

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

function loadBundle() {
  let registered = null;
  const window = { __ModuleLoader__: { load: (entry) => { registered = entry; } } };
  const React = {
    createElement: () => null,
    Component: class Component {
      constructor(props) { this.props = props; this.state = {}; }
      setState() {}
    },
  };
  new Function('window', CLIENT_SOURCE)(window);
  assert.ok(registered, 'bundle did not call window.__ModuleLoader__.load');
  return registered.factory((id) => {
    if (id === 'react') return React;
    throw new Error('unexpected require: ' + id);
  });
}

const GRAPH = { root: '/x', exists: true, graph: { nodes: [], edges: [] }, inventory: { ok: true } };
const VALIDATION = { ok: true, findings: [] };

function baseFetch(url) {
  if (url.startsWith('/api/status')) return Promise.resolve({ defaultRoot: '/x', roots: ['/x'] });
  if (url.startsWith('/api/projects')) {
    return Promise.resolve({ projects: [{ root: '/x', name: 'x', exists: true, hasStructure: true }] });
  }
  if (url.startsWith('/api/graph')) return Promise.resolve(GRAPH);
  if (url.startsWith('/api/validation')) return Promise.resolve(VALIDATION);
  return Promise.resolve({});
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function waitFor(check, timeoutMs = 1500) {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) throw new Error('условие не наступило за ' + timeoutMs + ' мс');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function harness(module, fetchImpl, options = {}) {
  const calls = [];
  const busyLog = [];
  const errorLog = [];
  let rootValue = options.root || null;
  let current = options.payload || null;
  let validation = null;
  const rootRef = { current: options.root || null };
  const fetchJson = (url) => {
    calls.push(url);
    return fetchImpl(url);
  };
  const setPayload = (next) => {
    if (typeof next === 'function') {
      current = next(current);
      return null;
    }
    current = next;
    const pending = module.__payloadSetter({
      fetchJson,
      state: (value) => { current = typeof value === 'function' ? value(current) : value; },
      unavailable: () => {},
      root: () => rootValue,
      rootRef,
    })(next);
    if (pending) {
      validation = pending;
      pending.catch(() => {});
    }
    return pending;
  };
  const controller = module.__createRefreshController({
    fetchJson,
    busy: (value) => busyLog.push(value),
    error: (value) => errorLog.push(value),
    copyState: () => {},
    workspace: () => options.workspace !== undefined
      ? options.workspace
      : { path: '/x', title: 'X', sessionId: 's1' },
    setStatus: () => {},
    setCurrent: () => {},
    setProjects: () => {},
    setNote: () => {},
    setRoot: (value) => { rootValue = value; },
    setPayload,
    setPicked: () => {},
    samePath: (left, right) => left === right,
    rootLabel: (value) => value || '',
  });
  return {
    calls, busyLog, errorLog, controller, rootRef,
    get payload() { return current; },
    get validation() { return validation; },
    get root() { return rootValue; },
  };
}

/* ----- C1: один in-flight load/refresh ----- */

await test('C1: параллельные load/load/refreshGraph дают один цикл', async () => {
  const module = loadBundle();
  const gate = deferred();
  const fetchImpl = (url) => {
    if (url.startsWith('/api/status') || url.startsWith('/api/projects')) {
      return gate.promise.then(() => baseFetch(url));
    }
    return baseFetch(url);
  };
  const h = harness(module, fetchImpl);
  const first = h.controller.load(null);
  const second = h.controller.load(null);
  const third = h.controller.refreshGraph('/x');
  assert.equal(second, first, 'повторный load запустил второй цикл');
  assert.equal(third, first, 'refreshGraph во время load запустил второй цикл');
  assert.equal(h.controller.inFlight, first, 'in-flight promise должен быть тем же');
  gate.resolve();
  await first;
  await second;
  await third;
  await waitFor(() => h.payload && h.payload.validation);
  const count = (needle) => h.calls.filter((url) => url.startsWith(needle)).length;
  assert.equal(count('/api/status'), 1, 'status запрошен больше одного раза');
  assert.equal(count('/api/projects'), 1, 'projects запрошен больше одного раза');
  assert.equal(count('/api/graph'), 1, 'graph запрошен больше одного раза');
  assert.equal(count('/api/validation'), 1, 'validation запрошен больше одного раза');
  assert.deepEqual(h.busyLog, [true, false], 'busy должен включиться и один раз сняться');
  assert.equal(h.controller.inFlight, null, 'замок не снят после завершения');
});

/* ----- C2: лёгкий refreshGraph и проводка кнопок ----- */

await test('C2: refreshGraph — только graph и validation, без status/projects', async () => {
  const module = loadBundle();
  const h = harness(module, baseFetch);
  await h.controller.refreshGraph('/x');
  await waitFor(() => h.payload && h.payload.validation);
  assert.deepEqual(h.calls, ['/api/graph?root=%2Fx', '/api/validation?root=%2Fx'],
    'лёгкий refresh вышел за graph+validation');
  assert.equal(h.payload.root, '/x');
  assert.deepEqual(h.payload.validation, VALIDATION);
  assert.deepEqual(h.busyLog, [true, false]);
  assert.equal(h.controller.inFlight, null);
});

await test('C2: refreshGraph без root откатывается на полный load', async () => {
  const module = loadBundle();
  const h = harness(module, baseFetch);
  await h.controller.refreshGraph('');
  await waitFor(() => h.payload && h.payload.validation);
  assert.deepEqual(h.calls, [
    '/api/status', '/api/projects', '/api/graph?root=%2Fx', '/api/validation?root=%2Fx',
  ]);
});

await test('C2: верхняя «Обновить» и refresh панелей идут лёгким путём', () => {
  assert.ok(CLIENT_SOURCE.includes('onClick: () => refreshGraph(root), disabled: busy'),
    'верхняя кнопка «Обновить» не использует refreshGraph');
  const panelRefresh = CLIENT_SOURCE.split('onRefresh: () => refreshGraph(root)').length - 1;
  assert.equal(panelRefresh, 2, 'refresh Inventory/Node-install должен использовать refreshGraph');
  assert.equal(CLIENT_SOURCE.includes('onRefresh: () => load(root)'), false,
    'refresh панели остался на полном load');
  assert.ok(CLIENT_SOURCE.includes('load(root, true)'), 'полный load для действий должен сохраниться');
  assert.ok(CLIENT_SOURCE.includes('load(workspace.path)'), 'полный load смены воркспейса должен сохраниться');
});

/* ----- C3: таймаут/abort снимает busy и даёт ошибку ----- */

await test('C3: таймаут прерывает запрос через AbortController', async () => {
  const module = loadBundle();
  const original = globalThis.fetch;
  let signal = null;
  let aborted = false;
  globalThis.fetch = (url, options) => new Promise((resolve, reject) => {
    signal = options && options.signal ? options.signal : null;
    if (signal) {
      signal.addEventListener('abort', () => {
        aborted = true;
        reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
      }, { once: true });
    }
  });
  try {
    await assert.rejects(
      module.__fetchJson('/api/graph?root=%2Fx', { timeoutMs: 20 }),
      (failure) => failure && failure.code === 'timeout'
        && /не ответил/u.test(failure.message)
        && /Обновить/u.test(failure.fix),
    );
    assert.ok(signal, 'запросу не передан AbortSignal');
    assert.equal(signal.aborted, true, 'таймаут не прервал запрос');
    assert.equal(aborted, true, 'fetch не получил abort');
  } finally {
    globalThis.fetch = original;
  }
});

await test('C3: таймаут в цикле снимает busy и показывает ошибку с fix', async () => {
  const module = loadBundle();
  const original = globalThis.fetch;
  globalThis.fetch = () => new Promise(() => {});
  try {
    const h = harness(module, (url) => module.__fetchJson(url, { timeoutMs: 15 }));
    await h.controller.refreshGraph('/x');
    assert.deepEqual(h.busyLog, [true, false], 'busy остался включён после таймаута');
    assert.equal(h.controller.inFlight, null, 'замок не снят после таймаута');
    const errors = h.errorLog.filter(Boolean);
    assert.equal(errors.length, 1, 'ошибка таймаута не показана');
    assert.match(errors[0].message, /не ответил|таймаут/u);
    assert.match(errors[0].fix, /Обновить/u);
  } finally {
    globalThis.fetch = original;
  }
});

/* ----- C4: retry после ошибки ----- */

await test('C4: после ошибки ручной refresh снова работает', async () => {
  const module = loadBundle();
  let fail = true;
  const fetchImpl = (url) => {
    if (url.startsWith('/api/graph') && fail) {
      fail = false;
      return Promise.reject(Object.assign(new Error('нет сервера'), { fix: 'Повторите позже.' }));
    }
    return baseFetch(url);
  };
  const h = harness(module, fetchImpl);
  await h.controller.refreshGraph('/x');
  const errors = h.errorLog.filter(Boolean);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].message, 'нет сервера');
  assert.equal(errors[0].fix, 'Повторите позже.');
  assert.equal(h.busyLog.at(-1), false);
  assert.equal(h.controller.inFlight, null);
  assert.equal(h.calls.filter((url) => url.startsWith('/api/validation')).length, 0);
  await h.controller.refreshGraph('/x');
  await waitFor(() => h.payload && h.payload.validation);
  assert.equal(h.errorLog.at(-1), null, 'новая попытка не очистила ошибку');
  assert.equal(h.calls.filter((url) => url.startsWith('/api/graph')).length, 2);
  assert.equal(h.calls.filter((url) => url.startsWith('/api/validation')).length, 1);
  assert.equal(h.busyLog.at(-1), false);
  assert.equal(h.controller.inFlight, null);
});

await test('C4: полный load повторяется после ошибки status', async () => {
  const module = loadBundle();
  let fail = true;
  const fetchImpl = (url) => {
    if (url.startsWith('/api/status') && fail) {
      fail = false;
      return Promise.reject(new Error('сервер недоступен'));
    }
    return baseFetch(url);
  };
  const h = harness(module, fetchImpl);
  await h.controller.load(null);
  assert.equal(h.errorLog.filter(Boolean).length, 1);
  assert.equal(h.busyLog.at(-1), false);
  assert.equal(h.controller.inFlight, null);
  await h.controller.load(null);
  await waitFor(() => h.payload && h.payload.validation);
  assert.equal(h.calls.filter((url) => url.startsWith('/api/status')).length, 2);
  assert.equal(h.errorLog.at(-1), null);
});

/* ----- C5: сборка и параметры таймаута ----- */

await test('C5: CLIENT_BUILD=0798, refresh-таймаут 12с, экспорты на месте', () => {
  const module = loadBundle();
  const match = /const CLIENT_BUILD = "([^"]*)"/u.exec(CLIENT_SOURCE);
  assert.ok(match, 'нет метки сборки');
  assert.equal(match[1], '0798');
  assert.equal(module.__refreshTimeout, 12000, 'refresh-таймаут должен остаться 12с');
  assert.equal(typeof module.__fetchJson, 'function');
  assert.equal(typeof module.__refreshFetchJson, 'function');
  assert.equal(typeof module.__createRefreshController, 'function');
  assert.ok(CLIENT_SOURCE.includes('timeoutMs'), 'таймаут должен быть инъектируемым');
  assert.match(CLIENT_SOURCE, /new AbortController\(\)/u, 'таймаут должен прерывать запрос');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('STRUCTURE REFRESH HYGIENE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('STRUCTURE REFRESH HYGIENE TEST OK: ' + passed + '/' + passed);
