/**
 * Текущий выпуск: уже принятая 0764 (служебные сессии спавна: доставка
 * адресату, legacy и видимость) и факты публикации 1.0.136. Тест берёт версию
 * из имени файла и манифеста, требует, чтобы раздел был первым и выше 1.0.136,
 * проверяет смысл и числа всех пунктов notes, маркеры пар, «Что не проверено»,
 * «Известные базовые падения», тарбол, исторический долг и README/INSTALL.
 * Claim «проверка проведена» для текущей и предыдущей пары и утверждение, что
 * панель Structure проверена, запрещены.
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
  assert.equal(PREVIOUS, '1.0.136', 'предыдущий раздел не 1.0.136: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: вводный абзац — 0764, публикация 1.0.136, включает всё из 1.0.136', () => {
  const firstItem = lines.findIndex((row) => /^-\s+\*\*/u.test(row));
  assert.ok(firstItem > 0, 'в разделе нет пунктов списка');
  const intro = flatItem(lines.slice(0, firstItem).join('\n'));
  for (const phrase of ['Выпуск ' + VERSION, 'уже принятую 0764',
    'факты публикации 1.0.136', 'Включает всё из 1.0.136']) {
    assert.ok(intro.includes(phrase), 'во вводном абзаце нет: ' + phrase);
  }
});

test('выпуск: 0764 — причина, serviceIdsFor/legacy, excludeSessionIds, origin side и P2', () => {
  const item = itemOf('0764 — служебные сессии спавна');
  for (const phrase of ['0764 — служебные сессии спавна: доставка адресату, legacy и видимость.',
    '1.0.136 исправил привязку к Workspace и фильтр `lib/live.js`',
    '`timekeeper-target`/`rememberTarget`, digest, exchange wake/presence, `runPass`',
    'шли через `pickLastActive` и выбирали служебную сессию',
    '15 legacy-записей `sessionSource:"created"` без `serviceSessionId` не распознавались',
    'новые сессии оставались untitled с ошибками',
    '`serviceIdsFor`/`serviceSessionIds`',
    'legacy `parentSession` из журнала ребёнка `session.v4.jsonl.zstd`',
    'миграция `serviceSessionId` через `noteRun`',
    '`excludeSessionIds` в `pickLastActive` и во всех выборах',
    'scheduler `coordinatorHandle`/`wakeAddressees`',
    'digest prompt/liveHandle',
    'exchange wake/presence/runPass',
    '`lib/live.js` уже исключал',
    '`origin:\'side\'` для новых служебных сессий через `createAgentOptions`/`resolveActivationParent`/`createSpawnAgent`',
    'скрывает в DSH 0.3.0; в 0.2.2-rc.5 видимость может остаться прежней',
    '`lib/service-session.js`', '`lib/scheduler.js`', '`lib/digest.js`',
    '`lib/exchange-watch.js`', '`lib/exchange-pass.js`', '`lib/spawn.js`',
    '`lib/index.js`', '`lib/api/exchange-routes.js`',
    '`test/service-session-routing.test.mjs`',
    'C1–C11 зелёные', 'новый тест 9/9', '`service-session` 10/10',
    'size-guard 0',
    'P2 (архивация/удаление после settled, подавление relay/no-provider-model ходов) — follow-up',
    'На живом Windows-хосте (DSH 0.3.0-rc.4) и на DSH 0.3.0-rc.3 0764 не проверялась']) {
    assert.ok(item.includes(phrase), 'в пункте 0764 нет: ' + phrase);
  }
});

test('выпуск: публикация 1.0.136 — tag, id, ассет, HTTP 200, sha256, штамп, release-verify, staging', () => {
  const item = itemOf('Публикация 1.0.136');
  for (const phrase of ['Публикация 1.0.136', 'tag `v1.0.136` на d1277619',
    'GitHub id 491992671', '`dsh-project-graph-1.0.136.tgz` 1014062',
    'HTTP 200',
    'sha256 `c5f075cb68a6749ba486dc78822ad8a24c4d7864402529f45e3129af20a5ab7e`',
    'штамп 77/77 на `d1277619`', 'release-verify 6/6', 'staging `44d0074`']) {
    assert.ok(item.includes(phrase), 'в пункте публикации 1.0.136 нет: ' + phrase);
  }
  assert.equal(/pair-smoke/iu.test(item), false, 'в публикации 1.0.136 есть pair-smoke');
});

