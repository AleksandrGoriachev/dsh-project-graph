/**
 * 0572: публичный стартовый граф несёт ту же спеку координатора.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { COORDINATOR_SPEC } from '../lib/graph.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const file = path.join(here, '..', 'tools', 'public-structure.json');
const data = JSON.parse(fs.readFileSync(file, 'utf8'));
const coordinator = data.nodes.find((item) => item.id === 'coordinator');
const worker = data.nodes.find((item) => item.id === 'worker');

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0572: публичный координатор несёт спеку', () => {
  assert.ok(coordinator, 'в public-structure.json нет координатора');
  assert.match(coordinator.prompt, /Definition of Done/u);
  assert.match(coordinator.prompt, /Долг обмена — это обязательство/u);
  assert.match(coordinator.prompt, /\[факт\] \/ \[вывод\] \/ \[догадка\]/u);
});

test('0572: текст совпадает с COORDINATOR_SPEC', () => {
  assert.equal(coordinator.prompt, COORDINATOR_SPEC);
});

test('0572: спека worker не изменилась', () => {
  assert.ok(worker);
  assert.match(worker.prompt, /исполнитель/u);
  assert.notEqual(worker.prompt, COORDINATOR_SPEC);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('COORDINATOR SPEC PUBLIC TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('COORDINATOR SPEC PUBLIC TEST OK: ' + passed + '/' + passed);
