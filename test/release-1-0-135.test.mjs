/**
 * Текущий выпуск: уже принятые 0757–0760 и живые факты 1.0.134 (публикация
 * 1.0.134, пары 1.0.134 + 2.8.24 и 1.0.134 + 2.8.26, ожидание новой пары).
 * Тест берёт версию из имени файла и манифеста, требует, чтобы раздел был
 * первым и выше 1.0.134, проверяет смысл и числа всех пунктов notes, маркеры
 * пар, «Что не проверено», «Известные базовые падения», тарбол, исторический
 * долг и README/INSTALL. Claim «проверка проведена» для текущей пары и
 * утверждение, что панель Structure проверена, запрещены.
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
  assert.equal(PREVIOUS, '1.0.134', 'предыдущий раздел не 1.0.134: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: вводный абзац — 0757–0760, живая пара 1.0.134, публикация 1.0.134, включает всё из 1.0.134', () => {
  const firstItem = lines.findIndex((row) => /^-\s+\*\*/u.test(row));
  assert.ok(firstItem > 0, 'в разделе нет пунктов списка');
  const intro = flatItem(lines.slice(0, firstItem).join('\n'));
  for (const phrase of ['Выпуск ' + VERSION, '0757–0760',
    'живая пара 1.0.134 + 0.9.45 + 2.8.26 — 8/8',
    'публикация 1.0.134', 'Включает всё из 1.0.134']) {
    assert.ok(intro.includes(phrase), 'во вводном абзаце нет: ' + phrase);
  }
});

test('выпуск: 0757 — таймкипер, оба набора, ENOENT и лишний start, отклонение с --deviation', () => {
  const item = itemOf('0757 — таймкипер');
  for (const phrase of ['0757 — таймкипер: доставка 7/7 и гарантированный 8/8.',
    '`timekeeper-delivery` 7/7', '`timekeeper-guaranteed` 8/8', 'ENOENT',
    'автоизоляция временных корней', '`PG_RUNS_DIR`', '0554 сохранён',
    'явный `runsDir` главнее всего', 'обычные корни не задеты',
    'догоняющий catch-up', 'только для первого ещё не записанного `start`',
    'с живой сессией догон работает как раньше', '«только живой handle»',
    '`timekeeper-multi-model` (4/6)', '`--deviation`', 'Timekeeper monitor не менялся']) {
    assert.ok(item.includes(phrase), 'в пункте 0757 нет: ' + phrase);
  }
});

test('выпуск: 0758 — presence, 20 из 25 partial, cwd из кэша сессии, exchange-watch 102/102', () => {
  const item = itemOf('0758 — presence-доставка');
  for (const phrase of ['0758 — presence-доставка: cwd из кэша сессии, partial называет причину.',
    'В окне 18.12–19.12 20 из 25 записей', '`structure`/`exchange`', 'были `partial`',
    '`wake.reason: presence`', '`wake.target` живой сессии',
    '`cwdSource`/`agentCwd`', 'отсутствовали', '`lib/exchange-pass.js`',
    '`handle.cwd`', 'DSH 0.3.0', '`readSessionCwd(wake.target)`',
    '`lib/exchange-cwd.js`', '`done`/`cwdSource: session`/',
    '`agentCwd`/`cwdMismatch`',
    '`partial` с причиной в `message`', 'C1–C7 зелёные', '`exchange-watch` 102/102',
    'исторические записи не переписывались']) {
    assert.ok(item.includes(phrase), 'в пункте 0758 нет: ' + phrase);
  }
});

test('выпуск: 0759 — изоляция runsDir и PG_RUNS_DIR, 25 из 379, branch/model-unavailable', () => {
  const item = itemOf('0759 — тест изоляции runsDir');
  for (const phrase of ['0759 — тест изоляции runsDir учитывает PG_RUNS_DIR драйвера.',
    'После 0757', 'непустой `PG_RUNS_DIR` законно главнее автоизоляции (0554)',
    '`test/api-graph-runtime.test.mjs`', '`tools/test.mjs`', 'задаёт каждому набору',
    '`API GRAPH RUNTIME FAILED: 6/7`',
    'сохранение/сброс/восстановление `PG_RUNS_DIR`', '`<root>/pg-runs-isolated`',
    'product-код не менялся', 'C1–C5 зелёные', '25 из 379',
    '`branch`/model-unavailable']) {
    assert.ok(item.includes(phrase), 'в пункте 0759 нет: ' + phrase);
  }
});

