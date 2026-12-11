import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/*
 * Задание 0395: страж размера.
 *
 * Проверяется поведение tools/size-guard.mjs на временных каталогах:
 * порог 1000 строк, один export class на файл, замороженный список
 * исключений (ровно по размеру проходит, на строку больше — нет, короче —
 * можно, новая запись — нельзя), --json и коды возврата. Ни один тест не
 * читает реальные файлы проекта, кроме самого инструмента: временные
 * каталоги создаются под os.tmpdir().
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const GUARD = path.join(ROOT, 'tools', 'size-guard.mjs');

let passed = 0;
const failures = [];
function test(name, body) {
  try {
    body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

function write(root, relative, content) {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
}

/* Ровно n логических строк: без перевода строки в конце. */
function lines(count) {
  return Array.from({ length: count }, (_, index) => 'const v' + index + ' = ' + index + ';').join('\n');
}

function project(options, body) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'size-guard-'));
  try {
    if (options.allowlist) {
      write(root, 'docs/size-guard.allowlist.json', JSON.stringify(options.allowlist, null, 2) + '\n');
    }
    for (const [relative, content] of Object.entries(options.files || {})) {
      write(root, relative, content);
    }
    body(root);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function allowlist(entries, allowedFiles) {
  return {
    version: 1,
    note: 'фикстура',
    allowedFiles: allowedFiles || entries.map((entry) => entry.file),
    entries,
  };
}

function guard(args, cwd) {
  const result = spawnSync(process.execPath, [GUARD, ...args], { cwd, encoding: 'utf8' });
  return { code: result.status, out: result.stdout || '', err: result.stderr || '' };
}

test('900 строк — проходит', () => {
  project({ files: { 'lib/small.js': lines(900) } }, (root) => {
    const result = guard([], root);
    assert.equal(result.code, 0, result.out + result.err);
    assert.match(result.out, /нарушений 0/u);
    assert.match(result.out, /ИТОГ: проверка пройдена/u);
  });
});

test('1000 строк — ровно предел, проходит', () => {
  project({ files: { 'lib/limit.js': lines(1000) } }, (root) => {
    const result = guard([], root);
    assert.equal(result.code, 0, result.out + result.err);
    assert.match(result.out, /нарушений 0/u);
  });
});

test('1001 строка — нарушение, код 1', () => {
  project({ files: { 'lib/big.js': lines(1001) } }, (root) => {
    const result = guard([], root);
    assert.equal(result.code, 1, result.out + result.err);
    assert.match(result.out, /ФАЙЛ \| СТРОК \| НАРУШЕНИЕ/u);
    assert.match(result.out, /lib\/big\.js \| 1001 \| длиннее 1000 строк: 1001/u);
    assert.match(result.out, /ИТОГ: есть нарушения/u);
  });
});

test('client.js в корне тоже проверяется', () => {
  project({ files: { 'client.js': lines(1001) } }, (root) => {
    const result = guard([], root);
    assert.equal(result.code, 1, result.out + result.err);
    assert.match(result.out, /^client\.js \| 1001 \| длиннее 1000 строк: 1001$/mu);
  });
});

test('вложенный каталог lib проверяется', () => {
  project({ files: { 'lib/sub/deep.js': lines(1001) } }, (root) => {
    const result = guard([], root);
    assert.equal(result.code, 1, result.out + result.err);
    assert.match(result.out, /lib\/sub\/deep\.js/u);
  });
});

test('--root проверяет указанный каталог из чужого cwd', () => {
  project({ files: { 'lib/big.js': lines(1001) } }, (root) => {
    const result = guard(['--root', root], ROOT);
    assert.equal(result.code, 1, result.out + result.err);
    assert.match(result.out, /lib\/big\.js \| 1001/u);
  });
});

test('два export class — нарушение', () => {
  const source = 'export class One {\n}\n\nexport class Two {\n}\n';
  project({ files: { 'lib/two.js': source } }, (root) => {
    const result = guard([], root);
    assert.equal(result.code, 1, result.out + result.err);
    assert.match(result.out, /lib\/two\.js/u);
    assert.match(result.out, /больше одного export class: 2/u);
  });
});

test('закомментированный export class не считается', () => {
  const source = '// export class Fake {}\n/*\nexport class Hidden {}\n*/\nexport class Real {\n}\n';
  project({ files: { 'lib/comment.js': source } }, (root) => {
    const result = guard([], root);
    assert.equal(result.code, 0, result.out + result.err);
    assert.match(result.out, /нарушений 0/u);
  });
});

test('файл из списка ровно по размеру — проходит', () => {
  const entry = { file: 'lib/big.js', lines: 1500, reason: 'распил на модули' };
  project({ allowlist: allowlist([entry]), files: { 'lib/big.js': lines(1500) } }, (root) => {
    const result = guard([], root);
    assert.equal(result.code, 0, result.out + result.err);
    assert.match(result.out, /lib\/big\.js \| 1500 \| исключение: в списке до 1500/u);
    assert.match(result.out, /исключений 1/u);
  });
});

test('файл из списка на строку больше — нарушение', () => {
  const entry = { file: 'lib/big.js', lines: 1500, reason: 'распил на модули' };
  project({ allowlist: allowlist([entry]), files: { 'lib/big.js': lines(1501) } }, (root) => {
    const result = guard([], root);
    assert.equal(result.code, 1, result.out + result.err);
    assert.match(result.out, /вырос: 1501 > 1500/u);
    assert.match(result.out, /ИТОГ: есть нарушения/u);
  });
});

test('файл из списка короче зафиксированного — проходит (сокращение разрешено)', () => {
  const entry = { file: 'lib/big.js', lines: 1500, reason: 'распил на модули' };
  project({ allowlist: allowlist([entry]), files: { 'lib/big.js': lines(1400) } }, (root) => {
    const result = guard([], root);
    assert.equal(result.code, 0, result.out + result.err);
    assert.match(result.out, /lib\/big\.js \| 1400 \| исключение: в списке до 1500/u);
  });
});

test('новая запись в списке исключений — нарушение', () => {
  const entries = [
    { file: 'lib/big.js', lines: 1500, reason: 'распил на модули' },
    { file: 'lib/other.js', lines: 900, reason: 'новая запись' },
  ];
  project({ allowlist: allowlist(entries, ['lib/big.js']), files: { 'lib/big.js': lines(1500), 'lib/other.js': lines(900) } }, (root) => {
    const result = guard([], root);
    assert.equal(result.code, 1, result.out + result.err);
    assert.match(result.out, /новая запись: lib\/other\.js/u);
    assert.match(result.out, /список исключений может только сокращаться/u);
  });
});

test('запись для несуществующего файла — нарушение', () => {
  const entries = [{ file: 'lib/gone.js', lines: 1500, reason: 'распил на модули' }];
  project({ allowlist: allowlist(entries), files: { 'lib/other.js': lines(10) } }, (root) => {
    const result = guard([], root);
    assert.equal(result.code, 1, result.out + result.err);
    assert.match(result.out, /lib\/gone\.js/u);
    assert.match(result.out, /не найден/u);
  });
});

test('--json отдаёт машиночитаемый отчёт', () => {
  project({ files: { 'lib/big.js': lines(1001) } }, (root) => {
    const result = guard(['--json'], root);
    assert.equal(result.code, 1, result.out + result.err);
    const report = JSON.parse(result.out);
    assert.equal(report.ok, false);
    assert.equal(report.limit, 1000);
    assert.equal(report.checked, 1);
    assert.equal(report.summary.violations, 1);
    assert.equal(report.violations.length, 1);
    assert.equal(report.violations[0].file, 'lib/big.js');
    assert.equal(report.violations[0].lines, 1001);
    assert.match(report.violations[0].violation, /длиннее 1000/u);
  });
});

test('--json на чистом проекте: ok=true и список исключений', () => {
  const entry = { file: 'lib/big.js', lines: 1500, reason: 'распил на модули' };
  project({ allowlist: allowlist([entry]), files: { 'lib/big.js': lines(1500) } }, (root) => {
    const result = guard(['--json'], root);
    assert.equal(result.code, 0, result.out + result.err);
    const report = JSON.parse(result.out);
    assert.equal(report.ok, true);
    assert.equal(report.allowlist.entries, 1);
    assert.equal(report.allowlisted.length, 1);
    assert.equal(report.allowlisted[0].file, 'lib/big.js');
    assert.equal(report.allowlisted[0].limit, 1500);
  });
});

test('неверные аргументы и отсутствующий корень — код 2', () => {
  project({}, (root) => {
    assert.equal(guard(['--bogus'], root).code, 2, 'неизвестный ключ');
    assert.equal(guard(['--root'], root).code, 2, '--root без значения');
  });
  const missing = path.join(os.tmpdir(), 'size-guard-missing-' + process.pid + '-' + Date.now());
  assert.equal(guard(['--root', missing], ROOT).code, 2, 'нет каталога проекта');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('SIZE-GUARD TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
