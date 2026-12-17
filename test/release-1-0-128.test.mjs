/**
 * Текущий выпуск: живые факты 16–17.12 на 1.0.127 — публикация, рестарт, живая
 * пара 1.0.127 + 2.8.19, scoped-уборка, оба окна tester-1 и два окна Critic.
 * Код плагина не меняется: выпуск включает всё из 1.0.127. Тест берёт версию
 * из имени файла и манифеста, требует, чтобы раздел был первым и выше 1.0.127,
 * проверяет числа и фразы всех пунктов notes, маркеры пар (claim предыдущей пары
 * с числами в одном пункте, ожидание текущей без claim), «Что не проверено»,
 * тарбол, исторический долг и README/INSTALL.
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

/** Индекс строки-пункта, начинающейся с «- » и содержащей фразу. */
function itemIndexOf(needle) {
  const at = lines.findIndex((row) => /^-\s+/u.test(row) && row.includes(needle));
  assert.ok(at >= 0, 'нет пункта «' + needle + '»');
  return at;
}

/** Текст пункта по фразе-маркеру, пробелы сведены к одному. */
function itemOf(needle) {
  return flatItem(itemAt(itemIndexOf(needle)));
}

/** Экранирование версии для RegExp. */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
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
  assert.equal(PREVIOUS, '1.0.127', 'предыдущий раздел не 1.0.127: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: вводный абзац — код плагина не меняется, включает всё из 1.0.127', () => {
  const firstItem = lines.findIndex((row) => /^-\s+\*\*/u.test(row));
  assert.ok(firstItem > 0, 'в разделе нет пунктов списка');
  const intro = flatItem(lines.slice(0, firstItem).join('\n'));
  for (const phrase of ['Живые факты 16–17.12', 'Код плагина не меняется',
    'включает всё из 1.0.127']) {
    assert.ok(intro.includes(phrase), 'во вводном абзаце нет: ' + phrase);
  }
});

test('выпуск: живые факты 16–17.12 — публикация, рестарт, пара, перекрытие, останов', () => {
  const item = itemOf('Живые факты 16–17.12');
  for (const phrase of ['1.0.127 опубликован', 'id 484789687', '1007863', 'HTTP 200',
    'tag v1.0.127', 'f02d1d68', '16.12 18:51:50', 'в памяти 1.0.127',
    'живая пара 1.0.127 + 2.8.19', '8/8', 'gate 77/77', 'на дереве v1.0.127',
    'версии 2.8.19 / 2.8.19 / 1.0.127', 'shadow 0', 'ассет 1007863',
    'node-check', 'janitor-1', 'verdict ok', '7/7', 'session-gc.mjs',
    '1.0.125 и 1.0.126', '484029162', '484309270', 'ассеты 1001335 и 1002760',
    'перекрыты 1.0.127', 'по отсутствию рестарта',
    'останов 17.12 04:00–07:00', 'opencode/deepseek-v4.1-flash', 'timekeeper']) {
    assert.ok(item.includes(phrase), 'в живых фактах нет: ' + phrase);
  }
});

test('выпуск: уборка 17.12 00:30 — scoped-числа и замечание UTC', () => {
  const item = itemOf('Уборка 17.12 00:30');
  for (const phrase of ['первый scoped-прогон', '0741', 'Сессий было 24', '14,3 МБ',
    'к переносу 1', 'субагентских 21', 'защищены', 'перенесено в карантин 1',
    '2,4 МБ', 'удалено 0', 'стало 23', '11,9 МБ', '2 записи', '377,2 МБ',
    'сверка с диском 1:1', 'режим ЗАПИСЬ', 'state done', 'attempt 1',
    '2026-12-16', 'dayOf', 'toISOString',
    '17.12 00:30 MSK = 16.12 21:30 UTC', 'не регрессия 0741']) {
    assert.ok(item.includes(phrase), 'в пункте уборки нет: ' + phrase);
  }
});

test('выпуск: Tester — окна 16.12 error и 17.12 done с числами', () => {
  const item = itemOf('Tester: окна 16.12 и 17.12');
  for (const phrase of ['tester-1 16.12 03:30 и 04:00', 'error по форме',
    'валидатор 1.0.119 тогда не засчитан', 'tester-1 17.12 03:30 на 1.0.127',
    'done', 'attempt 1', 'glm-5.3-flash', '«Вердикт: pass · 363/363»',
    'сводка отдельными строками', 'лог 363/363', 'validateTesterVerdict',
    'ok:true', 'log {tests:363, pass:363}',
    'валидатор 1.0.119 на живом засчитан', '(0736/0739)']) {
    assert.ok(item.includes(phrase), 'в пункте Tester нет: ' + phrase);
  }
});

