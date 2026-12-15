/**
 * Задание 0378 — страж устаревшего staging в инструменте публикации.
 *
 * Живой случай 27.11: после подъёма версии пакета запуск --push --release
 * взял staging от прежней версии — пуш ответил «Everything up-to-date», а релиз
 * нашёл старый тег и отчитался успехом. Страж обязан отказать до отправки:
 * назвать версию в staging, версию в манифесте и команду пересборки.
 *
 * Версия в проверках — из package.json, литерала версии в файле нет: выпуск
 * не требует правки теста. Вторая версия вычисляется из неё.
 *
 * Проверяется без сети: git-репозитории и каталоги сборки — временные, релиз
 * идёт на стабе (pack/request считают вызовы), настоящий GitHub не вызывается.
 * Токен в выводе не появляется.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as publish from '../tools/publish-public.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const TOOL = path.join(REPO, 'tools', 'publish-public.mjs');
const REMOTE = 'https://github.com/example-owner/example-repo';

/*
 * Версия — из package.json, единственного источника истины: тест не закрепляет
 * выпуск литералом. Вторая версия вычисляется из неё (патч на единицу ниже,
 * при нуле — выше), поэтому подъём версии не ломает проверку.
 */
const MANIFEST = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
const VERSION = String(MANIFEST.version);
assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'в package.json нет версии вида X.Y.Z: ' + JSON.stringify(MANIFEST.version));

/** Соседний патч того же выпуска: сдвиг с переходом через ноль. */
function neighbourVersion(version, step) {
  const parts = version.split('.').map(Number);
  const shifted = parts[2] + step;
  return parts[0] + '.' + parts[1] + '.' + (shifted < 0 ? parts[2] + 1 : shifted);
}

const OTHER_VERSION = neighbourVersion(VERSION, -1);
const NEXT_VERSION = neighbourVersion(VERSION, 1);
/* Версия «манифест впереди коммита» — тоже соседняя и не равна OTHER_VERSION. */
const AHEAD_VERSION = NEXT_VERSION === OTHER_VERSION ? neighbourVersion(VERSION, 2) : NEXT_VERSION;

/** Регулярное выражение «названа ровно эта версия» — без литерала в тексте. */
function versionRegExp(version) {
  return new RegExp('\\b' + version.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&') + '\\b', 'u');
}

/* Токен собирается из частей: исходник не должен читаться как настоящий секрет. */
const TOKEN = 'ghp_' + 'a'.repeat(30);
const REBUILD = /node tools\/publish-public\.mjs --build --out/u;

const scratch = [];
const tests = [];
let passed = 0;
const failures = [];

function test(name, body) {
  tests.push({ name, body });
}

function tempDir(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0378-' + tag + '-'));
  scratch.push(dir);
  return dir;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n', 'utf8');
}

function git(args, cwd) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true });
  assert.equal(result.status, 0, 'git ' + args.join(' ') + ' упал: ' + String(result.stderr || '').slice(0, 300));
  return String(result.stdout || '');
}

/** Небольшой репозиторий-манифест: package.json и один коммит. */
function repoFixture(version = VERSION) {
  const root = tempDir('repo');
  writeJson(path.join(root, 'package.json'), { name: 'dsh-project-graph', version, private: true });
  git(['init', '-b', 'main'], root);
  git(['add', '-A'], root);
  git(['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false',
    'commit', '-m', 'fixture'], root);
  return root;
}

/**
 * Каталог сборки внутри репозитория — так же, как .tmp/public в жизни.
 * package.json дерева — версия staging, publish-public.json — отметка сборки.
 */
function stagingFixture(repoRoot, options = {}) {
  const treeVersion = options.treeVersion || VERSION;
  const markerVersion = options.markerVersion || treeVersion;
  const out = path.join(repoRoot, '.tmp', 'public');
  if (!options.withoutTreePackage) {
    writeJson(path.join(out, 'package.json'), { name: 'dsh-project-graph', version: treeVersion });
  }
  const marker = {
    tool: 'tools/publish-public.mjs',
    version: markerVersion,
    remote: options.remote || REMOTE,
    builtAt: '2026-11-27T01:00:00+03:00',
  };
  if (options.withRepo) marker.repo = repoRoot;
  if (!options.withoutMarker) writeJson(path.join(out, '.git', 'publish-public.json'), marker);
  else fs.mkdirSync(path.join(out, '.git'), { recursive: true });
  return out;
}

