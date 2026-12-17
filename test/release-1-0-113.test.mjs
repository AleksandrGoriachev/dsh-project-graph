/**
 * Пришпилено к разделу 1.0.113: тест больше не сравнивает версию с
 * package.json, не требует, чтобы раздел был первым, и не проверяет
 * README/INSTALL — это дело теста текущего выпуска. Смысловые проверки
 * раздела сохранены: 0685 и проверка узла, 0687 и шапка письма, 0688 и
 * бюджет api.test, живая пара 1.0.112, маркеры пар и «Включает всё из
 * 1.0.112», исторический долг. Версия — из имени файла: литерал версии в
 * тесте запрещён release-doctor.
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
const flat = section.replace(/\s+/gu, ' ');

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

/** Числа 8/8 и 77 из 77 — без слов pair-smoke/gate/shadow на строке с числом. */
function assertNumbersSeparate() {
  for (const row of lines.filter((line) => /8\s*\/\s*8|77 из 77/u.test(line))) {
    assert.equal(/pair-smoke|\bgate\b|shadow/iu.test(row), false, 'число на строке со словом: ' + row);
  }
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('выпуск (пришпилено): версия из имени файла, раздел 1.0.113 выше 1.0.112', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.112', 'предыдущий раздел не 1.0.112: ' + PREVIOUS);
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: 0685 — проверка узла перед эксплуатацией', () => {
  const phrases = ['0685',
    'Проверка узла перед эксплуатацией (0685)',
    'node-check',
    'POST /api/node/check',
    'роль и канал',
    'provider+model',
    'расписание',
    'путь скрипта уборщика',
    'абсолютный',
    'расширением скриптов node',
    'не симлинк',
    'читаем',
    'сроки против карантина',
    'наличие `node`',
    'адрес отчёта',
    'Проверить узел',
    'годен к эксплуатации',
    'не годен: N причин',
    'с рецептами',
    'сохранение не блокируется'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
});

test('выпуск: 0687 — отчёт начинается с результата, шапка запрещена по полям', () => {
  const phrases = ['0687',
    'Отчёт планового прогона начинается с результата (0687)',
    'Шапка письма запрещена',
    'From', 'To', 'Date', 'Thread', 'Status', 'Subject',
    'первая строка ответа',
    'результат прогона',
    'Critic',
    '12.12 01:32',
    'tester-1',
    '04:00'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
});

test('выпуск: 0688 — тест-долг закрыт, бюджет api.test 248', () => {
  const phrases = ['0688',
    'Тест-долг после ночи закрыт (0688)',
    'api.test',
    '248',
    '0649/0654',
    'не привязан к номеру выпуска',
    'первый',
    'общим правилом'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
});

test('выпуск: пара предыдущего выпуска проверена на живом хосте', () => {
  const line = lines.find((row) => row.includes('Пара 1.0.112 + 2.8.19 — проверена на живом хосте:**'));
  assert.ok(line, 'нет строки «Пара 1.0.112 + 2.8.19 — проверена на живом хосте»');
  const item = itemAt(lines.indexOf(line));
  assert.ok(item.includes('v1.0.112'), 'нет дерева тега v1.0.112');
  assert.ok(item.includes('версии 2.8.19 / 2.8.19 / 1.0.112'), 'нет строки версий пары');
  assert.match(item, /12\.12\.2026/u, 'нет даты живой проверки');
  assert.match(item, /02:28:28/u, 'нет времени проверки на хосте');
  assert.ok(item.split(/\r?\n/u).some((row) => /8\s*\/\s*8/u.test(row)), 'нет числа 8/8');
  assert.ok(item.split(/\r?\n/u).some((row) => /77 из 77/u.test(row)), 'нет числа 77 из 77');
  const shadow = item.split(/\r?\n/u).find((row) => /shadow/iu.test(row));
  assert.ok(shadow, 'нет строки shadow');
  assert.equal(/\d/u.test(shadow), false, 'цифра на строке shadow: ' + shadow);
  assert.ok(item.includes('0 расхождений'), 'нет «0 расхождений»');
  assert.ok(section.includes('970779'), 'нет установки из ассета 970779');
  assertNumbersSeparate();
});

test('выпуск: перекрытые пары 1.0.110 и 1.0.111', () => {
  const line = lines.find((row) => row.includes('Пары 1.0.110 и 1.0.111'));
  assert.ok(line, 'нет строки про перекрытые пары 1.0.110 и 1.0.111');
  const item = itemAt(lines.indexOf(line));
  assert.ok(item.includes('перекрыты 1.0.112'), 'нет слов «перекрыты 1.0.112»');
  assert.ok(item.includes('lib/client.js'), 'нет продуктовой разницы lib/client.js');
  assert.match(item, /12\.12\.2026/u, 'нет даты решения о перекрытии');
});

test('выпуск: маркеры пар — ожидание текущего выпуска, без лишних чисел', () => {
  const skipped = lines.find((row) => row.includes('Пара 1.0.112 + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара 1.0.112 + 2.8.18 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании 2.8.18 нет даты запроса');
  assert.equal(/\d/u.test(withoutFacts(skippedItem)), false, 'в ожидании 2.8.18 есть числа');
  const waiting = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.19 — проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + VERSION + ' + 2.8.19 — проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании 2.8.19 нет даты запроса');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false, 'в ожидании 2.8.19 есть числа: ' + waitingItem);
  const wrong = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19') && row.includes('проверка ожидается'));
  assert.equal(wrong, undefined, 'маркер ожидания называет проверенную пару: ' + wrong);
});

test('выпуск: включает всё из предыдущего и исторический долг', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS), 'нет строки «Включает всё из ' + PREVIOUS + '»');
  const at = section.indexOf('### Исторический долг');
  assert.ok(at >= 0, 'нет «### Исторический долг»');
  const debt = section.slice(at);
  assert.match(debt, /0467/u, 'в долге нет строки про 0467');
  assert.match(debt, /14 222/u, 'в долге нет распила клиента: 14 222 строки');
  assert.match(debt, /при норме 1000/u, 'в долге нет нормы 1000 строк');
  assert.match(debt, /документ 0674/u, 'в долге нет плана нарезки 0674');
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
