#!/usr/bin/env node
/**
 * 0420: оболочка диалога — одна фабрика modalShell вместо девяти копий.
 *
 * Фабрика проверяется ИСПОЛНЕНИЕМ, а не чтением исходника: бандл грузится через
 * подставной __ModuleLoader__, заглушка React запоминает type/props/children, и
 * дальше вызывается сам __modalShell. Так видно, что роль и aria-modal на месте,
 * что aria-label берётся из ariaLabel, что header важнее title и что порядок
 * детей — голова, тело, футер.
 *
 * Статические проверки держат инвариант задания: в lib/client.js осталась одна
 * копия role: "dialog" и одна "aria-modal": "true" (обе внутри фабрики), а
 * exports.__… из списка пункта 4 контракта больше нет, кроме двух снятых
 * запретов: nodeMonitorBody убран с 0428 (панель держит его для проверки дней
 * недели), isTimekeeperNode — с 0670 (0561 требует экспорт для проверки
 * правила «узел без модели»).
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

function shell() {
  const module = loadBundle();
  assert.equal(typeof module.__modalShell, 'function', 'оболочка диалога не экспортирована как __modalShell');
  return module.__modalShell;
}

const DIALOG = shell();

test('0420: фабрика возвращает узел-диалог с role и aria-modal', () => {
  const node = DIALOG({ body: 'тело' });
  assert.equal(node.type, 'div');
  assert.equal(node.props.role, 'dialog');
  assert.equal(node.props['aria-modal'], 'true');
});

test('0420: aria-label берётся из ariaLabel, без него не выдумывается', () => {
  const named = DIALOG({ ariaLabel: 'Окно блока валидатора структуры', body: 'тело' });
  assert.equal(named.props['aria-label'], 'Окно блока валидатора структуры');
  const anon = DIALOG({ body: 'тело' });
  assert.equal(Object.prototype.hasOwnProperty.call(anon.props, 'aria-label'), false,
    'без ariaLabel атрибута нет: подпись не выдумывается');
});

test('0420: базовый стиль модального окна, поверх — ширина и options.style', () => {
  const base = DIALOG({ body: 'тело' });
  assert.equal(base.props.style.width, 'min(640px, calc(100vw - 32px))', 'ширина окна по базовому S.modal');
  const wide = DIALOG({ body: 'тело', width: 'min(1040px, calc(100vw - 24px))' });
  assert.equal(wide.props.style.width, 'min(1040px, calc(100vw - 24px))', 'вычисляемая ширина переносится как есть');
  const tall = DIALOG({ body: 'тело', style: { maxHeight: '100%' } });
  assert.equal(tall.props.style.maxHeight, '100%');
  assert.equal(tall.props.style.width, 'min(640px, calc(100vw - 32px))', 'style не стирает базовый стиль');
});

test('0420: attrs (data-* и обработчики) доходят до узла, role остаётся dialog', () => {
  const onClick = () => {};
  const node = DIALOG({ body: 'тело', attrs: { 'data-settings-window': 'folder', onClick } });
  assert.equal(node.props['data-settings-window'], 'folder');
  assert.equal(node.props.onClick, onClick, 'обработчик передаётся дословно');
  assert.equal(node.props.role, 'dialog');
});

test('0420: title даёт заголовок в голове диалога', () => {
  const node = DIALOG({ title: 'Валидатор структуры', body: 'тело' });
  const head = node.children.filter(Boolean)[0];
  assert.equal(head.type, 'div');
  const title = head.children.filter(Boolean)[0];
  assert.equal(title.type, 'span');
  assert.deepEqual(title.children, ['Валидатор структуры']);
});

test('0420: header важнее title и передаётся готовым узлом', () => {
  const header = { type: 'div', props: { 'data-settings-tabs': 'custom' }, children: [] };
  const node = DIALOG({ title: 'не должно появиться', header, body: 'тело' });
  const kids = node.children.filter(Boolean);
  assert.equal(kids[0], header, 'сложная голова идёт как есть, без унификации');
  assert.equal(kids.length, 2, 'title не добавляется, когда голова задана');
});

test('0420: порядок детей — голова, тело, футер', () => {
  const header = { type: 'div', props: {}, children: ['голова'] };
  const body = { type: 'div', props: {}, children: ['тело'] };
  const footer = { type: 'div', props: {}, children: ['футер'] };
  const kids = DIALOG({ header, body, footer }).children.filter(Boolean);
  assert.deepEqual(kids, [header, body, footer], 'футер после тела, голова до тела');
  const minimal = DIALOG({ body }).children.filter(Boolean);
  assert.deepEqual(minimal, [body], 'без головы и футера остаётся тело');
});

test('0420: в фабрике нет состояния — только разметка', () => {
  const start = source.indexOf('function modalShell(');
  assert.ok(start > 0, 'фабрика объявлена в файле');
  const end = source.indexOf('\n    }', start);
  const factory = source.slice(start, end);
  for (const marker of ['useState', 'useEffect', 'setState', 'fetch(']) {
    assert.equal(factory.includes(marker), false, 'фабрика ничего не вычисляет и не хранит: ' + marker);
  }
});

/* --- статические проверки пункта 5 контракта --- */

test('0420: строка role: "dialog" встречается в lib/client.js ровно один раз', () => {
  const count = (source.match(/role: "dialog"/gu) || []).length;
  assert.equal(count, 1, 'оболочка диалога больше не копируется: найдено ' + count);
});

test('0420: атрибут aria-modal встречается ровно один раз', () => {
  const count = (source.match(/"aria-modal": "true"/gu) || []).length;
  assert.equal(count, 1, 'модальность задаётся только в фабрике: найдено ' + count);
});

test('0420: ни одного exports.__… из списка пункта 4 контракта', () => {
  /*
   * 0670: isTimekeeperNode снят со списка запретов 0420 — с 0561 экспорт
   * обязателен: им timekeeper-no-model проверяет правило «узел без модели».
   * Остальные имена списка не тронуты.
   */
  const names = [
    'bindingView', 'nodeMonitorDraft', 'nodeModelView',
    'builderNodeRoute', 'reopenFolderEditor', 'workspaceName', 'registryEntry', 'similarWorkspaces',
    'anchorsBadgeLayout', 'linkKinds', 'linkEdge', 'linkDuplicate', 'linkListRows',
    'settingsFooterStyle', 'validatorAnchor', 'unreadResolveActions',
  ];
  for (const name of names) {
    assert.equal(source.includes('exports.__' + name), false, 'остался exports.__' + name);
  }
  assert.ok(source.includes('exports.__modalShell = modalShell;'), 'сама фабрика экспортирована для проверки');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('CLIENT MODAL SHELL TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
