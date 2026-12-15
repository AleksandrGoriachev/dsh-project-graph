/*
 * Задание 0389. Характеризация spawn: ворота запуска, маршрут узла, факты задания.
 *
 * Сеть регрессии перед распилом lib/spawn.js на классы (0390-0392): фиксируется
 * наблюдаемое поведение, а не внутреннее устройство. После переезда в классы
 * правится только импорт.
 *
 * Герметично: временные каталоги, фикстурное хранилище прогонов, пустая карта
 * движков (WF_ENGINE_ROOTS), служба llm — стаб без каталога. Сети и живой службы
 * llm нет; вне временных каталогов тест ничего не пишет.
 *
 * Ворота (reviewGateProblem, auditGateProblem, preflightGateCheck,
 * readAcceptorConsistencyMode, acceptorGateCheck, taskContractGate) модулем не
 * экспортируются, а правка lib/spawn.js этим заданием запрещена. Поэтому они
 * проверяются через публичный вход createSpawnTool с подставным runtime:
 * отказ виден кодом и текстом, согласие — активацией и записью прогона.
 * nearestProvider не экспортирован: его выбор виден подсказкой в отказе
 * resolveNodePlan по knownProviders.
 *
 * Запуск: node test/spawn-characterization.test.mjs
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createSpawnTool, resolveNodePlan, taskRecordFacts } from '../lib/spawn.js';
import { listRuns } from '../lib/runs.js';
import { writeReviewReceipt } from '../lib/review-receipts.js';
import { llmStub } from '../checks/support/llm-stub.mjs';

/* ------------------------------------------------------------------ *
 * Учёт и временные каталоги.
 * ------------------------------------------------------------------ */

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

const tempDirs = [];

function tempDir(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

const STORE = tempDir('pg-0389-store-');
process.env.DSH_PROJECT_GRAPH_STORE = STORE;
/* Карта движков — фикстурная: ~/.dsh/workflow/engine-roots.json не влияет. */
process.env.WF_ENGINE_ROOTS = path.join(tempDir('pg-0389-map-'), 'engine-roots.json');

/* ------------------------------------------------------------------ *
 * Фикстуры структуры и задания.
 * ------------------------------------------------------------------ */

const MODELS = { work: { provider: 'opencode', model: 'm' } };

/* Ревьюер и приёмщик есть: ворота ревью применяются к узлу judge. */
const GRAPH_REVIEW = {
  version: 1,
  folders: [],
  models: MODELS,
  nodes: [
    { id: 'coordinator', role: 'координатор', model: 'work' },
    { id: 'worker', role: 'исполнитель', model: 'work' },
    { id: 'reviewer-1', role: 'ревьюер', model: 'work' },
    { id: 'judge', role: 'приёмщик', model: 'work' },
  ],
  edges: [
    { from: 'coordinator', to: 'worker', kind: 'delegate' },
    { from: 'worker', to: 'reviewer-1', kind: 'report' },
    { from: 'worker', to: 'judge', kind: 'review' },
  ],
};

/* Приёмщик согласован с ребром приёмки — база ворот сверки. */
const GRAPH_ACCEPTOR = {
  version: 1,
  folders: [],
  models: MODELS,
  nodes: [
    { id: 'coordinator', role: 'координатор', model: 'work' },
    { id: 'worker', role: 'исполнитель', model: 'work' },
    { id: 'judge', role: 'приёмщик', model: 'work' },
  ],
  edges: [
    { from: 'coordinator', to: 'worker', kind: 'delegate' },
    { from: 'worker', to: 'judge', kind: 'review' },
  ],
};

/* Аудитор объявлен — запуск с заданием требует audit.json. */
const GRAPH_AUDITOR = {
  version: 1,
  folders: [],
  models: MODELS,
  nodes: [
    { id: 'coordinator', role: 'координатор', model: 'work' },
    { id: 'worker', role: 'исполнитель', model: 'work' },
    { id: 'auditor', role: 'аудитор задач', model: 'work' },
  ],
  edges: [{ from: 'coordinator', to: 'worker', kind: 'delegate' }],
};

const META = {
  id: '9001',
  version: 1,
  title: 'Характеризация spawn',
  risk: 'low',
  owner: 'заказчик',
  executor: 'subagent:worker',
  acceptor: 'subagent:judge',
  acceptorNode: 'judge',
  issuedBy: { kind: 'agent', session: 's', model: 'm' },
  base: 'HEAD',
  criteria: 'criteria.json',
  allowedPaths: ['x'],
  protectedPaths: [],
};

/* Мета без приёмщика: контракт, который структура не назначает приёмщику. */
function metaNoAcceptor() {
  const copy = { ...META };
  delete copy.acceptor;
  delete copy.acceptorNode;
  return copy;
}

const TASK_PATH = 'docs/tasks/9001/task.md';

/**
 * Проект задания 9001 во временном каталоге.
 *
 * @param {{ graph?: object, meta?: object, enforcement?: object,
 *   acceptance?: object|string, engine?: object }} options
 *   engine — фикстурный ответ движкового префлайта (VERSION 2.6.115).
 */
function project(options = {}) {
  const graph = options.graph || GRAPH_ACCEPTOR;
  const meta = options.meta || META;
  const root = tempDir('pg-0389-ws-');
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify(graph, null, 2));
  const taskDir = path.join(root, 'docs', 'tasks', '9001');
  fs.mkdirSync(taskDir, { recursive: true });
  fs.writeFileSync(path.join(taskDir, 'task.md'),
    '<!-- TASK-META' + '\n' + JSON.stringify(meta, null, 2) + '\n' + '-->' + '\n');
  fs.writeFileSync(path.join(taskDir, 'criteria.json'),
    JSON.stringify({ task: '9001', criteria: [{ id: 'C1' }] }, null, 2));
  if (options.acceptance !== undefined) {
    fs.writeFileSync(path.join(taskDir, 'acceptance.json'),
      typeof options.acceptance === 'string' ? options.acceptance : JSON.stringify(options.acceptance, null, 2));
  }
  if (options.enforcement !== undefined) {
    fs.mkdirSync(path.join(root, 'docs', 'subagent-workflow'), { recursive: true });
    fs.writeFileSync(path.join(root, 'docs', 'subagent-workflow', 'workflow.config.json'),
      JSON.stringify({ version: 1, enforcement: options.enforcement }, null, 2) + '\n');
  }
  if (options.engine) writeFakeEngine(root, options.engine);
  return { root, taskDir, taskPath: TASK_PATH, graph };
}

