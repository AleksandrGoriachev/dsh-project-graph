/**
 * 0499: ровно пять инструментов проекта.
 *
 * Регистрация проверяется через apply на заглушке контекста, как в spawn.test.
 * Шестой инструмент — падение: тест обязан замечать расширение без правки.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply } from '../lib/index.js';
import { BRANCH_TOOL_NAME } from '../lib/branch.js';
import { FINALIZE_TOOL_NAME } from '../lib/finalize.js';
import { RUN_TOOL_NAME, SPAWN_TOOL_NAME } from '../lib/spawn.js';
import { WAIT_TOOL_NAME } from '../lib/spawn/ChildWait.js';

const EXPECTED = [BRANCH_TOOL_NAME, RUN_TOOL_NAME, SPAWN_TOOL_NAME, WAIT_TOOL_NAME, FINALIZE_TOOL_NAME].sort();
let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

const project = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0499-project-'));
fs.mkdirSync(path.join(project, 'structure'), { recursive: true });
fs.writeFileSync(path.join(project, 'structure', 'graph.json'), JSON.stringify({
  version: 1,
  nodes: [{ id: 'worker', role: 'исполнитель', provider: 'probe', model: 'probe-1' }],
  edges: [],
}, null, 2));

function makeSubagents() {
  return {
    getProvider(name) { return { name, capabilities: { agentOptions: true } }; },
    resolveMaxDepth(configured) { return configured === undefined ? 1 : configured; },
    async startActivation() { return { childId: 'child-1' }; },
  };
}

function applyContext() {
  const registered = [];
  const disposers = [];
  const ctx = {
    inject(names, callback) { if (names.every((name) => name in ctx)) callback(ctx); },
    tools: { register(definition) { registered.push(definition); return () => {}; } },
    subagents: makeSubagents(),
    webServer: { register() { return () => {}; } },
    effect(fn) {
      const disposer = fn();
      if (typeof disposer === 'function') disposers.push(disposer);
      return disposer;
    },
    logger: { warn() {} },
  };
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0499-store-'));
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    apply(ctx, { roots: [project], schedule: false, exchangeWatch: false });
  } finally {
    for (const dispose of disposers.reverse()) {
      try { dispose(); } catch { /* фон не судит тест */ }
    }
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
  return registered;
}

function assertFive(registered) {
  assert.equal(registered.length, 5, 'инструментов должно быть пять');
  assert.deepEqual(registered.map((item) => item.name).sort(), EXPECTED);
}

await test('0499: apply регистрирует ровно пять инструментов', () => {
  const registered = applyContext();
  assertFive(registered);
});

await test('0499: шестой инструмент — падение', () => {
  const registered = applyContext();
  assertFive(registered);
  assert.throws(() => assertFive([...registered, { name: 'project_graph_sixth' }]), /пять/u);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('TOOL REGISTRATION TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('TOOL REGISTRATION TEST OK: ' + passed + '/' + passed);
