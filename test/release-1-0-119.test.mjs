/**
 * Текущий выпуск: вердикт тестера берётся из сводки лога и календарная цель
 * уборки (0712), бюджет проверок api приведён к факту (0713). Тест пришпилен к
 * выпуску: версия — из имени файла, литерала версии нет (release-doctor).
 * Проверяет: манифест и первый раздел notes называют выпуск, раздел выше
 * предыдущего (1.0.118); 0712 — число вердикта только из строк `ℹ tests N` и
 * `ℹ pass M` (последний блок, `#`-строки вложенного TAP игнорируются), обе
 * цитаты обязательны в отчёте, расхождение закрывает окно красным с причиной
 * «вердикт тестера не сходится с логом», файл и письмо остаются с исходным
 * текстом, промпт запрещает считать самому; 0712 — календарная цель уборки
 * (`plan.day` фиксируется в плане, проверка цели по нему, CLI передаёт тот же
 * момент, работа через полночь, подложный день не расширяет корень карантина);
 * бюджет api 249 вместо 248 и закрытый дефект «60/60» против «363/363» на
 * отдельных строках; маркеры пар; тарбол; «Включает всё из предыдущего»;
 * исторический долг (0467, 14 212 строк, 0674, 915/965); README и INSTALL
 * называют выпуск и тарбол.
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
  assert.equal(PREVIOUS, '1.0.118', 'предыдущий раздел не 1.0.118: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: 0712 — вердикт тестера только из сводки лога', () => {
  const phrases = ['0712',
    'Вердикт тестера — только из сводки лога (0712)',
    'ℹ tests',
    'ℹ pass',
    'сводки лога',
    'последний',
    '#',
    'TAP',
    'игнорируются',
    'обе цитаты',
    'вердикт тестера не сходится с логом',
    'красным',
    'файл и письмо остаются',
    'исходным текстом',
    'сам не считай',
    'не выдумывай'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const firstItem = lines.findIndex((line) => /^-\s+\*\*/u.test(line));
  assert.ok(firstItem >= 0, 'в разделе нет пунктов списка');
  assert.ok(lines[firstItem].includes('Вердикт тестера — только из сводки лога (0712)'),
    'первый пункт раздела — не 0712 о вердикте: ' + lines[firstItem]);
});

test('выпуск: 0712 — календарная цель уборки', () => {
  const phrases = ['Календарная цель уборки (0712)',
    'plan.day',
    'applyPlan',
    'CLI',
    'через полночь',
    'карантин',
    'подложный день',
    'не расширяет',
    'корень карантина'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
});

test('выпуск: бюджет api 249, дефект 60/60 против 363/363 на отдельных строках', () => {
  for (const phrase of ['бюджет', '249', '248', '60/60', '363/363', 'выдумано',
    'валидатор', 'требованием цитаты']) {
    assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  }
  const logLine = lineWith('363/363');
  const verdictLine = lineWith('60/60');
  assert.ok(logLine, 'в разделе нет строки с 363/363');
  assert.ok(verdictLine, 'в разделе нет строки с 60/60');
  assert.notEqual(logLine, verdictLine, 'числа 363/363 и 60/60 стоят на одной строке');
  assert.equal(logLine.includes('60/60'), false, 'строка лога называет и вердикт: ' + logLine);
  assert.equal(verdictLine.includes('363/363'), false, 'строка вердикта называет и лог: ' + verdictLine);
});

test('выпуск: маркеры пар на месте и без лишних чисел', () => {
  const skipped = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /13\.12\.2026/u, 'в ожидании 2.8.18 нет даты запроса 13.12.2026');
  assert.equal(/\d/u.test(withoutFacts(skippedItem)), false, 'в ожидании 2.8.18 есть числа: ' + skippedItem);
  const waiting = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.19 — проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + VERSION + ' + 2.8.19 — проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /13\.12\.2026/u, 'в ожидании 2.8.19 нет даты запроса 13.12.2026');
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
