/**
 * 0634: живая пара 1.0.103 — движок 2.8.19, 8/8, 77 из 77 на дереве тега,
 * версии 2.8.19 / 2.8.19 / 1.0.103, shadow 0 расхождений; пара предыдущего
 * раздела 1.0.102 осталась 2.8.18; «проверка ожидается» в 1.0.103 нет.
 * Задание 0637: тест пришпилен к разделу 1.0.103 — версия берётся из имени
 * файла (литерал версии в тесте запрещён: release-doctor), а не из package.json:
 * когда сверху открылся 1.0.104, привязка к «текущему выпуску» краснела.
 * Предыдущий раздел по-прежнему 1.0.102.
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

let passed = 0;
const failures = [];
function test(name, body) { try { body(); passed += 1; } catch (error) { failures.push({ name, error }); } }

test('0634: раздел 1.0.103 на месте, пара названа как 2.8.19 и проверена', () => {
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.102', 'предыдущий раздел не 1.0.102: ' + PREVIOUS);
  const line = lines.find((row) => row.includes('Пара ' + VERSION + ' + ' + '2.8.19' + ' — проверена на живом хосте:**'));
  assert.ok(line, 'нет строки «Пара ' + VERSION + ' + ' + '2.8.19' + ' — проверена на живом хосте»');
  assert.equal(section.includes('Пара ' + VERSION + ' + 2.8.18'), false, 'текущая пара всё ещё 2.8.18');
  assert.equal(section.includes('проверка ожидается'), false, 'в текущем разделе осталось «проверка ожидается»');
});

test('0634: числа 8/8 и 77 из 77 — на строках без pair-smoke/gate/shadow', () => {
  const numbered = lines.filter((row) => /8\s*\/\s*8|77 из 77/u.test(row));
  assert.ok(numbered.some((row) => /8\s*\/\s*8/u.test(row)), 'нет числа 8/8');
  assert.ok(numbered.some((row) => /77 из 77/u.test(row)), 'нет числа 77 из 77');
  for (const row of numbered) {
    assert.equal(/pair-smoke|\bgate\b|shadow/iu.test(row), false, 'число на строке со словом: ' + row);
  }
  const smoke = lines.find((row) => row.includes('pair-smoke'));
  assert.ok(smoke, 'нет пробы pair-smoke');
  assert.equal(/\d+\s*\/\s*\d+/u.test(smoke), false, 'число пары на строке pair-smoke: ' + smoke);
});

test('0634: тег, версии, дата и shadow названы', () => {
  assert.ok(section.includes('v' + VERSION), 'нет дерева тега v' + VERSION);
  assert.ok(section.includes('версии 2.8.19 / 2.8.19 / ' + VERSION), 'нет строки версий 2.8.19 / 2.8.19 / ' + VERSION);
  assert.match(section, /10\.12\.2026/u, 'нет даты живой проверки');
  assert.ok(section.includes('shadow'), 'нет слова shadow');
  assert.ok(section.includes('0 расхождений'), 'нет «0 расхождений»');
});

test('0634: пара предыдущего раздела осталась 2.8.18', () => {
  assert.equal(PREVIOUS, '1.0.102', 'предыдущий раздел не 1.0.102: ' + PREVIOUS);
  assert.ok(previousSection.includes('Пара ' + PREVIOUS + ' + 2.8.18'), 'в разделе ' + PREVIOUS + ' нет пары 2.8.18');
  assert.equal(notes.includes(PREVIOUS + ' + 2.8.19'), false, 'пара ' + PREVIOUS + ' переписана на 2.8.19');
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
