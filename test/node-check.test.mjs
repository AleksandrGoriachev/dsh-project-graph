#!/usr/bin/env node
/**
 * 0685: проверка узла перед эксплуатацией — каждый параметр подтверждён до запуска.
 *
 * Модуль lib/node-check.js чистый, поэтому тест подаёт ему узел, граф и
 * подставное окружение: файлов на диске не нужно. Держим: годный узел — ok;
 * каждый испорченный параметр — своя находка с уровнем и рецептом; вердикт
 * складывается из уровней (fail сильнее warn). Печать: NODE CHECK OK: N/N.
 */
import assert from 'node:assert/strict';

import { checkNode } from '../lib/node-check.js';
import { defaultJanitorScript } from '../lib/janitor-default.js';

const SCRIPT = '/opt/dsh/session-gc.mjs';
/** 0702: живой встроенный скрипт этого дерева — ссылка обязана в него разрешиться. */
const BUILTIN = defaultJanitorScript().script;
/** 0702: абсолютный путь внутри версионного каталога плагина. */
const VERSIONED = '/opt/plugins/dsh-project-graph-1.0.0/tools/session-gc.mjs';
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

/** Подставное окружение: «на диске» только SCRIPT, и он обычный файл. */
function envKnown(files, patch = {}) {
  const known = new Set(files);
  return {
    hasNode: true,
    exists: (target) => known.has(target),
    lstat: (target) => (known.has(target) ? { isFile: () => true, isSymbolicLink: () => false } : null),
    access: (target) => known.has(target),
    ...patch,
  };
}
const env = (patch = {}) => envKnown([SCRIPT], patch);

/** Граф: узлы в проверке не нужны, для report — только рёбра. */
const graph = (...edges) => ({ nodes: [], edges });

/** Исходящая связь report — обязательный адресат отчёта. */
const report = (id) => graph({ from: id, to: 'coordinator', kind: 'report' });

function worker(patch = {}) {
  return {
    id: 'worker-1',
    role: 'исполнитель',
    prompt: 'Роль: исполнитель. Definition of Done: правка проверена тестом.',
    provider: 'opencode',
    model: 'deepseek-v4.1-flash',
    schedule: { at: '09:00', timeZone: 'Europe/Moscow' },
    ...patch,
  };
}

function janitor(patch = {}, janitorPatch = {}) {
  return {
    id: 'janitor-1',
    role: 'уборщик сессий',
    janitor: { script: SCRIPT, deleteDays: 30, quarantineDays: 7, ...janitorPatch },
    schedule: { at: '03:00', timeZone: 'Europe/Moscow' },
    ...patch,
  };
}

/** Находка по коду и уровню: тест называет параметр, а не весь отчёт. */
const found = (result, code, level) =>
  result.checks.find((item) => item.code === code && item.level === level) || null;

/* ---------- годный узел: каждый параметр подтверждён ---------- */
test('годный исполнитель: ok, ни одной fail', () => {
  const result = checkNode({ node: worker(), graph: report('worker-1'), env: env() });
  assert.equal(result.verdict, 'ok', JSON.stringify(result, null, 2));
  assert.equal(result.checks.filter((item) => item.level === 'fail').length, 0, 'у годного узла нет fail');
  for (const code of ['role', 'route', 'schedule', 'report', 'node-runtime']) {
    assert.ok(found(result, code, 'ok'), code + ': параметр не подтверждён');
  }
  for (const item of result.checks) {
    assert.equal(typeof item.code, 'string');
    assert.ok(['ok', 'warn', 'fail'].includes(item.level), item.code + ': уровень ' + item.level);
    assert.equal(typeof item.message, 'string');
    assert.ok(item.message.length > 0, item.code + ': пустое сообщение');
    assert.equal(typeof item.fix, 'string', item.code + ': fix не строка');
  }
});

test('годный уборщик: ok, файл скрипта и сроки подтверждены', () => {
  const result = checkNode({ node: janitor(), graph: report('janitor-1'), env: env() });
  assert.equal(result.verdict, 'ok', JSON.stringify(result, null, 2));
  assert.ok(found(result, 'janitor-script', 'ok'), 'файл скрипта не подтверждён');
  assert.ok(found(result, 'janitor-days', 'ok'), 'сроки уборки не подтверждены');
  assert.ok(found(result, 'route', 'ok'), 'уборщику модель не нужна');
});

/* ---------- скрипт уборки: файл, симлинк, существование ---------- */
test('пустой script: fail с рецептом', () => {
  const result = checkNode({ node: janitor({}, { script: '' }), graph: report('janitor-1'), env: env() });
  assert.equal(result.verdict, 'fail');
  const item = found(result, 'janitor-script', 'fail');
  assert.ok(item, 'нет находки janitor-script');
  assert.match(item.message, /не задан janitor\.script/u);
  assert.ok(item.fix.length > 0, 'у отказа нет рецепта');
});

