/**
 * 0525: чтение папок и сводка приёмки после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { acceptanceByBox, readExchangeFolders } from '../lib/exchange-folders.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

function fixture() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0525-'));
  const root = path.join(parent, 'root');
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  const draftBox = path.join(root, 'draft-box');
  const healthyBox = path.join(root, 'healthy-box');
  fs.mkdirSync(path.join(draftBox, 'threads'), { recursive: true });
  fs.mkdirSync(path.join(healthyBox, 'threads'), { recursive: true });
  fs.writeFileSync(path.join(healthyBox, 'contract.md'), 'Format: dsh-exchange/1-contract\nRev: 1\nInitiator: structure\n');
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    nodes: [{ id: 'coordinator', role: 'координатор' }],
    folders: [
      { id: 'draft', box: { path: 'draft-box', root: 'workspace' }, participants: ['structure'] },
      { id: 'healthy', box: { path: 'healthy-box', root: 'workspace' }, participants: ['structure', 'workflow'] },
      { id: 'broken', box: { path: 'missing-box', root: 'workspace' }, participants: ['structure', 'workflow'] },
    ],
    edges: [],
  }));
  return { root, runtime: { allowedRoots: () => [root], participants: { structure: root }, me: 'structure' } };
}

test('0525: папка без контракта — draft и half-declared', () => {
  const { root, runtime } = fixture();
  const draft = readExchangeFolders(runtime, root).find((row) => row.id === 'draft');
  assert.equal(draft.state, 'draft');
  assert.equal(draft.warnings?.[0]?.code, 'half-declared');
  assert.ok(draft.warnings[0].hint);
});

test('0525: папка с контрактом — hasContract и portal', () => {
  const { root, runtime } = fixture();
  const healthy = readExchangeFolders(runtime, root).find((row) => row.id === 'healthy');
  assert.equal(healthy.hasContract, true);
  assert.equal(healthy.state, 'portal');
});

test('0525: две папки и сломанная не скрывает здоровую', () => {
  const { root, runtime } = fixture();
  const rows = readExchangeFolders(runtime, root);
  assert.equal(rows.length, 3);
  assert.ok(rows.find((row) => row.id === 'healthy').box);
  const broken = rows.find((row) => row.id === 'broken');
  assert.ok(broken.error);
});

test('0525: acceptanceByBox на пустом списке — пустая карта', () => {
  const { runtime } = fixture();
  const map = acceptanceByBox(runtime, []);
  assert.ok(map instanceof Map);
  assert.equal(map.size, 0);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE FOLDERS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE FOLDERS TEST OK: ' + passed + '/' + passed);
