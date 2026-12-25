#!/usr/bin/env node
/**
 * 0421: кнопка — одна фабрика uiButton с тонами вместо копий разметки.
 *
 * Фабрика проверяется ИСПОЛНЕНИЕМ, а не чтением исходника: бандл грузится через
 * подставной __ModuleLoader__, заглушка React запоминает type/props/children, и
 * дальше вызывается сам __uiButton. Так видно, что тон выбирает канонический
 * стиль S, что onClick/disabled/title/aria-label/data-* доходят дословно, что
 * children важнее label и что без содержимого кнопка не создаётся.
 *
 * Статические проверки держат инвариант задания: в lib/client.js осталось не
 * больше 102 вызовов h("button" (было 114; потолок поднят заданием 0670 с 100,
 * потому что 0662 добавил четыре окна подтверждения — две кнопки в общей
 * разметке) и не меньше 20 вызовов uiButton(.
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
const BUTTON = module.__uiButton;
assert.equal(typeof BUTTON, 'function', 'кнопка не экспортирована как __uiButton');

const DANGER = 'var(--dsw-alias-state-error-primary, #ec1313)';
const LINK = 'var(--dsw-alias-link, #4176e6)';
const BORDER1 = 'var(--dsw-alias-border-l1, rgba(127,127,127,0.24))';
const BG2 = 'var(--dsw-alias-bg-layer-2, rgba(127,127,127,0.10))';

test('0421: фабрика возвращает кнопку с type=button', () => {
  const node = BUTTON({ label: 'Сохранить' });
  assert.equal(node.type, 'button');
  assert.equal(node.props.type, 'button', 'type всегда button');
  assert.equal(node.props.style.padding, '3px 10px', 'тон по умолчанию — обычная кнопка');
});

test('0421: тон default даёт канонический S.button', () => {
  const node = BUTTON({ label: 'Отмена' });
  assert.equal(node.props.style.padding, '3px 10px');
  assert.equal(node.props.style.border, '1px solid ' + BORDER1);
  assert.equal(node.props.style.background, 'var(--dsw-alias-bg-layer-1, rgba(127,127,127,0.06))');
});

test('0421: тон active даёт канонический S.buttonActive', () => {
  const node = BUTTON({ tone: 'active', label: 'Вкладка' });
  assert.equal(node.props.style.padding, '3px 10px');
  assert.equal(node.props.style.border, '1px solid ' + LINK);
  assert.ok(String(node.props.style.background).includes(BG2.slice(0, 28)) || node.props.style.background === BG2,
    'активная кнопка стоит на втором слое фона');
});

test('0421: тон primary даёт канонический S.buttonPrimary', () => {
  const node = BUTTON({ tone: 'primary', label: 'Сохранить' });
  assert.equal(node.props.style.padding, '5px 14px');
  assert.equal(node.props.style.background, LINK);
  assert.equal(node.props.style.color, '#fff');
  assert.equal(node.props.style.fontWeight, 600);
});

test('0421: тон danger — обычная кнопка в опасном цвете', () => {
  const node = BUTTON({ tone: 'danger', label: 'Удалить' });
  assert.equal(node.props.style.padding, '3px 10px', 'размеры — как у обычной кнопки');
  assert.equal(node.props.style.color, DANGER);
  assert.equal(node.props.style.borderColor, DANGER);
});

test('0421: onClick, disabled, title и aria-label доходят дословно', () => {
  const onClick = () => {};
  const node = BUTTON({ label: 'Запустить', onClick, disabled: true, title: 'запуск', ariaLabel: 'запустить задание' });
  assert.equal(node.props.onClick, onClick);
  assert.equal(node.props.disabled, true);
  assert.equal(node.props.title, 'запуск');
  assert.equal(node.props['aria-label'], 'запустить задание');
});

test('0421: attrs (data-*, autoFocus) доходят до элемента', () => {
  const node = BUTTON({ label: 'Удалить', attrs: { 'data-monitor-remove': '2', autoFocus: true } });
  assert.equal(node.props['data-monitor-remove'], '2');
  assert.equal(node.props.autoFocus, true);
});

test('0421: label становится содержимым кнопки', () => {
  const node = BUTTON({ label: 'Проверить снова' });
  assert.deepEqual(node.children, ['Проверить снова']);
});

test('0421: children важнее label и передаётся узлом', () => {
  const child = { type: 'span', props: {}, children: ['сложная подпись'] };
  const node = BUTTON({ label: 'не должно появиться', children: child });
  assert.equal(node.children.length, 1);
  assert.equal(node.children[0], child, 'children идёт как есть');
});

test('0421: без label и children кнопка не создаётся', () => {
  assert.equal(BUTTON({}), null);
  assert.equal(BUTTON({ tone: 'primary', title: 'нет подписи' }), null);
});

test('0421: options.style добавляет ключи, не стирая канонический стиль', () => {
  const node = BUTTON({ label: 'Слева', style: { width: '100%' } });
  assert.equal(node.props.style.width, '100%');
  assert.equal(node.props.style.padding, '3px 10px', 'канонический стиль остаётся');
});

/* --- статические проверки пункта 4 контракта --- */

test('0421: вызовов h("button" не больше 102', () => {
  const count = (source.match(/h\("button"/gu) || []).length;
  /* 0670: 0662 добавил четыре окна подтверждения (две кнопки общей разметки),
     копий стало 102; потолок поднят ровно до факта, а не «с запасом». */
  assert.ok(count <= 102, 'копий разметки слишком много: ' + count);
});

test('0421: вызовов uiButton( не меньше 20', () => {
  const count = (source.match(/uiButton\(/gu) || []).length;
  assert.ok(count >= 20, 'фабрика почти не используется: ' + count);
});

test('0421: фабрика экспортирована для проверки', () => {
  assert.ok(source.includes('exports.__uiButton = uiButton;'), 'нет exports.__uiButton');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('CLIENT BUTTON TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
