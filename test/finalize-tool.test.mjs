/**
 * 0485: узкая финализация приёмки.
 *
 * Отказы до записей, успешная финализация (reset → acceptance/gates → metadata →
 * REGISTRY accepted), повтор — already-finalized без второго коммита, не-координатор
 * — forbidden. Временный git-репозиторий; commit.sh — тестовый эквивалент обёртки.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createFinalizeTool, FINALIZE_JOURNAL, FINALIZE_TOOL_NAME } from '../lib/finalize.js';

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0485-'));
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

function headOf(repo) {
  return git(repo, ['rev-parse', 'HEAD']).stdout.trim();
}

function writeCommit(repo, name, body) {
  fs.writeFileSync(path.join(repo, name), body);
  git(repo, ['add', '--', name]);
  const commit = git(repo, ['commit', '-q', '-m', 'commit ' + name]);
  return commit.status === 0 ? headOf(repo) : '';
}

function makeRepo() {
  const repo = tempDir();
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'fixture@example.test']);
  git(repo, ['config', 'user.name', 'fixture']);
  fs.mkdirSync(path.join(repo, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'tools'), { recursive: true });
  fs.mkdirSync(path.join(repo, 'docs/tasks'), { recursive: true });
  fs.writeFileSync(path.join(repo, '.gitignore'), '.tmp/\n');
  fs.writeFileSync(path.join(repo, 'lib/app.js'), '// v1\n');
  fs.writeFileSync(path.join(repo, 'tools/commit.sh'),
    '#!/bin/sh\nset -e\ncd "$(dirname "$0")/.."\ngit add -A\ngit commit -q -m "$1"\n');
  fs.chmodSync(path.join(repo, 'tools/commit.sh'), 0o755);
  fs.writeFileSync(path.join(repo, 'docs/tasks/REGISTRY.json'),
    JSON.stringify({ version: 1, tasks: [{ id: '9001', subject: 'fixture', status: 'open', at: '2026-12-03' }] }, null, 2) + '\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'base']);

  fs.writeFileSync(path.join(repo, 'lib/app.js'), '// v2\n');
  const candidate = writeCommit(repo, 'lib/app.js', '// v2\n');

  const taskDir = path.join(repo, 'docs/tasks/9001');
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, 'acceptance.json'),
    JSON.stringify({ status: 'accepted', candidateCommit: candidate, runId: 'run-1' }, null, 2) + '\n');
  fs.writeFileSync(path.join(taskDir, 'gates.jsonl'), '{"gate":"ok"}\n');
  /* HEAD уходит вперёд, чтобы reset --hard было видно. */
  writeCommit(repo, 'noise.txt', 'noise\n');
  return { repo, candidate };
}

function finalizeTool(repo) {
  return createFinalizeTool({ runtime: { defaultRoot: repo }, config: {} });
}

const COORDINATOR = { role: 'координатор' };

/* ------------------------------------------------------------------ */

await test('0485: отказы до любых записей', async () => {
  const { repo, candidate } = makeRepo();
  const tool = finalizeTool(repo);
  const before = headOf(repo);

  const missing = await tool.execute({ task: '9002', candidate }, COORDINATOR);
  assert.equal(missing.ok, false);
  assert.equal(missing.code, 'acceptance-missing');

  const taskDir = path.join(repo, 'docs/tasks/9001');
  fs.writeFileSync(path.join(taskDir, 'acceptance.json'),
    JSON.stringify({ status: 'rework', candidateCommit: candidate, runId: 'run-1' }));
  const rework = await tool.execute({ task: '9001', candidate }, COORDINATOR);
  assert.equal(rework.code, 'not-accepted');

  fs.writeFileSync(path.join(taskDir, 'acceptance.json'),
    JSON.stringify({ status: 'accepted', candidateCommit: candidate, runId: 'run-1' }));
  const mismatch = await tool.execute({ task: '9001', candidate: 'deadbeef' }, COORDINATOR);
  assert.equal(mismatch.code, 'candidate-mismatch');

  fs.writeFileSync(path.join(taskDir, 'acceptance.json'),
    JSON.stringify({ status: 'accepted', candidateCommit: 'deadbeef', runId: 'run-1' }));
  const unknown = await tool.execute({ task: '9001', candidate: 'deadbeef' }, COORDINATOR);
  assert.equal(unknown.code, 'candidate-unknown');

  for (const bad of ['../x', '0477/../../x', 'abc']) {
    const result = await tool.execute({ task: bad, candidate }, COORDINATOR);
    assert.equal(result.code, 'invalid-task', 'task ' + JSON.stringify(bad) + ': ' + JSON.stringify(result));
    assert.equal(result.ok, false);
  }
  assert.equal(fs.existsSync(path.join(repo, FINALIZE_JOURNAL)), false, 'invalid-task оставил журнал');

  assert.equal(headOf(repo), before, 'отказ изменил HEAD');
});

