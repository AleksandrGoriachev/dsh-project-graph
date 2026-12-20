/**
 * 0414: маршрут чтения лога таймкипера GET /api/timekeeper-log.
 *
 * Маршрут — проводка над TimekeeperLog.read (lib/timekeeper-log.js), поэтому
 * тест проверяет ПОВЕДЕНИЕ: коды 400/404/200, поля ответа (ok, code, error, fix,
 * root, node, days, count, entries, warning), фильтр по узлу и окно суток.
 * Записи кладутся в лог только через TimekeeperLog.append — тот же публичный
 * интерфейс, что у планировщика, поэтому формат и обрезка не подменяются.
 *
 * Корни и хранилище временные (DSH_PROJECT_GRAPH_STORE): настоящий ~/.dsh не
 * читается и не пишется. Сеть не используется — запрос идёт в подставные req/res.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { API_PREFIX, createGraphRuntime, createWebHandler } from '../lib/api.js';
import { TIMEKEEPER_LOG_FILE, TimekeeperLog } from '../lib/timekeeper-log.js';

/* 0417: временные каталоги кейсов убираются после прогона — как в соседних наборах. */
const tempDirs = [];
function tempDir(prefix, base = os.tmpdir()) {
  const dir = fs.mkdtempSync(path.join(base, prefix));
  tempDirs.push(dir);
  return dir;
}

const TEMP = tempDir('pg-timekeeper-log-route-');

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

/**
 * Своё временное хранилище на каждый случай: лог одного корня лежит в общем
 * каталоге хранилища, поэтому два случая в одном каталоге видели бы записи
 * друг друга.
 */
async function withStore(body) {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  const store = tempDir('store-', TEMP);
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    return await body(store);
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
}

/** Временный корень проекта: свой каталог на каждый случай. */
function tempRoot(label) {
  return tempDir(label + '-', TEMP);
}

/** Один вызов маршрута: запрос и ответ подставные, как в test/api.test.mjs. */
function callTimekeeperLog(runtime, query) {
  const handler = createWebHandler(runtime);
  const res = {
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
  const req = {
    method: 'GET',
    url: API_PREFIX + '/api/timekeeper-log' + (query ? '?' + query : ''),
    socket: { remoteAddress: '127.0.0.1' },
    on() {},
  };
  return Promise.resolve(handler(req, res)).then(() => res);
}

/** Строка запроса: root обязателен, остальное — необязательные параметры. */
function query(root, extra = '') {
  const parts = [];
  if (root !== undefined) parts.push('root=' + encodeURIComponent(root));
  if (extra) parts.push(extra);
  return parts.join('&');
}

/**
 * Три записи в логе одного корня: старая (3 суток назад) и две свежие.
 * Порядок записи — от старой к новой: append держит окно лога относительно
 * момента записи, поэтому старую запись кладём первой.
 */
function seedLog(root, now) {
  const log = new TimekeeperLog({ logger: { warn() {} } });
  const day = 24 * 60 * 60 * 1000;
  const write = (node, phase, moment) => {
    const written = log.append({
      root,
      node,
      phase,
      deliveredVia: 'journal',
      text: 'уведомление узла ' + node,
      period: { start: '09:00', end: '10:00' },
      now: moment,
    });
    assert.equal(written.ok, true, 'запись лога не удалась: ' + String(written.reason));
  };
  write('timekeeper', 'warn', new Date(now - 3 * day));
  write('timekeeper', 'start', new Date(now - 2 * 60 * 60 * 1000));
  write('critic', 'end', new Date(now - 60 * 60 * 1000));
}

/* (а) Пустой root: у runtime нет ни одного корня — 400 no-root, а не 500. */
await test('(а) пустой root — 400 no-root, ответ называет причину и починку', async () => {
  const runtime = createGraphRuntime({ roots: [] });
  const res = await callTimekeeperLog(runtime, query(undefined));
  assert.equal(res.status, 400);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.code, 'no-root');
  assert.match(res.body.error, /ни одного корня/u);
  assert.equal(typeof res.body.fix, 'string');
  assert.ok(res.body.fix.length > 0);
  assert.match(String(res.headers['Content-Type']), /application\/json/u);
  assert.equal('entries' in res.body, false);
});

/* (а2) Относительный root — тот же 400 no-root: корень не угадывается. */
await test('(а2) относительный root — 400 no-root: корень обязан быть абсолютным', async () => {
  const runtime = createGraphRuntime({ roots: [tempRoot('relative')] });
  const res = await callTimekeeperLog(runtime, query('structure'));
  assert.equal(res.status, 400);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.code, 'no-root');
  assert.match(res.body.error, /абсолютн/u);
  assert.ok(String(res.body.fix).length > 0);
});

