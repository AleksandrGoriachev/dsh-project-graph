/**
 * Задание 0405 — страховки чистки хранилища (tools/store-prune.mjs).
 *
 * Проверяются пять обещаний:
 *   1) `--store ~/.dsh` (и его предок, и домашний каталог) отвергается кодом 2
 *      с рецептом «укажите ~/.dsh/project-graph»; корень диска по-прежнему
 *      отвергается кодом 1;
 *   2) любой другой каталог внутри ~/.dsh (`~/.dsh/exchange`) отвергается кодом
 *      2 с тем же рецептом, а само хранилище `~/.dsh/project-graph` — нет:
 *      сухой прогон по нему работает;
 *   3) каталог с именем временного корня, у которого graph.json есть, но не
 *      читается или не разбирается, кандидатом не становится: он остаётся на
 *      диске и называется строкой «не разбирается: <имя>»;
 *   4) `--help` и отчёт говорят, что частичный отказ удаления даёт код 1, а
 *      повторный запуск дочищает остаток.
 *
 * Все хранилища — временные каталоги в os.tmpdir(); настоящее ~/.dsh не
 * читается и не меняется. Отказ потомка ~/.dsh проверяется подпроцессом с
 * подменённым домашним каталогом (USERPROFILE/HOME), а не подменой глобального
 * os.homedir(): сама проверка запрета каталог не читает. В сеть тест не ходит.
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
const DSH_HOME = path.join(os.homedir(), '.dsh');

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

/** Запуск инструмента во временном окружении. */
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
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0405-' + tag + '-')));
  scratch.push(dir);
  return dir;
}

function write(root, rel, text) {
  const full = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
}

/** Возраст каталога по времени изменения (по нему инструмент считает порог). */
function ageDir(dir, days) {
  const when = new Date(Date.now() - days * DAY_MS);
  fs.utimesSync(dir, when, when);
}

/** Сравнение путей без учёта регистра: Windows печатает путь в своём регистре. */
function samePath(actual, expected) {
  return path.resolve(String(actual)).toLowerCase() === path.resolve(String(expected)).toLowerCase();
}

/**
 * Хранилище для проверок отбора:
 *   pg-broken-*    — graph.json с битым JSON (не разбирается);
 *   pg-unreadable-* — graph.json — каталог (не читается);
 *   pg-trash-*     — обычный кандидат по имени (удаляется);
 *   dsh-graph-*    — второй обычный кандидат по имени.
 */
function brokenFixture(tag) {
  const store = tempDir('store-' + tag);

  const broken = path.join(store, 'pg-broken-' + tag);
  fs.mkdirSync(broken, { recursive: true });
  write(broken, 'graph.json', '{ "version": 1, "nodes": [\n');

  const unreadable = path.join(store, 'pg-unreadable-' + tag);
  fs.mkdirSync(unreadable, { recursive: true });
  fs.mkdirSync(path.join(unreadable, 'graph.json'));

  const trash = path.join(store, 'pg-trash-' + tag);
  fs.mkdirSync(trash, { recursive: true });
  write(trash, 'graph.json', '{}\n');
  write(trash, 'runs/x.json', '{}\n');

  const old = path.join(store, 'dsh-graph-old-' + tag);
  fs.mkdirSync(old, { recursive: true });
  write(old, 'graph.json', '{}\n');

  for (const dir of [broken, unreadable, trash, old]) ageDir(dir, 5);
  return { store, broken, unreadable, trash, old };
}

test('--store ~/.dsh отвергнут кодом 2 с рецептом, без чтения хранилища', () => {
  const result = run(['--store', DSH_HOME]);
  assert.equal(result.code, 2, '~/.dsh не отвергнут: ' + result.out.slice(0, 800));
  assert.match(result.out, /укажите ~\/\.dsh\/project-graph/iu, 'нет рецепта «укажите ~/.dsh/project-graph»: ' + result.out);
  assert.ok(result.out.toLowerCase().includes(path.resolve(DSH_HOME).toLowerCase()),
    'название переданного пути не напечатано: ' + result.out);
  assert.match(result.out, /предок|домашний каталог/iu, 'нет объяснения, почему путь запрещён: ' + result.out);
});

