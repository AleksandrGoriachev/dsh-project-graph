/**
 * Задание 0436: политика структуры судит КОРЕНЬ АКТА, а не корень загрузки.
 *
 * Прежний дефект: `registerStructurePolicy` фиксировал корень один раз при
 * загрузке плагина. В мультикорневом хосте (currentRoot = B, сессия работает в A)
 * ветка нативных `subagent`/`subagent_fork` и гейт процесса брали корень B:
 * проект A с `structurePolicy: fail` не удерживал вызов, а при пустом списке
 * узлов решение уходило в allow вообще без следа в журнале.
 *
 * Набор держит обещания 0436 поведением, а не чтением кода:
 *   1) сессия в A при currentRoot = B — `subagent` и `pwsh` отклоняются по A,
 *      запись в A отклоняется как раньше (гейт записи не ослаблен);
 *   2) корень акта без узлов даёт событие `structure-miss` в журнал ЭТОГО
 *      проекта (и в pre-execute, и в самостоятельном post-execute, без дубля);
 *   3) повторная регистрация подписки предупреждает с прежним и новым корнем.
 *
 * Защищённые наборы (structure-policy*.test.mjs) не меняются: обычный одиночный
 * корень ведёт себя как прежде.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  handlePreExecute, handleToolResult, readAlternatives, registerStructurePolicy,
  resetStructurePolicyState,
} from '../lib/structure-policy.js';
import { createGraphRuntime } from '../lib/api.js';

const GRAPH = {
  version: 1,
  nodes: [
    { id: 'worker', role: 'исполнитель' },
    { id: 'judge', role: 'приёмщик' },
  ],
  edges: [],
};

const SESSION_A = 'session-0436-a';
const SESSION_C = 'session-0436-c';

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

/**
 * Своё «домашнее» хранилище на тест: подменяем USERPROFILE, а не общий
 * `DSH_PROJECT_GRAPH_STORE`. Только так у каждого корня свой `storeDir`
 * (`~/.dsh/project-graph/<имя>-<sha1[0..8]>`) и видно, в журнал КАКОГО проекта
 * ушло событие; общий store склеил бы журналы разных корней в один файл.
 */
