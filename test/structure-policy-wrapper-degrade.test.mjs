/**
 * 0449: деградация гейта процесса, когда обёртки коммита нет ни в проекте, ни в
 * движке.
 *
 * Правило заказчика: политика, которая запрещает работу и не называет причину,
 * хуже выключенной. Набор доказывает на временных каталогах:
 *   1. обёртки нет ни там, ни там → вызов проходит, в решении причина и
 *      `degraded: "wrapper-missing"`, в журнале запись;
 *   2. обёртка в корне проекта → прежний отказ (fail);
 *   3. обёртка только в каталоге движка → тоже отказ (факт наличия важнее);
 *   4. файл появился между вызовами → снова fail и `restored: "wrapper-found"`;
 *   5. `warn` и `off` не затронуты.
 *
 * Движок — развёрнутая копия в проекте (`docs/subagent-workflow` с VERSION и
 * workflow.config.json); других каталогов политика не ищет.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { handlePreExecute, readAlternatives, resetStructurePolicyState } from '../lib/structure-policy.js';
import { createGraphRuntime } from '../lib/api.js';

const GRAPH = {
  version: 1,
  nodes: [
    { id: 'worker', role: 'исполнитель', provider: 'opencode', model: 'deepseek-v4.1-flash' },
    { id: 'judge', role: 'приёмщик', provider: 'opencode', model: 'glm-5.3-flash' },
  ],
  edges: [{ from: 'worker', to: 'judge', kind: 'review' }],
};

/** Свой каталог хранилища на тест: журналы разных тестов не склеиваются. */
async function withStore(body) {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-wrapper-store-'));
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    return await body(store);
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
}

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

/** Проект во временном каталоге: структура объявлена. */
function project() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-wrapper-root-'));
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify(GRAPH, null, 2) + '\n');
  return root;
}

/** Развёрнутая копия движка проекта: VERSION + общий блок движка с режимом. */
function deployEngine(root, mode = 'fail') {
  const engine = path.join(root, 'docs', 'subagent-workflow');
  fs.mkdirSync(engine, { recursive: true });
  fs.writeFileSync(path.join(engine, 'workflow.config.json'),
    JSON.stringify({ version: 1, enforcement: { structurePolicy: 'warn', processPolicy: mode } }, null, 2) + '\n');
  fs.writeFileSync(path.join(engine, 'VERSION'), '2.8.8\n');
  return engine;
}

/** Файл-обёртка в каталоге; родительские каталоги создаются. */
function wrapper(dir) {
  const file = path.join(dir, 'tools', 'commit.ps1');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '# обёртка коммита\n');
  return file;
}

/** Вызов оболочки в форме tools/pre-execute. */
function shellExec(name, command) {
  return { name, arguments: { command } };
}

const ALLOW = async () => ({ kind: 'allow' });

/** Один прогон гейта: счётчик downstream и решение. */
async function call(root, command) {
  const runtime = createGraphRuntime({ roots: [root] });
  let called = 0;
  const decision = await handlePreExecute({
    exec: shellExec('pwsh', command),
    next: async () => { called += 1; return { kind: 'allow' }; },
    runtime,
    root,
  });
  return { decision, called };
}

await test('0449: обёртки нет ни в проекте, ни в движке — allow с причиной, degraded и записью в журнале', async () => {
  await withStore(async () => {
    resetStructurePolicyState();
    const root = project();
    const engine = deployEngine(root, 'fail');
    const slash = (value) => String(value).replace(/\\/gu, '/');
    const run = await call(root, 'git commit -m "feat: без обёртки"');
    assert.equal(run.called, 1, 'вызов не отклонён: деградация — эквивалент warn');
    assert.notEqual(run.decision.kind, 'deny', 'деградация не отказ');
    assert.equal(run.decision.degraded, 'wrapper-missing', 'решение называет деградацию');
    assert.match(run.decision.reason, /политика включена, инструмент не найден/u, 'причина называет политику');
    assert.ok(run.decision.reason.includes(slash(path.join(engine, 'tools', 'commit.ps1'))),
      'причина называет путь движка: ' + run.decision.reason);
    assert.ok(run.decision.reason.includes(slash(path.join(root, 'tools', 'commit.ps1'))),
      'причина называет путь проекта');
    assert.match(run.decision.reason, /коммит разрешён в режиме warn до появления файла/u, 'причина называет режим');
    assert.equal(run.decision.reason.includes('\n'), false, 'reason — одна строка');
    const contexts = run.decision.additionalContexts;
    assert.equal(Array.isArray(contexts) && contexts.length, 1, 'причина доходит до модели контекстом');
    const rows = readAlternatives({ root });
    assert.equal(rows.length, 1, 'решение записано один раз');
    assert.equal(rows[0].degraded, 'wrapper-missing', 'в журнале признак деградации');
    assert.equal(rows[0].denied, false, 'вызов не отклонён');
    assert.equal(rows[0].mode, 'fail', 'режим политики прежний');
    assert.equal(rows[0].tool, 'pwsh');
    assert.equal(rows[0].detail, run.decision.reason, 'журнал называет ту же причину');
    assert.equal(rows[0].restored, undefined, 'возврата ещё не было');
  });
});

