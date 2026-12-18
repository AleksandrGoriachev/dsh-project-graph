/**
 * Текущий выпуск: 0756 (отчёт критика без reasoning) и живые факты 18.12:
 * публикация 1.0.133, пара 1.0.133 + 2.8.20 — 8/8 на DSH 0.2.2-rc.5, пара
 * 1.0.133 + 0.9.42 + 2.8.23 — 8/8 на DSH 0.3.0-rc.3. Тест берёт версию из имени
 * файла и манифеста, требует, чтобы раздел был первым и выше 1.0.133,
 * проверяет смысл и числа всех пунктов notes, маркеры пар, «Что не проверено»,
 * «Известные базовые падения», тарбол, исторический долг и README/INSTALL.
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
  assert.equal(pkg.engines && pkg.engines.dsh, '>=0.2.2-rc.5 <0.4.0', 'engines.dsh изменён');
  assert.equal(pkg.engines && pkg.engines.node, '>=20', 'engines.node изменён');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.133', 'предыдущий раздел не 1.0.133: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: вводный абзац — 0756, пары 1.0.133, публикация 1.0.133, включает всё из 1.0.133', () => {
  const firstItem = lines.findIndex((row) => /^-\s+\*\*/u.test(row));
  assert.ok(firstItem > 0, 'в разделе нет пунктов списка');
  const intro = flatItem(lines.slice(0, firstItem).join('\n'));
  for (const phrase of ['Выпуск ' + VERSION, 'исправление 0756',
    'живая пара 1.0.133 + 2.8.20 — 8/8',
    'живая пара 1.0.133 + 0.9.42 + 2.8.23 — 8/8',
    'публикация 1.0.133', 'Включает всё из 1.0.133']) {
    assert.ok(intro.includes(phrase), 'во вводном абзаце нет: ' + phrase);
  }
});

test('выпуск: 0756 — reasoning исключён, отчёт в файле и письме, тесты и мутация названы', () => {
  const item = itemOf('0756 — отчёт критика без reasoning');
  for (const phrase of ['0756 — отчёт критика без reasoning.', '`lib/scheduler.js`',
    'content-блоки', '`settled.output`', '`type=reasoning`', 'DSH 0.3.0',
    'в ответе нет отчёта — только рассуждения',
    '`type=reasoning` при извлечении исключаются', 'строковый', '`settled`',
    'spawn/RunWatcher', 'timekeeper не тронуты',
    '`test/scheduler-reasoning-filter.test.mjs`', 'reasoning+text → done',
    '`docs/critic/<дата>.md`', 'письме', 'reasoning отсутствует',
    'reasoning-only → error', 'обычный text → done', 'ретраи прежние',
    'мутация со снятием фильтра — C1 краснеет',
    '`scheduler.test` 38/38', '`scheduled-report-firstline` 7/7']) {
    assert.ok(item.includes(phrase), 'в пункте 0756 нет: ' + phrase);
  }
});

test('выпуск: публикация 1.0.133 — tag, id, ассет, HTTP 200, штамп, release-verify', () => {
  const item = itemOf('Публикация 1.0.133');
  for (const phrase of ['Публикация 1.0.133', 'tag `v1.0.133` на 6bbe026a',
    'GitHub id 487803735', '`dsh-project-graph-1.0.133.tgz` 1010478',
    'HTTP 200', 'штамп 77/77', 'release-verify 6/6']) {
    assert.ok(item.includes(phrase), 'в пункте публикации 1.0.133 нет: ' + phrase);
  }
  assert.equal(/pair-smoke/iu.test(item), false, 'в публикации 1.0.133 есть pair-smoke');
});

test('выпуск: 1.0.133 на живом — DSH 0.2.2 и 0.3.0 с числами, панель Structure', () => {
  const item = itemOf('1.0.133 на живом');
  for (const phrase of ['1.0.133 на живом', 'DSH 0.2.2-rc.5',
    'рестарт 18.12 16:24:17', '1.0.133 + 2.8.20 — 8/8',
    'gate 77/77 на `v1.0.133`', '§9 allow', 'shadow 0',
    'версии 2.8.20 / 2.8.20 / 1.0.133', '`node-check` janitor-1 — ok 7/7',
    'coordination/pair-smoke-live-1133.log', '18.12 16:28',
    'DSH 0.3.0-rc.3', 'Node 24.24.0', 'рестарт 18.12 18:36:19',
    '1.0.133 + 2.8.23 — 8/8', 'версии 2.8.23 / 2.8.23 / 1.0.133',
    'плагин хоста 1.0.133', 'coordination/pair-smoke-live-1133-2823.log',
    '18.12 18:47', 'Панель Structure: 1.0.133 / 0.9.42', 'сборка 0685',
    '11 узлов/15 связей', 'pageerror 0']) {
    assert.ok(item.includes(phrase), 'в пункте 1.0.133 на живом нет: ' + phrase);
  }
});

test('выпуск: «Что не проверено» — живой critic, установка/рестарт, живая пара', () => {
  const item = itemOf('Что не проверено');
  for (const phrase of ['Что не проверено',
    'Живой плановый прогон `critic` после исправления',
    'окно 19.12 03:00', 'установка и рестарт хоста под ' + VERSION,
    'живая пара ' + VERSION + ' + 2.8.23']) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
  assert.equal(/tester-1/u.test(item), false,
    'в «Что не проверено» назван tester-1: ' + item);
});

test('выпуск: «Известные базовые падения» — timekeeper-delivery и timekeeper-guaranteed', () => {
  const item = itemOf('Известные базовые падения');
  for (const phrase of ['Известные базовые падения',
    '`timekeeper-delivery` (2/7)', '`timekeeper-guaranteed` (5/8)',
    'на базе 3345d9ea и на ' + VERSION, 'изоляции `PG_RUNS_DIR` (0554)',
    'к 0750 не относятся']) {
    assert.ok(item.includes(phrase), 'в «Известные базовые падения» нет: ' + phrase);
  }
});