/** Отказ стража: ошибка с кодом выхода, как у refusal() инструмента. */
async function refusalOf(body) {
  try {
    await body();
  } catch (error) {
    return error;
  }
  return null;
}

function runTool(args, cwd, env) {
  const result = spawnSync(process.execPath, [TOOL, ...args], {
    cwd,
    encoding: 'utf8',
    env: env || process.env,
    windowsHide: true,
  });
  return {
    code: result.status === null ? 1 : result.status,
    stdout: String(result.stdout || ''),
    stderr: String(result.stderr || ''),
    out: String(result.stdout || '') + String(result.stderr || ''),
  };
}

/* ---------- страж как функция ---------- */

test('совпадающие версии проходят проверку', async () => {
  const repo = repoFixture(VERSION);
  const out = stagingFixture(repo, { treeVersion: VERSION });
  const log = [];
  const fresh = publish.assertFreshStaging(
    { out, yes: true, remote: REMOTE },
    { repo, log: (line) => log.push(String(line)) },
  );
  assert.equal(fresh.stagingVersion, VERSION, 'версия staging не прочитана');
  assert.equal(fresh.manifestVersion, VERSION, 'версия манифеста не прочитана');
  assert.match(fresh.commit, /^[0-9a-f]{7,}$/u, 'коммит не назван: ' + fresh.commit);
  const text = log.join('\n');
  assert.ok(text.includes(VERSION), 'сверка версий не напечатана: ' + text);
  assert.ok(!text.includes(TOKEN), 'токен напечатан в выводе сверки');
});

test('расхождение версий — отказ с обеими версиями', async () => {
  const repo = repoFixture(VERSION);
  const out = stagingFixture(repo, { treeVersion: OTHER_VERSION });
  const error = await refusalOf(() => publish.assertFreshStaging({ out, yes: true, remote: REMOTE }, { repo }));
  assert.ok(error, 'устаревший staging не отвергнут');
  assert.equal(error.exitCode, 1, 'код отказа не 1: ' + error.exitCode);
  assert.ok(error.message.includes(OTHER_VERSION), 'в отказе нет версии staging: ' + error.message);
  assert.ok(error.message.includes(VERSION), 'в отказе нет версии манифеста: ' + error.message);
  assert.match(error.message, REBUILD, 'в отказе нет команды пересборки: ' + error.message);
  assert.match(error.message, /--out/u, 'в отказе нет каталога сборки: ' + error.message);
});

test('расхождение версии дерева и отметки сборки — отказ с обеими версиями', async () => {
  const repo = repoFixture(VERSION);
  const out = stagingFixture(repo, { treeVersion: VERSION, markerVersion: OTHER_VERSION });
  const error = await refusalOf(() => publish.assertFreshStaging({ out, yes: true, remote: REMOTE }, { repo }));
  assert.ok(error, 'дерево и отметка сборки не сверены');
  assert.equal(error.exitCode, 1);
  assert.match(error.message, versionRegExp(VERSION), 'в отказе нет версии staging: ' + error.message);
  assert.match(error.message, versionRegExp(OTHER_VERSION), 'в отказе нет версии отметки сборки: ' + error.message);
  assert.match(error.message, /отметк/u, 'отказ не называет отметку сборки: ' + error.message);
  assert.match(error.message, REBUILD, 'в отказе нет команды пересборки: ' + error.message);
});

test('манифест в рабочем дереве впереди коммита — отказ', async () => {
  const repo = repoFixture(VERSION);
  const out = stagingFixture(repo, { treeVersion: VERSION });
  writeJson(path.join(repo, 'package.json'), { name: 'dsh-project-graph', version: AHEAD_VERSION, private: true });
  const error = await refusalOf(() => publish.assertFreshStaging({ out, yes: true, remote: REMOTE }, { repo }));
  assert.ok(error, 'незакоммиченный подъём версии не отвергнут');
  assert.equal(error.exitCode, 1);
  assert.match(error.message, versionRegExp(AHEAD_VERSION), 'в отказе нет версии рабочего манифеста: ' + error.message);
  assert.match(error.message, versionRegExp(VERSION), 'в отказе нет версии в коммите: ' + error.message);
  assert.match(error.message, REBUILD, 'в отказе нет команды пересборки: ' + error.message);
});

