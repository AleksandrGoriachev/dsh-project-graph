/**
 * Текущий выпуск: уже принятая 0762 (служебные сессии спавна: привязка к
 * Workspace и исключение из binding) и живые факты 1.0.135 (публикация
 * 1.0.135, живая пара 1.0.135 + 0.9.45 + 2.8.26, ожидание пары 1.0.136).
 * Тест берёт версию из имени файла и манифеста, требует, чтобы раздел был
 * первым и выше 1.0.135, проверяет смысл и числа всех пунктов notes, маркеры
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
  assert.equal(PREVIOUS, '1.0.135', 'предыдущий раздел не 1.0.135: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: вводный абзац — 0762, публикация 1.0.135, живая пара 1.0.135, включает всё из 1.0.135', () => {
  const firstItem = lines.findIndex((row) => /^-\s+\*\*/u.test(row));
  assert.ok(firstItem > 0, 'в разделе нет пунктов списка');
  const intro = flatItem(lines.slice(0, firstItem).join('\n'));
  for (const phrase of ['Выпуск ' + VERSION, 'уже принятую 0762',
    'публикация 1.0.135',
    'живая пара 1.0.135 + 0.9.45 + 2.8.26 — 8/8',
    'Включает всё из 1.0.135']) {
    assert.ok(intro.includes(phrase), 'во вводном абзаце нет: ' + phrase);
  }
});

test('выпуск: 0762 — причина Ungrouped/binding, attachCreatedSession, serviceSessionId, фильтр и P2', () => {
  const item = itemOf('0762 — служебные сессии спавна');
  for (const phrase of ['0762 — служебные сессии спавна: привязка к Workspace и исключение из binding.',
    'кросс-воркспейсный `project_graph_spawn`',
    'служебную сессию-родителя в корне узла',
    'не входит в Workspace', '`has no provider/model`', 'Ungrouped',
    '`bindSessions` выбирает её как свежую не-child сессию → coordinator',
    '`timekeeper-target`, digest и уведомления уходят в неё',
    '`attachCreatedSession` через `workspaceRegistry.resolveByPath(cwd).attachSession(id)`',
    'сбой только `warn`', '`serviceSessionId` в run-фактах',
    '`bindSessions`/`attributeSessions` исключают id',
    '`lib/service-session.js`', '`lib/spawn.js`', '`lib/live.js`',
    '`test/service-session.test.mjs`', 'C1–C7 зелёные',
    '`SERVICE SESSION TEST OK: 10/10`',
    '`lib/spawn.js` 2001 ≤ 2083', '`lib/live.js` 992 ≤ 1000',
    'P2 (lifecycle/очистка/скрытие/relay без модели) — follow-up',
    'инцидент был на другом компьютере (Windows, DSH 0.3.0-rc.4, плагин 1.0.134)',
    'на живом хосте 0762 не проверялся']) {
    assert.ok(item.includes(phrase), 'в пункте 0762 нет: ' + phrase);
  }
});

test('выпуск: публикация 1.0.135 — tag, id, ассет, HTTP 200, sha256, штамп, release-verify', () => {
  const item = itemOf('Публикация 1.0.135');
  for (const phrase of ['Публикация 1.0.135', 'tag `v1.0.135` на e6154455',
    'GitHub id 489816222', '`dsh-project-graph-1.0.135.tgz` 1011533',
    'HTTP 200',
    'sha256 `ac4d2e2d1ab2b047e5d5743b1c0d9bd6fbc7f2bf9df11e4660b02a86cd0bcff6`',
    'штамп 77/77', 'release-verify 6/6']) {
    assert.ok(item.includes(phrase), 'в пункте публикации 1.0.135 нет: ' + phrase);
  }
  assert.equal(/pair-smoke/iu.test(item), false, 'в публикации 1.0.135 есть pair-smoke');
});

test('выпуск: 1.0.135 на живом — DSH 0.3.0-rc.3, пара 8/8, gate 77/77, панель на тихой сессии', () => {
  const item = itemOf('1.0.135 на живом');
  for (const phrase of ['1.0.135 на живом', 'DSH 0.3.0-rc.3', 'Node 24.24.0',
    '20.12 17:33:46', 'процесс 1524663',
    '1.0.135 + 0.9.45 + 2.8.26 — 8/8', 'gate 77/77 на `v1.0.135`',
    '§9 allow (F1–F6)', 'shadow 0', 'версии 2.8.26 / 2.8.26 / 1.0.135',
    '`node-check` janitor-1 — ok 7/7',
    'coordination/pair-smoke-live-1135-2826.log',
    'Панель Structure на тихой сессии отрисована',
    'Structure 12/17', 'pageerror 0',
    '`running`-сессии остаётся отдельным']) {
    assert.ok(item.includes(phrase), 'в пункте 1.0.135 на живом нет: ' + phrase);
  }
});