test('симлинк скрипта: fail', () => {
  const result = checkNode({
    node: janitor(),
    graph: report('janitor-1'),
    env: env({ lstat: () => ({ isFile: () => true, isSymbolicLink: () => true }) }),
  });
  const item = found(result, 'janitor-script', 'fail');
  assert.equal(result.verdict, 'fail');
  assert.ok(item, 'симлинк не пойман');
  assert.match(item.message, /символическая ссылка/u);
});

test('отсутствующий и нечитаемый файл скрипта: fail', () => {
  const missing = checkNode({
    node: janitor(),
    graph: report('janitor-1'),
    env: env({ exists: () => false, access: () => false, lstat: () => null }),
  });
  assert.equal(missing.verdict, 'fail');
  assert.match(found(missing, 'janitor-script', 'fail').message, /не найден/u);
  const unreadable = checkNode({
    node: janitor(), graph: report('janitor-1'), env: env({ access: () => false }),
  });
  assert.equal(unreadable.verdict, 'fail');
  assert.match(found(unreadable, 'janitor-script', 'fail').message, /не читается/u);
});

/* ---------- сроки уборки: карантин, ноль и дроби ---------- */
test('удаление раньше карантина: warn с числами', () => {
  const result = checkNode({
    node: janitor({}, { deleteDays: 3, quarantineDays: 7 }),
    graph: report('janitor-1'),
    env: env(),
  });
  assert.equal(result.verdict, 'warn', JSON.stringify(result, null, 2));
  const item = found(result, 'janitor-days', 'warn');
  assert.ok(item, 'несогласованные сроки не пойманы');
  assert.match(item.message, /3/u, 'в предупреждении нет срока удаления');
  assert.match(item.message, /7/u, 'в предупреждении нет карантина');
  assert.ok(item.fix.length > 0, 'у warn нет рецепта');
});

test('сроки 0 и дроби: fail', () => {
  for (const janitorPatch of [{ deleteDays: 0 }, { deleteDays: 3.5 }, { quarantineDays: 0 }, { subagentDays: 2.5 }]) {
    const result = checkNode({ node: janitor({}, janitorPatch), graph: report('janitor-1'), env: env() });
    assert.equal(result.verdict, 'fail', 'срок ' + JSON.stringify(janitorPatch) + ' принят');
    assert.ok(found(result, 'janitor-days', 'fail'), 'срок ' + JSON.stringify(janitorPatch) + ': нет находки');
  }
});

test('удаление не задано: уборщик только отчитывается', () => {
  const result = checkNode({ node: janitor({}, { deleteDays: '' }), graph: report('janitor-1'), env: env() });
  assert.equal(result.verdict, 'ok', JSON.stringify(result, null, 2));
  assert.ok(found(result, 'janitor-days', 'ok'), 'пустое удаление — не ошибка');
});

/* ---------- 0702: стабильная ссылка и версионный путь ---------- */
test('ссылка plugin:session-gc разрешается в годный файл: ok', () => {
  assert.ok(BUILTIN, 'живой встроенный скрипт не найден: ' + BUILTIN);
  const result = checkNode({
    node: janitor({}, { script: 'plugin:session-gc' }), graph: report('janitor-1'), env: envKnown([BUILTIN]),
  });
  assert.equal(result.verdict, 'ok', JSON.stringify(result, null, 2));
  const item = found(result, 'janitor-script', 'ok');
  assert.ok(item, 'ссылка не подтверждена');
  assert.ok(item.message.includes(BUILTIN), 'находка не называет разрешённый файл');
  assert.match(item.message, /переживает обновления/u);
});

test('неразрешимая ссылка plugin:session-gc: fail', () => {
  const result = checkNode({
    node: janitor({}, { script: 'plugin:session-gc' }), graph: report('janitor-1'), env: envKnown([]),
  });
  assert.equal(result.verdict, 'fail', JSON.stringify(result, null, 2));
  const item = found(result, 'janitor-script', 'fail');
  assert.ok(item, 'неразрешимая ссылка не поймана');
  assert.match(item.message, /встроенный скрипт уборки не найден/u);
  assert.ok(item.fix.length > 0, 'у отказа нет рецепта');
});

test('абсолютный путь с версией плагина: warn, обычный путь — ok', () => {
  const versioned = checkNode({
    node: janitor({}, { script: VERSIONED }), graph: report('janitor-1'), env: envKnown([VERSIONED]),
  });
  assert.equal(versioned.verdict, 'warn', JSON.stringify(versioned, null, 2));
  const item = found(versioned, 'janitor-script-versioned', 'warn');
  assert.ok(item, 'версионный путь не предупреждён');
  assert.match(item.message, /путь с версией/u);
  assert.match(item.message, /plugin:session-gc/u);
  assert.match(item.fix, /plugin:session-gc/u);
  const plain = checkNode({ node: janitor(), graph: report('janitor-1'), env: env() });
  assert.equal(plain.verdict, 'ok', 'обычный абсолютный путь получил warn');
});

