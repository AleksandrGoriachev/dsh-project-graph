/**
 * 0788 — hotfix host-wiring: Cordis ctx без inject.
 *
 * В Cordis чтение неизвестного свойства ctx (например ctx.nodeInstallHost)
 * бросает «cannot get property ... without inject». Проводка не должна читать
 * такие свойства напрямую: ctx-источники берутся только через безопасный
 * ctx.get в try/catch, а необъявленные обращения (logger/provide) не должны
 * ронять apply. Тест эмулирует Cordis-подобный Proxy-ctx, который бросает на
 * любое отсутствующее свойство.
 */
import assert from 'node:assert/strict';

import {
  createNodeRuntimeHost,
  registerNodeRuntimeWiring,
} from '../lib/node-runtime-wiring.js';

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

const WORKSPACE = 'example-workspace';

/**
 * Cordis-подобный ctx: известны только явно заданные свойства; чтение любого
 * другого строкового свойства бросает, как это делает Cordis без inject.
 */
function makeCordisCtx({ services = {}, provide = true, logger = false, provideImpl } = {}) {
  const provided = new Map();
  const getCalls = [];
  const target = {
    get(name) {
      getCalls.push(name);
      return services[name];
    },
  };
  if (provide) {
    target.provide = (name, service) => {
      if (provideImpl) return provideImpl(name, service);
      if (provided.has(name)) throw new Error('duplicate service');
      provided.set(name, service);
      return () => provided.delete(name);
    };
  }
  if (logger) {
    target.logger = { warn: () => {} };
  }
  const ctx = new Proxy(target, {
    get(object, property, receiver) {
      if (typeof property === 'symbol') return Reflect.get(object, property, receiver);
      if (Object.hasOwn(object, property)) return Reflect.get(object, property, receiver);
      throw new Error('cannot get property "' + property + '" without inject');
    },
  });
  return { ctx, provided, getCalls };
}

function makeHost() {
  return {
    target: () => ({ workspace: WORKSPACE, consentId: 'consent-1', source: 'library' }),
    resolveActor: () => ({ actorId: 'owner-1', kind: 'owner', sessionId: 's', resolvedBy: 'host' }),
    isOwner: () => true,
    installedRecords: [],
    consents: [],
    library: () => [],
    catalog: () => [],
    getWorkspacePeers: () => ({}),
  };
}

/* 1. Прямое чтение неизвестного свойства ctx действительно бросает (эмуляция Cordis). */
await test('proxy-ctx: чтение ctx.nodeInstallHost без inject бросает', async () => {
  const { ctx } = makeCordisCtx({ services: { nodeInstallHost: makeHost() } });
  assert.throws(() => ctx.nodeInstallHost, /without inject/);
  assert.throws(() => ctx.nodeRuntimeHost, /without inject/);
});

/* 2. createNodeRuntimeHost не читает ctx-свойства напрямую и берёт источник через ctx.get. */
await test('createNodeRuntimeHost: ctx.get-источник читается, прямых чтений нет', async () => {
  const host = makeHost();
  const { ctx, getCalls } = makeCordisCtx({ services: { nodeInstallHost: host } });
  const runtimeHost = createNodeRuntimeHost({ runtime: {}, config: {}, ctx });
  assert.equal(runtimeHost.target().workspace, WORKSPACE);
  assert.equal(runtimeHost.isOwner(), true);
  assert.ok(getCalls.includes('nodeInstallHost'), 'ctx.get("nodeInstallHost") не вызывался');
});

