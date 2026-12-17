/**
 * Задание 0403 — чистка хранилища project-graph (tools/store-prune.mjs).
 *
 * Проверяется обещание инструмента: сухой прогон по умолчанию ничего не
 * удаляет и называет счётчики; --apply без --yes отказывает кодом 2; удаление
 * идёт только с --apply --yes, только по кандидатам и только старше порога;
 * живой каталог воркспейса (корень вне os.tmpdir()) сохраняется всегда;
 * отчёт называет сохранённые каталоги и «моложе срока».
 *
 * Хранилище в тесте — временный каталог в os.tmpdir(); настоящее ~/.dsh не
 * читается и не трогается, в сеть тест не ходит.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const TOOL = path.join(REPO, 'tools', 'store-prune.mjs');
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

/** Запуск инструмента; среда по умолчанию наследуется, но подменяется в тестах. */
function run(args, options = {}) {
  const result = spawnSync(process.execPath, [TOOL, ...args], {
    cwd: options.cwd || REPO,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    windowsHide: true,
    env: { ...process.env, ...(options.env || {}) },
  });
  return {
    code: result.status === null ? 1 : result.status,
    stdout: String(result.stdout || ''),
    stderr: String(result.stderr || ''),
    out: String(result.stdout || '') + String(result.stderr || ''),
  };
}

/** Временный каталог с разрешённым (длинным) путём: Windows temp бывает 8.3. */
function tempDir(tag) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0403-' + tag + '-')));
  scratch.push(dir);
  return dir;
}

function write(root, rel, text) {
  const full = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
}

/** graph.json хранилища: с полем root или без него. */
function writeGraph(dir, root) {
  const document = { version: 1, nodes: [], edges: [], root };
  write(dir, 'graph.json', JSON.stringify(document, null, 2) + '\n');
}

/** Возраст каталога по времени изменения (по нему инструмент считает порог). */
function ageDir(dir, days) {
  const when = new Date(Date.now() - days * DAY_MS);
  fs.utimesSync(dir, when, when);
}

/**
 * Хранилище с полным набором случаев:
 *   pg-old-*      — мусор по имени (graph.json без root);
 *   dsh-graph-*   — мусор по имени;
 *   proj-temp-*   — мусор по graph.json с временным корнем;
 *   pg-workspace-live-* — живой корень вне temp (имя похоже на мусор, но он живой);
 *   notes-*       — каталог без graph.json и с «не временным» именем;
 *   loose.txt     — файл в корне хранилища (не каталог, не кандидат).
 */
function fixture(tag, options = {}) {
  const store = tempDir('store-' + tag);
  const trash = [];

  const byName = path.join(store, 'pg-old-' + tag);
  fs.mkdirSync(byName, { recursive: true });
  write(byName, 'graph.json', '{}\n');
  trash.push(byName);

  const byDsh = path.join(store, 'dsh-graph-old-' + tag);
  fs.mkdirSync(byDsh, { recursive: true });
  write(byDsh, 'runs/x.json', '{}\n');
  trash.push(byDsh);

  const tempProject = tempDir('root-' + tag);
  const byGraph = path.join(store, 'proj-temp-' + tag);
  fs.mkdirSync(byGraph, { recursive: true });
  writeGraph(byGraph, tempProject);
  trash.push(byGraph);

  const live = path.join(store, 'pg-workspace-live-' + tag);
  fs.mkdirSync(live, { recursive: true });
  writeGraph(live, REPO);

  const other = path.join(store, 'notes-' + tag);
  fs.mkdirSync(other, { recursive: true });
  write(other, 'note.txt', 'не graph\n');

  write(store, 'loose.txt', 'служебный файл хранилища\n');

  const outside = tempDir('outside-' + tag);
  write(outside, 'keep.txt', 'не трогать\n');

  const ageDays = options.ageDays === undefined ? 5 : options.ageDays;
  if (ageDays !== 0) for (const dir of trash) ageDir(dir, ageDays);

  return { store, trash, live, other, tempProject, outside };
}

