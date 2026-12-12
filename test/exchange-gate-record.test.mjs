/**
 * 0600: решение гейта называет запись, по которой вынесено.
 *
 * gate:invited — метка стороны без квитанции; gate:stale-receipt — метка и причина
 * с ревизией; gate:disconnected — метка отключённой стороны. Приглашение идёт мимо
 * гейта: полей гейта в его решении нет.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExchangeWatcher, decisionsPath } from '../lib/exchange-watch.js';

function host() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0600-gate-'));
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

/** Папка обмена: инициатор structure, приглашённый workflow, контракт Rev 4. */
function folderHost() {
  const box = host();
  fs.mkdirSync(path.join(box.structure, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(box.structure, 'structure', 'graph.json'), JSON.stringify({
    nodes: [{ id: 'coordinator', role: 'координатор' }],
    folders: [{
      id: 'folder-1', box: { path: 'coordination', root: 'shared' },
      exchange: { threads: ['critic-report'], contract: 'contract.md' },
      participants: ['structure', 'workflow'], orchestrator: 'coordinator',
    }],
    edges: [],
  }, null, 2));
  fs.writeFileSync(path.join(box.box, 'contract.md'), [
    'Format: dsh-exchange/1-contract', 'Rev: 4', 'Initiator: structure', 'Invited: workflow', '',
  ].join('\n'));
  return box;
}

function runtimeOf(box) {
  return {
    allowedRoots: () => [box.structure, box.workflow],
    exchange: [],
    participants: { structure: box.structure, workflow: box.workflow },
    runsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0600-gate-runs-')),
  };
}

const letter = (status, from = 'structure', to = 'workflow', extra = '') =>
  'Format: dsh-exchange/1\nFrom: ' + from + '\nTo: ' + to + '\nDate: ' + new Date().toISOString()
  + '\nThread: critic-report\nStatus: ' + status + '\n' + extra + 'Subject: x\n\nтело\n';

function decisionsOf(runtime) {
  const file = decisionsPath(runtime);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function gateRow(runtime, branch) {
  return decisionsOf(runtime).find((row) => row.branch === branch && /request\.md$/u.test(row.letter));
}

async function tick(runtime, box) {
  const watcher = createExchangeWatcher({
    runtime,
    seenPath: path.join(os.tmpdir(), 'pg-0600-gate-seen-' + Date.now() + '-' + Math.random() + '.json'),
    getAgents: () => [],
    activityOf: () => new Map(),
    wakeSpawn: false,
    heartbeat: false,
  });
  return watcher.tick(new Date(Date.now() + 1000));
}

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

await test('а: invited называет сторону, метку и состояние', async () => {
  const box = folderHost();
  const runtime = runtimeOf(box);
  fs.writeFileSync(path.join(box.thread, 'request.md'), letter('request'));
  await tick(runtime, box);
  const row = gateRow(runtime, 'gate:invited');
  assert.ok(row, 'решение gate:invited записано');
  assert.equal(row.gateSide, 'addressee', 'сторона — адресат');
  assert.equal(row.gateSideLabel, 'workflow', 'метка — та, у которой нет квитанции');
  assert.equal(row.gateState, 'invited', 'состояние стороны названо');
});

await test('б: stale-receipt называет причину и ревизию квитанции', async () => {
  const box = folderHost();
  const runtime = runtimeOf(box);
  fs.writeFileSync(path.join(box.thread, 'receipt-old.md'),
    letter('accepted', 'workflow', 'structure', 'Rev: 2\nRef: contract.md\n'));
  fs.writeFileSync(path.join(box.thread, 'request.md'), letter('request'));
  await tick(runtime, box);
  const row = gateRow(runtime, 'gate:stale-receipt');
  assert.ok(row, 'решение gate:stale-receipt записано');
  assert.equal(row.gateSide, 'addressee', 'сторона — адресат');
  assert.equal(row.gateSideLabel, 'workflow', 'метка устаревшей квитанции');
  assert.equal(row.gateState, 'stale', 'состояние — stale');
  assert.match(String(row.gateReason), /Rev 2 < 4/u, 'причина называет обе ревизии');
  assert.match(String(row.gateReason), /устарел/u, 'причина названа словами');
  assert.match(String(row.gateReceipt), /Rev 2 < 4/u, 'квитанция называет ревизию');
});

await test('в: disconnected называет отключённую сторону', async () => {
  const box = folderHost();
  const runtime = runtimeOf(box);
  fs.writeFileSync(path.join(box.thread, 'disconnect.md'),
    letter('disconnected', 'workflow', 'structure'));
  fs.writeFileSync(path.join(box.thread, 'request.md'), letter('request'));
  await tick(runtime, box);
  const row = gateRow(runtime, 'gate:disconnected');
  assert.ok(row, 'решение gate:disconnected записано');
  assert.equal(row.gateSide, 'addressee', 'сторона — адресат');
  assert.equal(row.gateSideLabel, 'workflow', 'метка отключённой стороны');
  assert.equal(row.gateState, 'disconnected', 'состояние — disconnected');
});

await test('г: invitation идёт мимо гейта — полей гейта нет', async () => {
  const box = folderHost();
  const runtime = runtimeOf(box);
  const file = path.join(box.thread, 'invitation.md');
  fs.writeFileSync(file, letter('invitation'));
  await tick(runtime, box);
  const row = decisionsOf(runtime).find((item) => /invitation\.md$/u.test(item.letter));
  assert.ok(row, 'решение по приглашению записано');
  assert.ok(!String(row.branch).startsWith('gate:'), 'приглашение не гейтится: ' + row.branch);
  for (const field of ['gateSide', 'gateSideLabel', 'gateState', 'gateReason', 'gateReceipt']) {
    assert.ok(!(field in row), 'поля ' + field + ' у приглашения нет');
  }
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('GATE RECORD TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('GATE RECORD TEST OK: ' + passed + '/' + passed);
