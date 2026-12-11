/**
 * 0680: исторический долг первого (текущего) раздела не противоречит выпуску.
 *
 * Страж свежести долга. Подраздел «### Исторический долг» текущего выпуска не
 * должен называть открытыми задания, которые вошли в этот же выпуск. Номера
 * выпуска берутся из пункта «Включает всё из …» и из заголовков пунктов.
 * Цитаты долга снимаются с проверки: «снят… заданием N» — это факт снятия,
 * «документ N» — ссылка на документ плана, а не остаток работ. Всё остальное
 * упоминание задания выпуска в долге — провал.
 *
 * Отдельно держим факт снятия клиентских расхождений 0420/0421 и отсутствие
 * прежней формулировки «потолок 100 при 102» в долге.
 *
 * Версия берётся из package.json; литерала версии в тесте нет (release-doctor).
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
const CURRENT = HEADINGS[0];
const SECTION = CURRENT
  ? notes.slice(CURRENT.at, HEADINGS[1] ? HEADINGS[1].at : notes.length)
  : '';

/** Текст подраздела «### Исторический долг» до следующего заголовка. */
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

/** Номера заданий выпуска: пункт «Включает всё из …» плюс заголовки пунктов. */
function releaseTasks(section) {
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

/** Номера, которые долг называет открытыми: цитаты снятых заданий не в счёт. */
function debtTasksOpen(debt) {
  const text = debt
    .replace(/снят[а-яё]*\s+заданием\s+0\d{3}/giu, ' ')
    .replace(/документ[а-яё]*\s+0\d{3}/giu, ' ');
  return [...text.matchAll(/(?<!\d)(0\d{3})(?!\d)/gu)].map((match) => match[1]);
}

const DEBT = debtOf(SECTION);
const RELEASE = releaseTasks(SECTION);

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

test('0680: первый раздел — текущий выпуск, в нём есть исторический долг', () => {
  assert.ok(CURRENT, 'в RELEASES.md нет раздела ## X.Y.Z');
  assert.equal(CURRENT.version, VERSION, 'первый раздел не совпал с package.json');
  assert.ok(DEBT, 'в разделе ' + VERSION + ' нет «### Исторический долг»');
});

test('0680: номера выпуска и долг читаются', () => {
  assert.ok(RELEASE.size >= 10, 'в «Включает всё из …» и заголовках пунктов нет номеров заданий');
  assert.ok(RELEASE.has('0670'), 'раздел выпуска не называет 0670');
  assert.ok(DEBT.trim().length > 0, 'исторический долг пуст');
});

test('0680: долг не называет открытыми задания, вошедшие в выпуск', () => {
  const open = debtTasksOpen(DEBT).filter((id) => RELEASE.has(id));
  assert.deepEqual(open, [], 'долг называет открытыми задания выпуска: ' + open.join(', '));
});

test('0680: снятие 0420/0421 названо, прежняя формулировка убрана', () => {
  assert.match(SECTION, /расхождения 0420\/0421 сняты/u,
    'в текущем разделе нет строки о снятии расхождений 0420/0421');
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