test('без ключей — сухой прогон: счётчики, имена, сохранённый, ничего не удалено', () => {
  const f = fixture('dry');
  const result = run(['--store', f.store]);
  assert.equal(result.code, 0, 'сухой прогон упал: ' + result.out.slice(0, 800));
  assert.match(result.out, /кандидатов 3, занято [0-9]+\.[0-9] МБ/u, 'счётчики не названы: ' + result.out);
  for (const dir of f.trash) {
    assert.ok(result.out.includes(path.basename(dir)), 'кандидат не назван: ' + path.basename(dir));
  }
  assert.match(result.out, /сохранён: pg-workspace-live-dry/u, 'живой каталог не назван сохранённым: ' + result.out);
  assert.match(result.out, /не кандидат: notes-dry/u, 'каталог без graph.json не назван не-кандидатом: ' + result.out);
  assert.match(result.out, /моложе срока: 0/u, 'кандидаты не названы в сроке: ' + result.out);
  assert.match(result.out, /Сухой прогон: ничего не удалено/u, 'нет строки про сухой прогон: ' + result.out);
  assert.match(result.out, /Что сделать/u, 'нет строки «что сделать»: ' + result.out);
  for (const dir of f.trash) assert.ok(fs.existsSync(dir), 'сухой прогон удалил: ' + path.basename(dir));
  assert.ok(fs.existsSync(f.live), 'сухой прогон удалил живой каталог');
  assert.ok(fs.existsSync(path.join(f.store, 'loose.txt')), 'сухой прогон удалил файл хранилища');
});

test('--apply без --yes — отказ с кодом 2 и рецептом, ничего не удалено', () => {
  const f = fixture('noyes');
  const result = run(['--store', f.store, '--apply']);
  assert.equal(result.code, 2, '--apply без --yes не отвергнут: ' + result.out.slice(0, 800));
  assert.match(result.out, /повторите с --yes/u, 'нет рецепта «повторите с --yes»: ' + result.out);
  for (const dir of f.trash) assert.ok(fs.existsSync(dir), '--apply без --yes удалил: ' + path.basename(dir));
  assert.ok(fs.existsSync(f.live), '--apply без --yes удалил живой каталог');
});

test('--apply --yes удаляет только мусорные, живой и посторонние остаются', () => {
  const f = fixture('apply');
  const result = run(['--store', f.store, '--apply', '--yes']);
  assert.equal(result.code, 0, '--apply --yes упал: ' + result.out.slice(0, 800));
  assert.match(result.out, /Удалено каталогов: 3, освобождено [0-9]+\.[0-9] МБ/u, 'итог удаления неверен: ' + result.out);
  for (const dir of f.trash) {
    const name = path.basename(dir);
    assert.equal(fs.existsSync(dir), false, 'мусорный каталог не удалён: ' + name);
    assert.ok(result.out.includes('удалён: ' + name), 'удаление не названо: ' + name);
  }
  assert.ok(fs.existsSync(f.live), 'живой каталог удалён');
  assert.ok(fs.existsSync(path.join(f.live, 'graph.json')), 'graph.json живого каталога удалён');
  assert.ok(fs.existsSync(f.other), 'каталог без graph.json удалён');
  assert.ok(fs.existsSync(path.join(f.store, 'loose.txt')), 'файл в корне хранилища удалён');
  assert.ok(fs.existsSync(f.tempProject), 'временный корень вне хранилища удалён');
  assert.ok(fs.existsSync(path.join(f.outside, 'keep.txt')), 'каталог вне хранилища удалён');
});

