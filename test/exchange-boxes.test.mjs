/**
 * 0522: резолв объявленных ящиков после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  declaredExchangeBoxes, resolveBoxByUid, resolveFolderBox,
} from '../lib/exchange-boxes.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('0522: объявленная папка с ящиком даёт абсолютный dir', () => {
  const root = temp('pg-0522-root-');
  const result = resolveFolderBox({ id: 'f', box: { path: 'coordination', root: 'workspace' } }, root, [root]);
  assert.deepEqual(result, { dir: path.join(root, 'coordination') });
  assert.ok(path.isAbsolute(result.dir));
});

test('0522: папка без ящика — missing', () => {
  const root = temp('pg-0522-missing-');
  assert.deepEqual(resolveFolderBox({ id: 'f' }, root, [root]), { missing: true });
});

test('0522: некорректное объявление — error и code', () => {
  const root = temp('pg-0522-bad-');
  const result = resolveFolderBox({ id: 'f', box: { path: '../outside', root: 'workspace' } }, root, [root]);
  assert.ok(result.error);
  assert.equal(result.code, 'box-path-invalid');
});

test('0522: declaredExchangeBoxes на минимальном runtime не бросает', () => {
  const root = temp('pg-0522-runtime-');
  const result = declaredExchangeBoxes({ structureDir: 'нет-такой' }, [root]);
  assert.ok(Array.isArray(result.dirs));
  assert.ok(Array.isArray(result.errors));
});

test('0522: resolveBoxByUid — пустой и заполненный индекс', () => {
  const dir = temp('pg-0522-box-');
  assert.equal(resolveBoxByUid('u1', new Map()), null);
  assert.equal(resolveBoxByUid('u1', new Map([['u1', dir]])), dir);
  assert.equal(resolveBoxByUid('u1', { u1: dir }), dir);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE BOXES TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE BOXES TEST OK: ' + passed + '/' + passed);
