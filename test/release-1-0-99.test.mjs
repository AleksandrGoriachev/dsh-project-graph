/**
 * 0592: текущий выпуск из имени файла и его раздел.
 * Тест текущего выпуска: версия берётся из имени файла и обязана совпасть с
 * манифестом и первым разделом RELEASES.md. Числа прошедших пар живут в
 * разделах своих выпусков, здесь — только ссылки.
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
const COMPOSITION_KEYS = ['0586', '0587', '0588', '0589', '0590'];
const PHRASES = ['палитра', 'несколько моделей', 'распил', '240 из 246', 'Добавить модель'];
const PAIR = 'Пара ' + VERSION + ' + 2.8.18: проверка ожидается';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0592: версия манифеста и раздел выпуска сверху', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(headings[0].version, VERSION, 'текущий выпуск не первый раздел');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## 1.0.98'),
    'раздел выпуска не выше 1.0.98');
});

test('0592: состав 0586–0590 назван', () => {
  for (const key of COMPOSITION_KEYS) assert.ok(section.includes(key), 'в разделе нет ' + key);
});

test('0592: ключевые фразы раздела', () => {
  for (const phrase of PHRASES) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0592: прошедшие пары — ссылками, ожидание без чисел', () => {
  assert.ok(section.includes('Пара 1.0.98 + 2.8.18'), 'нет ссылки на пару 1.0.98');
  assert.ok(section.includes('числа — в разделе 1.0.98'), 'нет ссылки на числа 1.0.98');
  assert.ok(section.includes('числа — в разделах 1.0.97 и 1.0.96'), 'нет ссылок на 1.0.97 и 1.0.96');
  assert.equal(/pair-smoke`?\s*\d+\s*\/\s*\d+/iu.test(section), false,
    'числа пары заявлены в разделе текущего выпуска');
  assert.equal(/gate записи\s+\d+\s*\/\s*\d+/u.test(section), false,
    'числа gate записи заявлены в разделе текущего выпуска');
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

test('0592: включает всё из предыдущего выпуска', () => {
  assert.ok(section.includes('Включает всё из 1.0.98'), 'нет строки «Включает всё из 1.0.98»');
});

test('0592: README и INSTALL называют выпуск', () => {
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
