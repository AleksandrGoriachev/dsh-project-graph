#!/usr/bin/env node
/**
 * 0428: дни недели в периодах монитора — черновик, тело сохранения и ряд
 * переключателей в секции «Монитор».
 *
 * Чистые помощники проверяются ИСПОЛНЕНИЕМ: бандл грузится через подставной
 * __ModuleLoader__, заглушка React запоминает type/props/children, и дальше
 * вызываются сами __monitorDaysDraft, __monitorDaysToggle и __nodeMonitorBody.
 * Так видно, что у узла без поля days выбраны все семь (человек видит «каждый
 * день»), что дни едут по возрастанию, что все семь в теле не появляются, а
 * пустой выбор уходит пустым массивом — причину назовёт сервер, а не «каждый
 * день» молча.
 *
 * Статические проверки держат остальное: черновик (nodeMonitorDraft и
 * monitorRecordOf) хранит days, а секция «Монитор» рисует ряд из семи
 * переключателей (data-monitor-day) с подписью для чтения с экрана, и щелчок
 * зовёт чистый помощник, а не считает дни в разметке.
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
        createElement: (type, props, ...children) => ({ type, props: Object.assign({}, props), children }),
        Fragment: 'Fragment',
        Component: class Component {
          constructor(props) { this.props = props; this.state = {}; }
          setState() {}
        },
      };
    }
    throw new Error('unexpected require: ' + id);
  };
  const run = new Function('window', source);
  run(window);
  assert.ok(registered, 'bundle did not call window.__ModuleLoader__.load');
  return registered.factory(sandboxRequire);
}

const module = loadBundle();
const DAYS_DRAFT = module.__monitorDaysDraft;
const DAYS_TOGGLE = module.__monitorDaysToggle;
const MONITOR_BODY = module.__nodeMonitorBody;
assert.equal(typeof DAYS_DRAFT, 'function', 'черновик дней не экспортирован как __monitorDaysDraft');
assert.equal(typeof DAYS_TOGGLE, 'function', 'переключатель дней не экспортирован как __monitorDaysToggle');
assert.equal(typeof MONITOR_BODY, 'function', 'тело монитора не экспортировано как __nodeMonitorBody');

const ALL = [1, 2, 3, 4, 5, 6, 7];
const ENTRY = (periods) => [{ provider: 'probe', model: 'probe-1', periods }];
const PERIOD = { start: '09:00', end: '13:00', leadMinutes: 30 };

/* ---------- черновик: период → массив дней ---------- */

test('0428: у периода без поля days выбраны все семь', () => {
  assert.deepEqual(DAYS_DRAFT(PERIOD), ALL, 'нет поля — «каждый день», все семь дней');
  assert.deepEqual(DAYS_DRAFT({ ...PERIOD, days: undefined }), ALL, 'days: undefined — тоже все семь');
  assert.deepEqual(DAYS_DRAFT(undefined), ALL, 'без периода — все семь');
});

test('0428: дни черновика идут по возрастанию', () => {
  assert.deepEqual(DAYS_DRAFT({ ...PERIOD, days: [5, 1, 3] }), [1, 3, 5], 'порядок файла не важен');
  assert.deepEqual(DAYS_DRAFT({ ...PERIOD, days: [7, 2] }), [2, 7], 'два дня по возрастанию');
});

test('0428: мусор и повторы в днях черновик отбрасывает', () => {
  assert.deepEqual(DAYS_DRAFT({ ...PERIOD, days: [3, 3, 0, 8, 1.5, '2'] }), [2, 3],
    'повтор, ноль, восемь, нецелое и строка числа — только допустимые дни');
  assert.deepEqual(DAYS_DRAFT({ ...PERIOD, days: [] }), [], 'пустой выбор остаётся пустым, а не «каждый день»');
  assert.deepEqual(DAYS_DRAFT({ ...PERIOD, days: '1,2' }), ALL, 'не массив — поля нет');
});

