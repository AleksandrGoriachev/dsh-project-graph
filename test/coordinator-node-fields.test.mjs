/**
 * 0575 (0572-R1): набор полей узла координатора под замком.
 *
 * Сид COORDINATOR_SEED заморожен ровно {id, role, brief, prompt}, а
 * ensureCoordinator может добавить implicit, provider, model. Замок сверху:
 * лишнее поле обязано ломать тест — в том числе негативный кейс strayFields.
 */
import assert from 'node:assert/strict';
import { COORDINATOR_SEED, ensureCoordinator } from '../lib/graph.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

const ALLOWED = ['brief', 'id', 'implicit', 'model', 'prompt', 'provider', 'role'];
const SEED_KEYS = ['brief', 'id', 'prompt', 'role'];

function coordinatorOf(graph) {
  const node = graph.nodes.find((item) => item.id === 'coordinator');
  assert.ok(node, 'координатор не добавлен');
  return node;
}

/** Поля узла вне списка допустимых: [] — чисто, ['rogue'] — прилипло чужое. */
function strayFields(node) {
  return Object.keys(node).filter((key) => !ALLOWED.includes(key));
}

test('0575: пустые defaults — ровно четыре поля сида', () => {
  const node = coordinatorOf(ensureCoordinator({ nodes: [] }));
  assert.deepEqual(Object.keys(node).sort(), SEED_KEYS);
  assert.equal(node.id, 'coordinator');
  assert.equal(node.role, 'координатор');
  assert.ok(typeof node.brief === 'string' && node.brief.trim().length > 0, 'brief пуст');
  assert.ok(typeof node.prompt === 'string' && node.prompt.trim().length > 0, 'prompt пуст');
});

test('0575: provider и model добавляются ровно парой', () => {
  const node = coordinatorOf(ensureCoordinator({ nodes: [] }, { provider: 'p', model: 'm' }));
  assert.deepEqual(
    Object.keys(node).sort(),
    ['brief', 'id', 'model', 'prompt', 'provider', 'role'],
  );
  assert.equal(node.provider, 'p');
  assert.equal(node.model, 'm');
});

test('0575: implicit добавляется ровно один', () => {
  const node = coordinatorOf(ensureCoordinator({ nodes: [] }, { implicit: true }));
  assert.deepEqual(Object.keys(node).sort(), ['brief', 'id', 'implicit', 'prompt', 'role']);
  assert.equal(node.implicit, true);
});

test('0575: негативный кейс — прилипшее чужое поле ловится по имени', () => {
  const stray = { ...COORDINATOR_SEED, rogue: 1 };
  assert.deepEqual(strayFields(stray), ['rogue']);
});

test('0575: негативный контроль — легальный узел с implicit/provider/model чист', () => {
  const legit = { ...COORDINATOR_SEED, implicit: true, provider: 'p', model: 'm' };
  assert.deepEqual(strayFields(legit), []);
});

test('0575: ни одно допустимое имя не считается нарушением', () => {
  const node = coordinatorOf(ensureCoordinator({ nodes: [] }, { implicit: true, provider: 'p', model: 'm' }));
  for (const key of ALLOWED) assert.ok(node[key] !== undefined, 'в узле нет поля ' + key);
  assert.deepEqual(strayFields(node), []);
  for (const key of ALLOWED) {
    assert.deepEqual(strayFields({ [key]: 1 }), [], 'поле ' + key + ' ложно нарушение');
  }
});

test('0575: каждое имя вне списка считается нарушением', () => {
  for (const name of ['rogue', 'seed', 'route', 'promptText']) {
    assert.deepEqual(strayFields({ ...COORDINATOR_SEED, [name]: 1 }), [name], name + ' не поймано');
  }
});

test('0575: повторный ensureCoordinator не меняет набор ключей и не множит узел', () => {
  const once = ensureCoordinator({ nodes: [] }, { implicit: true });
  const twice = ensureCoordinator(once, { implicit: true });
  assert.deepEqual(Object.keys(coordinatorOf(twice)).sort(), Object.keys(coordinatorOf(once)).sort());
  assert.equal(twice.nodes.length, 1);
  assert.equal(twice.nodes.filter((node) => node.id === 'coordinator').length, 1);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('COORDINATOR NODE FIELDS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('COORDINATOR NODE FIELDS TEST OK: ' + passed + '/' + passed);
