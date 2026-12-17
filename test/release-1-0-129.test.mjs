/**
 * Текущий выпуск: исправление спавна 0745 (AgentHandle от ctx.agents.create,
 * явный sessionId и meta.cwd) и живые факты 17.12. 1.0.128 опубликован и
 * установлен в профиль, но без рестарта — живой пары не было, выпуск перекрыт;
 * последняя живая пара 1.0.127 + 2.8.19 подтверждена. Тест берёт версию из
 * имени файла и манифеста, требует, чтобы раздел был первым и выше 1.0.128,
 * проверяет числа и фразы всех пунктов notes, маркеры пар без claim для прошлой
 * и текущей пары, «Что не проверено», тарбол, исторический долг и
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
  assert.equal(PREVIOUS, '1.0.128', 'предыдущий раздел не 1.0.128: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: вводный абзац — 0745, 1.0.128 без рестарта, включает всё из 1.0.128', () => {
  const firstItem = lines.findIndex((row) => /^-\s+\*\*/u.test(row));
  assert.ok(firstItem > 0, 'в разделе нет пунктов списка');
  const intro = flatItem(lines.slice(0, firstItem).join('\n'));
  for (const phrase of ['0745', 'DSH 0.2.2-rc.5', 'AgentHandle', 'sessionId', 'meta.cwd',
    '1.0.128 опубликован и установлен в профиль, но без рестарта',
    'живой пары 1.0.128 + 2.8.19 не было', 'перекрыт ' + VERSION,
    '1.0.127 + 2.8.19', 'Включает всё из 1.0.128']) {
    assert.ok(intro.includes(phrase), 'во вводном абзаце нет: ' + phrase);
  }
});

test('выпуск: 0745 — AgentHandle, sessionId, meta.cwd, normalizeCreatedSession, createSpawnAgent', () => {
  const item = itemOf('0745 — спавн:');
  for (const phrase of ['0745', 'DSH 0.2.2-rc.5', 'ctx.agents.create()', 'AgentHandle',
    '{ agent, dispose }', 'sessionId', 'meta.cwd', '{ cwd }', "id `''` и отказ",
    'session "session-1" already exists', 'lib/spawn.js', 'normalizeCreatedSession',
    'value.agent', 'agentSessionId', 'value.agent.id', 'createAgentOptions(cwd)',
    'randomUUID()', 'lib/index.js', 'createSpawnAgent', '1487 строк',
    'spawn-agent-handle', '3/3', 'spawn-characterization', '32/32', 'spawn-parent', '7/7',
    'мутации: без разворота', 'agent, без sessionId, без meta.cwd', 'C1 краснеет',
    'createHeadlessAgent', 'не менялся']) {
    assert.ok(item.includes(phrase), 'в пункте 0745 нет: ' + phrase);
  }
});

test('выпуск: публикация 1.0.128 — id, ассет, тег, штамп, установка и перекрытие', () => {
  const item = itemOf('Публикация 1.0.128');
  for (const phrase of ['Публикация 1.0.128', 'id 485856443', 'ассет 1007863', 'HTTP 200',
    'tag v1.0.128', '44a0dd9a', 'штамп 77/77', 'release-verify 6/6',
    'Установлен в профиль 17.12 08:31', 'хост процесса 17.12 07:25:13', 'в памяти 1.0.127',
    'живой пары 1.0.128 + 2.8.19 не было', 'перекрыт ' + VERSION + ' по отсутствию рестарта']) {
    assert.ok(item.includes(phrase), 'в публикации 1.0.128 нет: ' + phrase);
  }
  assert.equal(/pair-smoke/iu.test(item), false, 'в публикации 1.0.128 есть pair-smoke');
  assert.equal(/\bgate\b/iu.test(item), false, 'в публикации 1.0.128 есть gate');
});

test('выпуск: живая пара 1.0.127 + 2.8.19 — pair-smoke 8/8, gate 77/77, shadow 0', () => {
  const item = itemOf('Живые факты 16–17.12');
  for (const phrase of ['Живые факты 16–17.12', 'подтверждено на 1.0.127',
    'Последняя живая пара', '1.0.127 + 2.8.19', 'pair-smoke', '8/8', 'gate', '77/77',
    'на дереве v1.0.127', 'версии 2.8.19 / 2.8.19 / 1.0.127', 'shadow 0',
    'установка из ассета 1007863', 'node-check', 'janitor-1', 'verdict ok', '7/7',
    'хост 16.12 18:51:50']) {
    assert.ok(item.includes(phrase), 'в живых фактах 1.0.127 нет: ' + phrase);
  }
});

