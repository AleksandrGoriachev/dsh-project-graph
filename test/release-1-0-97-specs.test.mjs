/**
 * 0570: дописанные пункты 1.0.97 и неизменность 1.0.96.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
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

test('0570: три новых пункта в текущем выпуске', () => {
  assert.ok(section);
  assert.match(section, /Спека узла доходит до агента[\s\S]*Definition of Done/u);
  assert.match(section, /Карточка палитры ставит исправную структуру[\s\S]*приёмщик заранее/u);
  assert.match(section, /Отчёт идёт тому, кому пишет роль[\s\S]*таймкипер и критик[\s\S]*координатору/iu);
});

test('0570: чисел пары в разделе нет', () => {
  assert.equal(/pair-smoke`?\s*\d+\s*\/\s*\d+/iu.test(section), false);
});

test('0570: предыдущий раздел не получил новых пунктов', () => {
  assert.ok(previous.includes('Пробуждение адресата'));
  assert.equal(previous.includes('Спека узла доходит до агента'), false);
  assert.equal(previous.includes('Карточка палитры ставит исправную структуру'), false);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE 1.0.97 SPECS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE 1.0.97 SPECS TEST OK: ' + passed + '/' + passed);
