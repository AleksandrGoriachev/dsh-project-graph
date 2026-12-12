/**
 * 0511: KNOWN-RED только по точной строке, а не по упоминаниям box.path/дисках.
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
function git(repo, args) {
  return spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
}
function fixture(body) {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0511-'));
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'fixture@example.test']);
  git(repo, ['config', 'user.name', 'fixture']);
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'fixture', version: '9.9.9' }, null, 2));
  fs.mkdirSync(path.join(repo, 'test'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'test', 'exchange-watch.test.mjs'), body);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'fixture']);
  return repo;
}
function run(repo) {
  return spawnSync(process.execPath, [TOOL, '--ref', 'HEAD', '--repo', repo],
    { cwd: repo, encoding: 'utf8', timeout: 120000 });
}

test('0511: box.path/разных дисках без точной строки — FAIL и код 1', () => {
  const repo = fixture("console.error('box.path не выходит за корень; участники на разных дисках'); process.exit(1);\n");
  const result = run(repo);
  assert.equal(result.status, 1, result.stdout + result.stderr);
  assert.match(result.stdout, /FAIL exchange-watch\.test\.mjs/u);
  assert.doesNotMatch(result.stdout, /KNOWN-RED/u);
});

test('0511: точная строка падения — KNOWN-RED и код 0', () => {
  const repo = fixture("console.error('EXCHANGE-WATCH TEST FAILED: 2 из 100'); process.exit(1);\n");
  const result = run(repo);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  assert.match(result.stdout, /KNOWN-RED exchange-watch\.test\.mjs/u);
  assert.match(result.stdout, /Windows-ожидания путей/u);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE VERIFY NARROW TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE VERIFY NARROW TEST OK: ' + passed + '/' + passed);
