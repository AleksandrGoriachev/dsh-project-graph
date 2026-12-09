/**
 * 0595: раздел выпуска — hotfix таймкипера.
 * Версия берётся из имени файла и обязана совпасть с манифестом и первым
 * разделом RELEASES.md. Числа прошедших пар живут в разделах своих выпусков,
 * здесь — только ссылки; ожидание пары 1.0.99 — без чисел.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const NAME = /release-(\d+)-(\d+)-(\d+)\.test\.mjs$/u.exec(import.meta.filename);
const VERSION = NAME ? NAME.slice(1, 4).join('.') : '';
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
const install = fs.readFileSync(path.join(ROOT, 'docs', 'INSTALL-STORE.md'), 'utf8');
const headings = [...notes.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)]
  .map((match) => ({ version: match[1], at: match.index }));
const section = (() => {
  const at = headings.findIndex((row) => row.version === VERSION);
  if (at < 0) return '';
  return notes.slice(headings[at].at, headings[at + 1] ? headings[at + 1].at : notes.length);
})();
const PHRASES = [
  '0593',
  '0594',
  'простаивающую сессию',
  'устаревший',
  'timekeeper-target',
  'timekeeper-sent',
  'десяти минут',
];
const PAIR = 'Пара 1.0.99 + 2.8.18: проверка ожидается';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0595: версия манифеста и раздел выпуска сверху', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(headings[0].version, VERSION, 'текущий выпуск не первый раздел');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## 1.0.99'),
    'раздел выпуска не выше 1.0.99');
});

test('0595: hotfix-пункты 0593 и 0594 названы', () => {
  for (const phrase of PHRASES) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0595: ожидание пары 1.0.99 — без чисел', () => {
  assert.ok(section.includes(PAIR), 'нет маркера ожидания: ' + PAIR);
  const lines = section.split(/\r?\n/u);
  const at = lines.findIndex((line) => line.includes(PAIR));
  let item = lines[at];
  for (let index = at + 1; index < lines.length && /^\s+\S/u.test(lines[index]); index += 1) {
    item += '\n' + lines[index];
  }
  const clean = item
    .replace(/\d+\.\d+\.\d+/gu, '')
    .replace(/\d{2}\.\d{2}\.\d{4}/gu, '')
    .replace(/--\d+/gu, '');
  assert.equal(/\d/u.test(clean), false, 'в ожидании числа: ' + item);
  assert.equal(/pair-smoke/iu.test(item), false, 'в ожидании упомянут pair-smoke');
});

test('0595: включает всё из предыдущего выпуска', () => {
  assert.ok(section.includes('Включает всё из 1.0.99'), 'нет строки «Включает всё из 1.0.99»');
});

test('0595: README и INSTALL называют выпуск', () => {
  assert.ok(readme.includes(VERSION), 'README.md не называет ' + VERSION);
  assert.ok(install.includes(VERSION), 'docs/INSTALL-STORE.md не называет ' + VERSION);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE ' + VERSION + ' TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE ' + VERSION + ' TEST OK: ' + passed + '/' + passed);
