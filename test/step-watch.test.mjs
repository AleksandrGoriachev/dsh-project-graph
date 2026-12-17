/**
 * 0478: теневой детектор записи по факту.
 *
 * Снимок (два git-вызова) и дельта, классификация путей, журнал
 * docs/.tmp/step-watch.jsonl, ротация, отсутствие исключений при сломанном git
 * и доказательство shadow: решение политики остаётся allow.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  STEP_WATCH_MAX_ROWS, appendJournal, classifyTreePath, diffSnapshots, readJournal,
  resetStepWatchState, snapshotTree, stepWatchPre,
} from '../lib/step-watch.js';
import { handlePreExecute, resetStructurePolicyState } from '../lib/structure-policy.js';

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

function git(repo, args) {
  return spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
}

function repo() {
  const root = tempDir('pg-0478-');
  git(root, ['init', '-q']);
  git(root, ['config', 'user.email', 'fixture@example.test']);
  git(root, ['config', 'user.name', 'fixture']);
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'app.js'), '// app\n');
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), '{"nodes":[]}\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'base']);
  return root;
}

/* ------------------------------------------------------------------ */

await test('0478: снимок детерминирован и меняется после правки', () => {
  const root = repo();
  const first = snapshotTree(root);
  const second = snapshotTree(root);
  assert.equal(first.hash, second.hash, 'одинаковое дерево — одинаковый хеш');
  assert.ok(Array.isArray(first.entries));
  fs.writeFileSync(path.join(root, 'lib', 'app.js'), '// changed\n');
  const changed = snapshotTree(root);
  assert.notEqual(changed.hash, first.hash, 'правка изменила хеш');
  const delta = diffSnapshots(first, changed);
  assert.ok(delta.some((item) => item.path === 'lib/app.js' && item.class === 'product'), 'дельта не нашла product');

  /* R1: новый каталог и правка файла внутри него — не одна строка `?? dir/`. */
  fs.mkdirSync(path.join(root, 'lib', 'brandnew'), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'brandnew', 'new.js'), '// one\n');
  const created = snapshotTree(root);
  assert.ok(created.entries.some((entry) => entry.path === 'lib/brandnew/new.js'), '-uall не раскрыл новый каталог');
  fs.writeFileSync(path.join(root, 'lib', 'brandnew', 'new.js'), '// two\n');
  const inside = diffSnapshots(created, snapshotTree(root));
  assert.ok(inside.some((item) => item.path === 'lib/brandnew/new.js' && item.class === 'product'),
    'правка внутри нового каталога не видна дельте: ' + JSON.stringify(inside));
});

await test('0478: классификация путей', () => {
  assert.equal(classifyTreePath('lib/a.js'), 'product');
  assert.equal(classifyTreePath('test/a.test.mjs'), 'product');
  assert.equal(classifyTreePath('tools/x.mjs'), 'product');
  assert.equal(classifyTreePath('checks/x.mjs'), 'product');
  assert.equal(classifyTreePath('spec/x.json'), 'product');
  assert.equal(classifyTreePath('presets/x.json'), 'product');
  assert.equal(classifyTreePath('structure/graph.json'), 'structure');
  assert.equal(classifyTreePath('docs/tasks/0478/task.md'), 'service');
  assert.equal(classifyTreePath('docs/.tmp/step-watch.jsonl'), 'service');
  assert.equal(classifyTreePath('docs/workflow/workflow.config.json'), 'service');
  assert.equal(classifyTreePath('node_modules/x/index.js'), 'service');
  assert.equal(classifyTreePath('README.md'), 'other');
  const outside = path.join(path.dirname('/tmp'), 'outside-root-file');
  assert.equal(classifyTreePath(outside, '/tmp/some-root'), 'outside');
});

