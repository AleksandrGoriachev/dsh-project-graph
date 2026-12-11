/**
 * 0630/0634/0636: раздел 1.0.103 пришпилен заданием 0636, когда сверху открылся
 * следующий выпуск — распил API-модуля, зелёный api.test, валидатор монитора,
 * модель попытки и детерминизм писем; живая пара 1.0.103 (движок 2.8.19) и
 * числа пары предыдущего (2.8.18). Версия — из имени файла; тест не
 * сравнивается с package.json — манифест и текущий раздел проверяет тест
 * текущего выпуска. Числа пары разнесены мягкими переносами: строки pair-smoke
 * и shadow остаются без чисел.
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
const AT = headings.findIndex((row) => row.version === VERSION);
const section = AT < 0 ? '' : notes.slice(headings[AT].at, headings[AT + 1] ? headings[AT + 1].at : notes.length);
const PREVIOUS = AT < 0 || !headings[AT + 1] ? '' : headings[AT + 1].version;
const pair = (version) => 'Пара ' + version + ' + 2.8.18';
const CURRENT_PAIR = 'Пара ' + VERSION + ' + 2.8.19';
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

test('0630: версия из имени файла, раздел на месте и выше 1.0.102', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.102', 'предыдущий раздел не 1.0.102: ' + PREVIOUS);
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('0630: распил API-модуля назван — 857 строк, 16 модулей', () => {
  const phrases = ['0602', '7981', '857', '16 модулей', 'lib/api/'];
  for (const phrase of phrases) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0630: api.test — все 246 проверок и задания 0619/0620/0621/0627/0628', () => {
  const phrases = ['246', 'api.test', '0619', '0620', '0621', '0627', '0628', 'box.path', 'Ed25519', 'бюджета'];
  for (const phrase of phrases) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0630: валидатор монитора 0609 и мост apiDeps 0618', () => {
  const phrases = ['0609', 'timekeeper-uncovered', 'по структуре', 'uncovered', '0618', 'apiDeps', 'отказом'];
  for (const phrase of phrases) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0630: 0622/0623 — модель попытки; 0625/0629 — детерминизм писем и квитанций', () => {
  const phrases = ['0622', '0623', 'attemptModelSource', 'attemptModelReason', 'фикстуры',
    '0625', '0629', 'ownFolderAnswer', 'ownReceipts', 'имени письма'];
  for (const phrase of phrases) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0630: пара предыдущего выпуска проверена — 8/8 и 77 из 77', () => {
  const verified = lines.find((line) => line.includes(pair(PREVIOUS) + ' — проверена на живом хосте:**'));
  assert.ok(verified, 'нет строки «' + pair(PREVIOUS) + ' — проверена на живом хосте»');
  assert.match(section, /8\s*\/\s*8/u, 'нет числа 8/8');
  assert.match(section, /77 из 77/u, 'нет числа 77 из 77');
  assert.ok(section.includes('v' + PREVIOUS), 'нет дерева тега v' + PREVIOUS);
  assert.match(section, /10\.12\.2026/u, 'нет даты живой проверки');
  const smoke = lines.find((line) => line.includes('pair-smoke'));
  assert.ok(smoke, 'нет пробы pair-smoke');
  assert.equal(/\d+\s*\/\s*\d+/u.test(smoke), false, 'число пары на строке pair-smoke: ' + smoke);
  const shadow = lines.find((line) => /shadow/iu.test(line));
  assert.ok(shadow, 'нет строки shadow');
  assert.equal(/\d/u.test(withoutFacts(shadow)), false, 'число на строке shadow: ' + shadow);
});

test('0634: пара текущего выпуска проверена — 2.8.19, 8/8 и 77 из 77', () => {
  const verified = lines.find((line) => line.includes(CURRENT_PAIR + ' — проверена на живом хосте:**'));
  assert.ok(verified, 'нет строки «' + CURRENT_PAIR + ' — проверена на живом хосте»');
  assert.equal(section.includes('Пара ' + VERSION + ' + 2.8.18'), false, 'текущая пара всё ещё 2.8.18');
  assert.equal(section.includes('проверка ожидается'), false, 'в разделе осталось «проверка ожидается»');
  assert.ok(section.includes('v' + VERSION), 'нет дерева тега v' + VERSION);
  assert.match(section, /10\.12\.2026/u, 'нет даты живой проверки');
  const numbered = lines.filter((line) => /8\s*\/\s*8|77 из 77/u.test(line));
  assert.ok(numbered.some((line) => /8\s*\/\s*8/u.test(line)), 'нет числа 8/8');
  assert.ok(numbered.some((line) => /77 из 77/u.test(line)), 'нет числа 77 из 77');
  for (const line of numbered) {
    assert.equal(/pair-smoke|\bgate\b|shadow/iu.test(line), false, 'число на строке со словом: ' + line);
  }
  const smoke = lines.find((line) => line.includes('pair-smoke'));
  assert.ok(smoke, 'нет пробы pair-smoke');
  assert.equal(/\d+\s*\/\s*\d+/u.test(smoke), false, 'число пары на строке pair-smoke: ' + smoke);
  const shadow = lines.find((line) => /shadow/iu.test(line));
  assert.ok(shadow, 'нет строки shadow');
  assert.equal(/\d/u.test(withoutFacts(shadow)), false, 'число на строке shadow: ' + shadow);
});

test('0630: пара 1.0.100 не проводилась, без чисел', () => {
  const at = lines.findIndex((line) => line.includes(pair('1.0.100')) && line.includes('не проводилась'));
  assert.ok(at >= 0, 'нет строки «' + pair('1.0.100') + ' — не проводилась»');
  const item = paragraphAt(at);
  assert.equal(/\d/u.test(withoutFacts(item)), false, 'в строке непроведённой пары числа: ' + item);
  assert.equal(/pair-smoke/iu.test(item), false, 'у непроведённой пары упомянут pair-smoke');
});

test('0630: включает всё из 1.0.102 и исторический долг', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS), 'нет строки «Включает всё из ' + PREVIOUS + '»');
  const at = section.indexOf('Исторический долг');
  assert.ok(at >= 0, 'нет «Исторического долга»');
  assert.match(section.slice(at), /0467/u, 'в долге нет строки про 0467');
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
