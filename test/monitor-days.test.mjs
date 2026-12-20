/**
 * 0425: дни недели в периодах монитора.
 *
 * Тест держит требования задания:
 *   C1 — чтение поля принимает необязательный days (различные целые 1..7 по
 *        ISO 8601, порядок в файле не важен, принятая запись несёт дни по
 *        возрастанию); поля нет — ключа days в периоде нет и поведение прежнее;
 *        пустой массив, повтор, нецелое, 0 и 8 — invalid-monitor-days с адресом
 *        периода и перечнем допустимых значений; проверка идёт после
 *        leadMinutes и до пересечения периодов;
 *   состояние таймкипера считает день начала: понедельничный период в
 *   понедельник inside, во вторник idle, предупреждение о начале 00:30 при
 *   lead 60 приходит в воскресенье 23:30, nextActivation с пятницы — следующий
 *   понедельник 09:00; период без days действует каждый день, как раньше.
 *
 * Даты строятся локальными конструкторами Date: monitorStateAt живёт в часах
 * машины, поэтому календарь совпадает при любом часовом поясе. Файл работает и
 * как обычный node-скрипт, и под node --test: провал даёт exit 1.
 */
import assert from 'node:assert/strict';
import { monitorStateAt } from '../lib/schedule.js';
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

const codes = (list) => list.map((item) => item.code);
const read = (raw) => readNodeMonitor(raw, 'coordinator', 'structure/graph.json');
const local = (year, month, day, hour, minute) => new Date(year, month - 1, day, hour, minute, 0, 0);

const PERIOD = { start: '09:00', end: '13:00', leadMinutes: 30 };
const ENTRY = { provider: 'deepseek', model: 'deepseek-v4.1-flash', periods: [PERIOD] };
const periodWith = (extra) => ({ ...PERIOD, ...extra });
const entryWith = (periods) => ({ ...ENTRY, periods });

/* 2026-06-01 — понедельник, 2026-06-02 — вторник, 2026-06-05 — пятница. */
const MONDAY = [2026, 6, 1];

/* ---------- чтение структуры: форма поля ---------- */

test('days приняты по возрастанию, порядок в файле не важен', () => {
  const result = read([entryWith([periodWith({ days: [5, 1, 3] })])]);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.monitor, [{
    provider: 'deepseek',
    model: 'deepseek-v4.1-flash',
    periods: [{ start: '09:00', end: '13:00', leadMinutes: 30, days: [1, 3, 5] }],
  }]);
});

test('без days ключа в периоде нет — форма прежняя', () => {
  const result = read([ENTRY]);
  assert.deepEqual(result.errors, []);
  assert.equal(Object.hasOwn(result.monitor[0].periods[0], 'days'), false, 'пустого days не выдумываем');
  assert.deepEqual(result.monitor[0].periods[0], { start: '09:00', end: '13:00', leadMinutes: 30 });
});

test('два периода: у одного дни есть, у другого нет — каждый в своей форме', () => {
  const result = read([entryWith([
    periodWith({ days: [2] }),
    periodWith({ start: '14:00', end: '15:00', leadMinutes: 0 }),
  ])]);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.monitor[0].periods[0], { start: '09:00', end: '13:00', leadMinutes: 30, days: [2] });
  assert.deepEqual(result.monitor[0].periods[1], { start: '14:00', end: '15:00', leadMinutes: 0 });
});

/* ---------- чтение структуры: каждый отказ invalid-monitor-days ---------- */

test('пустой массив, повтор, нецелое, 0 и 8 — invalid-monitor-days с адресом', () => {
  const cases = [
    { title: 'пустой массив', days: [] },
    { title: 'повтор', days: [1, 1] },
    { title: 'нецелое', days: [1.5] },
    { title: 'ноль', days: [0] },
    { title: 'восемь', days: [8] },
  ];
  for (const item of cases) {
    const result = read([entryWith([periodWith({ days: item.days })])]);
    assert.deepEqual(codes(result.errors), ['invalid-monitor-days'], item.title);
    assert.match(result.errors[0].message, /monitor\[0\]\.periods\[0\]\.days/u,
      item.title + ': отказ называет поле правки');
    assert.match(result.errors[0].message, /1\.\.7/u, item.title + ': назван перечень допустимых значений');
    assert.match(result.errors[0].message, /получено/u, item.title + ': назван полученный аргумент');
    assert.equal(result.errors[0].node, 'coordinator', item.title + ': отказ адресован узлу');
    assert.deepEqual(result.monitor, [], item.title + ': запись не принята целиком');
  }
});

