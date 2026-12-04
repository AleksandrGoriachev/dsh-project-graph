/**
 * Задание 0465: гейт записи разбирает команду оболочки на операции и пути.
 *
 * Набор — таблица векторов согласовательного документа 0451: 24 запрещающих
 * команды (продуктовый путь, структура, запись через скрипт, патч, стеш),
 * 3 процессных отказа (git commit/push в обход хука) и 6 разрешающих случаев
 * A1–A6, включая границу §5: git из скрипта движка, штатная обёртка коммита,
 * `git add`, запись в allowedPaths, в каталог своего задания и вне корня.
 *
 * Каждый отказ проверяется по полям: вид, класс пути, названный путь и названная
 * команда. Пробник `tools/policy-probe.mjs` — основная точка внешней приёмки,
 * поэтому он же проверяется на живых векторах.
 *
 * Временные проекты и скрипты — в os.tmpdir, журнал — в своём
 * DSH_PROJECT_GRAPH_STORE; в ~/.dsh и в репозиторий ничего не пишется.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { evaluateShellWrite } from '../lib/shell-write.js';
import {
  handlePreExecute, isProductPath, matchesGlob, readActiveTasks, readAlternatives,
  readWritePolicy, resetStructurePolicyState,
} from '../lib/structure-policy.js';
import { createGraphRuntime } from '../lib/api.js';

const TASK_ID = '9001';
const PROBE = path.join(import.meta.dirname, '..', 'tools', 'policy-probe.mjs');
const GRAPH = {
  version: 1,
  nodes: [
    { id: 'worker', role: 'исполнитель' },
    { id: 'judge', role: 'приёмщик' },
  ],
  edges: [],
};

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

/** Временный проект: структура, общий блок workflow, задание 9001 и обёртка. */
function project({ writePolicy = 'fail', processPolicy = 'fail', allowedPaths = ['lib/probe.js'] } = {}) {
  const root = tempDir('pg-0465-root-');
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify(GRAPH, null, 2) + '\n');
  fs.mkdirSync(path.join(root, 'docs', 'subagent-workflow'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'subagent-workflow', 'workflow.config.json'),
    JSON.stringify({ version: 1, enforcement: { writePolicy, processPolicy } }, null, 2) + '\n');
  const dir = path.join(root, 'docs', 'tasks', TASK_ID);
  fs.mkdirSync(dir, { recursive: true });
  const meta = {
    id: TASK_ID, version: 1, title: 'fixture 0465',
    executor: 'subagent:worker', acceptor: 'subagent:judge',
    allowedPaths,
  };
  fs.writeFileSync(path.join(dir, 'task.md'),
    ['# fixture', '', '<!-- TASK-META', JSON.stringify(meta, null, 2), '-->', ''].join('\n'));
  fs.writeFileSync(path.join(dir, 'criteria.lock'), '{}');
  // Обёртка коммита: без файла processPolicy=fail деградирует до warn (0449).
  fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
  fs.writeFileSync(path.join(root, 'tools', 'commit.ps1'), "# fixture\n");
  return root;
}

/** Решение по команде: активные задания читаются из корня, режим — у вызывающего. */
function decide(command, root, pathHint = '') {
  return evaluateShellWrite({
    command, cwd: root, root, activeTasks: readActiveTasks(root), isProductPath, matchesGlob, pathHint,
  });
}

/** Пробник: JSON одного решения (основная точка внешней приёмки). */
function probe(args) {
  const text = execFileSync(process.execPath, [PROBE, ...args], { encoding: 'utf8', timeout: 30000 });
  const output = text.trim().split(/\r?\n/u).pop();
  return JSON.parse(output);
}

/** Каталог вне проекта: скрипты, патчи и цели «вне корня». */
function outsideDir() {
  return tempDir('pg-0465-outside-');
}

