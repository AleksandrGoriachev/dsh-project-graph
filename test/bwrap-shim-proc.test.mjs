/**
 * 0483: proc внутри PID-namespace и живые фоновые процессы.
 *
 * С --unshare-pid монтируется свежий procfs (иначе /proc/self пуст), без него —
 * rbind. --die-with-parent не даёт --kill-child: фоновый ребёнок переживает
 * раннер. Каталоги — вне /tmp, чтобы --tmpfs /tmp их не скрыл.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { planShim, shimUnshareArgs } from '../lib/bwrap-shim.js';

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
function tempDir() {
  let dir;
  try {
    dir = fs.mkdtempSync('/var/tmp/pg-0483-');
  } catch {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0483-'));
  }
  created.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

function project() {
  const root = tempDir();
  for (const dir of ['lib', 'docs/.tmp']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'lib', 'app.js'), '// app\n');
  return root;
}

function namespaceWorks() {
  const probe = spawnSync('unshare', ['--user', '--map-root-user', '--mount', 'sh', '-c', 'true'],
    { encoding: 'utf8', timeout: 15000 });
  return probe.status === 0;
}

function run(root, profile, command) {
  return spawnSync(process.execPath, [TOOL, ...profile, '--', 'sh', '-c', command],
    { cwd: root, encoding: 'utf8', timeout: 30000 });
}

function baseProfile(root, extra) {
  return ['--ro-bind', '/', '/', ...extra, '--bind', root, root, '--chdir', root];
}

const PROC_READ = 'ns=$(readlink /proc/self/ns/mnt); [ -n "$ns" ] && echo "ns:$ns"; '
  + 'cat /proc/self/cgroup >/dev/null && echo cgroup-ok; '
  + 'cat /proc/mounts >/dev/null && echo mounts-ok';

/* ------------------------------------------------------------------ */

await test('0483: план — fresh procfs при --unshare-pid, rbind без него', () => {
  const fresh = planShim(['--unshare-pid', '--proc', '/proc', '--', 'true']);
  assert.equal(fresh.ok, true);
  assert.equal(fresh.procMode, 'fresh');
  assert.match(fresh.script, /mount -t proc proc '\/proc'/u);
  assert.match(fresh.script, /proc-mount-failed/u);
  assert.doesNotMatch(fresh.script, /mount --rbind \/proc/u);

  const rbind = planShim(['--proc', '/proc', '--', 'true']);
  assert.equal(rbind.ok, true);
  assert.equal(rbind.procMode, 'rbind');
  assert.match(rbind.script, /mount --rbind \/proc '\/proc'/u);
  assert.doesNotMatch(rbind.script, /mount -t proc/u);
});

await test('0483: --die-with-parent не превращается в --kill-child', () => {
  const plan = planShim(['--unshare-pid', '--die-with-parent', '--proc', '/proc', '--', 'true']);
  assert.equal(plan.ok, true);
  assert.equal(plan.dieWithParent, true);
  const args = shimUnshareArgs(plan);
  /*
   * PID-namespace убивает фоновых детей при выходе init (проверено ядром), даже
   * без --kill-child. Поэтому для сессии с --die-with-parent pid-namespace не
   * создаётся; mount/userns остаются.
   */
  assert.ok(!args.includes('--kill-child'), 'argv содержит --kill-child: ' + JSON.stringify(args));
  assert.ok(!args.includes('--pid') && !args.includes('--fork'), 'PID-namespace убил бы фон: ' + JSON.stringify(args));
});

await test('0483: в PID-namespace /proc/self и /proc/mounts доступны', () => {
  if (!namespaceWorks()) {
    console.log('SKIP 0483 proc: user namespace недоступен');
    return;
  }
  const root = project();
  const result = run(root, baseProfile(root, ['--dev', '/dev', '--unshare-pid', '--proc', '/proc']), PROC_READ);
  assert.equal(result.status, 0, 'команда в песочнице не отработала: ' + result.stderr);
  assert.match(result.stdout, /ns:mnt:\[/u, '/proc/self/ns/mnt пуст или не прочитан: ' + result.stdout);
  assert.match(result.stdout, /cgroup-ok/u, '/proc/self/cgroup не читается');
  assert.match(result.stdout, /mounts-ok/u, '/proc/mounts не читается');
});

await test('0483: без --unshare-pid — rbind, чтения те же', () => {
  if (!namespaceWorks()) {
    console.log('SKIP 0483 rbind: user namespace недоступен');
    return;
  }
  const root = project();
  const result = run(root, baseProfile(root, ['--dev', '/dev', '--proc', '/proc']), PROC_READ);
  assert.equal(result.status, 0, 'rbind-профиль не отработал: ' + result.stderr);
  assert.match(result.stdout, /ns:mnt:\[/u);
  assert.match(result.stdout, /cgroup-ok/u);
  assert.match(result.stdout, /mounts-ok/u);
});

await test('0483: фоновый ребёнок переживает завершение раннера', async () => {
  if (!namespaceWorks()) {
    console.log('SKIP 0483 background: user namespace недоступен');
    return;
  }
  const root = project();
  const marker = path.join(root, 'bg-marker');
  const result = run(root, baseProfile(root, ['--unshare-pid', '--proc', '/proc', '--die-with-parent']),
    'sh -c "sleep 0.8; echo alive > bg-marker" & echo started');
  assert.equal(result.status, 0, 'запуск фона: ' + result.stderr);
  assert.match(result.stdout, /started/u);
  await new Promise((resolve) => { setTimeout(resolve, 1400); });
  assert.equal(fs.existsSync(marker), true, 'фоновый процесс убит вместе с раннером');
  assert.equal(fs.readFileSync(marker, 'utf8').trim(), 'alive');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('BWrap-SHIM-PROC TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('BWRAP-SHIM-PROC TEST OK: ' + passed + '/' + passed);
