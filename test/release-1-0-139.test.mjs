/**
 * Текущий выпуск: уже принятые 0770 (ревизионные квитанции: legacy без Rev =
 * Rev 1, Rev в accept/join/disconnect, приглашения по текущей ревизии) и 0783
 * (0770 R2: legacy-квитанция без Rev = Rev 1 в панельной read-модели), факты
 * публикации 1.0.138 и проверенной живой пары 1.0.138 + 0.9.45 + 2.8.26.
 * Тест берёт версию из имени файла и манифеста, требует, чтобы раздел был
 * первым и выше 1.0.138, проверяет смысл и числа всех пунктов notes, маркеры
 * пар, «Что не проверено», «Известные базовые падения», тарбол, исторический
 * долг и README/INSTALL. Claim «проверка проведена» для текущей пары,
 * утверждение, что панель Structure проверена, и упоминания 1.1.0/0772–0780
 * запрещены.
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
  assert.equal(PREVIOUS, '1.0.138', 'предыдущий раздел не 1.0.138: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: вводный абзац — 0770, 0783, публикация 1.0.138, включает всё из 1.0.138', () => {
  const firstItem = lines.findIndex((row) => /^-\s+\*\*/u.test(row));
  assert.ok(firstItem > 0, 'в разделе нет пунктов списка');
  const intro = flatItem(lines.slice(0, firstItem).join('\n'));
  for (const phrase of ['Выпуск ' + VERSION, '0770', '0783',
    'публикации 1.0.138', 'Включает всё из 1.0.138']) {
    assert.ok(intro.includes(phrase), 'во вводном абзаце нет: ' + phrase);
  }
});

test('выпуск: 0770 — ревизионные квитанции: legacy = Rev 1, Rev в accept/join/disconnect, приглашения, файлы и тесты', () => {
  const item = itemOf('0770 — ревизионные квитанции');
  for (const phrase of ['0770 — ревизионные квитанции.',
    '`readLetterHead` читает `Rev`',
    'legacy-письмо без `Rev` = `Rev 1`',
    '`accept`/`join`/`disconnect` пишут `Rev` текущей ревизии',
    '`accepted`/`disconnected` старой `Rev` не действуют',
    'идемпотентность только в пределах текущей `Rev`',
    'после `disconnect` текущей `Rev` новый `accept` пишет новую квитанцию',
    'Новая `Rev` приглашает всех участников без ответа именно на эту `Rev`',
    '`update`, меняющий состав и поднимающий `Rev`, приглашает всех участников',
    'Чужие контракты и папки не учитываются',
    '`lib/api/exchange-identity.js`', '`lib/api/exchange-folders.js`',
    '`lib/api/folder-save.js`', '`docs/exchange-format.md`',
    '`test/exchange-revision-receipt.test.mjs`', '`test/invitation.test.mjs`',
    '`test/api.test.mjs`',
    'новый тест 6/6', '`invitation` 6/6', '`api` 249/249',
    'C1–C6 зелёные', 'size-guard 0', 'publish-clean OK']) {
    assert.ok(item.includes(phrase), 'в пункте 0770 нет: ' + phrase);
  }
});

test('выпуск: 0783 — 0770 R2: legacy = Rev 1 в read-модели, invited/причина, файлы и тесты, UI NOT RUN', () => {
  const item = itemOf('0783 — 0770 R2');
  for (const phrase of ['0783 — 0770 R2: legacy без `Rev` = `Rev 1` в панельной read-модели.',
    '`staleReceipt(rev, contractRev)` трактует legacy-квитанцию (`null`) как `Rev 1`',
    'при `contractRev > 1` она устарела, при `contractRev = 1` действует',
    'явный `Rev` и `contractRev = 0` сравниваются по-прежнему',
    '`staleReceiptReason` для legacy называет `Rev 1`',
    '`lib/exchange-folders.js`', '`test/exchange-legacy-receipt.test.mjs`',
    '`test/exchange-watch.test.mjs`',
    'новый тест 5/5', '`exchange-watch` 102/102, `exchange-folders` 4/4',
    'size-guard 0', 'publish-clean OK',
    'UI-скриншот **NOT RUN**',
    'настоящими HTTP-образами `/api/exchange` и `/api/graph` на temp-фикстуре',
    '`states.workflow: "invited"`', 'причина `Rev 1 < 2`',
    'read-модель проверена']) {
    assert.ok(item.includes(phrase), 'в пункте 0783 нет: ' + phrase);
  }
});

