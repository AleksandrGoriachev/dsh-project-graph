#!/usr/bin/env node
/**
 * 0629: порядок квитанций не зависит от обхода ящика. ownReceipts сортировал
 * только по Date, и при равных at порядок наследовался от messageFiles (mtime,
 * затем readdir). Третий тай-брейк — относительный путь письма: больше — новее,
 * поэтому 03, 02, 01 независимо от порядка создания файлов. Ящик — в tmp;
 * живое хранилище ~/.dsh не трогается.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import '../lib/api.js'; // Регистрирует помощников exchange-identity (messageFiles).
import { ownReceipts } from '../lib/api/exchange-identity.js';

const STAMP = '2026-12-10T07-05';
const CONTRACT = 'contract.md';
const SAME = '2026-12-10T07:05+03:00';
const NAMES = [1, 2, 3].map((number) => STAMP + '--structure--0' + number + '.md');

function letter(date) {
  return ['Format: dsh-exchange/1', 'From: structure', 'To: peer', 'Date: ' + date,
    'Thread: critic-report', 'Status: accepted', 'Session: session-0629', 'Ref: ' + CONTRACT,
    'Subject: accepted', '', 'тело письма', ''].join('\n');
}

/** Временный ящик: квитанции пишутся в порядке order, mtime растёт по записи. */
function box(order, dates = [SAME, SAME, SAME]) {
  const boxDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0629-box-'));
  const thread = path.join(boxDir, 'threads', 'critic-report');
  fs.mkdirSync(thread, { recursive: true });
  fs.writeFileSync(path.join(boxDir, CONTRACT), ['Format: dsh-exchange-contract/1',
    'Portal: ' + boxDir, 'Rev: 1', 'Initiator: structure', 'Invited: peer',
    'Created: ' + STAMP, ''].join('\n'));
  const base = Math.floor(Date.now() / 1000) - 100;
  order.forEach((number, position) => {
    const file = path.join(thread, NAMES[number - 1]);
    fs.writeFileSync(file, letter(dates[number - 1]));
    fs.utimesSync(file, base + position, base + position);
  });
  return boxDir;
}

const roots = [];
let passed = 0;
const failures = [];
function test(name, body) {
  try {
    body();
    passed += 1;
  } catch (error) {
    failures.push(name);
    console.error('FAIL ' + name + ': ' + (error && error.message ? error.message : error));
  }
}

/** Имена квитанций в том порядке, в каком их отдаёт ownReceipts. */
function receiptNames(boxDir) {
  return ownReceipts(boxDir, 'structure', CONTRACT).map((item) => path.basename(item.file));
}

for (const creation of [[1, 2, 3], [3, 2, 1]]) {
  await test('равные Date, запись ' + creation.join('→') + ': порядок 03,02,01', () => {
    const boxDir = box(creation);
    roots.push(boxDir);
    assert.deepEqual(receiptNames(boxDir), [NAMES[2], NAMES[1], NAMES[0]],
      'порядок не зависит от обхода ящика: ' + JSON.stringify(receiptNames(boxDir)));
  });
}

await test('разные Date: сортировка по дате сохраняется', () => {
  const dates = ['2026-12-10T07:05+03:00', '2026-12-10T07:06+03:00', '2026-12-10T07:07+03:00'];
  const boxDir = box([2, 1, 3], dates);
  roots.push(boxDir);
  assert.deepEqual(receiptNames(boxDir), [NAMES[2], NAMES[1], NAMES[0]],
    'более поздний Date — первым: ' + JSON.stringify(receiptNames(boxDir)));
});

for (const root of roots) fs.rmSync(root, { recursive: true, force: true });

const total = passed + failures.length;
console.log('EXCHANGE RECEIPTS ORDER ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
if (failures.length > 0) process.exitCode = 1;
