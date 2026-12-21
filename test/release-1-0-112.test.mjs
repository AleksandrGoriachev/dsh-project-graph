/**
 * Пришпилено к разделу 1.0.112: тест больше не сравнивает версию с
 * package.json, не требует, чтобы раздел был первым, и не проверяет
 * README/INSTALL — это дело теста текущего выпуска. Смысловые проверки
 * раздела сохранены: 0681 и «только текст ответа», четыре раздела, «нет
 * данных», маркеры пар и «Включает всё из 1.0.111», исторический долг.
 * Версия — из имени файла: литерал версии в тесте запрещён release-doctor.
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

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0682 (пришпилено): версия из имени файла, раздел 1.0.112 выше 1.0.111', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.111', 'предыдущий раздел не 1.0.111: ' + PREVIOUS);
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('0682: 0681, «только текст ответа», «не отправляй», «четыре раздела», «нет данных» названы', () => {
  const phrases = ['0681',
    'Плановые прогоны возвращают отчёт текстом ответа (0681)',
    'только текст ответа',
    'запрещает',
    'не отправляй',
    'четыре раздела',
    'нет данных',
    'файл и доставку делает раннер',
    'Critic',
    '12.12 01:32',
    'отчёт ушёл сообщением',
    'ответ пустой'];
  for (const phrase of phrases) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0682: пара 1.0.111 + 2.8.18 отдельной проверки не ожидается', () => {
  const marker = 'Пара 1.0.111 + 2.8.18 — отдельной проверки не ожидается';
  const skipped = lines.find((line) => line.includes(marker));
  assert.ok(skipped, 'нет строки «' + marker + '»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании 2.8.18 нет даты запроса');
  assert.equal(/\d/u.test(withoutFacts(skippedItem)), false, 'в ожидании 2.8.18 есть числа');
});

test('0682: пара 1.0.110 + 2.8.19 ждёт, без чисел', () => {
  const waiting = lines.find((line) => line.includes('Пара 1.0.110 + 2.8.19: проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара 1.0.110 + 2.8.19: проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании нет даты запроса');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false, 'в ожидании 1.0.110 есть числа: ' + waitingItem);
});

test('0682: включает всё из 1.0.111 и исторический долг', () => {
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
