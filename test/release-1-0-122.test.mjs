/**
 * Текущий выпуск: уборщик переведён в рабочий режим (0725). `node-check` даёт
 * `fail` (`janitor-script-legacy`) на устаревшую копию скрипта вне плагина в
 * каталоге `tools`, fix — `plugin:session-gc`; свои скрипты с другим именем
 * допустимы, путь с версией плагина — `warn`; `--apply` только при
 * `deleteDays > 0` и `dryRun: false`; рабочее применение (локально) переносит
 * только положенное, активные/субагентские/свежие сессии защищены, повтор —
 * no-op; все шесть параметров узла и расписание перечитываются через API.
 * Тест пришпилен к выпуску: версия — из имени файла, литерала версии нет
 * (release-doctor). Проверяет: манифест и первый раздел notes называют выпуск,
 * раздел выше предыдущего (1.0.121); 0725 — сторож копии со стражами
 * janitor-stale-script 7/7 и janitor-live-mode 4/4; живой janitor-1 в рабочем
 * режиме (`plugin:session-gc`, `dryRun: false`, сроки 14/7/14/7, 00:30,
 * `node-check` ok 7/7, прогон без записи: 739 сессий, 621 субагентская,
 * 440 930 900 байт, к переносу 0, перенесено 0, «до правки узел указывал на
 * копию 11.12 — теперь это fail»); числа живой пары 1.0.121 + 2.8.19 на
 * отдельных строках (8/8, 77/77 на дереве тега `v1.0.121`, версии
 * 2.8.19 / 2.8.19 / 1.0.121, shadow без цифр, ассет 998566, хост
 * 14.12 15:30:34, `writeTesterReport` пишет файл с вердикта, расписание
 * 10:30 сохранено и перечитано, затем 00:30); «Что не проверено»; маркеры пар;
 * тарбол; «Включает всё из 1.0.121»; исторический долг (0467, 14 212 строк при
 * норме 1000, документ 0674, 915/965, 7 стэшей); README и INSTALL называют
 * выпуск и тарбол.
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

/** Строка раздела, где стоит число, или undefined. */
function lineWith(needle) {
  return lines.find((line) => line.includes(needle));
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
  assert.equal(PREVIOUS, '1.0.121', 'предыдущий раздел не 1.0.121: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: 0725 — уборщик в рабочем режиме и сторож устаревшей копии', () => {
  const phrases = ['0725',
    'Уборщик в рабочем режиме (0725)',
    '`node-check` даёт `fail`',
    'janitor-script-legacy',
    'fix —',
    'plugin:session-gc',
    'свои скрипты',
    'warn',
    '--apply',
    'deleteDays > 0',
    'dryRun: false',
    'no-op',
    'шесть параметров',
    'расписание',
    'перечитываются',
    'через API',
    'janitor-stale-script',
    '7/7',
    'janitor-live-mode',
    '4/4'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const firstItem = lines.findIndex((line) => /^-\s+\*\*/u.test(line));
  assert.ok(firstItem >= 0, 'в разделе нет пунктов списка');
  assert.ok(lines[firstItem].includes('Уборщик в рабочем режиме (0725)'),
    'первый пункт раздела — не 0725: ' + lines[firstItem]);
});

test('выпуск: живой janitor-1 переведён в рабочий режим, числа на отдельных строках', () => {
  const phrases = ['живой janitor-1',
    'Живой janitor-1 переведён в рабочий режим',
    'script: plugin:session-gc',
    'dryRun: false',
    'сроки 14/7/14/7',
    'расписание 00:30 Europe/Moscow',
    'verdict: ok',
    'Прогон без записи',
    'узел указывал на копию 11.12',
    'теперь это fail'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
  const sessions = lineWith('739');
  const subagents = lineWith('621');
  const bytes = lineWith('440 930 900');
  const transfer = lineWith('к переносу 0');
  const moved = lineWith('перенесено 0');
  assert.ok(sessions && sessions.includes('сессий'), 'нет строки «739 сессий»');
  assert.ok(subagents && subagents.includes('субагентская'), 'нет строки «621 субагентская»');
  assert.ok(bytes && bytes.includes('байт'), 'нет строки «440 930 900 байт»');
  assert.ok(transfer, 'нет строки «к переносу 0»');
  assert.ok(moved, 'нет строки «перенесено 0»');
  assert.notEqual(sessions, subagents, '739 и 621 стоят на одной строке');
  assert.notEqual(subagents, transfer, '621 и к переносу 0 стоят на одной строке');
  assert.notEqual(transfer, moved, 'к переносу 0 и перенесено 0 стоят на одной строке');
});

test('выпуск: маркеры пар — прошлая проверена, текущая ожидается', () => {
  const done = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19 — проверка проведена'));
  assert.ok(done, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.19 — проверка проведена»');
  const doneItem = itemAt(lines.indexOf(done));
  assert.match(doneItem, /14\.12\.2026/u, 'в проверенной паре ' + PREVIOUS + ' нет даты 14.12.2026');
  assert.equal(/\d/u.test(withoutFacts(doneItem)), false, 'в проверенной паре есть числа: ' + doneItem);
  const skipped = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped, 'нет строки «Пара ' + PREVIOUS + ' + 2.8.18 — отдельной проверки не ожидается»');
  const waiting = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.19 — проверка ожидается'));
  assert.ok(waiting, 'нет строки «Пара ' + VERSION + ' + 2.8.19 — проверка ожидается»');
  const waitingItem = itemAt(lines.indexOf(waiting));
  assert.match(waitingItem, /14\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты запроса 14.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false, 'в ожидании пары есть числа: ' + waitingItem);
  const wrong = lines.find((row) => row.includes('Пара ' + PREVIOUS + ' + 2.8.19') && row.includes('проверка ожидается'));
  assert.equal(wrong, undefined, 'маркер ожидания называет проверенную пару: ' + wrong);
});

test('выпуск: числа живой пары на отдельных строках', () => {
  const smoke = lineWith('8/8');
  const gate = lineWith('77/77');
  assert.ok(smoke && smoke.includes('pair-smoke') === false, 'метрика 8/8 делит строку со словом pair-smoke');
  assert.ok(gate && gate.includes('v1.0.121'), 'нет строки «77/77 на дереве тега v1.0.121»');
  assert.notEqual(smoke, gate, 'числа 8/8 и 77/77 стоят на одной строке');
  for (const metric of [smoke, gate]) {
    assert.equal(/pair-smoke|gate|shadow/u.test(metric), false,
      'метрика делит строку со служебным словом: ' + metric);
  }
  const shadow = lineWith('shadow');
  assert.ok(shadow, 'в абзаце пары нет строки shadow');
  assert.equal(/\d/u.test(shadow), false, 'на строке shadow есть цифры: ' + shadow);
  const versions = lineWith('версии 2.8.19 / 2.8.19 / ' + PREVIOUS);
  assert.ok(versions, 'нет строки версий пары');
  const host = lineWith('15:30:34');
  assert.ok(host && host.includes('14.12'), 'дата и хост пары не на одной строке');
  const asset = lineWith('998566');
  assert.ok(asset, 'в абзаце пары нет установки из ассета 998566');
  const pairSmoke = flat.includes('pair-smoke') && flat.includes('Проба');
  assert.ok(pairSmoke, 'в абзаце пары не названа проба pair-smoke');
  const report = lineWith('writeTesterReport');
  assert.ok(report && report.includes('вердикта'), 'writeTesterReport не пишет файл с вердикта');
  assert.ok(flat.includes('Вердикт: fail') && flat.includes('рассуждения отрезаны'),
    'в абзаце пары нет границы отчёта по вердикту');
  const schedule = lineWith('10:30');
  assert.ok(schedule && schedule.trim() === '10:30', 'нет отдельной строки 10:30');
  assert.ok(flat.includes('сохранено и перечитано'), 'расписание не сохранено и не перечитано');
  assert.ok(flat.includes('затем восстановлено'), 'расписание не восстановлено на 00:30');
  assert.ok(lineWith('00:30.'), 'нет отдельной строки 00:30');
});

test('выпуск: «Что не проверено» названо честно', () => {
  const phrases = ['Что не проверено',
    'не проверено',
    'Первая живая запись уборщика по расписанию',
    'проверка отчёта после неё',
    'промпт 1.0.118',
    'валидатор 1.0.119',
    'на живом',
    'окна 15.12'];
  for (const phrase of phrases) assert.ok(flat.includes(phrase), 'нет фразы: ' + phrase);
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
