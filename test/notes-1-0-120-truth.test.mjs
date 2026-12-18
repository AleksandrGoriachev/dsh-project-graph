/**
 * 0721: notes 1.0.120 не утверждают непроверенный формат отчёта тестера.
 *
 * Workflow поймал ложь: notes писали «отчёт tester-1 14.12 — вердикт первой
 * строкой, шапки нет». Такого отчёта в воркспейсе workflow нет (окно 03:30
 * закрылось error «нет живого агента»), а локальный docs/tester/2026-12-14.md
 * начинается с рассуждений — вердикт только на 39-й строке. Страж требует
 * отсутствия ложной фразы и наличия двух проверенных фактов 14.12: живого
 * отчёта janitor-1 (714 сессий, 431,7 МБ, 94 субагентских защищены) и ночных
 * окон Critic/tester-1, плюс дефект «рассуждения в файле отчёта» в долге.
 *
 * Раздел — из имени файла (литерала версии нет: release-doctor).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const NAME = /(?:^|\/)notes-(\d+)-(\d+)-(\d+)-truth/u.exec(import.meta.filename);
const VERSION = NAME ? NAME.slice(1, 4).join('.') : '';
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const HEADINGS = [...notes.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)]
  .map((match) => ({ version: match[1], at: match.index }));
const AT = HEADINGS.findIndex((row) => row.version === VERSION);
const SECTION = AT < 0 ? '' : notes.slice(HEADINGS[AT].at, HEADINGS[AT + 1] ? HEADINGS[AT + 1].at : notes.length);
const FLAT = SECTION.replace(/\s+/gu, ' ');
const LINES = SECTION.split(/\r?\n/u);
const lineWith = (needle) => LINES.find((row) => row.includes(needle)) || '';

/** Ложный формат отчёта tester-1: фраза из notes и её исходная формулировка. */
const FALSE_FORMAT = [
  ['подстрока', 'вердикт первой строкой'],
  ['исходная фраза', 'Вердикт стоит первой строкой'],
  ['шапка письма', 'шапки письма нет'],
];

/** Проверенные факты 14.12. */
const FACTS = [
  ['живой отчёт уборщика', 'Живой отчёт уборщика'],
  ['версия фикса на живом', '1.0.117 на живом'],
  ['число сессий 714', '714'],
  ['объём 431,7 МБ', '431,7'],
  ['субагентских по сроку 94', '94'],
  ['94 защищены и не переносятся', 'не переносятся'],
  ['файл уборщика без шапки', 'файл без шапки'],
  ['режим отчёта первой строкой', '«режим: отчёт»'],
  ['причина ночных окон', 'нет живого агента в воркспейсе'],
  ['окна Critic и tester-1', '01:32'],
  ['субагентских больше не стало', '0/0'],
  ['дефект рассуждений в долге', 'рассуждения модели попадают в файл отчёта тестера'],
];

let passed = 0;
const failures = [];
function check(name, body) {
  try {
    body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

check('раздел ' + VERSION + ' найден и начинается с заголовка', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.ok(SECTION, 'нет раздела ## ' + VERSION);
  assert.ok(SECTION.startsWith('## ' + VERSION), 'раздел не начинается с ## ' + VERSION);
});

for (const [name, phrase] of FALSE_FORMAT) {
  check('ложной фразы нет (' + name + ')', () => {
    const lower = FLAT.toLowerCase();
    const needle = phrase.toLowerCase();
    assert.equal(lower.includes(needle), false,
      'в разделе ' + VERSION + ' осталась ложная фраза: ' + phrase);
  });
}

check('шапки нет — только про файл уборщика', () => {
  assert.equal(/шапки[^.]{0,40}нет/iu.test(FLAT), false, 'в разделе осталось «шапки нет»');
});

for (const [name, phrase] of FACTS) {
  check(name + ': «' + phrase + '»', () => {
    assert.ok(SECTION.includes(phrase), 'в разделе ' + VERSION + ' нет: ' + phrase);
  });
}

check('проверенные числа стоят в своих строках', () => {
  const sessions = lineWith('714');
  const megabytes = lineWith('431,7');
  const subagents = lineWith('94');
  const transfer = lineWith('0/0');
  assert.ok(sessions.includes('сессий'), 'нет строки «714 сессий»');
  assert.ok(megabytes.includes('МБ'), 'нет строки «431,7 МБ»');
  assert.ok(subagents.includes('не переносятся'), 'нет строки «94 — не переносятся»');
  assert.ok(transfer.includes('перенесено/удалено'), 'нет строки «перенесено/удалено 0/0»');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('NOTES ' + VERSION + ' TRUTH ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('NOTES ' + VERSION + ' TRUTH OK: ' + passed + '/' + passed);