test('days не массив — тоже invalid-monitor-days, а не молчание', () => {
  for (const days of [3, '1,2', null, { 1: true }]) {
    const result = read([entryWith([periodWith({ days })])]);
    assert.deepEqual(codes(result.errors), ['invalid-monitor-days'], 'days ' + JSON.stringify(days));
    assert.deepEqual(result.monitor, []);
  }
});

test('порядок проверок: days после leadMinutes и до пересечения', () => {
  const lead = read([entryWith([periodWith({ leadMinutes: 900, days: [0] })])]);
  assert.deepEqual(codes(lead.errors), ['invalid-monitor-lead'], 'битый lead называется раньше битых дней');
  const overlap = read([entryWith([
    periodWith({ days: [0] }),
    periodWith({ start: '12:00', end: '14:00', leadMinutes: 0 }),
  ])]);
  assert.deepEqual(codes(overlap.errors), ['invalid-monitor-days'],
    'битые дни отсекают период до проверки пересечения');
});

/* ---------- состояние таймкипера: день начала ---------- */

test('понедельничный период: в понедельник inside, во вторник idle', () => {
  const entry = entryWith([periodWith({ start: '09:00', end: '11:00', leadMinutes: 0, days: [1] })]);
  const monday = monitorStateAt(entry, local(2026, 6, 1, 10, 0));
  assert.equal(monday.state, 'inside', 'понедельник 10:00 — останов идёт');
  assert.equal(monday.periodIndex, 0);
  assert.deepEqual(monday.period, { start: '09:00', end: '11:00', leadMinutes: 0, days: [1] });
  assert.deepEqual(monday.startAt, local(2026, 6, 1, 9, 0));
  assert.deepEqual(monday.endAt, local(2026, 6, 1, 11, 0));
  assert.deepEqual(monday.nextActivation, local(2026, 6, 1, 11, 0), 'следующая активация — конец периода');
  const tuesday = monitorStateAt(entry, local(2026, 6, 2, 10, 0));
  assert.equal(tuesday.state, 'idle', 'вторник — периода нет');
  assert.equal(tuesday.period, null);
  assert.equal(tuesday.periodIndex, null);
  assert.equal(tuesday.activationAt, null);
  assert.deepEqual(tuesday.nextActivation, local(2026, 6, 8, 9, 0), 'следующий понедельник 09:00');
});

test('предупреждение принадлежит дню начала: воскресенье 23:30 при start 00:30, lead 60', () => {
  const entry = entryWith([periodWith({ start: '00:30', end: '01:30', leadMinutes: 60, days: [1] })]);
  const sunday = monitorStateAt(entry, local(2026, 5, 31, 23, 30));
  assert.equal(sunday.state, 'warn', 'воскресенье 23:30 предупреждает о понедельнике');
  assert.equal(sunday.minutesLeft, 60);
  assert.deepEqual(sunday.startAt, local(2026, 6, 1, 0, 30), 'начало — понедельник 00:30');
  assert.deepEqual(sunday.activationAt, local(2026, 5, 31, 23, 30), 'предупреждение — момент дедупликации');
  assert.deepEqual(sunday.nextActivation, local(2026, 6, 1, 0, 30));
  const mondayLate = monitorStateAt(entry, local(2026, 6, 1, 23, 30));
  assert.equal(mondayLate.state, 'idle', 'понедельник 23:30 — вторника в днях нет');
  assert.deepEqual(mondayLate.nextActivation, local(2026, 6, 7, 23, 30),
    'ближайшая активация — предупреждение в воскресенье 23:30 о следующем понедельнике');
});

