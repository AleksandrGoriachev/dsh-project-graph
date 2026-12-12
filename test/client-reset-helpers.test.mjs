/**
 * Задание 0423 — помощники сброса состояния и строгий разбор ответа в lib/client.js.
 *
 * Три части. Поведение: requestJson (exports.__requestJson) отдаёт parseError
 * false для годного тела и true для неразборчивого, при этом тело остаётся как
 * есть, а «пустое тело» отличается от «тело не разобралось». Статика: семь
 * сбросов редактора узла собраны в clearNodeEditorState(), семь сбросов якорей —
 * в clearAnchorsState(); прямых setNodeEditor(null) не больше двух, прямых
 * setAnchors(null) не больше двух.
 *
 * Сеть не нужна: модуль грузится тем же загрузчиком, что и в client.test.mjs,
 * fetch подменяется на время проверки разбора.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

let passed = 0;
const failures = [];

async function test(name, body) {
  try {
    await body();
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

/* Тело функции верхнего уровня компонента: от «{» до закрывающей «}» на 8 пробелах. */
function functionBody(name) {
  const start = source.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'нет функции ' + name);
  const open = source.indexOf('{', start);
  const close = source.indexOf('\n        }', open);
  assert.ok(close > open, 'не найден конец функции ' + name);
  return source.slice(open + 1, close);
}

