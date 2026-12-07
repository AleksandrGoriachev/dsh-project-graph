/**
 * 0514/0515: выпуск — версия, release notes, установка.
 * Версия берётся из package.json, без литералов текущего выпуска.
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
const PREVIOUS = HEADINGS[1] ? HEADINGS[1].version : '';
const PAIR = 'Пара ' + PREVIOUS + ' + 2.8.18 проверена на живом хосте после перезапуска DSH: '
  + '`pair-smoke` 8/8; gate записи 77/77 на дереве тега `v' + PREVIOUS + '`; '
  + 'доставка писем в живые сессии; shadow — 0 расхождений; версии пары зафиксированы.';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0515: package.json называет текущий выпуск', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u);
});

test('0515: текущий раздел выше предыдущего и содержит строку пары', () => {
  assert.equal(HEADINGS[0].version, VERSION, 'первый раздел не совпадает с package.json');
  assert.ok(PREVIOUS, 'нет предыдущего раздела');
  const top = releases.indexOf('## ' + VERSION);
  const old = releases.indexOf('## ' + PREVIOUS);
  assert.ok(top >= 0, 'нет раздела текущего выпуска');
  assert.ok(old >= 0, 'нет раздела предыдущего выпуска');
  assert.ok(top < old, 'текущий раздел должен быть выше предыдущего');
  const section = releases.slice(top, old);
  const factual = section.includes(PAIR);
  if (factual) {
    assert.ok(section.includes('`pair-smoke` 8/8'));
    assert.ok(section.includes('77/77'));
    assert.ok(section.includes('`v' + PREVIOUS + '`'));
    return;
  }
  /* Пока проверка пары не сделана, выпуск обязан честно ждать, а не заявлять цифры. */
  const marker = 'Пара ' + PREVIOUS + ' + 2.8.18';
  const lines = section.split(/\r?\n/u);
  const at = lines.findIndex((line) => line.includes(marker) && line.includes('ожидается'));
  assert.ok(at >= 0, 'согласованная строка пары отсутствует и нет состояния ожидания');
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
   * Парная лексика в любой строке раздела не может нести числовое
   * заявление — пункт мог быть разбит переносом или стоять отдельно.
   */
  for (const line of lines) {
    if (!/pair-smoke|gate записи|shadow/iu.test(line)) continue;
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
