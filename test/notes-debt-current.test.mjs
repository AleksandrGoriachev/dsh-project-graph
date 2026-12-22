/**
 * 0680/0688: исторический долг текущего раздела не противоречит составу выпуска.
 *
 * Страж свежести долга и не привязан к номеру выпуска: текущий раздел — первый
 * в docs/RELEASES.md, его версия сверяется с package.json, литерала версии в
 * тесте нет (release-doctor). Состав выпуска — номера, названные самим
 * разделом (пункт «Включает всё из …» и заголовки пунктов), плюс всё, что
 * раздел наследует по строке «Включает всё из X.Y.Z»: текущий выпуск включает
 * прошлый, тот — свой прошлый и так далее.
 *
 * 0680: долг первого раздела не называет открытыми задания, вошедшие в выпуск.
 * 0688: проверка перестала зависеть от того, что первым разделом был 1.0.111:
 * у выпуска с одним изменением (0681) собственных номеров мало, а требовать
 * строку о снятии расхождений 0420/0421 в первом разделе нельзя — это
 * исторический факт выпуска, в котором вошёл 0670 (сегодня — 1.0.111).
 *
 * Цитаты снимаются с проверки: «снят… заданием N» — факт снятия, «документ
 * N» — ссылка на документ плана, «расхождения NNNN/NNNN сняты» — факт снятия
 * пары, а не остаток работ. Всё остальное упоминание задания выпуска в долге —
 * провал.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const VERSION = String(pkg.version || '').trim();

const HEADINGS = [...notes.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)]
  .map((match) => ({ version: match[1], at: match.index }));
const SECTIONS = HEADINGS.map(({ version, at }, index) => ({
  version,
  text: notes.slice(at, HEADINGS[index + 1] ? HEADINGS[index + 1].at : notes.length),
}));
const BY_VERSION = new Map(SECTIONS.map((section) => [section.version, section]));
const CURRENT = SECTIONS[0] || { version: '', text: '' };

/** Текст подраздела «### Исторический долг» раздела до следующего заголовка. */
function debtOf(section) {
  const lines = section.split(/\r?\n/u);
  const at = lines.findIndex((line) => /^###\s+Исторический долг\s*$/u.test(line));
  if (at < 0) return '';
  let end = lines.length;
  for (let index = at + 1; index < lines.length; index += 1) {
    if (/^#{2,3}\s/u.test(lines[index])) {
      end = index;
      break;
    }
  }
  return lines.slice(at + 1, end).join('\n');
}

/** Версия, которую раздел объявляет строкой «Включает всё из X.Y.Z». */
function includedVersion(section) {
  const match = /Включает всё из\s+(\d+\.\d+\.\d+)/u.exec(section);
  return match ? match[1] : '';
}

/** Номера, названные самим разделом: пункт «Включает всё из …» и заголовки пунктов. */
function ownTasks(section) {
  const lines = section.split(/\r?\n/u);
  const tasks = new Set();
  const at = lines.findIndex((line) => line.includes('Включает всё из '));
  if (at >= 0) {
    let item = lines[at];
    for (let index = at + 1; index < lines.length && /^\s+\S/u.test(lines[index]); index += 1) {
      item += '\n' + lines[index];
    }
    for (const match of item.matchAll(/(?<!\d)(0\d{3})(?!\d)/gu)) tasks.add(match[1]);
  }
  for (const line of lines) {
    const heading = /^-\s+\*\*(.+?)\*\*/u.exec(line);
    if (!heading) continue;
    for (const match of heading[1].matchAll(/(?<!\d)(0\d{3})(?!\d)/gu)) tasks.add(match[1]);
  }
  return tasks;
}

/** Состав выпуска: свои номера плюс состав включённых выпусков (без циклов). */
function releaseTasks(version, path = new Set()) {
  const section = BY_VERSION.get(version);
  if (!section || path.has(version)) return new Set();
  const nested = new Set(path).add(version);
  const tasks = new Set(ownTasks(section.text));
  const included = includedVersion(section.text);
  if (included) {
    for (const id of releaseTasks(included, nested)) tasks.add(id);
  }
  return tasks;
}

/** Номера, которые долг называет открытыми: цитаты снятых заданий и ссылки на документы не в счёт. */
function debtTasksOpen(debt) {
  const text = debt
    .replace(/расхождения\s+0\d{3}\/0\d{3}/giu, ' ')
    .replace(/снят[а-яё]*\s+заданием\s+0\d{3}/giu, ' ')
    .replace(/документ[а-яё]*\s+0\d{3}/giu, ' ');
  return [...text.matchAll(/(?<!\d)(0\d{3})(?!\d)/gu)].map((match) => match[1]);
}

const DEBT = debtOf(CURRENT.text);
const RELEASE = releaseTasks(CURRENT.version);

let passed = 0;
const failures = [];
function test(name, body) {
  try {
    body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

test('0688: первый раздел — текущий выпуск, в нём есть исторический долг', () => {
  assert.ok(CURRENT.version, 'в RELEASES.md нет раздела ## X.Y.Z');
  assert.equal(CURRENT.version, VERSION, 'первый раздел не совпал с package.json');
  assert.ok(DEBT.trim().length > 0, 'в разделе ' + VERSION + ' нет «### Исторический долг»');
});

test('0688: состав выпуска и исторический долг читаются', () => {
  const own = ownTasks(CURRENT.text);
  assert.ok(own.size >= 1, 'первый раздел не называет ни одного задания');
  for (const id of own) assert.ok(RELEASE.has(id), 'состав выпуска не содержит свой номер ' + id);

  const included = includedVersion(CURRENT.text);
  if (included) {
    const source = BY_VERSION.get(included);
    assert.ok(source, 'строка «Включает всё из ' + included + '» называет неизвестный раздел');
    const inherited = ownTasks(source.text);
    assert.ok(inherited.size >= 1, 'раздел ' + included + ' не называет заданий — наследовать нечего');
    for (const id of inherited) assert.ok(RELEASE.has(id), 'раздел не унаследовал ' + id + ' из ' + included);
    assert.ok(RELEASE.size > own.size, 'состав выпуска не вырос от «Включает всё из ' + included + '»');
  }

  assert.ok(debtTasksOpen(DEBT).length >= 1, 'исторический долг не называет ни одного задания');
  assert.deepEqual(debtTasksOpen('Клиентские расхождения 0420/0421 сняты заданием 0670'), [],
    'цитата «сняты заданием N» не должна считаться открытым долгом');
  assert.deepEqual(debtTasksOpen('план нарезки — документ 0674'), [],
    'ссылка «документ N» не должна считаться открытым долгом');
  assert.deepEqual(debtTasksOpen('подтверждения не собраны — 0672'), ['0672'],
    'живое упоминание задания открытым долгом остаётся');
});

test('0688: долг не называет открытыми задания, вошедшие в выпуск', () => {
  const open = debtTasksOpen(DEBT).filter((id) => RELEASE.has(id));
  assert.deepEqual(open, [], 'долг называет открытыми задания выпуска: ' + open.join(', '));
});

test('0688: снятие 0420/0421 названо там, где 0670 вошёл в выпуск', () => {
  const named = SECTIONS.filter((section) => /расхождения 0420\/0421 сняты/u.test(section.text));
  assert.ok(named.length > 0, 'в RELEASES.md нет строки «расхождения 0420/0421 сняты»');
  const owners = named.filter((section) => ownTasks(section.text).has('0670'));
  assert.ok(owners.length > 0, 'снятие 0420/0421 не названо в выпуске, включившем 0670; названо в: '
    + (named.map((section) => section.version).join(', ') || 'нигде'));
  assert.equal(DEBT.includes('потолок 100 при 102'), false,
    'в долге осталась фраза «потолок 100 при 102»');
  assert.equal(DEBT.includes('13 карточек'), false, 'в долге осталось «13 карточек при 14»');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('NOTES DEBT CURRENT ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('NOTES DEBT CURRENT OK: ' + passed + '/' + passed);
