/**
 * 0514/0515: выпуск — версия, release notes, установка.
 * Живой инвариант: текущий раздел — первый ## в RELEASES.md; строка пары
 * текущего выпуска честно ждёт проверки и не несёт чисел. Исторические
 * числа живут в разделах своих выпусков и сюда не относятся.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');
const pkg = JSON.parse(read('package.json'));
const releases = read('docs/RELEASES.md');
const readme = read('README.md');
const install = read('docs/INSTALL-STORE.md');
const VERSION = String(pkg.version || '').trim();
const HEADINGS = [...releases.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)]
  .map((match) => ({ version: match[1], at: match.index }));
const CURRENT = HEADINGS[0] ? HEADINGS[0].version : '';
const PREVIOUS = HEADINGS[1] ? HEADINGS[1].version : '';
const PAIR = 'Пара ' + CURRENT + ' + 2.8.18: проверка ожидается';

function versionParts(value) {
  return String(value).split('.').map((part) => Number(part));
}

function newer(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index];
  }
  return false;
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0515: package.json называет текущий выпуск', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u);
});

test('0515: текущий раздел выше предыдущего и строка пары без чисел', () => {
  assert.ok(HEADINGS.length >= 2, 'в RELEASES.md меньше двух разделов');
  assert.ok(CURRENT && PREVIOUS, 'нет текущего или предыдущего раздела');
  assert.ok(newer(CURRENT, PREVIOUS), 'текущий раздел не новее предыдущего: ' + CURRENT + ' / ' + PREVIOUS);
  assert.ok(HEADINGS[0].at < HEADINGS[1].at, 'текущий раздел должен быть выше предыдущего');
  const section = releases.slice(HEADINGS[0].at, HEADINGS[1].at);
  const lines = section.split(/\r?\n/u);
  assert.ok(section.includes(PAIR), 'нет строки пары текущего выпуска: ' + PAIR);
  const at = lines.findIndex((line) => line.includes(PAIR));
  /* Пункт целиком: маркер и все строки-продолжения с отступом. */
  let paragraph = lines[at];
  for (let index = at + 1; index < lines.length && /^\s+\S/u.test(lines[index]); index += 1) {
    paragraph += '\n' + lines[index];
  }
  assert.match(paragraph, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании нет даты запроса');
  /*
   * После удаления версий, дат и номера письма во всём пункте не должно
   * остаться ни одной цифры: любая цифра — непроверенное заявление о паре.
   */
  const withoutFacts = paragraph
    .replace(/\d+\.\d+\.\d+/gu, '')
    .replace(/\d{2}\.\d{2}\.\d{4}/gu, '')
    .replace(/--\d+/gu, '');
  assert.equal(/\d/u.test(withoutFacts), false,
    'маркер ожидания не должен содержать чисел: ' + paragraph);
  /*
   * Парная лексика в любой строке текущего раздела не может нести числовое
   * заявление. Ссылка «числа — в разделе 1.0.97» — не заявление: числа
   * живут в разделе своего выпуска и проверяются там.
   */
  for (const line of lines) {
    if (!/pair-smoke|gate записи|shadow/iu.test(line)) continue;
    /* Ссылка «числа — в разделе 1.0.97» чисел не несёт — это не заявление. */
    if (/числа\s+—\s+в\s+разделе/iu.test(line) && !/\d+\s*\/\s*\d+/u.test(line)) continue;
    assert.equal(/\d+\s*\/\s*\d+/u.test(line) || /shadow[^\n]*\d/iu.test(line), false,
      'нельзя заявлять непроверенное: ' + line.trim());
  }
});

test('0515: README и INSTALL-STORE называют текущий выпуск', () => {
  const installSection = readme.slice(readme.indexOf('## Установка'));
  assert.ok(installSection.includes(VERSION), 'README не называет текущий выпуск');
  assert.ok(installSection.includes('releases/download/v' + VERSION + '/dsh-project-graph-' + VERSION + '.tgz'),
    'ссылка установки не ведёт на текущий выпуск');
  assert.ok(install.includes('Текущий выпуск пакета — ' + VERSION), 'INSTALL-STORE не называет текущий выпуск');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE TEST OK: ' + passed + '/' + passed);
