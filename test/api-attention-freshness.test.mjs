/**
 * 0620: фикстуры обмена датируются относительно now — api.test не стареет.
 * Окно внимания 14 суток (lib/obligations.js, ATTENTION_MAX_AGE_MS): письма с
 * абсолютной датой 2026-11-05/06 к декабрю уходили в stale, и 0082/0113 падали
 * без вины продукта.
 *
 * 0624: литералы «244/246» и зашитый список имён убраны — ожидаемые числа и
 * имена провалов берутся из test/api-red-budget.test.mjs (единый источник
 * бюджета, как уже сделано у box-path), иначе страж краснел на каждом законном
 * изменении долга (после 0621 набор даёт 245/246). Прогон api.test здесь один:
 * сверка с числами из файла бюджета заменяет прежний второй запуск
 * api-red-budget, смысл тот же и бюджет-откат так же краснит страж.
 * Проверки по смыслу: итог набора равен бюджету, провалов класса 0082/0113
 * (просроченная фикстура) нет — stale 0, в трёх блоках фикстур обмена нет дат
 * 2026-11-0.
 * Запуск: node test/api-attention-freshness.test.mjs (exit 0 — свежо, 1 — нет).
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUITE = path.join(ROOT, 'test', 'api.test.mjs');
const BUDGET = path.join(ROOT, 'test', 'api-red-budget.test.mjs');
const STALE_PREFIXES = ['0082', '0113'];

/** Дочерний прогон: код и оба потока вместе (exit 1 у набора — норма). */
async function runChild(script) {
  const options = { cwd: ROOT, timeout: 240_000, maxBuffer: 64 * 1024 * 1024 };
  try {
    const done = await execFileAsync(process.execPath, [script], options);
    return { code: 0, output: String(done.stdout) + '\n' + String(done.stderr) };
  } catch (error) {
    return { code: typeof error.code === 'number' ? error.code : 1, output: String(error.stdout || '') + '\n' + String(error.stderr || '') };
  }
}

/** Ожидания бюджета: числа и имена провалов из test/api-red-budget.test.mjs. */
function budgetContract() {
  const source = fs.readFileSync(BUDGET, 'utf8');
  const passed = /const EXPECTED_PASSED = (\d+);/u.exec(source);
  const total = /const EXPECTED_TOTAL = (\d+);/u.exec(source);
  const block = /const EXPECTED_FAILURES = \[([\s\S]*?)\];/u.exec(source);
  if (!passed || !total || !block) return null;
  const names = [];
  for (const match of block[1].matchAll(/'((?:[^'\\]|\\.)*)'/gu)) names.push(match[1]);
  return { passed: Number(passed[1]), total: Number(total[1]), names };
}

/** Блоки фикстур обмена: от маркера до маркера, с абсолютным смещением. */
function fixtureRegions(source) {
  const cuts = [
    ['function unreadProject()', 'function attentionProject()'],
    ['function attentionProject()', "await test('0113: ошибка ящика"],
    ["await test('0113: ошибка ящика", "await test('0082: шаблон public-structure"],
  ];
  return cuts.map(([from, to]) => {
    const start = source.indexOf(from);
    const end = source.indexOf(to, start + from.length);
    if (start < 0 || end < 0) throw new Error('маркер фикстуры обмена не найден: ' + from);
    return { text: source.slice(start, end), start };
  });
}

/** Литералы абсолютных дат в фикстурах обмена: их быть не должно (иначе stale). */
function staleLiterals(source) {
  const found = [];
  for (const { text: block, start } of fixtureRegions(source)) {
    const match = /2026-11-0/u.exec(block);
    if (match) found.push('литерал ' + match[0] + ' в фикстуре обмена, строка ' + source.slice(0, start + match.index).split('\n').length);
  }
  return found;
}

const problems = [];
const budget = budgetContract();
if (!budget) problems.push('в api-red-budget.test.mjs нет EXPECTED_PASSED/EXPECTED_TOTAL/EXPECTED_FAILURES — бюджет прочитать нельзя');

const suite = await runChild('test/api.test.mjs');
const summary = /^API TEST (FAILED|OK): (\d+)\/(\d+)\s*$/mu.exec(suite.output);
const names = [];
for (const line of suite.output.split('\n')) {
  const match = /^FAIL (.+?)\s*$/u.exec(line.replace(/\r$/u, ''));
  if (match) names.push(match[1]);
}
if (!summary) problems.push('нет строки «API TEST N/M» в выводе набора');
if (new Set(names).size !== names.length) problems.push('один провал назван несколько раз');

/* Сверка «набор = бюджет»: и числа, и имена провалов — из файла бюджета. */
if (budget) {
  if (summary) {
    const passed = Number(summary[2]);
    const total = Number(summary[3]);
    if (total !== budget.total) problems.push('всего ' + total + ', бюджет ждёт ' + budget.total);
    if (passed !== budget.passed) problems.push('пройдено ' + passed + ', бюджет ждёт ' + budget.passed);
    const wantStatus = budget.names.length > 0 ? 'FAILED' : 'OK';
    if (summary[1] !== wantStatus) problems.push('набор завершился ' + summary[1] + ', бюджет ждёт ' + wantStatus);
  }
  const have = new Set(names);
  const want = new Set(budget.names);
  for (const name of budget.names) if (!have.has(name)) problems.push('набор не совпал с бюджетом: нет провала ' + name);
  for (const name of names) if (!want.has(name)) problems.push('набор не совпал с бюджетом: лишний провал ' + name);
}

/* Свежесть по смыслу: просроченных фикстур (класс 0082/0113) быть не должно. */
const stale = names.filter((name) => STALE_PREFIXES.some((prefix) => name.startsWith(prefix)));
for (const name of stale) problems.push('провал просроченной фикстуры на месте: ' + name);
try {
  problems.push(...staleLiterals(fs.readFileSync(SUITE, 'utf8')));
} catch (error) {
  problems.push(String(error && error.message ? error.message : error));
}

if (problems.length === 0) {
  console.log('ATTENTION FRESH OK: ' + budget.passed + '/' + budget.total + ', провалов ' + names.length
    + ', stale ' + stale.length + ', дат 2026-11-0 в фикстурах обмена нет');
  process.exit(0);
}
console.error('ATTENTION FRESH FAILED');
for (const problem of problems) console.error('  ' + problem);
const tail = String(suite.output).trim().split('\n').slice(-2);
if (tail[0]) console.error('  хвост набора: ' + tail.join(' | '));
process.exit(1);
