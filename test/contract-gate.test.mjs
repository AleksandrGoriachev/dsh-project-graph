/**
 * 0766: contract-gate — канонический пакет structure-integration, фикстуры и
 * мутации. Тест работает только с временными каталогами в os.tmpdir()
 * (префикс pg-0766-), HOME не подменяет и удаляет свой каталог в finally.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  packageContentSha256,
  sha256Hex,
  validateSchemaValue,
} from '../tools/contract-gate.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const PACKAGE = path.join(ROOT, 'contracts', 'structure-integration');
const GATE = path.join(ROOT, 'tools', 'contract-gate.mjs');
const WORK = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0766-'));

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

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function runGate(args) {
  return spawnSync(process.execPath, [GATE, ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
}

function runGateJson(args) {
  const result = runGate([...args, '--json']);
  let report = null;
  try {
    report = JSON.parse(result.stdout);
  } catch {
    /* отчёт остаётся null и проверяется утверждением */
  }
  return { result, report };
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

function fixSha(directory) {
  const file = path.join(directory, 'manifest.json');
  const manifest = readJson(file);
  manifest.sha256 = packageContentSha256(directory);
  writeJson(file, manifest);
}

function editManifest(directory, mutate) {
  const file = path.join(directory, 'manifest.json');
  const manifest = readJson(file);
  mutate(manifest);
  writeJson(file, manifest);
  return manifest;
}

function nextPatchVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  assert.ok(match, 'версия manifest не SemVer: ' + version);
  return match[1] + '.' + match[2] + '.' + (Number(match[3]) + 1);
}

function copyPackage(name, mutate, options = {}) {
  const directory = path.join(WORK, name);
  fs.cpSync(PACKAGE, directory, { recursive: true });
  if (mutate) mutate(directory);
  if (options.rehash !== false) fixSha(directory);
  return directory;
}

