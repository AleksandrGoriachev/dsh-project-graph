/**
 * 0691: в первом (текущем) разделе notes пара «X.Y.Z + 2.8.N» либо проверена
 * с числами, либо ждёт проверки без чисел — но не то и другое сразу.
 * Разбор: раздел — заголовок `## X.Y.Z`; блок — пункт списка с продолжениями
 * или абзац (пустая строка — граница); пара — «Пара X.Y.Z + 2.8.N»; числа —
 * цифры, оставшиеся после снятия версий, дат и номеров задач; ожидание —
 * «ожидается» без отрицания «не ожидается».
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const VERSION = String(pkg.version || '').trim();

/** Разделы notes: версия заголовка и тело до следующего `## X.Y.Z`. */
function parseSections(text) {
  const rows = [...text.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)]
    .map((match) => ({ version: match[1], at: match.index }));
  return rows.map((row, index) => ({
    version: row.version,
    body: text.slice(row.at, index + 1 < rows.length ? rows[index + 1].at : text.length),
  }));
}

/** Блоки: пункт списка с продолжениями, абзац или заголовок. */
function parseBlocks(body) {
  const blocks = [];
  let current = null;
  for (const line of body.split(/\r?\n/u)) {
    if (!/\S/u.test(line)) {
      current = null;
      continue;
    }
    if (/^[-*]\s+\S/u.test(line) || !/^\s+\S/u.test(line) || current === null) {
      current = [line];
      blocks.push(current);
      continue;
    }
    current.push(line);
  }
  return blocks.map((rows) => rows.join('\n'));
}

/** Пары «X.Y.Z + 2.8.N», названные в блоке. */
function pairsIn(text) {
  const keys = new Set();
  for (const match of text.matchAll(/Пара\s+(\d+\.\d+\.\d+)\s*\+\s*(\d+\.\d+\.\d+)/gu)) {
    keys.add(match[1] + ' + ' + match[2]);
  }
  return [...keys];
}

/** Числа: всё, что осталось от версий, дат и номеров задач. */
function hasNumbers(text) {
  const rest = text
    .replace(/\d+\.\d+\.\d+/gu, ' ')
    .replace(/\d{2}\.\d{2}\.\d{4}/gu, ' ')
    .replace(/--\d+/gu, ' ');
  return /\d/u.test(rest);
}

/** Маркер ожидания: «ожидается» без отрицания «не ожидается». */
function waits(text) {
  return /ожидается/u.test(text.replace(/не\s+ожидается/gu, ' '));
}

const sections = parseSections(notes);
const current = sections[0];
const found = new Map();
for (const block of current ? parseBlocks(current.body) : []) {
  const numbers = hasNumbers(block);
  const waiting = waits(block);
  for (const key of pairsIn(block)) {
    const row = found.get(key) || { key, numbers: 0, waiting: 0 };
    if (numbers) row.numbers += 1;
    if (waiting) row.waiting += 1;
    found.set(key, row);
  }
}

const checks = [];
function check(name, ok, detail) {
  checks.push({ name, ok, detail });
}

check('первый раздел — текущий выпуск',
  Boolean(current) && current.version === VERSION && sections.length > 0,
  'первый раздел ' + (current ? current.version : 'нет') + ', манифест ' + VERSION);
check('в разделе есть пары «X.Y.Z + 2.8.N»', found.size > 0, 'пар: ' + found.size);

for (const row of found.values()) {
  const both = row.numbers > 0 && row.waiting > 0;
  let detail = 'ни чисел, ни маркера ожидания: ' + row.key;
  if (both) detail = 'одновременно числа и маркер «ожидается»: ' + row.key;
  else if (row.numbers > 0) detail = 'проверена с числами: ' + row.key;
  else if (row.waiting > 0) detail = 'ожидает проверки без чисел: ' + row.key;
  check('пара ' + row.key, !both, detail);
}

const failed = checks.filter((row) => !row.ok);
for (const row of failed) console.error('ПРОВАЛ: ' + row.name + ' — ' + row.detail);
const passed = checks.length - failed.length;
if (failed.length > 0) {
  console.log('SECTION PAIR CONSISTENCY FAILED: ' + passed + '/' + checks.length);
  process.exit(1);
}
console.log('SECTION PAIR CONSISTENCY OK: ' + checks.length + '/' + checks.length);
