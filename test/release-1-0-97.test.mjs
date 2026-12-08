/**
 * 0565: текущий выпуск 1.0.97 и его раздел.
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

test('0565: версия и раздел 1.0.97', () => {
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(headings[0].version, VERSION, 'текущий выпуск не первый раздел');
  assert.notEqual(PREVIOUS, VERSION);
});

test('0565: оба пункта названы', () => {
  assert.match(section, /Проверка структуры в панели/u);
  assert.match(section, /Планируемый узел не требует связи/u);
});

test('0565: ожидание пары без чисел', () => {
  assert.ok(section.includes('Пара 1.0.96 + 2.8.18'));
  assert.ok(section.includes('проверка ожидается'));
  assert.equal(/pair-smoke`?\s*\d+\s*\/\s*\d+/iu.test(section), false);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE 1.0.97 TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE 1.0.97 TEST OK: ' + passed + '/' + passed);
