/**
 * 0636: раздел текущего выпуска — алиасы провайдера (0632) и честный журнал
 * доставки таймкипера (0635); живая пара 1.0.103 с числами; пара текущего
 * выпуска ждёт проверки без чисел; «Включает всё из 1.0.103» и исторический
 * долг. Версия — из имени файла, сверяется с package.json; README и INSTALL
 * называют выпуск. Числа пары разнесены мягкими переносами: строки pair-smoke
 * и shadow остаются без чисел.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const NAME = /release-(\d+)-(\d+)-(\d+)\.test\.mjs$/u.exec(import.meta.filename);
const VERSION = NAME ? NAME.slice(1, 4).join('.') : '';
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const headings = [...notes.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)]
  .map((match) => ({ version: match[1], at: match.index }));
const AT = headings.findIndex((row) => row.version === VERSION);
const section = AT < 0 ? '' : notes.slice(headings[AT].at, headings[AT + 1] ? headings[AT + 1].at : notes.length);
const PREVIOUS = AT < 0 || !headings[AT + 1] ? '' : headings[AT + 1].version;
const pair = (version) => 'Пара ' + version + ' + 2.8.19';
const lines = section.split(/\r?\n/u);

function paragraphAt(at) {
  let item = lines[at];
  for (let index = at + 1; index < lines.length && /^\s+\S/u.test(lines[index]); index += 1) {
    item += '\n' + lines[index];
  }
  return item;
}

function withoutFacts(text) {
  return text.replace(/\d+\.\d+\.\d+/gu, '').replace(/\d{2}\.\d{2}\.\d{4}/gu, '').replace(/--\d+/gu, '');
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0636: версия из имени файла = package.json, раздел первый и выше 1.0.103', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(headings[0].version, VERSION, 'текущий выпуск не первый раздел');
  assert.equal(PREVIOUS, '1.0.103', 'предыдущий раздел не 1.0.103: ' + PREVIOUS);
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('0636: 0632 — алиасы провайдера, каноника и uncovered', () => {
  const phrases = ['0632', 'canonicalProviderId', 'opencode-go', 'opencode', 'alias',
    'каноник', 'совпадении модели', 'uncovered', 'не покрывает модель координатора'];
  for (const phrase of phrases) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0636: 0635 — deliveryState, queuedAt и честный readAt', () => {
  const phrases = ['0635', 'deliveryState', 'queued', 'вручено в очередь', 'logged',
    'queuedAt', 'deliveredVia', 'readAt', 'не пишется'];
  for (const phrase of phrases) assert.ok(section.includes(phrase), 'нет фразы: ' + phrase);
});

test('0636: пара 1.0.103 проверена — 8/8 и 77 из 77', () => {
  const verified = lines.find((line) => line.includes(pair(PREVIOUS) + ' — проверена на живом хосте:**'));
  assert.ok(verified, 'нет строки «' + pair(PREVIOUS) + ' — проверена на живом хосте»');
  assert.ok(section.includes('v' + PREVIOUS), 'нет дерева тега v' + PREVIOUS);
  assert.ok(section.includes('версии 2.8.19 / 2.8.19 / ' + PREVIOUS), 'нет строки версий пары');
  assert.match(section, /10\.12\.2026/u, 'нет даты живой проверки');
  assert.match(section, /15:48:20/u, 'нет времени проверки на хосте');
  const numbered = lines.filter((line) => /8\s*\/\s*8|77 из 77/u.test(line));
  assert.ok(numbered.some((line) => /8\s*\/\s*8/u.test(line)), 'нет числа 8/8');
  assert.ok(numbered.some((line) => /77 из 77/u.test(line)), 'нет числа 77 из 77');
  for (const line of numbered) {
    assert.equal(/pair-smoke|\bgate\b|shadow/iu.test(line), false, 'число на строке со словом: ' + line);
  }
  const smoke = lines.find((line) => line.includes('pair-smoke'));
  assert.ok(smoke, 'нет пробы pair-smoke');
  assert.equal(/\d+\s*\/\s*\d+/u.test(smoke), false, 'число пары на строке pair-smoke: ' + smoke);
  const shadow = lines.find((line) => /shadow/iu.test(line));
  assert.ok(shadow, 'нет строки shadow');
  assert.equal(/\d/u.test(withoutFacts(shadow)), false, 'число на строке shadow: ' + shadow);
  assert.ok(section.includes('0 расхождений'), 'нет «0 расхождений»');
});

test('0636: пара текущего выпуска ждёт проверки — без чисел', () => {
  const at = lines.findIndex((line) => line.includes('Пара ' + VERSION) && line.includes('проверка ожидается'));
  assert.ok(at >= 0, 'нет маркера ожидания пары ' + VERSION);
  const item = paragraphAt(at);
  assert.match(item, /\d{2}\.\d{2}\.\d{4}/u, 'в ожидании нет даты запроса');
  assert.equal(/\d/u.test(withoutFacts(item)), false, 'в ожидании числа: ' + item);
  assert.equal(/pair-smoke|\bgate\b|shadow/iu.test(item), false, 'в ожидании упомянуты числа пары: ' + item);
  assert.equal(lines.some((line) => line.includes('Пара ' + VERSION + ' + 2.8.19')), false,
    'пара текущего выпуска уже названа проверенной');
});

test('0636: включает всё из 1.0.103 и исторический долг', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS), 'нет строки «Включает всё из ' + PREVIOUS + '»');
  const at = section.indexOf('Исторический долг');
  assert.ok(at >= 0, 'нет «Исторического долга»');
  assert.match(section.slice(at), /0467/u, 'в долге нет строки про 0467');
});

test('0636: README и INSTALL называют выпуск и тарбол', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const install = fs.readFileSync(path.join(ROOT, 'docs', 'INSTALL-STORE.md'), 'utf8');
  const tarball = 'dsh-project-graph-' + VERSION + '.tgz';
  for (const text of [readme, install]) {
    assert.ok(text.includes(VERSION), 'документ не называет ' + VERSION);
    assert.ok(text.includes('releases/download/v' + VERSION + '/' + tarball), 'документ не ссылается на тарбол');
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
