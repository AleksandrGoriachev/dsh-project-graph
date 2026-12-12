#!/usr/bin/env node
/**
 * 0684: уборщик сохраняется без потери скрипта и без отказа всего узла.
 *
 * Заказчик не смог сохранить узел janitor-1: сервер ответил «janitor.script
 * должен быть непустой строкой». Панель собирала тело без скрипта, когда поле
 * пути пустое, и сервер отвергал весь узел вместе с расписанием.
 *
 * Правила:
 *   1) пустой путь в черновике берёт сохранённый из файла скрипт — правка сроков его не теряет;
 *   2) нет скрипта ни в черновике, ни в файле — тело не собирается (null), ключа
 *      janitor нет вовсе, узел и расписание сохраняются;
 *   3) пустой срок удаления по-прежнему не превращается в 0.
 *
 * Исполняются чистые помощники (__nodeJanitorBody) тем же загрузчиком DSH с заглушкой
 * React, что и test/client.test.mjs; гейт отправки и подсказка — по исходнику lib/client.js.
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

/* Черновик окна: сроки строками, пустой deleteDays — пустая строка. */
function draft(patch = {}) {
  return { script: '', subagentDays: '7', archiveDays: '14', quarantineDays: '7', deleteDays: '', dryRun: true, ...patch };
}

test('C1 пустой черновик + сохранённый скрипт: тело несёт сохранённый путь', () => {
  const body = module.__nodeJanitorBody(draft(), '/tmp/gc.mjs');
  assert.ok(body, 'тело не собрано: сохранённый скрипт потерян, узел не сохранится');
  assert.equal(body.script, '/tmp/gc.mjs', 'в теле не тот скрипт, что сохранён в файле');
  const blank = module.__nodeJanitorBody(draft({ script: '   ' }), '/tmp/gc.mjs');
  assert.equal(blank.script, '/tmp/gc.mjs', 'путь из пробелов не берёт сохранённый скрипт');
});

test('C1 пустой черновик без сохранённого скрипта: тело не собирается (null)', () => {
  assert.equal(module.__nodeJanitorBody(draft(), ''), null, 'без скрипта тело не должно собираться');
  assert.equal(module.__nodeJanitorBody(draft(), null), null, 'null вместо сохранённого — не скрипт');
  assert.equal(module.__nodeJanitorBody(draft({ script: '  ' }), undefined), null, 'пробелы — не скрипт');
});

test('C1 непустой путь черновика: в теле именно он, сохранённый не подменяет', () => {
  const body = module.__nodeJanitorBody(draft({ script: '  /opt/dsh/session-gc.mjs  ' }), '/tmp/gc.mjs');
  assert.equal(body.script, '/opt/dsh/session-gc.mjs', 'путь из черновика потерян или не обрезан');
});

test('C1 сроки и dryRun уходят как раньше, пустой deleteDays — без ключа', () => {
  const body = module.__nodeJanitorBody(draft({ script: '/tmp/gc.mjs' }), '');
  assert.equal(Object.hasOwn(body, 'deleteDays'), false, 'пустой срок удаления ушёл в тело (0 или "")');
  assert.equal(body.subagentDays, 7, 'срок субагентских — целое число, как раньше');
  assert.equal(body.archiveDays, 14, 'срок архивных — целое число, как раньше');
  assert.equal(body.quarantineDays, 7, 'карантин — целое число, как раньше');
  assert.equal(body.dryRun, true, 'пробный прогон по умолчанию включён');
  const explicit = module.__nodeJanitorBody(draft({
    script: '/tmp/gc.mjs', subagentDays: '5', archiveDays: '9', quarantineDays: '3',
    deleteDays: '30', dryRun: false,
  }), '');
  assert.equal(explicit.subagentDays, 5, 'правка срока субагентских потеряна');
  assert.equal(explicit.archiveDays, 9, 'правка срока архивных потеряна');
  assert.equal(explicit.quarantineDays, 3, 'правка карантина потеряна');
  assert.equal(explicit.deleteDays, 30, 'явный срок удаления уходит числом');
  assert.equal(explicit.dryRun, false, 'выключенный пробный прогон уходит false');
});