/* Фикстурный движок префлайта: VERSION 2.6.115 + скрипт, печатающий вердикт. */
function writeFakeEngine(root, verdict) {
  const dir = path.join(root, 'docs', 'subagent-workflow');
  fs.mkdirSync(path.join(dir, 'scripts'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'VERSION'), '2.6.115' + '\n');
  const body = 'process.stdout.write(' + JSON.stringify(JSON.stringify(verdict)) + ');' + '\n'
    + 'process.exit(' + (verdict.run && verdict.run.ok === true ? 0 : 1) + ');' + '\n';
  fs.writeFileSync(path.join(dir, 'scripts', 'task-preflight.mjs'), body);
}

/** Служба субагентов-заглушка: активация записывается, прогон закрывается done. */
function makeSpawn(root) {
  const calls = [];
  const subagents = {
    calls,
    getProvider: () => ({ name: 'spawn', capabilities: { agentOptions: true, agentPreset: true } }),
    resolveMaxDepth: () => 3,
    async startActivation(spec) {
      calls.push(spec);
      return {
        childId: 'child-' + calls.length,
        result: Promise.resolve({ output: [{ type: 'text', text: 'готово' }], stopReason: 'stop' }),
        dispose: async () => {},
      };
    },
  };
  const runtime = createGraphRuntime(
    { roots: [root], runsDir: path.join(STORE, 'runs-' + Math.random().toString(36).slice(2, 8)) },
    { getLlm: () => llmStub() },
  );
  const tool = createSpawnTool({
    runtime,
    config: {},
    getSubagents: () => subagents,
    getAgentPresets: () => null,
    probeCwd: () => root,
    validateStructure: () => ({ findings: [] }),
  });
  return { tool, calls, runtime, subagents };
}

const EXEC = () => ({ agent: { id: 'agent-parent' }, signal: { aborted: false } });

/** Отказ запуска: возвращает ошибку, иначе — провал проверки. */
async function refusal(action) {
  try {
    await action();
  } catch (error) {
    return error;
  }
  throw new Error('ожидался отказ запуска, а запуск прошёл');
}