test('0428: черновик не трогает переданный массив дней', () => {
  const days = [5, 1];
  const view = DAYS_DRAFT({ ...PERIOD, days });
  view.push(7);
  assert.deepEqual(days, [5, 1], 'исходный массив днями не мутируется');
});

/* ---------- переключатель: текущий массив и день → новый массив ---------- */

test('0428: щелчок ставит снятый день и держит порядок', () => {
  assert.deepEqual(DAYS_TOGGLE([1, 2, 3], 5), [1, 2, 3, 5], 'пятый день встаёт в конец');
  assert.deepEqual(DAYS_TOGGLE([1, 7], 4), [1, 4, 7], 'день встаёт по возрастанию');
});

test('0428: щелчок снимает выбранный день', () => {
  assert.deepEqual(DAYS_TOGGLE(ALL, 3), [1, 2, 4, 5, 6, 7], 'среда снята, остальные шесть целы');
  assert.deepEqual(DAYS_TOGGLE([2, 6], 2), [6], 'остался один выбранный день');
});

test('0428: единственный выбранный день снять нельзя', () => {
  assert.deepEqual(DAYS_TOGGLE([3], 3), [3], 'щелчок по единственному дню ничего не меняет');
  assert.deepEqual(DAYS_TOGGLE([7], 7), [7], 'воскресенье тоже не снимается');
});

test('0428: переключатель не мутирует текущий массив', () => {
  const current = [1, 2, 3];
  const next = DAYS_TOGGLE(current, 2);
  assert.deepEqual(current, [1, 2, 3], 'текущий выбор цел');
  assert.notEqual(next, current, 'возвращается новый массив');
});

test('0428: без текущего выбора переключатель считает его «каждый день»', () => {
  assert.deepEqual(DAYS_TOGGLE(undefined, 1), [2, 3, 4, 5, 6, 7], 'снятый день — шесть оставшихся');
});

test('0428: недопустимый день щелчок не меняет', () => {
  for (const day of [0, 8, 1.5, 'Пн']) {
    assert.deepEqual(DAYS_TOGGLE([1, 2], day), [1, 2], 'день ' + JSON.stringify(day) + ' отброшен');
  }
});

/* ---------- тело сохранения: монитор → тело поля ---------- */

test('0428: все семь дней в тело не попадают — форма прежняя', () => {
  const body = MONITOR_BODY(ENTRY([{ ...PERIOD, days: ALL }]));
  assert.deepEqual(body[0].periods[0], { start: '09:00', end: '13:00', leadMinutes: 30 },
    'каждый день — ключа days нет');
  assert.equal(Object.hasOwn(body[0].periods[0], 'days'), false, 'ключ days не появляется у всех семи');
});

test('0428: шесть дней уходят массивом по возрастанию', () => {
  const body = MONITOR_BODY(ENTRY([{ ...PERIOD, days: [4, 1, 6, 2, 5, 3] }]));
  assert.deepEqual(body[0].periods[0].days, [1, 2, 3, 4, 5, 6], 'в теле дни по возрастанию');
  assert.equal(body[0].periods[0].start, '09:00', 'время периода цело');
  assert.equal(body[0].periods[0].leadMinutes, 30, 'leadMinutes цел');
});

test('0428: пустой выбор уходит пустым массивом, а не «каждый день»', () => {
  const body = MONITOR_BODY(ENTRY([{ ...PERIOD, days: [] }]));
  assert.deepEqual(body[0].periods[0].days, [], 'причину назовёт сервер, а не подставленный каждый день');
});

test('0428: у периода без поля days ключа в теле не появляется', () => {
  const body = MONITOR_BODY(ENTRY([PERIOD]));
  assert.equal(Object.hasOwn(body[0].periods[0], 'days'), false, 'поле не задано — и ключа нет');
});

test('0428: один день в теле появляется массивом из одного', () => {
  const body = MONITOR_BODY(ENTRY([{ ...PERIOD, days: [3] }]));
  assert.deepEqual(body[0].periods[0].days, [3], 'единственный день назван массивом');
});

