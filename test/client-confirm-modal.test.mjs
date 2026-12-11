/**
 * 0662: разрушающие действия панели спрашивают окном панели, а не системным диалогом.
 * Тест исходный (без jsdom): читает lib/client.js и держит окна подтверждения на месте.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8');

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

/* Фрагмент функции до следующей функции того же отступа: тела проверяются отдельно. */
function fragment(name) {
  const start = source.indexOf('function ' + name + '(');
  assert.notEqual(start, -1, 'в клиенте нет функции ' + name);
  const end = source.indexOf('\n        function ', start + 10);
  return source.slice(start, end === -1 ? source.length : end);
}

/* C1: нативного window.confirm в клиенте не остаётся ни одного. */
test('в клиенте нет нативного подтверждения', () => {
  assert.equal(source.includes('window.confirm('), false, 'window.confirm вернулся в панель');
});

/* C1: окно удаления связи размечено для проверки и для нажатия. */
test('окно удаления связи размечено', () => {
  const body = fragment('renderEdgeDeleteConfirm');
  for (const marker of ['data-edge-delete-ask', 'data-edge-delete-confirm', 'data-edge-delete-cancel']) {
    assert.ok(body.includes(marker), 'нет маркера ' + marker);
  }
  /*
   * 0672: оболочка панели ушла в общую функцию confirmAsk, окно связи строится
   * ею. Что confirmAsk действительно стоит на modalShell, проверяет тест ниже:
   * проверка не снята, а поднята на общий уровень.
   */
  assert.ok(body.includes('confirmAsk('), 'окно связи должно строиться общей функцией панели');
  assert.ok(body.includes('"Удалить связь " + label'), 'заголовок называет связь');
  assert.ok(body.includes(' → '), 'текст окна называет from → to (kind)');
});

/* C1: общая функция подтверждения — окно панели, а не своя копия разметки. */
test('общая функция подтверждения стоит на оболочке панели', () => {
  const start = source.indexOf('function confirmAsk(');
  assert.notEqual(start, -1, 'в клиенте нет функции confirmAsk');
  const end = source.indexOf('\n    function ', start + 10);
  const body = source.slice(start, end === -1 ? source.length : end);
  assert.ok(body.includes('modalShell'), 'confirmAsk должен быть окном панели');
  assert.ok(body.includes('event.stopPropagation()'), 'окно не пускает клик на фон');
  assert.ok(body.includes('onContextMenu'), 'правый клик по фону тоже отменяет');
});

/* C1: кнопка «×» у связи только открывает окно, запрос — по подтверждению. */
test('удаление связи: клик открывает окно, запись — по подтверждению', () => {
  const body = fragment('removeEditorLink');
  assert.equal(body.includes('window.confirm'), false, 'первый клик зовёт системный диалог');
  assert.ok(body.includes('setEdgeDeleteAsk('), 'первый клик заполняет состояние окна');
  const write = fragment('removeEditorLinkConfirmed');
  assert.equal(write.split('&action=remove').length - 1, 1, 'тело запроса одно, без копий');
  assert.ok(source.includes('function cancelRemoveEditorLink('), 'у связи есть «Отмена»');
});

/* C1: окно перезаписи структуры размечено. */
test('окно перезаписи structure/graph.json размечено', () => {
  const body = fragment('renderBuilderOverwriteConfirm');
  for (const marker of ['data-builder-overwrite-ask', 'data-builder-overwrite-confirm', 'data-builder-overwrite-cancel']) {
    assert.ok(body.includes(marker), 'нет маркера ' + marker);
  }
  assert.ok(body.includes('В проекте уже есть структура. Перезаписать structure/graph.json?'),
    'вопрос перезаписи назван словами');
  assert.ok(body.includes('Перезаписать'), 'кнопка подтверждения называет действие');
});

/* C1: submitBuilder не спрашивает и не пишет сам — он открывает окно. */
test('перезапись: submitBuilder открывает окно, запись — одна', () => {
  const body = fragment('submitBuilder');
  assert.equal(body.includes('window.confirm'), false, 'submitBuilder зовёт системный диалог');
  assert.ok(body.includes('setBuilderOverwriteAsk(true)'), 'первый клик открывает окно панели');
  const write = fragment('writeBuilder');
  assert.ok(write.includes('/api/build?root='), 'запись идёт прежним маршрутом');
  assert.equal(write.split('fetchJson("/api/build').length - 1, 1, 'тело запроса одно, без копий');
});

/* C1: окна выведены на канву; Esc и «Отмена» закрывают их без записи. */
test('окна выведены и Esc ведёт себя как «Отмена»', () => {
  assert.ok(source.includes('renderEdgeDeleteConfirm(),'), 'окно связи не выведено');
  assert.ok(source.includes('renderBuilderOverwriteConfirm(),'), 'окно перезаписи не выведено');
  for (const name of ['cancelRemoveEditorLink', 'cancelBuilderOverwrite']) {
    assert.ok(source.includes(name + '()'), 'нет отказа ' + name);
  }
  const start = source.indexOf('if (!edgeDeleteAsk && !builderOverwriteAsk');
  assert.notEqual(start, -1, 'нет Esc-обработчика новых окон');
  const esc = source.slice(start, start + 1200);
  assert.ok(esc.includes('event.key !== "Escape"'), 'Esc не обработан');
  assert.ok(esc.includes('cancelRemoveEditorLink()') && esc.includes('cancelBuilderOverwrite()'),
    'Esc не закрывает оба новых окна');
});

/* C1: оставшиеся разрушающие пути Workflow тоже спрашивают окном панели. */
test('Workflow: обновление и развёртывание спрашивают окном панели', () => {
  for (const name of ['runWorkflowInstall', 'deployWorkflow']) {
    assert.equal(fragment(name).includes('window.confirm'), false, name + ' зовёт системный диалог');
  }
  for (const marker of ['data-workflow-install-ask', 'data-workflow-install-confirm', 'data-workflow-deploy-ask']) {
    assert.ok(source.includes(marker), 'нет маркера ' + marker);
  }
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('CLIENT CONFIRM MODAL ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('CLIENT CONFIRM MODAL OK: ' + passed + '/' + passed);