const GUARANTEES = [
  ['scope.editStructure=false', 'department-edit-structure-true', 'department', 'const', '$.scope.editStructure'],
  ['guards обязательны', 'department-missing-guards', 'department', 'required', '$.guards'],
  ['guard.capabilities (writeSkills) обязательны', 'department-guard-no-write-skills', 'department', 'required', '$.guards[0].capabilities'],
  ['guard.requiredCapability = writeSkills', 'department-guard-required-capability-other', 'department', 'const', '$.guards[0].requiredCapability'],
  ['guard.writers только curator', 'department-guard-writer-not-curator', 'department', 'enum', '$.guards[0].writers[0]'],
  ['guard.writeGate = true', 'department-guard-write-gate-false', 'department', 'const', '$.guards[0].writeGate'],
  ['guard.shellGate = true', 'department-guard-shell-gate-false', 'department', 'const', '$.guards[0].shellGate'],
  ['write-пресет не-куратора readOnly', 'department-guard-nonwriter-preset', 'department', 'const', '$.guards[0].nonWriterPreset'],
  ['shell-пресет не-куратора readOnly', 'department-guard-shell-nonwriter-preset', 'department', 'const', '$.guards[0].shellNonWriterPreset'],
  ['analyst.readOnly = true', 'department-analysis-readonly-false', 'department', 'const', '$.roles.analysis.readOnly'],
  ['analyst.writeTools = false', 'department-analysis-write-tools-true', 'department', 'const', '$.roles.analysis.writeTools'],
  ['analyst.shellWrite = false', 'department-analysis-shell-write-true', 'department', 'const', '$.roles.analysis.shellWrite'],
  ['actorContext обязателен', 'department-missing-actor-context', 'department', 'required', '$.actorContext'],
  ['actorContext.resolvedBy = host', 'actor-context-wrong-resolved-by', 'actor-context', 'const', '$.resolvedBy'],
  ['workspaceRequirements обязательны', 'department-missing-workspace-requirements', 'department', 'required', '$.workspaceRequirements'],
  ['curator.autoCreate = false', 'department-workspace-curator-autocreate', 'department', 'const', '$.workspaceRequirements.curator.autoCreate'],
  ['skillCritic.external = true', 'department-workspace-critic-internal', 'department', 'const', '$.workspaceRequirements.skillCritic.external'],
  ['auditor.external = true', 'department-workspace-auditor-internal', 'department', 'const', '$.workspaceRequirements.auditor.external'],
  ['consent.scope обязателен', 'consent-missing-scope', 'consent', 'required', '$.scope'],
  ['consent.actions обязательны', 'consent-missing-actions', 'consent', 'required', '$.actions'],
  ['sessions исключены из согласия', 'consent-sessions-enabled', 'consent', 'const', '$.scope.sessions'],
  ['credentials исключены из согласия', 'consent-credentials-enabled', 'consent', 'const', '$.scope.credentials'],
  ['foreignWorkspaces исключены из согласия', 'consent-foreign-workspaces-enabled', 'consent', 'const', '$.scope.foreignWorkspaces'],
  ['externalTraining исключён из согласия', 'consent-external-training-enabled', 'consent', 'const', '$.scope.externalTraining'],
  ['actions только read-only-analysis', 'consent-actions-write', 'consent', 'enum', '$.actions[0]'],
  ['consent.status enum', 'consent-bad-status', 'consent', 'enum', '$.status'],
  ['installed record: needsPeer обязателен', 'installed-record-missing-needs-peer', 'installed-record', 'required', '$.needsPeer'],
  ['installed record: workspaceRequirements обязательны', 'installed-record-missing-workspace-requirements', 'installed-record', 'required', '$.workspaceRequirements'],
  ['installed record: needsPeer boolean', 'installed-record-needs-peer-type', 'installed-record', 'type', '$.needsPeer'],
  ['install note: workspaceRequirements обязательны', 'install-note-missing-workspace-requirements', 'install-note', 'required', '$.workspaceRequirements'],
  ['release: approvalBy обязателен', 'release-rule-missing-approval', 'release-rule', 'required', '$.approvalBy'],
  ['autoPublish требует standing', 'release-rule-auto-publish-per-release', 'release-rule', 'const', '$.approvalMode'],
  ['release: contractGate обязателен', 'release-rule-missing-contract-gate', 'release-rule', 'required', '$.contractGate'],
  ['installNoteId — 64 hex', 'install-note-bad-install-note-id', 'install-note', 'pattern', '$.installNoteId'],
  ['version — SemVer', 'department-bad-version', 'department', 'pattern', '$.version'],
  ['consent не capability (department)', 'department-consent-capability', 'department', 'enum', '$.capabilities[1]'],
  ['consent не capability (install card)', 'install-card-consent-capability', 'install-card', 'enum', '$.capabilities[4]'],
  ['неизвестное поле отклоняется', 'department-unknown-field', 'department', 'additionalProperties', '$.unknownField'],
  ['notice: singleNotification = true', 'notice-double-notification', 'notice', 'const', '$.singleNotification'],
  ['ui.phase = 2', 'department-ui-wrong-phase', 'department', 'const', '$.ui.phase'],
  ['requires.dsh-project-graph диапазон', 'department-bad-requires', 'department', 'pattern', '$.requires.dsh-project-graph'],
  ['structureContract = 1', 'department-bad-structure-contract', 'department', 'const', '$.structureContract'],
  ['встроенный consent: sessions исключены', 'department-consent-sessions-enabled', 'department', 'const', '$.consent.scope.sessions'],
  ['встроенный consent: scope обязателен', 'department-consent-missing-scope', 'department', 'required', '$.consent.scope'],
  ['guard writeSkills отсутствуют', 'guard-missing-write-skills', 'guard', 'required', '$.capabilities'],
  ['guard writer не curator', 'guard-writer-not-curator', 'guard', 'enum', '$.writers[0]'],
  ['guard capability не writeSkills', 'guard-capability-other', 'guard', 'enum', '$.capabilities[0]'],
  ['guard protectedPaths непусты', 'guard-protected-paths-empty', 'guard', 'minItems', '$.protectedPaths'],
  ['installed record: baseline обязателен', 'installed-record-missing-baseline', 'installed-record', 'required', '$.baseline'],
  ['install card: artifactSha256 обязателен', 'install-card-missing-artifact-sha', 'install-card', 'required', '$.artifactSha256'],
  ['notice: installNoteId — 64 hex', 'notice-bad-install-note-id', 'notice', 'pattern', '$.installNoteId'],
  ['release scope.version — SemVer', 'release-rule-bad-scope-version', 'release-rule', 'pattern', '$.scope.version'],
  ['actor-context: sessionId обязателен', 'actor-context-missing-session-id', 'actor-context', 'required', '$.sessionId'],
  ['consent: idempotencyKey обязателен', 'consent-missing-idempotency-key', 'consent', 'required', '$.idempotencyKey'],
  ['consent: неизвестное поле отклоняется', 'consent-unknown-field', 'consent', 'additionalProperties', '$.grantedBy'],
  ['install card: requires.dsh-project-graph диапазон', 'install-card-bad-requires', 'install-card', 'pattern', '$.requires.dsh-project-graph'],
  ['install note: версия отдела — SemVer', 'install-note-bad-version', 'install-note', 'pattern', '$.departmentVersion'],
  ['installed record: source enum', 'installed-record-bad-source', 'installed-record', 'enum', '$.source'],
  ['notice: consentId обязателен', 'notice-missing-consent', 'notice', 'required', '$.consentId'],
];

