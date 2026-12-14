/**
 * 0574: release-verify — настраиваемый лимит набора и честное снятие по таймауту.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TOOL = path.resolve(import.meta.dirname, '..', 'tools', 'release-verify.mjs');
const SLEEP = 'setTimeout(() => process.exit(0), 3000);\n';
let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
function cleanEnv(extra = {}) {
  const copy = { ...process.env };
  delete copy.RELEASE_VERIFY_TIMEOUT_MS;
  return { ...copy, ...extra };
}
function run(repo, args, extra = {}) {
  return spawnSync(process.execPath, [TOOL, ...args],
    { cwd: repo, encoding: 'utf8', timeout: 120000, env: cleanEnv(extra) });
}
function git(repo, args) {
  return spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
}
function fixture(suite = '', body = '') {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0574-'));
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'fixture@example.test']);
  git(repo, ['config', 'user.name', 'fixture']);
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'fixture', version: '9.9.9' }, null, 2));
  if (suite) {
    fs.mkdirSync(path.join(repo, path.dirname(suite)), { recursive: true });
    fs.writeFileSync(path.join(repo, suite), body);
  }
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'fixture']);
  return repo;
}

test('0574: по умолчанию лимит 600 с, пустой репозиторий — 0 и шесть SKIP', () => {
  const repo = fixture();
  const result = run(repo, ['--ref', 'HEAD', '--repo', repo]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Версия: 9\.9\.9\nлимит набора: 600 с/u);
  assert.equal((result.stdout.match(/^SKIP /gmu) || []).length, 6);
});

test('0574: --timeout 0/abc/-5/1.5 — отказ 2 до worktree', () => {
  const repo = fixture();
  for (const value of ['0', 'abc', '-5', '1.5']) {
    const result = run(repo, ['--ref', 'HEAD', '--repo', repo, '--timeout', value]);
    assert.equal(result.status, 2, value + ': ' + result.stdout + result.stderr);
    assert.match(result.stderr, /--timeout/u);
    assert.match(result.stderr, /положительное целое число секунд/u);
    assert.doesNotMatch(result.stdout, /worktree:/u);
  }
});

test('0574: --timeout 1 снимает спящий набор — 1 и КРАСНЫЕ', () => {
  const repo = fixture('test/exchange-watch.test.mjs', SLEEP);
  const result = run(repo, ['--ref', 'HEAD', '--repo', repo, '--timeout', '1']);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /лимит набора: 1 с/u);
  assert.match(result.stdout, /FAIL exchange-watch\.test\.mjs — снят по таймауту 1 с/u);
  assert.match(result.stdout, /КРАСНЫЕ: exchange-watch\.test\.mjs/u);
  assert.doesNotMatch(result.stdout, /KNOWN-RED/u);
});

test('0574: RELEASE_VERIFY_TIMEOUT_MS=1000 без флага — снятие по 1 с', () => {
  const repo = fixture('test/exchange-watch.test.mjs', SLEEP);
  const result = run(repo, ['--ref', 'HEAD', '--repo', repo], { RELEASE_VERIFY_TIMEOUT_MS: '1000' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /лимит набора: 1 с/u);
  assert.match(result.stdout, /снят по таймауту 1 с/u);
});

test('0574: флаг старше переменной — при env 5000 снятие по 1 с', () => {
  const repo = fixture('test/exchange-watch.test.mjs', SLEEP);
  const result = run(repo, ['--ref', 'HEAD', '--repo', repo, '--timeout', '1'],
    { RELEASE_VERIFY_TIMEOUT_MS: '5000' });
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /лимит набора: 1 с/u);
  assert.match(result.stdout, /снят по таймауту 1 с/u);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE VERIFY TIMEOUT TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE VERIFY TIMEOUT TEST OK: ' + passed + '/' + passed);
