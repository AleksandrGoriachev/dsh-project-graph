/**
 * Текущий выпуск: расписание уборщика сохраняется (0717), стык панели и сервера
 * проверяется машиной (0718), бюджет проверок api живёт в одном источнике (0719).
 * Тест пришпилен к выпуску: версия — из имени файла, литерала версии нет
 * (release-doctor). Проверяет: манифест и первый раздел notes называют выпуск,
 * раздел выше предыдущего (1.0.119); 0717 — панель показывает время у
 * уборщика, saveSchedule создаёт и обновляет расписание класса janitor,
 * addNode даёт дефолт 09:00, прочие узлы без расписания — 409, страж
 * schedule-janitor 6/6, проверено end-to-end по HTTP; 0718 — стык панели и
 * сервера: panel-server-contract 5/5, три класса, неизвестная роль, круговая
 * карточка уборщика (plugin:session-gc, сроки, dryRun, время), при расхождении
 * сообщение называет оба конца (withSchedule в панели, saveSchedule на
 * сервере); 0719 — один источник бюджета api: EXPECTED_PASSED/EXPECTED_TOTAL
 * только в api-red-budget (249/249), api-default-consumes читает их оттуда,
 * страж api-budget-single-source; 0721 — в notes нет непроверенного «вердикт
 * первой строкой» про отчёт tester-1, зато названы живой отчёт janitor-1
 * 14.12 (714 сессий, 431,7 МБ, 94 субагентских защищены) и ночные окна
 * Critic и tester-1 с error «нет живого агента в воркспейсе», а рассуждения
 * модели в файле отчёта тестера записаны в исторический долг; пара 1.0.119
 * названа числами на отдельных строках, shadow без цифр; маркеры пар; тарбол;
 * «Включает всё из 1.0.119»; исторический долг (0467, 14 212 строк при норме
 * 1000, документ 0674, 915/965, 7 стэшей); README и INSTALL называют выпуск
 * и тарбол.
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

/** Строка раздела, где стоит число, или undefined. */
function lineWith(needle) {
  return lines.find((line) => line.includes(needle));
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('выпуск: версия из имени файла = манифест, раздел первый и выше предыдущего', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.119', 'предыдущий раздел не 1.0.119: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: 0717 — расписание уборщика сохраняется', () => {
  const phrases = ['0717',
    'Расписание уборщика сохраняется (0717)',
    'расписание уборщика',
    'панель показывает время',
    'saveSchedule',
    'janitor',
    'addNode',
    '09:00',
    '409',
    'schedule-janitor',
    '6/6',
    'критик',
    'тестировщик',
    'уборщик',
    'проверено end-to-end',
    'HTTP'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const firstItem = lines.findIndex((line) => /^-\s+\*\*/u.test(line));
  assert.ok(firstItem >= 0, 'в разделе нет пунктов списка');
  assert.ok(lines[firstItem].includes('Расписание уборщика сохраняется (0717)'),
    'первый пункт раздела — не 0717: ' + lines[firstItem]);
});

test('выпуск: 0718 — стык панели и сервера проверяется машиной', () => {
  const phrases = ['0718',
    'Стык панели и сервера проверяется машиной (0718)',
    'стык панели и сервера',
    'panel-server-contract',
    '5/5',
    'трёх классов',
    'неизвестная роль',
    'plugin:session-gc',
    'dryRun',
    'круговая карточка',
    'перечитывается',
    'без потерь',
    'withSchedule',
    'saveSchedule',
    'оба конца',
    'на сервере'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
});

test('выпуск: 0719 — один источник бюджета api', () => {
  const phrases = ['0719',
    'Бюджет проверок `api` — один источник (0719)',
    'один источник',
    'EXPECTED_PASSED',
    'EXPECTED_TOTAL',
    'api-red-budget',
    '249/249',
    'api-default-consumes',
    'api-budget-single-source',
    '249',
    '248'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
});

test('выпуск: 0721 — нет непроверенного формата отчёта тестера, живые факты 14.12 названы', () => {
  assert.equal(flat.includes('вердикт первой строкой'), false,
    'notes утверждают «вердикт первой строкой» про отчёт тестера');
  assert.equal(flat.includes('шапки письма нет'), false, 'notes утверждают «шапки письма нет»');
  const janitor = ['Живой отчёт уборщика', '1.0.117 на живом', 'janitor-1', '14.12 00:30',
    '714 сессий', '431,7 МБ', 'к переносу по сроку 0', '94', 'не переносятся',
    'защищены', 'перенесено/удалено 0/0', 'файл без шапки', '«режим: отчёт»'];
  for (const phrase of janitor) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const windows = ['Ночные окна 14.12', 'условие эксплуатации, не дефект выпуска',
    '01:32', '03:30', 'нет живого агента в воркспейсе', 'модели не запускались',
    'отчётов этих окон нет', '1.0.118', '1.0.119', 'живой сессией'];
  for (const phrase of windows) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const debt = section.slice(section.indexOf('### Исторический долг'));
  assert.ok(debt.includes('рассуждения модели попадают в файл отчёта тестера'),
    'в историческом долге нет дефекта рассуждений в файле отчёта тестера');
  assert.ok(debt.includes('1.0.121'), 'долг не называет выпуск с починкой');
});

test('выпуск: пара 1.0.119 названа числами на отдельных строках, shadow без цифр', () => {
  const phrases = ['Пара ' + PREVIOUS + ' + 2.8.19', 'проверена на живом хосте',
    'v' + PREVIOUS, 'версии 2.8.19 / 2.8.19 / ' + PREVIOUS,
    '13.12.2026', '07:43:42', 'ассета 996185', 'node-check', 'janitor-1',
    'verdict: ok', '(6/6)'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const metric8 = lineWith('8/8');
  const metric77 = lineWith('77 из 77');
  assert.ok(metric8, 'в разделе нет строки с 8/8');
  assert.ok(metric77, 'в разделе нет строки с 77 из 77');
  assert.notEqual(metric8, metric77, 'числа 8/8 и 77 из 77 стоят на одной строке');
  for (const metric of [metric8, metric77]) {
    assert.equal(/pair-smoke|gate|shadow/u.test(metric), false,
      'метрика делит строку со служебным словом: ' + metric);
  }
  const shadow = lineWith('shadow');
  assert.ok(shadow, 'в абзаце пары нет строки shadow');
  assert.equal(/\d/u.test(shadow), false, 'на строке shadow есть цифры: ' + shadow);
  const versions = lineWith('версии 2.8.19 / 2.8.19 / ' + PREVIOUS);
  assert.ok(versions, 'нет строки версий пары');
  const date = lineWith('13.12.2026');
  assert.ok(date && date.includes('07:43:42'), 'дата и хост пары не на одной строке');
});

test('выпуск: маркеры пар на месте и без лишних чисел', () => {
  const skipped = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /14\.12\.2026/u, 'в ожидании 2.8.18 нет даты запроса 14.12.2026');
  assert.equal(/\d/u.test(withoutFacts(skippedItem)), false, 'в ожидании 2.8.18 есть числа: ' + skippedItem);
  const waiting = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.19 — проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + VERSION + ' + 2.8.19 — проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /14\.12\.2026/u, 'в ожидании 2.8.19 нет даты запроса 14.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false, 'в ожидании 2.8.19 есть числа: ' + waitingItem);
  const wrong = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19') && row.includes('проверка ожидается'));
  assert.equal(wrong, undefined, 'маркер ожидания называет непроверенную пару: ' + wrong);
});

test('выпуск: включает всё из предыдущего, тарбол и исторический долг', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS), 'нет строки «Включает всё из ' + PREVIOUS + '»');
  assert.ok(section.includes('releases/download/v' + VERSION + '/dsh-project-graph-' + VERSION + '.tgz'),
    'раздел не называет тарбол выпуска');
  const at = section.indexOf('### Исторический долг');
  assert.ok(at >= 0, 'нет «### Исторический долг»');
  const debt = section.slice(at);
  assert.match(debt, /0467/u, 'в долге нет строки про 0467');
  assert.match(debt, /14 212/u, 'в долге нет распила клиента: 14 212 строк');
  assert.match(debt, /при норме 1000/u, 'в долге нет нормы 1000 строк');
  assert.match(debt, /документ 0674/u, 'в долге нет плана нарезки 0674');
  assert.match(debt, /release-notes-accuracy/u, 'в долге нет исторического release-notes-accuracy');
  assert.match(debt, /915/u, 'в долге нет 915 строк');
  assert.match(debt, /965/u, 'в долге нет 965 строк');
  assert.match(debt, /7 стэшей/u, 'в долге нет 7 стэшей');
  assert.match(debt, /убрать\s+после сверки/u, 'в долге не сказано убрать стэши после сверки');
});

test('выпуск: README и INSTALL называют выпуск и тарбол', () => {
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