test('nextActivation с пятницы — понедельник 09:00, прошедшие моменты не попадают', () => {
  const entry = entryWith([periodWith({ start: '09:00', end: '11:00', leadMinutes: 0, days: [1] })]);
  const friday = monitorStateAt(entry, local(2026, 6, 5, 12, 0));
  assert.equal(friday.state, 'idle');
  assert.deepEqual(friday.nextActivation, local(2026, 6, 8, 9, 0));
  assert.ok(friday.nextActivation.getTime() > local(2026, 6, 5, 12, 0).getTime(), 'только будущее');
  /* С воскресенья вечером тот же понедельник тоже виден: окно шире суток. */
  const sunday = monitorStateAt(entry, local(2026, 5, 31, 20, 0));
  assert.deepEqual(sunday.nextActivation, local(2026, 6, 1, 9, 0));
});

test('воскресенье (7) в днях: с пятницы следующая активация — воскресенье', () => {
  const entry = entryWith([periodWith({ start: '10:00', end: '12:00', leadMinutes: 0, days: [7] })]);
  const friday = monitorStateAt(entry, local(2026, 6, 5, 12, 0));
  assert.equal(friday.state, 'idle');
  assert.deepEqual(friday.nextActivation, local(2026, 6, 7, 10, 0));
});

test('несколько дней: вторник idle, среда inside', () => {
  const entry = entryWith([periodWith({ start: '09:00', end: '11:00', leadMinutes: 0, days: [1, 3] })]);
  assert.equal(monitorStateAt(entry, local(2026, 6, 2, 10, 0)).state, 'idle', 'вторника нет в днях');
  const wednesday = monitorStateAt(entry, local(2026, 6, 3, 10, 0));
  assert.equal(wednesday.state, 'inside', 'среда есть в днях');
  assert.deepEqual(wednesday.period.days, [1, 3]);
});

test('битые days в периоде планировщика — TypeError с адресом поля', () => {
  for (const days of [[], [1, 1], [0], [8], [1.5], 3]) {
    assert.throws(() => monitorStateAt(entryWith([periodWith({ days })]), local(2026, 6, 1, 10, 0)),
      /monitor\.periods\[0\]\.days/u, 'days ' + JSON.stringify(days));
  }
});

/* ---------- период без days: поведение прежнее ---------- */

test('без days период действует каждый день: понедельник и вторник inside', () => {
  const entry = entryWith([periodWith({ start: '09:00', end: '11:00', leadMinutes: 30 })]);
  const monday = monitorStateAt(entry, local(2026, 6, 1, 10, 0));
  const tuesday = monitorStateAt(entry, local(2026, 6, 2, 10, 0));
  assert.equal(monday.state, 'inside', 'понедельник 10:00');
  assert.equal(tuesday.state, 'inside', 'вторник 10:00 — период каждый день');
  assert.equal(Object.hasOwn(monday.period, 'days'), false, 'ключа days в ответе нет');
  assert.deepEqual(monday.period, { start: '09:00', end: '11:00', leadMinutes: 30 });
});

test('без days предупреждение через полночь и следующая активация — как раньше', () => {
  const entry = entryWith([periodWith({ start: '00:30', end: '01:30', leadMinutes: 60 })]);
  const sunday = monitorStateAt(entry, local(2026, 5, 31, 23, 30));
  assert.equal(sunday.state, 'warn', 'воскресенье 23:30 — предупреждение, как до задания');
  assert.deepEqual(sunday.startAt, local(2026, 6, 1, 0, 30));
  const mondayLate = monitorStateAt(entry, local(2026, 6, 1, 23, 30));
  assert.equal(mondayLate.state, 'warn', 'понедельник 23:30 предупреждает о вторнике');
  assert.deepEqual(mondayLate.nextActivation, local(2026, 6, 2, 0, 30));
});

test('без days nextActivation остаётся ближайшей, окно дней её не сдвигает', () => {
  const entry = entryWith([periodWith({ start: '09:00', end: '11:00', leadMinutes: 0 })]);
  const friday = monitorStateAt(entry, local(2026, 6, 5, 12, 0));
  assert.equal(friday.state, 'idle');
  assert.deepEqual(friday.nextActivation, local(2026, 6, 6, 9, 0), 'суббота 09:00 — ближайшая');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('MONITOR-DAYS TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
