/**
 * Task 0431 — the channel registry is proved, not agreed.
 *
 * The set is self-contained: every workspace lives in its own directory under
 * `os.tmpdir()`, nothing of the repository or of a real exchange is read or
 * written. Covered: parsing a valid file; every refusal (no file, broken JSON,
 * version ≠ 2, empty channel, self outside participants, empty list, duplicate
 * id, duplicate label in another case, relative root, empty id); unknown fields
 * ignored; resolveParticipant by id and by label in another case and null for a
 * foreign token; compareChannels for order, root, label, channel and an extra
 * participant; the tool for success, both exit codes and `--json`.
 *
 * Output: `REGISTRY TEST OK: N/N` and exit 0, or `FAIL <name>` lines and exit 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readChannel, resolveParticipant, compareChannels, registryProblems } from '../lib/exchange/registry.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOOL = path.join(REPO, 'tools', 'check-channel.mjs');

/** A workspace root of its own under the system temporary directory. */
function tempRoot(name) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-channel-'));
  const root = path.join(parent, name);
  fs.mkdirSync(root, { recursive: true });
  return root;
}

/** Two independent roots, one per participant. */
function roots() {
  return { structure: tempRoot('structure'), workflow: tempRoot('workflow') };
}

/** Write `<root>/coordination/channel.json`; an object or raw text. */
function writeChannel(root, data) {
  const dir = path.join(root, 'coordination');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'channel.json');
  fs.writeFileSync(file, typeof data === 'string' ? data : JSON.stringify(data, null, 2));
  return file;
}

/** A valid channel file over the given roots, with optional overrides. */
function channel(base, overrides = {}) {
  return Object.assign({
    version: 2,
    channel: 'structure-workflow',
    self: 'structure',
    participants: [
      { id: 'structure', label: 'structure', root: base.structure },
      { id: 'workflow', label: 'workflow', root: base.workflow },
    ],
  }, overrides);
}

function fieldsOf(result) {
  return result.errors.map((error) => error.field);
}

function errorAt(result, field) {
  return result.errors.find((error) => error.field === field) || null;
}

/** Run the tool and return its exit code and streams. */
function run(args) {
  const result = spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', windowsHide: true });
  return {
    code: result.status === null ? 1 : result.status,
    out: String(result.stdout || ''),
    err: String(result.stderr || ''),
  };
}

/* ---------------------------------------------------------------- readChannel */

test('валидный файл разбирается: имя канала, self и оба участника', () => {
  const base = roots();
  const result = readChannel(writeChannel(base.structure, channel(base)));
  assert.equal(result.ok, true);
  assert.equal(result.channel, 'structure-workflow');
  assert.equal(result.self, 'structure');
  assert.equal(result.participants.length, 2);
  assert.deepEqual(result.participants[0], { id: 'structure', label: 'structure', root: base.structure });
  assert.deepEqual(result.participants[1], { id: 'workflow', label: 'workflow', root: base.workflow });
  assert.deepEqual(result.errors, []);
});

test('неизвестные поля верхнего уровня игнорируются: запас этапа 1', () => {
  const base = roots();
  const file = writeChannel(base.structure, channel(base, { branch: 'critic-report', status: 'draft' }));
  const result = readChannel(file);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
});

test('нет файла — отказ с именем файла в сообщении', () => {
  const root = tempRoot('missing');
  const file = path.join(root, 'coordination', 'channel.json');
  const result = readChannel(file);
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].field, 'file');
  assert.ok(result.errors[0].message.includes(file), result.errors[0].message);
});

test('битый JSON — отказ с именем файла в сообщении', () => {
  const base = roots();
  const file = writeChannel(base.structure, '{ "version": 2, "channel": ');
  const result = readChannel(file);
  assert.equal(result.ok, false);
  assert.equal(result.errors[0].field, 'file');
  assert.ok(result.errors[0].message.includes(file), result.errors[0].message);
});

test('version не 2 — отказ с полем version', () => {
  const base = roots();
  for (const version of [1, 3, '2', undefined]) {
    const result = readChannel(writeChannel(base.structure, channel(base, { version })));
    assert.equal(result.ok, false, 'version=' + String(version));
    assert.ok(errorAt(result, 'version'), 'поле version при version=' + String(version) + ': ' + fieldsOf(result).join(', '));
  }
});

test('пустой channel — отказ с полем channel', () => {
  const base = roots();
  const result = readChannel(writeChannel(base.structure, channel(base, { channel: '   ' })));
  assert.equal(result.ok, false);
  assert.ok(errorAt(result, 'channel'), fieldsOf(result).join(', '));
});

test('self вне участников — отказ с полем self', () => {
  const base = roots();
  const result = readChannel(writeChannel(base.structure, channel(base, { self: 'critic' })));
  assert.equal(result.ok, false);
  assert.ok(errorAt(result, 'self'), fieldsOf(result).join(', '));
});