await test('0478: неразобранная продуктовая запись попадает в журнал', () => {
  resetStepWatchState();
  const root = repo();
  stepWatchPre({ root, command: 'echo base' });
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'new.js'), '// new\n');
  const step = stepWatchPre({ root, command: 'echo next' });
  assert.ok(step.logged, 'запись не попала в журнал');
  const rows = readJournal(root);
  const last = rows[rows.length - 1];
  assert.equal(last.command, 'echo base', 'журнал не называет предыдущую команду');
  assert.deepEqual(last.unexpectedPaths, ['lib/new.js']);
  assert.equal(last.classes['lib/new.js'], 'product');
  assert.equal(last.attribution, 'previous-command', 'авторство не названо подозрением');
  assert.equal(last.suspected, true, 'непокрытый путь должен быть suspected:true');
});

await test('0478: разобранная запись не попадает, служебные пути не шумят', () => {
  resetStepWatchState();
  const root = repo();
  stepWatchPre({ root, command: 'echo x > lib/app.js' });
  fs.writeFileSync(path.join(root, 'lib', 'app.js'), '// expected\n');
  const expected = stepWatchPre({ root, command: 'echo next' });
  assert.deepEqual(expected.unexpected, [], 'разобранная запись ошибочно в журнале');
  assert.equal(readJournal(root).length, 0, 'журнал не должен появиться');

  resetStepWatchState();
  stepWatchPre({ root, command: 'echo base' });
  fs.mkdirSync(path.join(root, 'docs/tasks/0478'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/tasks/0478/task.md'), '# task\n');
  fs.mkdirSync(path.join(root, 'docs/.tmp'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs/.tmp/log.jsonl'), '{}\n');
  fs.writeFileSync(path.join(root, 'README.md'), 'docs\n');
  const service = stepWatchPre({ root, command: 'echo next' });
  assert.deepEqual(service.unexpected, [], 'служебные пути попали в дельту');
  assert.equal(readJournal(root).length, 0, 'служебные пути дали журнал');
});

await test('0478: журнал ротируется до 500 строк', () => {
  const root = repo();
  for (let index = 0; index < STEP_WATCH_MAX_ROWS + 10; index += 1) {
    appendJournal(root, { at: '2026-12-03T00:00:00.000Z', command: 'echo ' + index, unexpectedPaths: [], classes: {} });
  }
  const rows = readJournal(root);
  assert.equal(rows.length, STEP_WATCH_MAX_ROWS, 'ротация не сработала');
  assert.equal(rows[0].command, 'echo 10', 'старые строки не отброшены');
});

await test('0478: shadow — решение политики остаётся allow, журнал пишется', async () => {
  resetStepWatchState();
  resetStructurePolicyState();
  const root = repo();
  const exec = (command) => ({ name: 'shell', callId: 'call-' + command, arguments: { command } });
  const first = await handlePreExecute({ exec: exec('echo hello'), next: async () => ({ kind: 'allow' }), root });
  assert.equal(first.kind, 'allow', 'pre-execute не allow: ' + JSON.stringify(first));
  fs.writeFileSync(path.join(root, 'lib', 'unexpected.js'), '// fact\n');
  const second = await handlePreExecute({ exec: exec('echo next'), next: async () => ({ kind: 'allow' }), root });
  assert.equal(second.kind, 'allow', 'shadow изменил решение: ' + JSON.stringify(second));
  const rows = readJournal(root);
  assert.ok(rows.some((row) => row.unexpectedPaths && row.unexpectedPaths.includes('lib/unexpected.js')),
    'теневая запись не в журнале: ' + JSON.stringify(rows));
});

await test('0478: сломанный git — строка в журнале, без исключения', () => {
  const root = tempDir('pg-0478-nogit-');
  resetStepWatchState();
  const step = stepWatchPre({ root, command: 'echo hi' });
  assert.ok(step.error, 'ошибка git не названа');
  const rows = readJournal(root);
  assert.equal(rows.length, 1, 'нет строки об ошибке');
  assert.ok(rows[0].error, 'в строке нет error');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('ПРОВАЛ: ' + failure.name);
  console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
}
console.log('STEP-WATCH TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
