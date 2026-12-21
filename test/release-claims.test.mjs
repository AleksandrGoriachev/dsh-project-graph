/**
 * 0517: 0502 принадлежит предыдущему выпуску (пересборка), а не текущему.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
/* Историческая проверка 0517: 0502 принадлежит 1.0.96, а не 1.0.97. */
const RELEASE = '1.0.97';
const PREVIOUS = '1.0.96';
const HEADINGS = [...notes.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)]
  .map((match) => ({ version: match[1], at: match.index }));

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

test('0517: 1.0.97 не присваивает 0502', () => {
  assert.ok(section(RELEASE), 'нет раздела ## ' + RELEASE);
  assert.doesNotMatch(section(RELEASE), /0502/u);
});

test('0517: 1.0.96 называет пересборку с 0498/0502', () => {
  const body = section(PREVIOUS);
  assert.ok(body, 'нет раздела ## ' + PREVIOUS);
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
