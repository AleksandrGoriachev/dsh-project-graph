/**
 * Задание 0380: причина отказа гейта записи называет класс первым токеном.
 *
 * Набор держит обещания контракта:
 *   1) четыре класса причины — `no-active-task`, `path-not-covered`,
 *      `role-capability` и прежний `unknown-session` — открывают строку токеном
 *      и несут рецепт: чего именно не хватает и что сделать;
 *   2) `path-not-covered` перечисляет путь, активное задание и его allowedPaths и
 *      называет ближайшее известное задание, чьи пути покрывают запрошенный
 *      (обычно принятое), либо честно говорит «покрывающего задания нет»;
 *   3) решения allow/deny не изменились: worker пишет внутри allowedPaths,
 *      приёмщик — нет, неизвестная сессия — нет, документы и `checks/**`
 *      свободны, `structure/**` — только владелец;
 *   4) причина — одна строка без абсолютных путей проекта.
 *
 * Временные каталоги свои на каждый тест: в ~/.dsh и в проект ничего не пишется.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  classDenyReason, handlePreExecute, roleDenyReason, resetStructurePolicyState,
  unknownSessionDenyReason, writeDecision,
} from '../lib/structure-policy.js';
import { createGraphRuntime } from '../lib/api.js';
import { noteRun } from '../lib/runs.js';

const WORKER = 'исполнитель';
const JUDGE = 'приёмщик';

const GRAPH = {
  version: 1,
  nodes: [
    { id: 'worker', role: WORKER },
    { id: 'judge', role: JUDGE },
  ],
  edges: [],
};

/** Структура без класса worker: ворота unknown-session там not-applicable. */
const GRAPH_NO_WORKER = {
  version: 1,
  nodes: [{ id: 'judge', role: JUDGE }],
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

/** Свой каталог хранилища на тест: журнал решений не идёт в ~/.dsh. */
async function withStore(body) {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  const store = tempDir('pg-0380-store-');
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    return await body(store);
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
}

/** Задание проекта: task.md с TASK-META и (по флагу) acceptance.json. */
function withTask(root, task) {
  const dir = path.join(root, 'docs', 'tasks', task.id);
  fs.mkdirSync(dir, { recursive: true });
  const meta = {
    id: task.id,
    version: 1,
    title: 'fixture 0380',
    executor: 'subagent:worker',
    acceptor: 'subagent:judge',
    allowedPaths: task.allowedPaths || [],
  };
  fs.writeFileSync(path.join(dir, 'task.md'),
    ['# fixture', '', '<!-- TASK-META', JSON.stringify(meta, null, 2), '-->', ''].join('\n'));
  if (task.acceptance === true) fs.writeFileSync(path.join(dir, 'acceptance.json'), '{"ok":true}\n');
  return dir;
}

/** Проект: структура, writePolicy=fail и задания (по умолчанию ни одного). */
function project({ writePolicy = 'fail', graph = GRAPH, tasks = [] } = {}) {
  const root = tempDir('pg-0380-root-');
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify(graph, null, 2) + '\n');
  fs.mkdirSync(path.join(root, 'docs', 'subagent-workflow'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'subagent-workflow', 'workflow.config.json'),
    JSON.stringify({ version: 1, enforcement: { writePolicy } }, null, 2) + '\n');
  for (const task of tasks) withTask(root, task);
  return root;
}

/** Рантайм с журналом прогонов в своём сторе (структура — каталог проекта). */
function runtimeFor(root, store) {
  return createGraphRuntime({ roots: [root], structureDir: 'structure', runsDir: path.join(store, 'runs') });
}

/** Связать сессию с узлом так же, как это делает project_graph_spawn. */
function bindSession(runtime, root, node, sessionId) {
  noteRun(runtime, { root, node, state: 'done', since: Date.now() - 60000, childId: sessionId });
  return sessionId;
}

/** Первый токен причины: до двоеточия. */
function firstToken(reason) {
  const match = /^([a-z][a-z-]*):\s/u.exec(String(reason || ''));
  return match ? match[1] : '';
}

/* ------------------------------------------------------------------ */
/* 1. no-active-task: задание нужно, прогон его не заменяет             */
/* ------------------------------------------------------------------ */

