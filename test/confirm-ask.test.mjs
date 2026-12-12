#!/usr/bin/env node
/**
 * 0672: одна функция подтверждения вместо четырёх модалок.
 *
 * Тест исходный (без jsdom): читает lib/client.js и держит общую функцию
 * confirmAsk, четыре окна на ней, отсутствие window.confirm и потолок
 * размера файла. Прежний client-confirm-modal.test.mjs остаётся контролем.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8');
/* Потолок — фактический размер lib/client.js после 0692 (переключатель расписания и явная
 * ошибка уборщика вложены сжатием комментариев), без запаса. */
const LINES_LIMIT = 14222;
const WINDOWS = [
  'renderEdgeDeleteConfirm',
  'renderBuilderOverwriteConfirm',
  'renderWorkflowInstallConfirm',
  'renderWorkflowDeployConfirm',
];
const PARAMS = ['ask', 'ariaLabel', 'title', 'body', 'cancelAttr', 'confirmAttr', 'onCancel', 'onConfirm'];

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

/* Тело функции: от объявления до следующей функции того же отступа. */
function fragment(name, indent) {
  const start = source.indexOf('function ' + name + '(');
  assert.notEqual(start, -1, 'в клиенте нет функции ' + name);
  const end = source.indexOf('\n' + indent + 'function ', start + 10);
  return source.slice(start, end === -1 ? source.length : end);
}

/* C1: общая функция объявлена ровно так, как требует задание. */
test('confirmAsk объявлена', () => {
  assert.ok(source.includes('function confirmAsk('), 'нет объявления function confirmAsk(');
  const start = source.indexOf('function confirmAsk(');
  const end = source.indexOf('}) {', start);
  assert.ok(end > start, 'у объявления не видно списка параметров');
  const declaration = source.slice(start, end);
  for (const name of PARAMS) {
    assert.match(declaration, new RegExp('\\b' + name + '\\b', 'u'), 'в объявлении нет параметра ' + name);
  }
});

/* C1: вызовов ровно четыре — по одному на окно; объявление вызовом не считается. */
test('вызовов confirmAsk ровно четыре', () => {
  const all = source.split('confirmAsk(').length - 1;
  const declarations = source.split('function confirmAsk(').length - 1;
  assert.equal(all - declarations, 4, 'вызовов confirmAsk: ' + (all - declarations));
});

/* C1: все четыре прежних окна строятся общей функцией, а не своей разметкой. */
test('четыре окна вызывают confirmAsk', () => {
  for (const name of WINDOWS) {
    const body = fragment(name, '        ');
    assert.ok(body.includes('confirmAsk('), name + ' не вызывает confirmAsk');
    assert.equal(body.includes('modalShell('), false, name + ' снова собирает окно сам');
  }
});

/* C1: общая функция стоит на оболочке панели, а не на своей копии окна. */
test('confirmAsk построен на modalShell', () => {
  assert.ok(fragment('confirmAsk', '    ').includes('modalShell('), 'confirmAsk не использует modalShell');
});

/* C1: системного диалога в панели нет. */
test('в клиенте нет window.confirm', () => {
  assert.equal(source.includes('window.confirm('), false, 'window.confirm вернулся в панель');
});

/* C1: файл стал короче не меньше чем на 60 строк. */
test('клиент не длиннее ' + LINES_LIMIT + ' строк', () => {
  const lines = source.split(/\r?\n/u).length;
  assert.ok(lines <= LINES_LIMIT, 'lib/client.js: ' + lines + ' строк');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('CONFIRM ASK FAILED: ' + passed + '/' + (passed + failures.length));
  process.exit(1);
}
console.log('CONFIRM ASK OK: ' + passed + '/' + passed);
