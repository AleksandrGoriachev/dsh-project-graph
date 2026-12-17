#!/usr/bin/env node
/**
 * 0725: сторож устаревшей копии скрипта уборки (C1).
 *
 * Уборщик, настроенный на копию установщика ~/.dsh/tools/session-gc.mjs, не
 * обновляется вместе с плагином и не защищает субагентские сессии. Проверки:
 * копия вне плагина — fail с кодом janitor-script-legacy и рецептом
 * plugin:session-gc; стабильная ссылка и свой скрипт — ok; путь с версией
 * плагина — по-прежнему warn; аргументы запуска дают --apply только при
 * deleteDays>0 и dryRun:false; все параметры конфига переживают круг
 * updateNode/readGraph вместе с расписанием.
 *
 * Печатает JANITOR STALE SCRIPT OK: N/N или ... FAILED, код выхода 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { checkNode } from '../lib/node-check.js';
import { defaultJanitorScript } from '../lib/janitor-default.js';
import { janitorArgs } from '../lib/janitor-run.js';
import { createGraphRuntime, readGraph, saveSchedule, updateNode } from '../lib/api.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** 0702: живой встроенный скрипт этого дерева — ссылка обязана в него разрешиться. */
const BUILTIN = defaultJanitorScript().script;
/** Путь внутри версионного каталога плагина: остаётся warn, не legacy. */
const VERSIONED = '/opt/plugins/dsh-project-graph-1.0.0/tools/session-gc.mjs';
const REPORT = { nodes: [], edges: [{ from: 'janitor-1', to: 'coordinator', kind: 'report' }] };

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

/** Подставное окружение: «на диске» только перечисленные файлы, обычные и читаемые. */
function envKnown(files) {
  const known = new Set(files);
  return {
    hasNode: true,
    exists: (target) => known.has(target),
    lstat: (target) => (known.has(target) ? { isFile: () => true, isSymbolicLink: () => false } : null),
    access: (target) => known.has(target),
  };
}

const nodeWith = (script, extra = {}) => ({
  id: 'janitor-1',
  role: 'уборщик сессий',
  janitor: { script, deleteDays: 14, ...extra },
  schedule: { at: '03:00', timeZone: 'Europe/Moscow' },
});

const finding = (result, code) => result.checks.find((item) => item.code === code) || null;

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0725-stale-'));
process.on('exit', () => {
  try { fs.rmSync(temp, { recursive: true, force: true }); } catch { /* временный каталог */ }
});

/* ---------- 1. устаревшая копия установщика ---------- */
test('C1 копия <home>/.dsh/tools/session-gc.mjs: fail с рецептом на plugin:session-gc', () => {
  const stale = path.join(temp, 'home', '.dsh', 'tools', 'session-gc.mjs');
  const result = checkNode({ node: nodeWith(stale), graph: REPORT, env: envKnown([stale]) });
  assert.equal(result.verdict, 'fail', JSON.stringify(result, null, 2));
  const item = finding(result, 'janitor-script-legacy');
  assert.ok(item, 'устаревшая копия не поймана');
  assert.equal(item.level, 'fail');
  assert.match(item.message, /устаревшая копия вне плагина/u);
  assert.ok(item.message.includes(stale), 'находка не называет путь копии');
  assert.match(item.fix, /plugin:session-gc/u, 'рецепт не советует стабильную ссылку');
});

test('C1 plugin:session-gc: ok', () => {
  assert.ok(BUILTIN, 'живой встроенный скрипт не найден: ' + BUILTIN);
  const result = checkNode({ node: nodeWith('plugin:session-gc'), graph: REPORT, env: envKnown([BUILTIN]) });
  assert.equal(result.verdict, 'ok', JSON.stringify(result, null, 2));
  assert.equal(finding(result, 'janitor-script-legacy'), null);
  assert.ok(finding(result, 'janitor-script'), 'ссылка не подтверждена');
});

