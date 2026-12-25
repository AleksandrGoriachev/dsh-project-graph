/**
 * 0771: контракт structure-integration 1.1.0.
 *
 * Проверяет additive-изменения: node-ref, node-scoped consent/targets,
 * необязательный provider узла; валидность записей/примеров 1.0.0 под
 * схемами 1.1.0 и совместимость с архивом 1.0.0. Тест только читает файлы
 * репозитория и запускает contract-gate; временных каталогов не создаёт.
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
const PACKAGE = path.join(ROOT, 'contracts', 'structure-integration');
const ARCHIVE = path.join(ROOT, 'contracts', 'archive', 'structure-integration-1.0.0');
const GATE = path.join(ROOT, 'tools', 'contract-gate.mjs');
const CONTRACT_RELEASE = ['1', '1', '0'].join('.');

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

function manifestFixture(manifest, kind, relative) {
  return manifest.fixtures[kind].includes(relative);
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

test('manifest 1.1.0: версия, совместимость, surface, примеры и фикстуры', () => {
  const manifest = readJson(path.join(PACKAGE, 'manifest.json'));
  assert.equal(manifest.contract, 'structure-integration');
  assert.equal(manifest.version, CONTRACT_RELEASE);
  assert.equal(manifest.apiVersion, 'v1');
  assert.equal(manifest.structureContract, 1);
  assert.equal(manifest.compatibility.minReader, CONTRACT_RELEASE);
  assert.ok(manifest.schemas.includes('schemas/node-ref.schema.json'));
  assert.ok(manifest.examples.includes('examples/node-ref.json'));
  assert.ok(manifest.surface.includes('node-ref'));
  for (const relative of [
    'fixtures/mustPass/node-ref-minimal.json',
    'fixtures/mustPass/node-ref-full.json',
    'fixtures/mustPass/consent-node-targets.json',
    'fixtures/mustPass/department-node-provider.json',
  ]) {
    assert.ok(manifestFixture(manifest, 'mustPass', relative), 'нет mustPass ' + relative);
  }
  for (const relative of [
    'fixtures/mustFail/node-ref-missing-config-sha.json',
    'fixtures/mustFail/node-ref-extra-field.json',
    'fixtures/mustFail/node-ref-bad-sha.json',
    'fixtures/mustFail/consent-targets-missing-workspace.json',
    'fixtures/mustFail/consent-targets-extra-field.json',
    'fixtures/mustFail/consent-targets-empty.json',
    'fixtures/mustFail/department-node-provider-type.json',
  ]) {
    assert.ok(manifestFixture(manifest, 'mustFail', relative), 'нет mustFail ' + relative);
  }
  assert.equal(manifest.sha256, packageContentSha256(PACKAGE), 'manifest.sha256 не совпадает с содержимым');
});

test('архив 1.0.0 сохранён и его sha256 действителен', () => {
  const manifest = readJson(path.join(ARCHIVE, 'manifest.json'));
  assert.equal(manifest.version, '1.0.0');
  assert.equal(manifest.apiVersion, 'v1');
  assert.equal(manifest.structureContract, 1);
  assert.equal(manifest.compatibility.minReader, '1.0.0');
  assert.equal(manifest.sha256, packageContentSha256(ARCHIVE), 'sha256 архива 1.0.0 не совпадает');
});

test('node-ref: валидные проекции и отказ на отсутствие/лишние поля/хэши', () => {
  const schema = readJson(path.join(PACKAGE, 'schemas', 'node-ref.schema.json'));
  assert.deepEqual(validateSchemaValue(schema, readJson(path.join(PACKAGE, 'examples', 'node-ref.json'))), []);
  const minimal = readJson(path.join(PACKAGE, 'fixtures', 'mustPass', 'node-ref-minimal.json')).value;
  const full = readJson(path.join(PACKAGE, 'fixtures', 'mustPass', 'node-ref-full.json')).value;
  assert.deepEqual(validateSchemaValue(schema, minimal), []);
  assert.deepEqual(validateSchemaValue(schema, full), []);
  assert.equal(schema.additionalProperties, false);
  for (const optional of ['folder', 'uid', 'role']) {
    assert.equal(schema.required.includes(optional), false, optional + ' не должен быть обязательным');
  }

  const missing = clone(minimal);
  delete missing.configSha256;
  assertError(validateSchemaValue(schema, missing), 'required', '$.configSha256', 'нет configSha256');

  for (const forbidden of ['consentId', 'runId', 'actorContext', 'prompt']) {
    const extra = clone(minimal);
    extra[forbidden] = 'forbidden';
    assertError(
      validateSchemaValue(schema, extra),
      'additionalProperties',
      '$.' + forbidden,
      'лишнее поле ' + forbidden,
    );
  }

  const badSha = clone(minimal);
  badSha.promptSha256 = 'not-a-sha';
  assertError(validateSchemaValue(schema, badSha), 'pattern', '$.promptSha256', 'плохой promptSha256');

  const badTemplateSha = clone(minimal);
  badTemplateSha.templateSha256 = 'ABCDEF';
  assertError(validateSchemaValue(schema, badTemplateSha), 'pattern', '$.templateSha256', 'плохой templateSha256');

  const badFolder = clone(full);
  badFolder.folder = '/absolute/department';
  assertError(validateSchemaValue(schema, badFolder), 'pattern', '$.folder', 'абсолютный folder');

  const badRole = clone(full);
  badRole.role = 'Analyst';
  assertError(validateSchemaValue(schema, badRole), 'pattern', '$.role', 'плохой role');

  const badVersion = clone(minimal);
  badVersion.departmentVersion = '1.2';
  assertError(validateSchemaValue(schema, badVersion), 'pattern', '$.departmentVersion', 'плохой departmentVersion');

  const badProvider = clone(minimal);
  badProvider.provider = 1;
  assertError(validateSchemaValue(schema, badProvider), 'type', '$.provider', 'плохой provider');
});

test('consent: node-scope/targets валидны и не ослабляют старые запреты', () => {
  const schema = readJson(path.join(PACKAGE, 'schemas', 'consent.schema.json'));
  const example = readJson(path.join(PACKAGE, 'examples', 'consent.json'));
  assert.deepEqual(validateSchemaValue(schema, example), [], 'старый consent 1.0.0 должен остаться валидным');
  const extended = readJson(path.join(PACKAGE, 'fixtures', 'mustPass', 'consent-node-targets.json')).value;
  assert.deepEqual(validateSchemaValue(schema, extended), []);

  assert.equal(schema.required.includes('targets'), false, 'targets не обязателен');
  assert.equal(schema.properties.scope.required.includes('nodeMetadata'), false);
  assert.equal(schema.properties.scope.required.includes('nodePrompts'), false);
  assert.equal(schema.properties.scope.required.includes('nodeRuns'), false);

  for (const field of ['nodeMetadata', 'nodePrompts', 'nodeRuns']) {
    const badType = clone(extended);
    badType.scope[field] = 'yes';
    assertError(validateSchemaValue(schema, badType), 'type', '$.scope.' + field, 'тип ' + field);
  }

  const missingWorkspace = clone(example);
  missingWorkspace.targets = [{ departmentId: 'example-department', nodeId: 'analyst' }];
  assertError(
    validateSchemaValue(schema, missingWorkspace),
    'required',
    '$.targets[0].workspace',
    'targets без workspace',
  );

  const extraTargetField = clone(example);
  extraTargetField.targets = [{ workspace: 'example-workspace', extra: true }];
  assertError(
    validateSchemaValue(schema, extraTargetField),
    'additionalProperties',
    '$.targets[0].extra',
    'лишнее поле target',
  );

  const emptyTargets = clone(example);
  emptyTargets.targets = [];
  assertError(validateSchemaValue(schema, emptyTargets), 'minItems', '$.targets', 'пустой targets');

  const foreign = clone(example);
  foreign.scope.foreignWorkspaces = true;
  assertError(validateSchemaValue(schema, foreign), 'const', '$.scope.foreignWorkspaces', 'foreignWorkspaces=true');

  const sessions = clone(example);
  sessions.scope.sessions = true;
  assertError(validateSchemaValue(schema, sessions), 'const', '$.scope.sessions', 'sessions=true');
});

test('department: provider и inline node-scope/targets additive, старый пример валиден', () => {
  const schema = readJson(path.join(PACKAGE, 'schemas', 'department.schema.json'));
  const example = readJson(path.join(PACKAGE, 'examples', 'department.json'));
  assert.deepEqual(validateSchemaValue(schema, example), [], 'старый department 1.0.0 должен остаться валидным');
  const extended = readJson(path.join(PACKAGE, 'fixtures', 'mustPass', 'department-node-provider.json')).value;
  assert.deepEqual(validateSchemaValue(schema, extended), []);

  assert.equal(schema.$defs.node.required.includes('provider'), false, 'provider не обязателен');
  assert.equal(schema.$defs.consent.required.includes('targets'), false, 'inline targets не обязателен');
  assert.equal(schema.$defs.consent.properties.scope.required.includes('nodePrompts'), false);
  assert.equal(schema.$defs.consent.properties.scope.required.includes('nodeMetadata'), false);
  assert.equal(schema.$defs.consent.properties.scope.required.includes('nodeRuns'), false);

  const badProviderType = clone(example);
  badProviderType.template.nodes[0].provider = 42;
  assertError(
    validateSchemaValue(schema, badProviderType),
    'type',
    '$.template.nodes[0].provider',
    'provider не строка',
  );

  const emptyProvider = clone(example);
  emptyProvider.template.nodes[0].provider = '';
  assertError(
    validateSchemaValue(schema, emptyProvider),
    'minLength',
    '$.template.nodes[0].provider',
    'пустой provider',
  );

  const badScope = clone(extended);
  badScope.consent.scope.nodePrompts = 'yes';
  assertError(
    validateSchemaValue(schema, badScope),
    'type',
    '$.consent.scope.nodePrompts',
    'inline nodePrompts не boolean',
  );

  const missingWorkspace = clone(extended);
  missingWorkspace.consent.targets = [{ departmentId: 'example-department' }];
  assertError(
    validateSchemaValue(schema, missingWorkspace),
    'required',
    '$.consent.targets[0].workspace',
    'inline targets без workspace',
  );

  const extraField = clone(extended);
  extraField.consent.targets = [{ workspace: 'example-workspace', extra: true }];
  assertError(
    validateSchemaValue(schema, extraField),
    'additionalProperties',
    '$.consent.targets[0].extra',
    'лишнее поле inline target',
  );

  const emptyTargets = clone(extended);
  emptyTargets.consent.targets = [];
  assertError(
    validateSchemaValue(schema, emptyTargets),
    'minItems',
    '$.consent.targets',
    'пустой inline targets',
  );
});

test('записи и примеры 1.0.0 остаются валидными, старые mustFail всё ещё отклоняются', () => {
  const archive = readJson(path.join(ARCHIVE, 'manifest.json'));
  const schemaCache = new Map();
  const currentSchema = (relative) => {
    if (!schemaCache.has(relative)) {
      schemaCache.set(relative, readJson(path.join(PACKAGE, relative)));
    }
    return schemaCache.get(relative);
  };

  for (const relative of archive.examples) {
    const base = path.basename(relative, '.json');
    const schema = currentSchema('schemas/' + base + '.schema.json');
    const value = readJson(path.join(ARCHIVE, relative));
    assert.deepEqual(validateSchemaValue(schema, value), [], 'пример 1.0.0 ' + relative);
  }

  for (const relative of archive.fixtures.mustPass) {
    const fixture = readJson(path.join(ARCHIVE, relative));
    const schema = currentSchema(fixture.schema);
    assert.deepEqual(
      validateSchemaValue(schema, fixture.value),
      [],
      'mustPass 1.0.0 ' + relative,
    );
  }

  for (const relative of archive.fixtures.mustFail) {
    const fixture = readJson(path.join(ARCHIVE, relative));
    const schema = currentSchema(fixture.schema);
    const errors = validateSchemaValue(schema, fixture.value);
    assert.ok(errors.length > 0, 'mustFail 1.0.0 ' + relative + ' неожиданно прошёл');
    assertError(
      errors,
      fixture.expect.keyword,
      fixture.expect.path,
      'mustFail 1.0.0 ' + relative,
    );
  }
});

test('contract-gate: verify/mustpass/mustfail/compat против архива 1.0.0', () => {
  const manifest = readJson(path.join(PACKAGE, 'manifest.json'));
  const mustPassTotal = manifest.fixtures.mustPass.length;
  const mustFailTotal = manifest.fixtures.mustFail.length;

  const verify = runGate(['--package', PACKAGE, '--mode', 'verify', '--expect', 'pass']);
  assert.equal(verify.status, 0, detail(verify));
  assert.match(verify.stdout, /CONTRACT-GATE PASS/);
  const verifyReport = cliReport(verify);
  assert.equal(verifyReport.ok, true);
  assert.equal(verifyReport.version, CONTRACT_RELEASE);
  assert.equal(verifyReport.mustPass.total, mustPassTotal);
  assert.equal(verifyReport.mustPass.passed, mustPassTotal);
  assert.equal(verifyReport.mustFail.total, mustFailTotal);
  assert.equal(verifyReport.mustFail.rejected, mustFailTotal);
  assert.equal(verifyReport.packageSha256, packageContentSha256(PACKAGE));

  const mustpass = runGate(['--package', PACKAGE, '--mode', 'mustpass', '--expect', 'pass']);
  assert.equal(mustpass.status, 0, detail(mustpass));
  assert.match(mustpass.stdout, /CONTRACT-GATE PASS/);
  const mustpassReport = cliReport(mustpass);
  assert.equal(mustpassReport.mustPass.total, mustPassTotal);
  assert.equal(mustpassReport.mustPass.passed, mustPassTotal);

  const mustfail = runGate(['--package', PACKAGE, '--mode', 'mustfail', '--expect', 'pass']);
  assert.equal(mustfail.status, 0, detail(mustfail));
  assert.match(mustfail.stdout, /CONTRACT-GATE PASS/);
  const mustfailReport = cliReport(mustfail);
  assert.equal(mustfailReport.mustFail.total, mustFailTotal);
  assert.equal(mustfailReport.mustFail.rejected, mustFailTotal);

  const compat = runGate([
    '--package', PACKAGE, '--mode', 'compat', '--previous', ARCHIVE, '--expect', 'pass',
  ]);
  assert.equal(compat.status, 0, detail(compat));
  assert.match(compat.stdout, /CONTRACT-GATE PASS/);
  const compatReport = cliReport(compat);
  assert.equal(compatReport.compat.ok, true);
  assert.equal(compatReport.compat.previousVersion, '1.0.0');
  assert.equal(compatReport.compat.apiVersion, 'v1');
  assert.equal(compatReport.compat.breaking, false);
  assert.equal(compatReport.version, CONTRACT_RELEASE);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('STRUCTURE-INTEGRATION 1.1.0 TEST FAILED: '
    + passed.length + '/' + (passed.length + failures.length));
  process.exitCode = 1;
} else {
  console.log('STRUCTURE-INTEGRATION 1.1.0 TEST OK');
}
