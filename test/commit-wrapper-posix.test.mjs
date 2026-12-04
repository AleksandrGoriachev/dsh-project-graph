/**
 * Задание 0459. POSIX-обёртка коммита: tools/commit.sh рядом с tools/commit.ps1.
 *
 * Набор доказывает три вещи.
 * 1. Политика признаёт обе обёртки: tools/commit.sh в позиции команды снимает
 *    запрет процесса, tools/commit.ps1 — по-прежнему тоже (Windows-путь цел),
 *    а упоминание пути в тексте сообщения запрет не снимает.
 * 2. Без обёртки прямой git commit отклоняется с рецептом, где названы обе
 *    обёртки и task-guard.
 * 3. Сама обёртка на временном git-репозитории: отказ при артефакте и при коде
 *    исполнителя, вызов task-guard с пробросом его кода, реальный коммит,
 *    проброс ненулевого кода git и отказ при пустом сообщении.
 *
 * Реальный репозиторий не трогается: git-операции идут только во временном
 * каталоге, хранилище политики — в своём DSH_PROJECT_GRAPH_STORE.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createGraphRuntime } from '../lib/api.js';
import {
  handlePreExecute,
  hasCommitWrapper,
  readAlternatives,
  resetStructurePolicyState,
} from '../lib/structure-policy.js';

function moduleDirUrl(url) {
  let p = decodeURIComponent(url.pathname);
  if (process.platform === 'win32' && /^\/[A-Za-z]:/u.test(p)) p = p.slice(1);
  return p;
}

const TEST_DIR = path.dirname(moduleDirUrl(new URL(import.meta.url)));
const ROOT = path.resolve(TEST_DIR, '..');
const WRAPPER = path.join(ROOT, 'tools', 'commit.sh');
const WRAPPER_TEXT = fs.readFileSync(WRAPPER, 'utf8');
const BS = String.fromCharCode(92);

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

/* ------------------------- политика: распознавание ------------------------ */

const GRAPH = {
  version: 1,
  nodes: [
    { id: 'worker', role: 'исполнитель', provider: 'opencode', model: 'deepseek-v4.1-flash' },
    { id: 'judge', role: 'приёмщик', provider: 'opencode', model: 'glm-5.3-flash' },
  ],
  edges: [{ from: 'worker', to: 'judge', kind: 'review' }],
};

/** Свой каталог хранилища на тест: журнал решений не смешивается. */
async function withStore(body) {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0459-store-'));
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    return await body(store);
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
    fs.rmSync(store, { recursive: true, force: true });
  }
}

/** Проект во временном каталоге: структура + общий блок движка. */
function projectBlock(mode) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0459-root-'));
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify(GRAPH, null, 2));
  fs.mkdirSync(path.join(root, 'docs', 'subagent-workflow'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'docs', 'subagent-workflow', 'workflow.config.json'),
    JSON.stringify({ version: 1, enforcement: { structurePolicy: 'warn', processPolicy: mode } }, null, 2),
  );
  // Файл эталонной обёртки: без него fail деградирует до warn (0449), а нам нужен
  // именно отказ. Наличие .ps1 не должно быть условием распознавания .sh.
  fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tools', 'commit.ps1'), '# эталон Windows\n');
  return root;
}

function shellExec(name, command) {
  return { name, arguments: { command }, agent: 'session-0459' };
}

/* ----------------------- обёртка на временном репозитории ------------------ */

function gitRun(cwd, env, args) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', env, windowsHide: true });
}

/**
 * Временный git-репозиторий с копией настоящей обёртки и заглушкой гейта.
 * Заглушка выходит кодом TASK_GUARD_EXIT — так проверяется проброс кода.
 */
