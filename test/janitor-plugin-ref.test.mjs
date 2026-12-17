#!/usr/bin/env node
/**
 * 0702: стабильная ссылка на встроенный скрипт уборки — plugin:session-gc (C2).
 *
 * Ревью 0700/0701 и письмо workflow--138 (п.4) назвали остаток: встроенный путь
 * в карточке узла абсолютный и содержит версию плагина, поэтому после
 * обновления он мёртв. Здесь проверяется поведение четырёх мест:
 *   1) валидатор графа принимает ровно plugin:session-gc и отвергает plugin:other;
 *   2) scriptOf (через runJanitor) разрешает ссылку в годный файл текущего плагина;
 *   3) node-check даёт ok ссылке и warn абсолютному пути с версией;
 *   4) панель при пустом скрипте подставляет ссылку, сохранённый путь не трогает.
 *
 * Живое ~/.dsh не читается и не пишется: ссылка разрешается в tools/session-gc.mjs
 * этого дерева, node-check получает подставное окружение. Печать:
 * JANITOR PLUGIN REF OK: N/N или ... FAILED, код выхода 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLUGIN_SCRIPT, readNodeJanitor } from '../lib/graph/janitor.js';
import { runJanitor } from '../lib/janitor-run.js';
import { defaultJanitorScript } from '../lib/janitor-default.js';
import { checkNode } from '../lib/node-check.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CLIENT = fs.readFileSync(path.join(REPO, 'lib', 'client.js'), 'utf8');
const BUILTIN = fs.realpathSync(path.join(REPO, 'tools', 'session-gc.mjs'));
const VERSIONED = path.join(REPO, 'dsh-project-graph-1.0.0', 'tools', 'session-gc.mjs');
const SCRIPT = '/opt/dsh/session-gc.mjs';

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

/** Подставное окружение проверки узла: «на диске» ровно перечисленные файлы. */
function env(files) {
  const known = new Set(files);
  return {
    hasNode: true,
    exists: (target) => known.has(target),
    lstat: (target) => (known.has(target) ? { isFile: () => true, isSymbolicLink: () => false } : null),
    access: (target) => known.has(target),
  };
}

const report = (id) => ({ nodes: [], edges: [{ from: id, to: 'coordinator', kind: 'report' }] });
function janitorNode(script) {
  return {
    id: 'janitor-1',
    type: 'janitor',
    role: 'уборщик сессий',
    janitor: { script, deleteDays: 30, quarantineDays: 7 },
    schedule: { at: '03:00', timeZone: 'Europe/Moscow' },
  };
}
const found = (result, code, level) =>
  result.checks.find((item) => item.code === code && item.level === level) || null;

/* ---------- 1. валидатор графа ---------- */

await test('C2 валидатор принимает plugin:session-gc и берёт умолчания', () => {
  assert.equal(PLUGIN_SCRIPT, 'plugin:session-gc');
  const accepted = readNodeJanitor({ script: PLUGIN_SCRIPT, subagentDays: 5 }, 'janitor-1', 'structure/graph.json');
  assert.deepEqual(accepted.errors, [], JSON.stringify(accepted.errors));
  assert.equal(accepted.janitor.script, PLUGIN_SCRIPT, 'ссылка не дошла до узла');
  assert.equal(accepted.janitor.subagentDays, 5);
  assert.equal(accepted.janitor.archiveDays, 14);
  assert.equal(accepted.janitor.dryRun, true);
});

await test('C2 валидатор отвергает plugin:other, чужой токен и не-JS, рецепт называет ссылку', () => {
  for (const script of ['plugin:other', 'plugin:session-gc.mjs', 'plugin:', 'tools/session-gc.mjs']) {
    const refused = readNodeJanitor({ script }, 'janitor-1', 'structure/graph.json');
    assert.equal(refused.janitor, null, 'принят негодный скрипт: ' + script);
    const item = refused.errors.find((error) => error.code === 'invalid-janitor-script');
    assert.ok(item, 'нет находки invalid-janitor-script для ' + script);
    assert.match(item.fix, /plugin:session-gc/u, 'рецепт не называет стабильную ссылку: ' + script);
    assert.ok(item.fix.length > 0);
  }
  const absolute = readNodeJanitor({ script: SCRIPT }, 'janitor-1', 'structure/graph.json');
  assert.deepEqual(absolute.errors, [], 'абсолютный путь перестал приниматься');
  assert.equal(absolute.janitor.script, SCRIPT);
});

/* ---------- 2. scriptOf разрешает ссылку ---------- */

