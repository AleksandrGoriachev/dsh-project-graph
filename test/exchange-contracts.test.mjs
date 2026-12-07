/**
 * 0524: контракт ящика и ветки писем после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { boxThreadUnion, findBoxContract, letterThreadOf } from '../lib/exchange-contracts.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const write = (file, text) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
};

test('0524: findBoxContract — declared, default, legacy, null', () => {
  const declared = temp('pg-0524-declared-');
  write(path.join(declared, 'my-contract.md'), 'declared');
  write(path.join(declared, 'contract.md'), 'default');
  assert.deepEqual(findBoxContract(declared, 'my-contract.md'), {
    name: 'my-contract.md', source: 'declared', text: 'declared',
  });

  const usual = temp('pg-0524-default-');
  write(path.join(usual, 'contract.md'), 'default');
  assert.equal(findBoxContract(usual, 'missing.md').source, 'default');

  const legacy = temp('pg-0524-legacy-');
  write(path.join(legacy, 'contract-folder-1.md'), 'legacy');
  assert.deepEqual(findBoxContract(legacy, ''), {
    name: 'contract-folder-1.md', source: 'legacy', text: 'legacy',
  });

  assert.equal(findBoxContract(temp('pg-0524-none-'), ''), null);
});

test('0524: boxThreadUnion — declared без каталога, диск, both, без дублей', () => {
  const box = temp('pg-0524-box-');
  fs.mkdirSync(path.join(box, 'threads', 'beta'), { recursive: true });
  fs.mkdirSync(path.join(box, 'threads', 'gamma'), { recursive: true });
  const folder = { exchange: { threads: ['alpha', 'beta'] } };
  assert.deepEqual(boxThreadUnion(folder, box), [
    { name: 'alpha', source: 'declared' },
    { name: 'beta', source: 'both' },
    { name: 'gamma', source: 'disk' },
  ]);
});

test('0524: letterThreadOf — ветка, корень, threads, вне ящика', () => {
  const box = temp('pg-0524-letter-');
  assert.equal(letterThreadOf(path.join(box, 'threads', 'alpha', 'one.md'), box), 'alpha');
  assert.equal(letterThreadOf(path.join(box, 'one.md'), box), '');
  assert.equal(letterThreadOf(path.join(box, 'threads', 'one.md'), box), '');
  assert.equal(letterThreadOf(path.join(box, '..', 'outside.md'), box), '');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE CONTRACTS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE CONTRACTS TEST OK: ' + passed + '/' + passed);