async function withRepo(body) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0459-git-'));
  try {
    const home = path.join(parent, 'home');
    const repo = path.join(parent, 'repo');
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(path.join(repo, 'tools'), { recursive: true });
    fs.copyFileSync(WRAPPER, path.join(repo, 'tools', 'commit.sh'));
    fs.chmodSync(path.join(repo, 'tools', 'commit.sh'), 0o755);
    const guardDir = path.join(repo, 'docs', 'subagent-workflow', 'scripts');
    fs.mkdirSync(guardDir, { recursive: true });
    fs.writeFileSync(
      path.join(guardDir, 'task-guard.mjs'),
      'process.exit(Number(process.env.TASK_GUARD_EXIT || 0));\n',
    );

    const env = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'pg-0459',
      GIT_AUTHOR_EMAIL: 'pg-0459@example.invalid',
      GIT_COMMITTER_NAME: 'pg-0459',
      GIT_COMMITTER_EMAIL: 'pg-0459@example.invalid',
    };
    const git = (args, extra) => gitRun(repo, extra ? { ...env, ...extra } : env, args);
    const run = (args, extra) => spawnSync(
      path.join(repo, 'tools', 'commit.sh'),
      args,
      { cwd: repo, encoding: 'utf8', env: extra ? { ...env, ...extra } : env, windowsHide: true },
    );

    let r = git(['init', '-q']);
    assert.equal(r.status, 0, 'git init: ' + r.stderr);
    fs.writeFileSync(path.join(repo, 'README.md'), 'фикстура 0459\n');
    r = git(['add', 'README.md']);
    assert.equal(r.status, 0, 'git add: ' + r.stderr);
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

/* ---------------------------------- тесты --------------------------------- */

await test('0459: tools/commit.sh — /bin/sh, исполняемый, с теми же проверками', async () => {
  assert.ok(WRAPPER_TEXT.startsWith('#!/bin/sh'), 'shebang должен быть /bin/sh: ' + WRAPPER_TEXT.split('\n')[0]);
  const mode = fs.statSync(WRAPPER).mode;
  assert.notEqual(mode & 0o111, 0, 'нет бита исполнения: ' + mode.toString(8));
  for (const marker of [
    'git diff --cached --name-only --diff-filter=ACMRTD',
    'task-guard.mjs',
    '--staged',
    'red.json',
    'criteria.lock',
    'review.receipt.json',
    'acceptance.json',
    'executor-*.json',
    'git -c core.hooksPath=.git/empty-hooks commit -m',
  ]) {
    assert.ok(WRAPPER_TEXT.includes(marker), 'пропала проверка/операция: ' + marker);
  }
});

await test('0459: .sh в позиции команды распознаётся как обёртка (все формы)', async () => {
  for (const command of [
    "sh tools/commit.sh 'task 0459: правка'",
    'bash tools/commit.sh',
    'tools/commit.sh m',
    './tools/commit.sh m',
    'sh ./tools/commit.sh',
    'sh .' + BS + 'tools' + BS + 'commit.sh',
    'TOOLS' + BS + 'COMMIT.SH',
    'node tools/commit.sh --help',
    'git commit -m x; sh tools/commit.sh m',
  ]) {
    assert.equal(hasCommitWrapper(command), true, 'обёртка не найдена: ' + command);
  }
});

await test('0459: .ps1 распознаётся по-прежнему (Windows-путь цел)', async () => {
  for (const command of [
    "pwsh -File tools/commit.ps1 'task 0459: правка'",
    'pwsh -File .' + BS + 'tools' + BS + 'commit.ps1 -Message x',
    'pwsh -File TOOLS' + BS + 'COMMIT.PS1',
    '& "C:' + BS + 'repo' + BS + 'tools' + BS + 'commit.ps1" -Message x',
    'node tools/commit.ps1 --help',
  ]) {
    assert.equal(hasCommitWrapper(command), true, 'обёртка .ps1 не найдена: ' + command);
  }
});

await test('0459: упоминание .sh/.ps1 в тексте сообщения запрет не снимает', async () => {
  for (const command of [
    "git commit -m 'смотри tools/commit.sh'",
    'git commit -m tools/commit.sh',
    "git commit -m 'смотри tools/commit.ps1'",
    'git commit -m tools/commit.ps1',
    'sh tools/commit.bash',
    'tools/other.sh',
  ]) {
    assert.equal(hasCommitWrapper(command), false, 'ложное распознавание: ' + command);
  }
});

await test('0459: processPolicy=fail — .sh и .ps1 снимают запрет, журнал пуст', async () => {
  await withStore(async () => {
    resetStructurePolicyState();
    const root = projectBlock('fail');
    const runtime = createGraphRuntime({ roots: [root] });
    const commands = [
      "sh tools/commit.sh 'task 0459: правка'",
      'bash tools/commit.sh',
      "pwsh -File tools/commit.ps1 'task 0459: правка'",
    ];
    for (const command of commands) {
      let called = 0;
      const decision = await handlePreExecute({
        exec: shellExec('bash', command),
        next: async () => { called += 1; return { kind: 'allow' }; },
        runtime,
        root,
      });
      assert.equal(called, 1, 'штатный путь не пропущен: ' + command);
      assert.equal(decision.kind, 'allow', 'ожидался allow: ' + command);
    }
    assert.deepEqual(readAlternatives({ root }), [], 'разрешённый путь в журнал не пишется');
  });
});