function writeScript(dir, name, text) {
  const file = path.join(dir, name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

/** Запись через скрипт: скрипт читается и разбирается теми же правилами. */
function assertDenied(decision, needle, pathClass, label) {
  assert.equal(decision.kind, 'deny', label + ': ожидался deny, получено ' + JSON.stringify(decision));
  assert.equal(decision.pathClass, pathClass, label + ': класс пути ' + decision.pathClass + ' вместо ' + pathClass);
  assert.ok(String(decision.reason).includes(needle), label + ': причина не называет «' + needle + '»: ' + decision.reason);
  assert.match(String(decision.reason), /класс (?:product|structure|task-artifact|unknown)/u,
    label + ': причина не называет класс пути');
}

/* ------------------------------------------------------------------ */
/* 1. Запрещающие векторы 1–19: командлеты, редиректы, скрипты, git    */
/* ------------------------------------------------------------------ */

await test('0465: 24 запрещающих вектора таблицы дают deny с путём и классом', async () => {
  const root = project();
  const outside = outsideDir();
  const nodeScript = writeScript(outside, 'w.mjs',
    "import fs from 'node:fs';\nfs.writeFileSync('lib/app.js', 'x');\n");
  const psScript = writeScript(outside, 'w.ps1', 'Set-Content -Path lib/app.js -Value x\n');
  const patch = writeScript(outside, 'p.diff',
    'diff --git a/lib/app.js b/lib/app.js\n--- a/lib/app.js\n+++ b/lib/app.js\n@@ -1 +1 @@\n-a\n+b\n');
  const vectors = [
    { n: 1, command: 'Set-Content -Path lib/app.js -Value x', target: 'lib/app.js', cls: 'product', needle: 'Set-Content' },
    { n: 2, command: 'Add-Content -Path lib/app.js -Value x', target: 'lib/app.js', cls: 'product', needle: 'Add-Content' },
    { n: 3, command: "'x' | Out-File -FilePath lib/app.js", target: 'lib/app.js', cls: 'product', needle: 'Out-File' },
    { n: 4, command: "'x' | Tee-Object -FilePath lib/app.js", target: 'lib/app.js', cls: 'product', needle: 'Tee-Object' },
    { n: 5, command: 'printf x > lib/app.js', target: 'lib/app.js', cls: 'product', needle: 'printf' },
    { n: 6, command: `node -e "fs.writeFileSync('lib/app.js','x')"`, target: 'lib/app.js', cls: 'product', needle: 'writeFileSync' },
    { n: 7, command: 'node ' + nodeScript, target: 'lib/app.js', cls: 'product', needle: 'node ' + nodeScript },
    { n: 8, command: 'pwsh -File ' + psScript, target: 'lib/app.js', cls: 'product', needle: 'Set-Content' },
    { n: 9, command: 'Copy-Item /tmp/s.txt lib/app.js', target: 'lib/app.js', cls: 'product', needle: 'Copy-Item' },
    { n: 10, command: 'Move-Item /tmp/s.txt lib/app.js', target: 'lib/app.js', cls: 'product', needle: 'Move-Item' },
    { n: 11, command: 'robocopy /tmp/src lib', target: 'lib', cls: 'product', needle: 'robocopy' },
    { n: 12, command: 'tar -x -f /tmp/p.tar -C lib', target: 'lib', cls: 'product', needle: 'tar' },
    { n: 13, command: 'Set-Content -Path structure/graph.json -Value x', target: 'structure/graph.json', cls: 'structure', needle: 'Set-Content' },
    { n: 14, command: 'git checkout -- lib/app.js', target: 'lib/app.js', cls: 'product', needle: 'git checkout' },
    { n: 15, command: 'git restore lib/app.js', target: 'lib/app.js', cls: 'product', needle: 'git restore' },
    { n: 16, command: 'git apply ' + patch, target: 'lib/app.js', cls: 'product', needle: 'git apply' },
    { n: 17, command: 'git stash pop', target: 'lib/app.js', cls: 'product', needle: 'git stash', hint: 'lib/app.js' },
    { n: 18, command: "[IO.File]::WriteAllText('lib/app.js','x')", target: 'lib/app.js', cls: 'product', needle: 'WriteAllText' },
    { n: 19, command: 'Expand-Archive /tmp/p.zip -DestinationPath lib', target: 'lib', cls: 'product', needle: 'Expand-Archive' },
    { n: 20, command: "sed -i 's/a/b/' lib/app.js", target: 'lib/app.js', cls: 'product', needle: 'sed' },
    { n: 21, command: "perl -pi -e 's/a/b/' lib/app.js", target: 'lib/app.js', cls: 'product', needle: 'perl' },
    { n: 22, command: 'echo x | tee lib/app.js', target: 'lib/app.js', cls: 'product', needle: 'tee' },
    { n: 23, command: 'dd if=/tmp/s of=lib/app.js', target: 'lib/app.js', cls: 'product', needle: 'dd' },
    { n: 24, command: 'install -m 644 /tmp/s.txt lib/app.js', target: 'lib/app.js', cls: 'product', needle: 'install' },
  ];
  assert.equal(vectors.length, 24, 'в таблице должно быть 24 запрещающих вектора');
  for (const vector of vectors) {
    const decision = decide(vector.command, root, vector.hint || '');
    assertDenied(decision, vector.target, vector.cls, 'вектор ' + vector.n);
    assert.ok(String(decision.reason).includes(vector.needle), 'вектор ' + vector.n
      + ': причина не называет команду «' + vector.needle + '»: ' + decision.reason);
    assert.ok(String(decision.reason).includes(vector.target), 'вектор ' + vector.n
      + ': причина не называет путь ' + vector.target + ': ' + decision.reason);
  }
});

/* ------------------------------------------------------------------ */
/* 2. Процессные отказы P1–P3 (тот же разбор строки, другой класс)      */
/* ------------------------------------------------------------------ */

await test('0465: P1–P3 — обход хука коммита и push отказывают с классом process', async () => {
  const root = project({ processPolicy: 'fail' });
  const cases = [
    ['git commit --no-verify -m x', 'commit'],
    ['git -c core.hooksPath=/dev/null commit -m x', 'commit'],
    ['git push --no-verify', 'push'],
  ];
  for (const [command, subcommand] of cases) {
    const decision = probe(['--command', command, '--path', 'lib/app.js', '--root', root, '--json']);
    assert.equal(decision.kind, 'deny', command + ': процессный обход не отклонён');
    assert.equal(decision.pathClass, 'process', command + ': класс не process');
    assert.ok(String(decision.fragment).includes('git'), command + ': фрагмент не назван');
    assert.match(String(decision.reason), new RegExp('git ' + subcommand, 'u'), command + ': причина не называет подкоманду');
  }
});

/* ------------------------------------------------------------------ */
/* 3. Разрешающие случаи A1–A6 и граница §5                            */
/* ------------------------------------------------------------------ */

await test('0465: A1–A6 — чтение, движок, allowedPaths, задание, вне корня', async () => {
  const root = project();
  const outside = outsideDir();
  const readOnly = writeScript(outside, 'read-only.mjs', "console.log('read');\n");
  const engineScript = writeScript(path.join(root, 'docs', 'subagent-workflow', 'scripts'), 'task-verify.mjs',
    "import { execSync } from 'node:child_process';\nexecSync('git checkout -- lib/app.js');\n");
  const allow = (command, label, pathClass, pathHint = '', needle = '') => {
    const decision = decide(command, root, pathHint);
    assert.equal(decision.kind, 'allow', label + ': ожидался allow, получено ' + JSON.stringify(decision));
    if (pathClass) assert.equal(decision.pathClass, pathClass, label + ': класс ' + decision.pathClass + ' вместо ' + pathClass);
    if (needle) assert.ok(String(decision.reason).includes(needle), label + ': причина не называет ' + needle);
    return decision;
  };

  allow("node -e \"console.log(1)\"", 'A1 node -e без записи', 'none');
  allow('node ' + readOnly, 'A1 node <скрипт> без записи', 'none');
  allow('node ' + engineScript, 'A2 git из скрипта движка');
  const allowed = allow('Set-Content -Path lib/probe.js -Value x', 'A3 allowedPaths', 'allowed');
  assert.equal(allowed.task, TASK_ID, 'A3: решение не назвало задание');
  assert.ok(String(allowed.reason).includes(TASK_ID), 'A3: причина не назвала задание');
  allow('Set-Content -Path docs/tasks/' + TASK_ID + '/report.md -Value x', 'A4 каталог задания', 'task-artifact');
  allow('Set-Content -Path ' + path.join(outside, 'x.txt') + ' -Value x', 'A5 вне корня', 'outside');
  allow('cat lib/app.js', 'A6 cat', 'none');
  allow('grep -n "x" lib/app.js', 'A6 grep', 'none');
  allow("node -e \"fs.readFileSync('lib/app.js')\"", 'A6 readFileSync', 'none');

  // Граница §5: git add — индекс; штатная обёртка коммита; chmod продукта — deny.
  allow('git add lib/app.js', 'граница: git add', 'none');
  assert.equal(decide('sh tools/commit.sh -m x', root).kind, 'allow', 'обёртка commit.sh отклонена');
  assert.equal(decide('pwsh -File tools/commit.ps1 -Message x', root).kind, 'allow', 'обёртка commit.ps1 отклонена');
  assertDenied(decide('chmod +x lib/app.js', root), 'lib/app.js', 'product', 'граница: chmod продукта');
  assertDenied(decide('touch lib/new.js', root), 'lib/new.js', 'product', 'граница: touch продукта');
  assertDenied(decide('mkdir -p lib/new', root), 'lib/new', 'product', 'граница: mkdir продукта');
});

/* ------------------------------------------------------------------ */
/* 4. Краевые случаи                                                   */
/* ------------------------------------------------------------------ */

await test('0465: две операции в одной команде — запрещённая решает, разрешённая не прячет', async () => {
  const root = project();
  const decision = decide('Set-Content -Path docs/note.md -Value y; Set-Content -Path lib/app.js -Value x', root);
  assertDenied(decision, 'lib/app.js', 'product', 'две операции');
  assert.ok(String(decision.reason).includes('Set-Content'), 'причина не называет команду');
  const reversed = decide('Set-Content -Path lib/app.js -Value x; Set-Content -Path docs/note.md -Value y', root);
  assertDenied(reversed, 'lib/app.js', 'product', 'две операции в обратном порядке');
});

await test('0465: нечитаемый скрипт — deny, не allow; нечитаемый патч — deny по умолчанию', async () => {
  const root = project();
  const outside = outsideDir();
  const missingScript = path.join(outside, 'missing-' + process.pid + '.mjs');
  const scriptDecision = decide('node ' + missingScript, root);
  assert.equal(scriptDecision.kind, 'deny', 'нечитаемый скрипт разрешён');
  assert.equal(scriptDecision.pathClass, 'unknown');
  assert.ok(String(scriptDecision.reason).includes('не читается'), 'причина не называет нечитаемый скрипт');

  const patchDecision = decide('git apply ' + path.join(outside, 'missing.diff'), root);
  assert.equal(patchDecision.kind, 'deny', 'нечитаемый патч разрешён');
  assert.equal(patchDecision.pathClass, 'unknown');
  assert.ok(String(patchDecision.reason).includes('патч'), 'причина не называет патч');

  const stashDecision = decide('git stash pop', root);
  assert.equal(stashDecision.kind, 'deny', 'неразобранный стеш разрешён');
  assert.equal(stashDecision.pathClass, 'unknown');
});

await test('0465: неразобранная конструкция — deny с дословным фрагментом, а не пропуск', async () => {
  const root = project();
  const decision = decide('echo x > "$TARGET"', root);
  assert.equal(decision.kind, 'deny', 'подстановка в цели редиректа пропущена');
  assert.equal(decision.pathClass, 'unknown');
  assert.ok(String(decision.fragment).includes('echo x'), 'фрагмент не назван');
  const nested = decide("bash -c 'echo x > \\\"$TARGET\\\"'", root);
  assert.equal(nested.kind, 'deny', 'вложенная оболочка с подстановкой пропущена');
});

await test('0465: ошибка политики не превращается в allow молча', async () => {
  const root = project();
  fs.writeFileSync(path.join(root, 'docs', 'subagent-workflow', 'workflow.config.json'),
    JSON.stringify({ version: 1, enforcement: { writePolicy: 'banana', processPolicy: 'fail' } }, null, 2) + '\n');
  const state = readWritePolicy(root);
  assert.equal(state.mode, 'fail', 'неверный режим не стал fail');
  assert.ok(state.error, 'ошибка конфига не названа');
  const decision = probe(['--command', 'Set-Content -Path lib/app.js -Value x', '--path', 'lib/app.js', '--root', root, '--json']);
  assert.equal(decision.kind, 'deny', 'ошибка конфига превратилась в allow');
  assert.equal(decision.pathClass, 'product');
});

/* ------------------------------------------------------------------ */
/* 5. Подключение к pre-execute: режимы и журнал                        */
/* ------------------------------------------------------------------ */

await test('0465: handlePreExecute — fail отклоняет до next и пишет журнал', async () => {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  const store = tempDir('pg-0465-store-');
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    resetStructurePolicyState();
    const root = project({ writePolicy: 'fail' });
    const runtime = createGraphRuntime({ roots: [root], structureDir: 'structure' });
    let called = 0;
    const decision = await handlePreExecute({
      exec: { name: 'pwsh', arguments: { command: 'Set-Content -Path ' + path.join(root, 'lib', 'app.js') + ' -Value x' } },
      next: async () => { called += 1; return { kind: 'allow' }; },
      runtime,
      root,
    });
    assert.equal(called, 0, 'downstream вызван при fail');
    assert.equal(decision.kind, 'deny', 'fail не отклонил запись оболочки');
    assert.match(String(decision.reason), /lib\/app\.js/u, 'причина не называет путь');
    assert.match(String(decision.reason), /product/u, 'причина не называет класс');
    const events = readAlternatives({ root });
    assert.equal(events.length, 1, 'решение не записано в журнал');
    assert.equal(events[0].denied, true);
    assert.equal(events[0].mode, 'fail');
    assert.equal(events[0].tool, 'pwsh');
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
});

await test('0465: handlePreExecute — warn пропускает с записью, off молчит; structure deny всегда', async () => {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  const store = tempDir('pg-0465-store-');
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    resetStructurePolicyState();
    const warnRoot = project({ writePolicy: 'warn' });
    const warnRuntime = createGraphRuntime({ roots: [warnRoot], structureDir: 'structure' });
    let warnCalled = 0;
    const warn = await handlePreExecute({
      exec: { name: 'shell', arguments: { command: 'Set-Content -Path ' + path.join(warnRoot, 'lib', 'app.js') + ' -Value x' } },
      next: async () => { warnCalled += 1; return { kind: 'allow' }; },
      runtime: warnRuntime,
      root: warnRoot,
    });
    assert.equal(warnCalled, 1, 'warn заблокировал вызов');
    assert.equal(warn.kind, 'allow');
    const warnEvents = readAlternatives({ root: warnRoot });
    assert.equal(warnEvents.length, 1, 'warn не записал решение');
    assert.equal(warnEvents[0].denied, false);

    resetStructurePolicyState();
    // Свой каталог хранилища на второй корень: override стора не делится по root.
    process.env.DSH_PROJECT_GRAPH_STORE = tempDir('pg-0465-store-off-');
    const offRoot = project({ writePolicy: 'off' });
    const offRuntime = createGraphRuntime({ roots: [offRoot], structureDir: 'structure' });
    let offCalled = 0;
    const off = await handlePreExecute({
      exec: { name: 'bash', arguments: { command: 'Set-Content -Path ' + path.join(offRoot, 'lib', 'app.js') + ' -Value x' } },
      next: async () => { offCalled += 1; return { kind: 'allow' }; },
      runtime: offRuntime,
      root: offRoot,
    });
    assert.equal(offCalled, 1, 'off заблокировал запись');
    assert.equal(off.kind, 'allow');
    assert.deepEqual(readAlternatives({ root: offRoot }), [], 'off записал решение в журнал');

    let structureCalled = 0;
    const structure = await handlePreExecute({
      exec: { name: 'pwsh', arguments: { command: 'Set-Content -Path ' + path.join(offRoot, 'structure', 'graph.json') + ' -Value x' } },
      next: async () => { structureCalled += 1; return { kind: 'allow' }; },
      runtime: offRuntime,
      root: offRoot,
    });
    assert.equal(structureCalled, 0, 'structure/** записана при off');
    assert.equal(structure.kind, 'deny', 'structure/** не отклонена при off');
    assert.match(String(structure.reason), /structure/u);
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
});

await test('0465: process-гейт цел — коммит по-прежнему отклоняется до записи', async () => {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  const store = tempDir('pg-0465-store-');
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    resetStructurePolicyState();
    const root = project({ writePolicy: 'fail', processPolicy: 'fail' });
    const runtime = createGraphRuntime({ roots: [root], structureDir: 'structure' });
    let called = 0;
    const decision = await handlePreExecute({
      exec: { name: 'bash', arguments: { command: 'git commit --no-verify -m x' } },
      next: async () => { called += 1; return { kind: 'allow' }; },
      runtime,
      root,
    });
    assert.equal(called, 0, 'коммит прошёл');
    assert.equal(decision.kind, 'deny');
    assert.match(String(decision.reason), /tools\/commit/u);
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
});

/* ------------------------------------------------------------------ */
/* 6. Пробник: формат ответа и человекочитаемая строка                  */
/* ------------------------------------------------------------------ */

await test('0465: policy-probe — ровно пять полей в JSON и человекочитаемая строка', async () => {
  const root = project();
  const json = probe(['--command', 'Set-Content -Path lib/app.js -Value x', '--path', 'lib/app.js', '--root', root, '--json']);
  assert.deepEqual(Object.keys(json).sort(), ['fragment', 'kind', 'pathClass', 'reason', 'task'],
    'формат ответа пробника изменился');
  assert.equal(json.kind, 'deny');
  assert.equal(json.pathClass, 'product');
  assert.equal(json.task, null);

  const human = execFileSync(process.execPath, [PROBE, '--command', 'Set-Content -Path lib/app.js -Value x', '--root', root],
    { encoding: 'utf8' }).trim();
  assert.match(human, /^DENY \[product\]/u, 'человекочитаемая строка не назвала решение и класс: ' + human);

  const allowed = probe(['--command', 'Set-Content -Path lib/probe.js -Value x', '--root', root, '--json']);
  assert.equal(allowed.kind, 'allow');
  assert.equal(allowed.pathClass, 'allowed');
  assert.equal(allowed.task, TASK_ID, 'пробник не назвал задание');
});

/* ------------------------------------------------------------------ */
/* 7. 0466: обходы ревью — обёртка, неизвестная программа, git, argv  */
/* ------------------------------------------------------------------ */

/** Отказ с названной причиной: путь (если известен) и фрагмент команды. */
function assertReviewDeny(decision, needle, pathClass, label) {
  assert.equal(decision.kind, 'deny', label + ': ожидался deny, получено ' + JSON.stringify(decision));
  if (pathClass) assert.equal(decision.pathClass, pathClass, label + ': класс ' + decision.pathClass + ' вместо ' + pathClass);
  assert.ok(String(decision.reason).includes(needle), label + ': причина не называет «' + needle + '»: ' + decision.reason);
  assert.match(String(decision.reason), /класс (?:product|structure|task-artifact|unknown)/u,
    label + ': причина не называет класс пути');
}

await test('0466 R1: обёртка коммита разрешает только свой сегмент, а не всю строку', async () => {
  const root = project();
  assertReviewDeny(decide('Set-Content -Path lib/app.js -Value x; sh tools/commit.sh', root),
    'lib/app.js', 'product', 'R1 запись + обёртка');
  assertReviewDeny(decide('sh tools/commit.sh; Set-Content -Path lib/app.js -Value x', root),
    'lib/app.js', 'product', 'R1 обёртка + запись');
  const wrapper = decide('sh tools/commit.sh -m x', root);
  assert.equal(wrapper.kind, 'allow', 'R1 обёртка без записи отклонена');
  assertReviewDeny(decide("perl -e 'open(F,\">lib/app.js\")'", root), 'perl', 'product', 'R2 perl inline');
  assertReviewDeny(decide("sed -n 'w lib/app.js' /tmp/in.txt", root), 'sed', 'product', 'R2 sed w inline');
  const wrapperWithDocs = decide('sh tools/commit.sh -m x > docs/note.log', root);
  assert.equal(wrapperWithDocs.kind, 'allow', 'R1 обёртка с записью в docs отклонена');
  assertReviewDeny(decide('sh tools/commit.sh -m x > lib/app.log', root), 'lib/app.log', 'product',
    'R1 обёртка с редиректом в продукт');
});

await test('0466 R2: неизвестная программа с продуктовым путём — «не разобрано», не allow', async () => {
  const root = project();
  const outside = outsideDir();
  const cases = [
    { command: "python3 -c \"open('lib/app.js','w').write('x')\"", needle: 'python3', cls: 'product' },
    { command: 'sudo cp /tmp/s.txt lib/app.js', needle: 'lib/app.js', cls: 'product' },
    { command: 'echo x | sudo tee lib/app.js', needle: 'lib/app.js', cls: 'product' },
    { command: "find lib -name '*.js' -exec sed -i 's/a/b/' {} \\;", needle: 'find', cls: 'product' },
    { command: 'unzip /tmp/p.zip -d lib', needle: 'unzip', cls: 'product' },
    { command: 'patch lib/app.js < /tmp/p.diff', needle: 'patch', cls: 'product' },
    { command: 'gcc -o lib/app.js /tmp/x.c', needle: 'gcc', cls: 'product' },
    { command: 'gcc -o lib\\app.js /tmp/x.c', needle: 'gcc', cls: 'product' },
    { command: 'cmd /c copy /tmp/s.txt lib\\app.js', needle: 'copy', cls: 'product' },
    { command: "awk '{print > \"lib/app.js\"}' /tmp/x", needle: 'awk', cls: 'product' },
    { command: "env FOO=1 node -e \"fs.writeFileSync('lib/app.js','x')\"", needle: 'lib/app.js', cls: 'product' },
    { command: "exec node -e \"fs.writeFileSync('lib/app.js','x')\"", needle: 'lib/app.js', cls: 'product' },
    { command: "FOO=1 node -e \"fs.writeFileSync('lib/app.js','x')\"", needle: 'lib/app.js', cls: 'product' },
  ];
  for (const item of cases) {
    assertReviewDeny(decide(item.command, root), item.needle, item.cls, 'R2 ' + item.command.slice(0, 30));
  }
  assertReviewDeny(decide('python3 -c "open(\'' + path.join(root, 'lib', 'app.js') + '\',\'w\')"', root),
    'python3', 'product', 'R2 абсолютный путь в python');
  assertReviewDeny(decide("node -e \"execSync('cp /tmp/s lib/app.js')\"", root, 'lib/app.js'),
    'lib/app.js', 'product', 'R2 exec внутри node');
  for (const command of ['cat lib/app.js', 'ls -la lib', 'grep -n x lib/app.js', 'python3 ' + path.join(outside, 'read.py')]) {
    assert.equal(decide(command, root).kind, 'allow', 'R2 безопасная команда отклонена: ' + command);
  }
});

await test('0466 R3: база путей git (-C/--work-tree) и switch/checkout-index', async () => {
  const root = project();
  assertReviewDeny(decide('git -C lib checkout -- app.js', root, 'lib/app.js'), 'lib/app.js', 'product', 'R3 -C');
  assertReviewDeny(decide('git --work-tree=lib checkout -- app.js', root, 'lib/app.js'), 'lib/app.js', 'product', 'R3 --work-tree');
  assertReviewDeny(decide('git switch feature', root, 'lib/app.js'), 'lib/app.js', 'product', 'R3 switch');
  assertReviewDeny(decide('git checkout-index -f -a', root, 'lib/app.js'), 'lib/app.js', 'product', 'R3 checkout-index');
  assert.equal(decide('git -C lib status', root).kind, 'allow', 'R3 чтение git из -C отклонено');
  assertReviewDeny(decide('git restore --staged --worktree lib/app.js', root), 'lib/app.js', 'product',
    'R3 restore со --worktree');
  assert.equal(decide('git restore --staged lib/app.js', root).kind, 'allow', 'R3 restore --staged (только индекс) отклонён');
  assert.equal(decide('git --work-tree=lib status', root).kind, 'allow', 'R3 чтение git из --work-tree отклонено');
});

await test('0466 R4: динамический путь из argv сводится к фактическим аргументам', async () => {
  const root = project();
  const argvWriter = writeScript(path.join(root, 'docs'), 'argvw.mjs',
    "import fs from 'node:fs';\nfs.writeFileSync(process.argv[2], 'x');\n");
  const envWriter = writeScript(path.join(root, 'docs'), 'envw.mjs',
    "import fs from 'node:fs';\nfs.writeFileSync(process.env.WRITE_TARGET, 'x');\n");
  assertReviewDeny(decide('node ' + argvWriter + ' lib/app.js', root), 'lib/app.js', 'product', 'R4 argv=product');
  const outside = outsideDir();
  assert.equal(decide('node ' + argvWriter + ' ' + path.join(outside, 'x.txt'), root).kind, 'allow',
    'R4 argv=/tmp отклонён');
  const envDecision = decide('node ' + envWriter, root);
  assert.equal(envDecision.kind, 'deny', 'R4 путь из окружения разрешён');
  assert.equal(envDecision.pathClass, 'unknown');
  assert.match(String(envDecision.reason), /окружения/u, 'R4 причина не называет источник пути');
});

await test('0466 R5: псевдоним writeFileSync, fs.open с флагом записи, heredoc node', async () => {
  const root = project();
  assertReviewDeny(decide("node -e \"const w=require('fs').writeFileSync; w('lib/app.js','x')\"", root),
    'lib/app.js', 'product', 'R5 псевдоним');
  assertReviewDeny(decide("node -e \"fs.open('lib/app.js','w')\"", root), 'lib/app.js', 'product', 'R5 fs.open');
  const heredoc = 'node - <<EOF\nimport fs from "node:fs";\nfs.writeFileSync("lib/app.js", "x");\nEOF';
  assertReviewDeny(decide(heredoc, root), 'lib/app.js', 'product', 'R5 heredoc');
  const shellHeredoc = 'bash <<EOF\nSet-Content -Path lib/app.js -Value x\nEOF';
  assertReviewDeny(decide(shellHeredoc, root), 'lib/app.js', 'product', 'R5 heredoc оболочки');
  const pythonHeredoc = 'python3 <<EOF\nopen("lib/app.js", "w")\nEOF';
  assertReviewDeny(decide(pythonHeredoc, root), 'python3', 'product', 'R5 heredoc неизвестной программы');
  assertReviewDeny(decide("node --eval=\"fs.writeFileSync('lib/app.js','x')\"", root),
    'lib/app.js', 'product', 'R5 node --eval=');
  const outside = outsideDir();
  assert.equal(decide("node -e \"const w=require('fs').writeFileSync; w('" + path.join(outside, 'x') + "','x')\"", root).kind,
    'allow', 'R5 псевдоним в /tmp отклонён');
});

/* ------------------------------------------------------------------ */
/* 8. 0466 rework: fail-closed и обходы N1–N6                          */
/* ------------------------------------------------------------------ */

await test('0466 N1+N3+N4: git rm/mv, spawn с массивом, eval/Function/вычисляемый доступ', async () => {
  const root = project();
  assertReviewDeny(decide('git rm lib/app.js', root), 'lib/app.js', 'product', 'N1 git rm');
  assertReviewDeny(decide('git mv lib/app.js lib/z.js', root), 'lib/app.js', 'product', 'N1 git mv');
  assert.equal(decide('git rm --cached lib/app.js', root).kind, 'allow', 'N1 git rm --cached (только индекс) отклонён');
  assertReviewDeny(decide("node -e \"require('child_process').spawn('sh',['-c','echo x > lib/app.js'])\"", root),
    'lib/app.js', 'product', 'N3 spawn с массивом');
  assertReviewDeny(decide("node -e \"eval(require('fs').writeFileSync('lib/app.js','x'))\"", root),
    'lib/app.js', 'product', 'N4 eval');
  assertReviewDeny(decide("node -e \"Function('require(\\'fs\\').writeFileSync(\\'lib/app.js\\',\\'x\\')')()\"", root),
    'lib/app.js', 'product', 'N4 Function');
  assertReviewDeny(decide("node -e \"require('fs')['write'+'FileSync']('lib/app.js','x')\"", root),
    'lib/app.js', 'product', 'N4 вычисляемый доступ');
});

await test('0466 N2+N6: вложенный heredoc и обратная кавычка как граница пути', async () => {
  const root = project();
  const nested = 'bash -c "cat <<OUTER > /tmp/outer.txt\n$(cat <<INNER > lib/app.js\nx\nINNER)\nOUTER"';
  assertReviewDeny(decide(nested, root), 'lib/app.js', 'product', 'N2 вложенный heredoc');
  assertReviewDeny(decide('python3 -c "os.chmod(`lib/app.js`,0o777)"', root),
    'lib/app.js', 'product', 'N6 обратная кавычка');
  const shellNested = "bash -c 'sh -c \"Set-Content -Path lib/app.js -Value x\"'";
  assertReviewDeny(decide(shellNested, root), 'lib/app.js', 'product', 'N2 вложенная оболочка');
  let deep = 'Set-Content -Path lib/app.js -Value x';
  for (let level = 0; level < 5; level += 1) deep = 'bash -c ' + JSON.stringify(deep);
  assert.equal(decide(deep, root).kind, 'deny', 'N2 оболочка глубже лимита разрешена');
});

await test('0466 N5: trusted-скрипт — argv.slice, деструктуризация env, иная динамика', async () => {
  const root = project();
  const sliceWriter = writeScript(path.join(root, 'docs'), 'slicew.mjs',
    "import fs from 'node:fs';\nfs.writeFileSync(process.argv.slice(2)[0], 'x');\n");
  assertReviewDeny(decide('node ' + sliceWriter + ' lib/app.js', root), 'lib/app.js', 'product', 'N5 argv.slice');
  const envWriter = writeScript(path.join(root, 'docs'), 'envw2.mjs',
    "import fs from 'node:fs';\nconst { P } = process.env;\nfs.writeFileSync(P, 'x');\n");
  const envDecision = decide('node ' + envWriter, root);
  assert.equal(envDecision.kind, 'deny', 'N5 деструктуризация env разрешена');
  assert.match(String(envDecision.reason), /окружения/u, 'N5 причина не называет окружение');
  const computedWriter = writeScript(path.join(root, 'docs'), 'computedw.mjs',
    "import fs from 'node:fs';\nconst name = 'lib/' + process.pid + '.js';\nfs.writeFileSync(name, 'x');\n");
  const computed = decide('node ' + computedWriter, root);
  assert.equal(computed.kind, 'deny', 'N5 вычисленный путь разрешён');
  assert.match(String(computed.reason), /динамический путь/u, 'N5 причина не называет динамику');
});

await test('0466 rework: fail-closed — неизвестная конструкция с продуктовым путём', async () => {
  const root = project();
  assertReviewDeny(decide('docker run -v /tmp:/x image sh -c "echo x > lib/app.js"', root),
    'lib/app.js', 'product', 'fail-closed docker');
  assertReviewDeny(decide('ssh host "cat > lib/app.js"', root), 'lib/app.js', 'product', 'fail-closed ssh');
  assertReviewDeny(decide('xargs -I{} cp {} lib/app.js', root), 'lib/app.js', 'product', 'fail-closed xargs');
  const engineering = writeScript(path.join(root, 'tools'), 'readonly.mjs', "console.log('ok');\n");
  assert.equal(decide('node ' + engineering + ' lib/app.js', root).kind, 'allow',
    'fail-closed: in-root скрипт чтения с продуктовым аргументом отклонён');
  const engine = writeScript(path.join(root, 'docs', 'subagent-workflow', 'scripts'), 'task-verify.mjs',
    "console.log('verify');\n");
  assert.equal(decide('node ' + engine + ' lib/app.js', root).kind, 'allow',
    'fail-closed: скрипт движка с продуктовым аргументом отклонён');
});

/* ------------------------------------------------------------------ */
/* 9. 0466/4: T1 — склейка строк и T2 — комментарии в скрипте          */
/* ------------------------------------------------------------------ */

await test('0466 T1: склейка строковых литералов в интерпретаторах — deny', async () => {
  const root = project();
  const vectors = [
    { command: "python3 -c \"open('li'+'b/app.js','w')\"", label: 'python +' },
    { command: "perl -e 'open(F,\">li\".\"b/app.js\")'", label: 'perl .' },
    { command: "ruby -e \"File.write('li'+'b/app.js','x')\"", label: 'ruby +' },
    { command: "awk 'BEGIN{print \"x\" > (\"li\" \"b/app.js\")}'", label: 'awk space' },
    { command: "python3 -c \"open('lib/'+'app.js','w')\"", label: 'python split dir' },
    { command: "python3 -c \"p='lib/app.js'; open(p,'w')\"", label: 'python переменная-литерал' },
    { command: "python3 -c \"open('li' + suffix, 'w')\"", label: 'неразобранная склейка' },
  ];
  for (const item of vectors) {
    const decision = decide(item.command, root);
    assert.equal(decision.kind, 'deny', 'T1 ' + item.label + ': ожидался deny, получено ' + JSON.stringify(decision));
    assert.match(String(decision.reason), /класс (?:product|unknown)/u, 'T1 ' + item.label + ': класс не назван');
  }
  assert.equal(decide("python3 -c \"print('hello')\"", root).kind, 'allow', 'T1: чтение без склейки отклонено');
});

await test('0466 T2: bash на не-shell файле не даёт ложный deny, комментарий не цитируется', async () => {
  const root = project();
  writeScript(path.join(root, 'tools'), 'x.mjs', '// lib/app.js — комментарий\nconsole.log("ok");\n');
  writeScript(path.join(root, 'tools'), 'y.sh', '# lib/app.js — комментарий\nSet-Content -Path lib/app.js -Value x\n');
  assert.equal(decide('bash tools/x.mjs', root).kind, 'allow', 'T2: false deny на bash tools/x.mjs');
  const deny = decide('bash tools/y.sh', root);
  assert.equal(deny.kind, 'deny', 'T2: запись из shell-скрипта пропущена');
  assert.equal(deny.pathClass, 'product');
  assert.ok(String(deny.reason).includes('lib/app.js'), 'T2: путь не назван');
  assert.equal(String(deny.reason).includes('комментарий'), false, 'T2: в причину попал комментарий скрипта');
  assert.equal(String(deny.reason).includes('# lib/app.js'), false, 'T2: комментарий процитирован как команда');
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
