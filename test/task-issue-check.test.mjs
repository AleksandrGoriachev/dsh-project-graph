/**
 * Задание 0471: проверка постановки до замка — семь правил на фикстурах.
 *
 * Каждая ошибка (а–ж) обнаруживается на одноразовом git-репозитории, исправный
 * черновик проходит; worktree для `mustPass` поднимается и снимается утилитой,
 * после прогона в репозитории не остаётся лишних worktree. Без живого графа и
 * без ~/.dsh: store утилиты — во временном каталоге.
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

/** Одноразовый репозиторий с базовым коммитом и материалами для mustPass. */
function repo() {
  const root = tempDir('pg-0471-repo-');
  git(root, ['init', '-q']);
  git(root, ['config', 'user.email', 'fixture@example.test']);
  git(root, ['config', 'user.name', 'fixture']);
  fs.mkdirSync(path.join(root, 'test'), { recursive: true });
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'test', 'ok.mjs'), "console.log('ok');\n");
  fs.writeFileSync(path.join(root, 'test', 'other.mjs'), "console.log('other');\n");
  fs.writeFileSync(path.join(root, 'test', 'fail.mjs'), "process.exit(1);\n");
  fs.writeFileSync(path.join(root, 'lib', 'a.js'), '// a\n');
  fs.writeFileSync(path.join(root, 'lib', 'b.js'), '// b\n');
  fs.writeFileSync(path.join(root, 'lib', 'protected.js'), '// protected\n');
  fs.writeFileSync(path.join(root, 'lib', 'big.js'), '// big\n'.repeat(995));
  fs.writeFileSync(path.join(root, 'docs', 'size-guard.allowlist.json'),
    JSON.stringify({ version: 1, allowedFiles: [], entries: [] }) + '\n');
  git(root, ['add', '-A']);
  git(root, ['commit', '-q', '-m', 'base']);
  return root;
}

/** Черновик задания: meta + criteria.json + task.md с блоком CRITERIA. */
function writeTask(root, id, options = {}) {
  const dir = path.join(root, 'docs', 'tasks', id);
  fs.mkdirSync(dir, { recursive: true });
  const allowedPaths = options.allowedPaths || ['lib/a.js'];
  const criteria = options.criteria || [{
    id: 'C1', title: 'fixture', command: 'node test/ok.mjs', cwd: '.',
    covers: ['lib/a.js'], timeoutMs: 30000, expect: { exitCode: 0 },
  }];
  const meta = {
    id, version: 1, title: 'fixture 0471', risk: 'low', base: 'HEAD',
    allowedPaths, criteria: 'criteria.json',
  };
  const rows = options.proseRows || criteria.map((item) => [item.id, item.command, 'ok']);
  const task = ['# fixture', '', '<!-- TASK-META', JSON.stringify(meta, null, 2), '-->', '',
    '## Критерии приёмки', '', '<!-- CRITERIA:BEGIN -->',
    '| ID | Проверка | Ожидание |', '| --- | --- | --- |',
    ...rows.map((row) => '| ' + row.join(' | ') + ' |'),
    '<!-- CRITERIA:END -->', ''].join('\n');
  fs.writeFileSync(path.join(dir, 'task.md'), task);
  fs.writeFileSync(path.join(dir, 'criteria.json'), JSON.stringify({
    task: id,
    setup: [], teardown: [],
    redExpect: {
      mustFail: options.mustPass ? [] : criteria.map((item) => item.id),
      mustPass: options.mustPass || [],
      reasonWindow: 60,
      reasons: {},
    },
    criteria,
  }, null, 2) + '\n');
  if (options.lock) fs.writeFileSync(path.join(dir, 'criteria.lock'), JSON.stringify(options.lock, null, 2) + '\n');
  return dir;
}