test('выпуск: публикация 1.0.138 — tag, id, published, ассет, HTTP 200, sha256, штамп, release-verify, staging, release-doctor', () => {
  const item = itemOf('Публикация 1.0.138');
  for (const phrase of ['Публикация 1.0.138', 'tag `v1.0.138` на `b82dc55c`',
    'GitHub id 493135527', 'published 2026-12-22T16:07:25Z',
    '`dsh-project-graph-1.0.138.tgz` 1019001', 'HTTP 200',
    'sha256 `1fdc5aa885b1a8ba518d0333b2923019b4d5af38a819eacd3457b5a827737c0b`',
    'штамп 77/77 на `b82dc55c`', 'release-verify 6/6', 'staging `7cec4b2`',
    'release-doctor --check — 1.0.138, запрещено 0']) {
    assert.ok(item.includes(phrase), 'в пункте публикации 1.0.138 нет: ' + phrase);
  }
  assert.equal(/pair-smoke/iu.test(item), false, 'в публикации 1.0.138 есть pair-smoke');
});

test('выпуск: живая пара 1.0.138 + 0.9.45 + 2.8.26 — 8/8, gate, §9, shadow, версии, хост, node-check, API', () => {
  const item = itemOf('Пара 1.0.138 + 2.8.26 — проверка проведена');
  for (const phrase of ['Пара 1.0.138 + 2.8.26 — проверка проведена.',
    'Пара 0.9.45 + 2.8.26:', '`pair-smoke` 8/8',
    'coordination/pair-smoke-live-1138-2826.log', '/tmp/st1138',
    '`gate` 77/77 на `v1.0.138`', '§9 allow (F1–F6)', 'shadow 0',
    'версии 2.8.26 / 2.8.26 / 1.0.138',
    '`node-check` janitor-1 — ok 7/7',
    '`/workflow/api/status` — 0.9.45 / 2.8.26',
    '`/project-graph/api/status` — 1.0.138 / graphVersion 1',
    'хост перезапущен 22.12 19:27:42 (процесс 2550507)',
    '0767/0768 отдельно на живом не проверялись',
    '`origin:\'side\'` в UI вживую не проверялся',
    'реальная миграция FineTuning не выполнялась']) {
    assert.ok(item.includes(phrase), 'в пункте живой пары 1.0.138 нет: ' + phrase);
  }
});

test('выпуск: «Что не проверено» — установка/рестарт, живая пара текущего выпуска, миграция, панель и P2', () => {
  const item = itemOf('Что не проверено');
  for (const phrase of ['Что не проверено',
    'Установка и рестарт хоста под ' + VERSION,
    'живая пара ' + VERSION + ' + 0.9.45 + 2.8.27',
    'реальная миграция FineTuning',
    'наблюдение панели Structure в `running`-сессии',
    '0764/0767 на Windows-хосте (DSH 0.3.0-rc.4) и на DSH 0.3.0-rc.3',
    'P2 (lifecycle/архивация/очистка/подавление relay и no-provider-model ходов) — не сделано']) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
});

test('выпуск: «Известные базовые падения» — 4/5, 70/140, release-notes-accuracy, task-accept preAccept', () => {
  const item = itemOf('Известные базовые падения');
  for (const phrase of ['Известные базовые падения',
    '`test/exchange-folder-regression.test.mjs` — 4/5',
    'Windows-пути `C:\\Users`/`C:\\inetpub` на POSIX',
    '`test/spawn.test.mjs` — 70/140 `model-unavailable` в среде агента',
    '`release-notes-accuracy` исторически красный: 2/3',
    '`task-accept` regress preAccept — исторический warn-долг по старым задачам']) {
    assert.ok(item.includes(phrase), 'в «Известные базовые падения» нет: ' + phrase);
  }
});