/** Закрытая запись прогона узла; ждём, пока движок допишет done. */
async function waitRecord(runtime, root, node) {
  const began = Date.now();
  for (;;) {
    const rows = listRuns(runtime, root).filter((row) => row.node === node);
    const last = rows.length > 0 ? rows[rows.length - 1] : null;
    if (last && String(last.state || '') !== 'running') return last;
    if (Date.now() - began > 3000) {
      throw new Error('запись прогона не закрылась за 3 с: ' + JSON.stringify(last || null));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

function writeReviewFile(taskDir, review) {
  fs.writeFileSync(path.join(taskDir, 'review.json'), JSON.stringify(review, null, 2));
  return review;
}

const REVIEW_OK = {
  version: 1,
  task: '9001',
  reviewer: 'reviewer-1',
  verdict: 'ok',
  findings: [],
  at: '2026-11-08T22:00:00.000Z',
};

/* ------------------------------------------------------------------ *
 * Маршрут узла (resolveNodePlan; nearestProvider — через подсказку отказа).
 * ------------------------------------------------------------------ */

await test('маршрут: провайдер и модель подтверждены каталогом, family из каталога', () => {
  const catalog = { providers: [{ id: 'opencode', models: [{ id: 'gpt-5.1', family: 'gpt' }] }] };
  const graph = { models: {}, nodes: [{ id: 'worker', provider: 'opencode', model: 'gpt-5.1' }] };
  const plan = resolveNodePlan(graph, 'worker', { catalog });
  assert.equal(plan.ok, true);
  assert.equal(plan.provider, 'opencode');
  assert.equal(plan.model, 'gpt-5.1');
  assert.equal(plan.family, 'gpt', 'family берётся из каталога, если узел её не назвал');
});

await test('маршрут: узел без модели — отказ node-without-model до каталога', () => {
  const catalog = { providers: [{ id: 'opencode', models: ['gpt-5.1'] }] };
  const graph = { models: {}, nodes: [{ id: 'worker', provider: 'opencode' }] };
  const plan = resolveNodePlan(graph, 'worker', { catalog });
  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'node-without-model');
  assert.match(plan.message, /не задана модель/u);
});

await test('маршрут: алиас models{} раскрывается, modelAlias остаётся для панели', () => {
  const catalog = { providers: [{ id: 'opencode', models: [{ id: 'gpt-5.1' }] }] };
  const graph = { models: { work: { provider: 'opencode', model: 'gpt-5.1' } }, nodes: [{ id: 'worker', model: 'work' }] };
  const plan = resolveNodePlan(graph, 'worker', { catalog });
  assert.equal(plan.ok, true);
  assert.equal(plan.provider, 'opencode');
  assert.equal(plan.model, 'gpt-5.1');
  assert.equal(plan.modelAlias, 'work');
});

await test('маршрут: провайдера нет в каталоге — отказ provider-missing со списком доступных', () => {
  const catalog = { providers: [{ id: 'opencode', models: ['m'] }, { id: 'opencode-go', models: ['og'] }] };
  const graph = { models: {}, nodes: [{ id: 'worker', provider: 'opencde', model: 'm' }] };
  const plan = resolveNodePlan(graph, 'worker', { catalog });
  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'provider-missing');
  assert.match(plan.message, /нет в каталоге моделей службы llm/u);
  assert.match(plan.message, /opencode-go/u, 'в отказе назван список доступного');
});

await test('маршрут: без каталога провайдер вне knownProviders — отказ с ближайшим именем', () => {
  const graph = { models: {}, nodes: [{ id: 'worker', provider: 'opencde', model: 'm' }] };
  const plan = resolveNodePlan(graph, 'worker', { knownProviders: ['opencode-go', 'other'] });
  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'provider-missing');
  assert.match(plan.message, /нет среди известных провайдеров DSH/u);
  assert.match(plan.message, /Возможно, имелся в виду «opencode-go»/u);
});

await test('маршрут: далёкое имя подсказкой не подставляется', () => {
  const graph = { models: {}, nodes: [{ id: 'worker', provider: 'zzzzzzzz', model: 'm' }] };
  const plan = resolveNodePlan(graph, 'worker', { knownProviders: ['opencode'] });
  assert.equal(plan.code, 'provider-missing');
  assert.doesNotMatch(plan.message, /Возможно/u, 'неверная подсказка хуже отсутствия');
});

