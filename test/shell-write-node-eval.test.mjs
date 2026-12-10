/**
 * 0480: node -e/-p/--eval с child_process/eval/Function в чувствительном cwd.
 *
 * M1–M6: порождение процессов и вычисление кода — deny (product/structure).
 * Чистое чтение остаётся allow; вне чувствительного cwd child_process — deny;
 * запись в контракт принятого задания — deny с рецептом «новым заданием».
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateShellWrite } from '../lib/shell-write.js';
import { isProductPath, matchesGlob, readActiveTasks } from '../lib/structure-policy.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

const created = [];
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

function project() {
  const root = tempDir('pg-0480-');
  for (const dir of ['lib', 'structure', 'test', 'docs/tasks/9101']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'app.js'), '// app\n');
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), '{"nodes":[]}\n');
  fs.writeFileSync(path.join(root, 'docs/tasks/9101/task.md'), '# accepted\n');
  fs.writeFileSync(path.join(root, 'docs/tasks/9101/criteria.json'), '{}\n');
  fs.writeFileSync(path.join(root, 'docs/tasks/9101/acceptance.json'), '{"verdict":"ok"}\n');
  return root;
}

function decide(command, root) {
  return evaluateShellWrite({ command, cwd: root, root, activeTasks: readActiveTasks(root), isProductPath, matchesGlob });
}

function assertDeny(decision, cls, label) {
  assert.equal(decision.kind, 'deny', label + ': ожидался deny, ' + JSON.stringify(decision));
  if (cls) assert.equal(decision.pathClass, cls, label + ': класс ' + decision.pathClass + ' вместо ' + cls);
  assert.ok(String(decision.reason).trim().length > 0, label + ': причина пуста');
}

await test('0480: M1–M6 — child_process/spawn/eval в чувствительном cwd — deny', () => {
  const root = project();
  assertDeny(decide('cd lib && node -e "require(\'child_process\').execSync(\'rm app.js\')"', root), 'product', 'M1');
  assertDeny(decide('cd lib && node -e "require(\'child_process\').execSync(\'sed -i s/a/b/ app.js\')"', root), 'product', 'M2');
  assertDeny(decide('cd lib && node -p "require(\'child_process\').spawnSync(\'rm\',[\'app.js\'])"', root), 'product', 'M3');
  assertDeny(decide('cd lib && node -e "require(\'child_process\').execSync(\'cp /tmp/s app.js\')"', root), 'product', 'M4');
  assertDeny(decide('cd structure && node -e "require(\'child_process\').execSync(\'rm graph.json\')"', root), 'structure', 'M5');
  assertDeny(decide('cd lib && node -e "require(\'child_process\')"', root), 'product', 'M6');
  for (const code of [
    'cd lib && node -e "eval(\'1\')"',
    'cd lib && node -e "new Function(\'return 1\')"',
    'cd lib && node -e "require(\'fs\').unlinkSync(\'app.js\')"',
  ]) assertDeny(decide(code, root), 'product', code);
});

await test('0480: динамическая сборка имени в чувствительном cwd — deny', () => {
  const root = project();
  assertDeny(decide('cd lib && node -e "\'child\'+\'_process\'"', root), 'product', 'child_process concat');
  assertDeny(decide('cd lib && node -e "globalThis[\'requ\'+\'ire\'](\'fs\')"', root), 'product', 'globalThis computed');
});

await test('0480: чистое чтение в продукте — allow', () => {
  const root = project();
  for (const command of [
    'cd lib && node -e "console.log(1)"',
    'cd lib && node -e "const x = 1; console.log(x)"',
    'node test/shell-write-gate.test.mjs',
    'node --test test/unit.mjs',
  ]) assert.equal(decide(command, root).kind, 'allow', 'чтение отклонено: ' + command);
});

await test('0480: вне чувствительного cwd child_process — deny, console.log — allow', () => {
  const root = project();
  assertDeny(decide('node -e "require(\'child_process\').execSync(\'rm app.js\')"', root), null, 'outside spawn');
  assert.equal(decide('node -e "console.log(1)"', root).kind, 'allow', 'console.log вне cwd отклонён');
});

await test('0480: FD5 — контракт принятого задания заморожен, рецепт назван', () => {
  const root = project();
  const decision = decide('echo x > docs/tasks/9101/task.md', root);
  assert.equal(decision.kind, 'deny');
  assert.equal(decision.pathClass, 'task-artifact');
  assert.match(decision.reason, /[Кк]онтракт принятого задания заморожен/u);
  assert.match(decision.reason, /новым заданием/u);
  assertDeny(decide('echo x > docs/tasks/9101/criteria.json', root), 'task-artifact', 'criteria locked');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('ИТОГ: ' + passed + '/' + (passed + failures.length) + ' проверок, провалов ' + failures.length);
  process.exit(1);
}
console.log('ИТОГ: ' + passed + '/' + passed + ' проверок пройдено');
