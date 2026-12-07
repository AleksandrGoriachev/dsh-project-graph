/**
 * 0545: структура текущего раздела — дефекты до долга, побайтовый перенос.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const VERSION = String(pkg.version || '').trim();
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const start = notes.indexOf('## ' + VERSION);
const next = notes.indexOf('\n## ', start + 1);
const section = start < 0 ? '' : notes.slice(start, next < 0 ? notes.length : next);
const debtAt = section.indexOf('### Исторический долг');
const beforeDebt = debtAt < 0 ? section : section.slice(0, debtAt);
const afterDebt = debtAt < 0 ? '' : section.slice(debtAt);
const MARKERS = ['loadSeen', 'exchange-lifecycle', '0210'];

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0545: раздел версии и Исторический долг существуют', () => {
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.ok(debtAt >= 0, 'нет ### Исторический долг');
});

test('0545: три маркера дефектов стоят до долга, не в долге', () => {
  for (const marker of MARKERS) {
    assert.ok(beforeDebt.includes(marker), 'до долга нет ' + marker);
    assert.equal(afterDebt.includes(marker), false, 'в долге остался ' + marker);
  }
});

test('0545: эквивалентность подтверждена нормализованным диффом', () => {
  assert.match(section, /нормализованным диффом/u);
  assert.equal(section.includes('побайтово'), false);
});

test('0545: 0502 не присвоен текущему выпуску', () => {
  assert.equal(section.includes('0502'), false);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE NOTES STRUCTURE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE NOTES STRUCTURE TEST OK: ' + passed + '/' + passed);