await test('маршрут: узла нет в структуре — unknown-node с именем узла', () => {
  const plan = resolveNodePlan({ models: {}, nodes: [] }, 'nope', {});
  assert.equal(plan.ok, false);
  assert.equal(plan.code, 'unknown-node');
  assert.match(plan.message, /узла «nope» нет в структуре проекта/u);
});

/* ------------------------------------------------------------------ *
 * Факты задания (taskRecordFacts; acceptanceVerdict — через поле verdict).
 * ------------------------------------------------------------------ */

await test('факты: файла приёмки нет — report.worker.json, вердикт не выдуман', () => {
  const p = project();
  const facts = taskRecordFacts(p.root, p.taskPath);
  assert.equal(facts.task, '9001');
  assert.equal(facts.object, META.title);
  assert.equal(facts.report, 'docs/tasks/9001/report.worker.json');
  assert.equal(facts.verdict, undefined);
});

await test('факты: приёмка принята — verdict ok, у приёмщика report — acceptance.json', () => {
  const p = project({ acceptance: { status: 'accepted', candidateCommit: 'abc' } });
  const worker = taskRecordFacts(p.root, p.taskPath);
  assert.equal(worker.verdict, 'ok');
  assert.equal(worker.report, 'docs/tasks/9001/report.worker.json');
  const acceptor = taskRecordFacts(p.root, p.taskPath, { acceptor: true });
  assert.equal(acceptor.verdict, 'ok');
  assert.equal(acceptor.report, 'docs/tasks/9001/acceptance.json');
});

await test('факты: приёмка отклонена — verdict issues у обоих написаний', () => {
  for (const status of ['rejected', 'отклонено']) {
    const p = project({ acceptance: { status } });
    assert.equal(taskRecordFacts(p.root, p.taskPath).verdict, 'issues', 'status ' + status);
  }
});

await test('факты: статус вне схемы — вердикт не назван', () => {
  const p = project({ acceptance: { status: 'pending' } });
  assert.equal(taskRecordFacts(p.root, p.taskPath).verdict, undefined);
});

await test('факты: устаревшая приёмка (хеш не совпадает) — вердикт остаётся ok', () => {
  const p = project({ acceptance: { status: 'accepted', contractSha: 'deadbeef' } });
  /* Контракт правился после приёмки: хеш в acceptance.json разошёлся с файлом. */
  fs.appendFileSync(path.join(p.taskDir, 'task.md'), '\nправка контракта после приёмки\n');
  const facts = taskRecordFacts(p.root, p.taskPath);
  assert.equal(facts.verdict, 'ok', 'факты читают status: сверки contractSha с файлом нет');
  assert.equal(facts.report, 'docs/tasks/9001/report.worker.json');
});

/* ------------------------------------------------------------------ *
 * Ворота ревью (reviewGateProblem через запуск узла-приёмщика).
 * ------------------------------------------------------------------ */

await test('ворота ревью: review.json нет — отказ review-required до запуска', async () => {
  const p = project({ graph: GRAPH_REVIEW });
  const { tool, calls } = makeSpawn(p.root);
  const error = await refusal(() => tool.execute({ node: 'judge', prompt: 'прими', root: p.root, task: p.taskPath }, EXEC()));
  assert.equal(error.code, 'review-required');
  assert.match(error.message, /нужен review\.json от reviewer-1/u);
  assert.match(error.message, /docs\/tasks\/9001\/review\.json/u);
  assert.match(error.message, /Файл не найден/u);
  assert.equal(calls.length, 0, 'активация не начинается');
});

await test('ворота ревью: файл есть, квитанции нет — отказ review-receipt-required', async () => {
  const p = project({ graph: GRAPH_REVIEW });
  writeReviewFile(p.taskDir, REVIEW_OK);
  const { tool, calls } = makeSpawn(p.root);
  const error = await refusal(() => tool.execute({ node: 'judge', prompt: 'прими', root: p.root, task: p.taskPath }, EXEC()));
  assert.equal(error.code, 'review-receipt-required');
  assert.match(error.message, /нет квитанции/u);
  assert.match(error.message, /review\.receipt\.json/u);
  assert.match(error.message, /не принимается/u, 'файл координатора приёмкой не считается');
  assert.equal(calls.length, 0);
});

