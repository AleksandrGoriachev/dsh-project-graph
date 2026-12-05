/**
 * 0550: текущий выпуск заявляет проверенную пару, а не ожидание.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const VERSION = String(pkg.version || '').trim();
const headings = [...notes.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)].map((m) => ({ version: m[1], at: m.index }));
const PREVIOUS = headings[1] ? headings[1].version : '';
const section = (() => {
  const at = headings.findIndex((row) => row.version === VERSION);
  if (at < 0) return '';
  return notes.slice(headings[at].at, headings[at + 1] ? headings[at + 1].at : notes.length);
})();

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0550: раздел текущего выпуска существует', () => {
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.ok(PREVIOUS, 'нет предыдущего раздела');
});

test('0550: pair-smoke и gate заявлены числами', () => {
  assert.match(section, /pair-smoke`? 8\/8/u);
  assert.match(section, /77\/77/u);
  assert.ok(section.includes('`v' + PREVIOUS + '`'));
});

test('0550: ожидание больше не обещается', () => {
  assert.equal(section.includes('проверка ожидается'), false);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE PAIR LINE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE PAIR LINE TEST OK: ' + passed + '/' + passed);