test('выпуск: маркеры пар — 1.0.131+2.8.18 не ожидается, 1.0.133 проверена дважды, текущая ожидается без чисел', () => {
  const claim = (version) => new RegExp('Пара\\s+' + escapeRegExp(version)
    + '\\s*\\+\\s*2\\.8\\.\\d+\\s*[—–-]\\s*проверка\\s+проведена', 'u');
  const waiting = (version) => new RegExp('Пара\\s+' + escapeRegExp(version)
    + '\\s*\\+\\s*2\\.8\\.\\d+\\s*[—–-]\\s*проверка\\s+ожидается', 'u');
  assert.equal(claim(VERSION).test(section), false,
    'в разделе есть claim «проверка проведена» для пары ' + VERSION);
  assert.equal(claim(PREVIOUS).test(section), true,
    'в разделе нет claim «проверка проведена» для пары ' + PREVIOUS);
  assert.equal(waiting(PREVIOUS).test(section), false,
    'для 1.0.133 остался маркер ожидания');

  const skipped = lines.find((row) => row.includes('Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /18\.12\.2026/u, 'в маркере 2.8.18 нет даты 18.12.2026');
  assert.equal(skippedItem.includes('проверка ожидается'), false,
    '«не ожидается» засчитано как ожидание: ' + skippedItem);

  const claim220Line = lines.find((row) => row.includes('Пара 1.0.133 + 2.8.20 — проверка проведена'));
  assert.ok(claim220Line, 'нет строки «Пара 1.0.133 + 2.8.20 — проверка проведена»');
  const claim220Item = flatItem(itemAt(lines.indexOf(claim220Line)));
  for (const phrase of ['pair-smoke', '8/8', 'gate', '77/77', 'на `v1.0.133`',
    'версии 2.8.20 / 2.8.20 / 1.0.133', 'shadow 0', 'хост 16:24:17',
    'node-check', 'janitor-1', 'ok 7/7', '18.12 16:28']) {
    assert.ok(claim220Item.includes(phrase), 'в пункте 1.0.133 + 2.8.20 нет: ' + phrase);
  }
  assert.equal(claim220Item.includes(VERSION), false,
    'claim 1.0.133 + 2.8.20 содержит версию текущего выпуска: ' + claim220Item);

  const claim223Line = lines.find((row) => row.includes('Пара 1.0.133 + 2.8.23 — проверка проведена'));
  assert.ok(claim223Line, 'нет строки «Пара 1.0.133 + 2.8.23 — проверка проведена»');
  const claim223Item = flatItem(itemAt(lines.indexOf(claim223Line)));
  for (const phrase of ['pair-smoke', '8/8', 'gate', '77/77', 'на `v1.0.133`',
    '§9 allow', 'shadow 0', 'версии 2.8.23 / 2.8.23 / 1.0.133', 'хост 18:36:19',
    'node-check', 'janitor-1', 'ok 7/7', '18.12 18:47']) {
    assert.ok(claim223Item.includes(phrase), 'в пункте 1.0.133 + 2.8.23 нет: ' + phrase);
  }
  assert.equal(claim223Item.includes(VERSION), false,
    'claim 1.0.133 + 2.8.23 содержит версию текущего выпуска: ' + claim223Item);

  const waitingLine = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.23 — проверка ожидается'));
  assert.ok(waitingLine, 'нет строки «Пара ' + VERSION + ' + 2.8.23 — проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waitingLine));
  assert.match(waitingItem, /18\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты 18.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false,
    'в ожидании пары ' + VERSION + ' есть лишние числа: ' + waitingItem);

  assert.notEqual(skippedItem, claim220Item, 'маркеры 2.8.18 и 2.8.20 — один пункт');
  assert.notEqual(skippedItem, claim223Item, 'маркеры 2.8.18 и 2.8.23 — один пункт');
  assert.notEqual(skippedItem, waitingItem, 'маркеры 2.8.18 и ожидания текущей пары — один пункт');
  assert.notEqual(claim220Item, claim223Item, 'claims 2.8.20 и 2.8.23 — один пункт');
  assert.notEqual(claim220Item, waitingItem, '2.8.20 и ожидание текущей пары — один пункт');
  assert.notEqual(claim223Item, waitingItem, '2.8.23 и ожидание текущей пары — один пункт');
});

test('выпуск: включает всё из 1.0.133, исправление 0756 и тарбол', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS),
    'нет строки «Включает всё из ' + PREVIOUS + '»');
  assert.ok(section.includes('исправление 0756'),
    'раздел не называет исправление 0756');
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
});

test('выпуск: README и INSTALL называют выпуск, тарбол и диапазон DSH', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const install = fs.readFileSync(path.join(ROOT, 'docs', 'INSTALL-STORE.md'), 'utf8');
  const tarball = 'releases/download/v' + VERSION + '/dsh-project-graph-' + VERSION + '.tgz';
  for (const [name, text] of [['README.md', readme], ['docs/INSTALL-STORE.md', install]]) {
    assert.ok(text.includes(VERSION), name + ' не называет ' + VERSION);
    assert.ok(text.includes(tarball), name + ' не ссылается на тарбол ' + VERSION);
    for (const phrase of ['engines.dsh >=0.2.2-rc.5 <0.4.0',
      'DSH 0.2.2-rc.5 — 0.3.0-rc.4', 'Node.js 24.22.3+']) {
      assert.ok(text.includes(phrase), name + ' не содержит строку совместимости: ' + phrase);
    }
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
