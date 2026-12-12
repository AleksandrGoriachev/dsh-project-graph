/**
 * Задание 0422 — один путь запроса и один блок причины в lib/client.js.
 *
 * Проверяется две вещи. Поведение: failureView(failure) отдаёт ровно пару
 * { message, fix }, причина берётся из failure.message (иначе String), подсказка
 * из failure.fix (иначе общий текст «Проверьте сеть и повторите.»). Статика:
 * прямых fetch( в клиенте не больше двух (это сами помощники fetchJson и
 * requestJson), failureView( зовётся не меньше трёх раз, экспорт на месте.
 *
 * Сеть не нужна: модуль грузится тем же загрузчиком, что и в client.test.mjs.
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

function countOf(needle) {
  return source.split(needle).length - 1;
}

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
  new Function('window', source)(window);
  assert.ok(registered, 'bundle did not call window.__ModuleLoader__.load');
  return registered.factory(sandboxRequire);
}

/* ----- Поведение failureView ----- */

test('0422: причина и подсказка берутся из ошибки как есть', () => {
  const module = loadBundle();
  assert.equal(typeof module.__failureView, 'function', 'нет exports.__failureView');
  const view = module.__failureView({ message: 'сеть недоступна', fix: 'Повторите через минуту' });
  assert.deepEqual(view, { message: 'сеть недоступна', fix: 'Повторите через минуту' });
});

test('0422: view — ровно message и fix, лишних полей нет', () => {
  const module = loadBundle();
  const view = module.__failureView({ message: 'store v10 ≠ v11', fix: 'выполните pnpm install', status: 409 });
  assert.deepEqual(Object.keys(view).sort(), ['fix', 'message'], 'поля блока причины разъехались со прежними');
});

test('0422: без message причина — String(failure)', () => {
  const module = loadBundle();
  assert.equal(module.__failureView({ fix: 'x' }).message, '[object Object]', 'фолбэк причины не String(failure)');
  assert.equal(module.__failureView('просто строка').message, 'просто строка');
  assert.equal(module.__failureView(null).message, 'null', 'null превращается в текст, а не в пустоту');
  assert.equal(module.__failureView(undefined).message, 'undefined');
});

test('0422: строковая ошибка (new Error) показывает свой message', () => {
  const module = loadBundle();
  assert.equal(module.__failureView(new Error('HTTP 502')).message, 'HTTP 502');
  const bare = new TypeError();
  assert.equal(module.__failureView(bare).message, String(bare), 'без message причина — String(failure)');
});

test('0422: без fix подсказка — «Проверьте сеть и повторите.»', () => {
  const module = loadBundle();
  assert.equal(module.__failureView({ message: 'boom' }).fix, 'Проверьте сеть и повторите.');
  assert.equal(module.__failureView(new Error('boom')).fix, 'Проверьте сеть и повторите.');
  assert.equal(module.__failureView(null).fix, 'Проверьте сеть и повторите.');
});

/* ----- Статика lib/client.js ----- */

test('0422: fetch( в клиенте не больше двух — сами помощники', () => {
  const count = countOf('fetch(');
  assert.ok(count <= 2, 'прямых fetch( стало ' + count + ', а договорились о двух (fetchJson и requestJson)');
  const lines = source.split(/\r?\n/u).filter((line) => line.includes('fetch('));
  for (const line of lines) {
    assert.match(line.trim(), /^return fetch\(/u, 'fetch( остался не в помощнике: ' + line.trim());
  }
  assert.ok(source.includes('function fetchJson('), 'помощник fetchJson потерян');
  assert.ok(source.includes('function requestJson('), 'помощник requestJson потерян');
});

test('0422: разбор ответа .json() остался только в помощниках', () => {
  const count = countOf('response.json()');
  assert.ok(count <= 2, 'копий разбора ответа осталось ' + count + ', а договорились о двух');
});

test('0422: адреса вне BASE идут через requestJson, а не своим fetch', () => {
  for (const needle of ['requestJson("/workflow/api/status"', 'requestJson("/workflow/api/deploy"']) {
    assert.ok(source.includes(needle), 'нет перевода маршрута на requestJson: ' + needle);
  }
});

test('0422: failureView зовётся не меньше трёх раз и экспортирован', () => {
  assert.ok(countOf('failureView(') >= 3, 'вызовов failureView( меньше трёх: ' + countOf('failureView('));
  assert.ok(source.includes('exports.__failureView = failureView'), 'нет экспорта exports.__failureView');
});

for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('CLIENT-FETCH-CONSOLIDATION TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + (passed + failures.length));
process.exit(failures.length === 0 ? 0 : 1);