test('порог по умолчанию 1 сутки: свежие не удаляются и названы «моложе срока»', () => {
  const f = fixture('young', { ageDays: 0 });
  const result = run(['--store', f.store, '--apply', '--yes']);
  assert.equal(result.code, 0, '--apply --yes упал: ' + result.out.slice(0, 800));
  assert.match(result.out, /моложе срока: 3 \(порог 1 сут\.\)/u, 'свежие кандидаты не названы: ' + result.out);
  assert.match(result.out, /Удалено каталогов: 0/u, 'свежие кандидаты удалены: ' + result.out);
  for (const dir of f.trash) assert.ok(fs.existsSync(dir), 'свежий кандидат удалён: ' + path.basename(dir));

  const forced = run(['--store', f.store, '--apply', '--yes', '--older-than', '0']);
  assert.equal(forced.code, 0, '--older-than 0 упал: ' + forced.out.slice(0, 800));
  assert.match(forced.out, /Удалено каталогов: 3/u, '--older-than 0 не удалил свежие: ' + forced.out);
  for (const dir of f.trash) assert.equal(fs.existsSync(dir), false, '--older-than 0 не удалил: ' + path.basename(dir));
  assert.ok(fs.existsSync(f.live), '--older-than 0 удалил живой каталог');
});

test('DSH_PROJECT_GRAPH_STORE читается, явный --store главнее', () => {
  const f = fixture('env');
  const fromEnv = run([], { env: { DSH_PROJECT_GRAPH_STORE: f.store } });
  assert.equal(fromEnv.code, 0, 'запуск с переменной среды упал: ' + fromEnv.out.slice(0, 800));
  assert.match(fromEnv.out, /кандидатов 3, занято/u, 'переменная среды не взята: ' + fromEnv.out);
  assert.ok(fromEnv.out.includes('pg-old-env'), 'кандидат из хранилища среды не назван');

  const empty = tempDir('store-empty');
  const fromFlag = run(['--store', empty], { env: { DSH_PROJECT_GRAPH_STORE: f.store } });
  assert.equal(fromFlag.code, 0, 'явный --store упал: ' + fromFlag.out.slice(0, 800));
  assert.match(fromFlag.out, /кандидатов 0, занято 0\.0 МБ/u, '--store не главнее среды: ' + fromFlag.out);
});

test('отсутствующее хранилище — не ошибка: чистить нечего', () => {
  const missing = path.join(tempDir('store-missing'), 'нет-такого');
  const result = run(['--store', missing]);
  assert.equal(result.code, 0, 'отсутствие хранилища дало ошибку: ' + result.out.slice(0, 800));
  assert.match(result.out, /чистить нечего/iu, 'инструмент не объяснил, что чистить нечего: ' + result.out);
});

test('неверные аргументы — код 2 и ничего не удаляют', () => {
  const f = fixture('args');
  const cases = [
    ['--store', f.store, '--older-than', 'abc'],
    ['--store', f.store, '--older-than', '-1'],
    ['--store', f.store, '--older-than'],
    ['--store'],
    ['--wat'],
    ['--store', f.store, '--apply', '--dry-run'],
  ];
  for (const args of cases) {
    const result = run(args);
    assert.equal(result.code, 2, 'аргументы ' + args.join(' ') + ' не отвергнуты: ' + result.out.slice(0, 400));
  }
  for (const dir of f.trash) assert.ok(fs.existsSync(dir), 'неверные аргументы удалили: ' + path.basename(dir));
});

test('корень диска хранилищем не считается — отказ с кодом 1', () => {
  const disk = path.parse(REPO).root;
  const result = run(['--store', disk]);
  assert.equal(result.code, 1, 'корень диска не отвергнут: ' + result.out.slice(0, 400));
  assert.match(result.out, /не чистится/u, 'нет объяснения отказа: ' + result.out);
});

for (const item of failures) {
  console.error('FAIL ' + item.name);
  console.error('  ' + (item.error && item.error.message
    ? item.error.message.split('\n').slice(0, 8).join('\n  ')
    : String(item.error)));
}
for (const dir of scratch) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* временный каталог не мешает результату */
  }
}
console.log('STORE-PRUNE TEST ' + (failures.length === 0 ? 'OK' : 'FAILED')
  + ': ' + passed + '/' + (passed + failures.length));
process.exit(failures.length === 0 ? 0 : 1);