function run(root, taskDir, json = true) {
  const args = [TOOL, '--task', taskDir, '--repo', root];
  if (json) args.push('--json');
  const result = spawnSync(process.execPath, args, { encoding: 'utf8', timeout: 180000 });
  const parsed = json ? JSON.parse(result.stdout) : null;
  return { result, parsed };
}

function codes(parsed) {
  return parsed.findings.map((item) => item.code);
}

/* ------------------------------------------------------------------ */
/* (а) путь не покрыт критерием                                        */
/* ------------------------------------------------------------------ */

await test('0471 а: allowedPaths без covers — uncovered-path, exit 1', async () => {
  const root = repo();
  const dir = writeTask(root, '9001', { allowedPaths: ['lib/a.js', 'lib/b.js'] });
  const { result, parsed } = run(root, dir);
  assert.equal(result.status, 1, 'exit не 1');
  assert.ok(codes(parsed).includes('uncovered-path'), 'uncovered-path не найден');
  const item = parsed.findings.find((entry) => entry.code === 'uncovered-path');
  assert.match(item.message, /lib\/b\.js/u);
  assert.match(item.message, /covers/u);
  assert.match(item.price, /перевыпуск/u);
});

/* ------------------------------------------------------------------ */
/* (б) чужое задание                                                   */
/* ------------------------------------------------------------------ */

await test('0471 б: чужой docs/tasks/<id>/** — foreign-task-path, exit 1', async () => {
  const root = repo();
  const dir = writeTask(root, '9002', {
    allowedPaths: ['docs/tasks/9999/**'],
    criteria: [{ id: 'C1', title: 'fixture', command: 'node test/ok.mjs', cwd: '.', covers: ['docs/tasks/9999/**'] }],
  });
  const { result, parsed } = run(root, dir);
  assert.equal(result.status, 1);
  assert.ok(codes(parsed).includes('foreign-task-path'), 'foreign-task-path не найден');
  assert.match(parsed.findings.find((entry) => entry.code === 'foreign-task-path').message, /9999/u);
});

/* ------------------------------------------------------------------ */
/* (в) mustPass красного в worktree                                    */
/* ------------------------------------------------------------------ */

await test('0471 в: красный mustPass в worktree — red-mustpass-failed, worktree снят', async () => {
  const root = repo();
  const dir = writeTask(root, '9003', {
    criteria: [{ id: 'C1', title: 'fixture', command: 'node test/fail.mjs', cwd: '.', covers: ['lib/a.js'] }],
    mustPass: ['C1'],
  });
  const { result, parsed } = run(root, dir);
  assert.equal(result.status, 1);
  assert.ok(codes(parsed).includes('red-mustpass-failed'), 'red-mustpass-failed не найден');
  assert.match(parsed.findings.find((entry) => entry.code === 'red-mustpass-failed').message, /worktree/u);
  const list = git(root, ['worktree', 'list']).stdout.trim().split(/\r?\n/u);
  assert.equal(list.length, 1, 'после прогона остался worktree: ' + list.join('; '));
});

/* ------------------------------------------------------------------ */
/* (г) запас размера — предупреждение, не ошибка                       */
/* ------------------------------------------------------------------ */

await test('0471 г: файл у предела — size-headroom, exit 0 (предупреждение)', async () => {
  const root = repo();
  const dir = writeTask(root, '9004', {
    allowedPaths: ['lib/big.js'],
    criteria: [{ id: 'C1', title: 'fixture', command: 'node test/ok.mjs', cwd: '.', covers: ['lib/big.js'] }],
  });
  const { result, parsed } = run(root, dir);
  assert.equal(result.status, 0, 'предупреждение свалило exit');
  assert.equal(parsed.ok, true);
  const size = parsed.findings.find((entry) => entry.code === 'size-headroom');
  assert.ok(size, 'size-headroom не найден');
  assert.equal(size.severity, 'warning');
  assert.match(size.message, /lib\/big\.js/u);
  assert.match(size.price, /новый модуль/u);
  const human = run(root, dir, false).result.stdout;
  assert.match(human, /WARN size-headroom/u, 'человекочитаемая строка без WARN');
  assert.match(human, /цена:/u, 'цена не напечатана');
});

