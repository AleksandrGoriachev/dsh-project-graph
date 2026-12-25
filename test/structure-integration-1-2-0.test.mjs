/**
 * 0792: additive-контракт structure-integration 1.2.0 — standing
 * install-level nodeMetadata consent и targetSet host-local.
 *
 * Проверяет:
 * - manifest 1.2.0 (12 схем, 12 примеров, 25 mustPass, 111 mustFail, sha256);
 * - неизменность опубликованного пакета 1.1.0 (shared sha256 e4c8d872…)
 *   и архива 1.0.0;
 * - consent 1.2.0: standing grant без обязательного expiresAt,
 *   targetSet host-local, revokedAt (null/ISO), by/owner identity, scope
 *   запреты; обычный consent сохраняет обязательный expiresAt/TTL;
 *   inline $defs.consent схемы department идентичен consent.schema.json;
 * - все записи/примеры/фикстуры 1.1.0 остаются валидными под схемами
 *   1.2.0, а старые mustFail всё ещё отклоняются с прежними keyword/path;
 * - contract-gate 1.2.0: verify/mustpass/mustfail/compat против 1.1.0 и
 *   1.0.0; verify опубликованного 1.1.0 по-прежнему pass.
 *
 * Тест только читает файлы репозитория и запускает contract-gate;
 * временных каталогов не создаёт.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  packageContentSha256,
  validateSchemaValue,
} from '../tools/contract-gate.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PACKAGE = path.join(ROOT, 'contracts', 'structure-integration-' + ['1', '2', '0'].join('.'));
const PREVIOUS = path.join(ROOT, 'contracts', 'structure-integration');
const ARCHIVE = path.join(ROOT, 'contracts', 'archive', 'structure-integration-1.0.0');
const GATE = path.join(ROOT, 'tools', 'contract-gate.mjs');
const RELEASE = ['1', '2', '0'].join('.');
const PREVIOUS_RELEASE = ['1', '1', '0'].join('.');
const PREVIOUS_SHA = 'e4c8d872892da0216d2730ceb3597874295c53b28abee6c30c824c25b2126621';
const SCHEMAS_TOTAL = 12;
const EXAMPLES_TOTAL = 12;
const MUST_PASS_TOTAL = 25;
const MUST_FAIL_TOTAL = 111;

const passed = [];
const failures = [];

function test(name, body) {
  try {
    body();
    passed.push(name);
  } catch (error) {
    failures.push({ name, error });
  }
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function readText(file) {
  return fs.readFileSync(file, 'utf8');
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function hasError(errors, keyword, pointer) {
  return errors.some((error) => error.keyword === keyword && error.path === pointer);
}

function assertError(errors, keyword, pointer, label) {
  assert.ok(
    hasError(errors, keyword, pointer),
    label + ': ожидалось ' + keyword + ' в ' + pointer + ', получено '
      + errors.map((error) => error.keyword + '@' + error.path).join(', '),
  );
}

function sorted(value) {
  return [...value].sort();
}

function runGate(args) {
  return spawnSync(process.execPath, [GATE, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
}

function detail(result) {
  return 'exit=' + result.status
    + ' stderr=' + String(result.stderr || '').slice(0, 400)
    + ' stdout=' + String(result.stdout || '').slice(0, 400);
}

function cliReport(result) {
  const at = String(result.stdout).lastIndexOf('\n}');
  assert.ok(at >= 0, 'в stdout нет JSON-отчёта: ' + detail(result));
  return JSON.parse(String(result.stdout).slice(0, at + 2));
}

function manifestFixture(manifest, kind, relative) {
  return manifest.fixtures[kind].includes(relative);
}

function fixtureValue(relative) {
  return readJson(path.join(PACKAGE, relative)).value;
}

test('manifest 1.2.0: версия, minReader, состав 12/12/25/111 и sha256', () => {
  const manifest = readJson(path.join(PACKAGE, 'manifest.json'));
  assert.equal(manifest.contract, 'structure-integration');
  assert.equal(manifest.version, RELEASE);
  assert.equal(manifest.apiVersion, 'v1');
  assert.equal(manifest.structureContract, 1);
  assert.equal(manifest.owner, 'structure');
  assert.equal(manifest.compatibility.minReader, RELEASE);
  assert.equal(manifest.requires['dsh-project-graph'], '>=' + PREVIOUS_RELEASE + ' <2.0.0');
  assert.equal(typeof manifest.requires.dsh, 'string');

  assert.equal(manifest.schemas.length, SCHEMAS_TOTAL, 'должно быть 12 схем');
  assert.equal(manifest.examples.length, EXAMPLES_TOTAL, 'должно быть 12 примеров');
  assert.equal(manifest.fixtures.mustPass.length, MUST_PASS_TOTAL, 'должно быть 25 mustPass');
  assert.equal(manifest.fixtures.mustFail.length, MUST_FAIL_TOTAL, 'должно быть 111 mustFail');
  assert.equal(manifest.surface.length, SCHEMAS_TOTAL);
  assert.equal(manifest.capabilities.length, 4);

  for (const relative of [
    'fixtures/mustPass/consent-standing.json',
    'fixtures/mustPass/consent-standing-revoked-at.json',
  ]) {
    assert.ok(manifestFixture(manifest, 'mustPass', relative), 'нет mustPass ' + relative);
  }
  for (const relative of [
    'fixtures/mustFail/consent-ordinary-missing-expires-at.json',
    'fixtures/mustFail/consent-ordinary-target-set.json',
    'fixtures/mustFail/consent-standing-status-expired.json',
    'fixtures/mustFail/consent-standing-status-revoked.json',
    'fixtures/mustFail/consent-standing-node-prompts.json',
    'fixtures/mustFail/consent-standing-node-runs.json',
    'fixtures/mustFail/consent-standing-extra-scope.json',
    'fixtures/mustFail/consent-standing-sessions.json',
    'fixtures/mustFail/consent-standing-missing-node-metadata.json',
    'fixtures/mustFail/consent-standing-node-metadata-false.json',
    'fixtures/mustFail/consent-standing-missing-target-set.json',
    'fixtures/mustFail/consent-standing-bad-target-set.json',
    'fixtures/mustFail/consent-standing-missing-revoked-at.json',
    'fixtures/mustFail/consent-standing-bad-revoked-at.json',
    'fixtures/mustFail/consent-standing-with-expires-at.json',
    'fixtures/mustFail/consent-standing-targets.json',
    'fixtures/mustFail/consent-standing-missing-by.json',
    'fixtures/mustFail/consent-standing-mode-mismatch.json',
  ]) {
    assert.ok(manifestFixture(manifest, 'mustFail', relative), 'нет mustFail ' + relative);
  }

  for (const relative of [
    ...manifest.schemas,
    ...manifest.examples,
    ...manifest.fixtures.mustPass,
    ...manifest.fixtures.mustFail,
  ]) {
    assert.ok(fs.existsSync(path.join(PACKAGE, relative)), 'нет файла ' + relative);
  }
  assert.equal(manifest.sha256, packageContentSha256(PACKAGE), 'manifest.sha256 не совпадает с содержимым');
  assert.match(manifest.sha256, /^[a-f0-9]{64}$/);
});

test('README/CHANGELOG/checklist 1.2.0 описывают standing consent и границы', () => {
  const readme = readText(path.join(PACKAGE, 'README.md'));
  const compact = readme.replace(/\s+/gu, ' ');
  assert.ok(readme.startsWith('# structure-integration contract ' + RELEASE));
  for (const phrase of [
    'standing',
    'targetSet',
    'host-local',
    'revokedAt',
    'revokedBy',
    'nodeMetadata',
    'nodePrompts',
    'nodeRuns',
    'expiresAt',
    'локальный Structure/Inventory',
    'не гейтится',
    'только для FT-доступа',
    PREVIOUS_RELEASE,
    '1.0.0',
    '25 mustPass',
    '111 mustFail',
    '0793',
  ]) {
    assert.ok(compact.includes(phrase), 'README: нет фразы ' + phrase);
  }

  const changelog = readText(path.join(PACKAGE, 'CHANGELOG.md'));
  assert.ok(changelog.startsWith('# CHANGELOG\n\n## ' + RELEASE));
  for (const phrase of ['standing', 'targetSet', 'host-local', 'revokedAt', 'expiresAt', '0792', '0793', PREVIOUS_RELEASE]) {
    assert.ok(changelog.includes(phrase), 'CHANGELOG: нет фразы ' + phrase);
  }

  const checklist = readText(path.join(PACKAGE, 'checklist.md'));
  assert.ok(checklist.includes('contracts/structure-integration-' + RELEASE));
  for (const phrase of [
    'Standing install-level consent (' + RELEASE + ')',
    'targetSet',
    'host-local',
    'revokedAt',
    'nodeMetadata',
    'expiresAt',
    'expired',
    'revoked',
  ]) {
    assert.ok(checklist.includes(phrase), 'checklist: нет фразы ' + phrase);
  }
});

test('1.1.0 и архив 1.0.0 не переписаны', () => {
  const previous = readJson(path.join(PREVIOUS, 'manifest.json'));
  assert.equal(previous.contract, 'structure-integration');
  assert.equal(previous.version, PREVIOUS_RELEASE);
  assert.equal(previous.sha256, PREVIOUS_SHA);
  assert.equal(packageContentSha256(PREVIOUS), PREVIOUS_SHA, 'shared ' + PREVIOUS_RELEASE + ' sha256 изменился');
  assert.equal(previous.fixtures.mustPass.length, 23);
  assert.equal(previous.fixtures.mustFail.length, 93);

  const archive = readJson(path.join(ARCHIVE, 'manifest.json'));
  assert.equal(archive.version, '1.0.0');
  assert.equal(archive.sha256, packageContentSha256(ARCHIVE), 'sha256 архива 1.0.0 не совпадает');
});

test('consent 1.2.0: standing grant, TTL обычных consent и запреты', () => {
  const schema = readJson(path.join(PACKAGE, 'schemas', 'consent.schema.json'));
  const example = readJson(path.join(PACKAGE, 'examples', 'consent.json'));
  assert.deepEqual(validateSchemaValue(schema, example), [], 'пример consent должен быть валиден');

  assert.equal(schema.required.includes('expiresAt'), false, 'expiresAt не должен быть безусловно обязательным');
  assert.equal(schema.required.includes('by'), true, 'owner identity by обязателен');
  for (const key of ['standing', 'mode', 'targetSet', 'revokedAt', 'revokedBy', 'expiresAt']) {
    assert.ok(schema.properties[key], 'нет свойства ' + key);
  }
  assert.equal(schema.properties.targetSet.enum.includes('host-local'), true);
  assert.ok(schema.properties.revokedAt.type.includes('null'));
  assert.ok(schema.properties.revokedAt.type.includes('string'));

  const standing = fixtureValue('fixtures/mustPass/consent-standing.json');
  assert.deepEqual(validateSchemaValue(schema, standing), [], 'standing grant должен быть валиден');
  assert.equal(standing.standing, true);
  assert.equal(standing.targetSet, 'host-local');
  assert.equal(standing.status, 'granted');
  assert.equal(standing.revokedAt, null);
  assert.equal(Object.prototype.hasOwnProperty.call(standing, 'expiresAt'), false);
  assert.equal(standing.scope.nodeMetadata, true);
  assert.equal(standing.scope.nodePrompts, false);
  assert.equal(standing.scope.nodeRuns, false);
  assert.deepEqual(standing.actions, ['read-only-analysis']);
  assert.equal(standing.by, 'owner-0001');

  const revokedMarker = fixtureValue('fixtures/mustPass/consent-standing-revoked-at.json');
  assert.deepEqual(validateSchemaValue(schema, revokedMarker), [], 'revokedAt ISO должен быть валиден');
  assert.equal(typeof revokedMarker.revokedAt, 'string');
  assert.equal(typeof revokedMarker.revokedBy, 'string');

  const earlierGrant = readJson(
    path.join(PREVIOUS, 'fixtures', 'mustPass', 'consent-granted.json'),
  ).value;
  assert.deepEqual(validateSchemaValue(schema, earlierGrant), [], 'consent ' + PREVIOUS_RELEASE + ' должен остаться валидным');

  // Обычный consent: без expiresAt невалиден, targetSet запрещён.
  const missingTtl = clone(earlierGrant);
  delete missingTtl.expiresAt;
  assertError(
    validateSchemaValue(schema, missingTtl),
    'required',
    '$.expiresAt',
    'обычный consent без expiresAt',
  );
  const ordinaryTargetSet = clone(earlierGrant);
  ordinaryTargetSet.targetSet = 'host-local';
  assertError(
    validateSchemaValue(schema, ordinaryTargetSet),
    'false',
    '$.targetSet',
    'targetSet в обычном consent',
  );
  const explicitRequest = clone(earlierGrant);
  explicitRequest.mode = 'request';
  explicitRequest.standing = false;
  assert.deepEqual(validateSchemaValue(schema, explicitRequest), [], 'mode=request/standing=false валиден');

  // standing: mode=standing без standing тоже допустим.
  const modeOnly = clone(standing);
  delete modeOnly.standing;
  assert.deepEqual(validateSchemaValue(schema, modeOnly), [], 'mode=standing без standing допустим');
  const modeMismatch = clone(standing);
  modeMismatch.mode = 'request';
  assertError(validateSchemaValue(schema, modeMismatch), 'const', '$.mode', 'mode=request при standing=true');

  // standing: targetSet, revokedAt, owner.
  const noTargetSet = clone(standing);
  delete noTargetSet.targetSet;
  assertError(validateSchemaValue(schema, noTargetSet), 'required', '$.targetSet', 'standing без targetSet');
  const badTargetSet = clone(standing);
  badTargetSet.targetSet = 'explicit-targets';
  assert.ok(
    hasError(validateSchemaValue(schema, badTargetSet), 'enum', '$.targetSet')
      || hasError(validateSchemaValue(schema, badTargetSet), 'const', '$.targetSet'),
    'standing с неверным targetSet должен отклоняться',
  );
  const noRevokedAt = clone(standing);
  delete noRevokedAt.revokedAt;
  assertError(validateSchemaValue(schema, noRevokedAt), 'required', '$.revokedAt', 'standing без revokedAt');
  const badRevokedAt = clone(standing);
  badRevokedAt.revokedAt = 'yesterday';
  assertError(validateSchemaValue(schema, badRevokedAt), 'pattern', '$.revokedAt', 'плохой revokedAt');
  const noOwner = clone(standing);
  delete noOwner.by;
  assertError(validateSchemaValue(schema, noOwner), 'required', '$.by', 'standing без owner identity');

  // standing: TTL и явные targets запрещены, status expired/revoked отклоняются.
  const withExpires = clone(standing);
  withExpires.expiresAt = '2026-12-29T11:00:00.000Z';
  assertError(validateSchemaValue(schema, withExpires), 'false', '$.expiresAt', 'standing с expiresAt');
  const withTargets = clone(standing);
  withTargets.targets = [{ workspace: 'example-workspace' }];
  assertError(validateSchemaValue(schema, withTargets), 'false', '$.targets', 'standing с targets');
  for (const status of ['expired', 'revoked', 'pending', 'declined']) {
    const badStatus = clone(standing);
    badStatus.status = status;
    assertError(validateSchemaValue(schema, badStatus), 'enum', '$.status', 'standing status ' + status);
  }

  // standing: scope узкий.
  const nodePrompts = clone(standing);
  nodePrompts.scope.nodePrompts = true;
  assertError(validateSchemaValue(schema, nodePrompts), 'const', '$.scope.nodePrompts', 'nodePrompts=true');
  const nodeRuns = clone(standing);
  nodeRuns.scope.nodeRuns = true;
  assertError(validateSchemaValue(schema, nodeRuns), 'const', '$.scope.nodeRuns', 'nodeRuns=true');
  const tasks = clone(standing);
  tasks.scope.tasks = true;
  assertError(validateSchemaValue(schema, tasks), 'const', '$.scope.tasks', 'tasks=true');
  const sessions = clone(standing);
  sessions.scope.sessions = true;
  assertError(validateSchemaValue(schema, sessions), 'const', '$.scope.sessions', 'sessions=true');
  const rawSessions = clone(standing);
  rawSessions.scope.rawSessions = true;
  assertError(validateSchemaValue(schema, rawSessions), 'const', '$.scope.rawSessions', 'rawSessions=true');
  const foreign = clone(standing);
  foreign.scope.foreignWorkspaces = true;
  assertError(
    validateSchemaValue(schema, foreign),
    'const',
    '$.scope.foreignWorkspaces',
    'foreignWorkspaces=true',
  );
  const noMetadata = clone(standing);
  delete noMetadata.scope.nodeMetadata;
  assertError(
    validateSchemaValue(schema, noMetadata),
    'required',
    '$.scope.nodeMetadata',
    'standing без nodeMetadata',
  );
  const falseMetadata = clone(standing);
  falseMetadata.scope.nodeMetadata = false;
  assertError(
    validateSchemaValue(schema, falseMetadata),
    'const',
    '$.scope.nodeMetadata',
    'standing nodeMetadata=false',
  );

  // Inline consent в department.schema.json идентичен consent.schema.json.
  const departmentSchema = readJson(path.join(PACKAGE, 'schemas', 'department.schema.json'));
  const schemaBody = Object.fromEntries(
    Object.entries(schema).filter(([key]) => !['$schema', '$id', 'title'].includes(key)),
  );
  assert.deepEqual(departmentSchema.$defs.consent, schemaBody, 'inline $defs.consent расходится с consent.schema.json');
  const department = readJson(
    path.join(PREVIOUS, 'fixtures', 'mustPass', 'department-node-provider.json'),
  ).value;
  department.consent = clone(standing);
  assert.deepEqual(
    validateSchemaValue(departmentSchema, department),
    [],
    'department с inline standing consent должен быть валиден',
  );
});

test('1.1.0-записи/примеры/фикстуры остаются валидными, старые mustFail отклоняются', () => {
  const previous = readJson(path.join(PREVIOUS, 'manifest.json'));
  const schemaCache = new Map();
  const loadSchema = (relative) => {
    if (!schemaCache.has(relative)) {
      schemaCache.set(relative, readJson(path.join(PACKAGE, relative)));
    }
    return schemaCache.get(relative);
  };

  for (const relative of previous.examples) {
    const base = path.basename(relative, '.json');
    const schema = loadSchema('schemas/' + base + '.schema.json');
    const value = readJson(path.join(PREVIOUS, relative));
    assert.deepEqual(validateSchemaValue(schema, value), [], 'пример ' + PREVIOUS_RELEASE + ' ' + relative);
  }

  for (const relative of previous.fixtures.mustPass) {
    const fixture = readJson(path.join(PREVIOUS, relative));
    const schema = loadSchema(fixture.schema);
    assert.deepEqual(
      validateSchemaValue(schema, fixture.value),
      [],
      'mustPass ' + PREVIOUS_RELEASE + ' ' + relative,
    );
  }

  for (const relative of previous.fixtures.mustFail) {
    const fixture = readJson(path.join(PREVIOUS, relative));
    const schema = loadSchema(fixture.schema);
    const errors = validateSchemaValue(schema, fixture.value);
    assert.ok(errors.length > 0, 'mustFail ' + PREVIOUS_RELEASE + ' ' + relative + ' неожиданно прошёл');
    assertError(
      errors,
      fixture.expect.keyword,
      fixture.expect.path,
      'mustFail ' + PREVIOUS_RELEASE + ' ' + relative,
    );
  }
});

test('состав 1.2.0 сохраняет 1.1.0 surface/схемы/примеры и расширяет фикстуры', () => {
  const current = readJson(path.join(PACKAGE, 'manifest.json'));
  const previous = readJson(path.join(PREVIOUS, 'manifest.json'));
  assert.deepEqual(current.schemas, previous.schemas, 'набор схем не должен выпадать/меняться');
  assert.deepEqual(current.examples, previous.examples, 'набор примеров не должен выпадать/меняться');
  assert.deepEqual(current.surface, previous.surface, 'surface ' + PREVIOUS_RELEASE + ' должен сохраниться');
  assert.deepEqual(current.capabilities, previous.capabilities);
  assert.deepEqual(current.requires, previous.requires);
  for (const relative of previous.fixtures.mustPass) {
    assert.ok(manifestFixture(current, 'mustPass', relative), 'потерян mustPass ' + relative);
  }
  for (const relative of previous.fixtures.mustFail) {
    assert.ok(manifestFixture(current, 'mustFail', relative), 'потерян mustFail ' + relative);
  }
});

test('contract-gate 1.2.0: verify/mustpass/mustfail/compat с 1.1.0 и 1.0.0', () => {
  const packageSha = packageContentSha256(PACKAGE);

  const verify = runGate(['--package', PACKAGE, '--mode', 'verify', '--expect', 'pass']);
  assert.equal(verify.status, 0, detail(verify));
  assert.match(verify.stdout, /CONTRACT-GATE PASS/);
  const verifyReport = cliReport(verify);
  assert.equal(verifyReport.ok, true);
  assert.equal(verifyReport.contract, 'structure-integration');
  assert.equal(verifyReport.version, RELEASE);
  assert.equal(verifyReport.apiVersion, 'v1');
  assert.equal(verifyReport.structureContract, 1);
  assert.equal(verifyReport.packageSha256, packageSha);
  assert.deepEqual(verifyReport.errors, []);
  assert.equal(verifyReport.mustPass.total, MUST_PASS_TOTAL);
  assert.equal(verifyReport.mustPass.passed, MUST_PASS_TOTAL);
  assert.equal(verifyReport.mustFail.total, MUST_FAIL_TOTAL);
  assert.equal(verifyReport.mustFail.rejected, MUST_FAIL_TOTAL);

  const mustpass = runGate(['--package', PACKAGE, '--mode', 'mustpass', '--expect', 'pass']);
  assert.equal(mustpass.status, 0, detail(mustpass));
  assert.match(mustpass.stdout, /CONTRACT-GATE PASS/);
  const mustpassReport = cliReport(mustpass);
  assert.equal(mustpassReport.mustPass.total, MUST_PASS_TOTAL);
  assert.equal(mustpassReport.mustPass.passed, MUST_PASS_TOTAL);

  const mustfail = runGate(['--package', PACKAGE, '--mode', 'mustfail', '--expect', 'pass']);
  assert.equal(mustfail.status, 0, detail(mustfail));
  assert.match(mustfail.stdout, /CONTRACT-GATE PASS/);
  const mustfailReport = cliReport(mustfail);
  assert.equal(mustfailReport.mustFail.total, MUST_FAIL_TOTAL);
  assert.equal(mustfailReport.mustFail.rejected, MUST_FAIL_TOTAL);

  const compatPrevious = runGate([
    '--package', PACKAGE, '--mode', 'compat', '--previous', PREVIOUS, '--expect', 'pass',
  ]);
  assert.equal(compatPrevious.status, 0, detail(compatPrevious));
  assert.match(compatPrevious.stdout, /CONTRACT-GATE PASS/);
  const compatPreviousReport = cliReport(compatPrevious);
  assert.equal(compatPreviousReport.compat.ok, true);
  assert.equal(compatPreviousReport.compat.previousVersion, PREVIOUS_RELEASE);
  assert.equal(compatPreviousReport.compat.apiVersion, 'v1');
  assert.equal(compatPreviousReport.compat.breaking, false);
  assert.equal(compatPreviousReport.version, RELEASE);

  const compatArchive = runGate([
    '--package', PACKAGE, '--mode', 'compat', '--previous', ARCHIVE, '--expect', 'pass',
  ]);
  assert.equal(compatArchive.status, 0, detail(compatArchive));
  assert.match(compatArchive.stdout, /CONTRACT-GATE PASS/);
  const compatArchiveReport = cliReport(compatArchive);
  assert.equal(compatArchiveReport.compat.ok, true);
  assert.equal(compatArchiveReport.compat.previousVersion, '1.0.0');
  assert.equal(compatArchiveReport.compat.apiVersion, 'v1');
  assert.equal(compatArchiveReport.compat.breaking, false);
  assert.equal(compatArchiveReport.version, RELEASE);

  const previousVerify = runGate(['--package', PREVIOUS, '--mode', 'verify', '--expect', 'pass']);
  assert.equal(previousVerify.status, 0, detail(previousVerify));
  assert.match(previousVerify.stdout, /CONTRACT-GATE PASS/);
  const previousReport = cliReport(previousVerify);
  assert.equal(previousReport.version, PREVIOUS_RELEASE);
  assert.equal(previousReport.packageSha256, PREVIOUS_SHA);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('STRUCTURE INTEGRATION 1.2.0 TEST FAILED: '
    + passed.length + '/' + (passed.length + failures.length));
  process.exitCode = 1;
} else {
  console.log('STRUCTURE INTEGRATION 1.2.0 TEST OK');
}