test('выпуск: «Что не проверено» — установка/рестарт, обе пары, 0764 на живом, панель и P2', () => {
  const item = itemOf('Что не проверено');
  for (const phrase of ['Что не проверено',
    'Установка и рестарт хоста под ' + VERSION,
    'живая пара 1.0.136 + 0.9.45 + 2.8.26',
    'живая пара ' + VERSION + ' + 0.9.45 + 2.8.26',
    '0764 на живом Windows-хосте (DSH 0.3.0-rc.4) и на DSH 0.3.0-rc.3',
    'наблюдение панели Structure в `running`-сессии',
    'P2 (lifecycle/архивация/очистка/подавление relay и no-provider-model ходов) — не сделано']) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
});

test('выпуск: «Известные базовые падения» — 25 из 382, branch/model-unavailable, наборы', () => {
  const item = itemOf('Известные базовые падения');
  for (const phrase of ['Известные базовые падения',
    '22.12 tester-1', '25 из 382',
    '(базовая линия 25 из 380 + два новых набора 0762/0763)',
    '`branch`/model-unavailable', 'повтор идентичен',
    '0194 `anchors` 53/53, c1–c7 exit 0',
    'набор 0762 `service-session` 10/10',
    'после добавления 0764 `service-session-routing` полный прогон не повторялся']) {
    assert.ok(item.includes(phrase), 'в «Известные базовые падения» нет: ' + phrase);
  }
});

test('выпуск: маркеры пар — 2.8.18 и 2.8.23 не ожидаются, 1.0.134 и 1.0.135 проверены, 1.0.136 и текущая ожидаются без чисел', () => {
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
  assert.equal(claim('1.0.136').test(section), false,
    'в разделе есть claim «проверка проведена» для пары 1.0.136');
  assert.equal(claim('1.0.134').test(section), true,
    'в разделе нет claim «проверка проведена» для пары 1.0.134');
  assert.equal(claim('1.0.135').test(section), true,
    'в разделе нет claim «проверка проведена» для пары 1.0.135');
  assert.equal(waiting('1.0.135').test(section), false,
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

  const wait136Line = lines.find((row) => row.includes('Пара 1.0.136 + 2.8.26 — проверка ожидается'));
  assert.ok(wait136Line, 'нет строки «Пара 1.0.136 + 2.8.26 — проверка ожидается»');
  const wait136Item = flatItem(itemAt(lines.indexOf(wait136Line)));
  assert.match(wait136Item, /22\.12\.2026/u, 'в ожидании пары 1.0.136 нет даты 22.12.2026');
  assert.equal(/\d/u.test(withoutFacts(wait136Item)), false,
    'в ожидании пары 1.0.136 есть лишние числа: ' + wait136Item);

  const waitingLine = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.26 — проверка ожидается'));
  assert.ok(waitingLine, 'нет строки «Пара ' + VERSION + ' + 2.8.26 — проверка ожидается»');
  const waitingItem = flatItem(itemAt(lines.indexOf(waitingLine)));
  assert.match(waitingItem, /22\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты 22.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false,
    'в ожидании пары ' + VERSION + ' есть лишние числа: ' + waitingItem);

  const markers = [skipped218Item, skipped223Item, claim224Item, claim226Item, claim135Item,
    wait136Item, waitingItem];
  assert.equal(new Set(markers).size, markers.length, 'маркеры пар должны быть отдельными пунктами');
});

test('выпуск: панель Structure не названа проверенной', () => {
  const noDots = flat.replace(/\./gu, ' ');
  assert.equal(/Structure[\s\S]{0,120}проверен/iu.test(noDots), false,
    'в notes есть утверждение, что панель Structure проверена');
  assert.equal(/Панель\s+Structure\s*:/u.test(section), false,
    'в notes есть снятые с живого данные панели Structure');
});

test('выпуск: side в 0.2.2-rc.5 не назван скрытым', () => {
  assert.ok(flat.includes('скрывает в DSH 0.3.0; в 0.2.2-rc.5 видимость может остаться прежней'),
    'в notes нет честной оговорки про 0.2.2-rc.5');
  assert.equal(/0\.2\.2-rc\.5[^;]{0,80}скрыва/iu.test(flat), false,
    'в notes утверждается скрытие side в 0.2.2-rc.5');
  assert.equal(/0\.2\.2-rc\.5[^;]{0,80}скрыт/iu.test(flat), false,
    'в notes утверждается, что side скрыт в 0.2.2-rc.5');
});

test('выпуск: включает всё из 1.0.136, 0764 и тарбол', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS),
    'нет строки «Включает всё из ' + PREVIOUS + '»');
  assert.ok(section.includes('0764'), 'раздел не называет 0764');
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