test('C1 правка сроков у узла с сохранённым скриптом его не теряет', () => {
  const saved = module.__nodeJanitorDraft({ id: 'janitor-1', type: 'janitor', janitor: { script: '/tmp/gc.mjs', subagentDays: 5 } });
  const body = module.__nodeJanitorBody({ ...saved, deleteDays: '30' }, '/tmp/gc.mjs');
  assert.equal(body.script, '/tmp/gc.mjs', 'смена срока удаления унесла сохранённый скрипт');
  assert.equal(body.deleteDays, 30, 'правка срока удаления не ушла');
  assert.equal(body.subagentDays, 5, 'объявленный срок субагентских потерян');
});

test('C1 гейт отправки: janitor уходит только при непустом теле', () => {
  const nullCheck = '&& nodeJanitorBody(draft.janitor, nodeJanitorDraft(node).script) !== null';
  const send = '? { janitor: nodeJanitorBody(draft.janitor, nodeJanitorDraft(node).script) }';
  const atNull = CLIENT.indexOf(nullCheck);
  const atSend = CLIENT.indexOf(send);
  assert.ok(atNull !== -1, 'гейт не проверяет тело на null — janitor уйдёт пустым и сервер отвергнет узел');
  assert.ok(atSend !== -1, 'гейт не отправляет тело janitor');
  assert.ok(atNull < atSend, 'проверка null стоит после отправки');
  assert.ok(CLIENT.includes('function renderNodeJanitorSection(node)'), 'блок не получает сохранённый узел');
});

test('C1 подсказка о пустом пути видна до сохранения', () => {
  const start = CLIENT.indexOf('function renderNodeJanitorSection(node)');
  assert.ok(start !== -1, 'в клиенте нет renderNodeJanitorSection(node)');
  const end = CLIENT.indexOf('function renderNodeTimekeeperLogSection(', start);
  assert.ok(end > start, 'не найден конец блока «Уборка сессий»');
  const section = CLIENT.slice(start, end);
  assert.ok(section.includes('"data-janitor-script-hint": "1"'),
    'в блоке нет подсказки с атрибутом data-janitor-script-hint');
  assert.ok(section.includes('укажите путь к скрипту — без него настройки уборки не сохраняются'),
    'у подсказки не тот текст');
  assert.ok(section.includes('!janitor.script.trim() && !nodeJanitorDraft(node).script.trim()'),
    'подсказка не привязана к пустому полю и отсутствию сохранённого скрипта');
  assert.ok(section.includes(') : null,'), 'подсказка показана всегда, а не по условию');
});

/* 0692: молчаливого пропуска больше нет — после сохранения видна красная строка с причиной. */
test('C1 после сохранения пустой скрипт не теряется молча', () => {
  const start = CLIENT.indexOf('function renderNodeJanitorSection(node)');
  const end = CLIENT.indexOf('function renderNodeTimekeeperLogSection(', start);
  const section = CLIENT.slice(start, end);
  assert.ok(section.includes('"data-janitor-save-error": "1"'),
    'в блоке нет строки data-janitor-save-error');
  assert.ok(section.includes('настройки уборки не сохранены: не указан путь к скрипту'),
    'строка ошибки не называет причину');
  assert.ok(section.includes('и сохраните узел снова'), 'у ошибки нет рецепта');
  const saveStart = CLIENT.indexOf('function submitNodeEditor()');
  assert.ok(saveStart !== -1, 'в клиенте нет submitNodeEditor');
  const saveEnd = CLIENT.indexOf('\n        function ', saveStart + 10);
  const save = CLIENT.slice(saveStart, saveEnd === -1 ? CLIENT.length : saveEnd);
  assert.ok(save.includes('const janitorLost') && save.includes('setNodeJanitorSaveError(janitorLost)'),
    'сохранение не выставляет ошибку уборщика');
  assert.ok(save.includes('nodeJanitorBody(draft.janitor, nodeJanitorDraft(node).script) === null'),
    'ошибка не привязана к пустому телу janitor');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('JANITOR SAVE SCRIPT ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
