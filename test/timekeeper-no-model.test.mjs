/**
 * 0561: таймкипер работает без модели — в редакторе и при сохранении.
 * 0665: условие стало общим для безмодельных видов — проверяются оба класса:
 * таймкипер и уборщик сессий (janitor); смысл прежней проверки сохранён.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8');

function loadBundle() {
  let registered = null;
  const window = { __ModuleLoader__: { load: (entry) => { registered = entry; } } };
  const require = (id) => {
    if (id === 'react') {
      return { createElement: () => null, Component: class Component { constructor(props) { this.props = props; this.state = {}; } setState() {} } };
    }
    throw new Error('unexpected require: ' + id);
  };
  new Function('window', source)(window);
  assert.ok(registered, 'bundle did not call window.__ModuleLoader__.load');
  return registered.factory(require);
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0561: isTimekeeperNode одна и та же функция', () => {
  assert.equal((source.match(/function isTimekeeperNode\(/gu) || []).length, 1, 'дубликат затёр бы 0356');
  assert.equal((source.match(/function isJanitorNode\(/gu) || []).length, 1, 'у janitor одна функция-проверка');
  assert.ok(source.includes('exports.__isTimekeeperNode = isTimekeeperNode;'));
  assert.ok(source.includes('exports.__isJanitorNode = isJanitorNode;'));
});

test('0561: isTimekeeperNode узнаёт тип и роль', () => {
  const module = loadBundle();
  const isTimekeeper = module.__isTimekeeperNode;
  assert.equal(typeof isTimekeeper, 'function');
  assert.equal(isTimekeeper({ type: 'timekeeper' }), true);
  assert.equal(isTimekeeper({ kind: 'timekeeper' }), true);
  assert.equal(isTimekeeper({ id: 'timekeeper' }), true);
  assert.equal(isTimekeeper({ role: 'тайм-менеджер' }), true);
  assert.equal(isTimekeeper({ role: 'тайм менеджер' }), true);
  assert.equal(isTimekeeper({ role: 'timekeeper' }), true);
  assert.equal(isTimekeeper({ role: 'timekeeper-backup' }), false);
  assert.equal(isTimekeeper({ role: 'исполнитель' }), false);
  assert.equal(isTimekeeper({ role: 'координатор' }), false);
  /* 0665: чужой безмодельный вид другой класс не перехватывает. */
  assert.equal(isTimekeeper({ type: 'janitor', role: 'уборщик сессий' }), false);
});

test('0665: isJanitorNode узнаёт тип, id и роль уборщика', () => {
  const module = loadBundle();
  const isJanitor = module.__isJanitorNode;
  assert.equal(typeof isJanitor, 'function');
  assert.equal(isJanitor({ type: 'janitor' }), true);
  assert.equal(isJanitor({ kind: 'janitor' }), true);
  assert.equal(isJanitor({ id: 'janitor' }), true);
  assert.equal(isJanitor({ role: 'уборщик' }), true);
  assert.equal(isJanitor({ role: 'уборщик сессий' }), true);
  assert.equal(isJanitor({ role: 'дворник' }), true);
  assert.equal(isJanitor({ role: 'janitor' }), true);
  assert.equal(isJanitor({ role: 'уборщик-backup' }), false);
  assert.equal(isJanitor({ role: 'таймкипер' }), false);
  assert.equal(isJanitor({ type: 'timekeeper', role: 'тайм-менеджер' }), false);
});

test('0561: в редакторе безмодельного узла подсказка вместо селектов', () => {
  assert.ok(source.includes('const noModel = isTimekeeperNode(nodeEditor) || isJanitorNode(nodeEditor);'));
  assert.ok(source.includes('exchange || noModel'));
  assert.ok(source.includes('без модели — таймкипер считает по монитору и времени, запускать нечего'),
    'прежняя подсказка таймкипера сохранена');
  assert.ok(source.includes('без модели — уборщик запускает готовый скрипт, модель ему не нужна'),
    'у janitor своя подсказка без требования маршрута');
});

test('0561/0665: сохранение безмодельного узла очищает маршрут', () => {
  assert.ok(source.includes('const noModel = isTimekeeperNode({ id: draft.id, type: draft.type, role }) || isJanitorNode({ id: draft.id, type: draft.type, role });'));
  assert.ok(source.includes('if (!exchange && !noModel) {'));
  assert.ok(source.includes('provider: exchange || noModel ? ""'));
  assert.ok(source.includes('model: exchange || noModel ? ""'));
  assert.ok(source.includes('family: exchange || noModel ? ""'));
});

test('0561: обычный исполнитель без модели не сохраняется', () => {
  const module = loadBundle();
  const choice = module.__nodeModelChoice({ providers: [{ id: 'opencode', models: [] }] }, '', '');
  assert.ok(choice.error, 'пустая пара — отказ');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('TIMEKEEPER NO MODEL TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('TIMEKEEPER NO MODEL TEST OK: ' + passed + '/' + passed);
