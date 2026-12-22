/**
 * Задание 0396 — чистка временного каталога документации (tools/tmp-prune.mjs).
 *
 * Проверяется обещание инструмента: без ключа — сухой прогон, который ничего не
 * удаляет; --apply удаляет только файлы старше N суток, свежие остаются; пустой
 * и отсутствующий каталог не падают; неверные аргументы дают код 2.
 *
 * Все каталоги — временные в os.tmpdir(); настоящий docs/.tmp и настоящий
 * репозиторий не трогаются, в сеть тест не ходит.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const TOOL = path.join(REPO, 'tools', 'tmp-prune.mjs');
const DAY_MS = 24 * 60 * 60 * 1000;

let passed = 0;
const failures = [];
const scratch = [];

function test(name, body) {
  try {
    body();
    passed += 1;
    console.log('ok ' + passed + ' — ' + name);
  } catch (error) {
    failures.push({ name, error });
  }
}

function tool(args, cwd) {
  const result = spawnSync(process.execPath, [TOOL, ...args], {
    cwd: cwd || REPO,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
  });
  return {
    code: result.status === null ? 1 : result.status,
    stdout: String(result.stdout || ''),
    stderr: String(result.stderr || ''),
    out: String(result.stdout || '') + String(result.stderr || ''),
  };
}

function tempDir(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0396-prune-' + tag + '-'));
  scratch.push(dir);
  return dir;
}

function write(root, rel, text) {
  const full = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
}

/** Возраст файла по времени изменения, в сутках. */
function age(root, rel, days) {
  const when = new Date(Date.now() - days * DAY_MS);
  fs.utimesSync(path.join(root, ...rel.split('/')), when, when);
}

function exists(root, rel) {
  return fs.existsSync(path.join(root, ...rel.split('/')));
}

/** Каталог с двумя старыми и двумя свежими файлами. */
function fixture(tag) {
  const root = tempDir(tag);
  write(root, 'old.log', 'старый журнал\n');
  age(root, 'old.log', 20);
  write(root, 'recent.log', 'свежий журнал\n');
  age(root, 'recent.log', 1);
  write(root, 'jobs/old-job.json', '{}\n');
  age(root, 'jobs/old-job.json', 30);
  write(root, 'jobs/fresh-job.json', '{}\n');
  age(root, 'jobs/fresh-job.json', 2);
  return root;
}

test('без ключей — сухой прогон: таблица «путь — файлов — старше N суток», ничего не удалено', () => {
  const root = fixture('dry');
  const result = tool(['--root', root, '--days', '14']);
  assert.equal(result.code, 0, 'сухой прогон упал: ' + result.out.slice(0, 800));
  assert.match(result.out, /путь\s+\| файлов \| старше 14 суток/u, 'нет таблицы «путь — файлов — старше 14 суток»: ' + result.out);
  assert.match(result.out, /old\.log/u, 'в таблице нет старого файла');
  assert.match(result.out, /recent\.log/u, 'в таблице нет свежего файла');
  assert.match(result.out, /jobs/u, 'в таблице нет каталога');
  assert.match(result.out, /Итог: файлов 4, старше 14 суток — 2/u, 'итог неверен: ' + result.out);
  assert.match(result.out, /ничего не удалено/iu, 'сухой прогон не говорит, что ничего не удалено');
  for (const rel of ['old.log', 'recent.log', 'jobs/old-job.json', 'jobs/fresh-job.json']) {
    assert.ok(exists(root, rel), 'сухой прогон удалил файл: ' + rel);
  }
});

test('--apply удаляет только старое, свежее остаётся', () => {
  const root = fixture('apply');
  const result = tool(['--root', root, '--days', '14', '--apply']);
  assert.equal(result.code, 0, '--apply упал: ' + result.out.slice(0, 800));
  assert.match(result.out, /Удалено файлов: 2/u, 'удалено не два старых файла: ' + result.out);
  assert.equal(exists(root, 'old.log'), false, 'старый файл не удалён');
  assert.equal(exists(root, 'jobs/old-job.json'), false, 'старый файл в каталоге не удалён');
  assert.ok(exists(root, 'recent.log'), 'свежий файл удалён');
  assert.ok(exists(root, 'jobs/fresh-job.json'), 'свежий файл в каталоге удалён');
  assert.ok(exists(root, 'jobs'), 'каталог удалён вместе с файлами');
});

test('порог по умолчанию — 14 суток: 15-суточный удаляется, 13-суточный остаётся', () => {
  const root = tempDir('threshold');
  write(root, 'older.log', '15 суток\n');
  age(root, 'older.log', 15);
  write(root, 'younger.log', '13 суток\n');
  age(root, 'younger.log', 13);
  const result = tool(['--root', root, '--apply']);
  assert.equal(result.code, 0, '--apply упал: ' + result.out.slice(0, 800));
  assert.equal(exists(root, 'older.log'), false, 'файл старше 14 суток остался');
  assert.ok(exists(root, 'younger.log'), 'файл младше 14 суток удалён');
  assert.match(result.out, /старше 14 суток/u, 'порог по умолчанию не назван');
});

test('пустой каталог не падает', () => {
  const root = tempDir('empty');
  const result = tool(['--root', root, '--days', '14', '--apply']);
  assert.equal(result.code, 0, 'пустой каталог уронил инструмент: ' + result.out.slice(0, 800));
  assert.match(result.out, /Итог: файлов 0/u, 'итог пустого каталога неверен: ' + result.out);
  assert.match(result.out, /Удалено файлов: 0/u, 'пустой каталог что-то удалил');
});

test('отсутствующий каталог — не ошибка: чистить нечего', () => {
  const root = path.join(tempDir('missing'), 'нет-такого');
  const result = tool(['--root', root]);
  assert.equal(result.code, 0, 'отсутствие каталога дало ошибку: ' + result.out.slice(0, 800));
  assert.match(result.out, /чистить нечего/iu, 'инструмент не объяснил, что чистить нечего: ' + result.out);
});

test('по умолчанию проверяется docs/.tmp текущего каталога', () => {
  const cwd = tempDir('cwd');
  write(cwd, 'docs/.tmp/old.log', 'старый журнал\n');
  age(cwd, 'docs/.tmp/old.log', 40);
  const result = tool([], cwd);
  assert.equal(result.code, 0, 'запуск без ключей упал: ' + result.out.slice(0, 800));
  assert.match(result.out, /docs[\\/]\.tmp/u, 'инструмент не взял docs/.tmp по умолчанию: ' + result.out);
  assert.match(result.out, /old\.log/u, 'старый файл из docs/.tmp не показан');
  assert.ok(exists(cwd, 'docs/.tmp/old.log'), 'сухой прогон по умолчанию удалил файл');
});

test('неверные аргументы дают код 2 и ничего не удаляют', () => {
  const root = fixture('args');
  for (const args of [['--root', root, '--days', 'abc'], ['--root', root, '--days', '0'], ['--wat'], ['--apply', '--dry-run']]) {
    const result = tool(args);
    assert.equal(result.code, 2, 'аргументы ' + args.join(' ') + ' не отвергнуты: ' + result.out.slice(0, 500));
  }
  assert.ok(exists(root, 'old.log'), 'неверные аргументы удалили файл');
});

for (const item of failures) {
  console.error('FAIL ' + item.name);
  console.error('  ' + (item.error && item.error.message ? item.error.message.split('\n').slice(0, 8).join('\n  ') : String(item.error)));
}
for (const dir of scratch) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* временный каталог не мешает результату */
  }
}
console.log('TMP-PRUNE TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + (passed + failures.length));
process.exit(failures.length === 0 ? 0 : 1);
