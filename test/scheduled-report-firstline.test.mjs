/**
 * 0687: плановый отчёт начинается с вердикта, а не с шапки письма.
 * 0708: у критика первая строка названа прямо — «## Итог дня»; требование
 * первой строки-результата у обоих строителей сохранено.
 *
 * Окно tester-1 03:30 12.12 (1.0.112) закрылось done с вердиктом pass 363/363,
 * но первая строка отчёта — шапка письма (From/To/Date/Thread/Status/Subject),
 * хотя шапку и доставку делает раннер. Страж держит инструкции обоих
 * строителей: каждый запрещает шапку письма, называя её поля, и требует
 * первую строку-результат. Проверяется исходник, а не собранный промпт:
 * строки собирает раннер, и потерянная инструкция обязана краснеть здесь.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'lib', 'scheduler.js'), 'utf8');
const HEADER_FIELDS = ['From', 'To', 'Date', 'Thread', 'Status', 'Subject'];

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

/** Запрет шапки письма, называющий все поля шапки в скобках. */
function forbidsLetterHeader(text) {
  const match = text.match(/не\s+пиши\s+шапку\s+письма\s*\(([^)]*)\)/u);
  if (!match) return false;
  const fields = match[1].split('/').map((item) => item.trim());
  return HEADER_FIELDS.every((field) => fields.includes(field));
}

/** Требование начать ответ с результата прогона (вердикта), а не с письма. */
function demandsResultFirstLine(text) {
  const match = text.match(/перв[а-яё]*\s+строк[а-яё]*[^.]{0,120}/u);
  return Boolean(match) && /(результат|вердикт)/u.test(match[0]);
}

/** Шапка письма нигде не разрешена: каждое упоминание шапки — под запретом. */
function headerIsOnlyForbidden(text) {
  if (/(?<!не\s)пиши\s+шапку\s+письма/u.test(text)) return false;
  const mentions = text.match(/шапк[а-яё]*\s+письма/gu) || [];
  const forbidden = text.match(/не\s+пиши\s+шапку\s+письма/gu) || [];
  return mentions.length > 0 && mentions.length === forbidden.length;
}

test('общий плановый промпт: запрет шапки называет From/To/Date/Thread/Status/Subject', () => {
  assert.ok(forbidsLetterHeader(GENERAL), 'в общем промпте нет запрета шапки письма с полями шапки');
});

test('общий плановый промпт: первая строка ответа — результат прогона (вердикт)', () => {
  assert.ok(demandsResultFirstLine(GENERAL), 'в общем промпте нет требования «первая строка — результат/вердикт»');
});

test('общий плановый промпт: шапка письма нигде не разрешена', () => {
  assert.ok(headerIsOnlyForbidden(GENERAL), 'в общем промпте шапка письма разрешена или упомянута вне запрета');
});

test('критик: запрет шапки называет From/To/Date/Thread/Status/Subject', () => {
  assert.ok(forbidsLetterHeader(CRITIC), 'в критик-промпте нет запрета шапки письма с полями шапки');
});

test('критик: первая строка ответа — результат прогона (вердикт)', () => {
  assert.ok(demandsResultFirstLine(CRITIC), 'в критик-промпте нет требования «первая строка — результат/вердикт»');
});

test('критик: шапка письма нигде не разрешена', () => {
  assert.ok(headerIsOnlyForbidden(CRITIC), 'в критик-промпте шапка письма разрешена или упомянута вне запрета');
});

test('0708: критик объявляет первую строку — «## Итог дня»', () => {
  assert.ok(CRITIC.includes('Первая строка ответа — «## Итог дня»'),
    'в критик-промпте нет требования «первая строка — ## Итог дня»');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('SCHEDULED REPORT FIRSTLINE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
