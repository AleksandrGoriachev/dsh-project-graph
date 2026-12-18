/**
 * 0592/0595: раздел выпуска 1.0.99 — пришпилен к своему выпуску.
 * Версия из имени файла служит только поиском раздела: манифест живёт дальше,
 * а раздел 1.0.99 остаётся историей. Равенство манифесту и первому разделу не
 * проверяется, package.json/README/INSTALL здесь не читаются: инвариант «README
 * и INSTALL называют текущий выпуск» держит тест текущего выпуска
 * (test/release-1-0-100.test.mjs), поэтому подъём одного манифеста этот
 * пришпиленный тест краснить не должен.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const NAME = /release-(\d+)-(\d+)-(\d+)\.test\.mjs$/u.exec(import.meta.filename);
const VERSION = NAME ? NAME.slice(1, 4).join('.') : '';
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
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

test('0592: раздел 1.0.99 на месте и выше 1.0.98', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## 1.0.98'),
    'раздел 1.0.99 не выше 1.0.98');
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
    'числа пары заявлены в разделе 1.0.99');
  assert.equal(/gate записи\s+\d+\s*\/\s*\d+/u.test(section), false,
    'числа gate записи заявлены в разделе 1.0.99');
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

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE ' + VERSION + ' TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE ' + VERSION + ' TEST OK: ' + passed + '/' + passed);
