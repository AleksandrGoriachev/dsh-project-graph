#!/usr/bin/env node
/**
 * 0693/0696: встроенный путь к скрипту уборки сессий.
 *
 * С 0696 скрипт — часть плагина, поэтому первым кандидатом обязан идти
 * каталог установленного плагина (tools/session-gc.mjs), и только потом
 * внешние места. Модуль проверяется исполнением: окружение, пробы файла и
 * адрес модуля внедряются, настоящий ~/.dsh не нужен и не трогается.
 * Отдельная проверка — живой вызов без внедрения: он обязан найти скрипт
 * внутри самого плагина. Клиент проверяется по исходнику lib/client.js:
 * окно уборщика без сохранённого скрипта само подставляет стабильную ссылку
 * plugin:session-gc и показывает подпись; сохранённый путь не перезаписывается.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { defaultJanitorScript, isUsableJanitorScript } from '../lib/janitor-default.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CLIENT = fs.readFileSync(path.join(REPO, 'lib', 'client.js'), 'utf8');

/** Поддельный установленный плагин: package.json в корне и модуль в lib. */
const PLUGIN = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0696-plugin-'));
fs.mkdirSync(path.join(PLUGIN, 'lib'), { recursive: true });
fs.writeFileSync(path.join(PLUGIN, 'package.json'), JSON.stringify({ name: 'fake-plugin', version: '0.0.1' }));
const MODULE_URL = pathToFileURL(path.join(PLUGIN, 'lib', 'janitor-default.js')).href;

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
const PLUGIN_SCRIPT = path.join(PLUGIN, 'tools', 'session-gc.mjs');
const EXTERNAL = [
  '/opt/dsh-home/tools/session-gc.mjs',
  '/opt/user-home/.dsh/tools/session-gc.mjs',
  '/var/lib/dsh/tools/session-gc.mjs',
];
const EXPECTED = [PLUGIN_SCRIPT, ...EXTERNAL];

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

function answer(options = {}) {
  return defaultJanitorScript({ env: ENV, moduleUrl: MODULE_URL, probe: probeOf(), ...options });
}

test('C3 кандидаты: плагин первым, затем три внешних места', () => {
  const found = answer();
  assert.deepEqual(found.candidates, EXPECTED, 'кандидаты не совпали с порядком задания');
  assert.equal(found.script, null, 'пустая машина: скрипт не выдуман');
});

test('C3 первый годный кандидат выигрывает', () => {
  assert.equal(answer({ probe: probeOf({ files: EXPECTED }) }).script, PLUGIN_SCRIPT,
    'скрипт плагина не выиграл у внешних кандидатов');
  assert.equal(answer({ probe: probeOf({ files: EXTERNAL }) }).script, EXTERNAL[0],
    'при отсутствии плагина не выбран DSH_HOME/tools');
  assert.equal(answer({ probe: probeOf({ files: [EXTERNAL[1]] }) }).script, EXTERNAL[1],
    'не выбран домашний каталог');
  assert.equal(answer({ probe: probeOf({ files: [EXTERNAL[2]] }) }).script, EXTERNAL[2],
    'не выбран каталог данных');
});

test('C3 негодный первый кандидат не мешает следующему', () => {
  const found = answer({ probe: probeOf({ links: [PLUGIN_SCRIPT], files: [EXTERNAL[0]] }) });
  assert.equal(found.script, EXTERNAL[0], 'симлинк скрипта плагина остановил перебор');
});

test('C3 симлинк отклоняется', () => {
  assert.equal(isUsableJanitorScript(EXTERNAL[0], probeOf({ links: [EXTERNAL[0]] })), false,
    'симлинк принят за скрипт');
  assert.equal(answer({ probe: probeOf({ links: EXPECTED }) }).script, null,
    'все кандидаты — ссылки: скрипт не должен быть выбран');
});

test('C3 .txt отклоняется, .js принимается', () => {
  const txt = '/opt/dsh-home/tools/session-gc.txt';
  const js = '/opt/dsh-home/tools/session-gc.js';
  assert.equal(isUsableJanitorScript(txt, probeOf({ files: [txt] })), false, '.txt принят за скрипт');
  assert.equal(isUsableJanitorScript(js, probeOf({ files: [js] })), true, '.js отклонён');
  assert.equal(isUsableJanitorScript(EXTERNAL[0], probeOf()), false, 'несуществующий файл принят');
  const denied = probeOf({ files: [EXTERNAL[0]], unreadable: [EXTERNAL[0]] });
  assert.equal(isUsableJanitorScript(EXTERNAL[0], denied), false, 'нечитаемый файл принят');
  assert.equal(isUsableJanitorScript('tools/session-gc.mjs', probeOf({ files: ['tools/session-gc.mjs'] })), false,
    'относительный путь принят');
});

