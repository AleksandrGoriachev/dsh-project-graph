/**
 * Задание 0474: ложные отказы гейта записи.
 *
 * Чтение (слив потоков, xargs с читающей программой), выдача нового контракта и
 * финализация принятого задания — allow. Реальная запись (продукт, структура,
 * xargs rm/cp, чужие файлы закрытого каталога) — deny. Без живого графа и ~/.dsh.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateShellWrite } from '../lib/shell-write.js';
import { isProductPath, matchesGlob, readActiveTasks } from '../lib/structure-policy.js';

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

const created = [];
function tempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  created.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
});

/** Проект: продуктовый lib, структура, принятое/закрытое задания, новый id. */
function project() {
  const root = tempDir('pg-0474-');
  for (const dir of ['lib', 'structure', 'docs/tasks/9101', 'docs/tasks/9102']) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  fs.writeFileSync(path.join(root, 'lib', 'app.js'), '// app\n');
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), '{"nodes":[]}\n');
  fs.writeFileSync(path.join(root, 'docs/tasks/9101/acceptance.json'), '{"verdict":"ok"}\n');
  fs.writeFileSync(path.join(root, 'docs/tasks/9102/closure.json'), '{"status":"closed","reason":"reissued"}\n');
  return root;
}

function decide(command, root) {
  return evaluateShellWrite({
    command, cwd: root, root, activeTasks: readActiveTasks(root), isProductPath, matchesGlob,
  });
}

function assertAllow(decision, label) {
  assert.equal(decision.kind, 'allow', label + ': ожидался allow, получено ' + JSON.stringify(decision));
}

function assertDeny(decision, needle, pathClass, label) {
  assert.equal(decision.kind, 'deny', label + ': ожидался deny, получено ' + JSON.stringify(decision));
  if (pathClass) assert.equal(decision.pathClass, pathClass, label + ': класс ' + decision.pathClass + ' вместо ' + pathClass);
  if (needle) assert.ok(String(decision.reason).includes(needle),
    label + ': причина не называет «' + needle + '»: ' + decision.reason);
}

/* ------------------------------------------------------------------ */
/* Редиректы                                                           */
/* ------------------------------------------------------------------ */

await test('0474: слив потоков и heredoc — не запись, файл — по классу', async () => {
  const root = project();
  for (const command of [
    'node docs/subagent-workflow/scripts/job.mjs start -- node docs/subagent-workflow/scripts/task-verify.mjs --task docs/tasks/0472 2>&1',
    'echo hi > /dev/null',
    'echo hi 2>/dev/null',
    'echo hi > /dev/stderr',
    'echo hi >file 2>&1',
    'echo hi 2>&1',
    'echo hi >&1',
    'echo hi >&2',
    'echo hi >& /tmp/out.txt',
    'echo hi >>file',
    'cat <<EOF\nhello\nEOF',
    'cat <<< hello',
  ]) assertAllow(decide(command, root), command);
  assertDeny(decide('echo x > lib/app.js', root), 'lib/app.js', 'product', '> product');
  assertDeny(decide('echo x 2>structure/graph.json', root), 'structure/graph.json', 'structure', '2> structure');
  assertDeny(decide('echo x &>lib/app.js', root), 'lib/app.js', 'product', '&> product');
  assertDeny(decide('echo x >&lib/app.js', root), 'lib/app.js', 'product', '>& product');
  assertDeny(decide('echo x >& structure/graph.json', root), 'structure/graph.json', 'structure', '>& structure');
});

/* ------------------------------------------------------------------ */
/* xargs                                                               */
/* ------------------------------------------------------------------ */

await test('0474: xargs с читающей программой — allow, с rm/cp/sh — deny', async () => {
  const root = project();
  assertAllow(decide('ls -t docs/.tmp/jobs/*.log | head -1 | xargs tail -9', root), 'xargs tail');
  assertAllow(decide('xargs grep -n x', root), 'xargs grep');
  assertAllow(decide('xargs -0 head -5', root), 'xargs -0 head');
  assertDeny(decide('xargs rm', root), 'xargs', 'unknown', 'xargs rm');
  assertDeny(decide('xargs sh -c "rm x"', root), 'xargs', 'unknown', 'xargs sh -c');
  assertDeny(decide('xargs -I{} cp {} /tmp/out', root), 'xargs', 'unknown', 'xargs -I cp');
  assertDeny(decide('xargs -a lib/app.js cat', root), 'xargs', 'product', 'xargs product input');
});

