/**
 * Текущий выпуск: скрипт уборки сессий — часть плагина (0696), защита уборки
 * не берётся из плана (0698, 0699, 0700).
 * Тест пришпилен к выпуску: версия — из имени файла, литерала версии нет
 * (release-doctor). Проверяет: манифест и первый раздел notes называют
 * выпуск, раздел выше предыдущего; 0696 — модуль и CLI в поставке, встроенный
 * путь из каталога плагина, защиту субагентских, неархивных и активных,
 * карантин по сроку и каталоги-даты, удалённые `--prune` и `--home`;
 * 0698, 0699, 0700 — защиту из данных, перечитывание реестра, возраст дня,
 * обход содержимого дня, цель внутри карантина, источник внутри хранилища,
 * срок и текущую сессию из входа применения, атакующие стражи; живую пару
 * 1.0.113 на хосте (8/8, 77 из 77, версии, хост 08:17:25, shadow без цифр,
 * 0 расхождений, ассет 977377); маркеры пар; «Включает всё из 1.0.114»;
 * исторический долг с остаточным вектором `plan.now`; README и INSTALL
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

/** Числа 8/8 и 77 из 77 — без слов pair-smoke/gate/shadow на строке с числом. */
function assertNumbersSeparate() {
  for (const row of lines.filter((line) => /8\s*\/\s*8|77 из 77/u.test(line))) {
    assert.equal(/pair-smoke|\bgate\b|shadow/iu.test(row), false, 'число на строке со словом: ' + row);
  }
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('выпуск: версия из имени файла = манифест, раздел первый и выше 1.0.114', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.114', 'предыдущий раздел не 1.0.114: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: 0696 — скрипт уборки сессий — часть плагина', () => {
  const phrases = ['0696',
    'Скрипт уборки сессий — часть плагина (0696)',
    'janitor-gc',
    'session-gc',
    'список `files`',
    'публикуемый список',
    'каталоге установленного плагина',
    'внешних местах',
    'субагентские',
    'не переносятся',
    'не удаляются',
    'неархивные',
    'активные',
    'свежий замок',
    'недавняя запись',
    'текущая сессия',
    'карантин',
    'только по сроку',
    'каталоги-даты',
    '--prune',
    '--home',
    'удалены из кода'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
});

test('выпуск: защита уборки не берётся из плана (0698, 0699, 0700)', () => {
  const phrases = ['0698', '0699', '0700',
    'Защита уборки не берётся из плана (0698, 0699, 0700)',
    'applyPlan',
    'перечитывает реестр',
    'с диска',
    'возраст дня карантина',
    'обходит содержимое дня',
    'цель переноса',
    'принадлежность карантину',
    'только внутри хранилища',
    'срок хранения',
    'только из явного входа применения',
    'атакующими стражами',
    'подложный план',
    'archivedIds',
    'quarantineDays',
    'идентификаторы',
    'подложные даты'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
});

test('выпуск: пара предыдущего выпуска проверена на живом хосте', () => {
  const line = lines.find((row) => row.includes('Пара 1.0.113 + 2.8.19 — проверена на живом хосте:**'));
  assert.ok(line, 'нет строки «Пара 1.0.113 + 2.8.19 — проверена на живом хосте»');
  const item = itemAt(lines.indexOf(line));
  assert.ok(item.includes('v1.0.113'), 'нет дерева тега v1.0.113');
  assert.ok(item.includes('версии 2.8.19 / 2.8.19 / 1.0.113'), 'нет строки версий пары');
  assert.match(item, /12\.12\.2026/u, 'нет даты живой проверки');
  assert.match(item, /08:17:25/u, 'нет времени проверки на хосте');
  assert.ok(item.split(/\r?\n/u).some((row) => /8\s*\/\s*8/u.test(row)), 'нет числа 8/8');
  assert.ok(item.split(/\r?\n/u).some((row) => /77 из 77/u.test(row)), 'нет числа 77 из 77');
  const shadow = item.split(/\r?\n/u).find((row) => /shadow/iu.test(row));
  assert.ok(shadow, 'нет строки shadow');
  assert.equal(/\d/u.test(shadow), false, 'цифра на строке shadow: ' + shadow);
  assert.ok(item.includes('0 расхождений'), 'нет «0 расхождений»');
  assert.ok(section.includes('977377'), 'нет установки из ассета 977377');
  assertNumbersSeparate();
});

test('выпуск: маркеры пар — ожидание текущего выпуска, без лишних чисел', () => {
  const skipped = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании 2.8.18 нет даты запроса');
  assert.equal(/\d/u.test(withoutFacts(skippedItem)), false, 'в ожидании 2.8.18 есть числа: ' + skippedItem);
  const waiting = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.19 — проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + VERSION + ' + 2.8.19 — проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании 2.8.19 нет даты запроса');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false, 'в ожидании 2.8.19 есть числа: ' + waitingItem);
  const wrong = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19') && row.includes('проверка ожидается'));
  assert.equal(wrong, undefined, 'маркер ожидания называет проверенную пару: ' + wrong);
});

test('выпуск: включает всё из предыдущего, тарбол и исторический долг', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS), 'нет строки «Включает всё из ' + PREVIOUS + '»');
  assert.ok(section.includes('releases/download/v' + VERSION + '/dsh-project-graph-' + VERSION + '.tgz'),
    'раздел не называет тарбол выпуска');
  const at = section.indexOf('### Исторический долг');
  assert.ok(at >= 0, 'нет «### Исторический долг»');
  const debt = section.slice(at);
  assert.match(debt, /0467/u, 'в долге нет строки про 0467');
  assert.match(debt, /14 222/u, 'в долге нет распила клиента: 14 222 строки');
  assert.match(debt, /при норме 1000/u, 'в долге нет нормы 1000 строк');
  assert.match(debt, /документ 0674/u, 'в долге нет плана нарезки 0674');
  assert.match(debt, /release-notes-accuracy/u, 'в долге нет исторического release-notes-accuracy');
  assert.match(debt, /915/u, 'в долге нет 915 строк');
  assert.match(debt, /965/u, 'в долге нет 965 строк');
  assert.match(debt, /plan\.now/u, 'в долге нет остаточного вектора plan.now');
  assert.match(debt, /applyPlan/u, 'в долге нет applyPlan — места остаточного вектора');
  assert.match(debt, /следующим патчем/u, 'в долге не сказано, что вектор закрывается следующим патчем');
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