let setupError = null;
try {
  const manifest = readJson(path.join(PACKAGE, 'manifest.json'));
  const mustPassCount = manifest.fixtures.mustPass.length;
  const mustFailCount = manifest.fixtures.mustFail.length;

  test('verify: канонический пакет проходит', () => {
    const result = runGate(['--package', PACKAGE, '--mode', 'verify', '--expect', 'pass']);
    assert.equal(result.status, 0, detail(result));
    assert.match(result.stdout, /CONTRACT-GATE PASS/);
    const report = cliReport(result);
    assert.equal(report.ok, true);
    assert.deepEqual(
      report.checks.map((check) => check.name),
      ['manifest', 'sha256', 'schemas', 'examples', 'mustPass', 'mustFail', 'report'],
    );
    assert.equal(report.mustPass.total, mustPassCount);
    assert.equal(report.mustPass.passed, mustPassCount);
    assert.equal(report.mustFail.total, mustFailCount);
    assert.equal(report.mustFail.rejected, mustFailCount);
    assert.equal(report.packageSha256, packageContentSha256(PACKAGE));
    assert.equal(report.manifestSha256, sha256Hex(fs.readFileSync(path.join(PACKAGE, 'manifest.json'))));
  });

  test('mustpass: все mustPass-фикстуры проходят', () => {
    const result = runGate(['--package', PACKAGE, '--mode', 'mustpass', '--expect', 'pass']);
    assert.equal(result.status, 0, detail(result));
    assert.match(result.stdout, /CONTRACT-GATE PASS/);
    const report = cliReport(result);
    assert.equal(report.mustPass.total, mustPassCount);
    assert.equal(report.mustPass.passed, mustPassCount);
    assert.equal(report.mustFail.total, 0);
  });

  test('mustfail: все mustFail-фикстуры отклонены с ожидаемой причиной', () => {
    const result = runGate(['--package', PACKAGE, '--mode', 'mustfail', '--expect', 'pass']);
    assert.equal(result.status, 0, detail(result));
    assert.match(result.stdout, /CONTRACT-GATE PASS/);
    const report = cliReport(result);
    assert.equal(report.mustFail.total, mustFailCount);
    assert.equal(report.mustFail.rejected, mustFailCount);
    assert.equal(report.mustPass.total, 0);
  });

  test('mustPass-фикстуры покрывают каждую схему', () => {
    const covered = new Set();
    for (const relative of manifest.fixtures.mustPass) {
      const fixture = readJson(path.join(PACKAGE, relative));
      assert.equal(fixture.expect.valid, true, relative);
      covered.add(fixture.schema);
    }
    for (const schema of manifest.schemas) {
      assert.ok(covered.has(schema), 'нет mustPass-фикстуры для ' + schema);
    }
  });

  test('compat: пакет совместим с самим собой', () => {
    const result = runGate([
      '--package', PACKAGE, '--mode', 'compat', '--previous', PACKAGE, '--expect', 'pass',
    ]);
    assert.equal(result.status, 0, detail(result));
    assert.match(result.stdout, /CONTRACT-GATE PASS/);
    const report = cliReport(result);
    assert.equal(report.mode, 'compat');
    assert.equal(report.compat.ok, true);
    assert.equal(report.compat.previousVersion, manifest.version);
    assert.equal(report.compat.apiVersion, manifest.apiVersion);
    assert.equal(report.compat.breaking, false);
  });

  test('CLI: ошибки аргументов дают exit 2 и usage', () => {
    const cases = [
      ['--mode', 'verify'],
      ['--package', PACKAGE],
      ['--package', PACKAGE, '--mode', 'nope'],
      ['--package', PACKAGE, '--mode', 'verify', '--expect', 'maybe'],
      ['--package', PACKAGE, '--mode', 'compat'],
      ['--package', PACKAGE, '--mode', 'verify', '--unknown'],
      ['--package', path.join(WORK, 'pg-0766-no-such-package'), '--mode', 'verify'],
    ];
    for (const args of cases) {
      const result = runGate(args);
      assert.equal(result.status, 2, JSON.stringify(args) + ': ' + detail(result));
      assert.match(result.stderr, /Использование/);
    }
  });

  test('--out: атомарный JSON contract-gate-report валиден по схеме', () => {
    const outDir = path.join(WORK, 'pg-0766-reports');
    const outFile = path.join(outDir, 'verify-report.json');
    const result = runGate([
      '--package', PACKAGE, '--mode', 'verify', '--expect', 'pass', '--out', outFile,
    ]);
    assert.equal(result.status, 0, detail(result));
    assert.match(result.stdout, /CONTRACT-GATE PASS/);
    const report = readJson(outFile);
    const schema = readJson(path.join(PACKAGE, 'schemas', 'contract-gate-report.schema.json'));
    assert.deepEqual(validateSchemaValue(schema, report), []);
    assert.equal(report.ok, true);
    assert.equal(report.contract, manifest.contract);
    assert.equal(report.version, manifest.version);
    assert.equal(report.mode, 'verify');
    assert.deepEqual(report.modes, ['verify']);
    assert.equal(report.manifestSha256, sha256Hex(fs.readFileSync(path.join(PACKAGE, 'manifest.json'))));
    assert.equal(report.packageSha256, packageContentSha256(PACKAGE));
    assert.equal(report.mustPass.total, mustPassCount);
    assert.equal(report.mustPass.passed, mustPassCount);
    assert.equal(report.mustFail.total, mustFailCount);
    assert.equal(report.mustFail.rejected, mustFailCount);
    assert.equal(report.compat.ok, true);
    assert.equal(report.compat.previousVersion, null);
    assert.match(report.checkedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/);
    assert.equal(report.tool, 'contract-gate/1.0.0');
    for (const check of report.checks) assert.equal(check.ok, true, check.name);
    assert.deepEqual(fs.readdirSync(outDir), ['verify-report.json']);
  });

  test('--json: только машинный JSON-отчёт', () => {
    const result = runGate([
      '--package', PACKAGE, '--mode', 'verify', '--expect', 'pass', '--json',
    ]);
    assert.equal(result.status, 0, detail(result));
    assert.equal(result.stdout.includes('CONTRACT-GATE PASS'), false);
    const report = JSON.parse(result.stdout);
    assert.equal(report.ok, true);
    assert.equal(report.mode, 'verify');
  });

  test('sha256: подмена ловится verify, но не ломает mustpass/mustfail', () => {
    const directory = copyPackage('pg-0766-sha-corrupt', (target) => {
      editManifest(target, (current) => {
        current.sha256 = '0'.repeat(64);
      });
    }, { rehash: false });
    const verify = runGate(['--package', directory, '--mode', 'verify']);
    assert.equal(verify.status, 1, detail(verify));
    const report = cliReport(verify);
    assert.equal(report.checks.find((check) => check.name === 'sha256').ok, false);
    const mustpass = runGate(['--package', directory, '--mode', 'mustpass']);
    assert.equal(mustpass.status, 0, detail(mustpass));
    const mustfail = runGate(['--package', directory, '--mode', 'mustfail']);
    assert.equal(mustfail.status, 0, detail(mustfail));
  });

  test('--expect fail: успешный отказ пакета даёт exit 0', () => {
    const directory = copyPackage('pg-0766-expect-fail', (target) => {
      editManifest(target, (current) => {
        current.sha256 = '0'.repeat(64);
      });
    }, { rehash: false });
    const expectedFail = runGate([
      '--package', directory, '--mode', 'verify', '--expect', 'fail',
    ]);
    assert.equal(expectedFail.status, 0, detail(expectedFail));
    assert.match(expectedFail.stdout, /CONTRACT-GATE PASS/);
    const expectedPass = runGate([
      '--package', directory, '--mode', 'verify', '--expect', 'pass',
    ]);
    assert.equal(expectedPass.status, 1, detail(expectedPass));
    assert.match(expectedPass.stdout, /CONTRACT-GATE FAIL/);
  });

  test('манифест: неверная версия ловится', () => {
    const directory = copyPackage('pg-0766-bad-version', (target) => {
      editManifest(target, (current) => {
        current.version = '1.0';
      });
    });
    const { result, report } = runGateJson(['--package', directory, '--mode', 'verify']);
    assert.equal(result.status, 1, detail(result));
    const check = report.checks.find((entry) => entry.name === 'manifest');
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((error) => error.keyword === 'pattern' && error.path === '$.version'));
  });

  test('схема: подмена enum ловится verify', () => {
    const directory = copyPackage('pg-0766-bad-schema', (target) => {
      const file = path.join(target, 'schemas', 'guard.schema.json');
      const schema = readJson(file);
      schema.properties.writers.items.enum = ['system'];
      writeJson(file, schema);
    });
    const { result, report } = runGateJson(['--package', directory, '--mode', 'verify']);
    assert.equal(result.status, 1, detail(result));
    assert.equal(report.checks.find((entry) => entry.name === 'schemas').ok, true);
    assert.equal(report.checks.find((entry) => entry.name === 'examples').ok, false);
    assert.equal(report.checks.find((entry) => entry.name === 'mustPass').ok, false);
  });

  test('схема: удаление файла ловится verify', () => {
    const directory = copyPackage('pg-0766-missing-schema', (target) => {
      fs.rmSync(path.join(target, 'schemas', 'notice.schema.json'));
    });
    const { result, report } = runGateJson(['--package', directory, '--mode', 'verify']);
    assert.equal(result.status, 1, detail(result));
    const schemas = report.checks.find((entry) => entry.name === 'schemas');
    assert.equal(schemas.ok, false);
    assert.ok(schemas.errors.some((error) => error.keyword === 'schema'));
    assert.equal(report.checks.find((entry) => entry.name === 'examples').ok, false);
  });

  test('пример: подмена значения ловится verify', () => {
    const directory = copyPackage('pg-0766-bad-example', (target) => {
      const file = path.join(target, 'examples', 'guard.json');
      const example = readJson(file);
      example.writeGate = false;
      writeJson(file, example);
    });
    const { result, report } = runGateJson(['--package', directory, '--mode', 'verify']);
    assert.equal(result.status, 1, detail(result));
    const check = report.checks.find((entry) => entry.name === 'examples');
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((error) => error.keyword === 'const' && error.path === '$.writeGate'));
  });

  test('mustPass-фикстура: заведомо битая ловится', () => {
    const directory = copyPackage('pg-0766-bad-mustpass', (target) => {
      const file = path.join(target, 'fixtures', 'mustPass', 'guard-default.json');
      const fixture = readJson(file);
      fixture.value.writeGate = false;
      writeJson(file, fixture);
    });
    const mustpass = runGate(['--package', directory, '--mode', 'mustpass']);
    assert.equal(mustpass.status, 1, detail(mustpass));
    const { result, report } = runGateJson(['--package', directory, '--mode', 'verify']);
    assert.equal(result.status, 1, detail(result));
    assert.equal(report.checks.find((entry) => entry.name === 'mustPass').ok, false);
  });

  test('mustFail-фикстура: неверная ожидаемая причина ловится, mustpass изолирован', () => {
    const directory = copyPackage('pg-0766-bad-mustfail-expect', (target) => {
      const file = path.join(target, 'fixtures', 'mustFail', 'department-edit-structure-true.json');
      const fixture = readJson(file);
      fixture.expect.keyword = 'pattern';
      writeJson(file, fixture);
    });
    const mustpass = runGate(['--package', directory, '--mode', 'mustpass']);
    assert.equal(mustpass.status, 0, detail(mustpass));
    const mustfail = runGate(['--package', directory, '--mode', 'mustfail']);
    assert.equal(mustfail.status, 1, detail(mustfail));
    const verify = runGate(['--package', directory, '--mode', 'verify']);
    assert.equal(verify.status, 1, detail(verify));
  });

  test('mustFail-фикстура: фактически валидное значение ловится', () => {
    const directory = copyPackage('pg-0766-valid-mustfail', (target) => {
      const file = path.join(target, 'fixtures', 'mustFail', 'department-edit-structure-true.json');
      const fixture = readJson(file);
      fixture.value = readJson(path.join(PACKAGE, 'examples', 'department.json'));
      writeJson(file, fixture);
    });
    const mustfail = runGate(['--package', directory, '--mode', 'mustfail']);
    assert.equal(mustfail.status, 1, detail(mustfail));
  });

  test('фикстура: удаление файла ловится verify', () => {
    const directory = copyPackage('pg-0766-missing-fixture', (target) => {
      fs.rmSync(path.join(target, 'fixtures', 'mustPass', 'guard-default.json'));
    });
    const { result, report } = runGateJson(['--package', directory, '--mode', 'verify']);
    assert.equal(result.status, 1, detail(result));
    const check = report.checks.find((entry) => entry.name === 'mustPass');
    assert.equal(check.ok, false);
    assert.ok(check.errors.some((error) => error.keyword === 'fixture'));
  });

  test('compat: patch-версия без изменения содержимого допустима', () => {
    const patchVersion = nextPatchVersion(manifest.version);
    const directory = copyPackage('pg-0766-compat-patch', (target) => {
      editManifest(target, (current) => {
        current.version = patchVersion;
      });
    });
    const { result, report } = runGateJson([
      '--package', directory, '--mode', 'compat', '--previous', PACKAGE,
    ]);
    assert.equal(result.status, 0, detail(result));
    assert.equal(report.compat.ok, true);
    assert.equal(report.compat.previousVersion, manifest.version);
    assert.equal(report.compat.breaking, false);
    assert.equal(report.version, patchVersion);
  });

  test('compat: изменение содержимого без роста версии — отказ', () => {
    const directory = copyPackage('pg-0766-compat-content', (target) => {
      fs.appendFileSync(path.join(target, 'README.md'), '\n<!-- compat mutation -->\n');
    });
    const { result, report } = runGateJson([
      '--package', directory, '--mode', 'compat', '--previous', PACKAGE,
    ]);
    assert.equal(result.status, 1, detail(result));
    assert.equal(report.compat.ok, false);
    assert.ok(report.checks.find((entry) => entry.name === 'compat').errors
      .some((error) => error.keyword === 'version' && error.path === '$.version'));
  });

  test('compat: удаление прежней схемы в том же apiVersion — отказ', () => {
    const directory = copyPackage('pg-0766-compat-removed-schema', (target) => {
      editManifest(target, (current) => {
        current.version = '1.1.0';
        current.schemas = current.schemas.filter((schema) => schema !== 'schemas/notice.schema.json');
      });
    });
    const { result, report } = runGateJson([
      '--package', directory, '--mode', 'compat', '--previous', PACKAGE,
    ]);
    assert.equal(result.status, 1, detail(result));
    assert.equal(report.compat.ok, false);
    assert.ok(report.checks.find((entry) => entry.name === 'compat').errors
      .some((error) => error.keyword === 'schemas' && error.path === '$.schemas'));
  });

  test('compat: смена apiVersion без major — отказ', () => {
    const directory = copyPackage('pg-0766-compat-api-no-major', (target) => {
      editManifest(target, (current) => {
        current.version = '1.1.0';
        current.apiVersion = 'v2';
        current.compatibility.previousApiVersion = 'v1';
      });
    });
    const { result, report } = runGateJson([
      '--package', directory, '--mode', 'compat', '--previous', PACKAGE,
    ]);
    assert.equal(result.status, 1, detail(result));
    assert.equal(report.compat.ok, false);
    assert.ok(report.checks.find((entry) => entry.name === 'compat').errors
      .some((error) => error.keyword === 'apiVersion' && error.path === '$.apiVersion'));
  });

  test('compat: major + новый apiVersion + previousApiVersion допустим', () => {
    const directory = copyPackage('pg-0766-compat-major', (target) => {
      editManifest(target, (current) => {
        current.version = '2.0.0';
        current.apiVersion = 'v2';
        current.compatibility.previousApiVersion = 'v1';
      });
    });
    const { result, report } = runGateJson([
      '--package', directory, '--mode', 'compat', '--previous', PACKAGE,
    ]);
    assert.equal(result.status, 0, detail(result));
    assert.equal(report.compat.ok, true);
    assert.equal(report.compat.breaking, true);
    assert.equal(report.compat.apiVersion, 'v2');
  });

  test('compat: major без нового apiVersion — отказ', () => {
    const directory = copyPackage('pg-0766-compat-major-no-api', (target) => {
      editManifest(target, (current) => {
        current.version = '2.0.0';
      });
    });
    const { result, report } = runGateJson([
      '--package', directory, '--mode', 'compat', '--previous', PACKAGE,
    ]);
    assert.equal(result.status, 1, detail(result));
    assert.equal(report.compat.ok, false);
    assert.ok(report.checks.find((entry) => entry.name === 'compat').errors
      .some((error) => error.keyword === 'apiVersion' && error.path === '$.apiVersion'));
  });

  test('mustFail покрывают все гарантии владельца из D1', () => {
    const fixtures = new Map();
    for (const relative of manifest.fixtures.mustFail) {
      fixtures.set(path.basename(relative, '.json'), readJson(path.join(PACKAGE, relative)));
    }
    assert.equal(fixtures.size, mustFailCount);
    for (const [label, fixtureName, schemaBase, keyword, expectedPath] of GUARANTEES) {
      const fixture = fixtures.get(fixtureName);
      assert.ok(fixture, label + ': нет mustFail-фикстуры ' + fixtureName);
      assert.equal(fixture.expect.valid, false, label);
      assert.equal(fixture.expect.keyword, keyword, label + ': keyword');
      assert.equal(fixture.expect.path, expectedPath, label + ': path');
      assert.equal(fixture.schema, 'schemas/' + schemaBase + '.schema.json', label + ': schema');
    }
  });
} catch (error) {
  setupError = error;
} finally {
  fs.rmSync(WORK, { recursive: true, force: true });
}

if (setupError) failures.push({ name: 'setup', error: setupError });
if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('CONTRACT-GATE TEST FAILED: ' + passed.length + '/' + (passed.length + failures.length));
  process.exitCode = 1;
} else {
  console.log('CONTRACT-GATE TEST OK: ' + passed.length + '/' + passed.length);
}
