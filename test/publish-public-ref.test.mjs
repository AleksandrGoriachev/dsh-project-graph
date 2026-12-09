/**
 * 0501: публикация из указанного ref, а не всегда из HEAD.
 *
 * Временный git-репозиторий с двумя версиями: по умолчанию HEAD, --ref старого
 * коммита даёт старую версию, несовпадение тега/версии и неизвестный ref — код 2.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const TOOL = path.resolve(import.meta.dirname, '..', 'tools', 'publish-public.mjs');
let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

function git(repo, args) {
  return spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8' });
}

function write(repo, name, value) {
  const file = path.join(repo, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n');
}

function fixture() {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0501-'));
  git(repo, ['init', '-q']);
  git(repo, ['config', 'user.email', 'fixture@example.test']);
  git(repo, ['config', 'user.name', 'fixture']);
  write(repo, 'README.md', '# fixture\n');
  write(repo, 'tools/public-structure.json', { version: 1, nodes: [], edges: [] });
  write(repo, 'package.json', { name: 'dsh-project-graph', version: '1.0.0', private: true, files: ['lib'] });
  write(repo, 'lib/app.js', '// v1\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'v1']);
  const old = git(repo, ['rev-parse', 'HEAD']).stdout.trim();
  write(repo, 'package.json', { name: 'dsh-project-graph', version: '2.0.0', private: true, files: ['lib'] });
  write(repo, 'lib/app.js', '// v2\n');
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'v2']);
  return { repo, old };
}

function run(repo, args) {
  return spawnSync(process.execPath, [TOOL, ...args], { cwd: repo, encoding: 'utf8', timeout: 120000 });
}

test('0501: по умолчанию HEAD, --ref старого коммита даёт старую версию', () => {
  const { repo, old } = fixture();
  const head = run(repo, ['--dry-run']);
  assert.equal(head.status, 0, head.stderr);
  assert.match(head.stdout, /ref: HEAD/u);
  assert.match(head.stdout, /Версия из ref: 2\.0\.0/u);

  const past = run(repo, ['--dry-run', '--ref', old]);
  assert.equal(past.status, 0, past.stderr);
  assert.match(past.stdout, new RegExp('ref: ' + old, 'u'));
  assert.match(past.stdout, /Версия из ref: 1\.0\.0/u);
});

test('0501: build из ref кладёт версию этого ref', () => {
  const { repo, old } = fixture();
  const out = path.join(repo, '.tmp', 'public');
  const result = run(repo, ['--build', '--ref', old, '--out', out]);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const pkg = JSON.parse(fs.readFileSync(path.join(out, 'package.json'), 'utf8'));
  assert.equal(pkg.version, '1.0.0');
  assert.match(result.stdout, new RegExp('ref: ' + old, 'u'));
});

test('0501: несовпадение версии тега и неизвестный ref — код 2', () => {
  const { repo, old } = fixture();
  git(repo, ['tag', 'v9.9.9', old]);
  const mismatch = run(repo, ['--dry-run', '--ref', 'v9.9.9']);
  assert.equal(mismatch.status, 2, mismatch.stdout + mismatch.stderr);
  assert.match(mismatch.stderr, /не совпадает с публикуемой/u);

  const missing = run(repo, ['--dry-run', '--ref', 'no-such-ref']);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /ref не найден/u);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('PUBLISH PUBLIC REF TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('PUBLISH PUBLIC REF TEST OK: ' + passed + '/' + passed);
