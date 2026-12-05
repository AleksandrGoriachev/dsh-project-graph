/**
 * Поле monitor: чтение вынесено из lib/graph.js в lib/graph/monitor.js
 * (задание 0424).
 *
 * Проверки идут прямым импортом модуля, без графа: каждая ошибка поля названа
 * своим кодом, неверная запись не попадает в граф целиком, а статика
 * подтверждает распил — в lib/graph.js второго объявления чтения нет.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildGraph } from '../lib/graph.js';
import { readNodeMonitor } from '../lib/graph/monitor.js';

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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = (relative) => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const lineCount = (relative) => source(relative).split(/\r?\n/u).length;
const codes = (list) => list.map((item) => item.code);
const read = (raw) => readNodeMonitor(raw, 'coordinator', 'structure/graph.json');

const PERIOD = { start: '09:00', end: '13:00', leadMinutes: 30 };
const ENTRY = { provider: 'deepseek', model: 'deepseek-v4.1-flash', periods: [PERIOD] };
const entryWith = (extra) => ({ ...ENTRY, ...extra });
const periodWith = (extra) => ({ ...PERIOD, ...extra });

test('принятая запись: пара и периоды сохраняются', () => {
  const result = read([ENTRY]);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.monitor, [{
    provider: 'deepseek',
    model: 'deepseek-v4.1-flash',
    periods: [{ start: '09:00', end: '13:00', leadMinutes: 30 }],
  }]);
});

test('пробелы по краям provider и model снимаются, как раньше', () => {
  const result = read([entryWith({ provider: ' p ', model: ' m ' })]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.monitor[0].provider, 'p');
  assert.equal(result.monitor[0].model, 'm');
});

test('не массив — invalid-monitor, поле не принято целиком', () => {
  const result = read({ provider: 'p', model: 'm' });
  assert.deepEqual(codes(result.errors), ['invalid-monitor']);
  assert.equal(result.monitor, null, 'monitor === null — поле отвергнуто целиком');
  const error = result.errors[0];
  assert.match(error.message, /monitor должен быть массивом записей/u);
  assert.equal(error.file, 'structure/graph.json');
  assert.equal(error.node, 'coordinator');
});

test('запись не объект — invalid-monitor с адресом monitor[i]', () => {
  const result = read([ENTRY, 'x']);
  assert.deepEqual(codes(result.errors), ['invalid-monitor']);
  assert.match(result.errors[0].message, /monitor\[1\] должен быть объектом/u);
  assert.equal(result.monitor.length, 1, 'годная запись остаётся, битая — нет');
});

test('пустой provider — invalid-monitor-provider', () => {
  const result = read([entryWith({ provider: '   ' })]);
  assert.deepEqual(codes(result.errors), ['invalid-monitor-provider']);
  assert.match(result.errors[0].message, /provider должен быть непустой строкой/u);
  assert.deepEqual(result.monitor, []);
});

test('пустой model — invalid-monitor-model', () => {
  const result = read([entryWith({ model: undefined })]);
  assert.deepEqual(codes(result.errors), ['invalid-monitor-model']);
  assert.match(result.errors[0].message, /model должен быть непустой строкой/u);
  assert.deepEqual(result.monitor, []);
});

test('пара provider+model дважды — duplicate-monitor-model', () => {
  const result = read([ENTRY, entryWith({ periods: [periodWith({ start: '14:00', end: '15:00', leadMinutes: 0 })] })]);
  assert.deepEqual(codes(result.errors), ['duplicate-monitor-model']);
  assert.match(result.errors[0].message, /monitor\[0\] и monitor\[1\]/u);
  assert.equal(result.monitor.length, 1, 'второй дубликат в граф не попадает');
});

test('periods нет или не массив — invalid-monitor-periods', () => {
  const missing = read([{ provider: 'p', model: 'm' }]);
  assert.deepEqual(codes(missing.errors), ['invalid-monitor-periods']);
  const wrong = read([entryWith({ periods: '09:00-13:00' })]);
  assert.deepEqual(codes(wrong.errors), ['invalid-monitor-periods']);
  assert.deepEqual(wrong.monitor, []);
});

test('период не объект — invalid-monitor-period', () => {
  const result = read([entryWith({ periods: ['09:00'] })]);
  assert.deepEqual(codes(result.errors), ['invalid-monitor-period']);
  assert.match(result.errors[0].message, /periods\[0\] должен быть объектом/u);
  assert.deepEqual(result.monitor, []);
});

test('start не строгое HH:MM — invalid-monitor-start', () => {
  for (const start of ['9:00', '24:00', '09:60']) {
    const result = read([entryWith({ periods: [periodWith({ start })] })]);
    assert.deepEqual(codes(result.errors), ['invalid-monitor-start'], 'start ' + start);
    assert.match(result.errors[0].message, /start должен быть временем строго HH:MM/u);
    assert.deepEqual(result.monitor, [], 'запись с битым start не принята');
  }
});

test('end не время или не позже start — invalid-monitor-end', () => {
  const format = read([entryWith({ periods: [periodWith({ end: '9:30' })] })]);
  assert.deepEqual(codes(format.errors), ['invalid-monitor-end']);
  assert.match(format.errors[0].message, /end должен быть временем строго HH:MM/u);
  const order = read([entryWith({ periods: [periodWith({ start: '13:00', end: '09:00' })] })]);
  assert.deepEqual(codes(order.errors), ['invalid-monitor-end']);
  assert.match(order.errors[0].message, /должен быть позже start/u);
  const touch = read([entryWith({ periods: [periodWith({ start: '09:00', end: '09:00' })] })]);
  assert.deepEqual(codes(touch.errors), ['invalid-monitor-end'], 'end == start — не период');
});

test('leadMinutes вне 0..720 — invalid-monitor-lead', () => {
  for (const leadMinutes of [-1, 721, 30.5]) {
    const result = read([entryWith({ periods: [periodWith({ leadMinutes })] })]);
    assert.deepEqual(codes(result.errors), ['invalid-monitor-lead'], 'leadMinutes ' + leadMinutes);
    assert.match(result.errors[0].message, /leadMinutes должен быть целым числом 0\.\.720/u);
    assert.deepEqual(result.monitor, []);
  }
});

test('пересечение периодов — overlapping-monitor-periods', () => {
  const result = read([entryWith({
    periods: [PERIOD, periodWith({ start: '12:00', end: '14:00', leadMinutes: 0 })],
  })]);
  assert.deepEqual(codes(result.errors), ['overlapping-monitor-periods']);
  assert.match(result.errors[0].message, /пересекаются/u);
  assert.deepEqual(result.monitor, [], 'пересечение отменяет всю запись');
});

test('касание end == start следующего периода — не пересечение', () => {
  const result = read([entryWith({
    periods: [PERIOD, periodWith({ start: '13:00', end: '14:00', leadMinutes: 0 })],
  })]);
  assert.deepEqual(result.errors, []);
  assert.equal(result.monitor[0].periods.length, 2, 'два соседних окна приняты');
});

test('порядок ошибок — по документу: provider, model, период', () => {
  const result = read([{ provider: '', model: '', periods: [{ start: '9:00', end: '13:00', leadMinutes: 0 }] }]);
  assert.deepEqual(codes(result.errors), ['invalid-monitor-provider', 'invalid-monitor-model', 'invalid-monitor-start']);
});

/* ---------- сборка графа читает монитор на прежнем месте ---------- */

