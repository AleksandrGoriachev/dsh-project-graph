/**
 * 0554: временные корни без runsDir не пишут в боевой склад.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { storeDir, storeName } from '../lib/store.js';

const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const realStore = path.join(os.homedir(), '.dsh', 'project-graph', storeName('/opt/pg-project'));
let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0554: временный корень изолирован от боевого склада', () => {
  const root = temp('pg-0554-a-');
  const runtime = createGraphRuntime({ roots: [root] });
  assert.ok(runtime.runsDir, 'runsDir выставлен');
  assert.ok(path.resolve(runtime.runsDir).startsWith(path.resolve(os.tmpdir())));
  assert.ok(path.resolve(runtime.runsDir).startsWith(path.resolve(os.tmpdir())));
  assert.notEqual(path.resolve(runtime.runsDir), path.resolve(realStore));
});

test('0554: обычный корень идёт боевым путём', () => {
  const runtime = createGraphRuntime({ roots: ['/opt/pg-project'] });
  assert.equal(runtime.runsDir, null);
});

test('0554: явный runsDir главнее изоляции', () => {
  const root = temp('pg-0554-b-');
  const custom = temp('pg-0554-runs-');
  const runtime = createGraphRuntime({ roots: [root], runsDir: custom });
  assert.equal(runtime.runsDir, path.resolve(custom));
  assert.equal(path.resolve(runtime.runsDir), path.resolve(custom));
});

test('0554: два временных корня — два изолированных склада', () => {
  const first = createGraphRuntime({ roots: [temp('pg-0554-c-')] });
  const second = createGraphRuntime({ roots: [temp('pg-0554-d-')] });
  assert.notEqual(path.resolve(first.runsDir), path.resolve(second.runsDir));
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('CHECKS STORE ISOLATION TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('CHECKS STORE ISOLATION TEST OK: ' + passed + '/' + passed);
