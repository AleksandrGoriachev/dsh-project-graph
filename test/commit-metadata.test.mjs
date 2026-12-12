/**
 * Задание 0460. Обёртка коммита: исполняемый бит и метаданные приёмки.
 *
 * Набор доказывает два исправления.
 * 1. tools/commit.sh запускается напрямую (бит исполнения в рабочем дереве) и
 *    записан в индексе как 100755 — и в настоящем репозитории, и во временном.
 * 2. Фильтр артефактов разрешает ровно запись приёмки — acceptance.json,
 *    gates.jsonl, gates.jsonl.tip — и только непосредственно в каталоге
 *    задания docs/tasks/<id>/. Те же имена вне каталога задания (и глубже
 *    него) остаются артефактами: отказ с кодом 5 и путём в перечне. Прочие
 *    артефакты (red.json, verify.json, criteria.lock) по-прежнему запрещены.
 *
 * Настоящий репозиторий не меняется: коммиты идут только во временном
 * каталоге, обёртка в нём — копия tools/commit.sh, гейт — заглушка с кодом 0.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

function moduleDirUrl(url) {
  let p = decodeURIComponent(url.pathname);
  if (process.platform === 'win32' && /^\/[A-Za-z]:/u.test(p)) p = p.slice(1);
  return p;
}

const TEST_DIR = path.dirname(moduleDirUrl(new URL(import.meta.url)));
const ROOT = path.resolve(TEST_DIR, '..');
const WRAPPER = path.join(ROOT, 'tools', 'commit.sh');

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
    console.log('ok ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.error('FAIL ' + name);
  }
}

/** Изолированное окружение git: свой HOME, без системного конфига. */
function baseEnv(home) {
  return {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_AUTHOR_NAME: 'pg-0460',
    GIT_AUTHOR_EMAIL: 'pg-0460@example.invalid',
    GIT_COMMITTER_NAME: 'pg-0460',
    GIT_COMMITTER_EMAIL: 'pg-0460@example.invalid',
  };
}

function gitRun(cwd, env, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', env, windowsHide: true });
}

/** Временный HOME на время проверки: чужой git-конфиг не влияет. */
async function withHome(body) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0460-home-'));
  try {
    return await body(baseEnv(home));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
}

/**
 * Временный git-репозиторий: копия настоящей обёртки (0755), README и
 * заглушка гейта, которая выходит кодом TASK_GUARD_EXIT (по умолчанию 0).
 */
