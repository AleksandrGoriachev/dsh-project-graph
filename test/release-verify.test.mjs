/**
 * 0507/0509: release-verify — ref, версия, SKIP, cleanup и KNOWN-RED.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TOOL = path.resolve(import.meta.dirname, '..', 'tools', 'release-verify.mjs');
let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
function run(repo, args) {
  return spawnSync(process.execPath, [TOOL, ...args], { cwd: repo, encoding: 'utf8', timeout: 120000 });
}
function git(repo, args) {
  return spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
}
function fixture(suite = '', body = '') {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0507-'));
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

test('0507: --help и обязательный --ref', () => {
  const repo = fixture();
  assert.equal(run(repo, ['--help']).status, 0);
  const noRef = run(repo, []);
  assert.equal(noRef.status, 2);
  assert.match(noRef.stderr, /--ref обязателен/u);
});

test('0507: несуществующий ref — 2', () => {
  const repo = fixture();
  const result = run(repo, ['--ref', 'no-such-ref', '--repo', repo]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /ref не найден|worktree не создан/u);
});

test('0507: sha печатает версию, SKIP отсутствующих и убирает worktree', () => {
  const repo = fixture();
  const sha = git(repo, ['rev-parse', 'HEAD']).stdout.trim();
  const result = run(repo, ['--ref', sha, '--repo', repo]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /Версия: 9\.9\.9/u);
  assert.equal((result.stdout.match(/^SKIP /gmu) || []).length, 6);
  assert.match(result.stdout, /ИТОГ: ВСЕ НАБОРЫ ЗЕЛЁНЫЕ/u);
  const line = /^worktree: (.+)$/mu.exec(result.stdout);
  assert.ok(line, 'worktree не назван');
  assert.equal(fs.existsSync(line[1].trim()), false, 'worktree не удалён');
});

test('0507: тег с чужой версией — 2 до тестов', () => {
  const repo = fixture();
  git(repo, ['tag', 'v1.2.3']);
  const result = run(repo, ['--ref', 'v1.2.3', '--repo', repo]);
  assert.equal(result.status, 2);
  assert.match(result.stderr, /не совпадает с тегом/u);
  assert.doesNotMatch(result.stdout, /PASS |SKIP /u);
});

test('0509: красный вне KNOWN_EXPECTED — FAIL и код 1', () => {
  const repo = fixture('test/exchange-watch.test.mjs', "console.error('совсем другое падение'); process.exit(1);\n");
  const result = run(repo, ['--ref', 'HEAD', '--repo', repo]);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /FAIL exchange-watch\.test\.mjs/u);
  assert.match(result.stdout, /КРАСНЫЕ:/u);
});

test('0509: --strict при известном расхождении — код 1', () => {
  const repo = fixture('test/exchange-watch.test.mjs', "console.error('EXCHANGE-WATCH TEST FAILED: 2 из 100'); process.exit(1);\n");
  const result = run(repo, ['--ref', 'HEAD', '--repo', repo, '--strict']);
  assert.equal(result.status, 1);
  assert.match(result.stdout, /FAIL exchange-watch\.test\.mjs/u);
  assert.doesNotMatch(result.stdout, /KNOWN-RED/u);
});

test('0509: совпавший pattern — KNOWN-RED, код 0 и причина', () => {
  const repo = fixture('test/exchange-watch.test.mjs', "console.error('EXCHANGE-WATCH TEST FAILED: 2 из 100'); process.exit(1);\n");
  const result = run(repo, ['--ref', 'HEAD', '--repo', repo]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /KNOWN-RED exchange-watch\.test\.mjs/u);
  assert.match(result.stdout, /Windows-ожидания путей/u);
  assert.match(result.stdout, /известных платформенных расхождений: 1/u);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE VERIFY TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE VERIFY TEST OK: ' + passed + '/' + passed);
