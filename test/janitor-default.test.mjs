#!/usr/bin/env node
/**
 * 0693: встроенный путь к скрипту уборки сессий.
 *
 * Модуль проверяется исполнением: окружение и пробы файла внедряются, настоящий
 * ~/.dsh не нужен и не трогается (кроме одного временного каталога). Клиент
 * проверяется по исходнику lib/client.js: окно уборщика без сохранённого скрипта
 * само спрашивает GET /api/janitor-default, подставляет путь в поле с атрибутом
 * data-janitor-script-default и показывает подпись; script:null оставляет
 * красную ошибку с рецептом из ответа.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defaultJanitorScript, isUsableJanitorScript } from '../lib/janitor-default.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLIENT = fs.readFileSync(path.join(HERE, '..', 'lib', 'client.js'), 'utf8');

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

const ENV = { DSH_HOME: '/opt/dsh-home', HOME: '/opt/user-home', DSH_DATA_DIR: '/var/lib/dsh' };
const EXPECTED = [
  '/opt/dsh-home/tools/session-gc.mjs',
  '/opt/user-home/.dsh/tools/session-gc.mjs',
  '/var/lib/dsh/tools/session-gc.mjs',
];

/* Пробы: какие пути существуют, какие из них ссылки и какие не читаются. */
function probeOf({ files = [], links = [], unreadable = [] } = {}) {
  const known = new Set([...files, ...links]);
  const linked = new Set(links);
  const denied = new Set(unreadable);
  return {
    lstat(target) {
      if (!known.has(target)) return null;
      return { isSymbolicLink: () => linked.has(target), isFile: () => true };
    },
    access: (target) => known.has(target) && !denied.has(target),
  };
}

test('C1 три кандидата в заданном порядке', () => {
  const answer = defaultJanitorScript({ env: ENV, probe: probeOf() });
  assert.deepEqual(answer.candidates, EXPECTED, 'кандидаты не совпали с порядком задания');
  assert.equal(answer.script, null, 'пустая машина: скрипт не выдуман');
});

test('C1 первый годный кандидат выигрывает', () => {
  const first = defaultJanitorScript({ env: ENV, probe: probeOf({ files: EXPECTED }) });
  assert.equal(first.script, EXPECTED[0], 'первый кандидат не выбран');
  const second = defaultJanitorScript({ env: ENV, probe: probeOf({ files: EXPECTED.slice(1) }) });
  assert.equal(second.script, EXPECTED[1], 'при отсутствии первого не выбран второй');
  const third = defaultJanitorScript({ env: ENV, probe: probeOf({ files: [EXPECTED[2]] }) });
  assert.equal(third.script, EXPECTED[2], 'третий кандидат не найден');
});

test('C1 негодный первый кандидат не мешает следующему', () => {
  const answer = defaultJanitorScript({
    env: ENV,
    probe: probeOf({ links: [EXPECTED[0]], files: [EXPECTED[1]] }),
  });
  assert.equal(answer.script, EXPECTED[1], 'симлинк первого кандидата остановил перебор');
});

test('C1 симлинк отклоняется', () => {
  const probe = probeOf({ links: [EXPECTED[0]] });
  assert.equal(isUsableJanitorScript(EXPECTED[0], probe), false, 'симлинк принят за скрипт');
  const answer = defaultJanitorScript({ env: ENV, probe: probeOf({ links: EXPECTED }) });
  assert.equal(answer.script, null, 'все кандидаты — ссылки: скрипт не должен быть выбран');
});

test('C1 .txt отклоняется, .js принимается', () => {
  const txt = '/opt/dsh-home/tools/session-gc.txt';
  const js = '/opt/dsh-home/tools/session-gc.js';
  assert.equal(isUsableJanitorScript(txt, probeOf({ files: [txt] })), false, '.txt принят за скрипт');
  assert.equal(isUsableJanitorScript(js, probeOf({ files: [js] })), true, '.js отклонён');
  assert.equal(isUsableJanitorScript(EXPECTED[0], probeOf()), false, 'несуществующий файл принят');
  const denied = probeOf({ files: [EXPECTED[0]], unreadable: [EXPECTED[0]] });
  assert.equal(isUsableJanitorScript(EXPECTED[0], denied), false, 'нечитаемый файл принят');
  const relative = probeOf({ files: ['tools/session-gc.mjs'] });
  assert.equal(isUsableJanitorScript('tools/session-gc.mjs', relative), false, 'относительный путь принят');
});

test('C1 рецепт называет файл и пример пути', () => {
  const answer = defaultJanitorScript({ env: ENV, probe: probeOf() });
  assert.match(answer.fix, /session-gc\.mjs/u, 'рецепт не называет session-gc.mjs');
  assert.ok(answer.fix.includes('/opt/dsh/tools/session-gc.mjs'), 'в рецепте нет примера абсолютного пути');
});

test('C1 без переменных окружения кандидатов нет и скрипт не выдуман', () => {
  const answer = defaultJanitorScript({ env: {}, probe: probeOf() });
  assert.deepEqual(answer.candidates, [], 'кандидаты выдуманы без переменных окружения');
  assert.equal(answer.script, null, 'скрипт выдуман без переменных окружения');
  assert.ok(answer.fix.length > 0, 'пустой рецепт');
});

test('C1 настоящие пробы: файл в DSH_HOME/tools находится', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0693-'));
  try {
    fs.mkdirSync(path.join(root, 'tools'));
    const script = path.join(root, 'tools', 'session-gc.mjs');
    fs.writeFileSync(script, 'export {};\n');
    const answer = defaultJanitorScript({ env: { DSH_HOME: root } });
    assert.equal(answer.script, script, 'настоящий fs не нашёл файл в DSH_HOME/tools');
    assert.equal(isUsableJanitorScript(script), true, 'настоящий fs не признал годный файл');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('C1 клиент спрашивает встроенный путь при открытии уборщика', () => {
  assert.ok(CLIENT.includes('requestJson(BASE + "/api/janitor-default")'),
    'клиент не запрашивает /api/janitor-default');
  assert.ok(CLIENT.includes('function loadJanitorDefaultScript(id)'),
    'в клиенте нет загрузчика встроенного пути');
  assert.ok(CLIENT.includes('if (isJanitorNode(node) && !draft.janitor.script.trim()) loadJanitorDefaultScript(node.id);'),
    'запрос не привязан к открытию уборщика без сохранённого скрипта');
  assert.ok(CLIENT.includes('!current.janitor.script.trim()'),
    'загрузчик затирает уже введённый человеком путь');
  const start = CLIENT.indexOf('function renderNodeJanitorSection(node)');
  const end = CLIENT.indexOf('function renderNodeTimekeeperLogSection(', start);
  assert.ok(start !== -1 && end > start, 'не найден блок «Уборка сессий»');
  const section = CLIENT.slice(start, end);
  assert.ok(section.includes('"data-janitor-script-default": "1"'),
    'у поля пути нет атрибута data-janitor-script-default');
  assert.ok(section.includes('встроенный путь: подставлен сам, можно изменить'),
    'нет подписи «встроенный путь: подставлен сам, можно изменить»');
  assert.ok(section.includes('"data-janitor-default-error": "1"'),
    'нет красной ошибки для ответа script:null');
  assert.ok(section.includes('janitorDefault.fix'), 'ошибка не берёт рецепт из ответа');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('JANITOR DEFAULT ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
