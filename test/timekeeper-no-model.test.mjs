/**
 * 0561: таймкипер работает без модели — в редакторе и при сохранении.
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
  assert.ok(source.includes('exports.__isTimekeeperNode = isTimekeeperNode;'));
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
});

test('0561: в редакторе таймкипера подсказка вместо селектов', () => {
  assert.ok(source.includes('const timekeeper = isTimekeeperNode(nodeEditor);'));
  assert.ok(source.includes('exchange || timekeeper'));
  assert.ok(source.includes('без модели — таймкипер считает по монитору и времени, запускать нечего'));
});

test('0561: сохранение таймкипера очищает маршрут', () => {
  assert.ok(source.includes('const timekeeper = isTimekeeperNode({ type: draft.type, role });'));
  assert.ok(source.includes('if (!exchange && !timekeeper) {'));
  assert.ok(source.includes('provider: exchange || timekeeper ? ""'));
  assert.ok(source.includes('model: exchange || timekeeper ? ""'));
  assert.ok(source.includes('family: exchange || timekeeper ? ""'));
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
