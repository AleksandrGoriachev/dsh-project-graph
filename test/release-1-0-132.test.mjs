/**
 * Текущий выпуск: 0752 (createSpawnTool/createRunTool передают ребёнку явный
 * agentPreset — у субагентного judge снова есть bash) и живые факты 18.12:
 * 1.0.131 опубликован, установлен и перезапущен, живая пара 1.0.131 + 2.8.19 —
 * 8/8; 0749 не дал judge bash, 0259 пока не принята. Тест берёт версию из имени
 * файла и манифеста, требует, чтобы раздел был первым и выше 1.0.131, проверяет
 * числа и фразы всех пунктов notes, claim 1.0.131 с числами, ожидание текущей
 * пары без чисел, «Что не проверено», известные базовые падения, тарбол,
 * исторический долг и README/INSTALL.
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
  assert.equal(PREVIOUS, '1.0.131', 'предыдущий раздел не 1.0.131: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: вводный абзац — 0752, 1.0.131, живая пара 1.0.131 + 2.8.19, включает всё из 1.0.131', () => {
  const firstItem = lines.findIndex((row) => /^-\s+\*\*/u.test(row));
  assert.ok(firstItem > 0, 'в разделе нет пунктов списка');
  const intro = flatItem(lines.slice(0, firstItem).join('\n'));
  for (const phrase of ['Выпуск ' + VERSION, '0752', 'agentPreset',
    'снова получает bash', '1.0.131 опубликован, установлен и перезапущен',
    'живая пара 1.0.131 + 2.8.19', '8/8', '0749 не дал judge bash',
    '0259 пока не принята', 'Включает всё из 1.0.131']) {
    assert.ok(intro.includes(phrase), 'во вводном абзаце нет: ' + phrase);
  }
});

test('выпуск: 0752 — явный agentPreset, композиция на childCtx, judge с bash, 0259 не принята', () => {
  const item = itemOf('0752 — спавн:');
  for (const phrase of ['0752 — спавн: явный agentPreset для субагента',
    '1.0.131 (0749) записал `agentPreset` в шапку служебной сессии',
    'DSH наследует пресет только от связанного `composedPreset`-родителя',
    'субагент `judge` снова получил 9 инструментов без bash',
    'child `49e33b28-…`', 'cwd default-workspace', '`state: done`',
    'приёмка 0259 не выполнена',
    '`createSpawnTool` и `createRunTool` вычисляют',
    '`explicitPreset = plan.preset || agentPresetOf(parent)`',
    '`provider.capabilities.agentPreset === true`',
    '`request.agentPreset` → `startActivation`',
    'DSH монтирует пресет на `childCtx`',
    '`childSessionMeta` + `applyChildComposition`',
    'шапка ребёнка получает `agentPreset`, набор инструментов — bash',
    '`plan.preset` важнее пресета родителя',
    'без пресета/возможности провайдера поле не передаётся',
    '`lib/index.js`, `createAgentOptions`, `agentPresetOf`, `createSpawnAgent`, `createHeadlessAgent` не тронуты',
    '`spawn-preset-explicit` 6/6', '`spawn-preset` 6/6',
    '`spawn-agent-handle` 3/3', '`spawn-characterization` 32/32',
    'мутации: без явного пресета, без `request.agentPreset` — C1 краснеет']) {
    assert.ok(item.includes(phrase), 'в пункте 0752 нет: ' + phrase);
  }
});

test('выпуск: публикация 1.0.131 — id, ассет, тег, штамп, установка, рестарт и доставка 0747', () => {
  const item = itemOf('Публикация 1.0.131');
  for (const phrase of ['Публикация 1.0.131', 'id 487187860', 'ассет 1009906', 'HTTP 200',
    'tag v1.0.131', 'на 86e231f0', 'штамп 77/77', 'release-verify 6/6',
    'Установлен из ассета 18.12 07:29', 'заказчик перезапустил хост 07:33:11',
    'в памяти 1.0.131', 'доставка 0747 работает']) {
    assert.ok(item.includes(phrase), 'в публикации 1.0.131 нет: ' + phrase);
  }
  assert.equal(/pair-smoke/iu.test(item), false, 'в публикации 1.0.131 есть pair-smoke');
  assert.equal(/\bgate\b/iu.test(item), false, 'в публикации 1.0.131 есть gate');
});

test('выпуск: Critic 18.12 01:32 — done, attempt 1, gpt-6-luna, 16 строк', () => {
  const item = itemOf('Critic 18.12 01:32');
  for (const phrase of ['Critic 18.12 01:32 — done', 'attempt 1', 'gpt-6-luna',
    '`docs/critic/2026-12-18.md`', '16 строк', '«## Итог дня»',
    'без шапки и рассуждений', 'прежние замечания об ошибках обмена закрыты 0747']) {
    assert.ok(item.includes(phrase), 'в пункте Critic нет: ' + phrase);
  }
});

test('выпуск: tester-1 04:00–04:07 — fail 28/373 в окне останова, не регрессия', () => {
  const item = itemOf('tester-1 18.12 04:00–04:07');
  for (const phrase of ['tester-1 18.12 04:00–04:07 — fail 28/373 в окне останова',
    '`node tools/test.mjs` начат 04:00:36 в останове 04:00–07:00',
    'BRANCH 7/10', '`model-unavailable` opencode/deepseek-v4.1-flash',
    'точечные 0194: anchors 53/53, c1–c7 exit 0',
    'после 07:00 нужен повтор', 'Не регрессия кода']) {
    assert.ok(item.includes(phrase), 'в пункте tester-1 нет: ' + phrase);
  }
});

test('выпуск: «Что не проверено» — живая пара текущего выпуска, рестарт, 0259 и движок', () => {
  const item = itemOf('Что не проверено');
  for (const phrase of ['Что не проверено',
    'Живая пара ' + VERSION + ' + 2.8.19',
    'рестарт хоста под ' + VERSION,
    'спавн judge для 0259 с bash после 0752',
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

test('выпуск: маркеры пар — 1.0.131+2.8.18 не ожидается, 1.0.131 проверена с числами, текущая ожидается без чисел', () => {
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
  for (const phrase of ['pair-smoke', '8/8', 'gate', '77/77', 'на `v1.0.131`',
    'версии 2.8.19 / 2.8.19 / 1.0.131', 'shadow 0', 'хост 07:33:11',
    'node-check', 'janitor-1', 'ok 7/7', '18.12 07:41']) {
    assert.ok(claimItem.includes(phrase), 'в пункте «проверка проведена» нет: ' + phrase);
  }
  assert.equal(claimItem.includes(VERSION), false,
    'claim 1.0.131 содержит версию текущего выпуска: ' + claimItem);

  const waitingPrev = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19 — проверка ожидается'));
  assert.equal(Boolean(waitingPrev), false,
    'для 1.0.131 остался маркер ожидания: ' + waitingPrev);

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

test('выпуск: включает всё из 1.0.131 и тарбол', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS),
    'нет строки «Включает всё из ' + PREVIOUS + '»');
  assert.ok(section.includes('исправление 0752'),
    'раздел не называет исправление 0752');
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
