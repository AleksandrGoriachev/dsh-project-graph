/**
 * Текущий выпуск 1.0.126: вердикт тестера больше не зависит от оформления цитаты
 * сводки (0736). `parseLogSummary` читает `ℹ tests`/`ℹ pass` внутри строки
 * (бэктики/фраза), последнее вхождение, строки `#` игнорирует; строка драйвера
 * `TESTS FAILED: K из M` → tests=M, pass=M-K (25 из 358 → 358 и 333) при
 * отсутствии ℹ-цитат, приоритет у ℹ. `parseVerdict` принимает голый `fail`
 * (цитата сводки обязательна); `fail · 333/358` ok, `fail · 25/358` при драйвере —
 * отказ расхождения, голый `pass` — нет вердикта. `reportBodyOf`: граница — строка
 * ЦЕЛИКОМ вердикт; промпт тестера — строка вердикта отдельная. Стражи
 * `tester-verdict-inline` 12/12, `tester-verdict` 12/12, `report-body` 8/8,
 * `report-body-verdict-label` 7/7; мутации 8 из 12, 11 из 12, 9 из 12. Notes честно
 * фиксируют оба окна tester-1 16.12 и то, что валидатор 1.0.119 на живом пока не
 * засчитан. Тест берёт версию из имени файла и манифеста, проверяет первый раздел
 * notes и раздел выше предыдущего (1.0.125), маркеры пар, «Включает всё из 1.0.125»,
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

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('выпуск: версия из имени файла = манифест, раздел первый и выше предыдущего', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.125', 'предыдущий раздел не 1.0.125: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: 0736 — вердикт тестера: цитаты в строке, сводка драйвера, чистая строка', () => {
  const phrases = ['0736',
    'Вердикт тестера: цитаты в строке, сводка драйвера, чистая строка вердикта',
    'parseLogSummary',
    'ℹ tests',
    'ℹ pass',
    'внутри строки',
    'последнее вхождение',
    'строки `#`',
    'TESTS FAILED: 25 из 358',
    '358',
    '333',
    'приоритет у них',
    'parseVerdict',
    'голый fail',
    'голый pass',
    'чистая строка вердикта',
    'report-body',
    'lib/scheduler.js',
    '1877 строк',
    'строка вердикта отдельная',
    'ℹ последнего набора за итог не выдавать',
    '12-я строка',
    'tester-verdict-inline',
    'tester-verdict',
    'report-body-verdict-label',
    '12/12',
    '8/8',
    '7/7',
    '8 из 12',
    '11 из 12',
    '9 из 12'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const firstItem = lines.findIndex((line) => /^-\s+\*\*/u.test(line));
  assert.ok(firstItem >= 0, 'в разделе нет пунктов списка');
  assert.ok(lines[firstItem].includes('0736'),
    'первый пункт раздела — не 0736: ' + lines[firstItem]);
  const guard = flatItem(itemAt(firstItem));
  assert.ok(guard.includes('parseLogSummary'), 'первый пункт не называет parseLogSummary');
  assert.ok(guard.includes('(25 из 358 → tests 358, pass 333)'), 'пункт не называет числа драйвера');
  assert.ok(guard.includes('голая-целиком'), 'пункт не называет голую строку вердикта');
});

test('выпуск: оба окна tester-1 16.12 — честно', () => {
  const marker = lines.find((row) => row.includes('Оба окна tester-1 16.12'));
  assert.ok(marker, 'нет строки «Оба окна tester-1 16.12»');
  const item = flatItem(itemAt(lines.indexOf(marker)));
  for (const phrase of ['03:30', '04:00', 'error', 'числа верны', '363/363',
    'Verdict: fail', '39 строк', '11 строк рассуждений', '12-й', '12-я строка',
    '7m42s', 'TESTS FAILED: 25 из 358',
    'model-unavailable', '0194', '53/53', '4/4', 'не засчитан', 'done']) {
    assert.ok(item.includes(phrase), 'в окнах tester-1 нет: ' + phrase);
  }
});

