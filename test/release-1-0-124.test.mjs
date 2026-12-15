/**
 * Текущий выпуск: тесты перестают оставлять мусор в /tmp (0731). `tools/test.mjs`
 * создаёт один каталог прогона `pg-test-run-*`, выставляет `TMPDIR, TEMP, TMP`
 * детям и чистит его в `finally`, на `SIGINT`/`SIGTERM` и `process.on('exit')`;
 * `--help` каталог не создаёт. Страж `test-run-tmp` — 8 из 8, мутации 6 из 8 и
 * 6 из 8. Notes честно называют остаток (критерии verify/red запускают тесты
 * напрямую и создают `pg-api-*`/`dsh-graph-*`, закрытие на уровне workflow) и
 * слепую зону стража (дети без `TMPDIR` вовсе). Живой janitor-1: прогон без
 * записи 739/621/440 930 900/0/0, `verdict: ok`, 7/7; уборка 15.12 00:30 не
 * состоялась — хост стартовал 06:48. Тест берёт версию из имени файла и
 * манифеста, проверяет первый раздел notes и раздел выше предыдущего (1.0.123);
 * маркеры пар (1.0.123 + 2.8.18 — не ожидается, 1.0.123 + 2.8.19 — ожидается),
 * «Включает всё из 1.0.123», тарбол, исторический долг и README/INSTALL.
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

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('выпуск: версия из имени файла = манифест, раздел первый и выше предыдущего', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.123', 'предыдущий раздел не 1.0.123: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: 0731 — один каталог прогона, TMPDIR детям, чистка на всех выходах', () => {
  const phrases = ['0731',
    'Тесты не мусорят в /tmp (0731)',
    'pg-test-run',
    'TMPDIR',
    'TEMP',
    'PG_RUNS_DIR',
    'task-regress',
    'finally',
    'SIGINT',
    'SIGTERM',
    'process.on(\'exit\')',
    '--help',
    'allowlist',
    'test-run-tmp',
    '8 из 8',
    '0 каталогов',
    'код падения',
    '6 из 8'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const firstItem = lines.findIndex((line) => /^-\s+\*\*/u.test(line));
  assert.ok(firstItem >= 0, 'в разделе нет пунктов списка');
  assert.ok(lines[firstItem].includes('Тесты не мусорят в /tmp (0731)'),
    'первый пункт раздела — не 0731: ' + lines[firstItem]);
  const guard = flatItem(itemAt(firstItem));
  assert.ok(guard.includes('mkdtemp(os.tmpdir())'), 'страж не называет mkdtemp(os.tmpdir())');
  assert.ok(guard.includes('process.exit(1)'), 'страж не называет process.exit(1)');
  assert.ok(guard.includes('exit ≠ 0'), 'страж не сохраняет код падения');
  assert.equal((guard.match(/6 из 8/gu) || []).length, 2, 'мутаций 6 из 8 должно быть две');
});

test('выпуск: остаток прямых запусков и слепая зона названы честно', () => {
  const marker = lines.find((row) => row.includes('Остаток и кто его закроет'));
  assert.ok(marker, 'нет пункта «Остаток и кто его закроет»');
  const item = flatItem(itemAt(lines.indexOf(marker)));
  for (const phrase of ['task-verify', 'task-red', 'напрямую', 'tools/test.mjs',
    'pg-api-*', 'dsh-graph-*', 'workflow', 'запрос отправлен',
    'слепая зона', 'дети без', 'TMPDIR', 'вовсе']) {
    assert.ok(item.includes(phrase), 'в остатке нет: ' + phrase);
  }
});

test('выпуск: живой janitor-1 назван числами, уборка 15.12 не состоялась', () => {
  const marker = lines.find((row) => row.includes('Живой janitor-1'));
  assert.ok(marker, 'нет строки «Живой janitor-1»');
  const item = flatItem(itemAt(lines.indexOf(marker)));
  for (const phrase of ['739 сессий', '621 субагентская', '440 930 900 байт',
    'к переносу 0', 'перенесено 0', 'verdict: ok', '7/7',
    'не состоялась', '06:48', 'следующее окно']) {
    assert.ok(item.includes(phrase), 'в пункте живого janitor-1 нет: ' + phrase);
  }
});

test('выпуск: «Что не проверено» названо честно', () => {
  const marker = lines.find((row) => row.includes('Что не проверено'));
  assert.ok(marker, 'нет строки «Что не проверено»');
  const item = flatItem(itemAt(lines.indexOf(marker)));
  for (const phrase of ['живая пара ' + PREVIOUS, 'первая реальная уборка (запись)',
    'промпт 1.0.118', 'валидатор 1.0.119', 'на живом', 'окна 15.12']) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
});

test('выпуск: маркеры пар — 2.8.18 не ожидается, 2.8.19 ожидается', () => {
  const seen = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19 — проверка проведена'));
  assert.equal(seen, undefined, 'в выпуске есть claim пары ' + PREVIOUS + ': ' + seen);
  const skipped = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается»');
  const skippedItem = itemAt(lines.indexOf(skipped));
  assert.match(skippedItem, /15\.12\.2026/u, 'в маркере 2.8.18 нет даты 15.12.2026');
  assert.equal(skippedItem.includes('проверка ожидается'), false,
    '«не ожидается» засчитано как ожидание: ' + skippedItem);
  const waiting = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19 — проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.19 — проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /15\.12\.2026/u, 'в ожидании пары ' + PREVIOUS + ' нет даты запроса 15.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false, 'в ожидании пары есть числа: ' + waitingItem);
  assert.notEqual(skippedItem, waitingItem, 'маркеры 2.8.18 и 2.8.19 — один пункт');
  const wrong = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19') && row.includes('проверка ожидается'));
  assert.ok(wrong, 'нет ожидания пары ' + PREVIOUS + ' + 2.8.19');
});

test('выпуск: включает всё из предыдущего и тарбол', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS), 'нет строки «Включает всё из ' + PREVIOUS + '»');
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
});

test('выпуск: README и INSTALL называют выпуск и тарбол', () => {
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