test('выпуск: 0760 — устаревшая c1 удалена, usage c2…c7, c2–c7 не менялись', () => {
  const item = itemOf('0760 — устаревшая проверка review-ребра c1');
  for (const phrase of ['0760 — устаревшая проверка review-ребра c1 удалена.',
    '`checks/0198-review-receipts.mjs`', 'убраны функция c1', 'запись в actions',
    'строка в шапке и usage', 'usage — `c2…c7`',
    'старый вызов `c1` даёт usage и exit 2', 'c2–c7 не менялись', 'C1–C6 зелёные',
    'red C1 на базе доказан', '`docs/tasks/0198/**` не тронуты']) {
    assert.ok(item.includes(phrase), 'в пункте 0760 нет: ' + phrase);
  }
});

test('выпуск: публикация 1.0.134 — tag, id, ассет, HTTP 200, штамп, release-verify', () => {
  const item = itemOf('Публикация 1.0.134');
  for (const phrase of ['Публикация 1.0.134', 'tag `v1.0.134` на 332e1bad',
    'GitHub id 488225350', '`dsh-project-graph-1.0.134.tgz` 1010499',
    'HTTP 200',
    'sha256 `1e4d9270758bd0f6134956f8c8d37cbb2f294861d8f16552e3b907eae3672a0b`',
    'штамп 77/77', 'release-verify 6/6']) {
    assert.ok(item.includes(phrase), 'в пункте публикации 1.0.134 нет: ' + phrase);
  }
  assert.equal(/pair-smoke/iu.test(item), false, 'в публикации 1.0.134 есть pair-smoke');
});

test('выпуск: 1.0.134 на живом — обе пары с числами, стартами, gate 77/77 и логами', () => {
  const item = itemOf('1.0.134 на живом');
  for (const phrase of ['1.0.134 на живом', 'DSH 0.3.0-rc.3', 'Node 24.24.0',
    '18.12 22:42:30', 'процесс 1010982',
    '1.0.134 + 0.9.43 + 2.8.24 — 8/8', 'gate 77/77 на `v1.0.134`',
    '§9 allow (F1–F6)', 'shadow 0', 'версии 2.8.24 / 2.8.24 / 1.0.134',
    '`node-check` janitor-1 — ok 7/7',
    'coordination/pair-smoke-live-1134-2824.log', '19.12 23:05:43',
    'процесс 1284667', '1.0.134 + 0.9.45 + 2.8.26 — 8/8',
    'версии 2.8.26 / 2.8.26 / 1.0.134', '`node-check` janitor-1 — ok 7/7',
    'coordination/pair-smoke-live-1134-2826.log']) {
    assert.ok(item.includes(phrase), 'в пункте 1.0.134 на живом нет: ' + phrase);
  }
  assert.equal(/Structure/iu.test(item), false,
    'в пункте 1.0.134 на живом заявлена панель Structure');
});

test('выпуск: «Что не проверено» — установка/рестарт, живая пара, панель Structure на 0.9.45', () => {
  const item = itemOf('Что не проверено');
  for (const phrase of ['Что не проверено',
    'Установка и рестарт хоста под ' + VERSION,
    'живая пара ' + VERSION + ' + 0.9.45 + 2.8.26',
    'панель Structure на 0.9.45',
    'остаётся открытым до повторной проверки на спокойной сессии']) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
});

test('выпуск: «Известные базовые падения» — 25 из 379 и исправленные 0757 timekeeper', () => {
  const item = itemOf('Известные базовые падения');
  for (const phrase of ['Известные базовые падения',
    'Полный прогон `node tools/test.mjs` — 25 из 379',
    'средовые/исторические падения', '`branch`/model-unavailable',
    '0194 точечно зелёный', '`timekeeper-delivery` (2/7)',
    '`timekeeper-guaranteed` (5/8)', 'исправлены 0757']) {
    assert.ok(item.includes(phrase), 'в «Известные базовые падения» нет: ' + phrase);
  }
});

