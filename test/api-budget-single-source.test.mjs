#!/usr/bin/env node
/**
 * 0719: бюджет проверок api — один источник истины.
 *
 * Числовые константы бюджета (EXPECTED_PASSED/EXPECTED_TOTAL) обязаны быть
 * объявлены ровно в одном файле test/api-*.test.mjs — в источнике
 * test/api-red-budget.test.mjs. Потребитель api-default-consumes своих чисел
 * не держит: он ссылается на источник и читает объявления через readFileSync.
 *
 * Страж сканирует объявления «const EXPECTED_... = <число>;» (и голые
 * присваивания с числом) и при провале называет все файлы-дубли.
 * Запуск: node test/api-budget-single-source.test.mjs
 * (exit 0 — один источник, 1 — бюджет разъехался).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TEST_DIR = path.join(ROOT, 'test');
const SOURCE = 'api-red-budget.test.mjs';
const CONSUMER = 'api-default-consumes.test.mjs';
const NAMES = ['EXPECTED_PASSED', 'EXPECTED_TOTAL'];
const DECLARATION = new RegExp('^\\s*(?:(?:const|let|var)\\s+)?(' + NAMES.join('|') + ')\\s*=\\s*(\\d+)\\s*;', 'u');

/** Объявления констант бюджета в тексте файла: имя и число. */
function declarations(source) {
  const found = [];
  for (const line of source.split('\n')) {
    const match = DECLARATION.exec(line.replace(/\r$/u, ''));
    if (match) found.push({ name: match[1], value: Number(match[2]) });
  }
  return found;
}

const files = fs.readdirSync(TEST_DIR)
  .filter((name) => /^api-.*\.test\.mjs$/u.test(name))
  .sort();
const holders = new Map();
for (const name of files) {
  const found = declarations(fs.readFileSync(path.join(TEST_DIR, name), 'utf8'));
  if (found.length > 0) holders.set(name, found);
}

const problems = [];
const duplicateNames = [...holders.keys()].filter((name) => name !== SOURCE);
if (duplicateNames.length > 0) {
  problems.push('числа бюджета объявлены не только в источнике ' + SOURCE + '; файлы-дубли: ' + duplicateNames.join(', '));
}
if (holders.size !== 1 || !holders.has(SOURCE)) {
  problems.push('файлов с числами бюджета ' + holders.size + ', нужен ровно один — ' + SOURCE
    + '; объявления есть в: ' + ([...holders.keys()].join(', ') || 'нигде'));
}
const source = holders.get(SOURCE);
if (!source) {
  problems.push('в источнике ' + SOURCE + ' нет объявлений EXPECTED_PASSED/EXPECTED_TOTAL');
} else {
  for (const name of NAMES) {
    const values = source.filter((item) => item.name === name).map((item) => item.value);
    if (values.length !== 1) problems.push('в ' + SOURCE + ' объявлений ' + name + ': ' + values.length + ', нужно одно');
  }
}

const consumer = fs.readFileSync(path.join(TEST_DIR, CONSUMER), 'utf8');
if (!consumer.includes(SOURCE)) problems.push(CONSUMER + ' не ссылается на источник ' + SOURCE);
if (!consumer.includes('readFileSync')) problems.push(CONSUMER + ' не читает источник через readFileSync');
for (const name of NAMES) {
  if (!consumer.includes(name)) problems.push(CONSUMER + ' не использует ' + name);
}

if (problems.length > 0) {
  console.error('API BUDGET SINGLE SOURCE FAILED');
  for (const problem of problems) console.error('  ' + problem);
  process.exit(1);
}
const passed = source.find((item) => item.name === 'EXPECTED_PASSED').value;
const total = source.find((item) => item.name === 'EXPECTED_TOTAL').value;
console.log('API BUDGET SINGLE SOURCE OK: ' + passed + '/' + total);
