/**
 * 0554: временные корни без runsDir не пишут в боевой склад.
 * 0757: непустой PG_RUNS_DIR главнее автоизоляции, явный runsDir — главнее
 * всего. Старые случаи 0554 проверяются при пустой переменной: раннер
 * наборов выставляет PG_RUNS_DIR каждому набору, и она не должна решать их исход.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { storeName } from '../lib/store.js';
import { storeDir } from '../lib/runs.js';

const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const realStore = path.join(os.homedir(), '.dsh', 'project-graph', storeName('/opt/pg-project'));
let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

/** 0757: подменить/убрать PG_RUNS_DIR на время проверки и вернуть окружение. */
function withRunsDirEnv(value, body) {
  const previous = process.env.PG_RUNS_DIR;
  if (value === undefined) delete process.env.PG_RUNS_DIR;
  else process.env.PG_RUNS_DIR = value;
  try {
    return body();
  } finally {
    if (previous === undefined) delete process.env.PG_RUNS_DIR;
    else process.env.PG_RUNS_DIR = previous;
  }
}

test('0554: временный корень изолирован от боевого склада', () => withRunsDirEnv(undefined, () => {
  const root = temp('pg-0554-a-');
  const runtime = createGraphRuntime({ roots: [root] });
  assert.ok(runtime.runsDir, 'runsDir выставлен');
  assert.ok(path.resolve(runtime.runsDir).startsWith(path.resolve(os.tmpdir())));
  assert.ok(path.resolve(runtime.runsDir).startsWith(path.resolve(os.tmpdir())));
  assert.notEqual(path.resolve(runtime.runsDir), path.resolve(realStore));
}));

test('0554: обычный корень идёт боевым путём', () => withRunsDirEnv(undefined, () => {
  const runtime = createGraphRuntime({ roots: ['/opt/pg-project'] });
  assert.equal(runtime.runsDir, null);
}));

test('0554: явный runsDir главнее изоляции', () => withRunsDirEnv(undefined, () => {
  const root = temp('pg-0554-b-');
  const custom = temp('pg-0554-runs-');
  const runtime = createGraphRuntime({ roots: [root], runsDir: custom });
  assert.equal(runtime.runsDir, path.resolve(custom));
  assert.equal(path.resolve(runtime.runsDir), path.resolve(custom));
}));

test('0554: два временных корня — два изолированных склада', () => withRunsDirEnv(undefined, () => {
  const first = createGraphRuntime({ roots: [temp('pg-0554-c-')] });
  const second = createGraphRuntime({ roots: [temp('pg-0554-d-')] });
  assert.notEqual(path.resolve(first.runsDir), path.resolve(second.runsDir));
}));

test('0757: PG_RUNS_DIR главнее автоизоляции временного корня', () => {
  const root = temp('pg-0554-env-');
  const runs = temp('pg-0554-env-runs-');
  withRunsDirEnv(runs, () => {
    const runtime = createGraphRuntime({ roots: [root] });
    const effective = storeDir(runtime);
    assert.equal(effective, runs, 'storeDir(runtime) — переданный PG_RUNS_DIR');
    assert.notEqual(path.resolve(effective), path.resolve(root, 'pg-runs-isolated'),
      'автоизоляция не перекрывает переменную');
    assert.notEqual(path.resolve(effective), path.resolve(realStore), 'боевой склад не используется');
    /* Явный config.runsDir по-прежнему главнее переменной окружения. */
    const explicit = path.resolve(temp('pg-0554-env-explicit-'));
    const explicitRuntime = createGraphRuntime({ roots: [root], runsDir: explicit });
    assert.equal(storeDir(explicitRuntime), explicit, 'явный runsDir главнее PG_RUNS_DIR');
  });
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