/* ---------- отказы по каталогу сборки ---------- */

test('отсутствующий каталог сборки — отдельный отказ', async () => {
  const repo = repoFixture(VERSION);
  const out = path.join(repo, '.tmp', 'public');
  const error = await refusalOf(() => publish.assertFreshStaging({ out, yes: true, remote: REMOTE }, { repo }));
  assert.ok(error, 'пуш без сборки не отвергнут');
  assert.equal(error.exitCode, 1);
  assert.match(error.message, /отсутств|сначала сборк/iu, 'отказ не говорит о нужной сборке: ' + error.message);
  assert.match(error.message, REBUILD, 'в отказе нет команды пересборки: ' + error.message);
  assert.equal(fs.existsSync(out), false, 'отказ создал каталог сборки');
});

test('пустой каталог сборки — отказ', async () => {
  const repo = repoFixture(VERSION);
  const out = path.join(repo, '.tmp', 'public');
  fs.mkdirSync(out, { recursive: true });
  const error = await refusalOf(() => publish.assertFreshStaging({ out, yes: true, remote: REMOTE }, { repo }));
  assert.ok(error, 'пустой каталог сборки принят');
  assert.equal(error.exitCode, 1);
  assert.match(error.message, /пуст|собран/iu, 'отказ не объясняет, что сборки нет: ' + error.message);
  assert.match(error.message, REBUILD, 'в отказе нет команды пересборки: ' + error.message);
});

test('каталог с .git без отметки сборки — отказ', async () => {
  const repo = repoFixture(VERSION);
  const out = stagingFixture(repo, { withoutMarker: true });
  const error = await refusalOf(() => publish.assertFreshStaging({ out, yes: true, remote: REMOTE }, { repo }));
  assert.ok(error, 'staging без отметки принят');
  assert.equal(error.exitCode, 1);
  assert.match(error.message, /publish-public\.json|отметк/iu, 'отказ не называет отметку сборки: ' + error.message);
  assert.match(error.message, REBUILD, 'в отказе нет команды пересборки: ' + error.message);
});

test('собранное дерево без package.json — отказ с командой пересборки', async () => {
  const repo = repoFixture(VERSION);
  const out = stagingFixture(repo, { withoutTreePackage: true });
  const error = await refusalOf(() => publish.assertFreshStaging({ out, yes: true, remote: REMOTE }, { repo }));
  assert.ok(error, 'дерево без package.json принято');
  assert.equal(error.exitCode, 1);
  assert.match(error.message, /package\.json/u, 'отказ не называет package.json: ' + error.message);
  assert.match(error.message, REBUILD, 'в отказе нет команды пересборки: ' + error.message);
});

/* ---------- режим релиза не начинается ---------- */

test('релиз не начинается при расхождении версий: ни сети, ни архива, ни токена', async () => {
  const repo = repoFixture(VERSION);
  const out = stagingFixture(repo, { treeVersion: OTHER_VERSION });
  const calls = [];
  const packCalls = [];
  const log = [];
  const error = await refusalOf(() => publish.publishRelease(
    { out, yes: true, remote: REMOTE },
    {
      repo,
      log: (line) => log.push(String(line)),
      env: { GH_TOKEN: TOKEN },
      credentialsText: '',
      pack: async () => { packCalls.push('pack'); return { file: path.join(out, 'fake.tgz'), name: 'fake.tgz', size: 1 }; },
      request: async (method, url) => { calls.push({ method, url }); return { status: 404, text: '{}' }; },
    },
  ));
  assert.ok(error, 'релиз старой версии не отвергнут');
  assert.equal(error.exitCode, 1, 'код отказа не 1: ' + error.exitCode);
  assert.ok(error.message.includes(OTHER_VERSION), 'в отказе нет версии staging: ' + error.message);
  assert.ok(error.message.includes(VERSION), 'в отказе нет версии манифеста: ' + error.message);
  assert.match(error.message, REBUILD, 'в отказе нет команды пересборки: ' + error.message);
  assert.equal(packCalls.length, 0, 'при расхождении версий собирался архив');
  assert.equal(calls.length, 0, 'при расхождении версий был сетевой запрос');
  const text = log.join('\n');
  assert.ok(!text.includes(TOKEN), 'токен напечатан в выводе');
});

