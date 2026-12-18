/**
 * Текущий выпуск: 0754 (DSH 0.3.0: engines.dsh и React 19; аудит 97 гайдов
 * без удалённых API), живые факты 18.12: рестарт 1.0.132 в 09:57:26, живая пара
 * 1.0.132 + 2.8.19 — 8/8, 0752 (judge с bash) принял 0259, движок workflow
 * 2.8.20 выпущен и пара 1.0.132 + 2.8.20 — 8/8. Тест берёт версию из имени
 * файла и манифеста, требует, чтобы раздел был первым и выше 1.0.132,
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
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.132', 'предыдущий раздел не 1.0.132: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: вводный абзац — 0754, DSH 0.3.0, React 19, 97 гайдов, 1.0.132, 0752/0259, 2.8.20', () => {
  const firstItem = lines.findIndex((row) => /^-\s+\*\*/u.test(row));
  assert.ok(firstItem > 0, 'в разделе нет пунктов списка');
  const intro = flatItem(lines.slice(0, firstItem).join('\n'));
  for (const phrase of ['Выпуск ' + VERSION, 'DSH 0.3.0-rc.3/rc.4', 'откат на 0.2.2-rc.5',
    'React 19', 'аудит 97 гайдов', 'удалённых API', 'рестарт 09:57:26',
    'пара 1.0.132 + 2.8.19 — 8/8', 'node-check 7/7', '0752', 'bash', '0259',
    '2.8.20', 'пара 1.0.132 + 2.8.20 — 8/8', 'Включает всё из 1.0.132']) {
    assert.ok(intro.includes(phrase), 'во вводном абзаце нет: ' + phrase);
  }
});

test('выпуск: 0754 — engines.dsh, React 19, аудит 97 гайдов, API сохранены, lib/** не менялся', () => {
  const item = itemOf('0754 — DSH 0.3.0:');
  for (const phrase of ['0754 — DSH 0.3.0: `engines.dsh` и React 19',
    '`engines.dsh >=0.2.2-rc.5 <0.4.0`', '`engines.node >=20`',
    'DSH 0.3.0 требует Node.js 24.22.3+', 'React ^19.3.1',
    '97 гайдов в 8 релизах от v0.2.2-rc.5 до v0.3.0-rc.2', 'цель 0.3.0-rc.3',
    '`ctx.tools.register`', '`ctx.agents.create`', '`startActivation/agentPreset`',
    '`session/event`', '`tools/pre-execute`', '`tools/post-execute`',
    '`ctx.webServer.register`', '`ctx.slots` сохранены',
    'В клиенте нет удалённых React API', '`window.__ModuleLoader__.load` прежний',
    '`lib/**` не менялся', '`dsh-0-3-0-compat` 22/22']) {
    assert.ok(item.includes(phrase), 'в пункте 0754 нет: ' + phrase);
  }
});

test('выпуск: 1.0.132 на живом — рестарт 09:57:26, пара 8/8, gate 77/77, shadow 0, node-check 7/7', () => {
  const item = itemOf('1.0.132 на живом');
  for (const phrase of ['1.0.132 на живом', 'Рестарт хоста 09:57:26', 'в памяти 1.0.132',
    'живая пара 1.0.132 + 2.8.19 — 8/8', 'gate 77/77 на `v1.0.132`', '§9 allow',
    'shadow 0', 'версии 2.8.19 / 2.8.19 / 1.0.132',
    '`node-check` janitor-1 — ok 7/7', 'coordination/pair-smoke-live-1132.log']) {
    assert.ok(item.includes(phrase), 'в пункте 1.0.132 на живом нет: ' + phrase);
  }
});

test('выпуск: 0752 — judge с bash, 0259 ПРИНЯТА, candidate/actor/ключ/факты', () => {
  const item = itemOf('0752 работает:');
  for (const phrase of ['0752 работает: judge с bash принял 0259',
    'Judge заспавнен с `agentPreset`', 'и bash',
    'c4cfdb79-b023-44d7-95dd-dbb455a0cc53', '0259 ПРИНЯТА', 'status accepted',
    'candidate a734b58e', 'actor c4cfdb79', 'независимость separate-session',
    'ключ agent-judge', 'metadata 00f0948', 'факты 6a16b06',
    '`task-check-acceptance` — «запись корректна»']) {
    assert.ok(item.includes(phrase), 'в пункте 0752 нет: ' + phrase);
  }
});

test('выпуск: движок workflow 2.8.20 — тег, id, ассеты, 0259 + hotfix 7fb2a8a', () => {
  const item = itemOf('Движок workflow 2.8.20 выпущен');
  for (const phrase of ['Движок workflow 2.8.20 выпущен', 'Тег `v2.8.20`',
    'GitHub id 487702219', '`dsh-workflow-console-0.9.41.tgz` 725702',
    '`subagent-workflow-2.8.20.tar.gz` 5493667', '`.zip` 2933552',
    '`SMOKE-v2.8.20.json`', '0259 и hotfix 7fb2a8a',
    'развёрнут в оба корня (2.8.20 / 2.8.20)']) {
    assert.ok(item.includes(phrase), 'в пункте движка 2.8.20 нет: ' + phrase);
  }
});

