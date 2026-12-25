/**
 * Задание 0621: фикстура подписи якорей в api.test — настоящая Ed25519.
 *
 * Подпись старого формата (by строкой, signature без algo/value) верификатор
 * 0204 отклонял fail-closed, и 0192 R5 падал на первом же утверждении. Страж
 * требует, чтобы фикстура подписывала canonical продукта тестовым ключом из
 * .wf-keys, а набор давал тот же итог и имена провалов, что ждёт бюджет;
 * попутно требует, чтобы api-box-path-portability был зелёным.
 *
 * 0628: литералы «245/246» и зашитое имя провала 0192 убраны — числа и имена
 * берутся из test/api-red-budget.test.mjs (единый источник бюджета, парсинг
 * как у box-path): 0621 и 0627 закрыли долг, и набор стал 246/246 без
 * провалов, а литералы краснели на каждом законном изменении бюджета. Смысл
 * стража прежний: фикстура подписи — ed25519, by — список, подпись от
 * approvalSigningText, box.path в провалах отсутствует.
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUDGET = path.join(ROOT, 'test', 'api-red-budget.test.mjs');
const TIMEOUT_MS = 150_000;
const BOX_PATH = 'box.path с «..» или абсолютный — 400 с рецептом';

/** Запустить тест репозитория дочерним процессом (exit 0 — error === null). */
function run(file) {
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join('test', file)], { cwd: ROOT, timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}

/** Секция фикстуры approvalDoc в api.test: от объявления до теста 0192 R5. */
function fixtureSection() {
  const source = fs.readFileSync(path.join(ROOT, 'test', 'api.test.mjs'), 'utf8');
  const start = source.indexOf('function approvalDoc(');
  const end = source.indexOf("await test('0192 R5", start);
  assert.ok(start >= 0 && end > start, 'в api.test нет фикстуры approvalDoc или теста 0192 R5');
  return source.slice(start, end);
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

/** Имена провалов из строк «FAIL <имя>» обоих потоков. */
function failureNames(combined) {
  const names = [];
  for (const line of combined.split('\n')) {
    const match = /^FAIL (.+?)\s*$/u.exec(line.replace(/\r$/u, ''));
    if (match) names.push(match[1]);
  }
  return names;
}

const budget = budgetContract();
const fixture = fixtureSection();
assert.match(fixture, /algo:\s*'ed25519'/u, 'в signature фикстуры нет algo: ed25519');
assert.match(fixture, /by:\s*\[/u, 'by в фикстуре — не список авторов');
assert.match(fixture, /approvalSigningText\(approval\)/u, 'подпись считается не от canonical продукта');

const suite = await run('api.test.mjs');
const combined = suite.stdout + '\n' + suite.stderr;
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
assert.ok(!budget.names.includes(BOX_PATH), 'бюджет всё ещё держит box.path');
if (budget.names.length > 0) {
  assert.ok(suite.error && suite.error.killed !== true, 'набор должен упасть ненулевым кодом и не по таймауту');
} else {
  assert.equal(suite.error, null, 'при пустом бюджете api.test обязан завершиться кодом 0');
}

const portability = await run('api-box-path-portability.test.mjs');
assert.equal(portability.error, null, 'api-box-path-portability: не exit 0: '
  + (String(portability.stderr).trim().split('\n').slice(-2).join(' | ') || 'нет вывода'));
console.log('API SIGNATURE FIXTURE OK: api.test ' + passed + '/' + total + ', провалов ' + names.length
  + ', ключ ed25519, by — список, box.path зелёный');
