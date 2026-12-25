/**
 * 0798 — Refresh timeout scope.
 *
 * Через loadBundle (без сети, React DOM и живого store): fetchJson по умолчанию
 * не ставит таймер и не вешает AbortSignal; 12-с таймаут получают только
 * refresh-цикл (status/projects/graph) и валидация через refresh-fetch wrapper;
 * по таймауту запрос прерывается, ошибка несёт code=timeout и fix, busy снимается;
 * один in-flight цикл и лёгкий refreshGraph сохранены.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CLIENT_SOURCE = fs.readFileSync(path.join(REPO, 'lib', 'client.js'), 'utf8');
const realSetTimeout = globalThis.setTimeout;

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

function jsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: () => Promise.resolve(body),
  };
}

async function withFetchMock(handler, body) {
  const original = globalThis.fetch;
  globalThis.fetch = (url, options = {}) => Promise.resolve(handler(String(url).replace(/^.*?(?=\/api\/)/, ''), options));
  try {
    return await body();
  } finally {
    globalThis.fetch = original;
  }
}

/* Ускоряет только 12-с таймеры refresh/валидации, не меняя сам вызов. */
async function withTimerSpy(body, accelerate = false) {
  const delays = [];
  const original = globalThis.setTimeout;
  globalThis.setTimeout = (callback, delay, ...args) => {
    delays.push(delay);
    return original(callback, accelerate && delay >= 12000 ? 25 : delay, ...args);
  };
  try {
    return await body(delays);
  } finally {
    globalThis.setTimeout = original;
  }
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
    await new Promise((resolve) => realSetTimeout(resolve, 5));
  }
}

function controllerHarness(module) {
  const calls = [];
  const errors = [];
  const busyLog = [];
  let root = null;
  let current = null;
  let unavailable = false;
  const rootRef = { current: null };
  const fetchJson = (url, options) => {
    calls.push(url);
    return module.__refreshFetchJson(url, options);
  };
  const setPayload = module.__payloadSetter({
    fetchJson,
    state: (value) => { current = typeof value === 'function' ? value(current) : value; },
    unavailable: (value) => { unavailable = value; },
    root: () => root,
    rootRef,
  });
  const controller = module.__createRefreshController({
    fetchJson,
    busy: (value) => busyLog.push(value),
    error: (value) => errors.push(value),
    copyState: () => {},
    workspace: () => ({ path: '/x', title: 'X', sessionId: 's1' }),
    setStatus: () => {},
    setCurrent: () => {},
    setProjects: () => {},
    setNote: () => {},
    setRoot: (value) => { root = value; },
    setPayload,
    setPicked: () => {},
    samePath: (left, right) => left === right,
    rootLabel: (value) => value || '',
  });
  return {
    calls, errors, busyLog, controller, rootRef,
    get payload() { return current; },
    get unavailable() { return unavailable; },
  };
}

/* ----- C1: default fetchJson без скрытого таймера ----- */

await test('C1: fetchJson без timeoutMs не ставит таймер и не вешает signal', async () => {
  const module = loadBundle();
  let seen = null;
  await withTimerSpy(async (delays) => {
    await withFetchMock((url, options) => {
      seen = { url, options };
      return jsonResponse({ ok: true });
    }, async () => {
      const body = await module.__fetchJson('/api/build?root=%2Fx', { method: 'POST', body: '{}' });
      assert.deepEqual(body, { ok: true });
    });
    assert.equal(seen.url, '/api/build?root=%2Fx');
    assert.equal(seen.options.method, 'POST');
    assert.equal(seen.options.signal, undefined, 'без timeoutMs signal навешиваться не должен');
    assert.equal(delays.length, 0, 'без timeoutMs таймер не должен создаваться: ' + JSON.stringify(delays));
  });
  assert.ok(CLIENT_SOURCE.includes('function postJson(path, body)'), 'обычный postJson должен сохраниться');
  assert.ok(CLIENT_SOURCE.includes('function requestJson(url, options)'), 'обычный requestJson должен сохраниться');
});

/* ----- C2: refresh-fetch wrapper и таймаут 12с ----- */

await test('C2: refresh wrapper просит 12000, таймаут даёт abort + code=timeout + fix', async () => {
  const module = loadBundle();
  let signal = null;
  await withTimerSpy(async (delays) => {
    await withFetchMock((url, options) => {
      signal = options.signal || null;
      return new Promise(() => {});
    }, async () => {
      await assert.rejects(
        module.__refreshFetchJson('/api/graph?root=%2Fx'),
        (failure) => failure && failure.code === 'timeout'
          && /не ответил/u.test(failure.message)
          && /Обновить/u.test(failure.fix),
      );
    });
    assert.ok(delays.includes(12000), 'refresh должен просить 12000 мс, получено: ' + JSON.stringify(delays));
    assert.ok(signal, 'refresh-запросу не передан AbortSignal');
    assert.equal(signal.aborted, true, 'таймаут не прервал refresh-запрос');
  }, true);
});

/* ----- C3: таймаут refresh-цикла снимает busy и даёт ошибку с fix ----- */

