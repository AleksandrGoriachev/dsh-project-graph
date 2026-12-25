/**
 * 0776: structure-integration 1.1.0 addendum — node-inventory, targets
 * nodeId requires departmentId, README API/consent decisions.
 *
 * Проверяет новую surface-схему node-inventory и её фикстуры, зависимость
 * targets в consent и department, совместимость старых записей и архива
 * 1.0.0, а также прогоняет contract-gate (verify/mustpass/mustfail/compat).
 * Тест только читает файлы репозитория и запускает gate; временных
 * каталогов не создаёт.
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

test('manifest 1.1.0: node-inventory объявлен в schemas/examples/fixtures/surface', () => {
  const manifest = readJson(path.join(PACKAGE, 'manifest.json'));
  assert.equal(manifest.version, CONTRACT_RELEASE);
  assert.equal(manifest.apiVersion, 'v1');
  assert.equal(manifest.structureContract, 1);
  assert.equal(manifest.compatibility.minReader, CONTRACT_RELEASE);
  assert.ok(manifest.schemas.includes('schemas/node-inventory.schema.json'));
  assert.ok(manifest.examples.includes('examples/node-inventory.json'));
  assert.ok(manifest.surface.includes('node-inventory'));
  assert.ok(manifest.surface.includes('node-ref'));
  assert.equal(manifest.schemas.includes('schemas/library-entry.schema.json'), false);
  assert.equal(manifest.examples.includes('examples/library-entry.json'), false);
  for (const relative of [
    'fixtures/mustPass/node-inventory-full.json',
    'fixtures/mustPass/node-inventory-minimal.json',
    'fixtures/mustPass/consent-targets-node-department.json',
    'fixtures/mustPass/department-consent-targets-node-department.json',
  ]) {
    assert.ok(manifestFixture(manifest, 'mustPass', relative), 'нет mustPass ' + relative);
  }
  for (const relative of [
    'fixtures/mustFail/node-inventory-missing-generated-at.json',
    'fixtures/mustFail/node-inventory-extra-field.json',
    'fixtures/mustFail/node-inventory-evaluable-without-class-id.json',
    'fixtures/mustFail/node-inventory-evaluable-without-provider.json',
    'fixtures/mustFail/node-inventory-library-extra-field.json',
    'fixtures/mustFail/node-inventory-library-missing-role.json',
    'fixtures/mustFail/consent-targets-node-without-department.json',
    'fixtures/mustFail/department-consent-targets-node-without-department.json',
  ]) {
    assert.ok(manifestFixture(manifest, 'mustFail', relative), 'нет mustFail ' + relative);
  }
  assert.equal(manifest.sha256, packageContentSha256(PACKAGE), 'manifest.sha256 не совпадает с содержимым');
});

test('node-inventory schema: корень, nodes[], libraryEntries[] и $defs.libraryEntry', () => {
  const schema = readJson(path.join(PACKAGE, 'schemas', 'node-inventory.schema.json'));
  const nodeRef = readJson(path.join(PACKAGE, 'schemas', 'node-ref.schema.json'));
  assert.equal(schema.type, 'object');
  assert.equal(schema.additionalProperties, false);
  assert.deepEqual(sorted(schema.required), sorted(['generatedAt', 'workspace', 'nodes', 'libraryEntries']));
  assert.equal(schema.properties.generatedAt.type, 'string');
  assert.equal(schema.properties.generatedAt.minLength, 1);
  assert.equal(schema.properties.workspace.type, 'string');
  assert.equal(schema.properties.workspace.minLength, 1);
  assert.equal(schema.properties.nodes.type, 'array');
  assert.equal(schema.properties.libraryEntries.type, 'array');

  const node = schema.properties.nodes.items;
  assert.equal(node.type, 'object');
  assert.equal(node.additionalProperties, false);
  assert.deepEqual(sorted(node.required), sorted([
    'workspace',
    'departmentId',
    'departmentVersion',
    'nodeId',
    'classIdDeclared',
    'classIdDerived',
    'classIdMismatch',
    'evaluable',
    'skipReason',
    'modelStatus',
  ]));
  for (const optional of ['classId', 'provider', 'model', 'agentPreset', 'promptSha256',
    'templateSha256', 'artifactSha256', 'configSha256', 'folder', 'uid', 'role']) {
    assert.equal(node.required.includes(optional), false, optional + ' не должен быть обязательным');
  }
  for (const shared of ['workspace', 'departmentId', 'departmentVersion', 'nodeId', 'classId',
    'provider', 'model', 'agentPreset', 'promptSha256', 'templateSha256',
    'artifactSha256', 'configSha256', 'folder', 'uid', 'role']) {
    assert.deepEqual(
      node.properties[shared],
      nodeRef.properties[shared],
      'node-inventory.' + shared + ' должен совпадать с node-ref',
    );
  }
  assert.ok(Array.isArray(node.properties.classIdDerived.type));
  assert.ok(node.properties.classIdDerived.type.includes('string'));
  assert.ok(node.properties.classIdDerived.type.includes('null'));
  assert.equal(node.properties.classIdDerived.pattern, nodeRef.properties.classId.pattern);
  assert.equal(node.properties.classIdDeclared.pattern, nodeRef.properties.classId.pattern);
  assert.equal(node.properties.classIdMismatch.type, 'boolean');
  assert.equal(node.properties.evaluable.type, 'boolean');
  assert.ok(Array.isArray(node.properties.skipReason.type));
  assert.ok(node.properties.skipReason.type.includes('string'));
  assert.ok(node.properties.skipReason.type.includes('null'));
  assert.equal(node.properties.modelStatus.type, 'string');
  assert.equal(node.properties.modelStatus.minLength, 1);

  assert.deepEqual(node.if.required, ['evaluable']);
  assert.equal(node.if.properties.evaluable.const, true);
  assert.deepEqual(sorted(node.then.required), sorted([
    'classId',
    'provider',
    'model',
    'agentPreset',
    'promptSha256',
    'templateSha256',
    'artifactSha256',
    'configSha256',
  ]));

  assert.equal(schema.properties.libraryEntries.items.$ref, '#/$defs/libraryEntry');
  const entry = schema.$defs.libraryEntry;
  assert.equal(entry.type, 'object');
  assert.equal(entry.additionalProperties, false);
  assert.deepEqual(sorted(entry.required), sorted([
    'departmentId',
    'departmentVersion',
    'nodeId',
    'classId',
    'role',
    'model',
    'agentPreset',
    'promptSha256',
    'templateSha256',
    'artifactSha256',
    'evaluable',
    'skipReason',
  ]));
  assert.equal(entry.required.includes('provider'), false);
  assert.equal(entry.properties.provider.type, 'string');
  assert.equal(entry.properties.provider.minLength, 1);
  assert.ok(Array.isArray(entry.properties.skipReason.type));
  assert.ok(entry.properties.skipReason.type.includes('null'));
  assert.equal(JSON.stringify(schema).includes('nodeConfigSha256'), false);
});

test('node-inventory: пример, mustPass и отсутствие nodeRef-полей при evaluable:false', () => {
  const schema = readJson(path.join(PACKAGE, 'schemas', 'node-inventory.schema.json'));
  const example = readJson(path.join(PACKAGE, 'examples', 'node-inventory.json'));
  assert.deepEqual(validateSchemaValue(schema, example), []);
  const full = readJson(path.join(PACKAGE, 'fixtures', 'mustPass', 'node-inventory-full.json')).value;
  const minimal = readJson(path.join(PACKAGE, 'fixtures', 'mustPass', 'node-inventory-minimal.json')).value;
  assert.deepEqual(validateSchemaValue(schema, full), []);
  assert.deepEqual(validateSchemaValue(schema, minimal), []);
  assert.ok(full.nodes.some((node) => node.evaluable === true));
  assert.ok(full.nodes.some((node) => node.evaluable === false));
  const evaluableNode = full.nodes.find((node) => node.evaluable === true);
  for (const field of ['classId', 'provider', 'model', 'agentPreset', 'promptSha256',
    'templateSha256', 'artifactSha256', 'configSha256']) {
    assert.ok(Object.prototype.hasOwnProperty.call(evaluableNode, field), 'нет ' + field + ' у evaluable-узла');
  }
  const libraryWithProvider = full.libraryEntries.find((entry) => Object.prototype.hasOwnProperty.call(entry, 'provider'));
  const libraryWithoutProvider = full.libraryEntries.find((entry) => !Object.prototype.hasOwnProperty.call(entry, 'provider'));
  assert.ok(libraryWithProvider, 'нужен libraryEntry с provider');
  assert.ok(libraryWithoutProvider, 'нужен libraryEntry без provider');

  const nullSkip = clone(full);
  nullSkip.nodes[1].skipReason = null;
  assert.deepEqual(validateSchemaValue(schema, nullSkip), [], 'skipReason:null должен быть валиден');
  const nullDerived = clone(full);
  nullDerived.nodes[1].classIdDerived = null;
  assert.deepEqual(validateSchemaValue(schema, nullDerived), [], 'classIdDerived:null должен быть валиден');
});

test('node-inventory: отказы на обязательные поля, лишние поля, nodeRef и libraryEntry', () => {
  const schema = readJson(path.join(PACKAGE, 'schemas', 'node-inventory.schema.json'));
  const base = readJson(path.join(PACKAGE, 'fixtures', 'mustPass', 'node-inventory-full.json')).value;
  const fixture = (name, mutate, keyword, pointer, label) => {
    const value = clone(base);
    mutate(value);
    assertError(validateSchemaValue(schema, value), keyword, pointer, label);
  };
  fixture('нет generatedAt', (value) => { delete value.generatedAt; }, 'required', '$.generatedAt', 'нет generatedAt');
  fixture('нет nodes', (value) => { delete value.nodes; }, 'required', '$.nodes', 'нет nodes');
  fixture('нет libraryEntries', (value) => { delete value.libraryEntries; }, 'required', '$.libraryEntries', 'нет libraryEntries');
  fixture('лишнее корневое поле', (value) => { value.nodeConfigSha256 = 'a'.repeat(64); }, 'additionalProperties', '$.nodeConfigSha256', 'лишнее корневое поле');
  fixture('нет modelStatus', (value) => { delete value.nodes[0].modelStatus; }, 'required', '$.nodes[0].modelStatus', 'нет modelStatus');
  fixture('лишнее поле узла', (value) => { value.nodes[0].consentId = 'consent-1'; }, 'additionalProperties', '$.nodes[0].consentId', 'лишнее поле узла');
  fixture('evaluable без classId', (value) => { delete value.nodes[0].classId; }, 'required', '$.nodes[0].classId', 'evaluable без classId');
  fixture('evaluable без provider', (value) => { delete value.nodes[0].provider; }, 'required', '$.nodes[0].provider', 'evaluable без provider');
  fixture('evaluable без configSha256', (value) => { delete value.nodes[0].configSha256; }, 'required', '$.nodes[0].configSha256', 'evaluable без configSha256');
  fixture('плохой promptSha256', (value) => { value.nodes[0].promptSha256 = 'not-a-sha'; }, 'pattern', '$.nodes[0].promptSha256', 'плохой promptSha256');
  fixture('плохой classIdDerived', (value) => { value.nodes[0].classIdDerived = 'Analyst'; }, 'pattern', '$.nodes[0].classIdDerived', 'плохой classIdDerived');
  fixture('пустой modelStatus', (value) => { value.nodes[0].modelStatus = ''; }, 'minLength', '$.nodes[0].modelStatus', 'пустой modelStatus');
  fixture('тип skipReason', (value) => { value.nodes[1].skipReason = 42; }, 'type', '$.nodes[1].skipReason', 'тип skipReason');
  fixture('лишнее поле libraryEntry', (value) => { value.libraryEntries[0].nodeConfigSha256 = 'a'.repeat(64); }, 'additionalProperties', '$.libraryEntries[0].nodeConfigSha256', 'лишнее поле libraryEntry');
  fixture('нет role у libraryEntry', (value) => { delete value.libraryEntries[0].role; }, 'required', '$.libraryEntries[0].role', 'нет role у libraryEntry');
  fixture('плохой departmentVersion libraryEntry', (value) => { value.libraryEntries[0].departmentVersion = '1.2'; }, 'pattern', '$.libraryEntries[0].departmentVersion', 'плохой departmentVersion libraryEntry');

  const manifest = readJson(path.join(PACKAGE, 'manifest.json'));
  for (const relative of manifest.fixtures.mustFail) {
    const f = readJson(path.join(PACKAGE, relative));
    if (f.schema !== 'schemas/node-inventory.schema.json') continue;
    const errors = validateSchemaValue(schema, f.value);
    assert.ok(errors.length > 0, relative + ' неожиданно прошёл');
    assertError(errors, f.expect.keyword, f.expect.path, relative);
  }
});

test('targets: nodeId требует departmentId в consent и department, старые записи валидны', () => {
  const consent = readJson(path.join(PACKAGE, 'schemas', 'consent.schema.json'));
  const department = readJson(path.join(PACKAGE, 'schemas', 'department.schema.json'));
  const consentExample = readJson(path.join(PACKAGE, 'examples', 'consent.json'));
  assert.deepEqual(validateSchemaValue(consent, consentExample), [], 'старый consent без targets валиден');
  const consentExtended = readJson(path.join(PACKAGE, 'fixtures', 'mustPass', 'consent-node-targets.json')).value;
  assert.deepEqual(validateSchemaValue(consent, consentExtended), []);
  const consentPair = readJson(path.join(PACKAGE, 'fixtures', 'mustPass', 'consent-targets-node-department.json')).value;
  assert.deepEqual(validateSchemaValue(consent, consentPair), []);

  const consentTargets = consent.properties.targets.items;
  assert.deepEqual(consentTargets.required, ['workspace']);
  assert.deepEqual(consentTargets.if.required, ['nodeId']);
  assert.deepEqual(consentTargets.then.required, ['departmentId']);
  assert.equal(Object.prototype.hasOwnProperty.call(consentTargets.properties, 'departmentVersion'), false);
  const consentBad = clone(consentExample);
  consentBad.targets = [{ workspace: 'example-workspace', nodeId: 'analyst' }];
  assertError(
    validateSchemaValue(consent, consentBad),
    'required',
    '$.targets[0].departmentId',
    'consent nodeId без departmentId',
  );

  const deptExample = readJson(path.join(PACKAGE, 'examples', 'department.json'));
  assert.deepEqual(validateSchemaValue(department, deptExample), [], 'старый department валиден');
  const deptProvider = readJson(path.join(PACKAGE, 'fixtures', 'mustPass', 'department-node-provider.json')).value;
  assert.deepEqual(validateSchemaValue(department, deptProvider), []);
  const deptPair = readJson(path.join(PACKAGE, 'fixtures', 'mustPass', 'department-consent-targets-node-department.json')).value;
  assert.deepEqual(validateSchemaValue(department, deptPair), []);
  const inlineTargets = department.$defs.consent.properties.targets.items;
  assert.deepEqual(inlineTargets.required, ['workspace']);
  assert.deepEqual(inlineTargets.if.required, ['nodeId']);
  assert.deepEqual(inlineTargets.then.required, ['departmentId']);
  assert.equal(Object.prototype.hasOwnProperty.call(inlineTargets.properties, 'departmentVersion'), false);
  const deptBad = clone(deptProvider);
  deptBad.consent.targets = [{ workspace: 'example-workspace', nodeId: 'orchestrator' }];
  assertError(
    validateSchemaValue(department, deptBad),
    'required',
    '$.consent.targets[0].departmentId',
    'department inline nodeId без departmentId',
  );
});

test('совместимость: 1.0.0-записи, node-ref и архив 1.0.0 остаются валидными', () => {
  const archive = readJson(path.join(ARCHIVE, 'manifest.json'));
  assert.equal(archive.version, '1.0.0');
  assert.equal(archive.sha256, packageContentSha256(ARCHIVE), 'sha256 архива 1.0.0 не совпадает');

  const schemaCache = new Map();
  const currentSchema = (relative) => {
    if (!schemaCache.has(relative)) {
      schemaCache.set(relative, readJson(path.join(PACKAGE, relative)));
    }
    return schemaCache.get(relative);
  };
  for (const relative of archive.examples) {
    const base = path.basename(relative, '.json');
    const value = readJson(path.join(ARCHIVE, relative));
    assert.deepEqual(
      validateSchemaValue(currentSchema('schemas/' + base + '.schema.json'), value),
      [],
      'пример 1.0.0 ' + relative,
    );
  }
  for (const relative of archive.fixtures.mustPass) {
    const f = readJson(path.join(ARCHIVE, relative));
    assert.deepEqual(validateSchemaValue(currentSchema(f.schema), f.value), [], 'mustPass 1.0.0 ' + relative);
  }
  for (const relative of archive.fixtures.mustFail) {
    const f = readJson(path.join(ARCHIVE, relative));
    const errors = validateSchemaValue(currentSchema(f.schema), f.value);
    assert.ok(errors.length > 0, 'mustFail 1.0.0 ' + relative + ' неожиданно прошёл');
    assertError(errors, f.expect.keyword, f.expect.path, 'mustFail 1.0.0 ' + relative);
  }

  const nodeRef = currentSchema('schemas/node-ref.schema.json');
  for (const relative of ['fixtures/mustPass/node-ref-full.json', 'fixtures/mustPass/node-ref-minimal.json']) {
    const f = readJson(path.join(PACKAGE, relative));
    assert.deepEqual(validateSchemaValue(nodeRef, f.value), [], relative);
  }
  const refExample = readJson(path.join(PACKAGE, 'examples', 'node-ref.json'));
  assert.deepEqual(validateSchemaValue(nodeRef, refExample), [], 'examples/node-ref.json');
});

test('README/checklist/CHANGELOG: node-inventory, targets и решения API/consent', () => {
  const readme = fs.readFileSync(path.join(PACKAGE, 'README.md'), 'utf8');
  for (const token of [
    '12 JSON-схем',
    'node-inventory',
    'node-inventory.schema.json',
    'nodes[]',
    'libraryEntries[]',
    '$defs.libraryEntry',
    'structure.inventory.v1',
    'listTargets',
    'inventoryNodes',
    'snapshotNode',
    'getNodeEvaluationContext',
    'expiresAt',
    '24 час',
    'nodeMetadata',
    'nodePrompts',
    'nodeRuns',
    'foreignWorkspaces',
    'model-ambiguous',
    'model-unresolved',
    'model-unavailable',
    'nodeConfigSha256',
    'baseline.sha256',
    'nodeId',
    'departmentId',
    'default deny',
  ]) {
    assert.ok(readme.includes(token), 'README не содержит ' + token);
  }
  const checklist = fs.readFileSync(path.join(PACKAGE, 'checklist.md'), 'utf8');
  for (const token of ['node-inventory', 'structure.inventory.v1', 'nodeId', 'departmentId']) {
    assert.ok(checklist.includes(token), 'checklist не содержит ' + token);
  }
  const changelog = fs.readFileSync(path.join(PACKAGE, 'CHANGELOG.md'), 'utf8');
  assert.ok(changelog.includes('0776'), 'CHANGELOG не содержит запись 0776');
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
  console.log('STRUCTURE-INTEGRATION 1.1.0 INVENTORY TEST FAILED: '
    + passed.length + '/' + (passed.length + failures.length));
  process.exitCode = 1;
} else {
  console.log('STRUCTURE-INTEGRATION 1.1.0 INVENTORY TEST OK');
}
