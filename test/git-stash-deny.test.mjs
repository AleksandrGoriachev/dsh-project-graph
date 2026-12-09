/**
 * 0481: git stash drop/clear — запрет необратимой потери работы.
 *
 * drop/clear (включая -C/--work-tree/--git-dir/-c и stash@{N}) — deny;
 * push/list/show/apply/pop/branch и голый stash — allow. Смешанные цепочки:
 * опасная подкоманда делает цепочку deny. branch -D / tag -d не трогаем.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateShellWrite } from '../lib/shell-write.js';
import { isProductPath, matchesGlob, readActiveTasks } from '../lib/structure-policy.js';
import { stashVerdict } from '../lib/shell-write-stash.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0481-'));
const createdDirs = [root];
for (const dir of ['lib', 'structure']) fs.mkdirSync(path.join(root, dir), { recursive: true });
process.on('exit', () => {
  for (const dir of createdDirs.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

function decide(command, base = root, pathHint = '') {
  return evaluateShellWrite({
    command, cwd: base, root: base, activeTasks: readActiveTasks(base), isProductPath, matchesGlob, pathHint,
  });
}

function assertDeny(command) {
  const decision = decide(command);
  assert.equal(decision.kind, 'deny', command + ': ожидался deny, ' + JSON.stringify(decision));
  assert.match(String(decision.reason), /стеш уничтожается необратимо/u, command + ': причина: ' + decision.reason);
  assert.match(String(decision.reason), /потеря работы/u);
  return decision;
}

function assertAllow(command) {
  const decision = decide(command);
  assert.equal(decision.kind, 'allow', command + ': ожидался allow, ' + JSON.stringify(decision));
}

/* ------------------------------------------------------------------ */

await test('0481: drop/clear во всех формах — deny', () => {
  for (const command of [
    'git stash drop',
    'git stash drop stash@{0}',
    'git stash clear',
    'git -C lib stash drop',
    'git -C lib stash clear',
    'git --work-tree=lib stash clear',
    'git --git-dir=.git stash drop',
    'git -c core.pager=cat stash clear',
    'git stash -q drop',
    'git stash clear --quiet',
  ]) assertDeny(command);
});

await test('0481: чистый stash — allow', () => {
  for (const command of [
    'git stash',
    'git stash push',
    'git stash push -m "work"',
    'git stash list',
    'git stash show',
    'git stash show stash@{0}',
    'git stash apply',
    'git stash pop',
    'git stash branch feature',
    'git stash push --keep-index',
  ]) assertAllow(command);
});

await test('0481: apply/pop — allow вне контекста, deny в продуктовом контексте', () => {
  for (const command of ['git stash apply', 'git stash pop']) {
    assertAllow(command);
  }
  const contextRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0481-context-'));
  createdDirs.push(contextRoot);
  for (const dir of ['lib', 'docs/tasks/9001']) fs.mkdirSync(path.join(contextRoot, dir), { recursive: true });
  fs.writeFileSync(path.join(contextRoot, 'docs/tasks/9001/task.md'),
    '<!-- TASK-META\n{"id":"9001","allowedPaths":["lib/app.js"]}\n-->\n');
  for (const command of ['git stash apply', 'git stash pop']) {
    const withHint = decide(command, contextRoot, 'lib/app.js');
    assert.equal(withHint.kind, 'deny', command + ' с продуктовым hint: ' + JSON.stringify(withHint));
    assert.match(String(withHint.reason), /содержимое стеша меняет продуктовые пути/u);
    const sensitive = decide('cd lib && ' + command, contextRoot);
    assert.equal(sensitive.kind, 'deny', command + ' в чувствительном cwd: ' + JSON.stringify(sensitive));
  }
});

await test('0481: смешанные цепочки — deny по опасной подкоманде', () => {
  assertDeny('git stash drop && git status');
  assertDeny('git status && git stash clear');
  assertDeny('cd lib && git stash drop');
  assertAllow('git status && git stash list');
  assertAllow('git stash list && git status');
});

await test('0481: branch -D и tag -d не трогаем (allow, отдельный вопрос)', () => {
  assertAllow('git branch -D feature');
  assertAllow('git tag -d v1.0.0');
});

await test('0481: stashVerdict — чистая функция и точный регистр подкоманды', () => {
  assert.equal(stashVerdict(['git', 'stash', 'drop']).deny, true);
  assert.equal(stashVerdict(['git', '-C', 'lib', 'stash', 'clear']).deny, true);
  assert.equal(stashVerdict(['git', 'stash', 'DROP']).deny, false, 'регистр подкоманды — точное совпадение');
  assert.equal(stashVerdict(['git', 'stash', 'drop', 'stash@{2}']).deny, true);
  assert.equal(stashVerdict(['stash', 'list']).deny, false);
  assert.equal(stashVerdict(['git', 'stash']).deny, false);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('ИТОГ: ' + passed + '/' + (passed + failures.length) + ' проверок, провалов ' + failures.length);
  process.exit(1);
}
console.log('ИТОГ: ' + passed + '/' + passed + ' проверок пройдено');