test('старая отметка без repo вне репозитория сверяется только с отметкой сборки', async () => {
  /* Совместимость: staging, собранный прежней версией инструмента, лежит вне
     репозитория — манифеста рядом нет, но версия дерева и отметки сходятся. */
  const out = path.join(tempDir('legacy'), 'public');
  writeJson(path.join(out, 'package.json'), { name: 'dsh-project-graph', version: VERSION });
  writeJson(path.join(out, '.git', 'publish-public.json'), {
    tool: 'tools/publish-public.mjs',
    version: VERSION,
    remote: REMOTE,
    builtAt: '2026-11-26T20:00:00+03:00',
  });
  const fresh = publish.assertFreshStaging({ out, yes: true, remote: REMOTE }, { log: () => {} });
  assert.equal(fresh.stagingVersion, VERSION);
  assert.equal(fresh.manifestVersion, null, 'чужая отметка сверена с манифестом текущего репозитория');
});

/* ---------- CLI: отказ до отправки ---------- */

test('CLI: --push на устаревшем staging отказывает и ничего не отправляет', () => {
  const bare = tempDir('bare');
  git(['init', '--bare'], bare);
  const repo = repoFixture(VERSION);
  const out = stagingFixture(repo, { treeVersion: OTHER_VERSION, remote: bare });
  const result = runTool(['--push', '--yes', '--out', '.tmp/public'], repo);
  assert.equal(result.code, 1, 'пуш устаревшего staging не отвергнут: ' + result.out.slice(0, 500));
  assert.match(result.out, /ОТКАЗ/u, 'отказ не напечатан: ' + result.out.slice(0, 500));
  assert.ok(result.out.includes(OTHER_VERSION), 'в отказе нет версии staging: ' + result.out.slice(0, 500));
  assert.ok(result.out.includes(VERSION), 'в отказе нет версии манифеста: ' + result.out.slice(0, 500));
  assert.match(result.out, REBUILD, 'в отказе нет команды пересборки');
  const refs = git(['for-each-ref', '--count=1'], bare);
  assert.equal(refs.trim(), '', 'при отказе в удалённый репозиторий что-то ушло: ' + refs);
  assert.ok(fs.existsSync(out), 'страж удалил каталог сборки');
});

test('CLI: пустой каталог сборки — отказ с причиной и кодом 1', () => {
  const repo = repoFixture(VERSION);
  fs.mkdirSync(path.join(repo, '.tmp', 'public'), { recursive: true });
  const result = runTool(['--release', '--yes', '--out', '.tmp/public'], repo);
  assert.equal(result.code, 1, 'релиз без собранного дерева не отвергнут: ' + result.out.slice(0, 500));
  assert.match(result.out, /пуст|собран|сборк/iu, 'отказ не объясняет, что нужна сборка: ' + result.out.slice(0, 500));
  assert.match(result.out, REBUILD, 'в отказе нет команды пересборки');
  assert.ok(!result.out.includes(TOKEN), 'токен напечатан в отказе');
});

for (const item of tests) {
  try {
    await item.body();
    passed += 1;
    console.log('ok ' + passed + ' — ' + item.name);
  } catch (error) {
    failures.push({ name: item.name, error });
  }
}

for (const item of failures) {
  console.error('FAIL ' + item.name);
  console.error('  ' + (item.error && item.error.message ? item.error.message.split('\n').slice(0, 6).join('\n  ') : String(item.error)));
}
for (const dir of scratch) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    /* временный каталог не мешает результату */
  }
}
console.log('PUBLISH-STAGING TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + (passed + failures.length));
process.exit(failures.length === 0 ? 0 : 1);