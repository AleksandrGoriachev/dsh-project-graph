/**
 * 0740: строгая адресация сессий таймкипера.
 *
 * (а) хелпер: валидный id — не пусто, не «[object Object]», не путь; принадлежность
 * корню — по cwd, журналу активности или presence.
 * (б) боевой вход таймкипера: два воркспейса A/B, живые handle с объектом
 * `session: { id }`; уведомление для A уходит только координатору A.
 * (в) память: после доставки хранит настоящий id; «[object Object]» забывается
 * и доставки не даёт.
 * (г) память с валидным id и handle без cwd (пустой журнал) — доставка разрешена.
 * (д) память с валидным id, но cwd вне корня — отказ, письма нет, память забыта.
 * (е) память «[object Object]» при живом registry.get — отказ и забыта.
 *
 * Временные каталоги — только внутри /tmp/pg-0740-session-address (удаляются).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createScheduler } from '../lib/scheduler.js';
import { addressIdOf, belongsToRoot, isValidAddressId } from '../lib/session-address.js';
import { readTarget, rememberTarget } from '../lib/timekeeper-target.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

const BASE = path.join(os.tmpdir(), 'pg-0740-session-address');
fs.rmSync(BASE, { recursive: true, force: true });
fs.mkdirSync(BASE, { recursive: true });
let counter = 0;
const tempDir = (name) => {
  const dir = path.join(BASE, String((counter += 1)) + '-' + name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};

const localAt = (hour, minute, day = 6) => new Date(2026, 10, day, hour, minute);
const COORDINATOR = 'coordinator';
const MONITOR = [{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [{ start: '09:00', end: '13:00', leadMinutes: 30 }] }];

async function withEnv(body) {
  const keys = ['PG_RUNS_DIR', 'DSH_PROJECT_GRAPH_STORE'];
  const previous = keys.map((key) => process.env[key]);
  keys.forEach((key) => { process.env[key] = tempDir('env-' + key); });
  try { return await body(); } finally {
    keys.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key];
      else process.env[key] = previous[index];
    });
  }
}

/** Воркспейс с координатором; keeper добавляет узел с монитором таймкипера. */
function workspace(name, options = {}) {
  const root = tempDir(name);
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  const nodes = [{ id: COORDINATOR, role: 'координатор', provider: 'opencode', model: 'deepseek-v4.1-flash' }];
  if (options.keeper !== false) nodes.push({ id: 'keeper', role: 'тайм-менеджер', monitor: MONITOR });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({ version: 1, nodes }, null, 2));
  return root;
}

/** Живой handle с `.session`-объектом; чужие поля id/sessionId намеренно отсутствуют. */
function handleOf(sessionId, cwd) {
  return {
    session: { id: sessionId },
    cwd,
    label: 'координатор: главный',
    running: true,
    messages: [],
    via: [],
    followupCalls: 0,
    followup(message) {
      this.followupCalls += 1;
      this.via.push('followup');
      this.messages.push(message);
    },
    send(message) {
      this.via.push('send');
      this.messages.push(message);
    },
    sendMessage(message) {
      this.via.push('sendMessage');
      this.messages.push(message);
    },
  };
}

function schedulerFor(roots, state) {
  const runtime = createGraphRuntime({ roots });
  const warnings = [];
  const scheduler = createScheduler({
    runtime,
    getAgents: () => state.registry || { roots: () => state.agents || [], list: () => state.agents || [] },
    getActivity: () => new Map(Object.entries(state.activity || {})),
    getSubagents: () => ({
      getProvider: (name) => ({ name, capabilities: { agentOptions: true } }),
      async startActivation() { throw new Error('таймкипер не должен тратить прогон на LLM'); },
    }),
    getParent: () => ({ id: 'parent-1' }),
    logger: { warn: (message) => warnings.push(String(message)) },
  });
  return { runtime, scheduler, warnings };
}