async function withHome(body) {
  const previousHome = process.env.USERPROFILE;
  const previousStore = process.env.DSH_PROJECT_GRAPH_STORE;
  const home = tempDir('pg-0436-home-');
  process.env.USERPROFILE = home;
  delete process.env.DSH_PROJECT_GRAPH_STORE;
  try {
    return await body(home);
  } finally {
    if (previousHome === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = previousHome;
    if (previousStore === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previousStore;
  }
}

/** Проект A: структура, режимы структуры, процесса и записи — fail. */
function projectWithStructure() {
  const root = tempDir('pg-0436-A-');
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify(GRAPH, null, 2) + '\n');
  fs.mkdirSync(path.join(root, 'docs', 'subagent-workflow'), { recursive: true });
  fs.writeFileSync(
    path.join(root, 'docs', 'subagent-workflow', 'workflow.config.json'),
    JSON.stringify({
      version: 1,
      enforcement: { structurePolicy: 'fail', processPolicy: 'fail', writePolicy: 'fail' },
    }, null, 2) + '\n',
  );
  return root;
}

/** Проект B: объявленный корень без единого узла (и без структуры). */
function projectWithoutStructure() {
  return tempDir('pg-0436-B-');
}

/** Кэш сессий хоста в форме, которую читает readSessionCwd. */
function sessionCache(entries) {
  const dir = tempDir('pg-0436-cache-');
  for (const [sessionId, cwd] of Object.entries(entries)) {
    fs.writeFileSync(
      path.join(dir, sessionId + '.json'),
      JSON.stringify({ record: { rows: { workingDirectory: { val: { path: cwd } } } } }, null, 2) + '\n',
    );
  }
  return dir;
}

/** Рантайм мультикорневого хоста: объявленные корни, currentRoot — B. */
function multirootRuntime({ roots, currentRoot, cacheDir }) {
  const runtime = createGraphRuntime({ roots });
  runtime.currentRoot = () => currentRoot;
  runtime.sessionCacheDir = cacheDir;
  return runtime;
}

function execOf(name, args, sessionId) {
  return { name, arguments: args || { prompt: 'сделай что-нибудь' }, agent: { id: sessionId } };
}

function counter() {
  const box = { calls: 0 };
  box.next = async () => { box.calls += 1; return { kind: 'allow' }; };
  return box;
}

/* ------------------------------------------------------------------ */
/* 1. Мультикорень: сессия в A, currentRoot = B — решает корень A        */
/* ------------------------------------------------------------------ */

await test('0436: subagent отклоняется по проекту сессии, а не по currentRoot', async () => {
  await withHome(async () => {
    resetStructurePolicyState();
    const a = projectWithStructure();
    const b = projectWithoutStructure();
    const runtime = multirootRuntime({
      roots: [a, b], currentRoot: b, cacheDir: sessionCache({ [SESSION_A]: a }),
    });
    const box = counter();
    const decision = await handlePreExecute({
      exec: execOf('subagent', { prompt: 'в обход структуры' }, SESSION_A),
      next: box.next,
      runtime,
      /* Подписка помнит корень B — это только подсказка, не решение. */
      root: b,
    });
    assert.equal(box.calls, 0, 'отказ не удержан: downstream вызван');
    assert.equal(decision.kind, 'deny', 'subagent прошёл мимо fail проекта сессии');
    assert.match(String(decision.reason), /project_graph_spawn/u, 'отказ не назвал рецепт структуры');
    const events = readAlternatives({ root: a });
    assert.equal(events.length, 1, 'решение записано не в журнал проекта сессии: ' + JSON.stringify(events));
    assert.equal(events[0].tool, 'subagent');
    assert.equal(events[0].mode, 'fail');
    assert.equal(events[0].denied, true);
    assert.deepEqual(readAlternatives({ root: b }), [], 'событие ушло в чужой проект (капчур подписки)');
  });
});

await test('0436: pwsh с git commit отклоняется по проекту сессии', async () => {
  await withHome(async () => {
    resetStructurePolicyState();
    const a = projectWithStructure();
    const b = projectWithoutStructure();
    const runtime = multirootRuntime({
      roots: [a, b], currentRoot: b, cacheDir: sessionCache({ [SESSION_A]: a }),
    });
    const box = counter();
    const decision = await handlePreExecute({
      exec: execOf('pwsh', { command: 'git commit -m обход' }, SESSION_A),
      next: box.next,
      runtime,
      root: b,
    });
    assert.equal(box.calls, 0, 'гейт процесса разрешил коммит по чужому корню');
    assert.equal(decision.kind, 'deny', 'pwsh-commit прошёл мимо fail проекта сессии');
    assert.ok(readAlternatives({ root: a }).some((row) => row.tool === 'pwsh'),
      'гейт процесса не записал решение в журнал проекта сессии');
    assert.deepEqual(readAlternatives({ root: b }), [], 'запись ушла в журнал currentRoot');
  });
});

await test('0436: запись в A отклоняется как раньше (гейт не ослаблен)', async () => {
  await withHome(async () => {
    resetStructurePolicyState();
    const a = projectWithStructure();
    const b = projectWithoutStructure();
    const runtime = multirootRuntime({
      roots: [a, b], currentRoot: b, cacheDir: sessionCache({ [SESSION_A]: a }),
    });
    const box = counter();
    const decision = await handlePreExecute({
      exec: execOf('write', { file_path: path.join(a, 'lib', 'x.js') }, SESSION_A),
      next: box.next,
      runtime,
      root: b,
    });
    assert.equal(box.calls, 0, 'запись в проект A прошла');
    assert.equal(decision.kind, 'deny', 'гейт записи ослаблен мультикорнем');
  });
});

/* ------------------------------------------------------------------ */
/* 2. Пустые узлы: structure-miss в журнал корня акта, без дубля        */
/* ------------------------------------------------------------------ */

await test('0436: пустые узлы корня акта пишут structure-miss в его журнал', async () => {
  await withHome(async () => {
    resetStructurePolicyState();
    const b = projectWithoutStructure();
    const c = projectWithoutStructure();
    const runtime = multirootRuntime({
      roots: [b, c], currentRoot: b, cacheDir: sessionCache({ [SESSION_C]: c }),
    });
    const box = counter();
    const exec = execOf('subagent', { prompt: 'проект без структуры' }, SESSION_C);
    const decision = await handlePreExecute({ exec, next: box.next, runtime, root: b });
    assert.equal(box.calls, 1, 'пустые узлы больше не разрешают вызов');
    assert.equal(decision.kind, 'allow');

    const events = readAlternatives({ root: c });
    assert.equal(events.length, 1, 'structure-miss не записан: ' + JSON.stringify(events));
    const miss = events[0];
    assert.equal(miss.tool, 'subagent');
    assert.match(miss.detail, /^structure-miss: корень акта /u, 'detail не называет событие структуры: ' + miss.detail);
    assert.ok(miss.detail.includes(c), 'detail не назвал корень акта: ' + miss.detail);
    assert.match(miss.detail, /\(session\)/u, 'detail не назвал источник решения: ' + miss.detail);
    assert.match(miss.detail, /узлов нет/u);
    assert.deepEqual(readAlternatives({ root: b }), [], 'structure-miss ушёл в журнал подсказки');

    /* post-execute того же вызова тот же след не дублирует. */
    const post = await handleToolResult({ exec, result: { kind: 'allow' }, runtime, root: b });
    assert.equal(post.kind, 'allow');
    assert.equal(readAlternatives({ root: c }).length, 1, 'post-execute продублировал structure-miss');

    /* Самостоятельный post-execute (хост без pre-execute) пишет событие сам. */
    await handleToolResult({
      exec: execOf('subagent_fork', { prompt: 'без pre-execute' }, SESSION_C),
      result: { kind: 'allow' },
      runtime,
      root: b,
    });
    const events2 = readAlternatives({ root: c });
    assert.equal(events2.length, 2, 'самостоятельный post-execute не записал structure-miss');
    assert.equal(events2[0].tool, 'subagent_fork');
    assert.match(events2[0].detail, /^structure-miss: /u);
  });
});

/* ------------------------------------------------------------------ */
/* 3. Повторная регистрация подписки — предупреждение, а не тишина      */
/* ------------------------------------------------------------------ */

await test('0436: повторная регистрация подписки предупреждает о смене корня', async () => {
  await withHome(async () => {
    resetStructurePolicyState();
    const a = projectWithStructure();
    const b = projectWithoutStructure();
    const runtime = createGraphRuntime({ roots: [a, b] });
    runtime.currentRoot = () => a;
    const first = { on() {} };
    assert.equal(registerStructurePolicy(first, runtime), true, 'первая подписка не сделана');
    assert.equal(path.resolve(runtime.structurePolicySubscription.root), path.resolve(a));

    runtime.currentRoot = () => b;
    const warnings = [];
    const original = console.warn;
    console.warn = (message) => { warnings.push(String(message)); };
    try {
      assert.equal(registerStructurePolicy({ on() {} }, runtime), true, 'вторая подписка не сделана');
    } finally {
      console.warn = original;
    }
    const warning = warnings.find((line) => line.includes('подписка уже установлена'));
    assert.ok(warning, 'повторная подписка прошла молча: ' + JSON.stringify(warnings));
    assert.ok(warning.includes(a), 'предупреждение не назвало прежний корень: ' + warning);
    assert.ok(warning.includes(b), 'предупреждение не назвало новый корень: ' + warning);
    assert.equal(path.resolve(runtime.structurePolicySubscription.root), path.resolve(b),
      'подписка не запомнила новый корень');
  });
});

/* ------------------------------------------------------------------ */

if (failures.length > 0) {
  for (const failure of failures) {
    const detail = failure.error && failure.error.stack ? failure.error.stack : String(failure.error);
    console.error('FAIL: ' + failure.name + '\n' + detail);
  }
  console.error('STRUCTURE POLICY MULTIROOT TEST FAILED (structure-policy-multiroot): '
    + failures.length + ' из ' + (passed + failures.length));
  process.exit(1);
}
console.log('STRUCTURE POLICY MULTIROOT TEST OK: ' + passed + '/' + passed);