await test('0380: no-active-task — токен, «нет активного задания» и рецепт активации', async () => {
  await withStore(async (store) => {
    resetStructurePolicyState();
    const root = project();
    const runtime = runtimeFor(root, store);
    bindSession(runtime, root, 'worker', 'session-0380-worker');
    const decision = writeDecision({ root, runtime, sessionId: 'session-0380-worker', path: 'lib/a.js' });
    assert.equal(decision.allow, false, 'без задания продуктовый путь разрешён');
    assert.equal(decision.mode, 'fail');
    assert.equal(firstToken(decision.reason), 'no-active-task',
      'класс причины не первый токен: ' + decision.reason);
    assert.match(decision.reason, /нет активного задания/u);
    assert.match(decision.reason, /docs\/tasks\/<id>\/task\.md/u, 'рецепт не называет контракт задания');
    assert.match(decision.reason, /TASK-META/u);
    assert.match(decision.reason, /criteria\.lock/u, 'рецепт не называет замок критериев');
    assert.match(decision.reason, /acceptance\.json/u, 'рецепт не называет условие активности');
    assert.match(decision.reason, /runs/u, 'рецепт не говорит про запись прогона');
    assert.equal(decision.task, undefined, 'рецепт выдумал разрешающее задание');
    assert.equal(String(decision.reason).includes('\n'), false, 'причина не одна строка');
    assert.equal(String(decision.reason).includes(root), false, 'в причине абсолютный путь проекта');

    const denied = await handlePreExecute({
      exec: { name: 'write', arguments: { file_path: 'lib/a.js' }, agent: { id: 'session-0380-worker' } },
      next: async () => ({ kind: 'allow' }),
      runtime,
      root,
    });
    assert.equal(denied.kind, 'deny', 'отказ инструмента пропал');
    assert.equal(firstToken(denied.reason), 'no-active-task',
      'отказ инструмента потерял класс причины: ' + denied.reason);
    assert.match(denied.reason, /нет активного задания/u);
    assert.match(denied.reason, /enforcement\.writePolicy=fail/u);
  });
});

/* ------------------------------------------------------------------ */
/* 2. path-not-covered: путь, активное задание, allowedPaths, покрытие  */
/* ------------------------------------------------------------------ */

await test('0380: path-not-covered без покрытия — путь, активное задание и «покрывающего нет»', async () => {
  await withStore(async (store) => {
    resetStructurePolicyState();
    const root = project({ tasks: [{ id: '0001', allowedPaths: ['lib/a.js'] }] });
    const runtime = runtimeFor(root, store);
    bindSession(runtime, root, 'worker', 'session-0380-worker');
    const decision = writeDecision({
      root, runtime, sessionId: 'session-0380-worker', path: 'lib/b.js',
    });
    assert.equal(decision.allow, false, 'путь вне allowedPaths разрешён');
    assert.equal(decision.task, '0001', 'решение потеряло активное задание');
    assert.equal(firstToken(decision.reason), 'path-not-covered',
      'класс причины не первый токен: ' + decision.reason);
    assert.ok(decision.reason.includes('lib/b.js'), 'причина не называет путь: ' + decision.reason);
    assert.match(decision.reason, /0001/u, 'причина не называет активное задание');
    assert.ok(decision.reason.includes('lib/a.js'), 'причина не называет allowedPaths задания');
    assert.match(decision.reason, /allowedPaths/u);
    assert.match(decision.reason, /покрывающего задания нет/u, 'нет честного «покрывающего нет»');
    assert.equal(String(decision.reason).includes('\n'), false, 'причина не одна строка');

    const denied = await handlePreExecute({
      exec: { name: 'edit', arguments: { file_path: 'lib/b.js' }, agent: { id: 'session-0380-worker' } },
      next: async () => ({ kind: 'allow' }),
      runtime,
      root,
    });
    assert.equal(denied.kind, 'deny', 'отказ инструмента пропал');
    assert.equal(firstToken(denied.reason), 'path-not-covered', 'отказ потерял класс причины: ' + denied.reason);
  });
});

await test('0380: path-not-covered называет ближайшее покрывающее задание (принятое)', async () => {
  await withStore(async (store) => {
    resetStructurePolicyState();
    const root = project({
      tasks: [
        { id: '0001', allowedPaths: ['lib/a.js'] },
        { id: '0002', allowedPaths: ['lib/**'], acceptance: true },
      ],
    });
    const runtime = runtimeFor(root, store);
    bindSession(runtime, root, 'worker', 'session-0380-worker');
    const decision = writeDecision({
      root, runtime, sessionId: 'session-0380-worker', path: 'lib/deep/x.js',
    });
    assert.equal(decision.allow, false, 'путь, покрытый только принятым заданием, разрешён');
    assert.equal(decision.task, '0001', 'ближайшим активным заданием названо не то: ' + decision.task);
    assert.equal(firstToken(decision.reason), 'path-not-covered');
    assert.match(decision.reason, /0002/u, 'покрывающее задание не названо: ' + decision.reason);
    assert.ok(decision.reason.includes('lib/**'), 'allowedPaths покрывающего задания не названы');
    assert.match(decision.reason, /не активно/u, 'причина не говорит, что покрывающее задание не активно');
    assert.match(decision.reason, /acceptance\.json/u, 'причина не называет причину неактивности');
    assert.equal(decision.reason.includes('покрывающего задания нет'), false,
      'покрывающее задание есть, а причина говорит обратное: ' + decision.reason);
  });
});