await test('ворота ревью: квитанция выдана другому ревьюеру — отказ', async () => {
  const p = project({ graph: GRAPH_REVIEW });
  writeReviewFile(p.taskDir, REVIEW_OK);
  const raw = fs.readFileSync(path.join(p.taskDir, 'review.json'), 'utf8');
  fs.writeFileSync(path.join(p.taskDir, 'review.receipt.json'), JSON.stringify({
    version: 1,
    task: '9001',
    reviewer: 'reviewer-2',
    node: 'reviewer-2',
    artifact: 'review.json',
    artifactSha256: crypto.createHash('sha256').update(raw, 'utf8').digest('hex'),
    verdict: 'ok',
    at: '2026-11-08T22:00:00.000Z',
  }, null, 2));
  const { tool, calls } = makeSpawn(p.root);
  const error = await refusal(() => tool.execute({ node: 'judge', prompt: 'прими', root: p.root, task: p.taskPath }, EXEC()));
  assert.equal(error.code, 'review-receipt-required');
  assert.match(error.message, /выдана «reviewer-2»/u);
  assert.match(error.message, /ожидается «reviewer-1»/u);
  assert.equal(calls.length, 0);
});

await test('ворота ревью: валидная квитанция — запуск и запись done', async () => {
  const p = project({ graph: GRAPH_REVIEW });
  writeReviewFile(p.taskDir, REVIEW_OK);
  writeReviewReceipt({
    taskDir: p.taskDir,
    task: '9001',
    reviewer: 'reviewer-1',
    node: 'reviewer-1',
    runId: 'run-9001',
    childId: 'child-reviewer',
    sessionId: 'child-reviewer',
  });
  const { tool, calls, runtime } = makeSpawn(p.root);
  const value = await tool.execute({ node: 'judge', prompt: 'прими', root: p.root, task: p.taskPath }, EXEC());
  assert.equal(value.kind, 'activation');
  assert.equal(calls.length, 1);
  const record = await waitRecord(runtime, p.root, 'judge');
  assert.equal(record.state, 'done');
});

await test('ворота ревью: plan:true квитанцию не требует', async () => {
  const p = project({ graph: GRAPH_REVIEW });
  writeReviewFile(p.taskDir, REVIEW_OK);
  const { tool, calls } = makeSpawn(p.root);
  const value = await tool.execute({ node: 'judge', prompt: 'прими', root: p.root, task: p.taskPath, plan: true }, EXEC());
  assert.equal(value.kind, 'plan');
  assert.equal(calls.length, 0, 'план ничего не запускает');
});

/* ------------------------------------------------------------------ *
 * Ворота аудита (auditGateProblem; план файла не требует).
 * ------------------------------------------------------------------ */

const AUDIT_CONFORM = {
  version: 1,
  task: '9001',
  auditor: 'auditor',
  verdict: 'conform',
  anchors: [{ id: 'A1' }],
  reason: 'задание состоятельно',
  at: '2026-11-08T22:00:00.000Z',
};

await test('ворота аудита: audit.json нет — отказ audit-required', async () => {
  const p = project({ graph: GRAPH_AUDITOR, meta: metaNoAcceptor() });
  const { tool, calls } = makeSpawn(p.root);
  const error = await refusal(() => tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC()));
  assert.equal(error.code, 'audit-required');
  assert.match(error.message, /нужен audit\.json от узла «auditor»/u);
  assert.match(error.message, /docs\/tasks\/9001\/audit\.json/u);
  assert.match(error.message, /Файл не найден/u);
  assert.equal(calls.length, 0);
});

await test('ворота аудита: вердикт conform — запуск и запись done', async () => {
  const p = project({ graph: GRAPH_AUDITOR, meta: metaNoAcceptor() });
  fs.writeFileSync(path.join(p.taskDir, 'audit.json'), JSON.stringify(AUDIT_CONFORM, null, 2));
  const { tool, calls, runtime } = makeSpawn(p.root);
  const value = await tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC());
  assert.equal(value.kind, 'activation');
  assert.equal(calls.length, 1);
  const record = await waitRecord(runtime, p.root, 'worker');
  assert.equal(record.state, 'done');
});

await test('ворота аудита: verdict rework — отказ audit-required', async () => {
  const p = project({ graph: GRAPH_AUDITOR, meta: metaNoAcceptor() });
  fs.writeFileSync(path.join(p.taskDir, 'audit.json'), JSON.stringify({ ...AUDIT_CONFORM, verdict: 'rework', anchors: [] }, null, 2));
  const { tool, calls } = makeSpawn(p.root);
  const error = await refusal(() => tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC()));
  assert.equal(error.code, 'audit-required');
  assert.match(error.message, /вердикт rework/u);
  assert.match(error.message, /запуск с заданием не начинается/u);
  assert.equal(calls.length, 0);
});