test('C3 рецепт называет файл, плагин и пример пути', () => {
  const found = answer();
  assert.match(found.fix, /session-gc\.mjs/u, 'рецепт не называет session-gc.mjs');
  assert.match(found.fix, /плагин/u, 'рецепт не говорит про плагин');
  assert.ok(found.fix.includes('/opt/dsh/tools/session-gc.mjs'), 'в рецепте нет примера абсолютного пути');
});

test('C3 без переменных окружения остаётся только кандидат плагина', () => {
  const found = defaultJanitorScript({ env: {}, moduleUrl: MODULE_URL, probe: probeOf() });
  assert.deepEqual(found.candidates, [PLUGIN_SCRIPT], 'кандидаты выдуманы без переменных окружения');
  assert.equal(found.script, null, 'скрипт выдуман без файла');
  assert.ok(found.fix.length > 0, 'пустой рецепт');
});

test('C3 настоящие пробы: скрипт в tools плагина находится первым', () => {
  fs.mkdirSync(path.join(PLUGIN, 'tools'), { recursive: true });
  const script = path.join(PLUGIN, 'tools', 'session-gc.mjs');
  fs.writeFileSync(script, 'export {};\n');
  const found = defaultJanitorScript({ env: { DSH_HOME: path.join(PLUGIN, 'elsewhere') }, moduleUrl: MODULE_URL });
  assert.equal(found.script, script, 'настоящий fs не нашёл скрипт в каталоге плагина');
  assert.equal(isUsableJanitorScript(script), true, 'настоящий fs не признал годный файл');
});

test('C3 живой встроенный путь: скрипт самого плагина', () => {
  const found = defaultJanitorScript({ env: {} });
  assert.equal(found.script, path.join(REPO, 'tools', 'session-gc.mjs'),
    'живой вызов не нашёл tools/session-gc.mjs в корне плагина');
});

test('C3 настоящий fs: без плагина находится DSH_HOME/tools', () => {
  fs.rmSync(path.join(PLUGIN, 'tools'), { recursive: true, force: true });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0696-dsh-'));
  try {
    fs.mkdirSync(path.join(home, 'tools'));
    const script = path.join(home, 'tools', 'session-gc.mjs');
    fs.writeFileSync(script, 'export {};\n');
    const found = defaultJanitorScript({ env: { DSH_HOME: home }, moduleUrl: MODULE_URL });
    assert.equal(found.script, script, 'настоящий fs не нашёл файл в DSH_HOME/tools');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('C3 клиент подставляет стабильную ссылку при открытии уборщика', () => {
  assert.ok(CLIENT.includes('function loadJanitorDefaultScript(id)'),
    'в клиенте нет загрузчика встроенного пути');
  assert.ok(CLIENT.includes('if (isJanitorNode(node) && !draft.janitor.script.trim()) loadJanitorDefaultScript(node.id);'),
    'загрузчик не привязан к открытию уборщика без сохранённого скрипта');
  const start = CLIENT.indexOf('function loadJanitorDefaultScript(id)');
  const end = CLIENT.indexOf('\n        function ', start + 10);
  const loader = CLIENT.slice(start, end === -1 ? CLIENT.length : end);
  assert.ok(loader.includes('"plugin:session-gc"'), 'загрузчик не подставляет стабильную ссылку');
  assert.ok(loader.includes('!current.janitor.script.trim()'),
    'загрузчик затирает уже сохранённый путь');
  assert.equal(CLIENT.includes('requestJson(BASE + "/api/janitor-default")'), false,
    'панель всё ещё запрашивает версионный путь у сервера');
  const sectionStart = CLIENT.indexOf('function renderNodeJanitorSection(node)');
  const sectionEnd = CLIENT.indexOf('function renderNodeTimekeeperLogSection(', sectionStart);
  assert.ok(sectionStart !== -1 && sectionEnd > sectionStart, 'не найден блок «Уборка сессий»');
  const section = CLIENT.slice(sectionStart, sectionEnd);
  assert.ok(section.includes('"data-janitor-script-default": "1"'),
    'у поля пути нет атрибута data-janitor-script-default');
  assert.ok(section.includes('встроенный путь: стабильная ссылка на скрипт плагина, переживает обновления'),
    'нет подписи о стабильной ссылке и переживании обновлений');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('JANITOR DEFAULT ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
fs.rmSync(PLUGIN, { recursive: true, force: true });
process.exit(failures.length === 0 ? 0 : 1);
