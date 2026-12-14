/**
 * Текущий выпуск: отчёт тестера начинается с вердикта (0722), граница отчёта —
 * по метке «Вердикт:» (0723). Тест пришпилен к выпуску: версия — из имени файла,
 * литерала версии нет (release-doctor). Проверяет: манифест и первый раздел
 * notes называют выпуск, раздел выше предыдущего (1.0.120); 0722 — в файл
 * попадает тело отчёта, рассуждения до первой строки вердикта не пишутся,
 * «Первая строка — вердикт», «без рассуждений», без вердикта текст пишется
 * целиком с причиной `verdict-not-found`, пустой ответ — `empty`, стражи
 * report-body 8/8 и scheduler 38/38; 0723 — приоритет метки «Вердикт:/Verdict:»
 * по всему тексту, голая строка `pass`/`fail` — запасной путь, живой пример на
 * 13-й и 39-й строках, `stripped: 6140`, новый страж
 * report-body-verdict-label 4/4, честная оговорка «не проверена живьём»; прибор
 * «что проверено, что нет» (живая пара 1.0.120 ждала рестарта, промпт
 * 1.0.118 и валидатор 1.0.119 на живом не проверены); живой отчёт уборщика
 * 14.12; маркеры пар; тарбол; «Включает всё из 1.0.120»; исторический долг
 * (0467, 14 212 строк при норме 1000, документ 0674, 915/965, 7 стэшей, dryRun
 * у janitor-1); README и INSTALL называют выпуск и тарбол.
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
  assert.equal(PREVIOUS, '1.0.120', 'предыдущий раздел не 1.0.120: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: 0722 — отчёт тестера начинается с вердикта', () => {
  const phrases = ['0722',
    'Отчёт тестера начинается с вердикта (0722)',
    'в файл попадает тело отчёта',
    'рассуждения до',
    'Первая строка — вердикт',
    'без рассуждений',
    'verdict-not-found',
    'без вердикта не теряется',
    'целиком',
    'причиной',
    'empty',
    'report-body',
    '8/8',
    'scheduler',
    '38/38'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const firstItem = lines.findIndex((line) => /^-\s+\*\*/u.test(line));
  assert.ok(firstItem >= 0, 'в разделе нет пунктов списка');
  assert.ok(lines[firstItem].includes('Отчёт тестера начинается с вердикта (0722)'),
    'первый пункт раздела — не 0722 об отчёте: ' + lines[firstItem]);
});

test('выпуск: 0723 — граница отчёта по метке «Вердикт:»', () => {
  const phrases = ['0723',
    'Граница отчёта — по метке «Вердикт:» (0723)',
    'приоритетна по всему тексту',
    'Verdict:',
    'голая строка',
    'pass',
    'fail',
    'запасной путь',
    '13-й',
    '39-й',
    'stripped: 6140',
    'report-body-verdict-label',
    '4/4',
    'на живых строках'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const example = lineWith('stripped: 6140');
  assert.ok(example, 'в разделе нет строки со stripped: 6140');
  assert.ok(example.includes('39-й'), 'строка stripped: 6140 не называет 39-ю строку: ' + example);
  const quote = lineWith('13-й');
  assert.ok(quote, 'в разделе нет строки с 13-й строкой');
  assert.notEqual(quote, example, 'цитата на 13-й и метка на 39-й стоят на одной строке');
});

test('выпуск: прибор — что проверено, что нет', () => {
  const phrases = ['Прибор: что проверено, что нет',
    'Проверено стражами и чтением',
    'живого файла',
    'Что не проверено',
    'не проверено',
    'фактическая запись планового отчёта через планировщик',
    'живая пара 1.0.120',
    'ждала',
    'рестарта',
    'промпт 1.0.118',
    'валидатор 1.0.119',
    'на живом',
    'ночные окна',
    'нет живого агента'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
});

test('выпуск: живой отчёт уборщика 14.12 назван числами на отдельных строках', () => {
  const phrases = ['Живой отчёт уборщика', '1.0.117 на живом', 'janitor-1', '14.12 00:30',
    'к переносу по сроку 0', 'не переносятся', 'защищены', 'файл без шапки',
    '«режим: отчёт»'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const sessions = lineWith('714');
  const megabytes = lineWith('431,7');
  const subagents = lineWith('94');
  const transfer = lineWith('перенесено/удалено');
  assert.ok(sessions && sessions.includes('сессий'), 'нет строки «714 сессий»');
  assert.ok(megabytes && megabytes.includes('МБ'), 'нет строки «431,7 МБ»');
  assert.ok(subagents && subagents.includes('не переносятся'), 'нет строки про 94 субагентских');
  assert.ok(transfer && transfer.includes('0/0'), 'нет строки «перенесено/удалено 0/0»');
});

test('выпуск: маркеры пар на месте и с датой запроса', () => {
  const first = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19 — проверка ожидается'));
  assert.ok(first, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.19 — проверка ожидается»');
  const firstItem = itemAt(lines.indexOf(first));
  assert.match(firstItem, /14\.12\.2026/u, 'в ожидании пары ' + PREVIOUS + ' нет даты запроса 14.12.2026');
  assert.equal(/\d/u.test(withoutFacts(firstItem)), false, 'в ожидании пары есть числа: ' + firstItem);
  const second = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.19 — проверка ожидается'));
  assert.ok(second, 'нет строки «Пара ' + VERSION + ' + 2.8.19 — проверка ожидается»');
  const secondItem = itemAt(lines.indexOf(second));
  assert.match(secondItem, /14\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты запроса 14.12.2026');
  assert.equal(/\d/u.test(withoutFacts(secondItem)), false, 'в ожидании пары есть числа: ' + secondItem);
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
  assert.match(debt, /dryRun/u, 'в долге нет dryRun у janitor-1');
  assert.match(debt, /janitor-1/u, 'в долге нет janitor-1');
  assert.match(debt, /решение заказчика/u, 'в долге не сказано, что dryRun — решение заказчика');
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
