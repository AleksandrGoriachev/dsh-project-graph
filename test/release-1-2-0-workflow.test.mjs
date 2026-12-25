/**
 * Notes текущего выпуска: подтверждённые факты релиза Workflow 2.8.28/0.9.46
 * и корректный статус пары. Тест берёт выпуск из имени файла, требует, чтобы
 * раздел был первым и выше 1.1.0, проверяет номер задачи 0275, id/тег/дату/
 * URL релиза, размеры и sha256 ключевых ассетов, установку движка в оба корня
 * и не перезапущенный DSH-хост, маркер ожидания пары и отсутствие
 * преждевременного claim «пара проверена» или «панель проверена». Старые
 * разделы 1.1.0/1.0.139 не переписаны.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const NAME = /(?:^|\/)release-(\d+)-(\d+)-(\d+)-workflow/u.exec(import.meta.filename);
const VERSION = NAME ? NAME.slice(1, 4).join('.') : '';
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

/** Экранирование строки для RegExp. */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('выпуск: раздел первый и выше 1.1.0; старые разделы 1.1.0/1.0.139 на месте', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.1.0', 'предыдущий раздел не 1.1.0: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.includes('## 1.1.0'), 'раздел 1.1.0 потерян');
  assert.ok(notes.includes('## 1.0.139'), 'раздел 1.0.139 потерян');
  const old = notes.slice(notes.indexOf('## 1.1.0'));
  assert.ok(old.includes('Выпуск 1.1.0 включает уже принятые 0771–0786'),
    'раздел 1.1.0 изменён');
  assert.ok(old.includes('tag `v1.0.139` на `5e4b83c`'), 'раздел 1.0.139 изменён');
  assert.ok(old.includes('published 2026-12-25T02:52:24Z'),
    'раздел 1.0.139 потерял дату публикации');
});

test('выпуск: Workflow 2.8.28 — задача 0275 принята, 0274 закрыт до работы', () => {
  const item = itemOf('Релиз Workflow 2.8.28/0.9.46');
  for (const phrase of ['Задача 0275 принята', '0274 закрыт до работы']) {
    assert.ok(item.includes(phrase), 'в пункте релиза Workflow нет: ' + phrase);
  }
  assert.match(flat, /0274\s+закрыт\s+до\s+работы/u, 'нет факта: 0274 закрыт до работы');
  const withoutClosed = section.replace(/0274\s+закрыт\s+до\s+работы/gu, '');
  assert.equal(withoutClosed.includes('0274'), false,
    'Workflow 0274 упомянут вне факта закрытия');
});

test('выпуск: Workflow 2.8.28 — v2.8.28, id 497577157, tag, published, URL', () => {
  const item = itemOf('Релиз Workflow 2.8.28/0.9.46');
  for (const phrase of ['`v2.8.28`', 'release id 497577157',
    'tag commit `5f16beb320c1412b14e6bd22778340969eeee5cf`',
    'published 2026-12-25T17:53:35Z',
    'https://github.com/AleksandrGoriachev/subagent-workflow/releases/tag/v2.8.28']) {
    assert.ok(item.includes(phrase), 'в пункте релиза Workflow нет: ' + phrase);
  }
});

test('выпуск: Workflow 2.8.28 — ассеты, размеры и sha256', () => {
  const item = itemOf('Релиз Workflow 2.8.28/0.9.46');
  for (const phrase of [
    '`subagent-workflow-2.8.28.tar.gz` — 5855750 байт',
    '`a0a57886ff4c247cdb7f7dad75909fdbf7001237d7b67861a970215ab6a6c27d`',
    '`subagent-workflow-2.8.28.zip` — 2981316 байт',
    '`1384cd55619e69bbf230fbe5b9a2051fb8ba808b2d6dff8892324532e587cb8b`',
    '`dsh-workflow-console-0.9.46.tgz` — 745073 байт',
    '`65afe07e2fe4a4e06f20dab226cd671440d3cb47c0d47006267df30f9feccd6a`']) {
    assert.ok(item.includes(phrase), 'в пункте релиза Workflow нет: ' + phrase);
  }
});

test('выпуск: Workflow 2.8.28 — движок в оба корня, VERSION, doctor, хост не перезапускался', () => {
  const item = itemOf('Релиз Workflow 2.8.28/0.9.46');
  for (const phrase of ['Движок 2.8.28 установлен `init --force` в оба корня',
    '(`default-workspace` и `dsh-project-graph`)', '`VERSION` в обоих 2.8.28',
    '`doctor` OK', 'DSH-хост не перезапускался',
    'Панель 0.9.46 — ассет релиза',
    'её установка в профиль и живая проверка пары — после публикации ' + VERSION]) {
    assert.ok(item.includes(phrase), 'в пункте релиза Workflow нет: ' + phrase);
  }
});

test('выпуск: пара ' + VERSION + ' + 2.8.28/0.9.46 — ожидание, панель и проверка после публикации', () => {
  const need = 'Пара ' + VERSION + ' + 2.8.28 — проверка ожидается';
  const at = lines.findIndex((row) => row.includes(need));
  assert.ok(at >= 0, 'нет строки «' + need + '»');
  const item = flatItem(itemAt(at));
  for (const phrase of [need, 'Дата — 25.12.2026', 'живая пара с Workflow 0.9.46',
    '2.8.28/0.9.46 опубликованы',
    'установка панели 0.9.46 в профиль и живая проверка — после публикации ' + VERSION]) {
    assert.ok(item.includes(phrase), 'в пункте ожидания пары нет: ' + phrase);
  }
  assert.equal(/проверка\s+проведена/iu.test(item), false,
    'у пары ' + VERSION + ' заявлена проведённая проверка');
  assert.equal(/проверена/iu.test(item), false,
    'у пары ' + VERSION + ' есть claim «проверена»');
});

test('выпуск: нет преждевременного claim — пара/панель не названы проверенными', () => {
  const pairClaim = new RegExp('Пара\\s+' + escapeRegExp(VERSION)
    + '\\s*\\+\\s*2\\.8\\.\\d+[^\\n]*проверен', 'u');
  assert.equal(pairClaim.test(section), false,
    'в разделе есть утверждение «проверен» для пары ' + VERSION);
  assert.equal(/пар[аы][^\n]{0,80}проверена/iu.test(section), false,
    'в разделе есть утверждение, что пара проверена');
  assert.equal(/0\.9\.46[^\n]{0,80}проверена/iu.test(section), false,
    'в разделе есть утверждение, что панель 0.9.46 проверена');
  for (const stale of ['ещё не выпущена', 'без id и размера', 'на момент выпуска']) {
    assert.equal(section.includes(stale), false,
      'в разделе осталось устаревшее утверждение: ' + stale);
  }
  assert.ok(flat.includes('Живая пара ' + VERSION + ' + 2.8.28/0.9.46'),
    'живая пара не названа в «Что не проверено»');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE ' + VERSION + ' WORKFLOW TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE ' + VERSION + ' WORKFLOW TEST OK: ' + passed + '/' + passed);
