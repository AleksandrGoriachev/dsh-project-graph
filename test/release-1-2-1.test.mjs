/**
 * Текущий выпуск: патч после 1.2.0 — принятая 0802 (скрытие пустых
 * слотов Inventory/Install, CLIENT_BUILD 0802), факты публикации 1.2.0,
 * подтверждённая живая пара 1.2.0 + 2.8.28/0.9.46 и всё из 1.2.0. Тест
 * берёт версию из имени файла и манифеста, требует, чтобы раздел был первым
 * и выше 1.2.0, проверяет смысл и числа пунктов notes, факты публикации
 * 1.2.0, статус пары 1.2.0 (проверена) и пары текущего выпуска (ожидается), «Что не
 * проверено», «Известные базовые падения», тарбол, исторический долг и
 * README/INSTALL. Claim «проверка проведена» для пары текущего выпуска,
 * установка/рестарт текущего выпуска и проверка 0802 без чисел запрещены.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const NAME = /(?:^|\/)release-(\d+)-(\d+)-(\d+)/u.exec(import.meta.filename);
const VERSION = NAME ? NAME.slice(1, 4).join('.') : '';
const PREVIOUS_RELEASE = ['1', '2', '0'].join('.');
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

test('выпуск: версия из имени файла = манифест, engines, раздел первый и выше 1.2.0', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.equal(pkg.engines && pkg.engines.dsh, '>=0.2.2-rc.5 <0.4.0', 'engines.dsh изменён');
  assert.equal(pkg.engines && pkg.engines.node, '>=20', 'engines.node изменён');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, PREVIOUS_RELEASE, 'предыдущий раздел не ' + PREVIOUS_RELEASE + ': ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
  assert.equal(headings[2] && headings[2].version, '1.1.0', 'раздел 1.1.0 сдвинут');
  assert.ok(notes.includes('## 1.0.139'), 'раздел 1.0.139 потерян');
});

test('выпуск: вводный абзац — 0802, всё из 1.2.0, контракт 1.2.0, факты публикации и пара', () => {
  const firstItem = lines.findIndex((row) => /^-\s+\*\*/u.test(row));
  assert.ok(firstItem > 0, 'в разделе нет пунктов списка');
  const intro = flatItem(lines.slice(0, firstItem).join('\n'));
  for (const phrase of ['Выпуск ' + VERSION, '0802', 'всё из 1.2.0',
    '0788', '0789', '0792', '0793', '0794', '0795', '0796', '0797', '0798',
    'structure-integration 1.2.0', '12 схем, 12 примеров, 25 mustPass',
    '111 mustFail', 'standing install-level `nodeMetadata`', '`host-local`',
    'факты публикации 1.2.0', '2.8.28/0.9.46', 'Включает всё из 1.2.0']) {
    assert.ok(intro.includes(phrase), 'во вводном абзаце нет: ' + phrase);
  }
});

test('выпуск: 0802 — пустые слоты Inventory/Install не рисуются, CLIENT_BUILD 0802', () => {
  const item = itemOf('0802 — пустые слоты Inventory/Install');
  for (const phrase of ['0802 — пустые слоты Inventory/Install не рисуются.',
    '`structurePanelVisible(snapshot)`', '`state: "empty"`',
    '`renderInventoryPanel`', '`renderNodeInstallPanel`',
    '`ok`/`error`/`loading`', 'main Structure', 'owner-consent',
    'серверные DTO/модели и data-атрибуты','`CLIENT_BUILD = "0802"`',
    '`test/structure-panels-visibility.test.mjs` 6/6',
    'живой Playwright после 0802: пустые секции скрыты, main Structure/библиотека на месте']) {
    assert.ok(item.includes(phrase), 'в пункте 0802 нет: ' + phrase);
  }
});

test('выпуск: публикация 1.2.0 — tag, commit, id, published, ассет, sha256, URL', () => {
  const item = itemOf('Публикация 1.2.0');
  for (const phrase of ['Публикация 1.2.0', 'tag `v1.2.0`',
    '`fbb94f6e2ed36d6abaec9c798ef6fed0bf8cebec`', 'GitHub id 497609031',
    'published 2026-12-25T18:33:07Z', 'ассет `dsh-project-graph-1.2.0.tgz`',
    '1155145',
    '`1e7af9aebce02accb064ac97d1cb87fc3d21dff6f41ae6a9c54444e2d0c9fcf5`',
    '`releases/download/v1.2.0/dsh-project-graph-1.2.0.tgz`',
    'Установка и рестарт хоста под 1.2.0 не заявляются']) {
    assert.ok(item.includes(phrase), 'в пункте публикации 1.2.0 нет: ' + phrase);
  }
  assert.equal(item.includes('release-verify'), false,
    'в публикации 1.2.0 заявлен release-verify');
});

test('выпуск: пара 1.2.0 + 2.8.28 проверена с числами', () => {
  const marker = 'Пара 1.2.0 + 2.8.28 — проверка проведена';
  const at = lines.findIndex((row) => row.includes(marker));
  assert.ok(at >= 0, 'нет строки «' + marker + '»');
  const item = flatItem(itemAt(at));
  for (const phrase of [marker, 'Живая пара 1.2.0 + 2.8.28/0.9.46',
    'pair-smoke 8/8', 'gate 77/77', 'live board 1.296s', 'status 3.7ms',
    '`v1.2.0`']) {
    assert.ok(item.includes(phrase), 'в проверенной паре 1.2.0 нет: ' + phrase);
  }
});

