#!/usr/bin/env node
/**
 * 0692: расписание в окне узла включается галочкой, а скрипт уборщика не теряется молча.
 *
 * Тест исходный (без jsdom): читает lib/client.js и держит три правила:
 *   1) в строке «Расписание» есть чекбокс data-schedule-toggle, он включает withSchedule,
 *      а включённое расписание показывает поле времени data-schedule-at;
 *   2) выключение только скрывает поле: сохранённое расписание остаётся, и это сказано словами;
 *   3) у узла-уборщика withSchedule по умолчанию true, как у критика и тестировщика;
 *      если блок уборки тронут, а скрипта нет, после сохранения видна красная строка.
 *
 * Печатает NODE SCHEDULE TOGGLE OK: N/N или ... FAILED; exit 1 при провале.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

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

function loadClient() {
  let registered = null;
  const window = { __ModuleLoader__: { load: (entry) => { registered = entry; } } };
  const requireStub = (id) => {
    if (id === 'react') {
      return {
        createElement: () => null,
        Component: class Component { constructor(props) { this.props = props; this.state = {}; } setState() {} },
      };
    }
    throw new Error('unexpected require: ' + id);
  };
  new Function('window', CLIENT)(window);
  assert.ok(registered, 'модуль не зарегистрировался в загрузчике');
  return registered.factory(requireStub);
}

const module = loadClient();

/* Тело функции без соседних объявлений того же отступа. */
function fragment(name) {
  const start = CLIENT.indexOf('function ' + name + '(');
  assert.notEqual(start, -1, 'в клиенте нет функции ' + name);
  const end = CLIENT.indexOf('\n        function ', start + 10);
  return CLIENT.slice(start, end === -1 ? CLIENT.length : end);
}

test('C1 переключатель расписания есть в окне узла', () => {
  assert.ok(CLIENT.includes('"data-schedule-toggle": "1"'), 'нет чекбокса data-schedule-toggle');
  assert.ok(CLIENT.includes('"data-schedule-at": "1"'), 'нет поля времени data-schedule-at');
  assert.ok(CLIENT.includes('"запускать по расписанию"'), 'чекбокс не подписан «запускать по расписанию»');
  assert.ok(CLIENT.includes('type: "checkbox"') && CLIENT.includes('type: "time"'),
    'переключатель или время собраны не тем полем');
});

test('C1 обработчик галочки включает withSchedule', () => {
  const at = CLIENT.indexOf('"data-schedule-toggle": "1"');
  const around = CLIENT.slice(at, at + 700);
  assert.ok(around.includes('withSchedule: event.target.checked'),
    'галочка не меняет withSchedule в черновике');
  assert.ok(around.includes('checked: nodeEditor.withSchedule'),
    'галочка не показывает сохранённое состояние расписания');
  const body = fragment('renderNodeEditModal');
  assert.ok(body.includes('nodeEditor.withSchedule') && body.includes('nodeEditor.at'),
    'расписание не живёт в форме настроек');
});

test('C1 выключение только скрывает поле и говорит об этом', () => {
  assert.ok(CLIENT.includes('включите переключатель, чтобы узел запускался по часам'),
    'без включённого расписания нет объяснения, как его включить');
  assert.ok(CLIENT.includes('расписание сохранено, поле скрыто'),
    'нет слов о сохранённом расписании при снятой галочке');
  assert.ok(fragment('renderNodeEditModal').includes('node.schedule && node.schedule.at'),
    'текст про скрытое сохранённое расписание не привязан к файлу узла');
});

test('C1 снятая галочка не стирает сохранённое расписание', () => {
  const save = fragment('submitNodeEditor');
  assert.ok(save.includes('if (!draft.withSchedule || exchange || declared === draft.at) return null;'),
    'расписание пишется и при снятой галочке — сохранённое может стереться');
  assert.ok(save.includes('setNodeJanitorSaveError(janitorLost)'), 'сохранение не выставляет ошибку уборщика');
  assert.ok(save.includes('if (!draft.withSchedule) nextDraft.withSchedule = false;'),
    'после сохранения окно снова включает скрытое поле');
  assert.equal(save.includes('schedule: null'), false, 'снятие галочки шлёт удаление расписания');
});

test('C1 уборщик по type получает расписание по умолчанию', () => {
  const draft = module.__nodeScheduleDraft({ id: 'janitor-1', type: 'janitor', role: 'исполнитель' });
  assert.equal(draft.withSchedule, true, 'уборщику по type расписание не включено по умолчанию');
  assert.equal(draft.at, '09:00', 'умолчание времени уборщика не 09:00');
  assert.equal(draft.timeZone, 'Europe/Moscow', 'пояс уборщика не назван');
});

test('C1 уборщик по роли получает расписание, рабочий — нет', () => {
  const role = module.__nodeScheduleDraft({ id: 'janitor-2', role: 'уборщик сессий' });
  assert.equal(role.withSchedule, true, 'уборщик по роли «уборщик сессий» остался без расписания');
  const worker = module.__nodeScheduleDraft({ id: 'worker-1', role: 'исполнитель' });
  assert.equal(worker.withSchedule, false, 'рабочему расписание навязано');
  const tester = module.__nodeScheduleDraft({ id: 'tester-1', role: 'тестировщик' });
  assert.equal(tester.withSchedule, true, 'тестировщик потерял расписание');
  assert.equal(tester.at, '04:00', 'умолчание тестировщика изменилось');
});

test('C1 пустой скрипт уборщика не теряется молча после сохранения', () => {
  assert.ok(CLIENT.includes('"data-janitor-save-error": "1"'),
    'нет красной строки data-janitor-save-error');
  assert.ok(CLIENT.includes('настройки уборки не сохранены: не указан путь к скрипту'),
    'строка ошибки не называет причину');
  assert.ok(CLIENT.includes('впишите абсолютный путь') && CLIENT.includes('сохраните узел снова'),
    'у ошибки нет рецепта, что сделать');
  const save = fragment('submitNodeEditor');
  assert.ok(save.includes('nodeJanitorBody(draft.janitor, nodeJanitorDraft(node).script) === null'),
    'ошибка не привязана к пустому телу janitor');
  assert.ok(save.includes('JSON.stringify(nodeJanitorDraft(node)) !== JSON.stringify(draft.janitor)'),
    'ошибка показывается и без правки блока уборки');
});

test('C1 строка ошибки является строкой состояния окна', () => {
  assert.ok(CLIENT.includes('const [nodeJanitorSaveError, setNodeJanitorSaveError] = React.useState(false)'),
    'у ошибки уборщика нет состояния');
  assert.ok(CLIENT.includes('setNodeJanitorSaveError(false)'), 'ошибка не сбрасывается при открытии узла');
  const section = fragment('renderNodeJanitorSection');
  assert.ok(section.includes('nodeJanitorSaveError') && section.includes('T.danger'),
    'строка ошибки не красная или не привязана к состоянию');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('NODE SCHEDULE TOGGLE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
