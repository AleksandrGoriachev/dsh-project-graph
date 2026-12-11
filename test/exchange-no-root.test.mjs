/**
 * 0553: no-root называет, что искали; известная метка доставляется как раньше.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExchangeWatcher, decisionsPath } from '../lib/exchange-watch.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

function host() {
  const parent = temp('pg-0553-host-');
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

function agent(id, cwd, label) {
  const inbox = [];
  return { id, sessionId: id, cwd, label, running: true, inbox, async sendMessage(message) {
    inbox.push(message && Array.isArray(message.content) ? message.content[0].text : String(message));
  } };
}

function makeWatcher(box, agents = []) {
  const runtime = { allowedRoots: () => [box.structure, box.workflow], exchange: [], participants: {}, runsDir: temp('pg-0553-runs-') };
  const watcher = createExchangeWatcher({
    runtime,
    seenPath: path.join(os.tmpdir(), 'pg-0553-seen-' + Math.random().toString(36).slice(2) + '.json'),
    getAgents: () => ({ list: () => agents }),
    activityOf: () => new Map(agents.map((item) => [item.sessionId, Date.now()])),
  });
  return { watcher, runtime };
}

const HEAD = (to, from = 'structure') => 'From: ' + from + '\nTo: ' + to + '\nDate: ' + new Date().toISOString()
  + '\nThread: critic-report\nStatus: request\n\nтело\n';

await test('0553-a: неизвестная метка — no-root с меткой и счётчиками', async () => {
  const box = host();
  const { watcher, runtime } = makeWatcher(box);
  const file = path.join(box.thread, 'ghost.md');
  fs.writeFileSync(file, HEAD('ghost'));
  const delivered = await watcher.tick();
  assert.deepEqual(delivered, []);
  assert.equal(watcher.seen.has(file), false);
  const rows = fs.readFileSync(decisionsPath(runtime), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  const noRoot = rows.find((row) => row.branch === 'no-root');
  assert.ok(noRoot, 'решение no-root записано');
  assert.match(noRoot.cause, /метка "ghost" не объявлена/u);
  assert.match(noRoot.cause, /область папки \d+ меток; профиль \d+; runtime \d+/u);
  assert.match(noRoot.cause, /письмо остаётся в ящике/u);
});

await test('0553-b: известная метка доставляется как раньше', async () => {
  const box = host();
  const target = agent('s-structure', box.structure, 'structure');
  const { watcher, runtime } = makeWatcher(box, [target]);
  fs.writeFileSync(path.join(box.thread, 'known.md'), HEAD('structure', 'workflow'));
  await watcher.tick();
  const rows = fs.existsSync(decisionsPath(runtime))
    ? fs.readFileSync(decisionsPath(runtime), 'utf8').trim().split('\n').map((line) => JSON.parse(line)) : [];
  assert.equal(rows.some((row) => row.branch === 'no-root'), false, 'известная метка не даёт no-root');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE NO ROOT TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE NO ROOT TEST OK: ' + passed + '/' + passed);
