/**
 * Пришпилено к разделу 1.0.110: тест больше не сравнивает версию с
 * package.json и не проверяет README/INSTALL — это дело теста текущего
 * выпуска. Смысловые проверки раздела сохранены: 0668, `janitor`,
 * `deleteDays`, `dryRun` и «Расписание» названы, блок «Уборка сессий»
 * подписан; пара 1.0.109 проверена на живом хосте (8/8, 77 из 77, хост
 * 20:13:51, shadow без цифр, «0 расхождений», ассет 968412); пара
 * 1.0.109 + 2.8.18 отдельной проверки не ожидает; пара 1.0.110 ждёт без
 * чисел; «Включает всё из 1.0.109» и исторический долг. Версия — из имени
 * файла: литерал версии в тесте запрещён release-doctor.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const NAME = /(?:^|\/)release-(\d+)-(\d+)-(\d+)/u.exec(import.meta.filename);
const VERSION = NAME ? NAME.slice(1, 4).join('.') : '';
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

test('0669: версия из имени файла, раздел 1.0.110 выше 1.0.109', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.109', 'предыдущий раздел не 1.0.109: ' + PREVIOUS);
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('0669: 0668, janitor, deleteDays, dryRun и «Расписание» названы', () => {
  const phrases = ['0668', 'janitor', 'deleteDays', 'dryRun', 'Расписание',
    'Настройки уборщика сессий — в окне узла (0668)',
    'Уборка сессий',
    'путь к скрипту',
    'срок субагентских (7)',
    'срок архивных (14)',
    'карантин (7)',
    'только отчёт',
    '--apply',
    'отсутствие поля',
    'а не как `0`'];
  for (const phrase of phrases) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0669: пара 1.0.109 проверена — 8/8, 77 из 77 и ассет 968412', () => {
  assertPairVerified(PREVIOUS, { date: /11\.12\.2026/u, host: /20:13:51/u });
  assert.ok(section.includes('968412'), 'нет установки из ассета 968412');
  assert.ok(section.includes('§9 F1–F6 allow'), 'нет вердикта §9 F1–F6 allow');
  assertNumbersSeparate();
});

test('0669: пара 1.0.109 + 2.8.18 отдельной проверки не ожидается', () => {
  const marker = 'Пара 1.0.109 + 2.8.18 — отдельной проверки не ожидается';
  const skipped = lines.find((line) => line.includes(marker));
  assert.ok(skipped, 'нет строки «' + marker + '»');
  assert.equal(/\d/u.test(withoutFacts(itemAt(lines.indexOf(skipped)))), false, 'в ожидании 2.8.18 есть числа');
});

test('0669: пара текущего выпуска ждёт, без чисел', () => {
  const waiting = lines.find((line) => line.includes('Пара ' + VERSION + ': проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + VERSION + ': проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании нет даты запроса');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false, 'в ожидании текущей пары есть числа: ' + waitingItem);
});

test('0669: включает всё из 1.0.109 и исторический долг', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS), 'нет строки «Включает всё из ' + PREVIOUS + '»');
  const at = section.indexOf('### Исторический долг');
  assert.ok(at >= 0, 'нет «### Исторический долг»');
  const debt = section.slice(at);
  assert.match(debt, /0467/u, 'в долге нет строки про 0467');
  assert.match(debt, /Клиентские регрессы/u, 'в долге нет строки про клиентские регрессы');
  assert.match(debt, /0420\/0421/u, 'в долге нет панельных регрессов 0420/0421');
  assert.match(debt, /0561\/0664/u, 'в долге нет панельного окна 0561/0664');
  assert.match(debt, /13 карточек при 14/u, 'в долге нет теста отрисовки с 13 карточками при 14');
  assert.match(debt, /14 283/u, 'в долге нет распила клиента: 14 283 строки');
  assert.match(debt, /при норме 1000/u, 'в долге нет нормы 1000 строк');
  assert.match(debt, /release-notes-accuracy/u, 'в долге нет исторического release-notes-accuracy');
  assert.match(debt, /915/u, 'в долге нет 915 строк');
  assert.match(debt, /965/u, 'в долге нет 965 строк');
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
