/**
 * 0599: раздел текущего выпуска — ночные прогоны и плоская спека активации.
 * Версия берётся из имени файла: тест не закрепляет выпуск литералом.
 * Предыдущий выпуск — второй раздел RELEASES.md; его имя проверено явно,
 * чтобы порядок «выше предыдущего» не выполнялся случайно.
 * Числа прошедшей пары — только у 1.0.99 (8/8); ожидание предыдущей пары — без чисел.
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
const sectionOf = (version) => {
  const at = headings.findIndex((row) => row.version === version);
  if (at < 0) return '';
  return notes.slice(headings[at].at, headings[at + 1] ? headings[at + 1].at : notes.length);
};
const section = sectionOf(VERSION);
const PREVIOUS = headings[1] ? headings[1].version : '';
const pair = (version) => 'Пара ' + version + ' + 2.8.18';
const DEBT_IDS = ['0001', '0002', '0003', '0004', '0009', '0058', '0332', '0333', '0334'];

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0599: версия из имени файла = package.json, раздел выше 1.0.100', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(headings[0].version, VERSION, 'текущий выпуск не первый раздел');
  assert.equal(PREVIOUS, '1.0.100', 'предыдущий раздел не 1.0.100');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS),
    'раздел выпуска не выше 1.0.100');
});

test('0599: 0597 и плоская спека названы', () => {
  const phrases = ['0597', 'плоско', 'вложенная форма ловится', 'scheduler-activation-spec', "reading 'some'"];
  for (const phrase of phrases) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0599: наследие тестов на плоских полях', () => {
  assert.ok(section.includes('0598'), 'нет ссылки на 0598');
  assert.ok(section.includes('40/40'), 'нет 40/40 у schedule');
  assert.ok(section.includes('3/3'), 'нет 3/3 у scheduler-parent-spec');
  assert.ok(section.includes('отсутствие'), 'нет строки про отсутствие поля request');
});

test('0599: пара 1.0.99 проверена — 8/8 и gate 77/77', () => {
  const line = section.split(/\r?\n/u).find((row) => row.includes(pair('1.0.99')));
  assert.ok(line, 'нет строки пары 1.0.99: ' + pair('1.0.99'));
  assert.ok(line.includes('проверена'), 'пара 1.0.99 не названа проверенной: ' + line);
  assert.match(section, /pair-smoke/u, 'нет пробы pair-smoke');
  assert.match(section, /8\s*\/\s*8/u, 'нет числа 8/8');
  assert.match(section, /gate 77\/77/u, 'нет gate 77/77');
  assert.match(section, /v1\.0\.99/u, 'нет дерева тега v1.0.99');
  assert.match(section, /shadow\s+0/u, 'нет shadow 0');
  assert.match(section, /09\.12\.2026/u, 'нет даты проверки');
});

test('0599: пара 1.0.100 — ожидание без чисел', () => {
  const marker = pair(PREVIOUS);
  const lines = section.split(/\r?\n/u);
  const at = lines.findIndex((line) => line.includes(marker) && line.includes('ожидается'));
  assert.ok(at >= 0, 'нет маркера ожидания: ' + marker);
  let item = lines[at];
  for (let index = at + 1; index < lines.length && /^\s+\S/u.test(lines[index]); index += 1) {
    item += '\n' + lines[index];
  }
  assert.match(item, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании нет даты запроса');
  const clean = item
    .replace(/\d+\.\d+\.\d+/gu, '')
    .replace(/\d{2}\.\d{2}\.\d{4}/gu, '')
    .replace(/--\d+/gu, '');
  assert.equal(/\d/u.test(clean), false, 'в ожидании числа: ' + item);
  assert.equal(/pair-smoke/iu.test(item), false, 'в ожидании упомянут pair-smoke');
});

test('0599: включает всё из 1.0.100 и исторический долг', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS),
    'нет строки «Включает всё из ' + PREVIOUS + '»');
  const at = section.indexOf('Исторический долг');
  assert.ok(at >= 0, 'нет «Исторического долга»');
  const debt = section.slice(at);
  for (const id of DEBT_IDS) {
    assert.match(debt, new RegExp('(?:^|[^0-9])' + id + '(?:[^0-9]|$)', 'u'), 'в долге нет ' + id);
  }
  assert.match(debt, /0467/u, 'в долге нет строки про 0467');
});

test('0599: README и INSTALL называют выпуск и тарбол', () => {
  const tarball = 'dsh-project-graph-' + VERSION + '.tgz';
  assert.ok(readme.includes(VERSION), 'README.md не называет ' + VERSION);
  assert.ok(install.includes(VERSION), 'docs/INSTALL-STORE.md не называет ' + VERSION);
  assert.ok(readme.includes(tarball), 'README.md не ссылается на ' + tarball);
  assert.ok(install.includes(tarball), 'docs/INSTALL-STORE.md не ссылается на ' + tarball);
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
