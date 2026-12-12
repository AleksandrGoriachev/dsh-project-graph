/**
 * Текущий выпуск: отчёт планового узла начинается с результата — и в файле,
 * отчёт уборки показывает защищённых отдельно (0705).
 * Тест пришпилен к выпуску: версия — из имени файла, литерала версии нет
 * (release-doctor). Проверяет: манифест и первый раздел notes называют
 * выпуск, раздел выше предыдущего; 0705 — шапка письма только в письме
 * доставки, файл `docs/<роль>/<день>.md` начинается с результата, правило
 * одно для janitor, tester и critic; отчёт уборки печатает «к переносу по
 * сроку: 0» и «субагентских по сроку: … — не переносятся (защищены)»,
 * мёртвая ручка `/api/janitor-default` удалена, время в `collectPlan` —
 * строгим моментом; первый плановый прогон `janitor-1` (672 сессии,
 * 554 субагентских, 90 защищённых по сроку, 0/0 перенесено/удалено,
 * сверка 1:1); маркеры пар; «Включает всё из 1.0.116»; исторический долг
 * с 14 212 строками; README и INSTALL называют выпуск и тарбол.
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

/** Строки пункта «Первый плановый прогон уборщика»: числа держим отдельно. */
function runItemLines() {
  const at = lines.findIndex((line) => line.includes('Первый плановый прогон уборщика'));
  assert.ok(at >= 0, 'нет пункта о первом плановом прогоне');
  return itemAt(at).split(/\r?\n/u);
}

/** Числа прогона — каждое на своей строке, без слов pair-smoke/gate/shadow. */
function assertNumbersSeparate() {
  const run = runItemLines();
  for (const number of ['672', '554', '90']) {
    const hits = run.filter((line) => new RegExp(':\\s*' + number + '\\b', 'u').test(line));
    assert.equal(hits.length, 1, 'число ' + number + ' не на отдельной строке: ' + hits.join(' | '));
    assert.equal(/pair-smoke|\bgate\b|shadow/iu.test(hits[0]), false, 'число на строке со словом: ' + hits[0]);
  }
  for (const phrase of ['0/0', '1:1']) {
    const hits = run.filter((line) => line.includes(phrase));
    assert.equal(hits.length, 1, 'нет отдельной строки с ' + phrase);
    assert.equal(/pair-smoke|\bgate\b|shadow/iu.test(hits[0]), false, 'число на строке со словом: ' + hits[0]);
  }
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('выпуск: версия из имени файла = манифест, раздел первый и выше 1.0.116', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.116', 'предыдущий раздел не 1.0.116: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: 0705 — отчёт узла начинается с результата, шапка только в письме доставки', () => {
  const phrases = ['0705',
    'Отчёт узла начинается с результата — и в файле (0705)',
    'начинается с результата',
    'шапка',
    'письме доставки',
    'From/To/Date/Thread/Status/Subject',
    'docs/<роль>/<день>.md',
    'janitor, tester',
    'critic'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
});

test('выпуск: 0705 — отчёт уборки показывает защищённых отдельно', () => {
  const phrases = ['Отчёт уборки показывает защищённых отдельно (0705)',
    'к переносу по сроку: 0',
    'субагентских по сроку: 90 — не переносятся (защищены)',
    'мёртвая ручка',
    '/api/janitor-default',
    'collectPlan',
    'строгим моментом'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
});

test('выпуск: первый плановый прогон уборщика — числа на отдельных строках', () => {
  const phrases = ['Первый плановый прогон уборщика janitor-1',
    '13.12.2026',
    '00:30',
    'dryRun: true',
    'записей в хранилище не появилось'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  for (const number of ['672', '554', '90', '0/0', '1:1']) {
    assert.ok(section.includes(number), 'в абзаце прогона нет числа ' + number);
  }
  assert.ok(section.includes('сверка с независимым прогоном скрипта'), 'нет сверки с независимым прогоном');
  assertNumbersSeparate();
});

test('выпуск: маркеры пар без лишних чисел', () => {
  const skipped = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.19 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /12\.12\.2026/u, 'в ожидании 2.8.19 нет даты запроса 12.12.2026');
  assert.equal(/\d/u.test(withoutFacts(skippedItem)), false, 'в ожидании 2.8.19 есть числа: ' + skippedItem);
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
