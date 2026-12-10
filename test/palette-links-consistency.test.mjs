/**
 * 0568: каждая агентская карточка даёт исправную структуру в свежей панели.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateStructure } from '../lib/structure-validator.js';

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
  return registered.factory(require);
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const module = loadBundle();
const LIB = module.__NODE_LIBRARY;
const COORD = { id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'deepseek-v4.1-flash' };
const NODE = (item) => ({ id: item.type, role: item.role, prompt: item.prompt, provider: 'opencode', model: 'deepseek-v4.1-flash' });
const card = (item, extra = {}) => ({ nodes: [COORD, { ...NODE(item), ...extra }], edges: module.__libraryEdges(item.type, item.type, true) });
const errors = (result) => result.findings.filter((item) => item.severity === 'error').map((item) => item.code + ':' + item.node);

test('0568: в свежей структуре нет error ни у одной агентской карточки', () => {
  for (const item of LIB.filter((row) => row.role && row.type !== 'folder')) {
    const result = validateStructure(card(item), {});
    assert.deepEqual(errors(result), [], item.type + ': ' + JSON.stringify(result.findings));
  }
});

test('0568: с координатором и судьёй нет error', () => {
  const judge = LIB.find((item) => item.type === 'judge');
  for (const item of LIB.filter((row) => row.role && row.type !== 'folder' && row.type !== 'judge')) {
    const result = validateStructure({
      nodes: [COORD, NODE(item), NODE(judge)],
      edges: [...module.__libraryEdges(item.type, item.type, true, 'judge'),
        ...module.__libraryEdges('judge', 'judge', true)],
    }, {});
    assert.deepEqual(errors(result), [], item.type + ': ' + JSON.stringify(result.findings));
  }
});

test('0568: при существующем судье отчёт только координатору — self-accept error', () => {
  const result = validateStructure({
    nodes: [COORD, { id: 'worker-1', role: 'исполнитель', provider: 'opencode', model: 'm' },
      { id: 'judge-2', role: 'приёмщик', provider: 'opencode', model: 'm' }],
    edges: [{ from: 'coordinator', to: 'worker-1', kind: 'delegate' },
      { from: 'worker-1', to: 'coordinator', kind: 'report' }],
  }, {});
  assert.equal(result.findings.some((item) => item.code === 'self-accept' && item.severity === 'error'), true, JSON.stringify(result.findings));
});

test('0568: у агентских карточек есть спека с Definition of Done', () => {
  for (const item of LIB.filter((row) => row.role && row.type !== 'folder')) {
    assert.match(String(item.prompt || ''), /Definition of Done/u, item.type);
  }
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('PALETTE LINKS CONSISTENCY ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('PALETTE LINKS CONSISTENCY OK: ' + passed + '/' + passed);
