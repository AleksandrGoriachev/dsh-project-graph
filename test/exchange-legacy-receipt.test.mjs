#!/usr/bin/env node
/**
 * Задание 0783: legacy-квитанция без Rev в панельной read-модели exchange-folders.
 *
 * Проверяется:
 *  1. staleReceipt/staleReceiptReason: null = Rev 1, явный Rev сравнивается
 *     по-прежнему, contractRev=0 не сравнивается;
 *  2. readExchangeFolders: legacy accepted без Rev при контракте Rev 2 — invited
 *     и причина «Rev 1 < 2»; при контракте Rev 1 — accepted; свежая accepted
 *     Rev 2 — accepted без причины.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readExchangeFolders, staleReceipt, staleReceiptReason } from '../lib/exchange-folders.js';

let passed = 0;
const failures = [];
const cleanup = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

/** Временная фикстура только в /tmp/pg-0783-worker (задание 0783). */
function fixture({ contractRev = 2, receiptRev = null } = {}) {
  const base = path.join(os.tmpdir(), 'pg-0783-worker');
  fs.mkdirSync(base, { recursive: true });
  const root = fs.mkdtempSync(path.join(base, 'root-'));
  cleanup.push(root);
  const box = path.join(root, 'box');
  const thread = path.join(box, 'threads', 'critic-report');
  fs.mkdirSync(thread, { recursive: true });
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    nodes: [{ id: 'coordinator', role: 'координатор' }],
    folders: [{
      id: 'folder-1',
      box: { path: 'box', root: 'workspace' },
      exchange: { threads: ['critic-report'], contract: 'contract.md' },
      participants: ['structure', 'workflow'],
      orchestrator: 'coordinator',
    }],
    edges: [],
  }, null, 2));
  fs.writeFileSync(path.join(box, 'contract.md'), [
    'Format: dsh-exchange/1-contract',
    'Rev: ' + contractRev,
    'Initiator: structure',
    'Invited: workflow',
    '',
  ].join('\n'));
  const receipt = [
    'Format: dsh-exchange/1',
    'From: workflow',
    'To: structure',
    'Date: 2026-12-25T03:00+03:00',
    'Thread: critic-report',
    'Status: accepted',
    receiptRev === null ? null : 'Rev: ' + receiptRev,
    'Ref: contract.md',
    '',
  ].filter((line) => line !== null).join('\n');
  fs.writeFileSync(path.join(thread, 'receipt.md'), receipt);
  const runtime = { allowedRoots: () => [root], participants: { structure: root }, me: 'structure' };
  return { root, runtime };
}

function readFolder(scope) {
  const rows = readExchangeFolders(scope.runtime, scope.root);
  assert.equal(rows.length, 1, 'одна объявленная папка');
  return rows[0];
}

const legacyReason = (label, contractRev = 2) =>
  'квитанция устарела: Rev 1 < ' + contractRev + ' — нужна новая квитанция от ' + label;

test('0783: staleReceipt — legacy без Rev = Rev 1', () => {
  assert.ok(staleReceipt(null, 2), 'legacy Rev 1 < 2');
  assert.ok(staleReceipt(null, 4), 'legacy Rev 1 < 4');
  assert.ok(!staleReceipt(null, 1), 'legacy Rev 1 действует при контракте Rev 1');
  assert.ok(!staleReceipt(null, 0), 'contractRev 0 не сравнивается');
  assert.ok(!staleReceipt(1, 1), 'Rev 1 = 1');
  assert.ok(staleReceipt(1, 2), 'Rev 1 < 2');
  assert.ok(!staleReceipt(2, 2), 'Rev 2 = 2');
  assert.ok(staleReceipt(2, 4), 'Rev 2 < 4');
  assert.ok(!staleReceipt(4, 4), 'Rev 4 = 4');
  assert.ok(!staleReceipt(5, 4), 'Rev больше контракта действует');
});

test('0783: staleReceiptReason называет Rev 1 для legacy', () => {
  assert.equal(staleReceiptReason(null, 2, 'workflow'), legacyReason('workflow'));
  assert.equal(staleReceiptReason(1, 2, 'workflow'), legacyReason('workflow'));
  assert.equal(staleReceiptReason(null, 4, 'workflow'), legacyReason('workflow', 4));
});

test('0783: legacy accepted при контракте Rev 2 — invited и причина', () => {
  const scope = fixture({ contractRev: 2, receiptRev: null });
  const folder = readFolder(scope);
  assert.equal(folder.contractRev, 2);
  assert.equal(folder.states.workflow, 'invited', 'legacy Rev 1 < 2 — снова invited');
  assert.equal(folder.states.structure, 'accepted', 'инициатор accepted по определению');
  assert.equal(folder.reasons.workflow, legacyReason('workflow'));
  assert.equal(folder.reason, legacyReason('workflow'));
});

test('0783: legacy accepted при контракте Rev 1 — accepted без причины', () => {
  const scope = fixture({ contractRev: 1, receiptRev: null });
  const folder = readFolder(scope);
  assert.equal(folder.contractRev, 1);
  assert.equal(folder.states.workflow, 'accepted', 'legacy Rev 1 действует при Rev 1');
  assert.equal(folder.reasons.workflow, undefined);
  assert.equal(folder.reason, '');
});

test('0783: свежая accepted Rev 2 при контракте Rev 2 — accepted без причины', () => {
  const scope = fixture({ contractRev: 2, receiptRev: 2 });
  const folder = readFolder(scope);
  assert.equal(folder.states.workflow, 'accepted', 'Rev 2 = 2 действует');
  assert.equal(folder.reasons.workflow, undefined);
  assert.equal(folder.reason, '');
});

const base = path.join(os.tmpdir(), 'pg-0783-worker');
for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });
try { fs.rmdirSync(base); } catch { /* каталог ещё используется другим прогоном */ }

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE LEGACY RECEIPT TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE LEGACY RECEIPT TEST OK: ' + passed + '/' + passed);