test('пустой список участников — отказ с полем participants', () => {
  const base = roots();
  const result = readChannel(writeChannel(base.structure, channel(base, { participants: [] })));
  assert.equal(result.ok, false);
  assert.ok(errorAt(result, 'participants'), fieldsOf(result).join(', '));
});

test('повтор id — отказ с адресом participants[1].id', () => {
  const base = roots();
  const participants = [
    { id: 'structure', label: 'structure', root: base.structure },
    { id: 'Structure', label: 'other', root: base.workflow },
  ];
  const result = readChannel(writeChannel(base.structure, channel(base, { participants })));
  assert.equal(result.ok, false);
  assert.ok(errorAt(result, 'participants[1].id'), fieldsOf(result).join(', '));
});

test('повтор label в другом регистре — отказ с адресом participants[1].label', () => {
  const base = roots();
  const participants = [
    { id: 'structure', label: 'Structure', root: base.structure },
    { id: 'workflow', label: 'structure', root: base.workflow },
  ];
  const result = readChannel(writeChannel(base.structure, channel(base, { participants })));
  assert.equal(result.ok, false);
  assert.ok(errorAt(result, 'participants[1].label'), fieldsOf(result).join(', '));
});

test('относительный root — отказ с адресом participants[0].root', () => {
  const base = roots();
  const participants = [
    { id: 'structure', label: 'structure', root: 'coordination/structure' },
    { id: 'workflow', label: 'workflow', root: base.workflow },
  ];
  const result = readChannel(writeChannel(base.structure, channel(base, { participants })));
  assert.equal(result.ok, false);
  assert.ok(errorAt(result, 'participants[0].root'), fieldsOf(result).join(', '));
});

test('пустое id — отказ с адресом participants[0].id', () => {
  const base = roots();
  const participants = [
    { id: '   ', label: 'structure', root: base.structure },
    { id: 'workflow', label: 'workflow', root: base.workflow },
  ];
  const result = readChannel(writeChannel(base.structure, channel(base, { participants })));
  assert.equal(result.ok, false);
  assert.ok(errorAt(result, 'participants[0].id'), fieldsOf(result).join(', '));
});

test('registryProblems называет нарушения формы по полям', () => {
  const base = roots();
  assert.deepEqual(registryProblems(channel(base)), []);
  const problems = registryProblems({ version: 1, channel: '', self: 'nobody', participants: [{ id: '', label: '', root: 'x' }] });
  const fields = problems.map((problem) => problem.field);
  for (const field of ['version', 'channel', 'self', 'participants[0].id', 'participants[0].label', 'participants[0].root']) {
    assert.ok(fields.includes(field), 'поле ' + field + ' в: ' + fields.join(', '));
  }
  for (const problem of problems) assert.ok(problem.message.length > 0, 'сообщение непустое: ' + problem.field);
});

/* ----------------------------------------------------------- resolveParticipant */

test('resolveParticipant находит по id и отдаёт id, label, root', () => {
  const base = roots();
  assert.deepEqual(resolveParticipant(channel(base), 'workflow'),
    { id: 'workflow', label: 'workflow', root: base.workflow });
});

test('resolveParticipant находит по label в другом регистре', () => {
  const base = roots();
  assert.deepEqual(resolveParticipant(channel(base), 'WORKFLOW'),
    { id: 'workflow', label: 'workflow', root: base.workflow });
});

test('resolveParticipant на чужое имя — null', () => {
  const base = roots();
  assert.equal(resolveParticipant(channel(base), 'critic'), null);
  assert.equal(resolveParticipant(channel(base), ''), null);
});

/* --------------------------------------------------------------- compareChannels */

test('compareChannels: разный порядок участников — совпадение', () => {
  const base = roots();
  const left = channel(base);
  const right = Object.assign({}, left, { participants: [...left.participants].reverse() });
  const result = compareChannels(left, right);
  assert.equal(result.same, true);
  assert.deepEqual(result.differences, []);
});

test('compareChannels: различие пути — participants.workflow.root', () => {
  const base = roots();
  const moved = tempRoot('workflow-moved');
  const result = compareChannels(channel(base), channel({ structure: base.structure, workflow: moved }));
  assert.equal(result.same, false);
  const difference = result.differences.find((item) => item.field === 'participants.workflow.root');
  assert.ok(difference, result.differences.map((item) => item.field).join(', '));
  assert.equal(difference.left, base.workflow);
  assert.equal(difference.right, moved);
});

