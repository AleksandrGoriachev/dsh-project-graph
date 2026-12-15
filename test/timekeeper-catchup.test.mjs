/**
 * 0562: догоняющая доставка начала периода, когда сессия координатора появилась позже.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createScheduler } from '../lib/scheduler.js';
import { TimekeeperLog } from '../lib/timekeeper-log.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const PERIOD = { start: '09:00', end: '13:00', leadMinutes: 30 };
const MONITOR = [{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [PERIOD] }];
const at = (hour, minute, second = 0) => new Date(2026, 10, 6, hour, minute, second);

function workspace() {
  const parent = temp('pg-0562-');
  const root = path.join(parent, 'ws');
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1,
    nodes: [
      { id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'deepseek-v4.1-flash' },
      { id: 'timekeeper-1', role: 'тайм-менеджер', monitor: MONITOR },
    ],
  }, null, 2));
  return root;
}

function sandbox(root) {
  const store = temp('pg-0562-store-');
  const runs = temp('pg-0562-runs-');
  const previous = { store: process.env.DSH_PROJECT_GRAPH_STORE, runs: process.env.PG_RUNS_DIR };
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  process.env.PG_RUNS_DIR = runs;
  const agents = [];
  const sent = [];
  const agent = {
    id: 's-coord', sessionId: 's-coord', cwd: root, label: 'coordinator', running: true,
    async sendMessage(message) { sent.push(message && Array.isArray(message.content) ? message.content[0].text : String(message)); },
  };
  const scheduler = createScheduler({
    runtime: createGraphRuntime({ roots: [root] }),
    getAgents: () => ({ list: () => agents.slice() }),
    getParent: () => ({ id: 'parent-1' }),
    logger: { warn: () => {} },
    now: () => at(9, 0, 8),
  });
  const log = (now) => new TimekeeperLog().read({ root, now });
  const restore = () => {
    if (previous.store === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous.store;
    if (previous.runs === undefined) delete process.env.PG_RUNS_DIR;
    else process.env.PG_RUNS_DIR = previous.runs;
  };
  return { agents, agent, sent, scheduler, log, restore };
}

await test('0562: 09:00:08 без сессии — только журнал start', async () => {
  const root = workspace();
  const box = sandbox(root);
  await box.scheduler.tick(at(9, 0, 8));
  const rows = box.log(at(9, 0, 8));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].phase, 'start');
  assert.equal(rows[0].deliveredVia, 'journal');
  assert.deepEqual(box.sent, []);
  box.restore();
});

await test('0562: 09:23 сессия появилась — одно письмо, затем без повторов', async () => {
  const root = workspace();
  const box = sandbox(root);
  await box.scheduler.tick(at(9, 0, 8));
  box.agents.push(box.agent);
  await box.scheduler.tick(at(9, 23));
  assert.deepEqual(box.sent, ['останов включён с 09:00 до 13:00']);
  await box.scheduler.tick(at(9, 24));
  assert.equal(box.sent.length, 1, 'повтора нет');
  await box.scheduler.tick(at(13, 1));
  assert.equal(box.sent.filter((text) => text.includes('останов включён')).length, 1, 'после периода догоняющего письма нет');
  const rows = box.log(at(13, 1));
  assert.equal(rows.filter((row) => row.phase === 'start' && row.deliveredVia === 'session').length, 1);
  box.restore();
});

await test('0562: контроль — сессия была в 09:00, догоняющего нет', async () => {
  const root = workspace();
  const box = sandbox(root);
  box.agents.push(box.agent);
  await box.scheduler.tick(at(9, 0, 8));
  assert.equal(box.sent.length, 1);
  await box.scheduler.tick(at(9, 23));
  assert.equal(box.sent.length, 1, 'одно письмо на период');
  box.restore();
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('TIMEKEEPER CATCHUP TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('TIMEKEEPER CATCHUP TEST OK: ' + passed + '/' + passed);
