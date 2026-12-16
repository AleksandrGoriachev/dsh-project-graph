/**
 * 0538: выбор адресата и запуск через явный ctx.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { liveAgents, presencePick, spawnAddressee } from '../lib/exchange-agents-pass.js';
import { writeSessionPresence } from '../lib/exchange-presence.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

await test('0538: liveAgents на подставном ctx не бросает', () => {
  const list = [{ sessionId: 's1', running: true }];
  assert.deepEqual(liveAgents({ getAgents: () => ({ roots: () => list }) }), list);
  assert.deepEqual(liveAgents({ getAgents: () => null }), []);
  assert.deepEqual(liveAgents({ getAgents: () => { throw new Error('boom'); } }), []);
});

await test('0538: presencePick без presence — null, со свежим — сессия', () => {
  const root = temp('pg-0538-root-');
  const workspace = 'workflow';
  const now = Date.now();
  assert.equal(presencePick({}, root, workspace, [], now, ''), null);
  writeSessionPresence({ root, workspace, sessionId: 's-presence', now });
  const picked = presencePick({}, root, workspace, [{ sessionId: 's-presence', running: true }], now, '');
  assert.equal(picked.sessionId, 's-presence');
  assert.equal(picked.reason, 'presence');
});

await test('0538: spawnAddressee с мок-службой возвращает childId', async () => {
  let spec = null;
  const ctx = {
    providerName: 'spawn',
    getParent: () => ({ id: 'parent-1' }),
    getSubagents: () => ({
      startActivation: async (input) => { spec = input; return { childId: 'child-1' }; },
    }),
  };
  const result = await spawnAddressee(ctx, '/box/workflow', 'текст', '');
  assert.deepEqual(result, { childId: 'child-1', resumed: false });
  assert.equal(spec.request.cwd, '/box/workflow');
  assert.equal(spec.request.prompt[0].text, 'текст');
  assert.equal(spec.provider, 'spawn');
});

await test('0538: отказ службы не возвращает результат', async () => {
  const ctx = {
    providerName: 'spawn',
    getParent: () => ({ id: 'parent-1' }),
    getSubagents: () => ({ startActivation: async () => { throw new Error('отказ'); } }),
  };
  await assert.rejects(() => spawnAddressee(ctx, '/box/workflow', 'x', ''));
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE AGENTS PASS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE AGENTS PASS TEST OK: ' + passed + '/' + passed);
