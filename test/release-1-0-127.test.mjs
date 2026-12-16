/**
 * Текущий выпуск: строгая адресация и изоляция (0738 + 0740 + 0741 + 0739).
 * Обмен не доставляет чужим сессиям, таймкипер пишет только своему
 * координатору, уборщик чистит только свой воркспейс, вердикт тестера понимает
 * несколько сводок. Notes честно фиксируют живые факты 16.12 и список
 * непроверенного; claim «проверка проведена» для 1.0.126 и текущего в разделе
 * нет — только маркеры ожидания. Тест берёт версию из имени файла и манифеста,
 * проверяет первый раздел notes и раздел выше предыдущего (1.0.126), задания
 * 0738/0740/0741/0739 с числами и мутациями, живые факты, «Что не проверено»,
 * маркеры пар, «Включает всё из 1.0.126», тарбол, исторический долг и
 * README/INSTALL.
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
  assert.equal(PREVIOUS, '1.0.126', 'предыдущий раздел не 1.0.126: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: 0738 + 0740 — строгая адресация, щит обмена и таймкипера', () => {
  const phrases = ['0738', '0740',
    'Строгая адресация: обмен, таймкипер и id сессии',
    '[object Object]',
    'String(handle.sessionId || handle.session || handle.id)',
    'при объектном `.session`',
    'structure--162', 'structure--165', '06dd96f0', 'workflow--165',
    'lib/exchange-guard.js',
    'foreignSession(sessionId, root)',
    'session_projcache',
    'skip:foreign-session',
    'удаляет запись pending',
    '`exchange-pass` не вызывает `sendViaHandle`/`controller.prompt`',
    'журнал delivered пишет реальный id сессии',
    'sessionIdOf',
    'exchange-ack',
    'exchange-foreign-session',
    '6/6',
    'мутации 5/6, 5/6, 5/6',
    'lib/session-address.js',
    'belongsToRoot',
    'addressIdOf',
    'isValidAddressId',
    'cwd известен → внутри root',
    'cwd нет → activity/presenceOk',
    'иначе false',
    '`lib/exchange-ack.js` не менялся',
    'scheduler, exchange-watch, exchange-presence, exchange-pending-pass, exchange-archive, digest, index',
    'coordinatorHandle',
    'все 7 путей',
    'sessionId === addressIdOf',
    'remembered с невалидным id забывается',
    'валидная память per-root принимается как presenceOk',
    'известный чужой cwd отвергается',
    'timekeeper-activate',
    'refusalOf',
    'deliverToHandle',
    'runNotice и deliverLate',
    'session-address',
    'timekeeper-idle-target',
    '5/5',
    'timekeeper-target.json',
    'default-workspace-2ea496c2', 'dsh-project-graph-3b14d836', 'arduino-sim-4fc329b2',
    'sessionId: "[object Object]"',
    'запись 09:00:04',
    'сессия workflow 95940d1f',
    '«останов включён с 09:00»',
    'deliveredVia session'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const firstItem = lines.findIndex((line) => /^-\s+\*\*/u.test(line));
  assert.ok(firstItem >= 0, 'в разделе нет пунктов списка');
  assert.ok(lines[firstItem].includes('0738') && lines[firstItem].includes('0740'),
    'первый пункт раздела — не 0738 + 0740: ' + lines[firstItem]);
});

