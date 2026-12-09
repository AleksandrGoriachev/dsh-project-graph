/**
 * 0597: спека активации планировщика — плоская, без вложенного request.
 *
 * Живой дефект 05–09.12: cwd/prompt/parent/agentOptions уезжали в request, а хост читает
 * спеку плоско (`spec.prompt.some(...)`, `spec.cwd`) — «Cannot read properties of undefined
 * (reading 'some')». Фейковый хост ниже ведёт себя так же, поэтому возврат request не проскочит.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createGraphRuntime } from '../lib/api.js';
import { createScheduler } from '../lib/scheduler.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

const NESTED_ERROR = "Cannot read properties of undefined (reading 'some')";
const at = (value) => new Date(value);
const FIRST = '2026-11-06T08:00:00+03:00';
const WINDOW = '2026-11-06T09:00:10+03:00';
const REPORT_BODY = '## Итог дня\nдень\n\n## Риски\n- нет\n\n## Что делать дальше\n- ничего\n\n## Чего не хватило\n- нет';

function makeProject(graph) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-activation-spec-0597-'));
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify(graph, null, 2));
  return dir;
}

function makeRuntime(dir) {
  return createGraphRuntime({ roots: [dir], runsDir: fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-activation-spec-runs-')) });
}

function activation(childId, text) {
  return {
    childId,
    result: Promise.resolve({ output: text ? [{ type: 'text', text }] : [], stopReason: 'stop' }),
    dispose: async () => {},
  };
}

/**
 * Хост в миниатюре, как dsh-subagent: читает спеку плоско и зовёт `spec.prompt.some`.
 * На вложенной спеке (spec.request, а значит spec.prompt === undefined) здесь и рождается
 * живая ошибка заказчика; на плоской — активация проходит.
 */
function flatHost(spec, calls) {
  calls.push(spec);
  const hasText = spec.prompt.some((part) => part && part.type === 'text' && String(part.text || '').trim());
  if (!hasText) throw new Error('хост: в spec.prompt нет текста задания');
  if (typeof spec.cwd !== 'string' || spec.cwd.length === 0) throw new Error('хост: нет spec.cwd');
  return activation('child-1', REPORT_BODY);
}

function makeSubagents(calls) {
  return {
    calls,
    getProvider(name) { return { name, capabilities: { agentOptions: true } }; },
    async startActivation(spec) { return flatHost(spec, calls); },
  };
}

function scheduledGraph() {
  return {
    version: 1,
    models: { work: { provider: 'opencode', model: 'deepseek-v4.1-flash' } },
    nodes: [
      { id: 'coordinator', role: 'координатор', model: 'work' },
      { id: 'critic', role: 'критик', model: 'work', brief: 'разбирает итоги дня', schedule: { at: '09:00', timeZone: 'Europe/Moscow' } },
    ],
    edges: [{ from: 'critic', to: 'coordinator', kind: 'report' }],
  };
}

await test('0597: активация получает плоскую спеку — prompt/cwd/parent/delivery', async () => {
  const dir = makeProject(scheduledGraph());
  const calls = [];
  const parent = { id: 'parent-1' };
  const scheduler = createScheduler({
    runtime: makeRuntime(dir),
    getSubagents: () => makeSubagents(calls),
    getParent: () => parent,
    now: () => at(FIRST),
  });

  await scheduler.tick(at(FIRST));
  const launched = await scheduler.tick(at(WINDOW));
  const criticCalls = () => calls.filter((call) => String((call && call.label) || '').startsWith('критик:'));
  assert.equal(criticCalls().length, 1, 'одна активация узла');

  const spec = criticCalls()[0];
  assert.ok(spec && Array.isArray(spec.prompt),
    'спека ушла вложенной: хост читает spec.prompt и упал бы «' + NESTED_ERROR + '»');
  assert.ok(spec.prompt.some((part) => part.type === 'text' && /critic|критик/iu.test(String(part.text))),
    'prompt — массив частей с текстом задания');
  assert.equal(spec.cwd, path.resolve(dir), 'cwd — строка корня воркспейса');
  assert.equal(typeof spec.parent, 'object', 'parent — объект');
  assert.equal(spec.parent.id, 'parent-1', 'parent — тот же живой агент');
  assert.equal(spec.delivery, 'caller', 'доставка — вызывающему');

  /* (б) маршрут узла: provider и model в agentOptions на верхнем уровне. */
  assert.deepEqual(spec.agentOptions, { provider: 'opencode', model: 'deepseek-v4.1-flash' });

  /* (в) алиаса request нет: ни перечислимого, ни скрытого — ни в одной спеке. */
  for (const call of calls) {
    assert.equal('request' in call, false, 'поля request в спеке нет: ' + String(call.label));
    assert.ok(!Object.keys(call).includes('request'), 'и среди ключей тоже: ' + Object.keys(call).join(','));
  }
  assert.equal(Object.keys(spec).filter((key) => key === 'parent').length, 1, 'parent ровно один раз');
  assert.equal(launched.length, 1, 'окно запущено');

  /* (д) второй тик того же окна не рождает второй активации узла. */
  const before = calls.length;
  assert.deepEqual(await scheduler.tick(at(WINDOW)), []);
  assert.equal(criticCalls().length, 1, 'второго запуска узла нет');
  assert.equal(calls.length, before, 'новых активаций нет');
});

await test('0597: фейковый хост падает на вложенной форме — возврат request не проскочит', () => {
  const nested = { request: { cwd: '/tmp', prompt: [{ type: 'text', text: 'x' }] } };
  const calls = [];
  assert.throws(() => flatHost(nested, calls), (error) => {
    assert.equal(error.message, NESTED_ERROR, 'та же живая ошибка: ' + error.message);
    return true;
  });
  assert.equal(calls.length, 1, 'вложенную спеку хост получил до падения');
});

for (const failure of failures) {
  console.error('FAIL ' + failure.name + ': ' + (failure.error && failure.error.message));
}
if (failures.length > 0) {
  console.error('SCHEDULER ACTIVATION SPEC FAILED: ' + failures.length + ' из ' + (passed + failures.length));
  process.exit(1);
}
console.log('SCHEDULER ACTIVATION SPEC OK: ' + passed + '/' + passed);
