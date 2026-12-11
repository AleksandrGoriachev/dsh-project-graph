/**
 * 0479: прототип ro-bind в mount-namespace.
 *
 * План (ro-каталоги, rw-разрешения), отказ без namespace, CLI --help и
 * пропагирование кода, демонстрация на временном каталоге: запись в product
 * отклоняется ядром, запись в --allow проходит. Демонстрация пропускается
 * только при явно недоступном unshare; в этом случае отдельно проверяется
 * отказ CLI без тихого запуска.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { RO_DIRS, buildRoBindPlan, roBindRefusal } from '../lib/ro-bind.js';

const TOOL = path.join(import.meta.dirname, '..', 'tools', 'ro-bind-run.mjs');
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

function fixture() {
  const root = tempDir('pg-0479-');
  for (const dir of [...RO_DIRS, 'allowed']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'app.js'), '// app\n');
  return root;
}

function namespaceWorks() {
  const probe = spawnSync('unshare', ['--user', '--map-root-user', '--mount', 'sh', '-c', 'true'],
    { encoding: 'utf8', timeout: 15000 });
  return probe.status === 0;
}

await test('0479: план — продукты ro, allowed rw, команда unshare', () => {
  const root = fixture();
  const plan = buildRoBindPlan({
    root, allow: ['allowed', path.join(root, 'lib', 'app.js')], command: ['sh', '-c', 'true'],
    capabilities: { unshare: true, userNamespace: true, isRoot: false, unsharePath: '/usr/bin/unshare' },
  });
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.deepEqual(plan.roDirs.map((dir) => path.basename(dir)), [...RO_DIRS]);
  assert.deepEqual(plan.rwPaths, ['allowed', 'lib/app.js']);
  assert.deepEqual(plan.command.slice(0, 5), ['unshare', '--user', '--map-root-user', '--mount', '--']);
  assert.match(plan.script, /mount_ro 'lib'/u);
  assert.match(plan.script, /mount_rw 'allowed'/u);
  assert.match(plan.script, /exec "\$@"/u);
});

await test('0479: недоступный namespace — отказ с причиной, без плана', () => {
  const root = fixture();
  assert.equal(roBindRefusal({ unshare: false }).code, 'unshare-missing');
  assert.equal(roBindRefusal({ unshare: true, userNamespace: false }).code, 'user-namespace-unavailable');
  assert.equal(roBindRefusal({ unshare: true, userNamespace: true, isRoot: true }).code, 'running-as-root');
  for (const capabilities of [
    { unshare: false },
    { unshare: true, userNamespace: false },
    { unshare: true, userNamespace: true, isRoot: true },
  ]) {
    const plan = buildRoBindPlan({ root, allow: ['allowed'], command: ['true'], capabilities });
    assert.equal(plan.ok, false, 'план не должен строиться без namespace');
    assert.ok(plan.code && plan.reason, 'отказ без кода/причины');
  }
  const plan = buildRoBindPlan({ root, command: [], capabilities: { unshare: true, userNamespace: true, isRoot: false } });
  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'command-missing');
  const outside = buildRoBindPlan({ root, allow: ['/etc'], command: ['true'], capabilities: { unshare: true, userNamespace: true, isRoot: false } });
  assert.equal(outside.code, 'allow-outside-root');
});

await test('0479: CLI --help — exit 0 и ничего не запускает', () => {
  const root = fixture();
  const result = spawnSync(process.execPath, [TOOL, '--help'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 0, '--help не 0');
  assert.match(result.stdout, /Использование/u);
  assert.equal(fs.readdirSync(path.join(root, 'lib')).join(','), 'app.js', '--help что-то записал');
});

await test('0479: CLI без unshare — отказ и ненулевой код', () => {
  const root = fixture();
  const empty = tempDir('pg-0479-path-');
  const result = spawnSync(process.execPath, [TOOL, '--root', root, '--allow', 'allowed', '--', 'sh', '-c', 'true'],
    { cwd: root, encoding: 'utf8', env: { ...process.env, PATH: empty } });
  assert.notEqual(result.status, 0, 'CLI тихо запустил без изоляции');
  assert.match(result.stderr, /отказ/u);
  assert.match(result.stderr, /unshare/u);
});

await test('0479: CLI пробрасывает код выхода команды', () => {
  if (!namespaceWorks()) {
    console.log('SKIP 0479 exit-code: unshare/user-namespace недоступен в среде');
    return;
  }
  const root = fixture();
  const result = spawnSync(process.execPath, [TOOL, '--root', root, '--allow', 'allowed', '--',
    'sh', '-c', 'exit 7'],
  { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 7, 'код выхода команды не проброшен: ' + JSON.stringify(result));
});

await test('0479: allow файла внутри ro-каталога — remount rw,bind', () => {
  if (!namespaceWorks()) {
    console.log('SKIP 0479 allow-in-ro: unshare/user-namespace недоступен в среде');
    return;
  }
  const root = fixture();
  const allowed = spawnSync(process.execPath, [TOOL, '--root', root, '--allow', 'lib/app.js', '--',
    'sh', '-c', 'echo z > lib/app.js'],
  { cwd: root, encoding: 'utf8' });
  assert.equal(allowed.status, 0, 'разрешённый файл внутри ro-каталога не записался: ' + allowed.stderr);
  assert.equal(fs.readFileSync(path.join(root, 'lib', 'app.js'), 'utf8').trim(), 'z');

  const blocked = spawnSync(process.execPath, [TOOL, '--root', root, '--allow', 'lib/app.js', '--',
    'sh', '-c', 'echo q > lib/other.js'],
  { cwd: root, encoding: 'utf8' });
  assert.notEqual(blocked.status, 0, 'соседний файл в ro-каталоге не отклонён');
  assert.equal(fs.existsSync(path.join(root, 'lib', 'other.js')), false, 'соседний файл создан');
});

await test('0479: демонстрация — product ro, allowed rw', () => {
  if (!namespaceWorks()) {
    /* Явная причина: демонстрация невозможна, но отказ CLI уже проверен выше. */
    const root = fixture();
    const result = spawnSync(process.execPath, [TOOL, '--root', root, '--allow', 'allowed', '--', 'true'],
      { cwd: root, encoding: 'utf8' });
    assert.notEqual(result.status, 0, 'без namespace CLI не отказал');
    console.log('SKIP 0479 demo: unshare/user-namespace недоступен в среде');
    return;
  }
  const root = fixture();
  const blocked = spawnSync(process.execPath, [TOOL, '--root', root, '--allow', 'allowed', '--',
    'sh', '-c', 'echo x > lib/blocked'],
  { cwd: root, encoding: 'utf8' });
  assert.notEqual(blocked.status, 0, 'запись в product не отклонена: ' + blocked.stderr);
  assert.equal(fs.existsSync(path.join(root, 'lib', 'blocked')), false, 'product-файл создан');

  const allowed = spawnSync(process.execPath, [TOOL, '--root', root, '--allow', 'allowed', '--',
    'sh', '-c', 'echo y > allowed/ok'],
  { cwd: root, encoding: 'utf8' });
  assert.equal(allowed.status, 0, 'запись в allowed не прошла: ' + allowed.stderr);
  assert.equal(fs.readFileSync(path.join(root, 'allowed', 'ok'), 'utf8').trim(), 'y');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RO-BIND TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RO-BIND TEST OK: ' + passed + '/' + passed);