/* ------------------------------------------------------------------ */
/* 3. role-capability: класс роли не имеет возможности пути             */
/* ------------------------------------------------------------------ */

await test('0380: role-capability — класс, возможность и класс, у которого она есть', async () => {
  await withStore(async (store) => {
    resetStructurePolicyState();
    const root = project({ tasks: [{ id: '0001', allowedPaths: ['lib/**'] }] });
    const runtime = runtimeFor(root, store);
    bindSession(runtime, root, 'judge', 'session-0380-judge');
    const decision = writeDecision({ root, runtime, sessionId: 'session-0380-judge', path: 'lib/x.js' });
    assert.equal(decision.allow, false, 'приёмщик написал продуктовый код');
    assert.equal(decision.classId, 'judge');
    assert.equal(decision.capability, 'writeProductCode');
    assert.equal(decision.task, '0001');
    assert.equal(firstToken(decision.reason), 'role-capability',
      'класс причины не первый токен: ' + decision.reason);
    assert.match(decision.reason, /не имеет возможности класса writeProductCode/u);
    assert.match(decision.reason, /Исполнитель \[worker\]/u, 'не назван класс, у которого возможность есть');
    assert.match(decision.reason, /код пишет исполнитель; приёмщик подписывает отчётом/u, 'потерян рецепт 0118');
    assert.equal(String(decision.reason).includes('\n'), false, 'причина не одна строка');

    const reason = classDenyReason('write', {
      path: 'lib/x.js',
      task: decision.task,
      role: decision.role,
      node: decision.node,
      classId: decision.classId,
      classTitle: decision.classTitle,
      capability: decision.capability,
    });
    assert.equal(firstToken(reason), 'role-capability', 'отказ инструмента потерял класс причины: ' + reason);
    assert.match(reason, /lib\/x\.js/u);
    assert.match(reason, /writeProductCode/u);
    assert.match(reason, /Исполнитель \[worker\]/u);

    const denied = await handlePreExecute({
      exec: { name: 'write', arguments: { file_path: 'lib/x.js' }, agent: { id: 'session-0380-judge' } },
      next: async () => ({ kind: 'allow' }),
      runtime,
      root,
    });
    assert.equal(denied.kind, 'deny', 'приёмщик дошёл до downstream');
    assert.equal(firstToken(denied.reason), 'role-capability',
      'отказ инструмента потерял класс причины: ' + denied.reason);
    assert.match(denied.reason, /lib\/x\.js/u, 'отказ не назвал путь');
    assert.match(denied.reason, /приёмщик/u);

    const role = roleDenyReason('write', { path: 'lib/x.js', role: 'координатор' });
    assert.equal(firstToken(role), 'role-capability', 'roleDenyReason потерял класс причины: ' + role);
    assert.match(role, /writePolicy=fail/u);
    assert.match(role, /код пишет исполнитель; приёмщик подписывает отчётом/u);
  });
});

/* ------------------------------------------------------------------ */
/* 4. unknown-session: прежний токен плюс чего именно не хватает       */
/* ------------------------------------------------------------------ */

await test('0380: unknown-session — прежний токен и названная запись прогона', async () => {
  await withStore(async (store) => {
    resetStructurePolicyState();
    const root = project({ tasks: [{ id: '0001', allowedPaths: ['lib/**'] }] });
    const runtime = runtimeFor(root, store);
    const decision = writeDecision({
      root, runtime, sessionId: 'session-0380-ghost', path: 'lib/x.js',
    });
    assert.equal(decision.allow, false, 'неизвестная сессия написала продуктовый код');
    assert.equal(decision.unknownSession, true);
    assert.equal(firstToken(decision.reason), 'unknown-session', 'прежний токен потерян: ' + decision.reason);
    assert.match(decision.reason, /runs/u, 'рецепт не называет журнал прогонов');
    assert.match(decision.reason, /childId == session-0380-ghost/u, 'не названо, какой записи прогона не хватает');
    assert.match(decision.reason, /не хватает/u);
    assert.match(decision.reason, /checks/u);
    assert.match(decision.reason, /structure/u);
    assert.equal(String(decision.reason).includes('\n'), false, 'причина не одна строка');

    const text = unknownSessionDenyReason('edit', {
      path: 'lib/x.js', task: '0001', session: 'session-0380-ghost',
    });
    assert.equal(firstToken(text), 'unknown-session', 'отказ инструмента потерял токен: ' + text);
    assert.match(text, /lib\/x\.js/u);
    assert.match(text, /session-0380-ghost/u);
    assert.match(text, /неизвестная сессия/u);
    assert.match(text, /worker/u);
    assert.match(text, /runs/u);
  });
});

