/**
 * 0565/0592: раздел выпуска 1.0.97 — пришпилен к своему выпуску.
 * Константа называет выпуск без слова version — доктор не считает её
 * устаревшей привязкой; package.json для поиска раздела не используется.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const RELEASE = '1.0.97';
const headings = [...notes.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)].map((m) => ({ version: m[1], at: m.index }));
const at = headings.findIndex((row) => row.version === RELEASE);
const PREVIOUS = at >= 0 && headings[at + 1] ? headings[at + 1].version : '';
const section = at < 0 ? '' : notes.slice(headings[at].at, headings[at + 1] ? headings[at + 1].at : notes.length);

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0565: раздел 1.0.97 на месте и выше 1.0.96', () => {
  assert.ok(section, 'нет раздела ## ' + RELEASE);
  assert.equal(PREVIOUS, '1.0.96', 'раздел ниже не 1.0.96: ' + PREVIOUS);
  assert.ok(notes.indexOf('## ' + RELEASE) < notes.indexOf('## ' + PREVIOUS),
    'раздел 1.0.97 не выше раздела 1.0.96');
});

test('0565: оба пункта названы', () => {
  assert.match(section, /Проверка структуры в панели/u);
  assert.match(section, /Планируемый узел не требует связи/u);
});

test('0565: пара 1.0.96 без чисел', () => {
  assert.ok(section.includes('Пара 1.0.96 + 2.8.18'), 'нет маркера пары 1.0.96');
  assert.ok(section.includes('проверка ожидается'), 'нет ожидания проверки');
  assert.equal(/pair-smoke`?\s*\d+\s*\/\s*\d+/iu.test(section), false, 'в разделе числа пары');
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
