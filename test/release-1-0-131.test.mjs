/**
 * Текущий выпуск: 0749 (служебная сессия спавна наследует пресет родителя — у
 * judge снова есть bash) и 0750 (таймкипер берёт живую модель координатора и
 * уведомляет только выбранную запись monitor); живые факты 18.12: 1.0.129 и
 * 1.0.130 закрыты живыми парами, 1.0.130 опубликован и перезапущен, 0259 ещё не
 * принята. Тест берёт версию из имени файла и манифеста, требует, чтобы раздел
 * был первым и выше 1.0.130, проверяет числа и фразы всех пунктов notes, claim
 * 1.0.130 с числами, ожидание текущей пары без чисел, «Что не проверено»,
 * известные базовые падения, тарбол, исторический долг и README/INSTALL.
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
  assert.equal(PREVIOUS, '1.0.130', 'предыдущий раздел не 1.0.130: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: вводный абзац — 0749, 0750, живые пары 1.0.129/1.0.130, включает всё из 1.0.130', () => {
  const firstItem = lines.findIndex((row) => /^-\s+\*\*/u.test(row));
  assert.ok(firstItem > 0, 'в разделе нет пунктов списка');
  const intro = flatItem(lines.slice(0, firstItem).join('\n'));
  for (const phrase of ['Выпуск ' + VERSION, '0749', '0750', 'agentPreset',
    'живой моделью координатора', 'у judge снова есть bash',
    '1.0.129 и 1.0.130 закрыты живыми парами',
    '1.0.130 опубликован, установлен и перезапущен',
    'доставка 0747 восстановлена', '0259 ещё не принята',
    'Включает всё из 1.0.130']) {
    assert.ok(intro.includes(phrase), 'во вводном абзаце нет: ' + phrase);
  }
});

test('выпуск: 0749 — спавн наследует agentPreset, judge снова с bash, 0259 не принята', () => {
  const item = itemOf('0749 — спавн:');
  for (const phrase of ['0749 — спавн: служебная сессия наследует agentPreset',
    'После 1.0.130', '`project_graph_spawn` в другой корень',
    'служебную сессию без `agentPreset`', '`judge` получал 9 инструментов',
    '`llm_memory_*`, `project_graph_*`, `working_directory`',
    'без bash/read/write/edit', 'приёмка 0259 не выполнена',
    'AgentHandle-0745 уже работал',
    '`createAgentOptions(cwd, agentPreset)` кладёт `meta.agentPreset`',
    '`agentPresetOf(parent)` читает `session.header.agentPreset`',
    '`parent.agentPreset`',
    "`ctx.get('agentPresets').composedPreset(ctx)`",
    'ошибки/plain-моки — пустая строка',
    '`resolveActivationParent` передаёт пресет',
    '`createSpawnAgent` в `lib/index.js` передаёт `options.agentPreset`',
    '`createHeadlessAgent` не тронут', '`lib/index.js` — 1487 строк',
    '`spawn-preset` 6/6', '`spawn-agent-handle` 3/3',
    '`spawn-characterization` 32/32',
    'мутации: без `agentPreset` в `resolveActivationParent`, без `meta.agentPreset`, пустой `agentPresetOf` — C1 краснеет']) {
    assert.ok(item.includes(phrase), 'в пункте 0749 нет: ' + phrase);
  }
});

test('выпуск: 0750 — живая модель координатора, monitorEntryForModel, 0588 отменён, одна запись', () => {
  const item = itemOf('0750 — таймкипер:');
  for (const phrase of ['`timekeeperNoticesAt` больше не перебирает все записи monitor',
    'уведомляет только запись, выбранную `monitorEntryForModel` для модели координатора',
    'нет покрытия — ровно одно uncovered',
    'общая запись без provider/model — как раньше',
    'Перебор всех usable из 0588 отменён',
    'модель живой сессии', '`coordinatorHandle` → `agent.model.current()`',
    'а не статический `node.provider/model`',
    'fallback — статический маршрут, если живой модели нет',
    'догоняющий start — только по выбранной записи',
    '`opencode-go` и `opencode` с одной моделью больше не дают двух писем',
    'чужая модель не останавливается',
    '`timekeeper-live-model` 5/5', '`timekeeper-multi-model` 6/6',
    '`timekeeper-dedup` 6/6', '`timekeeper-modelless` 6/6',
    '`structure-uncovered-wide` 6/6',
    'мутации: статический маршрут, перебор всех usable, без фильтра догоняющего — C1 краснеет']) {
    assert.ok(item.includes(phrase), 'в пункте 0750 нет: ' + phrase);
  }
});

test('выпуск: публикация 1.0.130 — id, ассет, тег, штамп, установка, рестарт и доставка 0747', () => {
  const item = itemOf('Публикация 1.0.130');
  for (const phrase of ['Публикация 1.0.130', 'id 486395739', 'ассет 1008631', 'HTTP 200',
    'tag v1.0.130', 'на b3d758a1', 'штамп 77/77', 'release-verify 6/6',
    'Установлен из ассета 18.12 00:32', 'заказчик перезапустил хост 00:56:48',
    'в памяти 1.0.130', 'доставка 0747 восстановлена',
    'structure--178 доставлено 00:59:25']) {
    assert.ok(item.includes(phrase), 'в публикации 1.0.130 нет: ' + phrase);
  }
  assert.equal(/pair-smoke/iu.test(item), false, 'в публикации 1.0.130 есть pair-smoke');
  assert.equal(/\bgate\b/iu.test(item), false, 'в публикации 1.0.130 есть gate');
});