test('выпуск: 0741 — уборщик чистит только свой воркспейс', () => {
  const phrases = ['0741',
    'Уборщик чистит только свой воркспейс',
    'Scoped-план/apply/карантин',
    'lib/janitor-scope.js',
    'projectKey',
    'DSH-кодирования',
    'сепараторы → «-»',
    '~XXXX',
    '--slug--',
    'janitor-run',
    'DSH_WORKSPACE_ROOT=path.resolve(root)',
    'session-gc.mjs',
    'scope = env или `process.cwd()`',
    'глобального режима нет',
    'collectPlan',
    '<home>/sessions/<key>',
    'readTrash/purge',
    '<day>/<key>',
    'applyPlan',
    'foreign-workspace',
    'чистит только свой key',
    'janitor-workspace-scope',
    '7/7',
    'мутации 4/7, 6/7, 5/7',
    'janitor-1 (default-workspace)',
    '774 сессии',
    '461,2 МБ',
    '24 сессии',
    'dsh-project-graph 612', 'arduino-sim 28', 'tv-calculator 27'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
});

test('выпуск: 0739 — вердикт тестера при нескольких сводках', () => {
  const phrases = ['0739',
    'Вердикт тестера при нескольких сводках',
    'lib/tester-verdict.js',
    'logSummaries',
    'все пары tests/pass по порядку',
    'inline ℹ-цитаты',
    'TESTS FAILED: K из M',
    'tests=M, pass=M-K',
    'plain — фолбэк',
    'validateTesterVerdict',
    'совпадении ХОТЯ БЫ с одной парой',
    'check.log',
    'ошибка с числами вердикта и всех сводок',
    'голый fail требует сводку',
    'parseLogSummary',
    'последнее вхождение',
    'Сводка в отчёте — только итогового полного прогона',
    'строки ℹ точечных',
    'приведи эту строку дословно',
    'lib/scheduler.js',
    '1877',
    'tester-verdict-multi-run',
    '8/8',
    'мутации 6/8, 5/8, 7/8'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
});

test('выпуск: живые факты 16.12 — честно', () => {
  const marker = lines.find((row) => row.includes('Живые факты 16.12'));
  assert.ok(marker, 'нет строки «Живые факты 16.12»');
  const item = flatItem(itemAt(lines.indexOf(marker)));
  for (const phrase of ['1.0.125 опубликован', '484029162', '1001335', 'HTTP 200',
    'tag v1.0.125', 'ff43520f',
    '1.0.126 опубликован', '484309270', '1002760', 'tag v1.0.126', '520772a2',
    '1.0.126 установлен в профиль', 'хост в памяти 1.0.124', '00:45:40',
    'живая пара 1.0.125/1.0.126', 'ждёт рестарта',
    '1.0.124 + 2.8.19', '8/8', 'gate 77/77', 'v1.0.124', '1001243',
    '00:02:32', 'node-check 7/7',
    'первая реальная', '16.12 00:30', 'режим ЗАПИСЬ', 'state done',
    '774 сессии', '461,2 МБ', 'к переносу 0', 'перенесено 0', 'удалено 0',
    'стало 774', 'тогда без scope',
    'Critic 01:32', 'done', 'промпт 1.0.118',
    'tester-1 03:30 и 04:00', 'error по форме', 'п. 0736/0739', 'числа верны',
    'валидатор 1.0.119', 'не засчитан', 'ждём окно done']) {
    assert.ok(item.includes(phrase), 'в живых фактах нет: ' + phrase);
  }
});

test('выпуск: «Что не проверено» названо честно', () => {
  const marker = lines.find((row) => row.includes('Что не проверено'));
  assert.ok(marker, 'нет строки «Что не проверено»');
  const item = flatItem(itemAt(lines.indexOf(marker)));
  for (const phrase of ['Живые пары 1.0.125, ' + PREVIOUS + ', ' + VERSION, 'окно `tester-1` до `done`',
    'отчёт уборщика 17.12 00:30', 'scoped', 'строкой защищённых субагентских',
    'движок workflow 2.8.20', 'run-tmp в verify/red',
    'рестарт хоста под ' + PREVIOUS + '/' + VERSION]) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
});

test('выпуск: маркеры пар — 2.8.18 не ожидается, 1.0.126 и текущий ожидаются', () => {
  assert.equal(section.includes('проверка проведена'), false,
    'в разделе есть claim «проверка проведена» — пары 1.0.126 не было');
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
  assert.equal(/\d/u.test(withoutFacts(waitingNextItem)), false, 'в ожидании пары есть числа: ' + waitingNextItem);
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