function settersOf(body) {
  return [...body.matchAll(/(set[A-Z]\w*)\(/gu)].map((match) => match[1]).sort();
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

/* Подмена fetch: адрес, метод и заголовки запоминаются, чтобы доказать их неизменность. */
async function withFetch(impl, body) {
  const original = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, options) => {
    calls.push({ url, options });
    return impl(url, options);
  };
  try {
    return { calls, value: await body() };
  } finally {
    globalThis.fetch = original;
  }
}

function responseOf(status, parse) {
  return { status, ok: status >= 200 && status < 300, json: parse };
}

/* ----- В. Строгий разбор ответа ----- */

await test('0423: годное тело — parseError false и тело как есть', async () => {
  const module = loadBundle();
  assert.equal(typeof module.__requestJson, 'function', 'нет exports.__requestJson');
  const payload = { ok: true, items: [1, 2, 3] };
  const { value } = await withFetch(
    () => responseOf(200, async () => payload),
    () => module.__requestJson('http://host/api/status', {}),
  );
  assert.equal(value.parseError, false, 'годное тело помечено ошибкой разбора');
  assert.equal(value.body, payload, 'тело возвращено не как есть');
  assert.deepEqual(Object.keys(value).sort(), ['body', 'parseError', 'response']);
  assert.equal(value.response.status, 200);
});

await test('0423: неразборчивое тело — body null и parseError true', async () => {
  const module = loadBundle();
  const { value } = await withFetch(
    () => responseOf(502, async () => { throw new SyntaxError('Unexpected token < in JSON at position 0'); }),
    () => module.__requestJson('http://host/api/release/update', { method: 'POST' }),
  );
  assert.equal(value.body, null, 'неразборчивое тело должно остаться null');
  assert.equal(value.parseError, true, 'неразборчивое тело не помечено parseError');
  assert.equal(value.response.status, 502, 'код ответа потерян');
});

await test('0423: пустое тело отличается от неразборчивого — parseError false', async () => {
  const module = loadBundle();
  const { value } = await withFetch(
    () => responseOf(200, async () => null),
    () => module.__requestJson('http://host/api/status', {}),
  );
  assert.equal(value.body, null, 'пустое тело должно остаться null');
  assert.equal(value.parseError, false, 'пустое тело — не ошибка разбора');
});

await test('0423: адрес, метод и заголовки уходят как прежде', async () => {
  const module = loadBundle();
  const { calls } = await withFetch(
    () => responseOf(200, async () => ({})),
    () => module.__requestJson('http://host/workflow/api/deploy', { method: 'POST', body: '{"a":1}' }),
  );
  assert.equal(calls.length, 1, 'запрос ушёл не один раз');
  assert.equal(calls[0].url, 'http://host/workflow/api/deploy');
  assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(calls[0].options.headers, { Accept: 'application/json' });
  assert.equal(calls[0].options.body, '{"a":1}');
});

await test('0423: отказ сети не проглатывается — поведение вызовов прежнее', async () => {
  const module = loadBundle();
  const failure = new Error('сеть недоступна');
  let raised = null;
  await withFetch(
    () => Promise.reject(failure),
    async () => {
      try {
        await module.__requestJson('http://host/api/init', {});
      } catch (error) {
        raised = error;
      }
    },
  );
  assert.equal(raised, failure, 'отказ fetch проглочен разбором');
});

/* ----- А. Сброс окна узла ----- */

await test('0423: clearNodeEditorState — ровно семь сбросов редактора', () => {
  const body = functionBody('clearNodeEditorState');
  assert.deepEqual(settersOf(body), [
    'setNodeDeleteAsk',
    'setNodeEditor',
    'setNodeEditorBaseline',
    'setNodeEditorError',
    'setNodeHighlight',
    'setNodeMinimized',
    'setNodeSaveNote',
  ], 'состав сбросов редактора разъехался с заданием');
});

await test('0423: пять путей зовут clearNodeEditorState()', () => {
  for (const name of ['closeNodeEditor', 'closeNodeInfo', 'openNodeWindow', 'openFolderWindow', 'resetWorkspaceScopedState']) {
    assert.ok(functionBody(name).includes('clearNodeEditorState();'), 'путь не зовёт помощник: ' + name);
  }
  assert.ok(countOf('clearNodeEditorState(') >= 5, 'вхождений clearNodeEditorState( меньше пяти: ' + countOf('clearNodeEditorState('));
});

await test('0423: openNodeEditor ставит черновик сам — помощником не сброшен', () => {
  const body = functionBody('openNodeEditor');
  assert.ok(body.includes('if (!node) { setNodeEditor(null); setNodeEditorBaseline(null); return; }'), 'ветка «нет узла» уехала');
  assert.ok(body.includes('setNodeEditor(draft);'), 'основная ветка потеряла черновик');
  assert.equal(body.includes('clearNodeEditorState();'), false, 'openNodeEditor не должен звать сброс');
});

/* ----- Б. Сброс якорей ----- */

await test('0423: clearAnchorsState — ровно семь сбросов якорей', () => {
  const body = functionBody('clearAnchorsState');
  assert.deepEqual(settersOf(body), [
    'setAnchors',
    'setAnchorsDraft',
    'setAnchorsErrors',
    'setAnchorsMenuOpen',
    'setAnchorsNote',
    'setAnchorsOpen',
    'setAnchorsPolicyNote',
  ], 'состав сбросов якорей разъехался с заданием');
});

await test('0423: эффект якорей и сброс корня зовут clearAnchorsState()', () => {
  assert.ok(countOf('clearAnchorsState(') >= 4, 'вхождений clearAnchorsState( меньше четырёх: ' + countOf('clearAnchorsState('));
  assert.ok(countOf('clearAnchorsState();') >= 3, 'вызовов помощника меньше трёх');
  assert.ok(source.includes('if (!root) {\n            clearAnchorsState();\n            return undefined;\n          }'), 'ветка «нет корня» не сведена к помощнику');
});

await test('0423: в сбросе корня остались busy, период и busy периода', () => {
  const body = functionBody('resetWorkspaceScopedState');
  assert.ok(body.includes('clearAnchorsState();'), 'сброс корня не зовёт помощник якорей');
  for (const needle of ['setAnchorsBusy(false);', 'setAnchorsPolicyText("30");', 'setAnchorsPolicyBusy(false);']) {
    assert.ok(body.includes(needle), 'в сбросе корня потерян явный сброс: ' + needle);
  }
  assert.equal(body.includes('setAnchorsPolicyNote(null);'), false, 'политика периода осталась двумя путями');
});

/* ----- Статика: прямые сбросы не размножились ----- */

await test('0423: прямых setNodeEditor(null) не больше двух', () => {
  const count = countOf('setNodeEditor(null)');
  assert.ok(count <= 2, 'прямых setNodeEditor(null): ' + count);
  assert.ok(functionBody('clearNodeEditorState').includes('setNodeEditor(null);'), 'сброс редактора потерял setNodeEditor(null)');
});

await test('0423: прямых setAnchors(null) не больше двух', () => {
  const count = countOf('setAnchors(null)');
  assert.ok(count <= 2, 'прямых setAnchors(null): ' + count);
  assert.ok(functionBody('clearAnchorsState').includes('setAnchors(null);'), 'сброс якорей потерял setAnchors(null)');
});

await test('0423: exports.__requestJson объявлен', () => {
  assert.ok(source.includes('exports.__requestJson = requestJson;'), 'нет экспорта exports.__requestJson');
});

for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('CLIENT-RESET-HELPERS TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + (passed + failures.length));
process.exit(failures.length === 0 ? 0 : 1);
