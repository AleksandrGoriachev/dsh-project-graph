/**
 * 0490: состав выпуска без вкусовщины.
 *
 * Версия берётся из package.json — единственного источника истины. Первый
 * раздел RELEASES.md обязан совпасть с ней, раздел текущей версии обязан
 * назвать ключевые задания, «Исторический долг» — все девять id, а разделов
 * новее версии пакета быть не должно (порядок «новее сверху»).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const VERSION = String(pkg.version || '').trim();
const DEBT_IDS = ['0001', '0002', '0003', '0004', '0009', '0058', '0332', '0333', '0334'];
const COMPOSITION_KEYS = ['0482', '0486', '0487', '0489', '0478', '0485'];

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

function headings(text) {
  return [...text.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)].map((match) => ({
    version: match[1], index: match.index, end: match.index + match[0].length,
  }));
}

function versionParts(value) {
  return String(value).split('.').map((part) => Number(part));
}

function newer(left, right) {
  const a = versionParts(left);
  const b = versionParts(right);
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

function sectionOf(version) {
  const all = headings(notes);
  const at = all.findIndex((row) => row.version === version);
  if (at < 0) return '';
  const next = all[at + 1];
  return notes.slice(all[at].index, next ? next.index : notes.length);
}

test('версия package.json = первый раздел RELEASES.md', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'версия package.json: ' + JSON.stringify(VERSION));
  const all = headings(notes);
  assert.ok(all.length > 0, 'в RELEASES.md нет разделов ## X.Y.Z');
  assert.equal(all[0].version, VERSION, 'первый раздел не совпадает с package.json');
});

test('нет раздела новее версии пакета', () => {
  const tooNew = headings(notes).filter((row) => newer(row.version, VERSION)).map((row) => row.version);
  assert.deepEqual(tooNew, [], 'разделы новее ' + VERSION + ': ' + tooNew.join(', '));
});

test('текущий раздел называет ключи состава', () => {
  const section = sectionOf(VERSION);
  assert.notEqual(section, '', 'нет раздела ' + VERSION);
  for (const key of COMPOSITION_KEYS) {
    assert.ok(section.includes(key), 'в разделе ' + VERSION + ' нет ' + key);
  }
});

test('Исторический долг перечисляет все девять id', () => {
  const section = sectionOf(VERSION);
  const at = section.indexOf('Исторический долг');
  assert.ok(at >= 0, 'в разделе ' + VERSION + ' нет «Исторического долга»');
  const debt = section.slice(at);
  for (const id of DEBT_IDS) {
    assert.match(debt, new RegExp('(?:^|[^0-9])' + id + '(?:[^0-9]|$)', 'u'), 'в долге нет ' + id);
  }
  assert.match(debt, /0467/u, 'в долге нет строки про 0467');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE NOTES TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE NOTES TEST OK: ' + passed + '/' + passed);