await test('0485: не-координатор — forbidden', async () => {
  const { repo, candidate } = makeRepo();
  const tool = finalizeTool(repo);
  const before = headOf(repo);
  for (const role of ['исполнитель', 'заместитель координатора']) {
    const result = await tool.execute({ task: '9001', candidate }, { role });
    assert.equal(result.ok, false, role);
    assert.equal(result.code, 'forbidden', role);
    assert.equal(headOf(repo), before);
  }
  assert.equal(fs.existsSync(path.join(repo, FINALIZE_JOURNAL)), false, 'forbidden оставил журнал');
});

await test('0485: успешная финализация — три шага, реестр accepted', async () => {
  const { repo, candidate } = makeRepo();
  const tool = finalizeTool(repo);
  assert.equal(tool.name, FINALIZE_TOOL_NAME);
  const result = await tool.execute({ task: '9001', candidate, note: 'fixture' }, COORDINATOR);
  assert.equal(result.ok, true, JSON.stringify(result));

  const head = headOf(repo);
  assert.notEqual(head, candidate, 'HEAD остался на кандидате');
  assert.equal(git(repo, ['merge-base', '--is-ancestor', candidate, head]).status, 0, 'кандидат не в истории HEAD');
  assert.match(git(repo, ['log', '-1', '--format=%s', head]).stdout, /^task 9001: приёмка/u);

  const acceptance = JSON.parse(fs.readFileSync(path.join(repo, 'docs/tasks/9001/acceptance.json'), 'utf8'));
  assert.equal(acceptance.candidateCommit, candidate);
  assert.equal(fs.readFileSync(path.join(repo, 'docs/tasks/9001/gates.jsonl'), 'utf8').trim(), '{"gate":"ok"}');
  const registry = JSON.parse(fs.readFileSync(path.join(repo, 'docs/tasks/REGISTRY.json'), 'utf8'));
  assert.equal(registry.tasks.find((item) => item.id === '9001').status, 'accepted');

  const journal = fs.readFileSync(path.join(repo, FINALIZE_JOURNAL), 'utf8').trim().split(/\r?\n/u)
    .map((line) => JSON.parse(line));
  assert.deepEqual(journal.filter((row) => row.step !== 'finalize').map((row) => row.step), [1, 2, 3]);
  assert.ok(journal.some((row) => row.step === 1 && row.result === 'ok'));
  assert.ok(journal.some((row) => row.result === 'finalized'));
});

await test('0485: падение шага 2 — откат на исходный HEAD', async () => {
  if (typeof process.getuid === 'function' && process.getuid() === 0) {
    console.log('SKIP 0485 rollback: root не получит EACCES на 0444');
    return;
  }
  const { repo, candidate } = makeRepo();
  const tool = finalizeTool(repo);
  const before = headOf(repo);
  const acceptanceFile = path.join(repo, 'docs/tasks/9001/acceptance.json');
  fs.chmodSync(acceptanceFile, 0o444);
  try {
    const result = await tool.execute({ task: '9001', candidate }, COORDINATOR);
    assert.equal(result.ok, false, JSON.stringify(result));
    assert.equal(result.code, 'restore-failed');
    assert.equal(result.step, 2);
    assert.equal(headOf(repo), before, 'откат не вернул исходный HEAD');
    assert.doesNotMatch(git(repo, ['log', '-1', '--format=%s']).stdout, /^task 9001: приёмка/u);
    const journal = fs.readFileSync(path.join(repo, FINALIZE_JOURNAL), 'utf8').trim().split(/\r?\n/u)
      .map((line) => JSON.parse(line));
    assert.ok(journal.some((row) => row.step === 1 && row.result === 'ok'));
    assert.ok(journal.some((row) => row.step === 2 && row.result === 'error'));
  } finally {
    fs.chmodSync(acceptanceFile, 0o644);
  }
});

await test('0485: повтор — already-finalized без второго коммита', async () => {
  const { repo, candidate } = makeRepo();
  const tool = finalizeTool(repo);
  const first = await tool.execute({ task: '9001', candidate }, COORDINATOR);
  assert.equal(first.ok, true);
  const head = headOf(repo);
  const count = Number(git(repo, ['rev-list', '--count', 'HEAD']).stdout.trim());

  const second = await tool.execute({ task: '9001', candidate }, COORDINATOR);
  assert.equal(second.ok, false);
  assert.equal(second.code, 'already-finalized');
  assert.equal(headOf(repo), head, 'повтор сдвинул HEAD');
  assert.equal(Number(git(repo, ['rev-list', '--count', 'HEAD']).stdout.trim()), count, 'повтор сделал коммит');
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