test('выпуск: уборка 17.12 00:30 (0741) — scoped-числа', () => {
  const item = itemOf('Уборка 17.12 00:30');
  for (const phrase of ['Уборка 17.12 00:30', '0741', '24→23', '1 в карантин', '2,4 МБ',
    'субагентских 21 защищены', 'удалено 0', 'стало 23', '11,9 МБ',
    'карантин 2 записи', '377,2 МБ', 'сверка 1:1']) {
    assert.ok(item.includes(phrase), 'в пункте уборки нет: ' + phrase);
  }
});

test('выпуск: tester-1 17.12 03:30 — done, pass 363/363, валидатор 1.0.119 засчитан', () => {
  const item = itemOf('tester-1 17.12 03:30');
  for (const phrase of ['tester-1 17.12 03:30 на 1.0.127', 'done', 'attempt 1',
    'glm-5.3-flash', '«Вердикт: pass · 363/363»', 'сводка отдельными строками',
    'лог 363/363', 'валидатор 1.0.119 на живом засчитан']) {
    assert.ok(item.includes(phrase), 'в пункте tester-1 нет: ' + phrase);
  }
});

test('выпуск: Critic 17.12 01:32 — done, 19 строк, «## Итог дня», 4 раздела', () => {
  const item = itemOf('Critic 17.12 01:32');
  for (const phrase of ['Critic 17.12 01:32', 'done', 'attempt 1', 'gpt-6-luna',
    '19 строк', '## Итог дня', '4 раздела', 'без шапки и рассуждений']) {
    assert.ok(item.includes(phrase), 'в пункте Critic нет: ' + phrase);
  }
});

test('выпуск: «Что не проверено» — пары 1.0.128 и текущая, рестарт и движок', () => {
  const item = itemOf('Что не проверено');
  for (const phrase of ['Живые пары 1.0.128 и ' + VERSION + ' + 2.8.19',
    'рестарт хоста под 1.0.128/' + VERSION,
    'движок workflow 2.8.20', 'run-tmp в verify/red',
    'прямые прогоны критериев пока льют `/tmp`']) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
  assert.equal(/tester-1/u.test(item), false,
    'в «Что не проверено» назван tester-1: ' + item);
  assert.equal(/уборщик/iu.test(item), false,
    'в «Что не проверено» назван уборщик: ' + item);
});

test('выпуск: маркеры пар — 2.8.18 не ожидается, 1.0.128 и текущий ожидаются без claim', () => {
  const claim = (version) => new RegExp('Пара\\s+' + escapeRegExp(version)
    + '\\s*\\+\\s*2\\.8\\.\\d+\\s*[—–-]\\s*проверка\\s+проведена', 'u');
  assert.equal(claim(VERSION).test(section), false,
    'в разделе есть claim «проверка проведена» для пары ' + VERSION);
  assert.equal(claim(PREVIOUS).test(section), false,
    'в разделе есть claim «проверка проведена» для пары ' + PREVIOUS);

  const skipped = lines.find((row) => row.includes('Пара 1.0.128 + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара 1.0.128 + 2.8.18 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /17\.12\.2026/u, 'в маркере 2.8.18 нет даты 17.12.2026');
  assert.equal(skippedItem.includes('проверка ожидается'), false,
    '«не ожидается» засчитано как ожидание: ' + skippedItem);

  const waitingPrev = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19 — проверка ожидается'));
  assert.ok(waitingPrev, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.19 — проверка ожидается»');
  const waitingPrevItem = itemAt(lines.indexOf(waitingPrev));
  assert.match(waitingPrevItem, /17\.12\.2026/u, 'в ожидании пары ' + PREVIOUS + ' нет даты 17.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingPrevItem)), false,
    'в ожидании пары ' + PREVIOUS + ' есть числа: ' + waitingPrevItem);

  const waiting = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.19 — проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + VERSION + ' + 2.8.19 — проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /17\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты 17.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false,
    'в ожидании пары ' + VERSION + ' есть числа: ' + waitingItem);

  assert.notEqual(skippedItem, waitingPrevItem, 'маркеры 2.8.18 и ожидания 1.0.128 — один пункт');
  assert.notEqual(waitingPrevItem, waitingItem, 'ожидания 1.0.128 и текущего выпуска — один пункт');
  assert.notEqual(skippedItem, waitingItem, 'маркеры 2.8.18 и текущего выпуска — один пункт');
});

test('выпуск: включает всё из 1.0.128 и тарбол', () => {
  assert.ok(section.includes('Включает всё из 1.0.128'), 'нет строки «Включает всё из 1.0.128»');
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