test('выпуск: маркеры пар — 2.8.18 и 2.8.23 не ожидаются, 1.0.134 проверена дважды, текущая ожидается без чисел', () => {
  const claim = (version) => new RegExp('Пара\\s+' + escapeRegExp(version)
    + '\\s*\\+\\s*2\\.8\\.\\d+\\s*[—–-]\\s*проверка\\s+проведена', 'u');
  const waiting = (version) => new RegExp('Пара\\s+' + escapeRegExp(version)
    + '\\s*\\+\\s*2\\.8\\.\\d+\\s*[—–-]\\s*проверка\\s+ожидается', 'u');
  assert.equal(claim(VERSION).test(section), false,
    'в разделе есть claim «проверка проведена» для пары ' + VERSION);
  const anyClaim = new RegExp('Пара\\s+' + escapeRegExp(VERSION)
    + '\\s*\\+\\s*2\\.8\\.\\d+[^\\n]*проверен', 'u');
  assert.equal(anyClaim.test(section), false,
    'в разделе есть утверждение «проверена» для пары ' + VERSION);
  assert.equal(claim(PREVIOUS).test(section), true,
    'в разделе нет claim «проверка проведена» для пары ' + PREVIOUS);
  assert.equal(waiting(PREVIOUS).test(section), false,
    'для 1.0.134 остался маркер ожидания');

  const skipped218 = lines.find((row) => row.includes('Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped218, 'нет строки «Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается»');
  const skipped218Item = flatItem(itemAt(lines.indexOf(skipped218)));
  assert.match(skipped218Item, /18\.12\.2026/u, 'в маркере 2.8.18 нет даты 18.12.2026');
  assert.equal(skipped218Item.includes('проверка ожидается'), false,
    '«не ожидается» засчитано как ожидание: ' + skipped218Item);

  const skipped223 = lines.find((row) => row.includes('Пара 1.0.134 + 2.8.23 — отдельной проверки не ожидается'));
  assert.ok(skipped223, 'нет строки «Пара 1.0.134 + 2.8.23 — отдельной проверки не ожидается»');
  const skipped223Item = flatItem(itemAt(lines.indexOf(skipped223)));
  assert.match(skipped223Item, /18\.12\.2026/u, 'в маркере 2.8.23 нет даты 18.12.2026');
  assert.equal(skipped223Item.includes('проверка ожидается'), false,
    '«не ожидается» засчитано как ожидание: ' + skipped223Item);

  const claim224Line = lines.find((row) => row.includes('Пара 1.0.134 + 2.8.24 — проверка проведена'));
  assert.ok(claim224Line, 'нет строки «Пара 1.0.134 + 2.8.24 — проверка проведена»');
  const claim224Item = flatItem(itemAt(lines.indexOf(claim224Line)));
  for (const phrase of ['Пара 0.9.43 + 2.8.24:', 'pair-smoke', '8/8', 'gate', '77/77', 'на `v1.0.134`',
    '§9 allow', 'F1–F6', 'shadow 0', 'версии 2.8.24 / 2.8.24 / 1.0.134',
    'хост 18.12 22:42:30', 'node-check', 'janitor-1', 'ok 7/7',
    'coordination/pair-smoke-live-1134-2824.log']) {
    assert.ok(claim224Item.includes(phrase), 'в пункте 1.0.134 + 2.8.24 нет: ' + phrase);
  }
  assert.equal(claim224Item.includes(VERSION), false,
    'claim 1.0.134 + 2.8.24 содержит версию текущего выпуска: ' + claim224Item);

  const claim226Line = lines.find((row) => row.includes('Пара 1.0.134 + 2.8.26 — проверка проведена'));
  assert.ok(claim226Line, 'нет строки «Пара 1.0.134 + 2.8.26 — проверка проведена»');
  const claim226Item = flatItem(itemAt(lines.indexOf(claim226Line)));
  for (const phrase of ['Пара 0.9.45 + 2.8.26:', 'pair-smoke', '8/8', 'gate', '77/77', 'на `v1.0.134`',
    '§9 allow', 'F1–F6', 'shadow 0', 'версии 2.8.26 / 2.8.26 / 1.0.134',
    'хост 19.12 23:05:43', 'node-check', 'janitor-1', 'ok 7/7',
    'coordination/pair-smoke-live-1134-2826.log']) {
    assert.ok(claim226Item.includes(phrase), 'в пункте 1.0.134 + 2.8.26 нет: ' + phrase);
  }
  assert.equal(claim226Item.includes(VERSION), false,
    'claim 1.0.134 + 2.8.26 содержит версию текущего выпуска: ' + claim226Item);

  const waitingLine = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.26 — проверка ожидается'));
  assert.ok(waitingLine, 'нет строки «Пара ' + VERSION + ' + 2.8.26 — проверка ожидается»');
  const waitingItem = flatItem(itemAt(lines.indexOf(waitingLine)));
  assert.match(waitingItem, /20\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты 20.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false,
    'в ожидании пары ' + VERSION + ' есть лишние числа: ' + waitingItem);

  const markers = [skipped218Item, skipped223Item, claim224Item, claim226Item, waitingItem];
  assert.equal(new Set(markers).size, markers.length, 'маркеры пар должны быть отдельными пунктами');
});

test('выпуск: панель Structure не названа проверенной', () => {
  const noDots = flat.replace(/\./gu, ' ');
  assert.equal(/Structure[\s\S]{0,120}проверен/iu.test(noDots), false,
    'в notes есть утверждение, что панель Structure проверена');
  assert.equal(/Панель\s+Structure\s*:/u.test(section), false,
    'в notes есть снятые с живого данные панели Structure');
});

test('выпуск: включает всё из 1.0.134, 0757–0760 и тарбол', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS),
    'нет строки «Включает всё из ' + PREVIOUS + '»');
  assert.ok(section.includes('0757–0760'), 'раздел не называет 0757–0760');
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