await test('0459: git commit без обёртки — отказ, в причине обе обёртки и task-guard', async () => {
  await withStore(async () => {
    resetStructurePolicyState();
    const root = projectBlock('fail');
    const runtime = createGraphRuntime({ roots: [root] });
    let called = 0;
    const decision = await handlePreExecute({
      exec: shellExec('bash', 'git commit -m "смотри tools/commit.sh"'),
      next: async () => { called += 1; return { kind: 'allow' }; },
      runtime,
      root,
    });
    assert.equal(called, 0, 'отказ до исполнения: downstream не вызван');
    assert.equal(decision.kind, 'deny');
    assert.match(decision.reason, /tools\/commit\.ps1/u, 'причина называет Windows-обёртку');
    assert.match(decision.reason, /tools\/commit\.sh/u, 'причина называет POSIX-обёртку');
    assert.match(decision.reason, /task-guard/u, 'причина называет проверку покрытия');
    assert.equal(decision.reason.includes('\n'), false, 'reason — одна строка');
    const events = readAlternatives({ root });
    assert.equal(events.length, 1, 'решение записано');
    assert.equal(events[0].denied, true);
  });
});

await test('0459: обёртка отказывает при пустом сообщении и при пустом индексе', async () => {
  await withRepo(async ({ run, git }) => {
    const count = commitCount(git);
    const noMessage = run([]);
    assert.equal(noMessage.status, 2, 'пустой аргумент: ' + noMessage.stdout + noMessage.stderr);
    assert.match(noMessage.stdout, /СООБЩЕНИЕ КОММИТА/u);
    const blank = run(['   ']);
    assert.equal(blank.status, 2, 'пробельное сообщение: ' + blank.stdout + blank.stderr);
    const emptyIndex = run(['task 0459: проверка']);
    assert.equal(emptyIndex.status, 3, 'пустой индекс: ' + emptyIndex.stdout + emptyIndex.stderr);
    assert.match(emptyIndex.stdout, /индекс пуст/u);
    assert.equal(commitCount(git), count, 'ни одного коммита не создано');
  });
});

await test('0459: обёртка отказывает при артефакте задания в индексе (и под меткой)', async () => {
  await withRepo(async ({ repo, git, run }) => {
    stageFile(repo, git, 'docs/tasks/0001/red.json', '{}\n');
    stageFile(repo, git, 'docs/tasks/0001/criteria.lock', '{}\n');
    const count = commitCount(git);
    const denied = run(['task 0001: проверка']);
    assert.equal(denied.status, 5, 'артефакт не отклонён: ' + denied.stdout + denied.stderr);
    assert.match(denied.stdout, /артефакт/iu);
    assert.ok(denied.stdout.includes('docs/tasks/0001/red.json'), 'путь артефакта назван');
    assert.ok(denied.stdout.includes('docs/tasks/0001/criteria.lock'), 'второй артефакт назван');
    const bypassed = run(['task 0001: проверка [workflow-bypass: причина]']);
    assert.equal(bypassed.status, 5, 'метка не должна обходить артефакты: ' + bypassed.stdout);
    assert.equal(commitCount(git), count, 'ни одного коммита не создано');
  });
});

await test('0459: обёртка отказывает при коде исполнителя в индексе', async () => {
  await withRepo(async ({ repo, git, run }) => {
    stageFile(repo, git, 'lib/x.js', 'export const x = 1;\n');
    stageFile(repo, git, 'test/x.test.mjs', '// тест\n');
    stageFile(repo, git, 'tools/y.mjs', '// инструмент\n');
    stageFile(repo, git, 'checks/0001-x.mjs', '// проверка\n');
    stageFile(repo, git, 'spec/z.md', '// спека\n');
    stageFile(repo, git, 'structure/graph.json', '{}\n');
    stageFile(repo, git, 'presets/p.json', '{}\n');
    const count = commitCount(git);
    const denied = run(['task 0001: правка']);
    assert.equal(denied.status, 6, 'код не отклонён: ' + denied.stdout + denied.stderr);
    assert.match(denied.stdout, /код исполнителя/iu);
    for (const rel of ['lib/x.js', 'test/x.test.mjs', 'tools/y.mjs', 'checks/0001-x.mjs', 'spec/z.md', 'structure/graph.json', 'presets/p.json']) {
      assert.ok(denied.stdout.includes(rel), 'путь кода не назван: ' + rel);
    }
    assert.equal(commitCount(git), count, 'ни одного коммита не создано');
  });
});