async function withRepo(body) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0460-git-'));
  try {
    const home = path.join(parent, 'home');
    const repo = path.join(parent, 'repo');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(path.join(repo, 'tools'), { recursive: true });
    const wrapperCopy = path.join(repo, 'tools', 'commit.sh');
    fs.copyFileSync(WRAPPER, wrapperCopy);
    fs.chmodSync(wrapperCopy, 0o755);
    const guardDir = path.join(repo, 'docs', 'subagent-workflow', 'scripts');
    fs.mkdirSync(guardDir, { recursive: true });
    fs.writeFileSync(
      path.join(guardDir, 'task-guard.mjs'),
      'process.exit(Number(process.env.TASK_GUARD_EXIT || 0));\n',
    );

    const env = baseEnv(home);
    const git = (args) => gitRun(repo, env, args);
    const run = (args) => spawnSync(wrapperCopy, args, { cwd: repo, encoding: 'utf8', env, windowsHide: true });

    let r = git(['init', '-q']);
    assert.equal(r.status, 0, 'git init: ' + r.stderr);
    fs.writeFileSync(path.join(repo, 'README.md'), 'фикстура 0460\n');
    r = git(['add', 'README.md', 'tools/commit.sh']);
    assert.equal(r.status, 0, 'git add: ' + r.stderr);
    // Копия обёртки исполняемая — значит, git обязан записать её как 100755.
    const indexMode = git(['ls-files', '-s', '--', 'tools/commit.sh']);
    assert.equal(indexMode.status, 0, 'ls-files: ' + indexMode.stderr);
    assert.match(indexMode.stdout, /^100755\s/u, 'обёртка в индексе не 100755: ' + indexMode.stdout);
    r = git(['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'init']);
    assert.equal(r.status, 0, 'первый коммит: ' + r.stderr);

    return await body({ repo, git, run });
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
  }
}

function commitCount(git) {
  const r = git(['rev-list', '--count', 'HEAD']);
  assert.equal(r.status, 0, 'rev-list: ' + r.stderr);
  return Number(r.stdout.trim());
}

function stageFile(repo, git, rel, text) {
  const full = path.join(repo, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, text);
  const r = git(['add', rel]);
  assert.equal(r.status, 0, 'git add ' + rel + ': ' + r.stderr);
  return rel;
}

/* ---------------------------------- тесты -------------------------------- */

await test('0460: tools/commit.sh исполняемый и записан в индексе как 100755', async () => {
  const workMode = fs.statSync(WRAPPER).mode;
  assert.notEqual(workMode & 0o111, 0, 'нет бита исполнения: ' + (workMode & 0o777).toString(8));

  await withHome(async (env) => {
    const inside = gitRun(ROOT, env, ['rev-parse', '--is-inside-work-tree']);
    assert.equal(inside.status, 0, 'настоящий репозиторий не git: ' + inside.stderr);
    assert.equal(inside.stdout.trim(), 'true', 'проверка режима требует git-репозитория');
    const ls = gitRun(ROOT, env, ['ls-files', '-s', '--', 'tools/commit.sh']);
    assert.equal(ls.status, 0, 'ls-files: ' + ls.stderr);
    const record = ls.stdout.trim();
    assert.match(record, /^100755\s/u, 'обёртка в индексе не 100755 (нужен git update-index --chmod=+x): ' + record);
    assert.ok(record.endsWith('tools/commit.sh'), 'запись индекса не про обёртку: ' + record);
  });
});

await test('0460: ./tools/commit.sh запускается напрямую — без Permission denied', async () => {
  const result = spawnSync(WRAPPER, [], { cwd: ROOT, encoding: 'utf8', windowsHide: true });
  assert.equal(result.error, undefined, 'запуск обёртки не удался: ' + (result.error && result.error.message));
  assert.equal(result.status, 2, 'ожидался код 2 (нет сообщения): ' + result.status + ' ' + result.stdout + result.stderr);
  assert.doesNotMatch(result.stdout + result.stderr, /Permission denied/iu, 'обёртка не исполняемая');
  assert.match(result.stdout, /СООБЩЕНИЕ КОММИТА/u, 'ветка пустого сообщения не сработала');
});

await test('0460: acceptance.json в каталоге задания — коммит проходит', async () => {
  await withRepo(async ({ repo, git, run }) => {
    stageFile(repo, git, 'docs/tasks/0460/acceptance.json', '{"task":"0460","verdict":"accepted"}\n');
    const count = commitCount(git);
    const result = run(['task 0460: запись приёмки (metadata)']);
    assert.equal(result.status, 0, 'запись приёмки не закоммичена: ' + result.stdout + result.stderr);
    assert.match(result.stdout, /КОММИТ СОЗДАН/u);
    assert.match(result.stdout, /task-guard: проверяю/u, 'гейт по-прежнему вызывается');
    assert.equal(commitCount(git), count + 1, 'ровно один коммит');
    const files = git(['show', '--name-only', '--format=', 'HEAD']);
    assert.ok(files.stdout.includes('docs/tasks/0460/acceptance.json'), 'файла приёмки нет в коммите');
  });
});

await test('0460: gates.jsonl и gates.jsonl.tip в каталоге задания — проходят', async () => {
  await withRepo(async ({ repo, git, run }) => {
    stageFile(repo, git, 'docs/tasks/0460/gates.jsonl', '{"gate":"C1","state":"green"}\n');
    stageFile(repo, git, 'docs/tasks/0460/gates.jsonl.tip', 'green\n');
    const count = commitCount(git);
    const result = run(['task 0460: журнал ворот (metadata)']);
    assert.equal(result.status, 0, 'журнал ворот не закоммичен: ' + result.stdout + result.stderr);
    assert.match(result.stdout, /КОММИТ СОЗДАН/u);
    assert.equal(commitCount(git), count + 1, 'ровно один коммит');
    const files = git(['show', '--name-only', '--format=', 'HEAD']);
    assert.ok(files.stdout.includes('docs/tasks/0460/gates.jsonl'), 'gates.jsonl нет в коммите');
    assert.ok(files.stdout.includes('docs/tasks/0460/gates.jsonl.tip'), 'gates.jsonl.tip нет в коммите');
  });
});

await test('0460: red.json, verify.json, criteria.lock — отказ с кодом 5 и путём', async () => {
  await withRepo(async ({ repo, git, run }) => {
    const paths = [
      stageFile(repo, git, 'docs/tasks/0460/red.json', '{}\n'),
      stageFile(repo, git, 'docs/tasks/0460/verify.json', '{}\n'),
      stageFile(repo, git, 'docs/tasks/0460/criteria.lock', '{}\n'),
    ];
    const count = commitCount(git);
    const result = run(['task 0460: проверка']);
    assert.equal(result.status, 5, 'артефакты не отклонены: ' + result.stdout + result.stderr);
    assert.match(result.stdout, /артефакт/iu);
    for (const rel of paths) {
      assert.ok(result.stdout.includes(rel), 'путь артефакта не назван: ' + rel);
    }
    assert.doesNotMatch(result.stdout + result.stderr, /КОММИТ СОЗДАН/u, 'коммит при артефактах не создаётся');
    assert.equal(commitCount(git), count, 'ни одного коммита не создано');
  });
});

await test('0460: acceptance.json вне каталога задания — отказ (правило привязано к пути)', async () => {
  await withRepo(async ({ repo, git, run }) => {
    stageFile(repo, git, 'docs/acceptance.json', '{}\n');
    stageFile(repo, git, 'docs/gates.jsonl', '{}\n');
    const count = commitCount(git);
    const result = run(['task 0460: принято']);
    assert.equal(result.status, 5, 'acceptance.json вне задания не отклонён: ' + result.stdout + result.stderr);
    assert.ok(result.stdout.includes('docs/acceptance.json'), 'путь acceptance.json не назван');
    assert.ok(result.stdout.includes('docs/gates.jsonl'), 'путь gates.jsonl не назван');
    assert.equal(commitCount(git), count, 'ни одного коммита не создано');
  });
});

await test('0460: acceptance.json напрямую в docs/tasks и глубже каталога задания — отказ', async () => {
  await withRepo(async ({ repo, git, run }) => {
    stageFile(repo, git, 'docs/tasks/acceptance.json', '{}\n');
    let result = run(['task 0460: принято']);
    assert.equal(result.status, 5, 'docs/tasks/acceptance.json не отклонён: ' + result.stdout);
    assert.ok(result.stdout.includes('docs/tasks/acceptance.json'), 'путь не назван');

    stageFile(repo, git, 'docs/tasks/0460/sub/acceptance.json', '{}\n');
    result = run(['task 0460: принято']);
    assert.equal(result.status, 5, 'вложенный acceptance.json не отклонён: ' + result.stdout);
    assert.ok(result.stdout.includes('docs/tasks/0460/sub/acceptance.json'), 'вложенный путь не назван');
  });
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const detail = failure.error && failure.error.message ? failure.error.message : String(failure.error);
  console.error('  ' + detail.split('\n').join('\n  '));
}
console.log('COMMIT METADATA TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
