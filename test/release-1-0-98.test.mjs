/**
 * 0584: выпуск 1.0.98 и его раздел.
 * Литерал версии в проверке запрещён доктором (0416): выпуск назван в имени
 * файла, манифест обязан с ним совпасть; остальное берётся из файлов.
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
const PREVIOUS = headings[1] ? headings[1].version : '';
const section = (() => {
  const at = headings.findIndex((row) => row.version === VERSION);
  if (at < 0) return '';
  return notes.slice(headings[at].at, headings[at + 1] ? headings[at + 1].at : notes.length);
})();
const COMPOSITION_KEYS = ['0574', '0575', '0576', '0577', '0579', '0580', '0581', '0582', '0583'];
const PHRASES = [
  'закрывает входящее',
  'очередь',
  'agents-get',
  '--timeout',
  'timekeeper-uncovered',
  'Включает всё из 1.0.97',
];
const PAIR = 'Пара ' + VERSION + ' + 2.8.18: проверка ожидается';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0584: версия манифеста и раздел выпуска сверху', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(headings[0].version, VERSION, 'текущий выпуск не первый раздел');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## 1.0.97'),
    'новый раздел не выше предыдущего');
});

test('0584: состав 0574–0583 назван', () => {
  for (const key of COMPOSITION_KEYS) assert.ok(section.includes(key), 'в разделе нет ' + key);
});

test('0584: ключевые фразы раздела', () => {
  for (const phrase of PHRASES) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0584: пары названы, ожидание текущей — без чисел', () => {
  assert.ok(section.includes('Пара 1.0.97 + 2.8.18'), 'нет пары 1.0.97');
  assert.ok(section.includes('Пара 1.0.96 + 2.8.18'), 'нет пары 1.0.96');
  assert.ok(section.includes(PAIR), 'нет маркера ожидания: ' + PAIR);
  const lines = section.split(/\r?\n/u);
  const at = lines.findIndex((line) => line.includes(PAIR));
  let item = lines[at];
  for (let index = at + 1; index < lines.length && /^\s+\S/u.test(lines[index]); index += 1) {
    item += '\n' + lines[index];
  }
  assert.equal(/\d+\s*\/\s*\d+/u.test(item), false, 'в ожидании числа пары: ' + item);
  assert.equal(/pair-smoke/iu.test(item), false, 'в ожидании упомянут pair-smoke');
});

test('0584: README и INSTALL называют выпуск', () => {
  assert.ok(readme.includes(VERSION), 'README.md не называет ' + VERSION);
  assert.ok(install.includes(VERSION), 'docs/INSTALL-STORE.md не называет ' + VERSION);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE 1.0.98 TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE 1.0.98 TEST OK: ' + passed + '/' + passed);
