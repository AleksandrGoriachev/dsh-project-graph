/**
 * 0587: поверхности палитры узлов берут цвет из переменных темы DSH, а не из
 * литералов #efeff3/#fff. Бандл грузится тем же загрузчиком, что test/client.test.mjs.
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

function colors() {
  const module = loadBundle();
  assert.equal(typeof module.__paletteSurfaceColors, 'function', 'нет экспорта __paletteSurfaceColors');
  return module.__paletteSurfaceColors();
}

test('палитра отдаёт три поверхности', () => {
  const c = colors();
  assert.deepEqual(Object.keys(c).sort(), ['card', 'plus', 'spine']);
  for (const key of ['card', 'plus', 'spine']) assert.equal(typeof c[key], 'string');
});

test('все три поверхности читают переменные темы var(--dsw-', () => {
  const c = colors();
  for (const key of ['card', 'plus', 'spine']) {
    assert.ok(c[key].startsWith('var(--dsw-'), key + ' не следует теме: ' + c[key]);
  }
});

test('ни одно значение не равно литералу #efeff3/#fff', () => {
  const c = colors();
  for (const key of ['card', 'plus', 'spine']) {
    assert.notEqual(c[key], '#efeff3', key + ' остался литералом #efeff3');
    assert.notEqual(c[key], '#fff', key + ' остался литералом #fff');
  }
});

test('card и spine — одна поверхность, plus другая', () => {
  const c = colors();
  assert.equal(c.card, c.spine, 'карточка и корешок должны быть одной поверхностью');
  assert.notEqual(c.plus, c.card, 'кружок «+» должен отличаться от карточки');
});

test('в lib/client.js нет background: "#efeff3"', () => {
  const lines = source.split(/\r?\n/);
  const hit = lines.findIndex((line) => line.includes('background: "#efeff3"'));
  if (hit >= 0) assert.fail('литерал вернулся: lib/client.js:' + (hit + 1) + ' — ' + lines[hit].trim());
});

if (failures.length) {
  for (const failure of failures) {
    console.error('FAILED: ' + failure.name);
    console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
  }
  console.error('PALETTE THEME FAILED: ' + passed + '/' + (passed + failures.length));
  process.exit(1);
}
console.log('PALETTE THEME OK: ' + passed + '/' + passed);