test('0428: провайдер, модель и другие записи монитора целы', () => {
  const body = MONITOR_BODY([
    { provider: ' probe ', model: ' probe-1 ', periods: [{ ...PERIOD, days: [2] }] },
    { provider: 'other', model: 'other-1', periods: [] },
  ]);
  assert.equal(body[0].provider, 'probe', 'провайдер обрезан по краям');
  assert.equal(body[0].model, 'probe-1', 'модель обрезана по краям');
  assert.deepEqual(body[0].periods[0].days, [2]);
  assert.deepEqual(body[1], { provider: 'other', model: 'other-1', periods: [] }, 'вторая запись не переписана');
});

test('0428: пустой монитор — очистка пустым массивом, как раньше', () => {
  assert.deepEqual(MONITOR_BODY([]), [], 'пустой список — очистка');
  assert.deepEqual(MONITOR_BODY(undefined), [], 'нет монитора — очистка');
  const empty = MONITOR_BODY([{ provider: 'probe', model: 'probe-1', periods: [] }]);
  assert.deepEqual(empty, [], 'запись без периодов — очистка');
});

/* ---------- статика: черновик, ряд переключателей и подсказка ---------- */

test('0428: черновик и запись секции хранят дни через помощник', () => {
  const draft = source.slice(source.indexOf('function nodeMonitorDraft('), source.indexOf('function monitorRecordOf('));
  assert.ok(draft.includes('days: monitorDaysDraft(period)'), 'nodeMonitorDraft хранит дни периода');
  const start = source.indexOf('function monitorRecordOf(');
  const record = source.slice(start, source.indexOf('function monitorWith(', start));
  assert.ok(record.includes('days: monitorDaysDraft(period)'), 'monitorRecordOf хранит дни периода');
});

test('0428: три помощника экспортированы для проверки', () => {
  for (const name of ['monitorDaysDraft', 'monitorDaysToggle', 'nodeMonitorBody']) {
    assert.ok(source.includes('exports.__' + name + ' = ' + name + ';'), 'нет exports.__' + name);
  }
});

test('0428: секция «Монитор» рисует ряд из семи переключателей дней', () => {
  const start = source.indexOf('function renderNodeMonitorSection(');
  assert.ok(start > 0, 'секция объявлена в файле');
  const section = source.slice(start, source.indexOf('\n        }\n', start));
  assert.ok(section.length > 1500, 'секция целиком, а не заголовок: ' + section.length);
  assert.ok(source.includes('const MONITOR_DAYS = [1, 2, 3, 4, 5, 6, 7]'), 'семь дней заданы одним списком');
  assert.ok(section.includes('MONITOR_DAYS.map('), 'ряд строится по всем семи дням');
  assert.ok(section.includes('"data-monitor-day": String(day)'), 'у каждого переключателя свой data-monitor-day');
  assert.ok(section.includes('"data-monitor-days": String(index)'), 'ряд принадлежит своему периоду');
  assert.ok(section.includes('ariaLabel: "день недели '), 'у переключателя подпись для чтения с экрана');
});

test('0428: переключатель зовёт чистый помощник, а тон — по выбору', () => {
  const start = source.indexOf('function renderNodeMonitorSection(');
  const section = source.slice(start, source.indexOf('\n        }\n', start));
  assert.ok(section.includes('monitorDaysToggle(monitorDaysDraft(period), day)'),
    'щелчок идёт через helpers, а не считает дни в разметке');
  assert.ok(section.includes('monitorDaysDraft(period).includes(day) ? "active" : "default"'),
    'выбранный день — активным тоном');
});

test('0428: подсказка секции объясняет правило дней', () => {
  const start = source.indexOf('function renderNodeMonitorSection(');
  const section = source.slice(start, source.indexOf('\n        }\n', start));
  assert.match(section, /все семь — период действует каждый день/u, 'сказано про все семь дней');
  assert.match(section, /ни одного — сохранить нельзя/u, 'сказано про пустой выбор');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('CLIENT MONITOR DAYS TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