/* 3. registerNodeRuntimeWiring не бросает и подключает все сервисы к runtime. */
await test('registerNodeRuntimeWiring: сервисы на runtime, ctx.get-источник работает', async () => {
  const { ctx, provided } = makeCordisCtx({ services: { nodeInstallHost: makeHost() } });
  const runtime = {};
  const wiring = registerNodeRuntimeWiring(ctx, runtime, {});
  assert.equal(typeof runtime.nodeInstallService.plan, 'function');
  assert.equal(typeof runtime.consentFlow.grant, 'function');
  assert.equal(typeof runtime.noticeFlow.notify, 'function');
  assert.equal(typeof runtime.nodeChangeService.propose, 'function');
  assert.equal(typeof runtime.releaseGate.plan, 'function');
  assert.equal(wiring.services.installService, runtime.nodeInstallService);
  assert.equal(wiring.services.consentFlow, runtime.consentFlow);
  assert.equal(wiring.services.noticeFlow, runtime.noticeFlow);
  assert.equal(wiring.services.nodeChangeService, runtime.nodeChangeService);
  assert.equal(wiring.services.releaseGate, runtime.releaseGate);
  assert.equal(runtime.getNodeInstallPanelTarget().workspace, WORKSPACE);
  assert.equal(provided.size, 3);
});

/* 4. ctx без provide и logger (оба бросают) не роняет apply. */
await test('ctx без provide/logger: apply не бросает', async () => {
  const { ctx } = makeCordisCtx({ services: {}, provide: false, logger: false });
  assert.throws(() => ctx.provide, /without inject/);
  assert.throws(() => ctx.logger, /without inject/);
  const runtime = {};
  const wiring = registerNodeRuntimeWiring(ctx, runtime, {});
  assert.equal(typeof runtime.nodeInstallService.plan, 'function');
  assert.equal(wiring.handles.length, 0);
});

/* 5. ctx.provide, который бросает при вызове, и logger, который бросает при чтении. */
await test('ctx.provide бросает, logger бросает: apply не бросает', async () => {
  const { ctx } = makeCordisCtx({
    services: { nodeInstallHost: makeHost() },
    provide: true,
    logger: false,
    provideImpl: () => { throw new Error('service already provided'); },
  });
  const runtime = {};
  const wiring = registerNodeRuntimeWiring(ctx, runtime, {});
  assert.equal(typeof runtime.nodeInstallService.plan, 'function');
  assert.equal(wiring.handles.length, 0);
  assert.equal(runtime.getNodeInstallPanelTarget().workspace, WORKSPACE);
});

/* 6. Совместимость: plain ctx с собственным nodeInstallHost по-прежнему читается. */
await test('plain ctx: собственный nodeInstallHost читается (совместимость C2)', async () => {
  const host = makeHost();
  const ctx = { nodeInstallHost: host };
  const runtimeHost = createNodeRuntimeHost({ runtime: {}, config: {}, ctx });
  assert.equal(runtimeHost.target().workspace, WORKSPACE);
  const runtime = {};
  registerNodeRuntimeWiring(ctx, runtime, {});
  assert.equal(runtime.getNodeInstallPanelTarget().workspace, WORKSPACE);
});

/* 7. Строгий Cordis: даже getOwnPropertyDescriptor бросает — apply не падает. */
await test('строгий proxy: getOwnPropertyDescriptor бросает, apply не бросает', async () => {
  const host = makeHost();
  const target = { get: (name) => (name === 'nodeInstallHost' ? host : undefined) };
  const ctx = new Proxy(target, {
    get(object, property, receiver) {
      if (typeof property === 'symbol') return Reflect.get(object, property, receiver);
      if (Object.hasOwn(object, property)) return Reflect.get(object, property, receiver);
      throw new Error('cannot get property "' + property + '" without inject');
    },
    getOwnPropertyDescriptor(object, property) {
      if (Object.hasOwn(object, property)) return Reflect.getOwnPropertyDescriptor(object, property);
      throw new Error('cannot inspect property "' + property + '" without inject');
    },
  });
  const runtime = {};
  const wiring = registerNodeRuntimeWiring(ctx, runtime, {});
  assert.equal(typeof runtime.nodeInstallService.plan, 'function');
  assert.equal(wiring.services.installService, runtime.nodeInstallService);
  assert.equal(runtime.getNodeInstallPanelTarget().workspace, WORKSPACE);
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
if (failures.length === 0) {
  console.log('NODE WIRING CORDIS CTX TEST OK');
} else {
  console.log('NODE WIRING CORDIS CTX TEST FAILED: ' + passed + '/' + total);
}
process.exit(failures.length === 0 ? 0 : 1);
