/**
 * 0627: тест 0192 приведён к правилам 0206/0346 — долг api.test закрыт.
 *
 * Страж держит результат: набор API даёт 246/246 без провалов (бюджет пуст),
 * а оба стража, которые читают test/api-red-budget.test.mjs, зелёные. Раньше
 * проверки по отдельности видели старый долг; здесь они запускаются одной
 * командой — так и принимается правка теста.
 *
 * Запуск: node test/api-default-consumes.test.mjs (exit 0 — закрыто, 1 — нет).
 */
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TIMEOUT_MS = 240_000;
const SUITE = 'api.test.mjs';
const BUDGET_GUARDS = ['api-attention-freshness.test.mjs', 'api-box-path-portability.test.mjs'];

/** Запустить тест репозитория дочерним процессом, не бросая на ненулевом коде. */
function run(file) {
  return new Promise((resolve) => {
    execFile(process.execPath, [path.join('test', file)], { cwd: ROOT, timeout: TIMEOUT_MS, maxBuffer: 64 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') }));
  });
}

/** Строки «FAIL <имя>»: набор печатает их в stderr, контракт — оба потока. */
function failureNames(output) {
  const names = [];
  for (const line of output.split('\n')) {
    const match = /^FAIL (.+?)\s*$/u.exec(line.replace(/\r$/u, ''));
    if (match) names.push(match[1]);
  }
  return names;
}

const suite = await run(SUITE);
const combined = suite.stdout + '\n' + suite.stderr;
const summary = /^API TEST (FAILED|OK): (\d+)\/(\d+)\s*$/mu.exec(combined);
assert.ok(summary, 'в выводе api.test нет строки «API TEST (FAILED|OK): N/M»');
assert.equal(suite.error, null, 'api.test завершился не нулевым кодом: '
  + String(suite.stderr).trim().split('\n').slice(-2).join(' | '));
assert.equal(summary[1], 'OK', 'набор API обязан напечатать OK: провалов быть не должно');
assert.equal(Number(summary[2]), 246, 'api.test: ' + summary[2] + '/' + summary[3] + ', ждём 246/246');
assert.equal(Number(summary[3]), 246, 'api.test: ' + summary[2] + '/' + summary[3] + ', ждём 246/246');
const names = failureNames(combined);
assert.equal(new Set(names).size, names.length, 'один провал назван несколько раз');
assert.deepEqual(names, [], 'список провалов обязан быть пустым, а он: ' + JSON.stringify(names));

for (const guard of BUDGET_GUARDS) {
  const result = await run(guard);
  assert.equal(result.error, null, guard + ': не exit 0: '
    + (String(result.stderr).trim().split('\n').slice(-2).join(' | ') || 'нет вывода'));
}

console.log('API DEFAULT CONSUMES OK: api.test 246/246, провалов 0, стражи бюджета зелёные');