/* (а3) Корень вне списка allowedRoots — 400, а не чтение чужого каталога. */
await test('(а3) чужой root вне списка roots — 400 no-root', async () => {
  const runtime = createGraphRuntime({ roots: [tempRoot('allowed')] });
  const res = await callTimekeeperLog(runtime, query(path.join(TEMP, 'чужой-корень')));
  assert.equal(res.status, 400);
  assert.equal(res.body.code, 'no-root');
  assert.match(res.body.error, /вне разрешённого списка/u);
});

/* (б) Несуществующий каталог — 404 тем же составом полей. */
await test('(б) несуществующий корень — 404 no-root с error и fix', async () => {
  const missing = path.join(TEMP, 'нет-такого-каталога-0414');
  const runtime = createGraphRuntime({ roots: [missing] });
  const res = await callTimekeeperLog(runtime, query(missing));
  assert.equal(res.status, 404);
  assert.equal(res.body.ok, false);
  assert.equal(res.body.code, 'no-root');
  assert.match(res.body.error, /корень не найден/u);
  assert.ok(String(res.body.fix).length > 0);
});

/* (в) Лога нет вовсе — пустая история, а не ошибка. */
await test('(в) файла лога нет — 200, entries: [], count: 0, ok: true', async () => {
  await withStore(async (store) => {
    const root = tempRoot('empty');
    const runtime = createGraphRuntime({ roots: [root] });
    const res = await callTimekeeperLog(runtime, query(root));
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.root, path.resolve(root));
    assert.equal(res.body.node, '');
    assert.equal(res.body.days, 5);
    assert.equal(res.body.count, 0);
    assert.deepEqual(res.body.entries, []);
    assert.equal('warning' in res.body, false);
    assert.equal(fs.existsSync(path.join(store, TIMEKEEPER_LOG_FILE)), false);
  });
});

/* (в2) Пустой файл лога — та же пустая история. */
await test('(в2) пустой файл лога — 200, entries: [], ok: true', async () => {
  await withStore(async (store) => {
    fs.writeFileSync(path.join(store, TIMEKEEPER_LOG_FILE), '', 'utf8');
    const root = tempRoot('empty-file');
    const runtime = createGraphRuntime({ roots: [root] });
    const res = await callTimekeeperLog(runtime, query(root));
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.count, 0);
    assert.deepEqual(res.body.entries, []);
  });
});

/* (г) Три записи: без фильтра — все, с фильтром — только узел, новейшие последними. */
await test('(г) без фильтра — count 3 и порядок новейшие последними', async () => {
  await withStore(async () => {
    const now = Date.now();
    const root = tempRoot('all');
    seedLog(root, now);
    const runtime = createGraphRuntime({ roots: [root] });
    const res = await callTimekeeperLog(runtime, query(root));
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.count, 3);
    assert.deepEqual(res.body.entries.map((entry) => entry.node), ['timekeeper', 'timekeeper', 'critic']);
    const stamps = res.body.entries.map((entry) => Date.parse(entry.at));
    assert.ok(stamps.every((stamp) => Number.isFinite(stamp)), 'поле at должно читаться как дата');
    assert.deepEqual(stamps, [...stamps].sort((left, right) => left - right));
    /* Поля записи не пересказываются панелью: приходят как записаны. */
    assert.equal(res.body.entries[0].phase, 'warn');
    assert.equal(res.body.entries[2].phase, 'end');
  });
});

await test('(г2) node=timekeeper — count 2, только записи этого узла', async () => {
  await withStore(async () => {
    const root = tempRoot('filter');
    seedLog(root, Date.now());
    const runtime = createGraphRuntime({ roots: [root] });
    const res = await callTimekeeperLog(runtime, query(root, 'node=timekeeper'));
    assert.equal(res.status, 200);
    assert.equal(res.body.node, 'timekeeper');
    assert.equal(res.body.count, 2);
    assert.deepEqual(res.body.entries.map((entry) => entry.node), ['timekeeper', 'timekeeper']);
    assert.deepEqual(res.body.entries.map((entry) => entry.phase), ['warn', 'start']);
  });
});

await test('(г3) фильтр по узлу без записей — 200, count 0, entries: []', async () => {
  await withStore(async () => {
    const root = tempRoot('filter-empty');
    seedLog(root, Date.now());
    const runtime = createGraphRuntime({ roots: [root] });
    const res = await callTimekeeperLog(runtime, query(root, 'node=designer'));
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.count, 0);
    assert.deepEqual(res.body.entries, []);
  });
});