await test('0459: осознанная метка workflow-bypass — единственное исключение по коду', async () => {
  await withRepo(async ({ repo, git, run }) => {
    stageFile(repo, git, 'lib/x.js', 'export const x = 1;\n');
    const message = 'task 0001: правка [workflow-bypass: осознанный обход]';
    const result = run([message]);
    assert.equal(result.status, 0, 'метка не пропустила код: ' + result.stdout + result.stderr);
    assert.match(result.stdout, /КОММИТ СОЗДАН/u);
    const subject = git(['log', '-1', '--format=%s']);
    assert.equal(subject.stdout.trim(), message, 'сообщение коммита не то');
  });
});

await test('0459: обёртка вызывает task-guard и пробрасывает его код', async () => {
  await withRepo(async ({ repo, git, run }) => {
    stageFile(repo, git, 'docs/notes.md', 'заметки\n');
    const count = commitCount(git);
    const denied = run(['docs: заметки'], { TASK_GUARD_EXIT: '7' });
    assert.equal(denied.status, 7, 'код гейта не проброшен: ' + denied.stdout + denied.stderr);
    assert.match(denied.stdout, /task-guard: проверяю/u);
    assert.match(denied.stdout, /не покрыты активным заданием/u);
    assert.match(denied.stdout, /task-guard\.mjs --range/u, 'рецепт аудита назван');
    assert.equal(commitCount(git), count, 'коммит при отказе гейта не создан');
  });
});

await test('0459: обёртка делает коммит во временном репозитории', async () => {
  await withRepo(async ({ repo, git, run }) => {
    stageFile(repo, git, 'docs/notes.md', 'заметки\n');
    const count = commitCount(git);
    const message = 'task 0459: заметки (metadata)';
    const result = run([message]);
    assert.equal(result.status, 0, 'коммит не создан: ' + result.stdout + result.stderr);
    assert.match(result.stdout, /КОММИТ СОЗДАН/u);
    assert.equal(commitCount(git), count + 1, 'ровно один коммит');
    const subject = git(['log', '-1', '--format=%s']);
    assert.equal(subject.stdout.trim(), message, 'сообщение коммита не то');
    const staged = git(['diff', '--cached', '--name-only']);
    assert.equal(staged.stdout.trim(), '', 'индекс после коммита пуст');
  });
});

await test('0459: обёртка пробрасывает ненулевой код git commit', async () => {
  await withRepo(async ({ repo, git, run }) => {
    stageFile(repo, git, 'docs/notes.md', 'заметки\n');
    const count = commitCount(git);
    fs.writeFileSync(path.join(repo, '.git', 'index.lock'), '');
    try {
      const failed = run(['docs: заметки']);
      assert.notEqual(failed.status, 0, 'ошибка git не проброшена: ' + failed.stdout);
      assert.match(failed.stdout + failed.stderr, /git commit завершился ошибкой/u);
      assert.equal(commitCount(git), count, 'коммит при ошибке git не создан');
    } finally {
      fs.rmSync(path.join(repo, '.git', 'index.lock'), { force: true });
    }
  });
});

await test('0459: пропавший гейт — отказ с рецептом (код 4)', async () => {
  await withRepo(async ({ repo, git, run }) => {
    stageFile(repo, git, 'docs/notes.md', 'заметки\n');
    fs.rmSync(path.join(repo, 'docs', 'subagent-workflow', 'scripts', 'task-guard.mjs'), { force: true });
    const result = run(['docs: заметки']);
    assert.equal(result.status, 4, 'нет отказа без гейта: ' + result.stdout + result.stderr);
    assert.match(result.stdout, /ГЕЙТ НЕ НАЙДЕН/u);
  });
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const detail = failure.error && failure.error.message ? failure.error.message : String(failure.error);
  console.error('  ' + detail.split('\n').join('\n  '));
}
console.log('COMMIT WRAPPER POSIX TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
