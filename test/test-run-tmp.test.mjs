/**
 * Задание 0731 — прогон тестов не оставляет каталогов во внешнем TMPDIR.
 *
 * Страж собирает минимальный репозиторий (tools/test.mjs — копия нашего),
 * запускает его с TMPDIR/TEMP/TMP, указывающими на отдельный внешний каталог,
 * и проверяет два исхода:
 *   1) падающий набор (создаёт mkdtemp в os.tmpdir() и выходит с кодом 1) —
 *      exit != 0 не замаскирован, а во внешнем TMPDIR после прогона 0 записей;
 *   2) тот же репозиторий без падающего набора — exit 0 и снова 0 записей.
 *
 * Внешний TMPDIR и сам минимальный репозиторий — отдельные временные каталоги
 * с префиксом pg-0731-; оба удаляются в finally. Вывод: TEST RUN TMP OK: N/N
 * или FAILED, код 1.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '..');
const externalTmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0731-'));
const repoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0731-repo-'));

let passed = 0;
let total = 0;
const failures = [];

function check(condition, label, detail) {
  total += 1;
  if (condition) {
    passed += 1;
    return;
  }
  const text = label + (detail ? ': ' + detail : '');
  failures.push(text);
  console.log('FAIL ' + text);
}

function write(relative, content) {
  const file = path.join(repoDir, relative);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

function leftovers() {
  try {
    return fs.readdirSync(externalTmp).sort();
  } catch {
    return ['<внешний TMPDIR не читается>'];
  }
}

function runFixture() {
  const result = spawnSync(process.execPath, [path.join(repoDir, 'tools', 'test.mjs')], {
    cwd: repoDir,
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: externalTmp, TEMP: externalTmp, TMP: externalTmp },
  });
  return {
    error: result.error,
    status: result.status,
    output: ((result.stdout || '') + (result.stderr || '')).trim(),
  };
}

try {
  write('package.json', JSON.stringify({ name: 'pg-0731-fixture', private: true, type: 'module' }, null, 2) + '\n');
  fs.mkdirSync(path.join(repoDir, 'tools'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'tools', 'test.mjs'), path.join(repoDir, 'tools', 'test.mjs'));
  fs.mkdirSync(path.join(repoDir, 'lib'), { recursive: true });
  write('test/fail.test.mjs', [
    "import fs from 'node:fs';",
    "import os from 'node:os';",
    "import path from 'node:path';",
    "fs.mkdtempSync(path.join(os.tmpdir(), 'leak-'));",
    "console.log('FAIL leak fixture');",
    'process.exit(1);',
    '',
  ].join('\n'));
  write('test/pass.test.mjs', "console.log('OK');\n");

  /* Красный набор: код падения сохранён, каталог leak-* не остался снаружи. */
  const red = runFixture();
  check(red.error === undefined, 'красный прогон запустился', red.error ? String(red.error.message || red.error) : '');
  check(red.status !== 0, 'exit != 0 у падающего набора', 'exit=' + red.status);
  check(/TESTS FAILED/u.test(red.output), 'в выводе есть провал набора', red.output.slice(-400));
  const redLeft = leftovers();
  check(redLeft.length === 0, 'после красного прогона во внешнем TMPDIR 0 подкаталогов', redLeft.join(', '));

  /* Убираем падающий набор: тот же репозиторий, зелёный прогон. */
  fs.rmSync(path.join(repoDir, 'test', 'fail.test.mjs'), { force: true });
  const green = runFixture();
  check(green.error === undefined, 'зелёный прогон запустился', green.error ? String(green.error.message || green.error) : '');
  check(green.status === 0, 'exit 0 у зелёного набора', 'exit=' + green.status);
  check(/TESTS OK/u.test(green.output), 'в выводе есть TESTS OK', green.output.slice(-400));
  const greenLeft = leftovers();
  check(greenLeft.length === 0, 'после зелёного прогона во внешнем TMPDIR 0 подкаталогов', greenLeft.join(', '));
} finally {
  try { fs.rmSync(externalTmp, { recursive: true, force: true, maxRetries: 5 }); } catch { /* уборка */ }
  try { fs.rmSync(repoDir, { recursive: true, force: true, maxRetries: 5 }); } catch { /* уборка */ }
}

if (failures.length === 0) {
  console.log('TEST RUN TMP OK: ' + passed + '/' + total);
  process.exit(0);
}
console.log('TEST RUN TMP FAILED: ' + passed + '/' + total);
for (const failure of failures) console.log('  ' + failure);
process.exit(1);
