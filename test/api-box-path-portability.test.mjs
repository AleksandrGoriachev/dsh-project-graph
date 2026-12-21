/**
 * Задание 0619: провал box.path в api.test был дефектом теста: на POSIX
 * «C:/windows» — относительный путь, продукт справедливо принимает его как
 * папку внутри корня. Страж: api.test даёт тот же итог, что ждёт бюджет, и
 * ровно набор имён провалов из бюджета без box.path.
 *
 * 0621: литералы 241/246 и список пяти имён убраны — числа и имена берутся из
 * test/api-red-budget.test.mjs (единый источник бюджета), иначе страж краснел
 * на каждом законном снижении долга (после 0620 api.test уже 244/246).
 *
 * 0627: бюджет пуст (246/246, провалов 0), поэтому статус набора и код выхода
 * тоже берутся из бюджета: при известных провалах — FAILED и ненулевой код,
 * при пустом — OK и exit 0. Смысл стража прежний: box.path не проваливается,
 * литералы путей под process.platform.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SUITE = path.join(ROOT, 'test', 'api.test.mjs');
const BUDGET = path.join(ROOT, 'test', 'api-red-budget.test.mjs');
const TIMEOUT_MS = 150_000;
const BOX_PATH = 'box.path с «..» или абсолютный — 400 с рецептом';

/** api.test дочерним процессом: итог — в stdout, строки FAIL — в stderr. */
function runSuite() {
  return new Promise((resolve) => {
    execFile(process.execPath, [SUITE], { cwd: ROOT, timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}

/** Имена провалов из строк «FAIL <имя>» обоих потоков. */
function failureNames(combined) {
  const names = [];
  for (const line of combined.split('\n')) {
    const match = /^FAIL (.+?)\s*$/u.exec(line.replace(/\r$/u, ''));
    if (match) names.push(match[1]);
  }
  return names;
}

/** Ожидания бюджета: числа и имена провалов из api-red-budget.test.mjs. */
function budgetContract() {
  const source = fs.readFileSync(BUDGET, 'utf8');
  const passed = /const EXPECTED_PASSED = (\d+);/u.exec(source);
  const total = /const EXPECTED_TOTAL = (\d+);/u.exec(source);
  const block = /const EXPECTED_FAILURES = \[([\s\S]*?)\];/u.exec(source);
  assert.ok(passed && total && block, 'в api-red-budget.test.mjs нет EXPECTED_PASSED/EXPECTED_TOTAL/EXPECTED_FAILURES');
  const names = [];
  for (const match of block[1].matchAll(/'((?:[^'\\]|\\.)*)'/gu)) names.push(match[1]);
  return { passed: Number(passed[1]), total: Number(total[1]), names };
}

const budget = budgetContract();
const run = await runSuite();
const combined = run.stdout + '\n' + run.stderr;
const summary = /^API TEST (FAILED|OK): (\d+)\/(\d+)\s*$/mu.exec(combined);
assert.ok(summary, 'в выводе api.test нет строки «API TEST (FAILED|OK): N/M»');
const passed = Number(summary[2]);
const total = Number(summary[3]);
assert.equal(total, budget.total, 'всего проверок ' + total + ', бюджет ждёт ' + budget.total);
assert.equal(passed, budget.passed, 'api.test: ' + passed + '/' + total + ', бюджет ждёт ' + budget.passed);
const budgetStatus = budget.names.length > 0 ? 'FAILED' : 'OK';
assert.equal(summary[1], budgetStatus, 'набор напечатал ' + summary[1] + ', бюджет ждёт ' + budgetStatus);

const names = failureNames(combined);
assert.equal(new Set(names).size, names.length, 'один провал назван несколько раз');
assert.deepEqual(names.slice().sort(), budget.names.slice().sort(), 'набор провалов не тот, что ждёт бюджет');
assert.ok(!names.includes(BOX_PATH), 'box.path всё ещё проваливается');
if (budget.names.length > 0) {
  assert.ok(run.error && run.error.killed !== true, 'набор должен упасть ненулевым кодом и не по таймауту');
} else {
  assert.equal(run.error, null, 'при пустом бюджете api.test обязан завершиться кодом 0');
}
assert.ok(!budget.names.includes(BOX_PATH), 'бюджет всё ещё держит box.path');

const lines = fs.readFileSync(SUITE, 'utf8').split('\n');
const guardedPath = (literal, what) => {
  const found = lines.filter((line) => line.includes(literal));
  assert.ok(found.length > 0, 'в api.test нет ' + what + ' — проверка ослабла');
  for (const line of found) assert.match(line, /process\.platform/, what + ': нужна ветка process.platform');
};
guardedPath("'C:/windows'", 'виндового пробного пути');
guardedPath("'/etc'", 'POSIX-абсолютного пробного пути');
console.log('API BOX.PATH PORTABILITY OK: api.test ' + passed + '/' + total + ', провалов ' + names.length + ', box.path нет');