await test('C3: таймаут цикла снимает busy, ошибка с fix и code=timeout', async () => {
  const module = loadBundle();
  const h = controllerHarness(module);
  let graphSignal = null;
  await withTimerSpy(async (delays) => {
    await withFetchMock((url, options) => {
      if (url.startsWith('/api/status')) return jsonResponse({ defaultRoot: '/x', roots: ['/x'] });
      if (url.startsWith('/api/projects')) {
        return jsonResponse({ projects: [{ root: '/x', name: 'x', exists: true, hasStructure: true }] });
      }
      if (url.startsWith('/api/graph')) {
        graphSignal = options.signal || null;
        return new Promise(() => {});
      }
      return jsonResponse({});
    }, async () => {
      await h.controller.load(null);
    });
    assert.ok(delays.includes(12000), 'цикл refresh должен идти с 12000 мс');
    assert.ok(graphSignal, 'запросу графа не передан AbortSignal');
    assert.equal(graphSignal.aborted, true, 'таймаут не прервал запрос графа');
  }, true);
  assert.deepEqual(h.busyLog, [true, false], 'busy должен сняться после таймаута');
  assert.equal(h.controller.inFlight, null, 'in-flight не снят после таймаута');
  const errors = h.errors.filter(Boolean);
  assert.equal(errors.length, 1, 'ошибка таймаута не показана');
  assert.match(errors[0].message, /не ответил/u);
  assert.match(errors[0].fix, /Обновить/u);
  assert.equal(errors[0].code, 'timeout');
});

/* ----- C4: валидация идёт с тем же таймаутом ----- */

await test('C4: валидация через wrapper идёт с 12000 и прерывается по таймауту', async () => {
  const module = loadBundle();
  const h = controllerHarness(module);
  let validationSignal = null;
  await withTimerSpy(async (delays) => {
    await withFetchMock((url, options) => {
      if (url.startsWith('/api/status')) return jsonResponse({ defaultRoot: '/x', roots: ['/x'] });
      if (url.startsWith('/api/projects')) {
        return jsonResponse({ projects: [{ root: '/x', name: 'x', exists: true, hasStructure: true }] });
      }
      if (url.startsWith('/api/graph')) return jsonResponse(GRAPH);
      if (url.startsWith('/api/validation')) {
        validationSignal = options.signal || null;
        return new Promise(() => {});
      }
      return jsonResponse({});
    }, async () => {
      await h.controller.load(null);
      await waitFor(() => h.unavailable === true);
    });
    assert.ok(delays.includes(12000), 'валидация должна идти с 12000 мс');
    assert.ok(validationSignal, 'валидации не передан AbortSignal');
    assert.equal(validationSignal.aborted, true, 'таймаут не прервал валидацию');
  }, true);
  assert.equal(h.unavailable, true, 'недоступность валидации должна быть выставлена');
  assert.equal(h.payload && h.payload.validation, null, 'сломанная валидация не должна записываться');
  assert.deepEqual(h.busyLog, [true, false]);
  assert.equal(h.controller.inFlight, null);
});

/* ----- C5: успешный путь, один in-flight и лёгкий refresh ----- */

await test('C5: успешный цикл, один in-flight и лёгкий refresh сохранены', async () => {
  const module = loadBundle();
  const h = controllerHarness(module);
  const graphGate = deferred();
  let validationCount = 0;
  await withFetchMock((url) => {
    if (url.startsWith('/api/status')) return jsonResponse({ defaultRoot: '/x', roots: ['/x'] });
    if (url.startsWith('/api/projects')) {
      return jsonResponse({ projects: [{ root: '/x', name: 'x', exists: true, hasStructure: true }] });
    }
    if (url.startsWith('/api/graph')) return graphGate.promise.then(() => jsonResponse(GRAPH));
    if (url.startsWith('/api/validation')) {
      validationCount += 1;
      return jsonResponse({ ...VALIDATION, seq: validationCount });
    }
    return jsonResponse({});
  }, async () => {
    const first = h.controller.load(null);
    const second = h.controller.load(null);
    const third = h.controller.refreshGraph('/x');
    assert.equal(second, first, 'повторный load запустил второй цикл');
    assert.equal(third, first, 'refreshGraph во время load запустил второй цикл');
    assert.equal(h.controller.inFlight, first, 'in-flight promise должен быть тем же');
    graphGate.resolve();
    await first;
    await second;
    await third;
    await waitFor(() => h.payload && h.payload.validation && h.payload.validation.seq === 1);
    assert.deepEqual(h.calls, [
      '/api/status', '/api/projects', '/api/graph?root=%2Fx', '/api/validation?root=%2Fx',
    ]);
    assert.equal(h.payload.root, '/x');
    assert.deepEqual(h.payload.validation, { ...VALIDATION, seq: 1 });
    assert.deepEqual(h.busyLog, [true, false]);
    assert.equal(h.errors.filter(Boolean).length, 0);
    assert.equal(h.controller.inFlight, null);

    h.calls.length = 0;
    await h.controller.refreshGraph('/x');
    await waitFor(() => h.payload && h.payload.validation && h.payload.validation.seq === 2);
    assert.deepEqual(h.calls, ['/api/graph?root=%2Fx', '/api/validation?root=%2Fx'],
      'лёгкий refresh должен читать только graph+validation');
    assert.deepEqual(h.busyLog, [true, false, true, false]);
    assert.equal(h.controller.inFlight, null);
  });
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('REFRESH TIMEOUT SCOPE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('REFRESH TIMEOUT SCOPE TEST OK: ' + passed + '/' + passed);
