/**
 * 0544: исключение exchange-watch снято, allowlist не пуст.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const allow = JSON.parse(fs.readFileSync(path.join(ROOT, 'docs', 'size-guard.allowlist.json'), 'utf8'));
const WATCH = 'lib/exchange-watch.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0544: exchange-watch вне allowedFiles и entries', () => {
  assert.equal((allow.allowedFiles || []).includes(WATCH), false);
  assert.equal((allow.entries || []).some((row) => row && row.file === WATCH), false);
});

test('0544: фактическая длина watch не больше 1000', () => {
  const lines = fs.readFileSync(path.join(ROOT, WATCH), 'utf8').replace(/\n$/u, '').split('\n').length;
  assert.ok(lines <= 1000, WATCH + ': ' + lines);
});

test('0544: allowlist не пуст и все файлы существуют', () => {
  assert.ok(Array.isArray(allow.allowedFiles) && allow.allowedFiles.length > 0);
  for (const relative of allow.allowedFiles) {
    assert.ok(fs.existsSync(path.join(ROOT, relative)), 'нет файла: ' + relative);
  }
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('SIZE GUARD SCOPE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('SIZE GUARD SCOPE TEST OK: ' + passed + '/' + passed);
