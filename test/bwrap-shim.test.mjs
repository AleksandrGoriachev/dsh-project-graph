/**
 * 0482: bwrap-совместимый шим на unshare.
 *
 * План (ro-bind/bind/dev/proc/tmpfs/chdir/флаги/неизвестный флаг), CLI --probe,
 * отказ 125 без namespace, проброс кода команды и демонстрация: product-каталог
 * read-only, разрешённый — записывается. Без живого DSH и ~/.dsh.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PRODUCT_DIRS, planShim } from '../lib/bwrap-shim.js';

const TOOL = path.join(import.meta.dirname, '..', 'tools', 'bwrap-shim.mjs');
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

function namespaceWorks() {
  const probe = spawnSync('unshare', ['--user', '--map-root-user', '--mount', 'sh', '-c', 'true'],
    { encoding: 'utf8', timeout: 15000 });
  return probe.status === 0;
}

function project() {
  const root = tempDir('pg-0482-');
  for (const dir of [...PRODUCT_DIRS, 'allowed']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'app.js'), '// app\n');
  return root;
}

function profile(root) {
  return ['--unshare-pid', '--die-with-parent', '--bind', root, root, '--chdir', root, '--'];
}

await test('0482: план разбирает профиль DSH и собирает скрипт', () => {
  const root = project();
  const plan = planShim([
    '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
    '--unshare-pid', '--die-with-parent', '--tmpfs', '/tmp',
    '--bind', root, root, '--chdir', root, '--', 'sh', '-c', 'echo hi',
  ]);
  assert.equal(plan.ok, true, JSON.stringify(plan));
  assert.deepEqual(plan.commandArgs, ['sh', '-c', 'echo hi']);
  assert.equal(plan.unsharePid, true);
  assert.equal(plan.dieWithParent, true);
  assert.deepEqual(plan.roDirs, ['/']);
  assert.deepEqual(plan.rwRoots, [root]);
  for (const dir of PRODUCT_DIRS) {
    assert.match(plan.script, new RegExp('mount_ro_sub \'' + root.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
      + '/' + dir + '\'', 'u'), 'нет ro-remount ' + dir);
  }
  assert.match(plan.script, /mount --bind/u);
  assert.match(plan.script, /mount -t tmpfs/u);
  assert.match(plan.script, /exec "\$@"/u);
  assert.match(plan.script, /cd '/u);
});

await test('0482: неизвестный флаг — unknown-bwrap-flag, не догадка', () => {
  const unknown = planShim(['--cap-add', 'CAP_SYS_ADMIN', '--', 'true']);
  assert.equal(unknown.ok, false);
  assert.equal(unknown.code, 'unknown-bwrap-flag');
  assert.match(unknown.error, /--cap-add/u);
  assert.equal(planShim(['--ro-bind', '/']).code, 'missing-value');
  assert.equal(planShim(['--ro-bind', '/', '/']).code, 'missing-command');
  assert.equal(planShim(['--', 'true']).ok, true, 'профиль без монтирований допустим');
});

await test('0482: CLI --probe — 0 при доступном namespace, 125 без него', () => {
  const expected = namespaceWorks() ? 0 : 125;
  const probe = spawnSync(process.execPath, [TOOL, '--probe'], { encoding: 'utf8' });
  assert.equal(probe.status, expected, '--probe вернул ' + probe.status + ': ' + probe.stderr);
  const empty = tempDir('pg-0482-path-');
  const noUnshare = spawnSync(process.execPath, [TOOL, '--probe'], { encoding: 'utf8', env: { ...process.env, PATH: empty } });
  assert.equal(noUnshare.status, 125, '--probe без unshare не 125');
});

await test('0482: без unshare — отказ 125, без тихого запуска', () => {
  const root = project();
  const empty = tempDir('pg-0482-path-');
  const result = spawnSync(process.execPath, [TOOL, ...profile(root), 'sh', '-c', 'true'],
    { encoding: 'utf8', env: { ...process.env, PATH: empty } });
  assert.equal(result.status, 125, 'не 125: ' + result.status);
  assert.match(result.stderr, /отказ \(125\)/u);
  assert.match(result.stderr, /unshare/u);
});

await test('0482: неизвестный флаг CLI — отказ 2', () => {
  const root = project();
  const result = spawnSync(process.execPath, [TOOL, '--cap-add', 'X', '--', 'true'], { cwd: root, encoding: 'utf8' });
  assert.equal(result.status, 2);
  assert.match(result.stderr, /unknown-bwrap-flag/u);
});

await test('0482: продукт ro, разрешённый rw, код команды проброшен', () => {
  if (!namespaceWorks()) {
    console.log('SKIP 0482 demo: unshare/user-namespace недоступен в среде');
    return;
  }
  const root = project();
  const blocked = spawnSync(process.execPath, [TOOL, ...profile(root), 'sh', '-c', 'echo x > lib/blocked'],
    { cwd: root, encoding: 'utf8' });
  assert.notEqual(blocked.status, 0, 'продукт не read-only: ' + blocked.stderr);
  assert.match(blocked.stderr, /Read-only file system/u);
  assert.equal(fs.existsSync(path.join(root, 'lib', 'blocked')), false);

  const allowed = spawnSync(process.execPath, [TOOL, ...profile(root), 'sh', '-c', 'echo y > allowed/ok'],
    { cwd: root, encoding: 'utf8' });
  assert.equal(allowed.status, 0, 'разрешённый каталог не записался: ' + allowed.stderr);
  assert.equal(fs.readFileSync(path.join(root, 'allowed', 'ok'), 'utf8').trim(), 'y');

  const exitCode = spawnSync(process.execPath, [TOOL, ...profile(root), 'sh', '-c', 'exit 7'],
    { cwd: root, encoding: 'utf8' });
  assert.equal(exitCode.status, 7, 'код команды не проброшен');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('BWrap-SHIM TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('BWRAP-SHIM TEST OK: ' + passed + '/' + passed);
