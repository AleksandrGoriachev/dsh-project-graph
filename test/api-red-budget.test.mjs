/**
 * 0586: бюджет провалов API — поведение охраняется не только зелёными наборами.
 *
 * До 0627 у набора test/api.test.mjs был ровно один известный провал из 246
 * проверок. Этот страж запускает набор дочерним процессом и требует итог без
 * провалов: 246/246 и пустой список `FAIL <имя>`. Новый провал — падение
 * (поведение сломано), а «незаметно исчезнувшая проверка» — тоже падение:
 * бюджет нельзя выполнить меньше.
 *
 * 0620: три провала 0082/0113 ушли из бюджета — они были про просроченные
 * фикстуры (абсолютные даты писем) и вылечены относительными датами, не
 * продуктом. 0621: провал 0192 R5 ушёл — фикстура подписи стала настоящей
 * Ed25519-подписью (ключ в <root>/.wf-keys), верификатор прав и не менялся.
 * 0627: провал 0192 про пустой consumes ушёл — тест приведён к правилам
 * 0206 (default all-auto) и 0346 (предупреждение вместо отказа), строгий 409
 * проверяется там, где достижим: ручной пустой вход при применимом якоре v3.
 *
 * 0654: бюджет поднят 246 → 248 осознанно — принятое 0649 добавило в
 * test/api.test.mjs два route-теста link-на-копию (было 246 при контракте,
 * стало 248 при кандидате), набор даёт 248/248, провалов 0. Тесты 0651 живут
 * в отдельном наборе test/exchange-freshness.test.mjs и счётчик не меняли.
 * 0713: бюджет поднят 248 → 249 — принятое 0712 добавило в test/api.test.mjs
 * проверку вердикта тестера из сводки лога; набор даёт 249/249, провалов 0.
 * Числа живут только здесь, остальные стражи читают их.
 *
 * Набор печатает итог в stdout, а строки FAIL — в stderr (console.error),
 * поэтому оба потока разбираются вместе: контракт бюджета — итог и набор, а не
 * конкретный поток вывода.
 *
 * Запуск: node test/api-red-budget.test.mjs (exit 0 — бюджет в норме, 1 — нет).
 */
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TIMEOUT_MS = 300_000;
const EXPECTED_PASSED = 249;
const EXPECTED_TOTAL = 249;

/* Известных провалов нет: бюджет — 249/249, список FAIL обязан быть пустым. */
const EXPECTED_FAILURES = [];

/** Запустить набор API-проверок и вернуть оба потока вывода (не бросая). */
function runApiSuite() {
  return new Promise((resolve) => {
    execFile(
      process.execPath,
      ['test/api.test.mjs'],
      { cwd: ROOT, timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => {
        resolve({
          error,
          stdout: String(stdout === undefined || stdout === null ? '' : stdout),
          stderr: String(stderr === undefined || stderr === null ? '' : stderr),
        });
      },
    );
  });
}

/** Различия двух наборов имён: чего ждали и не увидели / что увидели лишнего. */
function setDifference(expected, actual) {
  const have = new Set(actual);
  const want = new Set(expected);
  return {
    missing: expected.filter((name) => !have.has(name)),
    extra: actual.filter((name) => !want.has(name)),
  };
}

/** Прогон: сравнить итог и набор провалов с бюджетом, вернуть отчёт. */
async function checkBudget() {
  const run = await runApiSuite();
  const combined = run.stdout + '\n' + run.stderr;
  const problems = [];

  const summary = /^API TEST (FAILED|OK): (\d+)\/(\d+)\s*$/mu.exec(combined);
  if (!summary) {
    problems.push('нет строки «API TEST FAILED: N/M» в выводе набора');
    return { ok: false, problems, run, names: [] };
  }
  const passed = Number(summary[2]);
  const total = Number(summary[3]);
  const expectedStatus = EXPECTED_FAILURES.length === 0 ? 'OK' : 'FAILED';
  if (summary[1] !== expectedStatus) problems.push('набор API напечатал ' + summary[1] + ', бюджет ждёт ' + expectedStatus);
  if (total !== EXPECTED_TOTAL) problems.push('всего проверок ' + total + ', бюджет ждёт ' + EXPECTED_TOTAL);
  if (passed !== EXPECTED_PASSED) problems.push('пройдено ' + passed + ', бюджет ждёт ' + EXPECTED_PASSED);

  const names = [];
  for (const line of combined.split('\n')) {
    const match = /^FAIL (.+?)\s*$/u.exec(line.replace(/\r$/u, ''));
    if (match) names.push(match[1]);
  }
  if (new Set(names).size !== names.length) problems.push('один провал назван несколько раз');
  if (names.length !== EXPECTED_FAILURES.length) {
    problems.push('провалов ' + names.length + ', бюджет ждёт ' + EXPECTED_FAILURES.length);
  }
  const difference = setDifference(EXPECTED_FAILURES, names);
  for (const name of difference.missing) problems.push('не хватает провала: ' + name);
  for (const name of difference.extra) problems.push('лишний провал: ' + name);
  return { ok: problems.length === 0, problems, run, names, passed, total };
}

const result = await checkBudget();
if (result.ok) {
  console.log('API RED BUDGET OK: ' + result.passed + '/' + result.total
    + ', провалов ' + result.names.length);
  process.exit(0);
}
console.error('API RED BUDGET FAILED');
for (const problem of result.problems) console.error('  ' + problem);
const tail = String(result.run && result.run.stderr ? result.run.stderr : '').trim().split('\n').slice(-3);
if (tail.length > 0 && tail[0] !== '') console.error('  хвост набора: ' + tail.join(' | '));
if (result.run && result.run.error) console.error('  процесс: ' + (result.run.error.message || String(result.run.error)));
process.exit(1);