const BASE = { version: 1, models: { work: { provider: 'p', model: 'q' } } };
const file = (name, value) => ({ name, text: JSON.stringify(value) });
const withMonitor = (monitor) => buildGraph([file('graph.json', {
  ...BASE,
  nodes: [{ id: 'coordinator', role: 'координатор', model: 'work', monitor }],
})]);

test('buildGraph: принятый monitor попадает в узел графа', () => {
  const result = withMonitor([ENTRY]);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.graph.nodes[0].monitor, [{
    provider: 'deepseek',
    model: 'deepseek-v4.1-flash',
    periods: [{ start: '09:00', end: '13:00', leadMinutes: 30 }],
  }]);
});

test('buildGraph: битый monitor даёт прежний код и не попадает в узел', () => {
  const result = withMonitor([entryWith({ provider: '' })]);
  assert.deepEqual(codes(result.errors), ['invalid-monitor-provider']);
  assert.equal(result.errors[0].node, 'coordinator');
  assert.equal(result.graph.nodes[0].monitor, undefined);
});

/* ---------- статика распила ---------- */

test('статика: в lib/graph.js нет второго объявления чтения монитора', () => {
  const graph = source('lib/graph.js');
  assert.doesNotMatch(graph, /\bfunction\s+readNodeMonitor\b/u,
    'чтение монитора объявлено один раз — в lib/graph/monitor.js');
  assert.match(graph, /import\s*\{[^}]*\breadNodeMonitor\b[^}]*\}\s*from\s*'\.\/graph\/monitor\.js'/u,
    'граф берёт чтение из нового модуля');
  assert.match(source('lib/graph/monitor.js'), /export function readNodeMonitor\(raw, nodeId, file\)/u);
  assert.equal(typeof readNodeMonitor, 'function', 'модуль экспортирует чтение');
});

test('статика: распил уложился в пределы задания', () => {
  const graphLines = lineCount('lib/graph.js');
  assert.ok(graphLines <= 1480, 'lib/graph.js ≤ 1480 строк, сейчас ' + graphLines);
  assert.ok(graphLines <= 1602 - 120, 'граф короче базы не менее чем на 120 строк');
  assert.ok(lineCount('lib/graph/monitor.js') <= 200, 'lib/graph/monitor.js ≤ 200 строк');
  assert.ok(lineCount('lib/graph/common.js') <= 60, 'lib/graph/common.js ≤ 60 строк');
  assert.doesNotMatch(source('lib/graph.js'), /^function (isPlainObject|text|note)\(/mu,
    'помощники объявлены один раз — в lib/graph/common.js');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('GRAPH-MONITOR TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
