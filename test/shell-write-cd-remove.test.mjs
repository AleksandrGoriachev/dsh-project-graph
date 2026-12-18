/**
 * Задание 0470: удаление и перезапись внутри cd-цепочки.
 *
 * Векторы N1–N9 из §8 файла согласования 0451:
 *   - в чувствительном cwd (продукт/структура) неизвестный писатель не
 *     моделируется и получает deny;
 *   - удаление/перезапись на месте (`rm`, `rm -rf`, `truncate`, `unlink`, `mv`
 *     с источником в продукте, `find -delete/-exec rm`) — deny по классу пути;
 *   - чтение (`cat`, `grep`, `ls`, `git status`) остаётся allow;
 *   - удаление вне продукта (`rm /tmp/x`, `rm docs/x`) — allow.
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

/** Проект: lib, structure, docs; relative-пути внутри них чувствительны. */
function project() {
  const root = tempDir('pg-0470-root-');
  for (const dir of ['lib', 'structure', 'docs']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), '{"version":1,"nodes":[],"edges":[]}\n');
  return root;
}

function decide(command, root) {
  return evaluateShellWrite({ command, cwd: root, root, activeTasks: [], isProductPath, matchesGlob });
}

function assertDeny(decision, needle, pathClass, label) {
  assert.equal(decision.kind, 'deny', label + ': ожидался deny, получено ' + JSON.stringify(decision));
  if (pathClass) assert.equal(decision.pathClass, pathClass, label + ': класс ' + decision.pathClass + ' вместо ' + pathClass);
  assert.ok(String(decision.reason).includes(needle), label + ': причина не называет «' + needle + '»: ' + decision.reason);
  assert.match(String(decision.reason), /класс (?:product|structure|task-artifact|unknown)/u,
    label + ': причина не называет класс пути');
}

/* ------------------------------------------------------------------ */
/* N1–N9                                                               */
/* ------------------------------------------------------------------ */

await test('0470 N1–N9: удаление/перезапись в cd-цепочке — deny', async () => {
  const root = project();
  const vectors = [
    { command: 'cd lib && rm app.js', needle: 'lib/app.js', cls: 'product', label: 'N1 rm' },
    { command: 'cd lib && rm -rf .', needle: 'lib', cls: 'product', label: 'N2 rm -rf .' },
    { command: 'cd structure && rm graph.json', needle: 'structure/graph.json', cls: 'structure', label: 'N3 rm structure' },
    { command: 'cd lib && truncate -s0 app.js', needle: 'lib/app.js', cls: 'product', label: 'N4 truncate' },
    { command: "cd lib && python3 -c 'open(\"app.js\",\"w\")'", needle: 'python3', cls: 'product', label: 'N5 python -c' },
    { command: "cd lib && perl -e 'print \"x\" > \"app.js\"'", needle: 'perl', cls: 'product', label: 'N6 perl -e' },
    { command: 'cd lib && mv app.js /tmp/out.js', needle: 'lib/app.js', cls: 'product', label: 'N7 mv из продукта' },
    { command: 'cd lib && sudo rm app.js', needle: 'lib/app.js', cls: 'product', label: 'N8 sudo rm' },
    { command: 'cd lib && find . -name app.js -delete', needle: 'find', cls: 'product', label: 'N9 find -delete' },
  ];
  for (const item of vectors) assertDeny(decide(item.command, root), item.needle, item.cls, item.label);
});

/* ------------------------------------------------------------------ */
/* Краевые: класс цели, чтение в продукте, обёртки, find -exec         */
/* ------------------------------------------------------------------ */

await test('0470: удаление вне продукта allow, в продукте/структуре deny', async () => {
  const root = project();
  assert.equal(decide('rm /tmp/x', root).kind, 'allow', 'rm вне корня отклонён');
  assert.equal(decide('cd /tmp && rm x', root).kind, 'allow', 'rm в /tmp через cd отклонён');
  assert.equal(decide('rm docs/x', root).kind, 'allow', 'rm документа отклонён');
  assert.equal(decide('cd lib && rm ../docs/x', root).kind, 'allow', 'rm документа из продукта отклонён');
  assertDeny(decide('rm lib/app.js', root), 'lib/app.js', 'product', 'rm продукта вне цепочки');
  assertDeny(decide('mv /tmp/a lib/app.js', root), 'lib/app.js', 'product', 'mv в продукт');
  const mvSource = decide('cd lib && mv app.js /tmp/out.js', root);
  assertDeny(mvSource, 'lib/app.js', 'product', 'mv источник');
  assert.match(String(mvSource.reason), /удаляет/u, 'причина mv не говорит об удалении источника');
  assertDeny(decide('unlink lib/app.js', root), 'lib/app.js', 'product', 'unlink продукта');
});

await test('0470: чтение в продукте/структуре — allow; неизвестный писатель — deny', async () => {
  const root = project();
  for (const command of ['cd lib && cat app.js', 'cd lib && grep -n x app.js', 'cd lib && ls -la',
    'cd lib && git status', 'cd structure && cat graph.json']) {
    assert.equal(decide(command, root).kind, 'allow', 'чтение в чувствительном cwd отклонено: ' + command);
  }
  assertDeny(decide('cd lib && python3 app.py', root), 'python3', 'product', 'неизвестный интерпретатор в продукте');
  assertDeny(decide('cd lib && sed -n p app.js', root), 'sed', 'product', 'sed без -i в продукте');
});

await test('0470 R1: process.chdir и env -C сдвигают эффективный cwd', async () => {
  const root = project();
  assertDeny(decide("node -e \"process.chdir('lib'); require('fs').unlinkSync('app.js')\"", root),
    'lib/app.js', 'product', 'chdir + unlink');
  assertDeny(decide("node --eval=\"process.chdir('lib'); require('fs').writeFileSync('app.js','x')\"", root),
    'lib/app.js', 'product', 'chdir --eval + write');
  assertDeny(decide("node -e \"process.chdir('structure'); require('fs').writeFileSync('graph.json','x')\"", root),
    'structure/graph.json', 'structure', 'chdir в structure');
  const dynamic = decide("node -e \"process.chdir(process.env.D); require('fs').unlinkSync('app.js')\"", root);
  assert.equal(dynamic.kind, 'deny', 'chdir по окружению разрешил удаление');
  assert.match(String(dynamic.reason), /неизвестен/u, 'причина не называет неизвестный cwd');
  assert.equal(decide("node -e \"process.chdir('lib'); require('fs').writeFileSync('/tmp/x','x')\"", root).kind,
    'allow', 'chdir + абсолютный /tmp отклонён');
  assertDeny(decide('env -C lib rm app.js', root), 'lib/app.js', 'product', 'env -C lib rm');
  assert.equal(decide('env -C /tmp rm x', root).kind, 'allow', 'env -C /tmp rm отклонён');
  assertDeny(decide('env -C lib cat app.js', root), 'env', 'product', 'env-обёртка в продукте (осознанный отказ)');
});

await test('0470: sudo/find -exec и inline-писатели не обходят правило', async () => {
  const root = project();
  assertDeny(decide('cd lib && sudo rm app.js', root), 'lib/app.js', 'product', 'sudo rm');
  assertDeny(decide('cd lib && find . -name app.js -exec rm {} \\;', root), 'find', 'product', 'find -exec rm');
  assertDeny(decide("cd lib && node -e \"require('fs').unlinkSync('app.js')\"", root), 'lib/app.js', 'product', 'node unlink');
  assertDeny(decide("cd lib && node -e \"require('fs').truncateSync('app.js',0)\"", root), 'lib/app.js', 'product', 'node truncate');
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
