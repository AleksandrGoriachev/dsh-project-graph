/**
 * 0589: список исключений сторожа размера не разъезжается с файлами.
 * Запись «lib/structure-validator.js» снята — файл давно короче 1000 строк;
 * остальные записи — только незаконченный распил, и каждая честно описывает файл.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const ALLOWLIST = 'docs/size-guard.allowlist.json';
const allow = JSON.parse(fs.readFileSync(path.join(ROOT, ALLOWLIST), 'utf8'));
const entries = Array.isArray(allow.entries) ? allow.entries : [];
const allowedFiles = Array.isArray(allow.allowedFiles) ? allow.allowedFiles : [];
const VALIDATOR = 'lib/structure-validator.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

// Как tools/size-guard.mjs: считаем и хвостовую строку после завершающего перевода строки.
function countLines(text) {
  return text.split(/\r?\n/u).length;
}

test('0589: исключения для валидатора структуры больше нет', () => {
  assert.equal(allowedFiles.includes(VALIDATOR), false, 'имя осталось в allowedFiles');
  assert.equal(entries.some((row) => row && row.file === VALIDATOR), false, 'запись осталась в entries');
});

test('0589: allowedFiles и entries[].file — один и тот же набор', () => {
  const names = entries.map((row) => row && row.file);
  assert.deepEqual([...new Set(allowedFiles)].sort(), [...new Set(names)].sort(),
    'allowedFiles разъехался с entries[].file');
});

test('0589: каждая запись — существующий файл не длиннее своего лимита', () => {
  for (const row of entries) {
    assert.ok(row && typeof row.file === 'string' && row.file.length > 0, 'запись без file');
    assert.ok(typeof row.lines === 'number' && row.lines > 0, row.file + ': лимит не число');
    const absolute = path.join(ROOT, row.file);
    assert.ok(fs.existsSync(absolute), 'нет файла: ' + row.file);
    const lines = countLines(fs.readFileSync(absolute, 'utf8'));
    assert.ok(lines <= row.lines, row.file + ' вырос: ' + lines + ' > ' + row.lines);
  }
});

test('0589: незаконченный распил api и клиента остаются в списке', () => {
  const files = entries.map((row) => row && row.file);
  assert.ok(files.includes('lib/api.js'), 'api распилен не до конца — исключение нужно');
  assert.ok(files.includes('lib/client.js'), 'клиент распилен не до конца — исключение нужно');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('SIZE ALLOWLIST CLEAN FAILED: ' + passed + '/' + (passed + failures.length));
  process.exit(1);
}
console.log('SIZE ALLOWLIST CLEAN OK: ' + passed + '/' + passed);
