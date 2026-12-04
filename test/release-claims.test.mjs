/**
 * 0517: 0502 принадлежит предыдущему выпуску (пересборка), а не текущему.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const VERSION = String(pkg.version || '').trim();
const HEADINGS = [...notes.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)]
  .map((match) => ({ version: match[1], at: match.index }));
const PREVIOUS = HEADINGS[1] ? HEADINGS[1].version : '';

function section(version) {
  const index = HEADINGS.findIndex((row) => row.version === version);
  if (index < 0) return '';
  const start = HEADINGS[index].at;
  const end = HEADINGS[index + 1] ? HEADINGS[index + 1].at : notes.length;
  return notes.slice(start, end);
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0517: текущий выпуск не присваивает 0502', () => {
  assert.equal(HEADINGS[0].version, VERSION);
  assert.doesNotMatch(section(VERSION), /0502/u);
});

test('0517: предыдущий выпуск называет пересборку с 0498/0502', () => {
  assert.ok(PREVIOUS, 'нет предыдущего раздела');
  const body = section(PREVIOUS);
  assert.match(body, /Пересборка выпуска/u);
  assert.match(body, /0498/u);
  assert.match(body, /0502/u);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE CLAIMS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE CLAIMS TEST OK: ' + passed + '/' + passed);