test('выпуск: Critic 01:32 — done', () => {
  const marker = lines.find((row) => row.includes('Critic 01:32'));
  assert.ok(marker, 'нет строки «Critic 01:32»');
  const item = flatItem(itemAt(lines.indexOf(marker)));
  for (const phrase of ['done', 'промпт 1.0.118', 'state: done', 'attempt 1',
    'docs/critic/2026-12-16.md', '## Итог дня', 'четыре раздела']) {
    assert.ok(item.includes(phrase), 'в пункте Critic нет: ' + phrase);
  }
});

test('выпуск: первая уборка 00:30 названа числами', () => {
  const marker = lines.find((row) => row.includes('Первая уборка 00:30'));
  assert.ok(marker, 'нет строки «Первая уборка 00:30»');
  const item = flatItem(itemAt(lines.indexOf(marker)));
  for (const phrase of ['state: done', 'режим ЗАПИСЬ', '774', '461,2',
    'к переносу по сроку 0', 'перенесено 0', 'удалено 0', 'стало 774',
    'карантин хранит 1', '2026-12-11']) {
    assert.ok(item.includes(phrase), 'в пункте уборки нет: ' + phrase);
  }
});

test('выпуск: живая пара 1.0.124 — числа и первая попытка', () => {
  const marker = lines.find((row) => row.includes('Живая пара 1.0.124'));
  assert.ok(marker, 'нет строки «Живая пара 1.0.124»');
  const item = flatItem(itemAt(lines.indexOf(marker)));
  for (const phrase of ['pair-smoke', '8/8', 'gate', '77/77', 'v1.0.124',
    '2.8.19 / 2.8.19 / 1.0.124', 'shadow 0', '1001243', '00:02:32',
    'node-check', '7/7', '00:04', '3/8', 'не дефект продукта']) {
    assert.ok(item.includes(phrase), 'в пункте живой пары нет: ' + phrase);
  }
});

test('выпуск: «Что не проверено» названо честно', () => {
  const marker = lines.find((row) => row.includes('Что не проверено'));
  assert.ok(marker, 'нет строки «Что не проверено»');
  const item = flatItem(itemAt(lines.indexOf(marker)));
  for (const phrase of ['tester-1', 'до `done`', 'живая пара 1.0.125 и 1.0.126',
    '17.12 00:30', 'строкой защищённых', '0734']) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
});

test('выпуск: маркеры пар — 2.8.18 не ожидается, 1.0.125 и 1.0.126 ожидаются', () => {
  assert.equal(section.includes('проверка проведена'), false,
    'в разделе есть claim «проверка проведена» — пары 1.0.125 не было');
  const claim = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19 — проверка проведена'));
  assert.equal(claim, undefined, 'в выпуске есть claim пары ' + PREVIOUS + ': ' + claim);
  const skipped = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /16\.12\.2026/u, 'в маркере 2.8.18 нет даты 16.12.2026');
  assert.equal(skippedItem.includes('проверка ожидается'), false,
    '«не ожидается» засчитано как ожидание: ' + skippedItem);
  const waiting = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19 — проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.19 — проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /16\.12\.2026/u, 'в ожидании пары ' + PREVIOUS + ' нет даты запроса 16.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false, 'в ожидании пары есть числа: ' + waitingItem);
  const waitingNext = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.19 — проверка ожидается'));
  assert.ok(waitingNext, 'нет строки «Пара ' + VERSION + ' + 2.8.19 — проверка ожидается»');
  const waitingNextItem = itemAt(lines.indexOf(waitingNext));
  assert.match(waitingNextItem, /16\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты запроса 16.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingNextItem)), false, 'в ожидании пары ' + VERSION + ' есть числа: ' + waitingNextItem);
  assert.notEqual(skippedItem, waitingItem, 'маркеры 2.8.18 и 2.8.19 — один пункт');
  assert.notEqual(waitingItem, waitingNextItem, 'маркеры предыдущего и текущего выпуска — один пункт');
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
  assert.match(debt, /2\.8\.20/u, 'в долге нет движка workflow 2.8.20');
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
