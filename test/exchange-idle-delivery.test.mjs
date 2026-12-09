/**
 * 0453: доставка простаивающей сессии не глушится.
 *
 * После 0446 «жив» перестало значить «открыт»: общий модуль доставки
 * (lib/agent-message.js) отказывает `agent-not-live` сессии с `running === false`,
 * если не передан свежий mtime её журнала. Канал обмена при этом обязан доходить
 * и до занятого, и до просто открытого координатора — живость доказывает
 * активность журнала, а не флаг running. Набор проверяет поведение:
 *
 *   1. транспорт: занятая сессия (running:true) получает письмо, via назван;
 *   2. транспорт: простаивающая сессия (running:false) со свежей активностью
 *      получает письмо, via назван;
 *   3. транспорт: простаивающая сессия БЕЗ данных о живости не получает —
 *      отказ 0446 (agent-not-live) не ослаблен;
 *   4. сторож: простаивающий адресат со свежим журналом получает письмо тиком
 *      (доставлено, seen, ветка delivered называет сессию);
 *   5. сторож: простаивающий адресат без данных о живости письма не получает,
 *      а отказ agent-not-live доходит до журнала решений с причиной.
 *
 * Стенд не касается живого ~/.dsh: склад прогонов, seen и проектный склад
 * подменены временными каталогами.
 *
 *   node test/exchange-idle-delivery.test.mjs
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createExchangeWatcher, decisionsPath, sendViaHandle } from '../lib/exchange-watch.js';

/* Проектный склад (отметки прочтения) — временный: настоящий ~/.dsh не трогаем. */
const isolatedStore = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-idle-store-'));
process.env.DSH_PROJECT_GRAPH_STORE = isolatedStore;

let passed = 0;
const failures = [];
async function atest(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

const HEAD = (from, to, status) => 'From: ' + from + '\nTo: ' + to + '\nDate: ' + new Date().toISOString()
  + '\nThread: critic-report\nStatus: ' + status + '\n\nтекст письма\n';

/** Обмен на стенде: два воркспейса и общий ящик над ними. */
function host() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-idle-'));
  const structure = path.join(parent, 'dsh-project-graph');
  const workflow = path.join(parent, 'default-workspace');
  fs.mkdirSync(structure, { recursive: true });
  fs.mkdirSync(workflow, { recursive: true });
  const box = path.join(parent, 'coordination');
  const thread = path.join(box, 'threads', 'critic-report');
  fs.mkdirSync(thread, { recursive: true });
  fs.writeFileSync(path.join(box, 'README.md'), [
    '# Канал',
    '',
    '| Сторона | Пространство | Что делает |',
    '| --- | --- | --- |',
    '| `workflow` | `' + workflow.replace(/\\/gu, '/') + '` | спека |',
    '| `structure` | `' + structure.replace(/\\/gu, '/') + '` | панель |',
    '',
  ].join('\n'));
  return { parent, structure, workflow, box, thread };
}

function runtimeOf(roots) {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-idle-runs-'));
  return { allowedRoots: () => roots, exchange: [], participants: {}, me: null, runs: new Map(), runsDir };
}

/** Живая сессия адресата: один способ вручения (sendMessage), чтобы via был назван. */
function agent(id, cwd, label, running) {
  const inbox = [];
  return {
    id,
    sessionId: id,
    cwd,
    label,
    running,
    inbox,
    async sendMessage(message) {
      inbox.push(message && Array.isArray(message.content) ? message.content[0].text : String(message));
    },
  };
}

