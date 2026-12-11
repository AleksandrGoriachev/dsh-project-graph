/**
 * 0523: проход по ящикам и автоподписка после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { autowatchExchangeBoxes, unwatchedExchangeBoxes } from '../lib/exchange-boxes-pass.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
function boxUnder(parent, name) {
  const box = path.join(parent, name, 'coordination');
  fs.mkdirSync(path.join(box, 'threads'), { recursive: true });
  return box;
}

test('0523: пустой набор — пустые списки и нулевые счётчики', () => {
  assert.deepEqual(unwatchedExchangeBoxes({}), {
    unwatchedBoxes: [], watchedBoxes: [], watchedCount: 0, unwatchedCount: 0,
  });
});

test('0523: ненаблюдаемый ящик попадает, наблюдаемый — нет, без дублей и регистра', () => {
  const parent = temp('pg-0523-parent-');
  const root = path.join(parent, 'root');
  fs.mkdirSync(root, { recursive: true });
  const box = boxUnder(parent, 'other');
  const list = unwatchedExchangeBoxes({ allowedRoots: [root], candidateBoxes: [box, box] });
  assert.deepEqual(list.unwatchedBoxes, [box]);
  assert.equal(list.unwatchedCount, 1);
  const watched = unwatchedExchangeBoxes({
    allowedRoots: [root], candidateBoxes: [box], watchedBoxes: [box.toUpperCase()],
  });
  assert.deepEqual(watched.unwatchedBoxes, []);
});

test('0523: autowatch на пустом входе не бросает', () => {
  assert.doesNotThrow(() => autowatchExchangeBoxes({}));
  assert.deepEqual(autowatchExchangeBoxes({}), []);
});

test('0523: существующий ящик подписывается, неразрешимый — причина, не исключение', () => {
  const parent = temp('pg-0523-add-');
  const root = path.join(parent, 'root');
  fs.mkdirSync(root, { recursive: true });
  const box = boxUnder(parent, 'good');
  const added = autowatchExchangeBoxes({ allowedRoots: [root], unwatchedBoxes: [box] });
  assert.deepEqual(added, [box]);

  const outside = path.join(os.tmpdir(), 'pg-0523-nowhere-' + Date.now());
  const skipped = autowatchExchangeBoxes({ allowedRoots: [root], unwatchedBoxes: [outside] });
  assert.equal(skipped.length, 0);
  assert.equal(skipped.skippedBoxes?.[0]?.code, 'box-temp-outside');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE BOXES PASS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE BOXES PASS TEST OK: ' + passed + '/' + passed);
