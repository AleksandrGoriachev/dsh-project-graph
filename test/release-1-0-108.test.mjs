/**
 * 0659: раздел текущего выпуска — реестр и якоря снова сходятся.
 * Тест пришпилен к выпуску: версия — из имени файла, литерала версии нет
 * (release-doctor). Проверяет: манифест и первый раздел notes называют
 * выпуск, раздел выше предыдущего; 0658/0656/0654, `registry-status`,
 * `Ed25519`, 248 и `ackByAddressee` названы; пара 1.0.106 проверена на
 * живом хосте (8/8, 77 из 77, хост 23:42:04, shadow без цифр, «0
 * расхождений»); пара 1.0.106 + 2.8.18 отдельной проверки не ожидает;
 * пара 1.0.107 проверена (8/8, 77 из 77, хост 11:24:17, shadow без цифр);
 * пара текущего выпуска ждёт без чисел; «Включает всё из 1.0.107» и
 * исторический долг; README и INSTALL называют выпуск и тарбол.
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

/** Числа 8/8 и 77 из 77 — на отдельных строках без слов pair-smoke/gate/shadow. */
function assertNumbersSeparate() {
  for (const row of lines.filter((line) => /8\s*\/\s*8|77 из 77/u.test(line))) {
    assert.equal(/pair-smoke|\bgate\b|shadow/iu.test(row), false, 'число на строке со словом: ' + row);
  }
}

/** Общие признаки живой пары: тег, версии, 8/8, 77 из 77, shadow без цифр, 0 расхождений. */
function assertPairVerified(previous, verifiedAt) {
  const pair = 'Пара ' + previous + ' + 2.8.19';
  const line = lines.find((row) => row.includes(pair + ' — проверена на живом хосте:**'));
  assert.ok(line, 'нет строки «' + pair + ' — проверена на живом хосте»');
  const item = itemAt(lines.indexOf(line));
  assert.ok(item.includes('v' + previous), 'нет дерева тега v' + previous);
  assert.ok(item.includes('версии 2.8.19 / 2.8.19 / ' + previous), 'нет строки версий пары');
  assert.match(item, verifiedAt.date, 'нет даты живой проверки');
  assert.match(item, verifiedAt.host, 'нет времени проверки на хосте');
  assert.ok(item.split(/\r?\n/u).some((row) => /8\s*\/\s*8/u.test(row)), 'нет числа 8/8');
  assert.ok(item.split(/\r?\n/u).some((row) => /77 из 77/u.test(row)), 'нет числа 77 из 77');
  const smoke = item.split(/\r?\n/u).find((row) => row.includes('pair-smoke'));
  assert.ok(smoke, 'нет пробы pair-smoke');
  assert.equal(/\d+\s*\/\s*\d+/u.test(smoke), false, 'число пары на строке pair-smoke: ' + smoke);
  const shadow = item.split(/\r?\n/u).find((row) => /shadow/iu.test(row));
  assert.ok(shadow, 'нет строки shadow');
  assert.equal(/\d/u.test(shadow), false, 'цифра на строке shadow: ' + shadow);
  assert.ok(item.includes('0 расхождений'), 'нет «0 расхождений»');
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0659: версия из имени файла = манифест, раздел выше 1.0.107', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.107', 'предыдущий раздел не 1.0.107: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('0659: 0658/0656/0654, registry-status, Ed25519, 248 и ackByAddressee названы', () => {
  const phrases = ['0658', '0656', '0654', 'registry-status', 'Ed25519', '248', 'ackByAddressee',
    'Реестр задач и каталоги снова согласованы (0658)',
    'Якоря 0186/0194 проверяют себя снова (0656)',
    'Бюджет проверок приведён к факту (0654)'];
  for (const phrase of phrases) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0659: пара 1.0.106 проверена — 8/8 и 77 из 77', () => {
  assertPairVerified('1.0.106', { date: /10\.12\.2026/u, host: /23:42:04/u });
  assertNumbersSeparate();
});

test('0659: пара 1.0.106 + 2.8.18 отдельной проверки не ожидается', () => {
  const marker = 'Пара 1.0.106 + 2.8.18 — отдельной проверки не ожидается';
  const skipped = lines.find((line) => line.includes(marker));
  assert.ok(skipped, 'нет строки «' + marker + '»');
  assert.equal(/\d/u.test(withoutFacts(itemAt(lines.indexOf(skipped)))), false, 'в ожидании 2.8.18 есть числа');
});

test('0659: пара 1.0.107 проверена — 8/8 и 77 из 77', () => {
  assertPairVerified('1.0.107', { date: /11\.12\.2026/u, host: /11:24:17/u });
  assertNumbersSeparate();
});

test('0659: пара 1.0.107 + 2.8.18 отдельной проверки не ожидается', () => {
  const marker = 'Пара 1.0.107 + 2.8.18 — отдельной проверки не ожидается';
  const skipped = lines.find((line) => line.includes(marker));
  assert.ok(skipped, 'нет строки «' + marker + '»');
  assert.equal(/\d/u.test(withoutFacts(itemAt(lines.indexOf(skipped)))), false, 'в ожидании 2.8.18 есть числа');
});

test('0659: пара текущего выпуска ждёт, без чисел', () => {
  const waiting = lines.find((line) => line.includes('Пара ' + VERSION + ': проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + VERSION + ': проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании нет даты запроса');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false, 'в ожидании текущей пары есть числа: ' + waitingItem);
});

test('0659: включает всё из 1.0.107 и исторический долг', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS), 'нет строки «Включает всё из ' + PREVIOUS + '»');
  const at = section.indexOf('### Исторический долг');
  assert.ok(at >= 0, 'нет «### Исторический долг»');
  assert.match(section.slice(at), /0467/u, 'в долге нет строки про 0467');
});

test('0659: README и INSTALL называют выпуск и тарбол', () => {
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