test('выпуск: «Что не проверено» — стенд 0.3.0, установка/рестарт текущего выпуска, живая пара', () => {
  const item = itemOf('Что не проверено');
  for (const phrase of ['Что не проверено', 'Живой стенд 0.3.0-rc.3/rc.4',
    'панель/Playwright', 'консоль React 19', 'обмен', 'спавн', '`ctx.tools.guard`',
    'установка и рестарт хоста под ' + VERSION, 'живая пара ' + VERSION + ' + 2.8.20',
    '0.3.0 в боевом профиле']) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
  assert.equal(/tester-1/u.test(item), false,
    'в «Что не проверено» назван tester-1: ' + item);
  assert.equal(/уборщик/iu.test(item), false,
    'в «Что не проверено» назван уборщик: ' + item);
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

test('выпуск: маркеры пар — 2.8.18 не ожидается, 1.0.132 проверена дважды, текущая ожидается без чисел', () => {
  const claim = (version) => new RegExp('Пара\\s+' + escapeRegExp(version)
    + '\\s*\\+\\s*2\\.8\\.\\d+\\s*[—–-]\\s*проверка\\s+проведена', 'u');
  assert.equal(claim(VERSION).test(section), false,
    'в разделе есть claim «проверка проведена» для пары ' + VERSION);
  assert.equal(claim(PREVIOUS).test(section), true,
    'в разделе нет claim «проверка проведена» для пары ' + PREVIOUS);

  const skipped = lines.find((row) => row.includes('Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /18\.12\.2026/u, 'в маркере 2.8.18 нет даты 18.12.2026');
  assert.equal(skippedItem.includes('проверка ожидается'), false,
    '«не ожидается» засчитано как ожидание: ' + skippedItem);

  const claim219Line = lines.find((row) => row.includes('Пара 1.0.132 + 2.8.19 — проверка проведена'));
  assert.ok(claim219Line, 'нет строки «Пара 1.0.132 + 2.8.19 — проверка проведена»');
  const claim219Item = flatItem(itemAt(lines.indexOf(claim219Line)));
  for (const phrase of ['pair-smoke', '8/8', 'gate', '77/77', 'на `v1.0.132`',
    'версии 2.8.19 / 2.8.19 / 1.0.132', 'shadow 0', 'хост 09:57:26',
    'node-check', 'janitor-1', 'ok 7/7', '18.12 13:10']) {
    assert.ok(claim219Item.includes(phrase), 'в пункте 1.0.132 + 2.8.19 нет: ' + phrase);
  }
  assert.equal(claim219Item.includes(VERSION), false,
    'claim 1.0.132 + 2.8.19 содержит версию текущего выпуска: ' + claim219Item);

  const claim220Line = lines.find((row) => row.includes('Пара 1.0.132 + 2.8.20 — проверка проведена'));
  assert.ok(claim220Line, 'нет строки «Пара 1.0.132 + 2.8.20 — проверка проведена»');
  const claim220Item = flatItem(itemAt(lines.indexOf(claim220Line)));
  for (const phrase of ['pair-smoke', '8/8', 'gate', '77/77', 'на `v1.0.132`',
    'версии 2.8.20 / 2.8.20 / 1.0.132', 'shadow 0', '18.12 13:10']) {
    assert.ok(claim220Item.includes(phrase), 'в пункте 1.0.132 + 2.8.20 нет: ' + phrase);
  }
  assert.equal(claim220Item.includes(VERSION), false,
    'claim 1.0.132 + 2.8.20 содержит версию текущего выпуска: ' + claim220Item);

  const waitingPrev = new RegExp('Пара\\s+' + escapeRegExp(PREVIOUS)
    + '\\s*\\+\\s*2\\.8\\.\\d+\\s*[—–-]\\s*проверка\\s+ожидается', 'u');
  assert.equal(waitingPrev.test(section), false,
    'для 1.0.132 остался маркер ожидания');

  const waiting = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.20 — проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + VERSION + ' + 2.8.20 — проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /18\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты 18.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false,
    'в ожидании пары ' + VERSION + ' есть лишние числа: ' + waitingItem);

  assert.notEqual(skippedItem, claim219Item, 'маркеры 2.8.18 и 2.8.19 — один пункт');
  assert.notEqual(skippedItem, claim220Item, 'маркеры 2.8.18 и 2.8.20 — один пункт');
  assert.notEqual(skippedItem, waitingItem, 'маркеры 2.8.18 и ожидания текущей пары — один пункт');
  assert.notEqual(claim219Item, claim220Item, 'claims 2.8.19 и 2.8.20 — один пункт');
  assert.notEqual(claim219Item, waitingItem, '2.8.19 и ожидание текущей пары — один пункт');
  assert.notEqual(claim220Item, waitingItem, '2.8.20 и ожидание текущей пары — один пункт');
});

test('выпуск: включает всё из 1.0.132 и тарбол', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS),
    'нет строки «Включает всё из ' + PREVIOUS + '»');
  assert.ok(section.includes('исправление 0754'),
    'раздел не называет исправление 0754');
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
  assert.equal(debt.includes('/tmp'), false, 'в долг перенесена строка про /tmp-утечку');
  assert.equal(debt.includes('до движка workflow 2.8.20'), false,
    'в долг перенесена строка про движок workflow 2.8.20');
  assert.equal(/2\.8\.20/u.test(debt), false,
    'в долге осталось упоминание выпущенного движка workflow 2.8.20');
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