test('выпуск: поправка 1.0.129 — живая пара 8/8 и рестарт 20:36:15', () => {
  const item = itemOf('Публикация 1.0.129 и живая пара (поправка)');
  for (const phrase of ['id 486296903', 'ассет 1008461', 'HTTP 200', 'tag v1.0.129',
    'на 8b50af88', 'штамп 77/77', 'release-verify 6/6',
    'Установлен в профиль 17.12 15:05', 'перезапустил хост 17.12 20:36:15',
    'в памяти 1.0.129', 'живая пара `pair-smoke` 8/8',
    '`gate` 77/77 на `v1.0.129`', 'версии 2.8.19 / 2.8.19 / 1.0.129',
    'shadow 0', '`node-check` janitor-1 — ok 7/7',
    'В записи 1.0.130 было «живой пары 1.0.129 не было»',
    'на момент публикации 17.12 16:13 рестарта ещё не было',
    'он случился в 20:36:15, поэтому 1.0.129 закрыта живой']) {
    assert.ok(item.includes(phrase), 'в поправке 1.0.129 нет: ' + phrase);
  }
  assert.equal(item.includes('v1.0.130'), false, 'в поправке 1.0.129 есть тег v1.0.130');
});

test('выпуск: уборка 18.12 00:30 — scoped-числа, карантин 3, UTC-день, done', () => {
  const item = itemOf('Уборка 18.12 00:30');
  for (const phrase of ['Уборка 18.12 00:30', 'на 1.0.129, scoped', 'Сессий 25→24',
    'перенесено в карантин 1 (6,4 МБ)', 'субагентских 23 защищены', 'удалено 0',
    'стало 24', '12,9→6,5 МБ', 'карантин 3 записи',
    'сверка с диском 1:1', 'папка `2026-12-17` — UTC-день',
    'режим ЗАПИСЬ', 'state done', 'attempt 1']) {
    assert.ok(item.includes(phrase), 'в пункте уборки нет: ' + phrase);
  }
});

test('выпуск: «Что не проверено» — живая пара текущего выпуска, рестарт, 0259 и движок', () => {
  const item = itemOf('Что не проверено');
  for (const phrase of ['Что не проверено',
    'Живая пара ' + VERSION + ' + 2.8.19',
    'рестарт хоста под ' + VERSION,
    'спавн judge для 0259 с bash после 0749',
    '0259 пока не принята',
    'движок workflow 2.8.20', '0259 — run-tmp в verify/red']) {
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
    'на базе 3345d9ea и на ' + VERSION,
    'изоляции `PG_RUNS_DIR` (0554)', 'к 0750 не относятся']) {
    assert.ok(item.includes(phrase), 'в «Известные базовые падения» нет: ' + phrase);
  }
});

test('выпуск: маркеры пар — 2.8.18 не ожидается, 1.0.130 проверена с числами, текущая ожидается без чисел', () => {
  const claim = (version) => new RegExp('Пара\\s+' + escapeRegExp(version)
    + '\\s*\\+\\s*2\\.8\\.\\d+\\s*[—–-]\\s*проверка\\s+проведена', 'u');
  assert.equal(claim(VERSION).test(section), false,
    'в разделе есть claim «проверка проведена» для пары ' + VERSION);
  assert.equal(claim(PREVIOUS).test(section), true,
    'в разделе нет claim «проверка проведена» для пары ' + PREVIOUS);

  const skipped = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /18\.12\.2026/u, 'в маркере 2.8.18 нет даты 18.12.2026');
  assert.equal(skippedItem.includes('проверка ожидается'), false,
    '«не ожидается» засчитано как ожидание: ' + skippedItem);

  const claimLine = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19 — проверка проведена'));
  assert.ok(claimLine, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.19 — проверка проведена»');
  const claimItem = flatItem(itemAt(lines.indexOf(claimLine)));
  for (const phrase of ['pair-smoke', '8/8', 'gate', '77/77', 'на `v1.0.130`',
    'версии 2.8.19 / 2.8.19 / 1.0.130', 'shadow 0', 'хост 00:56:48',
    'node-check', 'janitor-1', 'ok 7/7', '18.12 01:10']) {
    assert.ok(claimItem.includes(phrase), 'в пункте «проверка проведена» нет: ' + phrase);
  }
  assert.equal(claimItem.includes('v1.0.129'), false,
    'claim 1.0.130 засчитал тег 1.0.129: ' + claimItem);
  assert.equal(claimItem.includes('1.0.129'), false,
    'claim 1.0.130 засчитал версию 1.0.129: ' + claimItem);

  const waitingPrev = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19 — проверка ожидается'));
  assert.equal(Boolean(waitingPrev), false,
    'для 1.0.130 остался маркер ожидания: ' + waitingPrev);

  const waiting = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.19 — проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + VERSION + ' + 2.8.19 — проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /18\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты 18.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false,
    'в ожидании пары ' + VERSION + ' есть числа: ' + waitingItem);

  assert.notEqual(skippedItem, claimItem, 'маркеры 2.8.18 и проведённой пары — один пункт');
  assert.notEqual(skippedItem, waitingItem, 'маркеры 2.8.18 и ожидания текущей пары — один пункт');
  assert.notEqual(claimItem, waitingItem, 'проведённая и ожидаемая пары — один пункт');
});

test('выпуск: включает всё из 1.0.130 и тарбол', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS),
    'нет строки «Включает всё из ' + PREVIOUS + '»');
  assert.ok(section.includes('исправления 0749 и 0750'),
    'раздел не называет исправления 0749 и 0750');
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
    assert.ok(text.includes('releases/download/v' + VERSION + '/' + tarball),
      'документ не ссылается на тарбол');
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