test('домашний каталог отвергнут кодом 2 с рецептом', () => {
  const home = os.homedir();
  const result = run(['--store', home]);
  assert.equal(result.code, 2, 'домашний каталог не отвергнут: ' + result.out.slice(0, 800));
  assert.match(result.out, /укажите ~\/\.dsh\/project-graph/iu, 'нет рецепта: ' + result.out);
  assert.ok(result.out.toLowerCase().includes(path.resolve(home).toLowerCase()),
    'название домашнего каталога не напечатано: ' + result.out);
});

test('предок ~/.dsh отвергнут кодом 2 (кроме корня диска: там прежний код 1)', () => {
  const ancestor = path.dirname(os.homedir());
  const result = run(['--store', ancestor]);
  if (path.resolve(ancestor) === path.parse(path.resolve(ancestor)).root) {
    assert.equal(result.code, 1, 'корень диска должен остаться отказом с кодом 1: ' + result.out);
    assert.match(result.out, /не чистится/u, 'нет объяснения отказа: ' + result.out);
    return;
  }
  assert.equal(result.code, 2, 'предок ~/.dsh не отвергнут: ' + result.out.slice(0, 800));
  assert.match(result.out, /укажите ~\/\.dsh\/project-graph/iu, 'нет рецепта: ' + result.out);
  assert.ok(result.out.toLowerCase().includes(path.resolve(ancestor).toLowerCase()),
    'название переданного предка не напечатано: ' + result.out);
});

/** Домашний каталог-подставка: проверка внутри ~/.dsh идёт только по путям. */
function fakeHome(tag) {
  const home = tempDir('home-' + tag);
  fs.mkdirSync(path.join(home, '.dsh'), { recursive: true });
  return home;
}

test('подкаталог ~/.dsh (~/.dsh/exchange) отвергнут кодом 2 с рецептом', () => {
  const home = fakeHome('exchange');
  const exchange = path.join(home, '.dsh', 'exchange');
  fs.mkdirSync(exchange, { recursive: true });
  const result = run(['--store', exchange], { env: { USERPROFILE: home, HOME: home } });
  assert.equal(result.code, 2, 'подкаталог ~/.dsh не отвергнут: ' + result.out.slice(0, 800));
  assert.match(result.out, /укажите ~\/\.dsh\/project-graph/iu, 'нет рецепта: ' + result.out);
  assert.ok(result.out.toLowerCase().includes(path.resolve(exchange).toLowerCase()),
    'название переданного пути не напечатано: ' + result.out);
  assert.match(result.out, /внутри ~\/\.dsh/iu, 'нет объяснения, почему путь запрещён: ' + result.out);
  assert.ok(fs.existsSync(exchange), 'отказ успел тронуть каталог');
});

test('~/.dsh/project-graph не отвергается: сухой прогон по нему работает', () => {
  const home = fakeHome('store');
  const store = path.join(home, '.dsh', 'project-graph');
  const live = path.join(store, 'live-project');
  fs.mkdirSync(live, { recursive: true });
  write(live, 'graph.json', JSON.stringify({ version: 1, nodes: [], edges: [], root: REPO }, null, 2) + '\n');
  const result = run(['--store', store], { env: { USERPROFILE: home, HOME: home } });
  assert.equal(result.code, 0, 'рабочее хранилище отвергнуто: ' + result.out.slice(0, 800));
  assert.equal(/ОТКАЗ/u.test(result.out), false, 'в отчёте отказ: ' + result.out);
  assert.ok(result.out.toLowerCase().includes(path.resolve(store).toLowerCase()),
    'хранилище не названо в отчёте: ' + result.out);
  assert.match(result.out, /сохранён: live-project/u,
    'сухой прогон не осмотрел хранилище: ' + result.out);
  assert.match(result.out, /кандидатов 0/u,
    'живой каталог хранилища не должен быть кандидатом: ' + result.out);
});

test('корень диска остаётся отказом с кодом 1', () => {
  const disk = path.parse(REPO).root;
  const result = run(['--store', disk]);
  assert.equal(result.code, 1, 'корень диска не отвергнут кодом 1: ' + result.out.slice(0, 400));
  assert.match(result.out, /не чистится/u, 'нет объяснения отказа: ' + result.out);
});

