/**
 * 0526: числа и список модулей в release notes совпадают с кодом.
 * Число строк не хардкодится: оно берётся из lib/exchange-watch.js.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const watchText = fs.readFileSync(path.join(ROOT, 'lib', 'exchange-watch.js'), 'utf8');
/* Историческая проверка 0526: числа 0526 живут в разделе 1.0.97. */
const RELEASE = '1.0.97';
const LINES = watchText.replace(/\n$/u, '').split('\n').length;
const MODULES = [
  'exchange-log', 'exchange-presence', 'exchange-seen-file', 'exchange-pending',
  'exchange-journal', 'exchange-telemetry', 'exchange-boxes', 'exchange-boxes-pass',
  'exchange-folders', 'exchange-contracts',
];

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

function sectionOf(version) {
  const heading = '## ' + version;
  const start = notes.indexOf(heading);
  if (start < 0) return '';
  const end = notes.indexOf('\n## ', start + heading.length);
  return notes.slice(start, end < 0 ? notes.length : end);
}

test('0526: раздел 1.0.97 существует', () => {
  assert.ok(sectionOf(RELEASE), 'нет раздела ## ' + RELEASE);
});

test('0526: число строк в notes равно фактическому', () => {
  const section = sectionOf(RELEASE);
  assert.ok(section.includes(String(LINES)), 'в разделе нет ' + LINES + ' строк');
  assert.equal(section.includes('5278'), false, 'осталось устаревшее 5278');
});

test('0526: все десять модулей существуют и названы', () => {
  const section = sectionOf(RELEASE);
  for (const name of MODULES) {
    assert.ok(fs.existsSync(path.join(ROOT, 'lib', name + '.js')), 'нет lib/' + name + '.js');
    assert.ok(section.includes(name), 'модуль не назван: ' + name);
  }
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE NOTES ACCURACY TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE NOTES ACCURACY TEST OK: ' + passed + '/' + passed);