await test('0740(a): строгий id и принадлежность корню', () => {
  assert.equal(isValidAddressId('session-abc'), true, 'session-… валиден');
  assert.equal(isValidAddressId('3d181cf2-467f-4f0e-a819-09f3f62f34be'), true, 'uuid суб-агента валиден');
  assert.equal(isValidAddressId('[object Object]'), false, 'мусорный id невалиден');
  assert.equal(isValidAddressId(''), false, 'пустой id невалиден');
  assert.equal(isValidAddressId('   '), false, 'пробелы невалидны');
  assert.equal(isValidAddressId('/tmp/session-a'), false, 'путь невалиден');
  assert.equal(isValidAddressId('a/b'), false, 'слеш невалиден');
  assert.equal(isValidAddressId('a\\b'), false, 'обратный слеш невалиден');
  assert.equal(isValidAddressId('a b'), false, 'пробел внутри невалиден');

  assert.equal(addressIdOf({ session: { id: 'session-real' } }), 'session-real', 'объект session даёт настоящий id');
  assert.equal(addressIdOf({ session: {}, id: 'child-9' }), 'child-9', 'id обработчика остаётся');
  assert.equal(addressIdOf({ sessionId: '[object Object]' }), '', '«[object Object]» не id');
  assert.equal(addressIdOf({ session: { id: '/tmp/x' } }), '', 'путь не id');

  const root = tempDir('helper-root');
  const inside = path.join(root, 'sub');
  const outside = tempDir('helper-other');
  assert.equal(belongsToRoot({ session: { id: 'session-a' }, cwd: inside }, root), true, 'cwd внутри корня');
  assert.equal(belongsToRoot({ session: { id: 'session-a' }, cwd: outside }, root), false, 'cwd вне корня');
  assert.equal(belongsToRoot({ session: { id: 'session-a' } }, root, { activity: new Map([['session-a', 1]]) }), true, 'cwd нет + журнал активности');
  assert.equal(belongsToRoot({ session: { id: 'session-a' } }, root, { activity: new Map([['session-b', 1]]) }), false, 'cwd нет + чужой журнал');
  assert.equal(belongsToRoot({ session: { id: 'session-a' } }, root), false, 'cwd нет без активности');
  assert.equal(belongsToRoot({ session: { id: 'session-a' } }, root, { presenceOk: true }), true, 'presence подтверждает');
  assert.equal(belongsToRoot({ session: { id: '[object Object]' }, cwd: inside }, root), false, 'невалидный id отклонён');
});

await test('0740(б): уведомление A уходит только координатору A, чужой handle B молчит', async () => {
  await withEnv(async () => {
    const rootA = workspace('workspace-a');
    const rootB = workspace('workspace-b', { keeper: false });
    const own = handleOf('session-a-0740', rootA);
    const foreign = handleOf('session-b-0740', rootB);
    /*
     * Журнал с мусорным ключом «[object Object]» — прежний дефект: по нему
     * pickLastActive считал «своими» обоих и брал первого в списке (чужого B).
     */
    const built = schedulerFor([rootA, rootB], {
      agents: [foreign, own],
      activity: { '[object Object]': localAt(8, 29).getTime() },
    });
    const launched = await built.scheduler.tick(localAt(8, 30));
    assert.equal(launched.length, 1, 'активация в сессию засчитана');
    assert.equal(launched[0].deliveredVia, 'session');
    assert.equal(own.messages.length, 1, 'координатор A получил уведомление');
    assert.equal(own.followupCalls, 1);
    assert.match(own.messages[0].content[0].text, /останов с 09:00/u);
    assert.equal(foreign.messages.length, 0, 'чужой handle B не получил письмо');
    assert.equal(foreign.followupCalls, 0, 'чужой followup не вызван');
    assert.deepEqual(foreign.via, [], 'чужие способы вручения не тронуты');
    const memory = readTarget({ root: rootA, nodeId: COORDINATOR });
    assert.equal(memory && memory.sessionId, 'session-a-0740', 'память хранит настоящий id, а не «[object Object]»');
  });
});