await test('ворота аудита: вердикта в файле нет — отказ audit-required', async () => {
  const p = project({ graph: GRAPH_AUDITOR, meta: metaNoAcceptor() });
  const noVerdict = { ...AUDIT_CONFORM };
  delete noVerdict.verdict;
  fs.writeFileSync(path.join(p.taskDir, 'audit.json'), JSON.stringify(noVerdict, null, 2));
  const { tool, calls } = makeSpawn(p.root);
  const error = await refusal(() => tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC()));
  assert.equal(error.code, 'audit-required');
  assert.match(error.message, /нет verdict/u);
  assert.equal(calls.length, 0);
});

await test('ворота аудита: вердикт по чужому заданию — отказ audit-required', async () => {
  const p = project({ graph: GRAPH_AUDITOR, meta: metaNoAcceptor() });
  fs.writeFileSync(path.join(p.taskDir, 'audit.json'), JSON.stringify({ ...AUDIT_CONFORM, task: '7777' }, null, 2));
  const { tool, calls } = makeSpawn(p.root);
  const error = await refusal(() => tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC()));
  assert.equal(error.code, 'audit-required');
  assert.match(error.message, /относится к заданию «7777»/u);
  assert.match(error.message, /а запускается «9001»/u);
  assert.equal(calls.length, 0);
});

/* ------------------------------------------------------------------ *
 * Префлайт контракта (preflightGateCheck).
 * ------------------------------------------------------------------ */

const PREFLIGHT_OK = { task: '9001', run: { ok: true, missing: [] }, accept: { ok: true, missing: [] } };
const PREFLIGHT_BAD = { task: '9001', run: { ok: false, missing: ['нет criteria.json'] }, accept: { ok: true, missing: [] } };

await test('префлайт: run.ok:false — отказ task-preflight с пунктами движка', async () => {
  const p = project({ engine: PREFLIGHT_BAD });
  const { tool, calls } = makeSpawn(p.root);
  const error = await refusal(() => tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC()));
  assert.equal(error.code, 'task-preflight');
  assert.match(error.message, /контракт задания не готов к запуску: docs\/tasks\/9001/u);
  assert.match(error.message, /task-preflight\.mjs --contract --audit/u);
  assert.match(error.message, /нет criteria\.json/u);
  assert.match(error.message, /Причины приёмки \(accept\) на запуск не влияют/u);
  assert.equal(calls.length, 0);
});

await test('префлайт: run.ok:true — запуск идёт, факта в записи нет', async () => {
  const p = project({ engine: PREFLIGHT_OK });
  const { tool, calls, runtime } = makeSpawn(p.root);
  const value = await tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC());
  assert.equal(value.kind, 'activation');
  assert.equal(calls.length, 1);
  const record = await waitRecord(runtime, p.root, 'worker');
  assert.equal(record.state, 'done');
  assert.equal(record.preflight, undefined, 'доступный префлайт с ok молчит');
});

await test('префлайт: недоступен (нет скрипта) — запуск идёт, факт записан один раз', async () => {
  const p = project();
  const { tool, calls, runtime } = makeSpawn(p.root);
  const value = await tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC());
  assert.equal(value.kind, 'activation', 'недоступный префлайт не блокирует');
  assert.equal(calls.length, 1);
  const record = await waitRecord(runtime, p.root, 'worker');
  assert.match(String(record.preflight), /префлайт контракта недоступен/u);
  assert.match(String(record.preflight), /не найден/u);
  assert.equal((String(record.preflight).match(/префлайт контракта недоступен/gu) || []).length, 1, 'факт не дублируется');
});

/* ------------------------------------------------------------------ *
 * Сверка приёмщика (readAcceptorConsistencyMode + acceptorGateCheck).
 * ------------------------------------------------------------------ */

await test('сверка: согласие — запуск идёт, в записи тишина', async () => {
  const p = project();
  const { tool, calls, runtime } = makeSpawn(p.root);
  const value = await tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC());
  assert.equal(value.kind, 'activation');
  assert.equal(calls.length, 1);
  const record = await waitRecord(runtime, p.root, 'worker');
  assert.equal(record.acceptorConsistency, undefined, 'согласие ничего не пишет');
});

