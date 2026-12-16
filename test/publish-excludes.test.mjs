/**
 * Задание 0396 — защита публикации: служебные каталоги журналов не уезжают,
 * абсолютные пути пользователя валят сборку до пуша.
 *
 * Проверяется машинно, без публикации и без сети:
 *   1) EXCLUDES отбрасывает временный каталог документации, каталог анализа,
 *      каталог артефактов и журналы log/jsonl внутри документации;
 *   2) те же исключения реально удаляют эти пути из дерева-источника;
 *   3) собранное дерево проверяется на абсолютные пути пользователя, и находка
 *      даёт отказ с перечнем файлов: и в --build, и перед --push.
 *
 * Личные пути собираются из частей: исходник теста не должен сам содержать
 * шаблон, который ищет проверка. Настоящий репозиторий и настоящая публикация
 * не трогаются: все фикстуры — временные git-репозитории в os.tmpdir().
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const TOOL = path.join(REPO, 'tools', 'publish-public.mjs');
const TEMPLATE_FILE = path.join(REPO, 'tools', 'public-structure.json');
const publish = await import(pathToFileURL(TOOL).href);

/* Шаблоны личных путей — только в собранном виде. */
const BS = String.fromCharCode(92);
const WINDOWS_USER = 'C:' + BS + 'Users' + BS + 'Goryachev';
const HOME_USER = '/' + 'home' + '/' + 'user';
const MAC_USER = '/' + 'Users' + '/' + 'alice';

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

function spawn(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  return {
    code: result.status === null ? 1 : result.status,
    stdout: String(result.stdout || ''),
    stderr: String(result.stderr || ''),
    out: String(result.stdout || '') + String(result.stderr || ''),
    error: result.error,
  };
}

function tool(args, cwd) {
  return spawn(process.execPath, [TOOL, ...args], cwd);
}

function git(args, cwd) {
  const result = spawn('git', args, cwd);
  assert.equal(result.code, 0, 'git ' + args.join(' ') + ' упал: ' + result.out.slice(0, 500));
  return result.stdout;
}

function write(root, rel, text) {
  const full = path.join(root, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text, 'utf8');
}

function tempDir(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0396-' + tag + '-'));
  scratch.push(dir);
  return dir;
}

/** Отказ функции инструмента: ошибка с кодом выхода, как у refusal(). */
function refusalOf(body) {
  try {
    body();
  } catch (error) {
    return error;
  }
  return null;
}

/**
 * EXCLUDES из исходника: массив состоит из литералов и функций и не зависит от
 * остального модуля, поэтому его можно разобрать, не запуская публикацию.
 */
function excludesFromSource() {
  const text = fs.readFileSync(TOOL, 'utf8');
  const start = text.indexOf('const EXCLUDES = [');
  assert.ok(start >= 0, 'в tools/publish-public.mjs нет EXCLUDES');
  const from = text.indexOf('[', start);
  let depth = 0;
  let index = from;
  for (; index < text.length; index += 1) {
    if (text[index] === '[') depth += 1;
    else if (text[index] === ']') {
      depth -= 1;
      if (depth === 0) {
        index += 1;
        break;
      }
    }
  }
  assert.equal(depth, 0, 'EXCLUDES в tools/publish-public.mjs не закрыт');
  const value = new Function('return ' + text.slice(from, index))();
  assert.ok(Array.isArray(value) && value.length > 0, 'EXCLUDES не разобран');
  return value;
}

function excludedBy(excludes, rel) {
  for (const item of excludes) if (item.test(rel)) return item;
  return null;
}

