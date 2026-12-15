/**
 * Выпуск: факт пары закрывается только блоком своих чисел (0729); notes
 * фиксируют живую пару 1.0.122 + 2.8.19 и живой janitor-1. Тест пришпилен к
 * выпуску: версия — из имени файла, литерала версии нет (release-doctor).
 * Проверяет: манифест, первый раздел notes и раздел выше предыдущего
 * (1.0.122); 0729 — блок, «своими числами», `pair-facts` 9/9,
 * `pair-facts-binding` 6/6, «без чисел своего тега», мутации 5/6 и 4/6;
 * живую пару 1.0.122 числами в одном пункте с маркером (`pair-smoke` 8/8,
 * `gate` 77/77 на дереве тега `v1.0.122`, версии 2.8.19 / 2.8.19 / 1.0.122,
 * shadow 0, ассет 999446, хост 14.12 18:27:09, `node-check` ok 7/7,
 * рабочий режим janitor-1); живой janitor-1 без записи (739, 621,
 * 440 930 900, к переносу 0, перенесено 0); «Что не проверено»; маркеры пар;
 * «Включает всё из 1.0.122»; тарбол; исторический долг (0467, 14 212 строк
 * при норме 1000, документ 0674, 915/965, 7 стэшей); README и INSTALL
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

/** Пробелы внутри пункта сведены к одному: фразы не зависят от переносов. */
function flatItem(item) {
  return item.replace(/\s+/gu, ' ');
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
  assert.equal(PREVIOUS, '1.0.122', 'предыдущий раздел не 1.0.122: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: 0729 — факт пары только из блока своих чисел', () => {
  const phrases = ['0729',
    'Пара закрывается только своими числами (0729)',
    'блок',
    'пункт или абзац',
    'своими числами',
    'pair-facts',
    '9/9',
    'pair-facts-binding',
    '6/6',
    'без чисел своего тега',
    '5/6',
    '4/6',
    'v<previous>'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const firstItem = lines.findIndex((line) => /^-\s+\*\*/u.test(line));
  assert.ok(firstItem >= 0, 'в разделе нет пунктов списка');
  assert.ok(lines[firstItem].includes('Пара закрывается только своими числами (0729)'),
    'первый пункт раздела — не 0729: ' + lines[firstItem]);
});

test('выпуск: живая пара 1.0.122 подтверждена числами в своём пункте', () => {
  const marker = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19 — проверка проведена'));
  assert.ok(marker, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.19 — проверка проведена»');
  const item = flatItem(itemAt(lines.indexOf(marker)));
  const phrases = ['pair-smoke', '8/8', 'gate', '77/77', 'v' + PREVIOUS,
    'версии 2.8.19 / 2.8.19 / ' + PREVIOUS,
    'shadow 0',
    'установка из ассета 999446',
    'хост 14.12 18:27:09',
    'node-check',
    'janitor-1',
    'verdict: ok',
    '7/7',
    'plugin:session-gc',
    'deleteDays 14',
    'dryRun: false',
    '00:30',
    '14.12.2026'];
  for (const phrase of phrases) assert.ok(item.includes(phrase), 'в пункте живой пары нет: ' + phrase);
  assert.ok(flat.includes('скрипт разрешается из каталога плагина по стабильной ссылке'),
    'в пункте пары нет стабильной ссылки на скрипт');
});

test('выпуск: живой janitor-1 без записи назван числами', () => {
  const marker = lines.find((row) => row.includes('Живой janitor-1 без записи'));
  assert.ok(marker, 'нет строки «Живой janitor-1 без записи»');
  const item = flatItem(itemAt(lines.indexOf(marker)));
  for (const phrase of ['739 сессий', '621 субагентская', '440 930 900 байт',
    'к переносу 0', 'перенесено 0']) {
    assert.ok(item.includes(phrase), 'в пункте живого janitor-1 нет: ' + phrase);
  }
});

test('выпуск: «Что не проверено» названо честно', () => {
  const marker = lines.find((row) => row.includes('Что не проверено'));
  assert.ok(marker, 'нет строки «Что не проверено»');
  const item = flatItem(itemAt(lines.indexOf(marker)));
  for (const phrase of ['Первая реальная уборка', '15.12 00:30',
    'запись, перенос, удаление', 'отчёт после неё',
    'промпт 1.0.118', 'валидатор 1.0.119', 'на живом', 'окна 15.12']) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
});

test('выпуск: маркеры пар — прошлая проверена, текущая ожидается', () => {
  const done = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19 — проверка проведена'));
  assert.ok(done, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.19 — проверка проведена»');
  const doneItem = itemAt(lines.indexOf(done));
  assert.match(doneItem, /14\.12\.2026/u, 'в проверенной паре ' + PREVIOUS + ' нет даты 14.12.2026');
  const skipped = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /14\.12\.2026/u, 'в историческом маркере 2.8.18 нет даты 14.12.2026');
  assert.equal(doneItem.includes('2.8.18'), false, 'маркер 2.8.18 попал в пункт claim 2.8.19');
  assert.notEqual(doneItem, skippedItem, 'claim 2.8.19 и исторический маркер 2.8.18 — один пункт');
  const waiting = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.19 — проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + VERSION + ' + 2.8.19 — проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /14\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты запроса 14.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false, 'в ожидании пары есть числа: ' + waitingItem);
  const wrong = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19') && row.includes('проверка ожидается'));
  assert.equal(wrong, undefined, 'маркер ожидания называет проверенную пару: ' + wrong);
});

test('выпуск: включает всё из предыдущего и тарбол', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS), 'нет строки «Включает всё из ' + PREVIOUS + '»');
  assert.ok(section.includes('releases/download/v' + VERSION + '/dsh-project-graph-' + VERSION + '.tgz'),
    'раздел не называет тарбол выпуска');
  assert.ok(flat.includes('Тарбол'), 'раздел не называет тарбол словом');
});

test('выпуск: исторический долг', () => {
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
  assert.match(debt, /счёт пары привязан к блоку, но не к строкам/iu,
    'в долге нет оговорки про привязку счёта пары к блоку');
  assert.match(debt, /следующая\s+итерация/u, 'в долге нет следующей итерации привязки к строкам');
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
