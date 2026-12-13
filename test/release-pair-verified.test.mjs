/**
 * 0566: выпуск либо заявляет проверенную пару, либо честно ждёт без чисел.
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

test('0566: раздел текущего выпуска существует', () => {
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.ok(PREVIOUS, 'нет предыдущего раздела');
});

test('0566: факт с числами или ожидание без чисел', () => {
  const lines = section.split(/\r?\n/u);
  const factLine = lines.find((line) => line.includes('pair-smoke')
    && /pair-smoke`?\s*\d+\s*\/\s*\d+/iu.test(line)
    && line.includes('v' + PREVIOUS));
  const fact = Boolean(factLine)
    && /gate записи\s+\d+\s*\/\s*\d+/u.test(section)
    && section.includes('2.8.18')
    && section.includes('`v' + PREVIOUS + '`');
  if (fact) {
    assert.equal(section.includes('проверка ожидается'), false, 'факт и ожидание одновременно');
    return;
  }
  const marker = 'Пара ' + PREVIOUS + ' + 2.8.18';
  const at = lines.findIndex((line) => line.includes(marker) && line.includes('ожидается'));
  assert.ok(at >= 0, 'нет ни факта пары с числами, ни маркера ожидания');
  let item = lines[at];
  for (let index = at + 1; index < lines.length && /^\s+\S/u.test(lines[index]); index += 1) item += '\n' + lines[index];
  assert.match(item, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании нет даты запроса');
  const clean = item.replace(/\d+\.\d+\.\d+/gu, '').replace(/\d{2}\.\d{2}\.\d{4}/gu, '').replace(/--\d+/gu, '');
  assert.equal(/\d/u.test(clean), false, 'маркер ожидания не должен содержать чисел: ' + item);
});

test('0566: версия пары названа', () => {
  assert.ok(section.includes('2.8.18'));
  assert.ok(section.includes(PREVIOUS));
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE PAIR VERIFIED TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE PAIR VERIFIED TEST OK: ' + passed + '/' + passed);