/** Временный git-репозиторий с обычными документами и служебными каталогами. */
function makeFixture(tag, options = {}) {
  const root = tempDir(tag);
  write(root, 'package.json', JSON.stringify({
    name: 'dsh-project-graph',
    version: '1.0.1',
    private: true,
    type: 'module',
  }, null, 2) + '\n');
  write(root, 'tools/public-structure.json', fs.readFileSync(TEMPLATE_FILE, 'utf8'));
  write(root, 'README.md', '# dsh-project-graph\n');
  write(root, 'docs/guide.md', '# Руководство\n');
  write(root, 'docs/analysis/notes.md', '# Анализ\n');
  write(root, 'docs/.tmp/preflight.log', 'журнал\n');
  write(root, 'docs/.tmp/jobs/a.json', '{}\n');
  write(root, 'artifacts/build.txt', 'артефакт\n');
  write(root, 'docs/run.log', 'журнал\n');
  write(root, 'docs/data.jsonl', '{}\n');
  if (options.leak) write(root, 'docs/leak.md', '# утечка\n' + options.leak + '\n');
  git(['init', '-b', 'main'], root);
  git(['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false', 'add', '-A'], root);
  git(['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.com', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture'], root);
  return root;
}

/* ---------- исключения ---------- */

test('EXCLUDES отбрасывает служебные каталоги журналов и файлы журналов', () => {
  const excludes = excludesFromSource();
  const service = [
    'docs/.tmp',
    'docs/.tmp/preflight.log',
    'docs/.tmp/jobs/a.json',
    'docs/analysis',
    'docs/analysis/notes.md',
    'artifacts',
    'artifacts/build.txt',
    'docs/run.log',
    'docs/data.jsonl',
  ];
  for (const rel of service) {
    const rule = excludedBy(excludes, rel);
    assert.ok(rule, 'служебный путь не исключён: ' + rel);
  }
  const tmpRule = excludedBy(excludes, 'docs/.tmp/jobs/a.json');
  assert.match(tmpRule.label, /docs\/\.tmp/u, 'метка не называет временный каталог документации: ' + tmpRule.label);
  const artifactRule = excludedBy(excludes, 'artifacts/build.txt');
  assert.match(artifactRule.label, /artifacts/u, 'метка не называет каталог артефактов: ' + artifactRule.label);
  const logRule = excludedBy(excludes, 'docs/run.log');
  assert.match(logRule.label, /log/u, 'метка не называет журналы: ' + logRule.label);
  for (const rel of ['docs/guide.md', 'docs/analysis.md', 'README.md', 'tools/public-structure.json']) {
    assert.equal(excludedBy(excludes, rel), null, 'исключение задело обычный файл: ' + rel);
  }
  /* Прежние исключения не сломаны. */
  for (const rel of ['docs/tasks/0396/task.md', 'docs/critic/x.md', 'checks/a.mjs', 'HANDOVER.md']) {
    assert.ok(excludedBy(excludes, rel), 'прежнее исключение сломано: ' + rel);
  }
});

test('исключения удаляют служебные пути из дерева-источника', () => {
  const root = tempDir('tree');
  write(root, 'docs/guide.md', '# Руководство\n');
  write(root, 'docs/.tmp/preflight.log', 'журнал\n');
  write(root, 'docs/.tmp/jobs/a.json', '{}\n');
  write(root, 'docs/analysis/notes.md', '# Анализ\n');
  write(root, 'artifacts/build.txt', 'артефакт\n');
  write(root, 'docs/run.log', 'журнал\n');
  write(root, 'docs/data.jsonl', '{}\n');
  write(root, 'tools/tool.mjs', 'export const a = 1;\n');
  const removed = publish.removeExcluded(root);
  assert.ok(removed >= 5, 'удалено меньше служебных путей: ' + removed);
  for (const rel of ['docs/.tmp', 'docs/analysis', 'artifacts', 'docs/run.log', 'docs/data.jsonl']) {
    assert.equal(fs.existsSync(path.join(root, ...rel.split('/'))), false, 'служебный путь остался: ' + rel);
  }
  for (const rel of ['docs/guide.md', 'tools/tool.mjs']) {
    assert.ok(fs.existsSync(path.join(root, ...rel.split('/'))), 'исключение удалило обычный файл: ' + rel);
  }
});

/* ---------- пути пользователя ---------- */

test('проверка находит три вида личных путей и называет файлы', () => {
  const root = tempDir('paths');
  write(root, 'docs/one.md', 'путь: ' + WINDOWS_USER + ' конец\n');
  write(root, 'docs/two.md', 'путь: ' + HOME_USER + ' конец\n');
  write(root, 'three.md', 'путь: ' + MAC_USER + ' конец\n');
  write(root, 'docs/clean.md', 'обычный текст без путей\n');
  const hits = publish.scanUserPaths(root);
  const files = hits.map((hit) => hit.file);
  for (const rel of ['docs/one.md', 'docs/two.md', 'three.md']) {
    assert.ok(files.includes(rel), 'личный путь не найден в ' + rel + ': ' + JSON.stringify(hits));
  }
  assert.ok(!files.includes('docs/clean.md'), 'обычный файл принят за личный путь');
  const error = refusalOf(() => publish.assertNoUserPaths(root));
  assert.ok(error, 'личный путь не отвергнут');
  assert.equal(error.exitCode, 1, 'код отказа не 1: ' + error.exitCode);
  assert.match(error.message, /абсолютные пути пользователя/u, 'отказ не называет причину: ' + error.message);
  for (const rel of ['docs/one.md', 'docs/two.md', 'three.md']) {
    assert.ok(error.message.includes(rel), 'в отказе нет файла ' + rel + ': ' + error.message);
  }
});

test('чистое дерево проверку путей проходит', () => {
  const root = tempDir('clean-path');
  write(root, 'docs/guide.md', '# Руководство\n');
  write(root, 'package.json', '{}\n');
  assert.deepEqual(publish.scanUserPaths(root), []);
  assert.deepEqual(publish.assertNoUserPaths(root), []);
});

/* ---------- сборка и пуш ---------- */

test('--build выкидывает служебные каталоги, проверка путей не срабатывает', () => {
  const root = makeFixture('clean');
  const out = path.join(tempDir('clean-out'), 'public');
  const result = tool(['--build', '--out', out], root);
  assert.equal(result.code, 0, '--build упал: ' + result.out.slice(0, 800));
  for (const rel of ['docs/.tmp', 'docs/analysis', 'artifacts', 'docs/run.log', 'docs/data.jsonl']) {
    assert.equal(fs.existsSync(path.join(out, ...rel.split('/'))), false, 'служебный путь попал в staging: ' + rel);
  }
  for (const rel of ['docs/guide.md', 'README.md', 'package.json']) {
    assert.ok(fs.existsSync(path.join(out, ...rel.split('/'))), 'обычный файл пропал из staging: ' + rel);
  }
  assert.match(result.out, /Исключено путей: [1-9]/u, 'сборка не сообщает об исключениях: ' + result.out.slice(0, 500));
  assert.match(result.out, /Пути пользователя: не найдены/u, 'сборка не подтвердила проверку путей');
});

test('--build отказывает при личном пути и называет файл', () => {
  const root = makeFixture('leak', { leak: WINDOWS_USER });
  const out = path.join(tempDir('leak-out'), 'public');
  const result = tool(['--build', '--out', out], root);
  assert.equal(result.code, 1, '--build прошёл с личным путём: ' + result.out.slice(0, 800));
  assert.match(result.out, /ОТКАЗ/u, 'отказ не напечатан: ' + result.out.slice(0, 500));
  assert.match(result.out, /абсолютные пути пользователя/u, 'отказ не называет причину');
  assert.match(result.out, /docs\/leak\.md/u, 'отказ не называет файл с личным путём.');
  assert.equal(fs.existsSync(path.join(out, '.git')), false, 'при личном пути staging всё-таки закоммичен');
});

test('--push отказывает при личном пути в staging и ничего не отправляет', () => {
  const bare = tempDir('bare');
  git(['init', '--bare'], bare);
  const root = makeFixture('push');
  const out = path.join(root, '.tmp', 'public');
  const built = tool(['--build', '--out', out], root);
  assert.equal(built.code, 0, 'подготовка staging упала: ' + built.out.slice(0, 800));
  write(out, 'docs/late.md', '# поздняя утечка\n' + HOME_USER + '\n');
  const result = tool(['--push', '--yes', '--out', out, '--remote', bare], root);
  assert.equal(result.code, 1, 'пуш прошёл с личным путём: ' + result.out.slice(0, 800));
  assert.match(result.out, /абсолютные пути пользователя/u, 'отказ не называет причину');
  assert.match(result.out, /docs\/late\.md/u, 'отказ не называет файл с личным путём.');
  const refs = git(['for-each-ref', '--count=1'], bare);
  assert.equal(refs.trim(), '', 'при отказе в удалённый репозиторий что-то ушло: ' + refs);
});

test('--dry-run называет новые исключения и ничего не создаёт', () => {
  const root = makeFixture('dry');
  const out = tempDir('dry-out');
  const result = tool(['--dry-run', '--out', out], root);
  assert.equal(result.code, 0, '--dry-run упал: ' + result.out.slice(0, 800));
  assert.match(result.out, /docs\/\.tmp\/\*\*/u, 'сухой прогон не называет временный каталог документации');
  assert.match(result.out, /artifacts\/\*\*/u, 'сухой прогон не называет каталог артефактов');
  assert.equal(fs.existsSync(out), true, '--dry-run удалил переданный каталог');
  assert.equal(fs.readdirSync(out).length, 0, '--dry-run что-то записал в каталог');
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
console.log('PUBLISH-EXCLUDES TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + (passed + failures.length));
process.exit(failures.length === 0 ? 0 : 1);
