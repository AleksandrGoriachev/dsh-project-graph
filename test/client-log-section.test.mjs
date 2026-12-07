#!/usr/bin/env node
/**
 * 0418: представление лога таймкипера (lib/client.js, __timekeeperLogView).
 *
 * Панель проверяется ИСПОЛНЕНИЕМ чистого помощника, а не чтением исходника:
 * бандл грузится через подставной __ModuleLoader__ и заглушку React, как в
 * test/client.test.mjs, и дальше вызывается сам timekeeperLogView. Так видно,
 * что человек читает лог новыми сверху, что фазы названы словами, что пустой
 * лог — спокойное состояние, а не ошибка, что warning ответа не теряется и что
 * в списке не больше 50 записей.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8');

function loadBundle() {
  let registered = null;
  const window = { __ModuleLoader__: { load: (entry) => { registered = entry; } } };
  const sandboxRequire = (id) => {
    if (id === 'react') {
      return {
        createElement: () => null,
        Component: class Component { constructor(props) { this.props = props; this.state = {}; } setState() {} },
      };
    }
    throw new Error('unexpected require: ' + id);
  };
  const run = new Function('window', source);
  run(window);
  assert.ok(registered, 'bundle did not call window.__ModuleLoader__.load');
  return registered.factory(sandboxRequire);
}

function view() {
  const module = loadBundle();
  assert.equal(typeof module.__timekeeperLogView, 'function', 'представление лога не экспортировано');
  return module.__timekeeperLogView;
}

const EMPTY_TEXT = 'Лог появится после первой активации таймкипера';
const TITLE = 'Логи таймкипера';

function entry(at, phase, text) {
  return { at, node: 'keeper', phase, start: '09:00', end: '10:00', text, deliveredVia: 'session' };
}

test('0418: пустой лог — спокойное пустое состояние, а не ошибка', () => {
  const answer = { ok: true, root: 'C:/probe', node: 'keeper', days: 5, count: 0, entries: [] };
  assert.deepEqual(view()(answer), { rows: [], empty: EMPTY_TEXT, warning: '', title: TITLE });
});

test('0418: отсутствие ответа и ответ без entries — то же пустое состояние', () => {
  for (const answer of [null, undefined, {}, { ok: true, count: 0 }, { entries: 'нет' }]) {
    const got = view()(answer);
    assert.deepEqual(got.rows, [], 'строк быть не может: ' + JSON.stringify(answer));
    assert.equal(got.empty, EMPTY_TEXT, 'пустое состояние объясняет, когда появится запись');
    assert.equal(got.warning, '', 'без warning ответа причина не выдумывается');
    assert.equal(got.title, TITLE);
  }
});

test('0418: три записи — новыми сверху, фазы по-русски, текст и время на месте', () => {
  const answer = {
    ok: true,
    count: 3,
    entries: [
      entry('2026-11-28T08:45:00+03:00', 'warn', 'через 15 минут начало периода 09:00'),
      entry('2026-11-28T09:00:00+03:00', 'start', 'период 09:00–10:00 начался'),
      entry('2026-11-28T10:00:00+03:00', 'end', 'период 09:00–10:00 закончился'),
    ],
  };
  const got = view()(answer);
  assert.deepEqual(got.rows.map((row) => row.phase), ['останов снят', 'начало', 'предупреждение'],
    'новые сверху, фазы человеческими словами');
  assert.deepEqual(got.rows.map((row) => row.text), [
    'период 09:00–10:00 закончился',
    'период 09:00–10:00 начался',
    'через 15 минут начало периода 09:00',
  ], 'текст уведомления не переписывается');
  assert.deepEqual(got.rows.map((row) => row.at), [
    '2026-11-28T10:00:00+03:00',
    '2026-11-28T09:00:00+03:00',
    '2026-11-28T08:45:00+03:00',
  ], 'время записи сохраняется');
  assert.equal(got.empty, '', 'у непустого лога пустого состояния нет');
  assert.equal(got.warning, '');
  assert.equal(got.title, TITLE);
});

test('0418: все пять фаз названы по-русски', () => {
  const answer = {
    ok: true,
    entries: [
      entry('2026-11-28T09:00:00+03:00', 'warn', 'w'),
      entry('2026-11-28T09:01:00+03:00', 'start', 's'),
      entry('2026-11-28T09:02:00+03:00', 'end', 'e'),
      entry('2026-11-28T09:03:00+03:00', 'inside', 'i'),
      entry('2026-11-28T09:04:00+03:00', 'idle', 'd'),
    ],
  };
  const words = view()(answer).rows.map((row) => row.phase);
  assert.deepEqual(words, ['простой', 'внутри периода', 'останов снят', 'начало', 'предупреждение'],
    'warn/start/end/inside/idle читаются словами');
});

test('0418: warning ответа показывается строкой причины, пустой лог им не ломается', () => {
  const answer = {
    ok: true,
    count: 0,
    entries: [],
    warning: 'лог таймкипера: чтение «C:/probe/timekeeper-log.jsonl» не удалось: EBUSY',
  };
  const got = view()(answer);
  assert.equal(got.warning, answer.warning, 'причина берётся из ответа дословно');
  assert.equal(got.empty, EMPTY_TEXT, 'warning не превращает пустой лог в ошибку');
  assert.deepEqual(got.rows, []);
});

test('0418: warning вместе с записями — и строки, и причина', () => {
  const answer = {
    ok: true,
    entries: [entry('2026-11-28T09:00:00+03:00', 'start', 'период начался')],
    warning: 'часть строк лога не прочитана',
  };
  const got = view()(answer);
  assert.equal(got.rows.length, 1);
  assert.equal(got.warning, 'часть строк лога не прочитана');
  assert.equal(got.empty, '');
});

test('0418: больше 50 записей — в представлении не больше 50, новыми сверху', () => {
  const entries = [];
  for (let index = 0; index < 53; index += 1) {
    const minute = String(index).padStart(2, '0');
    entries.push(entry('2026-11-28T09:' + minute + ':00+03:00', 'warn', 'запись ' + index));
  }
  const got = view()({ ok: true, count: entries.length, entries });
  assert.equal(got.rows.length, 50, 'предел 50 строк держится');
  assert.equal(got.rows[0].text, 'запись 52', 'самая новая запись первая');
  assert.equal(got.rows[49].text, 'запись 3', 'самые старые три записи отброшены');
  assert.deepEqual(got.rows.map((row) => row.text), entries.slice(3).reverse().map((row) => row.text));
});

test('0418: помощник не переставляет входной ответ', () => {
  const entries = [
    entry('2026-11-28T09:00:00+03:00', 'start', 'первая'),
    entry('2026-11-28T10:00:00+03:00', 'end', 'вторая'),
  ];
  const answer = { ok: true, entries };
  view()(answer);
  assert.deepEqual(answer.entries.map((row) => row.text), ['первая', 'вторая'],
    'порядок ответа маршрута не меняется: помощник только читает');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('CLIENT LOG SECTION TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