await test('0740(в): память «[object Object]» забывается и доставки не даёт', async () => {
  await withEnv(async () => {
    const root = workspace('memory-workspace');
    const other = workspace('memory-other', { keeper: false });
    assert.equal(rememberTarget({ root, nodeId: COORDINATOR, sessionId: '[object Object]', at: localAt(4, 0) }), true);
    assert.equal(readTarget({ root, nodeId: COORDINATOR }).sessionId, '[object Object]', 'битая память записана');
    const foreign = handleOf('session-foreign-0740', other);
    const built = schedulerFor([root], {
      agents: [],
      registry: { roots: () => [], list: () => [foreign] },
      activity: {},
    });
    const launched = await built.scheduler.tick(localAt(8, 30));
    assert.deepEqual(launched, [], 'доставки по битой памяти нет');
    assert.equal(foreign.messages.length, 0, 'чужой handle не получил письмо');
    assert.equal(foreign.followupCalls, 0);
    assert.deepEqual(foreign.via, []);
    assert.equal(readTarget({ root, nodeId: COORDINATOR }), null, 'битая память забыта');
  });
});

await test('0740(г): память с валидным id и handle без cwd и пустым журналом → доставка', async () => {
  await withEnv(async () => {
    const root = workspace('remembered-ok');
    const idle = handleOf('session-idle-0740');
    delete idle.cwd;
    assert.equal(rememberTarget({ root, nodeId: COORDINATOR, sessionId: 'session-idle-0740', at: localAt(4, 0) }), true);
    const built = schedulerFor([root], {
      agents: [],
      registry: { roots: () => [], get: (id) => (id === 'session-idle-0740' ? idle : undefined), list: () => [] },
      activity: {},
    });
    const launched = await built.scheduler.tick(localAt(8, 30));
    assert.equal(launched.length, 1, 'активация в сессию из памяти засчитана');
    assert.equal(launched[0].deliveredVia, 'session');
    assert.equal(idle.followupCalls, 1, 'письмо ушло сессии из памяти');
    assert.equal(idle.messages.length, 1);
    assert.match(idle.messages[0].content[0].text, /останов с 09:00/u);
    assert.equal(readTarget({ root, nodeId: COORDINATOR }).sessionId, 'session-idle-0740', 'память не тронута');
  });
});

await test('0740(д): память с валидным id, но cwd вне корня → отказ, письма нет, память забыта', async () => {
  await withEnv(async () => {
    const root = workspace('remembered-foreign');
    const other = workspace('remembered-other', { keeper: false });
    const foreign = handleOf('session-foreign-0740', other);
    assert.equal(rememberTarget({ root, nodeId: COORDINATOR, sessionId: 'session-foreign-0740', at: localAt(4, 0) }), true);
    const built = schedulerFor([root], {
      agents: [],
      registry: { roots: () => [], get: (id) => (id === 'session-foreign-0740' ? foreign : undefined), list: () => [] },
      activity: {},
    });
    const launched = await built.scheduler.tick(localAt(8, 30));
    assert.deepEqual(launched, [], 'доставки в чужую сессию нет');
    assert.equal(foreign.followupCalls, 0, 'чужой followup не вызван');
    assert.equal(foreign.messages.length, 0, 'чужой handle письма не получил');
    assert.deepEqual(foreign.via, [], 'чужие способы вручения не тронуты');
    assert.equal(readTarget({ root, nodeId: COORDINATOR }), null, 'чужая память забыта');
  });
});

await test('0740(е): память «[object Object]» при живом registry.get → отказ и забыта', async () => {
  await withEnv(async () => {
    const root = workspace('remembered-garbage');
    let getCalls = 0;
    const idle = handleOf('session-idle-garbage');
    assert.equal(rememberTarget({ root, nodeId: COORDINATOR, sessionId: '[object Object]', at: localAt(4, 0) }), true);
    const built = schedulerFor([root], {
      agents: [],
      registry: {
        roots: () => [],
        get: () => { getCalls += 1; return idle; },
        list: () => [],
      },
      activity: {},
    });
    const launched = await built.scheduler.tick(localAt(8, 30));
    assert.deepEqual(launched, [], 'битая память доставки не даёт');
    assert.equal(getCalls, 0, 'реестр по битому id не опрашивается');
    assert.equal(idle.followupCalls, 0);
    assert.equal(idle.messages.length, 0);
    assert.equal(readTarget({ root, nodeId: COORDINATOR }), null, 'битая память забыта');
  });
});

fs.rmSync(BASE, { recursive: true, force: true });
const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('SESSION ADDRESS ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