test('выпуск: маркеры пар — скипы, 1.0.134/1.0.135/1.0.137/1.0.138 проверены, текущая ожидается без чисел', () => {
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
  for (const version of ['1.0.134', '1.0.135', '1.0.137', '1.0.138']) {
    assert.equal(claim(version).test(section), true,
      'в разделе нет claim «проверка проведена» для пары ' + version);
  }
  assert.equal(claim('1.0.136').test(section), false,
    'в разделе есть claim «проверка проведена» для пары 1.0.136');
  for (const version of ['1.0.135', '1.0.136', '1.0.137', '1.0.138']) {
    assert.equal(waiting(version).test(section), false,
      'для ' + version + ' остался маркер ожидания');
  }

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

  const skip136Line = lines.find((row) => row.includes('Пара 1.0.136 + 2.8.26 — не проверялась, заменена 1.0.137'));
  assert.ok(skip136Line, 'нет строки «Пара 1.0.136 + 2.8.26 — не проверялась, заменена 1.0.137»');
  const skip136Item = flatItem(itemAt(lines.indexOf(skip136Line)));
  assert.match(skip136Item, /22\.12\.2026/u, 'в маркере 1.0.136 нет даты 22.12.2026');
  assert.equal(skip136Item.includes('проверка проведена'), false,
    '1.0.136 названа проверенной: ' + skip136Item);
  assert.equal(skip136Item.includes('проверка ожидается'), false,
    'у 1.0.136 остался маркер ожидания: ' + skip136Item);

  const claim137Line = lines.find((row) => row.includes('Пара 1.0.137 + 2.8.26 — проверка проведена'));
  assert.ok(claim137Line, 'нет строки «Пара 1.0.137 + 2.8.26 — проверка проведена»');
  const claim137Item = flatItem(itemAt(lines.indexOf(claim137Line)));
  for (const phrase of ['Пара 0.9.45 + 2.8.26:', 'pair-smoke', '8/8',
    'coordination/pair-smoke-live-1137-2826.log', 'gate', '77/77', 'на `v1.0.137`',
    '§9 allow', 'F1–F6', 'shadow 0', 'версии 2.8.26 / 2.8.26 / 1.0.137',
    'хост 22.12 13:59:39', 'node-check', 'janitor-1', 'ok 7/7',
    'API 0.9.45 / 1.0.137 / engine 2.8.26']) {
    assert.ok(claim137Item.includes(phrase), 'в пункте 1.0.137 + 2.8.26 нет: ' + phrase);
  }
  assert.equal(claim137Item.includes(VERSION), false,
    'claim 1.0.137 + 2.8.26 содержит версию текущего выпуска: ' + claim137Item);

  const claim138Line = lines.find((row) => row.includes('Пара 1.0.138 + 2.8.26 — проверка проведена'));
  assert.ok(claim138Line, 'нет строки «Пара 1.0.138 + 2.8.26 — проверка проведена»');
  const claim138Item = flatItem(itemAt(lines.indexOf(claim138Line)));
  for (const phrase of ['Пара 0.9.45 + 2.8.26:', 'pair-smoke', '8/8',
    'coordination/pair-smoke-live-1138-2826.log', 'gate', '77/77', 'на `v1.0.138`',
    '§9 allow', 'F1–F6', 'shadow 0', 'версии 2.8.26 / 2.8.26 / 1.0.138',
    'node-check', 'janitor-1', 'ok 7/7']) {
    assert.ok(claim138Item.includes(phrase), 'в пункте 1.0.138 + 2.8.26 нет: ' + phrase);
  }
  assert.equal(claim138Item.includes(VERSION), false,
    'claim 1.0.138 + 2.8.26 содержит версию текущего выпуска: ' + claim138Item);

  const waitingLine = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.27 — проверка ожидается'));
  assert.ok(waitingLine, 'нет строки «Пара ' + VERSION + ' + 2.8.27 — проверка ожидается»');
  const waitingItem = flatItem(itemAt(lines.indexOf(waitingLine)));
  assert.match(waitingItem, /25\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты 25.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false,
    'в ожидании пары ' + VERSION + ' есть лишние числа: ' + waitingItem);

  const markers = [skipped218Item, skipped223Item, claim224Item, claim226Item, claim135Item,
    skip136Item, claim137Item, claim138Item, waitingItem];
  assert.equal(new Set(markers).size, markers.length, 'маркеры пар должны быть отдельными пунктами');
});

test('выпуск: панель Structure не названа проверенной', () => {
  const noDots = flat.replace(/\./gu, ' ');
  assert.equal(/Structure[\s\S]{0,120}проверен/iu.test(noDots), false,
    'в notes есть утверждение, что панель Structure проверена');
  assert.equal(/Панель\s+Structure\s*:/u.test(section), false,
    'в notes есть снятые с живого данные панели Structure');
});

test('выпуск: включает всё из 1.0.138, 0770, 0783, ключи состава и тарбол', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS),
    'нет строки «Включает всё из ' + PREVIOUS + '»');
  assert.ok(section.includes('0770'), 'раздел не называет 0770');
  assert.ok(section.includes('0783'), 'раздел не называет 0783');
  for (const key of ['0482', '0478', '0485', '0486', '0487', '0489',
    '0498', '0547', '0549', '0553', '0559', '0561', '0562']) {
    assert.ok(section.includes(key), 'в разделе нет ключа состава ' + key);
  }
  assert.ok(section.includes('releases/download/v' + VERSION + '/dsh-project-graph-' + VERSION + '.tgz'),
    'раздел не называет тарбол выпуска');
  assert.ok(flat.includes('Тарбол'), 'раздел не называет тарбол словом');
});

test('выпуск: 1.1.0 и задачи 0772–0780 не входят в раздел', () => {
  assert.equal(section.includes('1.1.0'), false, 'в разделе ' + VERSION + ' упомянут 1.1.0');
  for (const id of ['0772', '0773', '0774', '0775', '0776', '0777', '0778', '0779', '0780']) {
    assert.equal(section.includes(id), false, 'в разделе ' + VERSION + ' упомянута задача ' + id);
  }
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
