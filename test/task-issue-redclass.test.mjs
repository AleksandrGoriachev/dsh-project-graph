/**
 * 0477: классификация критериев и новые файлы в проверке постановки.
 *
 * Фикстуры: критерий без mustFail/mustPass → ERROR unclassified-criterion;
 * отсутствующий файл в allowedPaths + красный ждёт Cannot find module → WARN и
 * exit 0; тот же файл вне allowedPaths → ERROR broken-command; корректный
 * черновик → exit 0. Без живого графа и ~/.dsh.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TOOL = path.join(import.meta.dirname, '..', 'tools', 'task-issue-check.mjs');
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
  const root = tempDir('pg-0477-repo-');
  git(root, ['init', '-q']);
  git(root, ['config', 'user.email', 'fixture@example.test']);
  git(root, ['config', 'user.name', 'fixture']);
  for (const dir of ['test', 'lib', 'docs']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'test', 'ok.mjs'), "console.log('ok');\n");
  fs.writeFileSync(path.join(root, 'test', 'other.mjs'), "console.log('other');\n");
  fs.writeFileSync(path.join(root, 'lib', 'a.js'), '// a\n');
  fs.writeFileSync(path.join(root, 'lib', 'b.js'), '// b\n');
  fs.writeFileSync(path.join(root, 'docs', 'size-guard.allowlist.json'),
    JSON.stringify({ version: 1, allowedFiles: [], entries: [] }) + '\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'base']);
  return root;
}

function writeTask(root, id, options) {
  const dir = path.join(root, 'docs', 'tasks', id);
  fs.mkdirSync(dir, { recursive: true });
  const criteria = options.criteria;
  const meta = {
    id, version: 1, title: 'fixture 0477', risk: 'low', base: 'HEAD',
    allowedPaths: options.allowedPaths, criteria: 'criteria.json',
  };
  fs.writeFileSync(path.join(dir, 'task.md'), ['# fixture', '', '<!-- TASK-META',
    JSON.stringify(meta, null, 2), '-->', '', '<!-- CRITERIA:BEGIN -->',
    '| ID | Проверка | Ожидание |', '| --- | --- | --- |',
    ...criteria.map((item) => '| ' + item.id + ' | ' + item.command + ' | ok |'),
    '<!-- CRITERIA:END -->', ''].join('\n'));
  fs.writeFileSync(path.join(dir, 'criteria.json'), JSON.stringify({
    task: id,
    setup: [], teardown: [],
    redExpect: {
      mustFail: options.mustFail || [],
      mustPass: options.mustPass || [],
      reasonWindow: 60,
      reasons: options.reasons || {},
    },
    criteria: criteria.map((item) => ({
      id: item.id, title: 'fixture', command: item.command, cwd: '.', covers: item.covers,
      timeoutMs: 30000, expect: { exitCode: 0 },
    })),
  }, null, 2) + '\n');
  return dir;
}

function run(root, taskDir, json = true) {
  const args = [TOOL, '--task', taskDir, '--repo', root];
  if (json) args.push('--json');
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 180000 });
  return { result, parsed: json ? JSON.parse(result.stdout) : null };
}

const codes = (parsed) => parsed.findings.map((item) => item.code);

await test('0477: критерий без mustFail/mustPass — unclassified-criterion, exit 1', async () => {
  const root = repo();
  const dir = writeTask(root, '9101', {
    allowedPaths: ['lib/a.js', 'lib/b.js'],
    criteria: [
      { id: 'C1', command: 'node test/ok.mjs', covers: ['lib/a.js'] },
      { id: 'C2', command: 'node test/other.mjs', covers: ['lib/b.js'] },
    ],
    mustFail: ['C1'],
  });
  const { result, parsed } = run(root, dir);
  assert.equal(result.status, 1, 'exit не 1');
  assert.ok(codes(parsed).includes('unclassified-criterion'), 'код не найден: ' + codes(parsed).join(','));
  const item = parsed.findings.find((entry) => entry.code === 'unclassified-criterion');
  assert.match(item.message, /C2/u, 'в сообщении нет неклассифицированного C2');
  assert.doesNotMatch(item.message, /C1/u, 'C1 классифицирован, но назван');
  assert.match(item.price, /перевыпуск/u);
  assert.match(item.price, /red\.json/u);
});

await test('0477: отсутствующий файл в allowedPaths + Cannot find module — WARN, exit 0', async () => {
  const root = repo();
  const dir = writeTask(root, '9102', {
    allowedPaths: ['test/new.test.mjs'],
    criteria: [{ id: 'C1', command: 'node test/new.test.mjs', covers: ['test/new.test.mjs'] }],
    mustFail: ['C1'],
    reasons: { C1: 'Cannot find module' },
  });
  const { result, parsed } = run(root, dir);
  assert.equal(result.status, 0, 'новый файл свалил exit: ' + JSON.stringify(parsed));
  assert.equal(parsed.ok, true);
  const warn = parsed.findings.find((entry) => entry.code === 'broken-command');
  assert.ok(warn, 'нет broken-command');
  assert.equal(warn.severity, 'warning', 'это не WARN');
  assert.match(warn.price, /файл появится в работе/u);
  assert.match(warn.price, /Cannot find module/u);
  const human = run(root, dir, false).result.stdout;
  assert.match(human, /WARN broken-command/u);
});

await test('0477: отсутствующий файл вне allowedPaths — ERROR, exit 1', async () => {
  const root = repo();
  const dir = writeTask(root, '9103', {
    allowedPaths: ['lib/a.js'],
    criteria: [{ id: 'C1', command: 'node test/missing.test.mjs', covers: ['lib/a.js'] }],
    mustFail: ['C1'],
    reasons: { C1: 'Cannot find module' },
  });
  const { result, parsed } = run(root, dir);
  assert.equal(result.status, 1);
  const item = parsed.findings.find((entry) => entry.code === 'broken-command');
  assert.ok(item, 'нет broken-command');
  assert.equal(item.severity, 'error', 'вне allowedPaths должен быть ERROR');
  assert.match(item.price, /перевыпуск/u);
});

await test('0477: корректный черновик — exit 0 без ошибок', async () => {
  const root = repo();
  const dir = writeTask(root, '9104', {
    allowedPaths: ['lib/a.js'],
    criteria: [{ id: 'C1', command: 'node test/ok.mjs', covers: ['lib/a.js'] }],
    mustFail: ['C1'],
  });
  const { result, parsed } = run(root, dir);
  assert.equal(result.status, 0, 'корректный черновик отклонён: ' + JSON.stringify(parsed));
  assert.deepEqual(parsed.findings.filter((item) => item.severity === 'error'), []);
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
