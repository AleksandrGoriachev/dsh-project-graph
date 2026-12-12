/**
 * 0683 — страж каркаса сборки клиента (шаг 0 плана 0674): манифест валиден и
 * пуст; --check — passthrough exit 0; --write при пустом манифесте отказывает;
 * синтетика из двух фрагментов сравнивается байт-в-байт (совпало → 0,
 * испорченный байт → 1 с первым смещением); ошибки манифеста дают exit 1.
 * Печать: CLIENT BUILD OK: N/N; в репозиторий страж не пишет.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const BUILDER = path.join(REPO, 'tools', 'build-client.mjs');
const MANIFEST = 'docs/client-manifest.json';
const ARTIFACT = 'lib/client.js';
const PASSTHROUGH = 'BUILD CLIENT: passthrough (фрагментов нет)';
const FRAGMENT_A = 'const a = 1;\n';
const FRAGMENT_B = 'const b = "ё";\n';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

/** stdout и stderr вместе: сообщение должно быть видно в любом случае. */
function run(args, cwd = REPO) {
  const result = spawnSync(process.execPath, [BUILDER, ...args], {
    cwd, encoding: 'utf8', timeout: 60000, windowsHide: true,
  });
  return {
    code: result.status === null ? 1 : result.status,
    out: String(result.stdout || '') + String(result.stderr || ''),
  };
}

function withTemp(body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'client-build-'));
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  try { body(root); } finally { fs.rmSync(root, { recursive: true, force: true }); }
}

function putManifest(root, data) {
  fs.writeFileSync(path.join(root, MANIFEST), JSON.stringify(data, null, 2) + '\n');
}

/** Синтетика: два фрагмента, артефакт = их склейка (или его нет). */
function synthetic(root, { artifact = true } = {}) {
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src', 'a.js'), FRAGMENT_A);
  fs.writeFileSync(path.join(root, 'src', 'b.js'), FRAGMENT_B);
  const built = Buffer.concat([Buffer.from(FRAGMENT_A), Buffer.from(FRAGMENT_B)]);
  if (artifact) fs.writeFileSync(path.join(root, ARTIFACT), built);
  putManifest(root, { version: 1, artifact: ARTIFACT, fragments: ['src/a.js', 'src/b.js'] });
  return built;
}

test('манифест: валидный JSON, поля и пустой список фрагментов', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(REPO, MANIFEST), 'utf8'));
  assert.equal(manifest.version, 1, 'version манифеста должна быть 1');
  assert.equal(manifest.artifact, ARTIFACT, 'artifact должен быть ' + ARTIFACT);
  assert.ok(Array.isArray(manifest.fragments), 'fragments должен быть массивом');
  assert.deepEqual(manifest.fragments, [], 'на шаге 0 fragments пуст (passthrough)');
  assert.ok(fs.statSync(path.join(REPO, ARTIFACT)).size > 0, 'артефакт пуст или отсутствует');
});

test('--check (и режим по умолчанию): passthrough и exit 0', () => {
  for (const args of [['--check'], []]) {
    const result = run(args);
    assert.equal(result.code, 0, result.out);
    assert.ok(result.out.includes(PASSTHROUGH), 'нет строки passthrough: ' + result.out);
  }
});

test('--write при пустом манифесте: exit 1, причина, артефакт не изменён', () => {
  const before = fs.readFileSync(path.join(REPO, ARTIFACT));
  const result = run(['--write']);
  assert.equal(result.code, 1, result.out);
  assert.match(result.out, /нечего собирать/u);
  assert.ok(before.equals(fs.readFileSync(path.join(REPO, ARTIFACT))), 'артефакт перезаписан');
});

test('синтетика: два фрагмента, --check совпал байт-в-байт', () => withTemp((root) => {
  const built = synthetic(root);
  const result = run(['--check'], root);
  assert.equal(result.code, 0, result.out);
  assert.ok(result.out.includes('BUILD CLIENT: OK (2 фрагментов, ' + built.length + ' байт)'), result.out);
}));

test('синтетика: испорченный байт — exit 1 и первое смещение', () => withTemp((root) => {
  const broken = Buffer.from(synthetic(root));
  const offset = 3;
  broken[offset] = 0x78;
  fs.writeFileSync(path.join(root, ARTIFACT), broken);
  const result = run(['--check'], root);
  assert.equal(result.code, 1, result.out);
  assert.match(result.out, /РАСХОЖДЕНИЕ/u);
  assert.match(result.out, new RegExp('на смещении ' + offset + '\\b', 'u'), result.out);
}));

test('синтетика: --write пишет ровно склейку, затем --check зелёный', () => withTemp((root) => {
  const built = synthetic(root, { artifact: false });
  const written = run(['--write'], root);
  assert.equal(written.code, 0, written.out);
  assert.ok(fs.readFileSync(path.join(root, ARTIFACT)).equals(built), 'артефакт не равен склейке');
  assert.equal(run(['--check'], root).code, 0, '--check после --write не зелёный');
}));

test('ошибки манифеста: нет artifact, битый JSON, нет фрагмента, путь вне корня', () => {
  withTemp((root) => {
    synthetic(root);
    putManifest(root, { version: 1, fragments: [] });
    const result = run(['--check'], root);
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /artifact/u);
  });
  withTemp((root) => {
    synthetic(root);
    fs.writeFileSync(path.join(root, MANIFEST), '{ "version": 1, ');
    const result = run(['--check'], root);
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /JSON/u);
  });
  withTemp((root) => {
    synthetic(root);
    putManifest(root, { version: 1, artifact: ARTIFACT, fragments: ['src/nope.js'] });
    const result = run(['--check'], root);
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /не найден/u);
  });
  withTemp((root) => {
    synthetic(root);
    putManifest(root, { version: 1, artifact: ARTIFACT, fragments: ['../outside.js'] });
    const result = run(['--check'], root);
    assert.equal(result.code, 1, result.out);
    assert.match(result.out, /вне корня/u);
  });
});

test('passthrough: пустой манифест без артефакта — exit 1', () => withTemp((root) => {
  putManifest(root, { version: 1, artifact: ARTIFACT, fragments: [] });
  const result = run(['--check'], root);
  assert.equal(result.code, 1, result.out);
  assert.match(result.out, /не найден/u);
}));

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('CLIENT BUILD ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