/* (д) Окно суток: мусор и выход за 1..30 — умолчание 5. */
await test('(д) days=мусор, 0, 31 и −2 — окно 5 суток и все три записи', async () => {
  await withStore(async () => {
    const root = tempRoot('days-fallback');
    seedLog(root, Date.now());
    const runtime = createGraphRuntime({ roots: [root] });
    for (const value of ['abc', '0', '31', '-2', '']) {
      const extra = value === '' ? 'days=' : 'days=' + value;
      const res = await callTimekeeperLog(runtime, query(root, extra));
      assert.equal(res.status, 200);
      assert.equal(res.body.days, 5, 'days=' + value + ' должен давать умолчание 5');
      assert.equal(res.body.count, 3, 'окно 5 суток обязано видеть все три записи');
    }
  });
});

await test('(д2) days=1 отсекает старую запись, свежие остаются', async () => {
  await withStore(async () => {
    const root = tempRoot('days-one');
    seedLog(root, Date.now());
    const runtime = createGraphRuntime({ roots: [root] });
    const res = await callTimekeeperLog(runtime, query(root, 'days=1'));
    assert.equal(res.status, 200);
    assert.equal(res.body.days, 1);
    assert.equal(res.body.count, 2);
    assert.deepEqual(res.body.entries.map((entry) => entry.node), ['timekeeper', 'critic']);
    /* Старая запись (3 суток) в суточное окно не попадает. */
    assert.equal(Date.parse(res.body.entries[0].at) > Date.now() - 24 * 60 * 60 * 1000, true);
  });
});

await test('(д3) days=1 вместе с node отсекает и по узлу, и по окну', async () => {
  await withStore(async () => {
    const root = tempRoot('days-node');
    seedLog(root, Date.now());
    const runtime = createGraphRuntime({ roots: [root] });
    const res = await callTimekeeperLog(runtime, query(root, 'node=timekeeper&days=1'));
    assert.equal(res.status, 200);
    assert.equal(res.body.days, 1);
    assert.equal(res.body.count, 1);
    assert.equal(res.body.entries[0].phase, 'start');
  });
});

/*
 * (д4) 0417: «2.5» и «5abc» — не целое из цифр. parseInt резал их до 2 и 5 и
 * принимал за корректный параметр; теперь это умолчание, как и прочий мусор.
 */
await test('(д4) days=2.5 и days=5abc — окно 5, обрезки parseInt нет', async () => {
  await withStore(async () => {
    const root = tempRoot('days-strict');
    seedLog(root, Date.now());
    const runtime = createGraphRuntime({ roots: [root] });
    for (const value of ['2.5', '5abc']) {
      const res = await callTimekeeperLog(runtime, query(root, 'days=' + value));
      assert.equal(res.status, 200);
      assert.equal(res.body.days, 5, 'days=' + value + ' — не целое, окно 5');
      assert.equal(res.body.count, 3, 'окно 5 суток видит все три записи');
    }
    /* Строгость не сломала корректный разбор: целое из цифр принимается. */
    const ok = await callTimekeeperLog(runtime, query(root, 'days=3'));
    assert.equal(ok.body.days, 3, 'days=3 остаётся 3');
  });
});

/* (е) Ошибка чтения — 200, пустой список и warning: панель не падает. */
await test('(е) лог не читается — 200, entries: [], warning с причиной', async () => {
  await withStore(async (store) => {
    /* Каталог на месте файла: read не может прочитать его и предупреждает. */
    fs.mkdirSync(path.join(store, TIMEKEEPER_LOG_FILE), { recursive: true });
    const root = tempRoot('unreadable');
    const runtime = createGraphRuntime({ roots: [root] });
    const res = await callTimekeeperLog(runtime, query(root));
    assert.equal(res.status, 200);
    assert.equal(res.body.ok, true);
    assert.equal(res.body.count, 0);
    assert.deepEqual(res.body.entries, []);
    assert.equal(typeof res.body.warning, 'string');
    assert.match(res.body.warning, /лог таймкипера: чтение/u);
    /* 0417: в ответе — дословный текст класса, а не своя формулировка маршрута. */
    assert.match(
      res.body.warning,
      /^лог таймкипера: чтение «.*timekeeper-log\.jsonl» не удалось: /u,
      'warning — текст класса: ' + String(res.body.warning),
    );
  });
});

/* 0417: временные каталоги после кейсов убираются; отказ уборки не роняет проверку. */
for (const dir of tempDirs) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* temp cleanup is best effort */ }
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('TIMEKEEPER LOG ROUTE TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