test('выпуск: пара текущего выпуска ожидает проверки, без чисел и без claim', () => {
  const marker = 'Пара ' + VERSION + ' + 2.8.28 — проверка ожидается';
  const at = lines.findIndex((row) => row.includes(marker));
  assert.ok(at >= 0, 'нет строки «' + marker + '»');
  const item = flatItem(itemAt(at));
  assert.match(item, /25\.12\.2026/u, 'в ожидании пары нет даты 25.12.2026');
  assert.equal(/\d/u.test(withoutFacts(item)), false,
    'в ожидании пары есть лишние числа: ' + item);
  const pairClaim = new RegExp('Пара\\s+' + escapeRegExp(VERSION)
    + '\\s*\\+\\s*2\\.8\\.\\d+[^\\n]*проверен', 'u');
  assert.equal(pairClaim.test(section), false,
    'в разделе есть утверждение «проверен» для пары ' + VERSION);
  assert.equal(new RegExp('установка\\s+и\\s+рестарт\\s+хоста\\s+под\\s+' + escapeRegExp(VERSION)
    + '\\s+(?:выполнены|заявлены)', 'iu').test(section),
    false, 'в разделе заявлена установка/рестарт ' + VERSION);
});

test('выпуск: маркеры прежних пар сохранены — 2.8.18, 1.0.138, 1.0.139, 1.1.0', () => {
  for (const phrase of ['Пара 1.0.138 + 2.8.26 — проверка проведена',
    'Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается',
    'Пара 1.0.134 + 2.8.23 — отдельной проверки не ожидается',
    'Пара 1.0.136 + 2.8.26 — не проверялась, заменена 1.0.137',
    'Пара 1.0.139 + 2.8.27 — проверка ожидается',
    'Пара 1.1.0 + 2.8.27 — проверка ожидается']) {
    assert.ok(section.includes(phrase), 'в разделе нет маркера: ' + phrase);
  }
  const skipped218 = lines.find((row) => row.includes('Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается'));
  const skipped218Item = flatItem(itemAt(lines.indexOf(skipped218)));
  assert.match(skipped218Item, /18\.12\.2026/u, 'в маркере 2.8.18 нет даты 18.12.2026');
  assert.equal(skipped218Item.includes('проверка ожидается'), false,
    '«не ожидается» засчитано как ожидание: ' + skipped218Item);
});

test('выпуск: «Что не проверено» — живая пара текущего выпуска, установка/рестарт, прежние долги', () => {
  const item = itemOf('Что не проверено');
  for (const phrase of ['Что не проверено',
    'Живая пара ' + VERSION + ' + 2.8.28/0.9.46 ожидает отдельной проверки',
    'установка и рестарт хоста под ' + VERSION + ' не заявляются',
    'W7-runner (внешняя зависимость Workflow)',
    'живые пары 1.0.139 + 2.8.27 и 1.1.0 + 2.8.27',
    'живой DSH/Web и Playwright после host-wiring 0786 и UI 0794/0797/0798',
    'реальные миграции FineTuning',
    'наблюдение панели Structure в `running`-сессии',
    '0764/0767 на Windows-хосте (DSH 0.3.0-rc.4) и на DSH 0.3.0-rc.3',
    'P2 (lifecycle/архивация/очистка/подавление relay и no-provider-model ходов) — не сделано',
    'прежние долги сохраняются']) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
});

test('выпуск: «Известные базовые падения» сохранены', () => {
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

test('выпуск: включает всё из 1.2.0, ключи состава, тарбол; без 0790/0791', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS),
    'нет строки «Включает всё из ' + PREVIOUS + '»');
  for (const id of ['0788', '0789', '0792', '0793', '0794', '0795', '0796', '0797', '0798', '0802']) {
    assert.ok(section.includes(id), 'раздел не называет задачу ' + id);
  }
  for (const absent of ['0790', '0791']) {
    assert.equal(section.includes(absent), false, 'раздел называет невыпущенную задачу ' + absent);
  }
  for (const key of ['0482', '0478', '0485', '0486', '0487', '0489',
    '0498', '0547', '0549', '0553', '0559', '0561', '0562']) {
    assert.ok(section.includes(key), 'в разделе нет ключа состава ' + key);
  }
  const tarball = 'releases/download/v' + VERSION + '/dsh-project-graph-' + VERSION + '.tgz';
  assert.ok(section.includes(tarball), 'раздел не называет тарбол ' + tarball);
  assert.ok(flat.includes('Тарбол'), 'раздел не называет тарбол словом');
});

test('выпуск: исторический долг', () => {
  const at = section.indexOf('### Исторический долг');
  assert.ok(at >= 0, 'нет «### Исторический долг»');
  const debt = section.slice(at);
  for (const id of ['0001', '0002', '0003', '0004', '0009', '0058', '0332', '0333', '0334']) {
    assert.match(debt, new RegExp('(?:^|[^0-9])' + id + '(?:[^0-9]|$)', 'u'), 'в долге нет ' + id);
  }
  assert.match(debt, /0467/u, 'в долге нет строки про 0467');
  assert.match(debt, /14 217/u, 'в долге нет распила клиента: 14 217 строк');
  assert.match(debt, /при норме 1000/u, 'в долге нет нормы 1000 строк');
  assert.match(debt, /документ 0674/u, 'в долге нет плана нарезки 0674');
  assert.match(debt, /release-notes-accuracy/u, 'в долге нет исторического release-notes-accuracy');
  assert.match(debt, /915/u, 'в долге нет 915 строк');
  assert.match(debt, /987/u, 'в долге нет 987 фактических строк');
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
