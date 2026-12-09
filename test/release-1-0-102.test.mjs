/**
 * 0601: раздел текущего выпуска — пробуждение спящей сессии и запись гейта (0600)
 * плюс числа живой пары предыдущего выпуска. Версия берётся из имени файла и
 * сверяется с package.json — тест не закрепляет выпуск литералом.
 * Числа пары предыдущего выпуска разнесены мягкими переносами, чтобы строки
 * pair-smoke и shadow остались без чисел; пара до предыдущей — «не проводилась».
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
const AT = headings.findIndex((row) => row.version === VERSION);
const section = AT < 0 ? '' : notes.slice(headings[AT].at, headings[AT + 1] ? headings[AT + 1].at : notes.length);
const PREVIOUS = AT < 0 || !headings[AT + 1] ? '' : headings[AT + 1].version;
const BASE = AT < 0 || !headings[AT + 2] ? '' : headings[AT + 2].version;
const pair = (version) => 'Пара ' + version + ' + 2.8.18';
const EXPECTED = pair(VERSION) + ': проверка ожидается';
const lines = section.split(/\r?\n/u);

function paragraphAt(at) {
  let item = lines[at];
  for (let index = at + 1; index < lines.length && /^\s+\S/u.test(lines[index]); index += 1) {
    item += '\n' + lines[index];
  }
  return item;
}

function withoutFacts(text) {
  return text.replace(/\d+\.\d+\.\d+/gu, '').replace(/\d{2}\.\d{2}\.\d{4}/gu, '').replace(/--\d+/gu, '');
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0601: версия из имени файла = package.json, раздел первый', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(headings[0].version, VERSION, 'текущий выпуск не первый раздел');
  assert.equal(PREVIOUS, '1.0.101', 'предыдущий раздел не 1.0.101: ' + PREVIOUS);
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('0601: 0600 назван — пробуждение спящей сессии и запись гейта', () => {
  const phrases = ['0600', 'пробужден', 'спящую', 'resume', 'skip:all-archived', 'ack', 'идемпотент',
    'gateSide', 'gateSideLabel', 'gateState', 'gateReason', 'gateReceipt', 'Rev N < M'];
  for (const phrase of phrases) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0601: пара предыдущего выпуска проверена — 8/8 и 77 из 77', () => {
  const verified = lines.find((line) => line.includes(pair(PREVIOUS) + ' — проверена на живом хосте:**'));
  assert.ok(verified, 'нет строки «' + pair(PREVIOUS) + ' — проверена на живом хосте»');
  assert.match(section, /8\s*\/\s*8/u, 'нет числа 8/8');
  assert.match(section, /77 из 77/u, 'нет числа 77 из 77');
  assert.ok(section.includes('v' + PREVIOUS), 'нет дерева тега v' + PREVIOUS);
  assert.match(section, /09\.12\.2026/u, 'нет даты живой проверки');
  const smoke = lines.find((line) => line.includes('pair-smoke'));
  assert.ok(smoke, 'нет пробы pair-smoke');
  assert.equal(/\d+\s*\/\s*\d+/u.test(smoke), false, 'число пары на строке pair-smoke: ' + smoke);
  const shadow = lines.find((line) => /shadow/iu.test(line));
  assert.ok(shadow, 'нет строки shadow');
  assert.equal(/\d/u.test(withoutFacts(shadow)), false, 'число на строке shadow: ' + shadow);
});

test('0601: пара текущего выпуска ожидается без чисел', () => {
  const at = lines.findIndex((line) => line.includes(EXPECTED));
  assert.ok(at >= 0, 'нет маркера ожидания: ' + EXPECTED);
  const item = paragraphAt(at);
  assert.match(item, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании нет даты запроса');
  assert.equal(/\d/u.test(withoutFacts(item)), false, 'в ожидании числа: ' + item);
  assert.equal(/pair-smoke/iu.test(item), false, 'в ожидании упомянут pair-smoke');
});

test('0601: пара 1.0.100 не проводилась, без чисел', () => {
  assert.equal(BASE, '1.0.100', 'раздел пары 1.0.100 не найден: ' + BASE);
  const at = lines.findIndex((line) => line.includes(pair(BASE)) && line.includes('не проводилась'));
  assert.ok(at >= 0, 'нет строки «' + pair(BASE) + ' — не проводилась»');
  const item = paragraphAt(at);
  assert.equal(/\d/u.test(withoutFacts(item)), false, 'в строке непроведённой пары числа: ' + item);
  assert.equal(/pair-smoke/iu.test(item), false, 'у непроведённой пары упомянут pair-smoke');
});

test('0601: включает всё из 1.0.101 и исторический долг', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS), 'нет строки «Включает всё из ' + PREVIOUS + '»');
  const at = section.indexOf('Исторический долг');
  assert.ok(at >= 0, 'нет «Исторического долга»');
  assert.match(section.slice(at), /0467/u, 'в долге нет строки про 0467');
});

test('0601: README и INSTALL называют выпуск и тарбол', () => {
  const tarball = 'dsh-project-graph-' + VERSION + '.tgz';
  assert.ok(readme.includes(VERSION), 'README.md не называет ' + VERSION);
  assert.ok(install.includes(VERSION), 'docs/INSTALL-STORE.md не называет ' + VERSION);
  assert.ok(readme.includes('releases/download/v' + VERSION + '/' + tarball), 'README.md не ссылается на тарбол');
  assert.ok(install.includes('releases/download/v' + VERSION + '/' + tarball), 'INSTALL-STORE не ссылается на тарбол');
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