test('C1 свой скрипт my-cleanup.mjs: ok', () => {
  const custom = path.join(temp, 'my-cleanup.mjs');
  fs.writeFileSync(custom, '// своя уборка\n');
  const result = checkNode({ node: nodeWith(custom), graph: REPORT });
  assert.equal(result.verdict, 'ok', JSON.stringify(result, null, 2));
  assert.equal(finding(result, 'janitor-script-legacy'), null, 'свой скрипт обвинён как копия');
});

test('C1 путь с версией плагина: warn, не legacy', () => {
  const result = checkNode({ node: nodeWith(VERSIONED), graph: REPORT, env: envKnown([VERSIONED]) });
  assert.equal(result.verdict, 'warn', JSON.stringify(result, null, 2));
  assert.ok(finding(result, 'janitor-script-versioned'), 'версионный путь не предупреждён');
  assert.equal(finding(result, 'janitor-script-legacy'), null, 'версионный путь обвинён как копия');
});

/* ---------- 2. аргументы запуска: --apply только в рабочем режиме ---------- */
const CONFIG = { dryRun: false, deleteDays: 14, subagentDays: 7, archiveDays: 21, quarantineDays: 7 };

test('C1 janitorArgs: рабочий режим даёт --apply и все флаги', () => {
  const args = janitorArgs(CONFIG);
  assert.ok(args.includes('--apply'), 'dryRun:false + deleteDays:14 не дали --apply');
  for (const flag of ['--json', '--subagent-days', '--archive-days', '--quarantine-days', '--max']) {
    assert.ok(args.includes(flag), 'нет флага ' + flag);
  }
  assert.equal(args[args.indexOf('--subagent-days') + 1], '7');
  assert.equal(args[args.indexOf('--archive-days') + 1], '21');
  assert.equal(args[args.indexOf('--quarantine-days') + 1], '7');
});

test('C1 janitorArgs: dryRun:true и deleteDays:null — без --apply', () => {
  assert.ok(!janitorArgs({ ...CONFIG, dryRun: true }).includes('--apply'), 'dryRun:true получил --apply');
  assert.ok(!janitorArgs({ ...CONFIG, deleteDays: null }).includes('--apply'), 'пустой deleteDays получил --apply');
});

/* ---------- 3. полный круг параметров через API ---------- */
test('C1 полный круг: script, сроки, dryRun и schedule сохранены и перечитаны', () => {
  const root = path.join(temp, 'project');
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1,
    nodes: [
      { id: 'coordinator', role: 'координатор' },
      { id: 'janitor-1', type: 'janitor', role: 'уборщик сессий', schedule: { at: '03:00', timeZone: 'Europe/Moscow' } },
    ],
    edges: [{ from: 'janitor-1', to: 'coordinator', kind: 'report' }],
  }, null, 2) + '\n');
  const runtime = createGraphRuntime({ roots: [root] }, {});
  const janitor = {
    script: 'plugin:session-gc', deleteDays: 14, subagentDays: 7,
    archiveDays: 21, quarantineDays: 7, dryRun: false,
  };
  const saved = updateNode(runtime, root, { id: 'janitor-1', janitor });
  assert.equal(saved.status, 200, JSON.stringify(saved));
  assert.deepEqual(saved.node.janitor, janitor, 'сохранение вернуло не тот конфиг');
  const scheduled = saveSchedule(runtime, root, { node: 'janitor-1', at: '04:20', timeZone: 'Europe/Moscow' });
  assert.equal(scheduled.status, 200, JSON.stringify(scheduled));
  const read = readGraph(runtime, root);
  assert.deepEqual(read.errors, []);
  const node = read.graph.nodes.find((item) => item.id === 'janitor-1');
  assert.deepEqual(node.janitor, janitor, 'конфиг не перечитан');
  assert.deepEqual(node.schedule, { at: '04:20', timeZone: 'Europe/Moscow' }, 'расписание не перечитано');
});

/* ---------- итог ---------- */
const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('JANITOR STALE SCRIPT ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