/* ------------------------------------------------------------------ */
/* Финализация принятого задания                                       */
/* ------------------------------------------------------------------ */

await test('0474: финализация acceptance.json разрешена, прочие файлы — deny', async () => {
  const root = project();
  for (const file of ['acceptance.json', 'gates.jsonl', 'gates.jsonl.tip', 'verify.executor.json']) {
    assertAllow(decide('echo x > docs/tasks/9101/' + file, root), 'финализация ' + file);
  }
  assertDeny(decide('echo x > docs/tasks/9101/task.md', root), '9101/task.md', 'task-artifact', 'правка контракта принятого');
  assertDeny(decide('echo x > docs/tasks/9101/other.txt', root), 'other.txt', 'task-artifact', 'чужой файл принятого');
  assertDeny(decide('echo x > docs/tasks/9102/acceptance.json', root), '9102', 'task-artifact', 'принятое в закрытом');
});

/* ------------------------------------------------------------------ */
/* Выдача нового контракта                                             */
/* ------------------------------------------------------------------ */

await test('0474: выдача нового задания разрешена, прочее — deny', async () => {
  const root = project();
  assertAllow(decide('mkdir docs/tasks/9103', root), 'mkdir нового задания');
  fs.mkdirSync(path.join(root, 'docs/tasks/9104'), { recursive: true });
  assertAllow(decide('mkdir docs/tasks/9104', root), 'повторный mkdir чернового каталога');
  for (const file of ['task.md', 'criteria.json', 'criteria.lock']) {
    assertAllow(decide('echo x > docs/tasks/9103/' + file, root), 'выдача ' + file);
  }
  assertDeny(decide('echo x > docs/tasks/9103/other.txt', root), 'other.txt', 'task-artifact', 'прочий файл выдачи');
  assertDeny(decide('echo x > docs/tasks/9102/task.md', root), '9102', 'task-artifact', 'выдача в закрытый каталог');
  assertDeny(decide('echo x > docs/tasks/9103/sub/task.md', root), 'sub/task.md', 'task-artifact', 'вложенный путь выдачи');
});

/* ------------------------------------------------------------------ */
/* Закрытые задания не называются активными                            */
/* ------------------------------------------------------------------ */

await test('0474: 0451/0465 с closure.json не активны и не в сообщении', async () => {
  const root = tempDir('pg-0474-closed-');
  for (const id of ['0451', '0465', '0474']) {
    fs.mkdirSync(path.join(root, 'docs/tasks', id), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs/tasks', id, 'task.md'),
      '<!-- TASK-META\n{"id":"' + id + '","allowedPaths":["lib/app.js"]}\n-->\n');
  }
  for (const id of ['0451', '0465']) {
    fs.writeFileSync(path.join(root, 'docs/tasks', id, 'closure.json'),
      '{"status":"superseded","reason":"reissued"}\n');
  }
  const tasks = readActiveTasks(root);
  assert.deepEqual(tasks.map((task) => task.id), ['0474'], 'активным остался только 0474');
  fs.mkdirSync(path.join(root, 'lib'), { recursive: true });
  const decision = evaluateShellWrite({
    command: 'echo x > lib/other.js', cwd: root, root, activeTasks: tasks, isProductPath, matchesGlob,
  });
  assertDeny(decision, 'lib/other.js', 'product', 'продукт вне allowedPaths');
  assert.doesNotMatch(decision.reason, /0451|0465/u, 'сообщение называет закрытые задания активными');
  assert.match(decision.reason, /0474/u, 'сообщение не называет активное задание 0474');
});

/* ------------------------------------------------------------------ */
/* Итог                                                                */
/* ------------------------------------------------------------------ */

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('ИТОГ: ' + passed + '/' + (passed + failures.length) + ' проверок, провалов ' + failures.length);
  process.exit(1);
}
console.log('ИТОГ: ' + passed + '/' + passed + ' проверок пройдено');