function decisionsOf(runtime) {
  const file = decisionsPath(runtime);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

function rowsFor(runtime, name) {
  return decisionsOf(runtime).filter((row) => String(row.letter || '').endsWith(name));
}

/* ------------------------------------------------------------------------ */

await atest('0453 c1: занятая сессия (running:true) получает письмо, via назван', async () => {
  const box = host();
  const target = agent('s-workflow', box.workflow, 'workflow', true);
  const result = await sendViaHandle(target, 'письмо', { timeoutMs: 5000 });
  assert.equal(result.ok, true, 'занятая сессия принимает письмо');
  assert.equal(result.via, 'sendMessage', 'via называет сработавший способ');
  assert.equal(result.shape, 'sendMessage', 'shape повторяет имя способа для прежних читателей');
  assert.equal(target.inbox.length, 1, 'письмо действительно вручено');
});

await atest('0453 c2: простаивающий (running:false) со свежим журналом получает письмо, via назван', async () => {
  const box = host();
  const target = agent('s-workflow', box.workflow, 'workflow', false);
  const now = Date.now();
  const result = await sendViaHandle(target, 'письмо', {
    timeoutMs: 5000,
    activityAt: now - 1000,
    now,
  });
  assert.equal(result.ok, true, 'простаивающая, но живая сессия принимает письмо');
  assert.equal(result.via, 'sendMessage', 'via называет сработавший способ');
  assert.equal(target.inbox.length, 1, 'письмо действительно вручено');
});

await atest('0453 c3: простаивающий без данных о живости не получает (отказ 0446 сохранён)', async () => {
  const box = host();
  const target = agent('s-dead', box.workflow, 'workflow', false);
  const now = Date.now();
  /* Активность не передана вовсе: null — не доказательство живости. */
  const result = await sendViaHandle(target, 'письмо', { timeoutMs: 5000 });
  assert.equal(result.ok, false, 'мёртвой привязке письмо не вручается');
  assert.deepEqual(result.errors, ['agent-not-live'], 'причина отказа — agent-not-live');
  assert.equal(target.inbox.length, 0, 'ни один способ не сработал');
  /* Нулевая/просроченная активность — тоже не доказательство. */
  const stale = await sendViaHandle(target, 'письмо', {
    timeoutMs: 5000, activityAt: now - 48 * 60 * 60 * 1000, now,
  });
  assert.equal(stale.ok, false, 'просроченная активность живости не доказывает');
  assert.deepEqual(stale.errors, ['agent-not-live'], 'отказ тот же');
  assert.equal(target.inbox.length, 0, 'и здесь вручения нет');
});

await atest('0453 c4: сторож доставляет письмо простаивающему адресату со свежим журналом', async () => {
  const box = host();
  const target = agent('s-workflow', box.workflow, 'workflow', false);
  const runtime = runtimeOf([box.structure, box.workflow]);
  const watcher = createExchangeWatcher({
    runtime,
    seenPath: path.join(os.tmpdir(), 'pg-idle-seen-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.json'),
    getAgents: () => ({ list: () => [target] }),
    activityOf: () => new Map([['s-workflow', Date.now()]]),
  });
  const file = path.join(box.thread, 'idle-open.md');
  fs.writeFileSync(file, HEAD('structure', 'workflow', 'request'));
  const delivered = await watcher.tick();
  assert.equal(delivered.length, 1, 'тик называет вручение');
  assert.equal(target.inbox.length, 1, 'простаивающий адресат получил письмо');
  assert.match(target.inbox[0], /idle-open\.md/u, 'адресат видит, какое письмо вручено');
  assert.equal(watcher.seen.has(file), true, 'письмо отмечено вручённым');
  const rows = rowsFor(runtime, 'idle-open.md');
  const deliveredRow = rows.find((row) => row.branch === 'delivered');
  assert.ok(deliveredRow, 'журнал решений называет вручение');
  assert.equal(deliveredRow.session, 's-workflow', 'вручение названо сессией адресата');
  assert.equal(rows.some((row) => String(row.branch || '').startsWith('error:')), false,
    'отказа agent-not-live нет');
});

await atest('0453 c5: отказ agent-not-live доходит до журнала решений с причиной', async () => {
  const box = host();
  /* Агент открыт, но журнал сессии пуст: живость нечем доказать. */
  const target = agent('s-dead', box.workflow, 'workflow', false);
  const runtime = runtimeOf([box.structure, box.workflow]);
  const watcher = createExchangeWatcher({
    runtime,
    seenPath: path.join(os.tmpdir(), 'pg-idle-seen-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.json'),
    getAgents: () => ({ list: () => [target] }),
    activityOf: () => new Map(),
  });
  const file = path.join(box.thread, 'dead-binding.md');
  fs.writeFileSync(file, HEAD('structure', 'workflow', 'request'));
  const delivered = await watcher.tick();
  assert.equal(delivered.length, 0, 'мёртвой привязке письмо не вручено');
  assert.equal(target.inbox.length, 0, 'в сессию ничего не отправлено');
  assert.equal(watcher.seen.has(file), false, 'письмо не помечено прочитанным');
  const rows = rowsFor(runtime, 'dead-binding.md');
  const refusal = rows.find((row) => String(row.branch || '').startsWith('error:'));
  assert.ok(refusal, 'отказ записан в журнал решений');
  assert.match(String(refusal.branch), /agent-not-live/u, 'причина отказа названа в журнале');
  assert.equal(rows.some((row) => row.branch === 'delivered'), false, 'вручения в журнале нет');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(String(failure.error && failure.error.stack ? failure.error.stack : failure.error));
  }
  console.error('IDLE DELIVERY TEST FAILED: ' + failures.length + ' из ' + (passed + failures.length));
  process.exit(1);
}
console.log('IDLE DELIVERY TEST OK: ' + passed + '/' + passed);
