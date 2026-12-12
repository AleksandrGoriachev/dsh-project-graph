/**
 * 0681: плановый отчёт — это текст ответа, а не сообщение и не письмо.
 * 0687: оба строителя запрещают шапку письма по полям (From/To/Date) и
 * требуют первую строку-результат, а не письмо.
 *
 * Ночное окно Critic 12.12 закрылось дважды error: в первом attempt отчёт ушёл
 * сообщением, а ответ остался пустым; во втором — проза без четырёх разделов.
 * Страж держит инструкции обоих строителей: отчёт — только текст ответа,
 * отправлять сообщения и письма инструментами запрещено, у критика — ровно
 * четыре раздела и «нет данных» в пустом. Проверяется исходник, а не собранный
 * промпт: строки собирает раннер, и потерянная инструкция обязана краснеть здесь.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'lib', 'scheduler.js'), 'utf8');
const SECTIONS = ['## Итог дня', '## Риски', '## Что делать дальше', '## Чего не хватило'];

let passed = 0;
const failures = [];
function test(name, body) {
  try {
    body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

/**
 * Текст одного строителя: от его объявления до следующего экспортируемого
 * function. Так запрет из общего промпта не засчитывается критику и наоборот.
 */
function builder(name) {
  const marker = 'export function ' + name + '(input) {';
  const start = SOURCE.indexOf(marker);
  assert.notEqual(start, -1, 'в lib/scheduler.js нет строителя ' + name);
  const next = SOURCE.indexOf('\nexport function ', start + marker.length);
  return SOURCE.slice(start, next === -1 ? SOURCE.length : next);
}

const GENERAL = builder('buildNodeSchedulePrompt');
const CRITIC = builder('buildSchedulePrompt');

/** Запрет отправки есть, только если в одном предложении названы и сообщения, и письма. */
function forbidsSending(text) {
  return /не\s+отправляй[^.]{0,120}сообщени/u.test(text)
    && /не\s+отправляй[^.]{0,120}письм/u.test(text);
}

/** 0687: запрет шапки письма, называющий её поля From/To/Date в скобках. */
function forbidsLetterHeader(text) {
  const match = text.match(/не\s+пиши\s+шапку\s+письма\s*\(([^)]*)\)/u);
  if (!match) return false;
  const fields = match[1].split('/').map((item) => item.trim());
  return ['From', 'To', 'Date'].every((field) => fields.includes(field));
}

/** 0687: требование начать ответ с результата прогона (вердикта). */
function demandsResultFirstLine(text) {
  const match = text.match(/перв[а-яё]*\s+строк[а-яё]*[^.]{0,120}/u);
  return Boolean(match) && /(результат|вердикт)/u.test(match[0]);
}

test('общий плановый промпт: отчёт — только текст ответа', () => {
  assert.ok(GENERAL.includes('только текст ответа'), 'нет фразы «только текст ответа»');
});

test('общий плановый промпт: запрещено отправлять сообщения и письма', () => {
  assert.ok(forbidsSending(GENERAL), 'нет запрета отправки сообщений/писем инструментами');
});

test('критик: отчёт — только разделы ответа', () => {
  assert.ok(CRITIC.includes('только разделы отчёта'), 'нет фразы «только разделы отчёта»');
});

test('критик: запрещено отправлять сообщения и письма', () => {
  assert.ok(forbidsSending(CRITIC), 'нет запрета отправки сообщений/писем инструментами');
});

test('критик: все четыре раздела отчёта на месте', () => {
  for (const section of SECTIONS) assert.ok(CRITIC.includes(section), 'нет раздела ' + section);
});

test('критик: ровно четыре раздела и «нет данных» в пустом', () => {
  assert.ok(CRITIC.includes('ровно эти четыре раздела'), 'нет требования вернуть ровно четыре раздела');
  assert.ok(CRITIC.includes('даже если данных мало'), 'нет оговорки «даже если данных мало»');
  assert.ok(CRITIC.includes('нет данных'), 'нет требования «нет данных» для пустого раздела');
});

test('каркас критика не протёк в общий плановый промпт', () => {
  for (const section of SECTIONS) {
    assert.ok(!GENERAL.includes(section), 'у общего промпта не должно быть раздела ' + section);
  }
});

test('оба строителя: запрет шапки письма называет поля From/To/Date', () => {
  for (const [label, text] of [['общий', GENERAL], ['критик', CRITIC]]) {
    assert.ok(forbidsLetterHeader(text), label + ': нет запрета шапки письма с полями From/To/Date');
  }
});

test('оба строителя: первая строка ответа — результат/вердикт, а не письмо', () => {
  for (const [label, text] of [['общий', GENERAL], ['критик', CRITIC]]) {
    assert.ok(demandsResultFirstLine(text), label + ': нет требования «первая строка — результат/вердикт»');
  }
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('SCHEDULED PROMPT REPORT ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
