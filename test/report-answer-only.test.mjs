/**
 * 0708: отчёт планового узла — только текст ответа, без сообщений инструментами.
 *
 * Окно Critic 13.12 01:32 закрылось красным дважды: attempt 1 отправил готовый
 * отчёт agent-сообщением и закрылся без текста, attempt 2 вернул рассуждения.
 * Причина — инструкция: модель не считала ответ единственным каналом отчёта,
 * а запрет стоял в конце и не называл send_message.
 *
 * Страж держит исходник обоих строителей: у каждого запрет отправки назван
 * словом send_message и стоит до строк фактов; у каждого первая строка ответа —
 * результат прогона. Каркас четырёх разделов обязан быть у критика и обязан
 * отсутствовать у общего узла (0687: каркас критика не протекает в общий промпт).
 * Проверяется исходник, а не собранный промпт: строки собирает раннер, и
 * потерянная инструкция обязана краснеть здесь.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = fs.readFileSync(path.join(ROOT, 'lib', 'scheduler.js'), 'utf8');
const SECTIONS = ['## Итог дня', '## Риски', '## Что делать дальше', '## Чего не хватило'];
const FACTS = ['Запуски за последние сутки', 'Факты обмена'];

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
 * function. Так фраза из общего промпта не засчитывается критику и наоборот.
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

/** Требование начать ответ с результата прогона (вердикта), а не с письма. */
function demandsResultFirstLine(text) {
  const match = text.match(/перв[а-яё]*\s+строк[а-яё]*[^.]{0,120}/u);
  return Boolean(match) && /(результат|вердикт)/u.test(match[0]);
}

/** Запрет отправки стоит до каждой строки фактов, которая вообще есть в тексте. */
function banBeforeFacts(text) {
  const ban = text.indexOf('send_message');
  if (ban === -1) return false;
  for (const fact of FACTS) {
    const at = text.indexOf(fact);
    if (at !== -1 && ban > at) return false;
  }
  return true;
}

test('оба строителя называют запрет отправки словом send_message', () => {
  for (const [label, text] of [['общий', GENERAL], ['критик', CRITIC]]) {
    assert.ok(text.includes('send_message'), label + ': нет запрета send_message');
  }
});

test('оба строителя: отчёт — только текст ответа', () => {
  for (const [label, text] of [['общий', GENERAL], ['критик', CRITIC]]) {
    assert.ok(text.includes('только текст ответа'), label + ': нет фразы «только текст ответа»');
  }
});

test('оба строителя: первая строка ответа — результат прогона (вердикт)', () => {
  for (const [label, text] of [['общий', GENERAL], ['критик', CRITIC]]) {
    assert.ok(demandsResultFirstLine(text), label + ': нет требования «первая строка — результат/вердикт»');
  }
});

test('оба строителя: запрет отправки стоит до строк фактов', () => {
  for (const [label, text] of [['общий', GENERAL], ['критик', CRITIC]]) {
    assert.ok(banBeforeFacts(text), label + ': запрет send_message стоит после строк фактов или отсутствует');
  }
});

test('критик: первая строка ответа — «## Итог дня»', () => {
  assert.ok(CRITIC.includes('Первая строка ответа — «## Итог дня»'),
    'в критик-промпте первая строка ответа не объявлена как «## Итог дня»');
});

test('критик: все четыре раздела на месте и в порядке', () => {
  const positions = SECTIONS.map((section) => {
    const at = CRITIC.indexOf(section);
    assert.notEqual(at, -1, 'нет раздела ' + section);
    return at;
  });
  for (let index = 1; index < positions.length; index += 1) {
    assert.ok(positions[index] > positions[index - 1],
      'раздел ' + SECTIONS[index] + ' объявлен раньше ' + SECTIONS[index - 1]);
  }
});

test('критик: «ровно четыре раздела» и «нет данных» в пустом', () => {
  assert.ok(CRITIC.includes('ровно четыре раздела'), 'нет требования «ровно четыре раздела»');
  assert.ok(CRITIC.includes('нет данных'), 'нет требования «нет данных» для пустого раздела');
});

test('критик: рассуждения в ответ не выводятся', () => {
  assert.ok(CRITIC.includes('Не выводи рассуждения'), 'нет запрета рассуждений в ответе');
  assert.ok(/Let me/u.test(CRITIC) && /I must/u.test(CRITIC), 'запрет не называет примеры рассуждений');
});

test('общий плановый промпт не получает каркас критика', () => {
  for (const section of SECTIONS) {
    assert.ok(!GENERAL.includes(section), 'у общего промпта не должно быть раздела ' + section);
  }
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('REPORT ANSWER ONLY ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