/* ------------------------------------------------------------------ */
/* 5. Прежние токены и решения allow/deny не изменились                 */
/* ------------------------------------------------------------------ */

await test('0380: четыре класса — четыре первых токена; worker allow не тронут', async () => {
  await withStore(async (store) => {
    resetStructurePolicyState();
    const tokens = new Set();
    const noTask = project();
    tokens.add(firstToken(writeDecision({ root: noTask, path: 'lib/a.js' }).reason));

    const covered = project({ tasks: [{ id: '0001', allowedPaths: ['lib/a.js'] }] });
    const coveredRuntime = runtimeFor(covered, store);
    bindSession(coveredRuntime, covered, 'worker', 'session-0380-worker');
    const uncovered = writeDecision({
      root: covered, runtime: coveredRuntime, sessionId: 'session-0380-worker', path: 'lib/b.js',
    });
    tokens.add(firstToken(uncovered.reason));
    assert.equal(uncovered.allow, false);

    const known = project({ tasks: [{ id: '0001', allowedPaths: ['lib/**'] }] });
    const knownRuntime = runtimeFor(known, store);
    bindSession(knownRuntime, known, 'worker', 'session-0380-worker');
    bindSession(knownRuntime, known, 'judge', 'session-0380-judge');
    const worker = writeDecision({
      root: known, runtime: knownRuntime, sessionId: 'session-0380-worker', path: 'lib/x.js',
    });
    assert.equal(worker.allow, true, 'worker потерял запись в allowedPaths: ' + worker.reason);
    assert.equal(worker.task, '0001');
    assert.match(worker.reason, /входит в allowedPaths/u);
    const judge = writeDecision({
      root: known, runtime: knownRuntime, sessionId: 'session-0380-judge', path: 'lib/x.js',
    });
    assert.equal(judge.allow, false, 'приёмщик снова пишет код');
    tokens.add(firstToken(judge.reason));
    const ghost = writeDecision({
      root: known, runtime: knownRuntime, sessionId: 'session-0380-ghost', path: 'lib/x.js',
    });
    assert.equal(ghost.allow, false);
    tokens.add(firstToken(ghost.reason));

    assert.deepEqual([...tokens].sort(),
      ['no-active-task', 'path-not-covered', 'role-capability', 'unknown-session'],
      'классы причин не названы первыми токенами: ' + JSON.stringify([...tokens]));
  });
});

await test('0380: прежние allow — документы, checks/** и not-applicable без worker', async () => {
  await withStore(async (store) => {
    resetStructurePolicyState();
    const root = project({ tasks: [{ id: '0001', allowedPaths: ['lib/**'] }] });
    const runtime = runtimeFor(root, store);
    bindSession(runtime, root, 'worker', 'session-0380-worker');
    const docs = writeDecision({ root, runtime, sessionId: 'session-0380-ghost', path: 'docs/note.md' });
    assert.equal(docs.allow, true, 'документ отклонён: ' + docs.reason);
    assert.match(docs.reason, /вне гейта записи/u);
    const checks = writeDecision({ root, runtime, sessionId: 'session-0380-ghost', path: 'checks/x.mjs' });
    assert.equal(checks.allow, true, 'проверка отклонена: ' + checks.reason);
    const structure = writeDecision({ root, runtime, sessionId: 'session-0380-worker', path: 'structure/graph.json' });
    assert.equal(structure.allow, false, 'structure/** разрешён');
    assert.equal(structure.structureOwnerOnly, true);
    assert.match(structure.reason, /structure-owner-only/u);

    const noWorkerRoot = project({ graph: GRAPH_NO_WORKER, tasks: [{ id: '0001', allowedPaths: ['lib/**'] }] });
    const noWorkerRuntime = runtimeFor(noWorkerRoot, store);
    const allowed = writeDecision({
      root: noWorkerRoot, runtime: noWorkerRuntime, sessionId: 'session-0380-ghost', path: 'lib/x.js',
    });
    assert.equal(allowed.allow, true, 'not-applicable без worker потерян: ' + allowed.reason);
    assert.equal(allowed.notApplicable, true);
    assert.match(allowed.reason, /not-applicable/u);
    assert.match(allowed.reason, /worker/u);
  });
});

/* ------------------------------------------------------------------ */

if (failures.length > 0) {
  for (const failure of failures) {
    const detail = failure.error && failure.error.stack ? failure.error.stack : String(failure.error);
    console.error('FAIL: ' + failure.name + '\n' + detail);
  }
  console.error('WRITE GATE REASONS TEST FAILED: ' + failures.length + ' из ' + (passed + failures.length));
  process.exit(1);
}
console.log('WRITE GATE REASONS TEST OK: ' + passed + '/' + passed);