await test('0449: обёртка в корне проекта — прежний отказ fail, причина прежняя, журнал denied', async () => {
  await withStore(async () => {
    resetStructurePolicyState();
    const root = project();
    deployEngine(root, 'fail');
    wrapper(root);
    const run = await call(root, 'git commit -m "feat: обёртка в корне"');
    assert.equal(run.called, 0, 'отказ до исполнения');
    assert.equal(run.decision.kind, 'deny');
    assert.match(run.decision.reason, /структура запрещает прямой git commit/u);
    assert.match(run.decision.reason, /tools\/commit\.ps1/u);
    assert.match(run.decision.reason, /task-guard/u);
    const rows = readAlternatives({ root });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].denied, true);
    assert.equal(rows[0].mode, 'fail');
    assert.equal(rows[0].degraded, undefined, 'отказ не деградация');
    assert.equal(rows[0].restored, undefined, 'возврата не было');
    assert.match(rows[0].detail, /git commit/u);
  });
});

await test('0449: обёртка только в каталоге движка — тоже fail, приоритет не важен', async () => {
  await withStore(async () => {
    resetStructurePolicyState();
    const root = project();
    const engine = deployEngine(root, 'fail');
    wrapper(engine);
    const run = await call(root, 'git commit -m "feat: обёртка движка"');
    assert.equal(run.called, 0, 'наличие файла в движке снимает деградацию');
    assert.equal(run.decision.kind, 'deny');
    assert.match(run.decision.reason, /tools\/commit\.ps1/u);
    const rows = readAlternatives({ root });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].denied, true);
    assert.match(rows[0].detail, /git commit/u);
  });
});

await test('0449: файл появился между вызовами — снова fail и restored: wrapper-found', async () => {
  await withStore(async () => {
    resetStructurePolicyState();
    const root = project();
    deployEngine(root, 'fail');
    const first = await call(root, 'git commit -m "первый"');
    assert.equal(first.called, 1, 'до файла — пропуск');
    assert.equal(first.decision.degraded, 'wrapper-missing');
    wrapper(root);
    const second = await call(root, 'git commit -m "второй"');
    assert.equal(second.called, 0, 'после появления файла — прежний отказ');
    assert.equal(second.decision.kind, 'deny');
    const rows = readAlternatives({ root });
    assert.equal(rows.length, 2, 'оба решения в журнале');
    assert.equal(rows[0].restored, 'wrapper-found', 'новое решение возвращает строгий режим');
    assert.equal(rows[0].denied, true);
    assert.equal(rows[1].degraded, 'wrapper-missing', 'первое решение — деградация');
    assert.equal(rows[1].denied, false);
  });
});

await test('0449: processPolicy warn и off не затронуты деградацией', async () => {
  await withStore(async () => {
    resetStructurePolicyState();
    const warnRoot = project();
    deployEngine(warnRoot, 'warn');
    const warn = await call(warnRoot, 'git commit -m "warn"');
    assert.equal(warn.called, 1, 'warn пропускает');
    assert.notEqual(warn.decision.kind, 'deny');
    assert.equal(warn.decision.degraded, undefined, 'warn не деградация');
    const warnRows = readAlternatives({ root: warnRoot });
    assert.equal(warnRows.length, 1);
    assert.equal(warnRows[0].mode, 'warn');
    assert.equal(warnRows[0].denied, false);
    assert.equal(warnRows[0].degraded, undefined);

    const offRoot = project();
    deployEngine(offRoot, 'off');
    const before = readAlternatives({ root: offRoot }).length;
    const off = await call(offRoot, 'git commit -m "off"');
    assert.equal(off.called, 1, 'off пропускает');
    assert.notEqual(off.decision.kind, 'deny');
    assert.equal(off.decision.degraded, undefined, 'off не деградация');
    assert.equal(readAlternatives({ root: offRoot }).length, before, 'off молчит, как раньше');
  });
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL ' + failure.name + ': ' + (failure.error && failure.error.stack ? failure.error.stack : failure.error));
  }
  console.log('WRAPPER DEGRADE TEST FAILED: ' + passed + '/' + (passed + failures.length));
  process.exit(1);
}
console.log('WRAPPER DEGRADE TEST OK: ' + passed + '/' + passed + ' (5 случаев)');
