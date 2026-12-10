import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/*
 * Задание 0382. Список staged в обёртке собирался фильтром без «D», поэтому
 * коммит из одних удалений отвергался как «индекс пуст». Тест берёт фильтр из
 * самой обёртки (не хардкодит), доказывает на временном git-репозитории, что с
 * фильтром обёртки чистое удаление видно, а со старым фильтром (без D) — нет,
 * и что второго списка staged с прежним фильтром в обёртке нет. Реальный
 * репозиторий не трогается: коммиты делаются только во временном каталоге.
 */

function moduleDirUrl(url) {
  let p = decodeURIComponent(url.pathname);
  if (process.platform === 'win32' && /^\/[A-Za-z]:/u.test(p)) p = p.slice(1);
  return p;
}

const TEST_DIR = path.dirname(moduleDirUrl(new URL(import.meta.url)));
const ROOT = path.resolve(TEST_DIR, '..');
const WRAPPER = path.join(ROOT, 'tools', 'commit.ps1');
const WRAPPER_TEXT = fs.readFileSync(WRAPPER, 'utf8');

/** Все значения --diff-filter=... в обёртке, в порядке появления. */
function stagedFilters() {
  const re = /--diff-filter=([A-Za-z]*)/gu;
  return [...WRAPPER_TEXT.matchAll(re)].map((m) => m[1]);
}

/** Все строки обёртки, где собирается staged-список через git diff --cached. */
function stagedLines() {
  const re = /git\s+diff\s+--cached/u;
  return WRAPPER_TEXT.split(/\r?\n/u).filter((line) => re.test(line));
}

function git(cwd, args, env) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, env });
}

test('0382: фильтр обёртки включает D и второго списка с прежним фильтром нет', () => {
  const filters = stagedFilters();
  assert.ok(filters.length >= 1, 'в обёртке не найден --diff-filter для staged-путей');

  // Список staged собирается этой самой строкой (а не каким-то другим фильтром).
  const assigned = WRAPPER_TEXT.split(/\r?\n/u).filter((line) => /^\s*\$staged\s*=/u.test(line));
  assert.equal(assigned.length, 1, 'ожидалась ровно одна сборка $staged: ' + JSON.stringify(assigned));
  assert.match(assigned[0], /--diff-filter=/u, 'сборка $staged без явного фильтра');

  // Ни одного фильтра без D: второй список с прежним фильтром не завёлся.
  for (const filter of filters) {
    assert.ok(filter.includes('D'), 'фильтр без D (чистое удаление снова не увидит): ' + filter);
  }

  // Любая строка git diff --cached должна быть той же сборкой с D.
  const lines = stagedLines();
  assert.equal(lines.length, 1, 'в обёртке больше одного списка staged: ' + JSON.stringify(lines));
  assert.match(lines[0], /^\s*\$staged\s*=/u, 'staged-строк несколько или это не сборка $staged');
  for (const filter of filters) {
    assert.ok(lines[0].includes('--diff-filter=' + filter), 'строка staged собрана другим фильтром');
  }
});

test('0382: фильтр обёртки видит чистое удаление, старый (без D) — нет', (t) => {
  const version = spawnSync('git', ['--version'], { encoding: 'utf8' });
  if (version.status !== 0) {
    t.skip('git недоступен');
    return;
  }

  const filter = stagedFilters()[0];
  assert.ok(filter && filter.includes('D'), 'фильтр обёртки должен включать D: ' + filter);
  const oldFilter = filter.replace(/D/gu, '');
  assert.notEqual(oldFilter, filter, 'старый фильтр должен отличаться от нового');

  // Изоляция от пользовательского gitconfig; репозиторий — только во временном каталоге.
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0382-'));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const home = path.join(parent, 'home');
  const repo = path.join(parent, 'repo');
  fs.mkdirSync(home, { recursive: true });
  fs.mkdirSync(repo, { recursive: true });
  const env = {
    ...process.env,
    HOME: home,
    USERPROFILE: home,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
  };

  const init = git(repo, ['init', '-q'], env);
  assert.equal(init.status, 0, init.stderr);

  fs.writeFileSync(path.join(repo, 'draft.txt'), 'черновик\n');
  const add = git(repo, ['add', 'draft.txt'], env);
  assert.equal(add.status, 0, add.stderr);
  const commit = git(repo, [
    '-c', 'commit.gpgsign=false',
    '-c', 'user.name=commit-deletion-test',
    '-c', 'user.email=test@example.invalid',
    'commit', '-q', '-m', 'init',
  ], env);
  assert.equal(commit.status, 0, commit.stderr);

  const rm = git(repo, ['rm', '-q', 'draft.txt'], env);
  assert.equal(rm.status, 0, rm.stderr);

  // Контроль сценария: в индексе лежит именно удаление draft.txt.
  const status = git(repo, ['status', '--porcelain'], env);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /^D\s+draft\.txt$/mu, 'сценарий не тот: ' + JSON.stringify(status.stdout));

  const seen = git(repo, ['diff', '--cached', '--name-only', '--diff-filter=' + filter], env);
  assert.equal(seen.status, 0, seen.stderr);
  assert.deepEqual(
    seen.stdout.trim().split(/\r?\n/u).filter(Boolean),
    ['draft.txt'],
    'фильтр обёртки обязан видеть чистое удаление',
  );

  const hidden = git(repo, ['diff', '--cached', '--name-only', '--diff-filter=' + oldFilter], env);
  assert.equal(hidden.status, 0, hidden.stderr);
  assert.equal(hidden.stdout.trim(), '', 'старый фильтр без D не должен видеть чистое удаление');
});

test('0382: порядок проверок, коды выхода и тексты отказов обёртки прежние', () => {
  assert.match(WRAPPER_TEXT, /КОММИТ НЕ НУЖЕН: индекс пуст/u);
  assert.match(WRAPPER_TEXT, /КОММИТ ОТКЛОНЁН: пути не покрыты активным заданием/u);
  for (const code of ['exit 2', 'exit 3', 'exit 1', 'exit 4']) {
    assert.ok(WRAPPER_TEXT.includes(code), 'пропал код выхода: ' + code);
  }
  // Пустой индекс проверяется раньше гейта — как было.
  const emptyAt = WRAPPER_TEXT.indexOf('$staged.Count -eq 0');
  const guardAt = WRAPPER_TEXT.indexOf('ГЕЙТ НЕ НАЙДЕН');
  assert.ok(emptyAt >= 0 && guardAt >= 0, 'пропала одна из проверок обёртки');
  assert.ok(emptyAt < guardAt, 'проверка пустого индекса должна идти раньше гейта');
  // Гейт получает тот же список staged по тем же путям.
  assert.match(WRAPPER_TEXT, /node \$guard --staged --message \$Message/u);
});