test('compareChannels: различие label — participants.structure.label', () => {
  const base = roots();
  const right = channel(base, {
    participants: [
      { id: 'structure', label: 'Structure', root: base.structure },
      { id: 'workflow', label: 'workflow', root: base.workflow },
    ],
  });
  const result = compareChannels(channel(base), right);
  assert.equal(result.same, false);
  const difference = result.differences.find((item) => item.field === 'participants.structure.label');
  assert.ok(difference, result.differences.map((item) => item.field).join(', '));
  assert.equal(difference.left, 'structure');
  assert.equal(difference.right, 'Structure');
});

test('compareChannels: различие имени канала — поле channel', () => {
  const base = roots();
  const result = compareChannels(channel(base), channel(base, { channel: 'other-channel' }));
  assert.equal(result.same, false);
  const difference = result.differences.find((item) => item.field === 'channel');
  assert.ok(difference, result.differences.map((item) => item.field).join(', '));
  assert.equal(difference.left, 'structure-workflow');
  assert.equal(difference.right, 'other-channel');
});

test('compareChannels: участник только в одной копии — participants.<id>', () => {
  const base = roots();
  const extra = { id: 'observer', label: 'observer', root: tempRoot('observer') };
  const withExtra = channel(base, { participants: [...channel(base).participants, extra] });
  const added = compareChannels(channel(base), withExtra);
  assert.equal(added.same, false);
  const difference = added.differences.find((item) => item.field === 'participants.observer');
  assert.ok(difference, added.differences.map((item) => item.field).join(', '));
  assert.equal(difference.left, null);
  assert.equal(difference.right.id, 'observer');
  const missing = compareChannels(withExtra, channel(base));
  const gone = missing.differences.find((item) => item.field === 'participants.observer');
  assert.ok(gone, missing.differences.map((item) => item.field).join(', '));
  assert.equal(gone.right, null);
  assert.equal(gone.left.id, 'observer');
});

/* ------------------------------------------------------------------------- tool */

test('check-channel: две согласованные копии — код 0 и строка CHANNEL OK', () => {
  const base = roots();
  writeChannel(base.structure, channel(base));
  writeChannel(base.workflow, channel(base, { self: 'workflow' }));
  const result = run(['--root', base.structure, '--root', base.workflow]);
  assert.equal(result.code, 0, result.out + result.err);
  assert.match(result.out, /CHANNEL OK: 2 участников, 2 корней/u);
});

test('check-channel: нет channel.json — код 1 и строка <файл>: file — причина', () => {
  const bare = tempRoot('bare');
  const result = run(['--root', bare]);
  assert.equal(result.code, 1, result.out + result.err);
  assert.ok(result.out.includes('channel.json: file — '), result.out);
});

test('check-channel: self не равен проверяемому корню — код 1 и поле self', () => {
  const base = roots();
  writeChannel(base.structure, channel(base, { self: 'workflow' }));
  const result = run(['--root', base.structure]);
  assert.equal(result.code, 1, result.out + result.err);
  assert.ok(result.out.includes('channel.json: self — '), result.out);
});

test('check-channel: копии разошлись — код 1 и названное поле участника', () => {
  const base = roots();
  const moved = tempRoot('moved');
  writeChannel(base.structure, channel({ structure: base.structure, workflow: moved }));
  writeChannel(base.workflow, channel(base, { self: 'workflow' }));
  const result = run(['--root', base.structure, '--root', base.workflow]);
  assert.equal(result.code, 1, result.out + result.err);
  assert.ok(result.out.includes('channel.json: participants.workflow.root — '), result.out);
});

test('check-channel --json: успех — код 0, ok true, счётчики', () => {
  const base = roots();
  writeChannel(base.structure, channel(base));
  writeChannel(base.workflow, channel(base, { self: 'workflow' }));
  const result = run(['--root', base.structure, '--root', base.workflow, '--json']);
  assert.equal(result.code, 0, result.out + result.err);
  const report = JSON.parse(result.out);
  assert.equal(report.ok, true);
  assert.equal(report.roots, 2);
  assert.equal(report.participants, 2);
  assert.deepEqual(report.violations, []);
});

test('check-channel --json: отказ — код 1, ok false, нарушение с файлом и полем', () => {
  const bare = tempRoot('bare');
  const result = run(['--root', bare, '--json']);
  assert.equal(result.code, 1, result.out + result.err);
  const report = JSON.parse(result.out);
  assert.equal(report.ok, false);
  assert.ok(report.violations.length >= 1, JSON.stringify(report));
  assert.equal(report.violations[0].file, path.join(bare, 'coordination', 'channel.json'));
  assert.equal(report.violations[0].field, 'file');
});

if (process.platform === 'win32') {
  test('check-channel: корень сравнивается без учёта регистра на Windows', () => {
    const base = roots();
    writeChannel(base.structure, channel(base));
    const result = run(['--root', base.structure.toUpperCase()]);
    assert.equal(result.code, 0, result.out + result.err);
  });
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('REGISTRY TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
