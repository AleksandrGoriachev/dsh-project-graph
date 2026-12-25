/**
 * 0600: request будит СПЯЩУЮ (простаивающую, не архивную) сессию адресата.
 *
 * Спящая сессия — та, что есть в журнале активности воркспейса, но живых агентов
 * нет. Письмо обязано возобновить (resume) последнюю неархивную сессию за ≤2 тика,
 * повторный тик не будит второй раз, все архивные — skip:all-archived, ack — не будит.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExchangeWatcher, decisionsPath } from '../lib/exchange-watch.js';

const SLEEPING = 'session-11111111-1111-1111-1111-111111111111';
const ARCHIVED = 'session-22222222-2222-2222-2222-222222222222';

function host() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0600-sleep-'));
  const structure = path.join(parent, 'dsh-project-graph');
  const workflow = path.join(parent, 'default-workspace');
  fs.mkdirSync(structure, { recursive: true });
  fs.mkdirSync(workflow, { recursive: true });
  const box = path.join(parent, 'coordination');
  const thread = path.join(box, 'threads', 'critic-report');
  fs.mkdirSync(thread, { recursive: true });
  fs.writeFileSync(path.join(box, 'README.md'), [
    '# Канал', '', '| Сторона | Пространство | Что делает |', '| --- | --- | --- |',
    '| `workflow` | `' + workflow.replace(/\\/gu, '/') + '` | спека |',
    '| `structure` | `' + structure.replace(/\\/gu, '/') + '` | панель |', '',
  ].join('\n'));
  return { structure, workflow, box, thread };
}

function runtimeOf(box) {
  return {
    allowedRoots: () => [box.structure, box.workflow],
    exchange: [], participants: {}, runsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0600-runs-')),
  };
}

/** Письмо заданного статуса: Date — ISO с двоеточиями (правило писем). */
function letter(status) {
  return 'From: structure\nTo: workflow\nDate: ' + new Date().toISOString()
    + '\nThread: critic-report\nStatus: ' + status + '\nSubject: x\n\nтело\n';
}

function decisionsOf(runtime) {
  const file = decisionsPath(runtime);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function watcherFor(box, options = {}) {
  const cache = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0600-cache-'));
  /* Хост пишет рабочий каталог сессии в кэш; стенд кладёт его заранее, чтобы не ждать. */
  fs.writeFileSync(path.join(cache, 'child-1.json'), JSON.stringify({
    record: { rows: { workingDirectory: { val: { path: box.workflow } } } },
  }));
  return {
    cache,
    watcher: createExchangeWatcher({
      runtime: options.runtime,
      seenPath: path.join(os.tmpdir(), 'pg-0600-seen-' + Date.now() + '-' + Math.random() + '.json'),
      getAgents: () => [],
      activityOf: options.activityOf,
      getArchivedSessions: options.archived ? () => options.archived : () => [],
      getSubagents: options.subagents || (() => null),
      getParent: () => ({ id: 'parent-1' }),
      wakeSpawn: true,
      sessionCacheDir: cache,
      heartbeat: false,
    }),
  };
}

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

await test('а/б: request будит последнюю неархивную сессию один раз за два тика', async () => {
  const box = host();
  const runtime = runtimeOf(box);
  const activations = [];
  const setup = watcherFor(box, {
    runtime,
    activityOf: (root) => (root === box.workflow ? new Map([[SLEEPING, 200]]) : new Map()),
    subagents: () => ({ startActivation: async (input) => { activations.push(input); return { childId: 'child-1' }; } }),
  });
  fs.writeFileSync(path.join(box.thread, 'request.md'), letter('request'));
  const first = await setup.watcher.tick(new Date(Date.now() + 1000));
  const second = await setup.watcher.tick(new Date(Date.now() + 6000));
  assert.equal(first.length, 1, 'письмо вручено на первом тике');
  assert.equal(first[0].reason, 'resume', 'сессия возобновлена, а не создана новая');
  assert.equal(activations.length, 1, 'ровно одно пробуждение');
  assert.equal(activations[0].childId, SLEEPING, 'resume получил последнюю неархивную сессию');
  const delivered = decisionsOf(runtime).filter((row) => row.branch === 'delivered'
    && /request\.md$/u.test(row.letter));
  assert.equal(delivered.length, 1, 'решение delivered записано один раз');
  assert.equal(delivered[0].cause, 'delivered:wake', 'ветка delivered:wake');
  assert.equal(second.length, 0, 'повторный тик не будит второй раз (идемпотентность)');
  assert.equal(activations.length, 1, 'второго resume нет');
});

await test('в: все сессии архивные — skip:all-archived, новая не создаётся', async () => {
  const box = host();
  const runtime = runtimeOf(box);
  let spawns = 0;
  const setup = watcherFor(box, {
    runtime,
    activityOf: (root) => (root === box.workflow ? new Map([[ARCHIVED, 100]]) : new Map()),
    archived: [ARCHIVED],
    subagents: () => ({ startActivation: async () => { spawns += 1; return { childId: 'new' }; } }),
  });
  fs.writeFileSync(path.join(box.thread, 'request.md'), letter('request'));
  await setup.watcher.tick(new Date(Date.now() + 1000));
  assert.equal(spawns, 0, 'архивную сессию не поднимают и новую не создают');
  const rows = decisionsOf(runtime).filter((row) => row.branch === 'skip:all-archived');
  assert.equal(rows.length, 1, 'причина названа в журнале');
});

await test('г: ack спящего не будит, письмо ждёт в ящике', async () => {
  const box = host();
  const runtime = runtimeOf(box);
  let spawns = 0;
  const setup = watcherFor(box, {
    runtime,
    activityOf: (root) => (root === box.workflow ? new Map([[SLEEPING, 200]]) : new Map()),
    subagents: () => ({ startActivation: async () => { spawns += 1; return { childId: 'new' }; } }),
  });
  const file = path.join(box.thread, 'ack.md');
  fs.writeFileSync(file, letter('ack'));
  const delivered = await setup.watcher.tick(new Date(Date.now() + 1000));
  assert.equal(delivered.length, 0, 'ack не доставляется пробуждением');
  assert.equal(spawns, 0, 'ack не поднимает сессию');
  assert.ok(fs.existsSync(file), 'письмо ждёт в ящике');
  const rows = decisionsOf(runtime).filter((row) => row.branch === 'skip:no-wake');
  assert.equal(rows.length, 1, 'протокол назван в журнале');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('SLEEPING WAKE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('SLEEPING WAKE TEST OK: ' + passed + '/' + passed);
