/**
 * 0556: маршрут приёмщика и ожидание пары в текущем выпуске.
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

test('0556: раздел текущего выпуска и предыдущая версия', () => {
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.ok(PREVIOUS, 'нет предыдущего раздела');
});

test('0556: маршрут приёмщика назван с причиной смены', () => {
  assert.ok(section.includes('deepseek-official/deepseek-flash'));
  assert.ok(section.includes('opencode/deepseek-v4.1-flash'));
  assert.ok(section.includes('05.12.2026'));
  assert.match(section, /не отвечал|упали без ответа/u);
});

test('0556: пара — факт с числами или ожидание без чисел', () => {
  const lines = section.split(/\r?\n/u);
  const fact = section.includes('`pair-smoke` 8/8')
    && section.includes('77/77')
    && section.includes('`v' + PREVIOUS + '`');
  const at = lines.findIndex((line) => line.includes('Пара ' + PREVIOUS + ' + 2.8.18')
    && line.includes('ожидается'));
  let marker = at >= 0;
  if (marker) {
    let item = lines[at];
    for (let index = at + 1; index < lines.length && /^\s+\S/u.test(lines[index]); index += 1) item += '\n' + lines[index];
    marker = !/\d/u.test(item.replace(/\d+\.\d+\.\d+/gu, '').replace(/\d{2}\.\d{2}\.\d{4}/gu, '').replace(/--\d+/gu, ''));
  }
  assert.ok(fact || marker, 'нет ни факта пары, ни ожидания без чисел');
  assert.equal(fact && section.includes('проверка ожидается'), false, 'факт и ожидание одновременно');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE JUDGE ROUTE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE JUDGE ROUTE TEST OK: ' + passed + '/' + passed);
