/**
 * 0567: спека узла из prompt доходит до промпта активации.
 */
import assert from 'node:assert/strict';
import { promptWithRunId, withNodeKind } from '../lib/spawn.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const NODE = (extra = {}) => ({ id: 'coordinator', role: 'координатор', provider: 'opencode', model: 'deepseek-v4.1-flash', ...extra });
const graph = (node) => ({ nodes: [node] });
const planFor = (node) => withNodeKind({ ok: true, node: 'coordinator', role: 'координатор' }, graph(node));
const promptOf = (node) => promptWithRunId('задача', 'run-1', planFor(node))[0].text;

test('0567: prompt узла с DoD попадает в промпт активации', () => {
  const spec = 'Роль: координатор\nDefinition of Done: все задачи приняты';
  const text = promptOf(NODE({ prompt: spec }));
  assert.ok(text.includes('Роль: координатор'), text);
  assert.match(text, /Definition of Done/u);
  assert.ok(text.includes('все задачи приняты'));
});

test('0567: spec без prompt — совместимость', () => {
  const text = promptOf(NODE({ spec: 'Роль: координатор\nDefinition of Done: из spec' }));
  assert.match(text, /Definition of Done: из spec/u);
});

test('0567: без prompt и spec — база класса без выдуманного DoD', () => {
  const text = promptOf(NODE());
  assert.ok(text.includes('Спека (база класса):'), text);
  assert.equal(text.includes('Definition of Done'), false);
});

test('0567: prompt не подменяется spec', () => {
  const text = promptOf(NODE({ prompt: 'Роль: координатор\nDefinition of Done: из prompt', spec: 'старая спека' }));
  assert.match(text, /Definition of Done: из prompt/u);
  assert.equal(text.includes('старая спека'), false);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('NODE SPEC DELIVERED TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('NODE SPEC DELIVERED TEST OK: ' + passed + '/' + passed);
