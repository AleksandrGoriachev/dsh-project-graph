/**
 * 0648: живая пара текущего выпуска проверена после перезапуска DSH — 8/8,
 * 77 из 77 на дереве тега, версии 2.8.19 / 2.8.19 / версия из имени файла,
 * 10.12.2026, хост 23:42:04, shadow 0 расхождений, ассет 945486, §9 F1–F6
 * allow, строка дайджеста с `--root`; ожидание снято, раздел 1.0.105 цел.
 * Версия — из имени файла: литерал версии в тесте запрещён release-doctor.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
/* Пришпилено к своему разделу: имя выпуска задано именем файла теста. */
const NAME = /(?:^|\/)release-(\d+)-(\d+)-(\d+)/u.exec(import.meta.filename);
const VERSION = NAME ? NAME.slice(1, 4).join('.') : '';
const headings = [...notes.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)].map((match) => ({ version: match[1], at: match.index }));
const AT = headings.findIndex((row) => row.version === VERSION);
const sectionAt = (index) => (index < 0 || !headings[index] ? ''
  : notes.slice(headings[index].at, headings[index + 1] ? headings[index + 1].at : notes.length));
const section = sectionAt(AT);
const PREVIOUS = AT < 0 || !headings[AT + 1] ? '' : headings[AT + 1].version;
const previousSection = sectionAt(AT + 1);
const lines = section.split(/\r?\n/u);
const PAIR_AT = lines.findIndex((row) => row.includes('Пара ' + VERSION + ' + 2.8.19 — проверена на живом хосте:**'));

let passed = 0;
const failures = [];
function test(name, body) { try { body(); passed += 1; } catch (error) { failures.push({ name, error }); } }

function itemAt(at) {
  let item = lines[at];
  for (let index = at + 1; index < lines.length && /^\s+\S/u.test(lines[index]); index += 1) item += '\n' + lines[index];
  return item;
}

test('0648: раздел текущего выпуска на месте, пара проверена, ожидания нет', () => {
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.105', 'предыдущий раздел не 1.0.105: ' + PREVIOUS);
  assert.ok(PAIR_AT >= 0, 'нет строки «Пара ' + VERSION + ' + 2.8.19 — проверена на живом хосте»');
  assert.equal(section.includes('проверка ожидается'), false, 'в разделе осталось «проверка ожидается»');
  assert.equal(section.includes('Пара ' + VERSION + ' + 2.8.18'), false, 'текущая пара всё ещё 2.8.18');
});

test('0648: числа 8/8 и 77 из 77 — на строках без pair-smoke/gate/shadow', () => {
  const numbered = lines.filter((row) => /8\s*\/\s*8|77 из 77/u.test(row));
  assert.ok(numbered.some((row) => /8\s*\/\s*8/u.test(row)), 'нет числа 8/8');
  assert.ok(numbered.some((row) => /77 из 77/u.test(row)), 'нет числа 77 из 77');
  for (const row of numbered) assert.equal(/pair-smoke|\bgate\b|shadow/iu.test(row), false, 'число на строке со словом: ' + row);
  const item = itemAt(PAIR_AT);
  const smoke = item.split(/\r?\n/u).find((row) => row.includes('pair-smoke'));
  assert.ok(smoke, 'нет пробы pair-smoke');
  assert.equal(/\d+\s*\/\s*\d+/u.test(smoke), false, 'число пары на строке pair-smoke: ' + smoke);
  const shadow = item.split(/\r?\n/u).find((row) => /shadow/iu.test(row));
  assert.ok(shadow, 'нет строки shadow');
  assert.equal(/\d/u.test(shadow), false, 'цифра на строке shadow: ' + shadow);
  assert.ok(item.includes('0 расхождений'), 'нет «0 расхождений»');
});

test('0648: тег, версии, дата, хост, ассет и §9 названы', () => {
  const item = itemAt(PAIR_AT);
  assert.ok(item.includes('v' + VERSION), 'нет дерева тега v' + VERSION);
  assert.ok(item.includes('версии 2.8.19 / 2.8.19 / ' + VERSION), 'нет строки версий 2.8.19 / 2.8.19 / ' + VERSION);
  assert.match(item, /10\.12\.2026/u, 'нет даты живой проверки');
  assert.match(item, /23:42:04/u, 'нет времени проверки на хосте');
  assert.ok(section.includes('ассета 945486'), 'нет пометки «ассета 945486»');
  assert.ok(section.includes('§9 F1–F6'), 'нет строки §9 F1–F6');
});

test('0648: строка дайджеста несёт полный путь с --root', () => {
  const at = lines.findIndex((row) => row.includes('Строка дайджеста проверена'));
  assert.ok(at >= 0, 'нет строки «Строка дайджеста проверена»');
  assert.ok(itemAt(at).includes('--root'), 'в строке дайджеста нет --root');
});

test('0648: раздел 1.0.105 цел', () => {
  assert.ok(previousSection.includes('Пара ' + PREVIOUS + ' + 2.8.19'), 'в разделе ' + PREVIOUS + ' нет пары 2.8.19');
  assert.ok(previousSection.includes('20:33:55'), 'в разделе ' + PREVIOUS + ' нет времени 20:33:55');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE PAIR LIVE ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE PAIR LIVE OK: ' + passed + '/' + passed);
