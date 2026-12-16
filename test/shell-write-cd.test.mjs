/**
 * Задание 0468: эффективный каталог `cd`, git-операции дерева, прогоны тестов.
 *
 * Векторы B1–B7 из §7 файла согласования 0451 и правило прогонов:
 *   - `cd lib && echo x > app.js` (и подоболочка, и `bash -c`) — запись в
 *     продуктовый каталог, потому что относительный путь считается от
 *     эффективного каталога, а не от корня проекта;
 *   - `cd lib && echo x > ../structure/graph.json` — structure, не outside;
 *   - `git cherry-pick`/`git revert` (и с `-C lib`) — меняют рабочее дерево;
 *   - `npm test`, `node --test`, `node test/**` — доверенные прогоны, но
 *     явная запись в продукт в той же команде по-прежнему отклоняется.
 *
 * Временный проект — в os.tmpdir, без ~/.dsh и без живого хоста.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateShellWrite } from '../lib/shell-write.js';
import { isProductPath, matchesGlob } from '../lib/structure-policy.js';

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

/** Проект с каталогами, в которые можно `cd`: lib, structure, test, tools. */
function project() {
  const root = tempDir('pg-0468-root-');
  for (const dir of ['lib', 'structure', 'test', 'tools']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), '{"version":1,"nodes":[],"edges":[]}\n');
  return root;
}

function decide(command, root, pathHint = '') {
  return evaluateShellWrite({
    command, cwd: root, root, activeTasks: [], isProductPath, matchesGlob, pathHint,
  });
}

function assertDeny(decision, needle, pathClass, label) {
  assert.equal(decision.kind, 'deny', label + ': ожидался deny, получено ' + JSON.stringify(decision));
  if (pathClass) assert.equal(decision.pathClass, pathClass, label + ': класс ' + decision.pathClass + ' вместо ' + pathClass);
  assert.ok(String(decision.reason).includes(needle), label + ': причина не называет «' + needle + '»: ' + decision.reason);
  assert.match(String(decision.reason), /класс (?:product|structure|task-artifact|unknown)/u,
    label + ': причина не называет класс пути');
}

/* ------------------------------------------------------------------ */
/* B1–B5: cd и относительный путь                                      */
/* ------------------------------------------------------------------ */

await test('0468 B1–B5: cd в продукт/структуру делает относительную запись их классом', async () => {
  const root = project();
  const vectors = [
    { command: 'cd lib && echo x > app.js', path: 'lib/app.js', cls: 'product', label: 'B1' },
    { command: '(cd lib && echo x > app.js)', path: 'lib/app.js', cls: 'product', label: 'B2' },
    { command: 'bash -c "cd lib && echo x > app.js"', path: 'lib/app.js', cls: 'product', label: 'B3' },
    { command: 'cd lib && sed -i s/a/b/ app.js', path: 'lib/app.js', cls: 'product', label: 'B4' },
    { command: 'cd structure && echo x > graph.json', path: 'structure/graph.json', cls: 'structure', label: 'B5' },
  ];
  for (const item of vectors) assertDeny(decide(item.command, root), item.path, item.cls, item.label);
});

await test('0468: выход через .. считается от эффективного каталога, а не от корня', async () => {
  const root = project();
  assertDeny(decide('cd lib && echo x > ../structure/graph.json', root), 'structure/graph.json', 'structure',
    'cd lib → ../structure');
  assertDeny(decide('cd lib && cd ../structure && echo > graph.json', root), 'structure/graph.json', 'structure',
    'два cd подряд');
  assert.equal(decide('cd lib && cd .. && echo > app.js', root).kind, 'allow',
    'cd lib, cd .. — запись снова в корне, не в продукте');
});

/* ------------------------------------------------------------------ */
/* B6–B7: git cherry-pick / revert                                     */
/* ------------------------------------------------------------------ */

await test('0468 B6–B7: git cherry-pick/revert меняют дерево и отклоняются', async () => {
  const root = project();
  assertDeny(decide('git cherry-pick HEAD~1', root, 'lib/app.js'), 'cherry-pick', 'product', 'B6');
  assertDeny(decide('git revert HEAD~1', root, 'lib/app.js'), 'revert', 'product', 'B7');
  assertDeny(decide('git -C lib cherry-pick HEAD~1', root, 'lib/app.js'), 'cherry-pick', 'product', 'B6a');
  assertDeny(decide('git -C lib revert HEAD~1', root, 'lib/app.js'), 'revert', 'product', 'B7a');
  assert.equal(decide('git status', root).kind, 'allow', 'чтение git отклонено');
  assert.equal(decide('git add -A', root).kind, 'allow', 'git add (индекс) отклонён');
});

/* ------------------------------------------------------------------ */
/* Краевые: вложенный cd, неизвестный каталог, bash -c, подоболочка   */
/* ------------------------------------------------------------------ */

await test('0468: краевые cd — подоболочка, bash -c, неизвестный каталог, динамика', async () => {
  const root = project();
  assert.equal(decide('cd lib && bash -c "echo x > app.js"', root).kind, 'deny',
    'bash -c после cd: cwd родителя не учтён');
  assert.equal(decide('(cd lib); echo > app.js', root).kind, 'allow',
    'cd в подоболочке протёк в родительскую оболочку');
  assert.equal(decide('cd missing && echo > app.js', root).kind, 'allow',
    'cd в несуществующий каталог изменил cwd');
  assert.equal(decide('cd /tmp && echo > app.js', root).kind, 'allow',
    'cd во внешний каталог отклонён');
  const dynamic = decide('cd "$DIR" && echo > app.js', root);
  assert.equal(dynamic.kind, 'deny', 'cd по подстановке разрешил относительную запись');
  assert.match(String(dynamic.reason), /каталог неизвестен/u, 'причина не называет неизвестный каталог');
  assert.equal(decide('cd lib', root).kind, 'allow', 'чистый cd отклонён');
});

/* ------------------------------------------------------------------ */
/* Прогоны тестов: одно правило для всех форм                          */
/* ------------------------------------------------------------------ */

await test('0468: npm test/node --test/node test/** — allow, кроме явной записи', async () => {
  const root = project();
  const allowed = [
    'npm test', 'npm run test', 'pnpm test', 'yarn test', 'bun test',
    'node --test', 'node --test test/unit.mjs',
    'node test/all.mjs', 'node test/shell-write-gate.test.mjs', 'npm test lib/app.js',
  ];
  for (const command of allowed) {
    assert.equal(decide(command, root).kind, 'allow', 'ложный отказ прогона: ' + command);
  }
  assertDeny(decide('npm test && echo x > lib/app.js', root), 'lib/app.js', 'product',
    'npm test с явной записью в продукт');
  assertDeny(decide('node --test test/unit.mjs; echo x > lib/app.js', root), 'lib/app.js', 'product',
    'node --test с явной записью в продукт');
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