const hooks = {
  writeNodeReport: () => 'docs/janitor/2026-12-12.md',
  async deliverReport() { return { delivered: 'exchange/2026-12-12--janitor--01.md', problem: null }; },
};
const runWith = async (script) => {
  const seen = [];
  const spy = (command, args, options, callback) => {
    seen.push({ command, args: [...args], options: { ...options } });
    callback(null, '{"sessions":{"total":1}}', '');
  };
  const result = await runJanitor({
    root: REPO, node: janitorNode(script), graph: { edges: [] },
    at: new Date('2026-12-12T09:00:00Z'), execFile: spy, ...hooks,
  });
  return { result, seen };
};

let run = null;
await await test('C2 scriptOf: ссылка разрешается в годный файл текущего плагина', async () => {
  run = await runWith(PLUGIN_SCRIPT);
  assert.equal(run.result.state, 'done', run.result.message || '');
  assert.equal(run.seen.length, 1, 'скрипт запускается ровно один раз');
  assert.equal(run.seen[0].args[0], BUILTIN, 'запущен не realpath встроенного скрипта');
  assert.ok(fs.statSync(run.seen[0].args[0]).isFile(), 'разрешённый путь не файл');
  assert.ok(['.mjs', '.js'].includes(path.extname(run.seen[0].args[0]).toLowerCase()));
  assert.deepEqual(run.seen[0].args.slice(1, 2), ['--json']);
});

/* ---------- 3. node-check: ссылка и версионный путь ---------- */

await test('C2 node-check: ссылка разрешается в годный файл — ok', () => {
  const builtin = defaultJanitorScript().script;
  assert.ok(builtin, 'живой встроенный путь не найден');
  assert.equal(fs.realpathSync(builtin), BUILTIN, 'живой встроенный путь не совпал с tools/session-gc.mjs');
  const result = checkNode({ node: janitorNode(PLUGIN_SCRIPT), graph: report('janitor-1'), env: env([builtin]) });
  assert.equal(result.verdict, 'ok', JSON.stringify(result, null, 2));
  const item = found(result, 'janitor-script', 'ok');
  assert.ok(item, 'ссылка не подтверждена');
  assert.ok(item.message.includes(builtin), 'находка не называет разрешённый файл');
  assert.match(item.message, /переживает обновления/u);
});

await test('C2 node-check: неразрешимая ссылка — fail с перечнем мест', () => {
  const result = checkNode({ node: janitorNode(PLUGIN_SCRIPT), graph: report('janitor-1'), env: env([]) });
  assert.equal(result.verdict, 'fail', JSON.stringify(result, null, 2));
  const item = found(result, 'janitor-script', 'fail');
  assert.ok(item, 'неразрешимая ссылка не поймана');
  assert.match(item.message, /встроенный скрипт уборки не найден/u);
  assert.ok(item.fix.length > 0, 'у отказа нет рецепта');
});

await test('C2 node-check: абсолютный путь с версией плагина — warn', () => {
  const result = checkNode({ node: janitorNode(VERSIONED), graph: report('janitor-1'), env: env([VERSIONED]) });
  assert.equal(result.verdict, 'warn', JSON.stringify(result, null, 2));
  const item = found(result, 'janitor-script-versioned', 'warn');
  assert.ok(item, 'версионный путь не предупреждён');
  assert.match(item.message, /путь с версией/u);
  assert.match(item.message, /plugin:session-gc/u);
  assert.match(item.fix, /plugin:session-gc/u);
  const plain = checkNode({ node: janitorNode(SCRIPT), graph: report('janitor-1'), env: env([SCRIPT]) });
  assert.equal(plain.verdict, 'ok', 'обычный абсолютный путь получил warn');
});

/* ---------- 4. панель подставляет ссылку ---------- */

await test('C2 панель: пустой скрипт получает plugin:session-gc, сохранённый не перезаписывается', () => {
  const start = CLIENT.indexOf('function loadJanitorDefaultScript(id)');
  assert.notEqual(start, -1, 'в клиенте нет loadJanitorDefaultScript');
  const end = CLIENT.indexOf('\n        function ', start + 10);
  const loader = CLIENT.slice(start, end === -1 ? CLIENT.length : end);
  assert.ok(loader.includes('"plugin:session-gc"'), 'загрузчик не подставляет стабильную ссылку');
  assert.ok(loader.includes('!current.janitor.script.trim()'), 'загрузчик затирает сохранённый путь');
  assert.equal(CLIENT.includes('requestJson(BASE + "/api/janitor-default")'), false,
    'панель всё ещё берёт версионный путь у сервера');
  const sectionStart = CLIENT.indexOf('function renderNodeJanitorSection(node)');
  assert.notEqual(sectionStart, -1, 'нет блока «Уборка сессий»');
  const sectionEnd = CLIENT.indexOf('function renderNodeTimekeeperLogSection(', sectionStart);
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
console.log('JANITOR PLUGIN REF ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
