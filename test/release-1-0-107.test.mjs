/**
 * 0653: раздел текущего выпуска — панель обновляется, критик видит свежий
 * обмен. Тест пришпилен к выпуску: версия — из имени файла, литерала версии
 * нет (release-doctor). Проверяет: манифест и первый раздел notes называют
 * выпуск, раздел выше предыдущего; 0649/0650/0651/0652, `Session` и
 * `ackByAddressee` названы; пара 1.0.106 проверена на живом хосте (8/8,
 * 77 из 77, хост 23:42:04, shadow без цифр, «0 расхождений»); пара
 * 1.0.106 + 2.8.18 отдельной проверки не ожидает; пара текущего выпуска ждёт
 * без чисел; «Включает всё из 1.0.106» и исторический долг; README и INSTALL
 * называют выпуск и тарбол.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const NAME = /(?:^|\/)release-(\d+)-(\d+)-(\d+)/u.exec(import.meta.filename);
const VERSION = NAME ? NAME.slice(1, 4).join('.') : '';
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const headings = [...notes.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)]
  .map((match) => ({ version: match[1], at: match.index }));
const AT = headings.findIndex((row) => row.version === VERSION);
const section = AT < 0 ? '' : notes.slice(headings[AT].at, headings[AT + 1] ? headings[AT + 1].at : notes.length);
const PREVIOUS = AT < 0 || !headings[AT + 1] ? '' : headings[AT + 1].version;
const lines = section.split(/\r?\n/u);

/** Пункт списка: строка и её продолжения с отступом. */
function itemAt(at) {
  let item = lines[at];
  for (let index = at + 1; index < lines.length && /^\s+\S/u.test(lines[index]); index += 1) {
    item += '\n' + lines[index];
  }
  return item;
}

/** Текст без версий, дат и номеров заданий: остаться должны только слова. */
function withoutFacts(text) {
  return text.replace(/\d+\.\d+\.\d+/gu, '').replace(/\d{2}\.\d{2}\.\d{4}/gu, '').replace(/--\d+/gu, '');
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0653: манифест и первый раздел notes — текущий выпуск, выше предыдущего', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.106', 'предыдущий раздел не 1.0.106: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('0653: 0649/0650/0651/0652, Session и ackByAddressee названы', () => {
  const phrases = ['0649', '0651', '0650', '0652', 'Session', 'ackByAddressee',
    '«Обновить» ставит релиз, а причина ошибки видна (0649)',
    'Критик видит свежий обмен (0651)',
    'Подтверждение доставки работает (0651)',
    'Внутреннее (0650, 0652)'];
  for (const phrase of phrases) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0653: пара 1.0.106 проверена — 8/8 и 77 из 77', () => {
  const pair = 'Пара ' + PREVIOUS + ' + 2.8.19';
  const verified = lines.find((line) => line.includes(pair + ' — проверена на живом хосте:**'));
  assert.ok(verified, 'нет строки «' + pair + ' — проверена на живом хосте»');
  assert.ok(section.includes('v' + PREVIOUS), 'нет дерева тега v' + PREVIOUS);
  assert.ok(section.includes('версии 2.8.19 / 2.8.19 / ' + PREVIOUS), 'нет строки версий пары');
  assert.match(section, /10\.12\.2026/u, 'нет даты живой проверки');
  assert.match(section, /23:42:04/u, 'нет времени проверки на хосте');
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
  assert.equal(/\d/u.test(shadow), false, 'цифра на строке shadow: ' + shadow);
  assert.ok(section.includes('0 расхождений'), 'нет «0 расхождений»');
});

test('0653: пара 1.0.106 + 2.8.18 отдельной проверки не ожидается', () => {
  const skipped = lines.find((line) => line.includes('Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.equal(/\d/u.test(withoutFacts(skippedItem)), false, 'в ожидании 2.8.18 есть числа: ' + skippedItem);
});

test('0653: пара текущего выпуска ждёт, без чисел', () => {
  const waiting = lines.find((line) => line.includes('Пара ' + VERSION + ': проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + VERSION + ': проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании нет даты запроса');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false, 'в ожидании текущей пары есть числа: ' + waitingItem);
});

test('0653: включает всё из 1.0.106 и исторический долг', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS), 'нет строки «Включает всё из ' + PREVIOUS + '»');
  const at = section.indexOf('### Исторический долг');
  assert.ok(at >= 0, 'нет «### Исторический долг»');
  assert.match(section.slice(at), /0467/u, 'в долге нет строки про 0467');
});

test('0653: README и INSTALL называют выпуск и тарбол', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const install = fs.readFileSync(path.join(ROOT, 'docs', 'INSTALL-STORE.md'), 'utf8');
  const tarball = 'dsh-project-graph-' + VERSION + '.tgz';
  for (const text of [readme, install]) {
    assert.ok(text.includes(VERSION), 'документ не называет ' + VERSION);
    assert.ok(text.includes('releases/download/v' + VERSION + '/' + tarball), 'документ не ссылается на тарбол');
  }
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