await test('сверка: расхождение по умолчанию (ключа нет) — warn и запуск', async () => {
  const p = project({ meta: { ...META, acceptorNode: 'coordinator' } });
  const { tool, calls, runtime } = makeSpawn(p.root);
  const value = await tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC());
  assert.equal(value.kind, 'activation', 'warn по умолчанию не блокирует');
  assert.equal(calls.length, 1);
  const record = await waitRecord(runtime, p.root, 'worker');
  assert.match(String(record.acceptorConsistency), /сверка приёмщика \(enforcement\.acceptorConsistency=warn\)/u);
  assert.match(String(record.acceptorConsistency), /«coordinator»/u);
  assert.match(String(record.acceptorConsistency), /«judge»/u);
  assert.match(String(record.acceptorConsistency), /поправьте acceptor/u);
});

await test('сверка: явный warn при существующем конфиге — предупреждение в записи', async () => {
  const p = project({ meta: { ...META, acceptorNode: 'coordinator' }, enforcement: { acceptorConsistency: 'warn' } });
  const { tool, calls, runtime } = makeSpawn(p.root);
  const value = await tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC());
  assert.equal(value.kind, 'activation');
  assert.equal(calls.length, 1);
  const record = await waitRecord(runtime, p.root, 'worker');
  assert.match(String(record.acceptorConsistency), /acceptorConsistency=warn/u);
});

await test('сверка: fail — отказ task-contradicts-structure до старта', async () => {
  const p = project({ meta: { ...META, acceptorNode: 'coordinator' }, enforcement: { acceptorConsistency: 'fail' } });
  const { tool, calls, runtime } = makeSpawn(p.root);
  const error = await refusal(() => tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC()));
  assert.equal(error.code, 'task-contradicts-structure');
  assert.match(error.message, /расхождение/u);
  assert.match(error.message, /«coordinator»/u);
  assert.match(error.message, /«judge»/u);
  assert.equal(calls.length, 0);
  assert.deepEqual(listRuns(runtime, p.root), [], 'запись прогона не начинается');
});

await test('сверка: ключ enforcement.acceptorConsistency не задан — прежний warn', async () => {
  const p = project({ meta: { ...META, acceptorNode: 'coordinator' }, enforcement: {} });
  const { tool, calls, runtime } = makeSpawn(p.root);
  const value = await tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC());
  assert.equal(value.kind, 'activation');
  assert.equal(calls.length, 1);
  const record = await waitRecord(runtime, p.root, 'worker');
  assert.match(String(record.acceptorConsistency), /acceptorConsistency=warn/u);
});

await test('сверка: недопустимое значение — отказ structure-invalid с полем и значениями', async () => {
  const p = project({ meta: { ...META, acceptorNode: 'coordinator' }, enforcement: { acceptorConsistency: 'sometimes' } });
  const { tool, calls } = makeSpawn(p.root);
  const error = await refusal(() => tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: p.taskPath }, EXEC()));
  assert.equal(error.code, 'structure-invalid');
  assert.match(error.message, /enforcement\.acceptorConsistency/u);
  assert.match(error.message, /"sometimes"/u);
  assert.match(error.message, /допустимо warn\|fail/u);
  assert.equal(calls.length, 0);
});

/* ------------------------------------------------------------------ *
 * Контракт задания (taskContractGate): нечитаемый файл.
 * ------------------------------------------------------------------ */

await test('контракт: нечитаемый файл задания — отказ про acceptor и structure/*.json', async () => {
  const p = project();
  const { tool, calls } = makeSpawn(p.root);
  /* Каталог вместо task.md: прочитать контракт нельзя. */
  const error = await refusal(() => tool.execute({ node: 'worker', prompt: 'делай', root: p.root, task: 'docs/tasks/9001' }, EXEC()));
  assert.equal(error.code, 'task-contradicts-structure');
  assert.match(error.message, /не удалось прочитать docs\/tasks\/9001/u);
  assert.match(error.message, /acceptor/u);
  assert.match(error.message, /structure\/\*\.json/u);
  assert.equal(calls.length, 0);
});

/* ------------------------------------------------------------------ *
 * Итог: временные каталоги убираются, отчёт печатается один раз.
 * ------------------------------------------------------------------ */

for (const dir of tempDirs) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* очистка временного каталога — best effort */ }
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('SPAWN CHARACTERIZATION TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