test('выпуск: «Что не проверено» — установка/рестарт, живая пара 1.0.136, 0762 на живом, панель и P2', () => {
  const item = itemOf('Что не проверено');
  for (const phrase of ['Что не проверено',
    'Установка и рестарт хоста под ' + VERSION,
    'живая пара ' + VERSION + ' + 0.9.45 + 2.8.26',
    '0762 на живом Windows-хосте (DSH 0.3.0-rc.4) и на DSH 0.3.0-rc.3',
    'наблюдение панели Structure в `running`-сессии',
    'P2 (lifecycle/очистка/скрытие/relay без модели) — не сделано']) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
});

test('выпуск: «Известные базовые падения» — 25 из 380, branch/model-unavailable, наборы', () => {
  const item = itemOf('Известные базовые падения');
  for (const phrase of ['Известные базовые падения',
    '21.12 tester-1', '25 из 380', '`branch`/model-unavailable',
    '`exchange-delivery` 1/7', '`spawn` 70/140',
    '`structure-validator` 1/42', '`task-preflight` 5/5',
    'набор 0762 `service-session` 10/10',
    'после его добавления полный прогон не повторялся']) {
    assert.ok(item.includes(phrase), 'в «Известные базовые падения» нет: ' + phrase);
  }
});

test('выпуск: маркеры пар — 2.8.18 и 2.8.23 не ожидаются, 1.0.134 и 1.0.135 проверены, текущая ожидается без чисел', () => {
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
    'для 1.0.135 остался маркер ожидания');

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

  const claim135Line = lines.find((row) => row.includes('Пара 1.0.135 + 2.8.26 — проверка проведена'));
  assert.ok(claim135Line, 'нет строки «Пара 1.0.135 + 2.8.26 — проверка проведена»');
  const claim135Item = flatItem(itemAt(lines.indexOf(claim135Line)));
  for (const phrase of ['Пара 0.9.45 + 2.8.26:', 'pair-smoke', '8/8', 'gate', '77/77', 'на `v1.0.135`',
    '§9 allow', 'F1–F6', 'shadow 0', 'версии 2.8.26 / 2.8.26 / 1.0.135',
    'хост 20.12 17:33:46', 'node-check', 'janitor-1', 'ok 7/7',
    'coordination/pair-smoke-live-1135-2826.log']) {
    assert.ok(claim135Item.includes(phrase), 'в пункте 1.0.135 + 2.8.26 нет: ' + phrase);
  }
  assert.equal(claim135Item.includes(VERSION), false,
    'claim 1.0.135 + 2.8.26 содержит версию текущего выпуска: ' + claim135Item);

  const waitingLine = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.26 — проверка ожидается'));
  assert.ok(waitingLine, 'нет строки «Пара ' + VERSION + ' + 2.8.26 — проверка ожидается»');
  const waitingItem = flatItem(itemAt(lines.indexOf(waitingLine)));
  assert.match(waitingItem, /22\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты 22.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false,
    'в ожидании пары ' + VERSION + ' есть лишние числа: ' + waitingItem);

  const markers = [skipped218Item, skipped223Item, claim224Item, claim226Item, claim135Item, waitingItem];
  assert.equal(new Set(markers).size, markers.length, 'маркеры пар должны быть отдельными пунктами');
});

test('выпуск: панель Structure не названа проверенной', () => {
  const noDots = flat.replace(/\./gu, ' ');
  assert.equal(/Structure[\s\S]{0,120}проверен/iu.test(noDots), false,
    'в notes есть утверждение, что панель Structure проверена');
  assert.equal(/Панель\s+Structure\s*:/u.test(section), false,
    'в notes есть снятые с живого данные панели Structure');
});

test('выпуск: включает всё из 1.0.135, 0762 и тарбол', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS),
    'нет строки «Включает всё из ' + PREVIOUS + '»');
  assert.ok(section.includes('0762'), 'раздел не называет 0762');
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
  const url = 'https://github.com/AleksandrGoriachev/dsh-project-graph/' + tarball;
  for (const [name, text] of [['README.md', readme], ['docs/INSTALL-STORE.md', install]]) {
    assert.ok(text.includes(VERSION), name + ' не называет ' + VERSION);
    assert.ok(text.includes(tarball), name + ' не ссылается на тарбол ' + VERSION);
    assert.ok(text.includes(url), name + ' не содержит полную ссылку тарбола ' + VERSION);
    for (const phrase of ['engines.dsh >=0.2.2-rc.5 <0.4.0',
      'DSH 0.2.2-rc.5 — 0.3.0-rc.4', 'Node.js 24.22.3+']) {
      assert.ok(text.includes(phrase), name + ' не содержит строку совместимости: ' + phrase);
    }
  }
  assert.ok(readme.includes('pnpm add ' + url), 'README не содержит команду pnpm add с тарболом');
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
