/**
 * 0492: причина пропуска ящика видна в статусе сторожа.
 *
 * Временный корень не берёт чужой ящик; причина box-temp-outside доходит до
 * autowatch-статуса, а status() сохраняет прежний unwatchedBoxes и добавляет
 * unwatched с кодами. Ящик внутри корня в пропуски не попадает.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const isolatedHome = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0492-home-'));
process.env.USERPROFILE = isolatedHome;
process.env.HOME = isolatedHome;
process.env.DSH_PROFILE_DIR = path.join(isolatedHome, 'profile');

const {
  autowatchExchangeBoxes, createExchangeWatcher, WATCH_TELEMETRY_PATH,
} = await import('../lib/exchange-watch.js');

let passed = 0;
const failures = [];
async function atest(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

function storeOf() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0492-store-'));
  return { dir, seen: path.join(dir, 'exchange-seen.json'), decisions: path.join(dir, 'exchange-decisions.jsonl'),
    heartbeat: path.join(dir, 'runs', 'exchange-watch.json') };
}

function host() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0492-'));
  const root = path.join(parent, 'watched');
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(path.join(root, 'coordination', 'threads', 'exchange'), { recursive: true });
  return { parent, root };
}

await atest('0492: autowatch не берёт чужой ящик и называет box-temp-outside', () => {
  const { root } = host();
  const foreign = fs.mkdtempSync('/var/tmp/pg-0492-foreign-');
  fs.mkdirSync(path.join(foreign, 'threads', 'exchange'), { recursive: true });
  const skipped = autowatchExchangeBoxes({ allowedRoots: [root], unwatchedBoxes: [foreign] });
  assert.equal(skipped.length, 0);
  assert.equal(skipped.skippedBoxes?.[0]?.code, 'box-temp-outside', 'код пропуска потерян');
  assert.equal(path.resolve(skipped.skippedBoxes[0].box), path.resolve(foreign));
});

await atest('0492: объявленный чужой ящик попадает в status().unwatched и pass', async () => {
  const suffix = String(Date.now()) + '-' + String(Math.random()).slice(2, 8);
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0492-parent-'));
  const root = path.join(parent, 'watched-' + suffix);
  const other = path.join(os.tmpdir(), 'pg-0492-other-' + suffix);
  const declared = path.join(os.tmpdir(), 'pg-0492-declared-' + suffix);
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.mkdirSync(path.join(root, 'coordination', 'threads', 'exchange'), { recursive: true });
  fs.mkdirSync(path.join(other, 'coordination', 'threads', 'exchange'), { recursive: true });
  fs.mkdirSync(path.join(declared, 'threads', 'exchange'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1,
    nodes: [{ id: 'coordinator', role: 'координатор', provider: 'probe', model: 'probe-1' }],
    edges: [],
    folders: [{
      id: 'folder-1',
      box: { path: path.basename(declared), root: 'shared' },
      participants: ['structure', 'workflow'],
      paths: { structure: root, workflow: other },
      me: 'structure',
    }],
  }, null, 2));
  const store = storeOf();
  const runtime = { allowedRoots: () => [root], exchange: [], participants: {}, me: null,
    runs: new Map(), runsDir: store.dir };
  const watcher = createExchangeWatcher({
    runtime, seenPath: store.seen, decisionsPath: store.decisions,
    heartbeatPath: store.heartbeat, wakeSpawn: false,
    getAgents: () => ({ list: () => [] }), activityOf: () => new Map(),
    logger: { warn: () => {} },
  });
  try {
    await watcher.tick();
    const status = watcher.status();
    assert.ok(Array.isArray(status.unwatchedBoxes), 'прежний unwatchedBoxes не массив');
    assert.ok(Array.isArray(status.unwatched), 'unwatched с причинами отсутствует');
    assert.equal(status.unwatchedCount, status.unwatchedBoxes.length);
    const row = status.unwatched.find((item) => path.resolve(item.box) === path.resolve(declared));
    assert.ok(row, 'объявленный чужой ящик не попал в unwatched: ' + JSON.stringify(status.unwatched));
    assert.equal(row.code, 'box-temp-outside');
    assert.ok(status.unwatchedBoxes.some((box) => path.resolve(box) === path.resolve(declared)),
      'прежний unwatchedBoxes не содержит путь');
    assert.ok(!status.addedBoxes.some((box) => path.resolve(box) === path.resolve(declared)),
      'чужой ящик подключён к сканированию');

    const lines = fs.readFileSync(WATCH_TELEMETRY_PATH, 'utf8').trim().split('\n').filter(Boolean)
      .map((line) => JSON.parse(line));
    const pass = lines.filter((item) => item.event === 'pass').at(-1);
    assert.ok(pass, 'pass-событие не записано');
    assert.ok(Array.isArray(pass.unwatched), 'pass.unwatched отсутствует');
    const passRow = pass.unwatched.find((item) => path.resolve(item.box) === path.resolve(declared));
    assert.ok(passRow, 'pass не содержит чужой ящик');
    assert.equal(passRow.code, 'box-temp-outside');
    assert.ok(pass.unwatchedBoxes.some((box) => path.resolve(box) === path.resolve(declared)));
  } finally {
    watcher.stop();
  }
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('AUTOWATCH STATUS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('AUTOWATCH STATUS TEST OK: ' + passed + '/' + passed);
