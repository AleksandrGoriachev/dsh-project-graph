/**
 * 0514/0515: выпуск — версия, release notes, установка.
 * Задание 0637: тест пришпилен к своему разделу 1.0.94 — версия берётся из
 * имени файла (литерал версии в тесте запрещён: release-doctor), а не из
 * package.json: когда сверху открылся следующий выпуск, «текущий раздел»
 * перестал быть 1.0.94, и привязка к нему краснела на пустом месте.
 * Смысл прежний: свой раздел на месте, выше 1.0.93, согласованная строка пары
 * записана честно — числа стоят на строке проверенного факта (`pair-smoke` 8/8,
 * gate 77/77, дерево тега v1.0.93), а маркер ожидания чисел не несёт.
 * Манифест, README и INSTALL проверяет тест текущего выпуска.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const releases = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
/* Пришпилено к своему разделу: имя выпуска задано именем файла теста. */
const NAME = /release-(\d+)-(\d+)-(\d+)\.test\.mjs$/u.exec(import.meta.filename);
const VERSION = NAME ? NAME.slice(1, 4).join('.') : '';
const PREVIOUS = '1.0.93';
const HEADINGS = [...releases.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)]
  .map((match) => ({ version: match[1], at: match.index }));
const AT = HEADINGS.findIndex((row) => row.version === VERSION);
const section = AT < 0 ? '' : releases.slice(HEADINGS[AT].at, HEADINGS[AT + 1] ? HEADINGS[AT + 1].at : releases.length);
const lines = section.split(/\r?\n/u);

function withoutFacts(text) {
  return text
    .replace(/\d+\.\d+\.\d+/gu, '')
    .replace(/\d{2}\.\d{2}\.\d{4}/gu, '')
    .replace(/--\d+/gu, '');
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0515: раздел 1.0.94 на месте', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(HEADINGS[AT].version, VERSION, 'заголовок раздела не ' + VERSION);
});

test('0515: раздел 1.0.94 выше 1.0.93', () => {
  const top = releases.indexOf('## ' + VERSION);
  const old = releases.indexOf('## ' + PREVIOUS);
  assert.ok(top >= 0, 'нет раздела своего выпуска 1.0.94');
  assert.ok(old >= 0, 'нет раздела предыдущего выпуска 1.0.93');
  assert.ok(top < old, 'раздел 1.0.94 должен быть выше 1.0.93');
  assert.equal(HEADINGS[AT + 1] ? HEADINGS[AT + 1].version : '', PREVIOUS,
    'следующий раздел не ' + PREVIOUS);
});

test('0515: строка пары 1.0.94 — факт с числами, ожидание без чисел', () => {
  const AGREED = 'Пара ' + PREVIOUS + ' + 2.8.18 проверена на живом хосте после перезапуска DSH:';
  const at = lines.findIndex((line) => line.includes(AGREED));
  assert.ok(at >= 0, 'нет согласованной строки пары: ' + AGREED);
  const fact = lines[at];
  assert.match(fact, /`pair-smoke`\s*8\s*\/\s*8/u, 'в строке пары нет pair-smoke 8/8');
  assert.match(fact, /gate записи\s*77\s*\/\s*77/u, 'в строке пары нет gate записи 77/77');
  assert.ok(fact.includes('`v' + PREVIOUS + '`'), 'в строке пары нет дерева тега v' + PREVIOUS);
  assert.match(fact, /shadow\s*—\s*0 расхождений/u, 'в строке пары нет shadow 0 расхождений');
  /*
   * Правило «без чисел» относится к ожиданию: маркер «проверка ожидается»
   * не несёт чисел пары. В разделе 1.0.94 пара записана проверенным фактом
   * (ожидания нет); если маркер когда-нибудь появится, он обязан быть без чисел.
   */
  for (const line of lines) {
    if (!line.includes('проверка ожидается')) continue;
    assert.equal(/\d/u.test(withoutFacts(line)), false, 'маркер ожидания не должен содержать чисел: ' + line);
  }
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE TEST OK: ' + passed + '/' + passed);