/* ------------------------------------------------------------------ */
/* (д) битая команда                                                   */
/* ------------------------------------------------------------------ */

await test('0471 д: команда на несуществующий файл — broken-command, exit 1', async () => {
  const root = repo();
  const dir = writeTask(root, '9005', {
    criteria: [{ id: 'C1', title: 'fixture', command: 'node test/missing.mjs', cwd: '.', covers: ['lib/a.js'] }],
  });
  const { result, parsed } = run(root, dir);
  assert.equal(result.status, 1);
  assert.ok(codes(parsed).includes('broken-command'), 'broken-command не найден');
  assert.match(parsed.findings.find((entry) => entry.code === 'broken-command').message, /missing\.mjs/u);
});

/* ------------------------------------------------------------------ */
/* (е) расхождение текста и criteria.json                              */
/* ------------------------------------------------------------------ */

await test('0471 е: блок CRITERIA не совпадает — criteria-prose-drift, exit 1', async () => {
  const root = repo();
  const dir = writeTask(root, '9006', {
    criteria: [{ id: 'C1', title: 'fixture', command: 'node test/ok.mjs', cwd: '.', covers: ['lib/a.js'] }],
    proseRows: [['C1', 'node test/other.mjs', 'ok']],
  });
  const { result, parsed } = run(root, dir);
  assert.equal(result.status, 1);
  assert.ok(codes(parsed).includes('criteria-prose-drift'), 'criteria-prose-drift не найден');
  assert.match(parsed.findings.find((entry) => entry.code === 'criteria-prose-drift').message, /other\.mjs/u);
});

/* ------------------------------------------------------------------ */
/* (ж) устаревший замок                                                */
/* ------------------------------------------------------------------ */

await test('0471 ж: criteria.lock со старым хешем — stale-lock, exit 1', async () => {
  const root = repo();
  const dir = writeTask(root, '9007', {
    lock: { version: 3, task: '9007', protected: [{ path: 'lib/protected.js', sha256: '0'.repeat(64) }] },
  });
  const { result, parsed } = run(root, dir);
  assert.equal(result.status, 1);
  assert.ok(codes(parsed).includes('stale-lock'), 'stale-lock не найден');
  assert.match(parsed.findings.find((entry) => entry.code === 'stale-lock').message, /protected\.js/u);
});

/* ------------------------------------------------------------------ */
/* Исправный черновик                                                  */
/* ------------------------------------------------------------------ */

await test('0471: исправный черновик проходит, worktree снят, exit 0', async () => {
  const root = repo();
  const dir = writeTask(root, '9008', {
    allowedPaths: ['lib/a.js', 'docs/tasks/9008/**'],
    criteria: [
      { id: 'C1', title: 'fixture', command: 'node test/ok.mjs', cwd: '.', covers: ['lib/a.js', 'docs/tasks/9008/**'] },
    ],
    mustPass: ['C1'],
  });
  const { result, parsed } = run(root, dir);
  assert.equal(result.status, 0, 'исправный черновик отклонён: ' + JSON.stringify(parsed));
  assert.equal(parsed.ok, true);
  assert.deepEqual(parsed.findings.filter((entry) => entry.severity === 'error'), [], 'есть ошибки');
  const list = git(root, ['worktree', 'list']).stdout.trim().split(/\r?\n/u);
  assert.equal(list.length, 1, 'после успешного прогона остался worktree: ' + list.join('; '));
});

/* ------------------------------------------------------------------ */
/* Итог                                                                */
/* ------------------------------------------------------------------ */

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('ИТОГ: ' + passed + '/' + (passed + failures.length) + ' проверок, провалов ' + failures.length);
  process.exit(1);
}
console.log('ИТОГ: ' + passed + '/' + passed + ' проверок пройдено');