/* ---------- адресат отчёта ---------- */
test('janitor без report: fail', () => {
  const result = checkNode({ node: janitor(), graph: graph(), env: env() });
  assert.equal(result.verdict, 'fail');
  const item = found(result, 'report', 'fail');
  assert.ok(item, 'отсутствие адресата не поймано');
  assert.match(item.message, /нет исходящей связи report/u);
  assert.match(item.fix, /report/u, 'рецепт не называет связь report');
});

test('исполнитель без report: fail', () => {
  const result = checkNode({ node: worker(), graph: graph(), env: env() });
  assert.equal(result.verdict, 'fail');
  assert.ok(found(result, 'report', 'fail'), 'исполнитель без отчёта прошёл');
});

/* ---------- маршрут и классы без модели ---------- */
test('узел без модели: fail', () => {
  for (const patch of [{ model: '' }, { provider: '', model: '' }, { provider: '' }]) {
    const result = checkNode({ node: worker(patch), graph: report('worker-1'), env: env() });
    assert.equal(result.verdict, 'fail', 'маршрут ' + JSON.stringify(patch) + ' принят');
    assert.ok(found(result, 'route', 'fail'), 'маршрут ' + JSON.stringify(patch) + ': нет находки');
  }
});

test('координатор без модели: ok', () => {
  const node = {
    id: 'coordinator',
    role: 'координатор',
    prompt: 'Роль: координатор. Definition of Done: итог собран.',
    schedule: { at: '10:00', timeZone: 'Europe/Moscow' },
  };
  const result = checkNode({ node, graph: report('coordinator'), env: env() });
  assert.equal(result.verdict, 'ok', JSON.stringify(result, null, 2));
  assert.ok(found(result, 'route', 'ok'), 'координатору приписан обязательный маршрут');
});

test('таймкипер без модели и без report: ok', () => {
  const node = {
    id: 'timekeeper-1',
    role: 'таймкипер',
    prompt: 'Роль: тайм-менеджер.',
    schedule: { at: '08:00', timeZone: 'Europe/Moscow' },
  };
  const result = checkNode({ node, graph: graph(), env: env() });
  assert.equal(result.verdict, 'ok', JSON.stringify(result, null, 2));
  assert.ok(found(result, 'route', 'ok'), 'таймкиперу приписан маршрут');
  assert.ok(found(result, 'report', 'ok'), 'таймкиперу приписан report');
});

/* ---------- роль, расписание, рантайм ---------- */
test('узел без prompt и janitor: fail', () => {
  const result = checkNode({ node: { id: 'empty-1', role: 'исполнитель' }, graph: report('empty-1'), env: env() });
  assert.equal(result.verdict, 'fail');
  assert.ok(found(result, 'role', 'fail'), 'пустой канал не пойман');
});

test('кривое расписание: fail', () => {
  const brokenAt = checkNode({
    node: worker({ schedule: { at: '25:00', timeZone: 'Europe/Moscow' } }),
    graph: report('worker-1'),
    env: env(),
  });
  assert.equal(brokenAt.verdict, 'fail');
  assert.ok(found(brokenAt, 'schedule', 'fail'), 'время 25:00 принято');
  const brokenZone = checkNode({
    node: worker({ schedule: { at: '09:00', timeZone: 'Moon/Base' } }),
    graph: report('worker-1'),
    env: env(),
  });
  assert.equal(brokenZone.verdict, 'fail');
  assert.ok(found(brokenZone, 'schedule', 'fail'), 'пояс Moon/Base принят');
});

test('нет расписания: warn «ручной узел»', () => {
  const result = checkNode({ node: worker({ schedule: undefined }), graph: report('worker-1'), env: env() });
  assert.equal(result.verdict, 'warn', JSON.stringify(result, null, 2));
  const item = found(result, 'schedule', 'warn');
  assert.ok(item, 'ручной узел не предупреждён');
  assert.match(item.message, /ручной/u);
});

test('нет node: fail node-runtime', () => {
  const result = checkNode({ node: janitor(), graph: report('janitor-1'), env: env({ hasNode: false }) });
  assert.equal(result.verdict, 'fail');
  const item = found(result, 'node-runtime', 'fail');
  assert.ok(item, 'отсутствие node не поймано');
  assert.match(item.message, /нечем запускать/u);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('NODE CHECK FAILED: ' + passed + '/' + (passed + failures.length));
  process.exit(1);
}
console.log('NODE CHECK OK: ' + passed + '/' + passed);
