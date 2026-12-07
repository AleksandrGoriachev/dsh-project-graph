/**
 * 0573: пункт о спеке координатора в 1.0.97 и его место.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const VERSION = String(pkg.version || '').trim();
const headings = [...notes.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)].map((m) => ({ version: m[1], at: m.index }));
const at = headings.findIndex((row) => row.version === VERSION);
const section = at < 0 ? '' : notes.slice(headings[at].at, headings[at + 1] ? headings[at + 1].at : notes.length);
const previous = headings[at + 1]
  ? notes.slice(headings[at + 1].at, headings[at + 2] ? headings[at + 2].at : notes.length) : '';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0573: пункт о спеке координатора на месте', () => {
  assert.match(section, /Координатор при создании получает спеку с Definition of Done/u);
  const start = section.indexOf('Отчёт идёт тому, кому пишет роль');
  const point = section.indexOf('Координатор при создании получает спеку');
  const route = section.indexOf('Маршрут приёмщика');
  assert.ok(start >= 0 && point > start && route > point, 'порядок пунктов');
  for (const word of ['Definition of Done', 'не подтверждено', '[факт] / [вывод] / [догадка]', 'точечно']) {
    assert.ok(section.includes(word), 'нет слова: ' + word);
  }
});

test('0573: чисел пары в разделе нет', () => {
  assert.equal(/pair-smoke`?\s*\d+\s*\/\s*\d+/iu.test(section), false);
});

test('0573: в 1.0.96 пункта нет', () => {
  assert.equal(previous.includes('Координатор при создании получает спеку'), false);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE 1.0.97 COORDINATOR TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE 1.0.97 COORDINATOR TEST OK: ' + passed + '/' + passed);