test('сухой прогон: неразбираемые pg-* сохранены и названы, в счётчик не входят', () => {
  const f = brokenFixture('dry');
  const result = run(['--store', f.store]);
  assert.equal(result.code, 0, 'сухой прогон упал: ' + result.out.slice(0, 800));
  assert.match(result.out, /кандидатов 2, занято/u, 'неразбираемые попали в кандидаты: ' + result.out);
  assert.ok(result.out.includes('не разбирается: ' + path.basename(f.broken)),
    'битый graph.json не назван строкой «не разбирается»: ' + result.out);
  assert.ok(result.out.includes('не разбирается: ' + path.basename(f.unreadable)),
    'нечитаемый graph.json не назван строкой «не разбирается»: ' + result.out);
  const listStart = result.out.split('\n').findIndex((line) => line.startsWith('Кандидаты'));
  const candidateNames = result.out.split('\n')
    .slice(listStart + 1)
    .filter((line) => line.startsWith('  '))
    .map((line) => line.slice(2).split(' — ')[0]);
  assert.equal(candidateNames.includes(path.basename(f.broken)), false,
    'битый каталог попал в список кандидатов: ' + result.out);
  assert.ok(fs.existsSync(f.broken), 'сухой прогон удалил неразбираемый каталог');
  assert.ok(fs.existsSync(f.unreadable), 'сухой прогон удалил нечитаемый каталог');
});

test('--apply --yes не удаляет неразбираемые, обычные кандидаты удаляются', () => {
  const f = brokenFixture('apply');
  const result = run(['--store', f.store, '--apply', '--yes', '--older-than', '0']);
  assert.equal(result.code, 0, '--apply --yes упал: ' + result.out.slice(0, 800));
  assert.match(result.out, /Удалено каталогов: 2, освобождено [0-9]+\.[0-9] МБ/u,
    'удалено не два кандидата: ' + result.out);
  assert.ok(fs.existsSync(f.broken), 'неразбираемый каталог удалён');
  assert.ok(fs.existsSync(path.join(f.broken, 'graph.json')), 'graph.json неразбираемого каталога удалён');
  assert.ok(fs.existsSync(f.unreadable), 'нечитаемый каталог удалён');
  assert.equal(fs.existsSync(f.trash), false, 'обычный кандидат pg-trash не удалён');
  assert.equal(fs.existsSync(f.old), false, 'обычный кандидат dsh-graph не удалён');
  assert.equal(result.out.includes('удалён: ' + path.basename(f.broken)), false,
    'инструмент объявил удаление неразбираемого каталога: ' + result.out);
});

test('--help: строка о частичном отказе (код 1) и дочистке повтором', () => {
  const result = run(['--help']);
  assert.equal(result.code, 0, '--help упал: ' + result.out.slice(0, 400));
  assert.match(result.out, /частичн/iu, 'в справке нет строки о частичном отказе: ' + result.out);
  assert.match(result.out, /код 1/u, 'в справке нет кода 1: ' + result.out);
  assert.match(result.out, /повторн/iu, 'в справке нет строки о повторном запуске: ' + result.out);
  assert.match(result.out, /дочищ/iu, 'в справке нет строки о дочистке остатка: ' + result.out);
});

test('отчёт сухого прогона: частичный отказ удаления даёт код 1, повтор дочищает', () => {
  const f = brokenFixture('note');
  const result = run(['--store', f.store]);
  assert.equal(result.code, 0, 'сухой прогон упал: ' + result.out.slice(0, 800));
  assert.match(result.out, /Частичный отказ удаления[^\n]*код 1/iu,
    'в отчёте нет строки о частичном отказе с кодом 1: ' + result.out);
  assert.match(result.out, /повторный запуск дочищает/iu, 'в отчёте нет строки о дочистке: ' + result.out);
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
console.log('STORE-PRUNE SAFETY ' + (failures.length === 0 ? 'OK' : 'FAILED')
  + ': ' + passed + '/' + (passed + failures.length));
process.exit(failures.length === 0 ? 0 : 1);