test('выпуск: Critic — два зелёных окна подряд', () => {
  const item = itemOf('Critic: два зелёных окна подряд');
  for (const phrase of ['Critic 16.12 01:32', 'done', 'промпт 1.0.118',
    'Critic 17.12 01:32 на 1.0.127', 'attempt 1', 'gpt-6-luna',
    'docs/critic/2026-12-17.md', '19 строк', '## Итог дня', '4 раздела',
    'без шапки и рассуждений', 'второе done-окно подряд']) {
    assert.ok(item.includes(phrase), 'в пункте Critic нет: ' + phrase);
  }
});

test('выпуск: «Что не проверено» — только пара, рестарт и движок', () => {
  const item = itemOf('Что не проверено');
  for (const phrase of ['Живая пара ' + VERSION + ' + 2.8.19',
    'рестарт хоста под ' + VERSION,
    'движок workflow 2.8.20', 'run-tmp в verify/red',
    'прямые прогоны критериев пока льют `/tmp`']) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
  assert.equal(/tester-1/u.test(item), false,
    'в «Что не проверено» назван tester-1: ' + item);
  assert.equal(/уборщик/iu.test(item), false,
    'в «Что не проверено» назван уборщик: ' + item);
});

test('выпуск: маркеры пар — claim предыдущей пары, ожидание текущей без claim', () => {
  const claimCurrent = new RegExp('Пара\\s+' + escapeRegExp(VERSION)
    + '\\s*\\+\\s*2\\.8\\.\\d+\\s*[—–-]\\s*проверка\\s+проведена', 'u');
  assert.equal(claimCurrent.test(section), false,
    'в разделе есть claim «проверка проведена» для пары ' + VERSION);

  const skipped = lines.find((row) => row.includes('Пара ' + PREVIOUS
    + ' + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /16\.12\.2026/u, 'в маркере 2.8.18 нет даты 16.12.2026');
  assert.equal(skippedItem.includes('проверка ожидается'), false,
    '«не ожидается» засчитано как ожидание: ' + skippedItem);

  const claim = lines.find((row) => row.includes('Пара ' + PREVIOUS
    + ' + 2.8.19 — проверка проведена'));
  assert.ok(claim, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.19 — проверка проведена»');
  const claimItem = flatItem(itemAt(lines.indexOf(claim)));
  for (const phrase of ['pair-smoke', '8/8', 'gate', '77/77', 'на дереве v1.0.127',
    '1007863', '18:51:50', 'node-check', 'janitor-1', 'verdict ok', '7/7',
    'shadow 0']) {
    assert.ok(claimItem.includes(phrase), 'в пункте «проверка проведена» нет: ' + phrase);
  }

  const waiting = lines.find((row) => row.includes('Пара ' + VERSION
    + ' + 2.8.19 — проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + VERSION + ' + 2.8.19 — проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /17\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты 17.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false,
    'в ожидании пары есть числа: ' + waitingItem);

  assert.notEqual(skippedItem, claimItem, 'маркеры 2.8.18 и проведённой пары — один пункт');
  assert.notEqual(claimItem, waitingItem, 'проведённая и ожидаемая пары — один пункт');
  assert.notEqual(skippedItem, waitingItem, 'маркеры 2.8.18 и ожидания — один пункт');
});

test('выпуск: включает всё из предыдущего и тарбол', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS),
    'нет строки «Включает всё из ' + PREVIOUS + '»');
  assert.ok(section.includes('Код плагина не меняется'),
    'раздел не говорит, что код плагина не меняется');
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
  assert.match(debt, /2\.8\.20/u, 'в долге нет движка workflow 2.8.20');
});

test('выпуск: README и INSTALL называют выпуск и тарбол', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const install = fs.readFileSync(path.join(ROOT, 'docs', 'INSTALL-STORE.md'), 'utf8');
  const tarball = 'dsh-project-graph-' + VERSION + '.tgz';
  for (const text of [readme, install]) {
    assert.ok(text.includes(VERSION), 'документ не называет ' + VERSION);
    assert.ok(text.includes('releases/download/v' + VERSION + '/' + tarball),
      'документ не ссылается на тарбол');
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
