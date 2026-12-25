/**
 * Задание 0795 — локальный Inventory без host-source: честный empty.
 *
 * Проверяет (без сети, live store и файловых операций):
 * - inventoryNodesLocal без host-source/workspace возвращает ok:true с пустым
 *   inventory {generatedAt, workspace, nodes:[], libraryEntries:[]} и не
 *   запрашивает FT-consent;
 * - inventoryPanelFor на таком ответе даёт state:'empty', а не error или
 *   inventory-unavailable, и не вызывает consent-gated inventoryNodes;
 * - при наличии host-source/workspace реальные узлы, library-записи и
 *   host-target фильтрация сохраняются;
 * - FT-путь inventoryNodes без consent остаётся отказом и не читает источник.
 */
import assert from 'node:assert/strict';

import { CONSENT_ERRORS } from '../lib/node-consent.js';
import { artifactSha256, templateSha256 } from '../lib/node-inventory.js';
import { createInventoryService } from '../lib/structure-inventory-service.js';
import { inventoryPanelFor } from '../lib/api/inventory-panel.js';

const NOW = '2026-12-25T10:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const WORKSPACE = 'ws-local';
const DEPARTMENT = 'example-department';
const VERSION = ['1', '2', '0'].join('.');
const PROMPT = 'Аналитик: проверь факты.';
const TEMPLATE = { nodes: [{ id: 'analyst', classId: 'analyst' }], edges: [] };
const ARTIFACT = Buffer.from('artifact-bytes-0795', 'utf8');
const CATALOG = [{ id: 'deepseek', models: ['deepseek-v4.1-flash'] }];

const passed = [];
const failures = [];

async function test(name, body) {
  try {
    await body();
    passed.push(name);
  } catch (error) {
    failures.push({ name, error });
  }
}

function libraryEntry(nodeId) {
  return {
    departmentId: DEPARTMENT,
    departmentVersion: VERSION,
    nodeId,
    classId: nodeId,
    role: nodeId,
    prompt: PROMPT,
    model: 'deepseek-v4.1-flash',
    agentPreset: 'readOnly',
    template: TEMPLATE,
    artifact: ARTIFACT,
  };
}

function sourceFixture(overrides = {}) {
  return {
    workspace: WORKSPACE,
    generatedAt: NOW,
    library: [libraryEntry('analyst'), libraryEntry('designer')],
    installedRecords: [{
      workspace: WORKSPACE,
      version: VERSION,
      baseline: { departmentId: DEPARTMENT, departmentVersion: VERSION },
      overrides: {},
      templateSha256: templateSha256(TEMPLATE),
      artifactSha256: artifactSha256(ARTIFACT),
    }],
    catalog: CATALOG,
    ...overrides,
  };
}

function makeService(runtime, source = sourceFixture()) {
  return createInventoryService({
    runtime,
    readSource: () => source,
    now: () => new Date(NOW_MS),
  });
}

async function main() {
  await test('no host-source: ok:true с пустым inventory, FT-consent не запрашивается', async () => {
    let consentReads = 0;
    const runtime = {
      getInventoryConsents: () => {
        consentReads += 1;
        return [];
      },
    };
    const service = createInventoryService({ runtime, now: () => new Date(NOW_MS) });
    const answer = await service.inventoryNodesLocal({
      target: { workspace: 'forged-workspace' },
      actorContext: { sessionId: 'forged' },
      consentId: 'forged-consent',
    });
    assert.equal(answer.ok, true);
    assert.equal(Object.hasOwn(answer, 'code'), false);
    assert.equal(Object.hasOwn(answer, 'error'), false);
    assert.equal(consentReads, 0, 'FT-consent для локального пути не читается');
    assert.deepEqual(Object.keys(answer.inventory).sort(),
      ['generatedAt', 'libraryEntries', 'nodes', 'workspace']);
    assert.equal(answer.inventory.generatedAt, NOW);
    assert.equal(answer.inventory.workspace, 'local');
    assert.deepEqual(answer.inventory.nodes, []);
    assert.deepEqual(answer.inventory.libraryEntries, []);
  });

  await test('host-source без workspace: empty и сохранённый generatedAt источника', async () => {
    const service = createInventoryService({
      runtime: {},
      readSource: () => ({ generatedAt: '2026-12-24T09:00:00.000Z', library: [] }),
      now: () => new Date(NOW_MS),
    });
    const answer = await service.inventoryNodesLocal();
    assert.equal(answer.ok, true);
    assert.equal(answer.inventory.generatedAt, '2026-12-24T09:00:00.000Z');
    assert.equal(answer.inventory.workspace, 'local');
    assert.deepEqual(answer.inventory.nodes, []);
    assert.deepEqual(answer.inventory.libraryEntries, []);
  });

  await test('панель: пустой local-ответ — state empty, не error и не inventory-unavailable', async () => {
    const runtime = {};
    const service = createInventoryService({ runtime, now: () => new Date(NOW_MS) });
    let ftCalls = 0;
    service.inventoryNodes = async () => {
      ftCalls += 1;
      throw new Error('FT path must not be used');
    };
    runtime.inventoryService = service;
    const dto = await inventoryPanelFor(runtime);
    assert.equal(dto.state, 'empty');
    assert.equal(dto.code, undefined);
    assert.equal(dto.workspace, 'local');
    assert.equal(dto.libraryEntryCount, 0);
    assert.equal(dto.nodes, undefined);
    assert.equal(ftCalls, 0, 'consent-gated inventoryNodes не вызывается');
    assert.equal(JSON.stringify(dto).includes('inventory-unavailable'), false);
  });

  await test('с host-source/workspace: узлы, libraryEntries и target-фильтр сохраняются', async () => {
    const runtime = {
      getInventoryPanelTarget: () => ({
        workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst',
      }),
    };
    const service = makeService(runtime);
    const local = await service.inventoryNodesLocal();
    assert.equal(local.ok, true);
    assert.equal(local.inventory.workspace, WORKSPACE);
    assert.equal(local.inventory.nodes.length, 1);
    assert.equal(local.inventory.nodes[0].nodeId, 'analyst');
    assert.equal(local.inventory.nodes[0].departmentId, DEPARTMENT);
    assert.equal(local.inventory.libraryEntries.length, 1);
    assert.equal(local.inventory.libraryEntries[0].nodeId, 'analyst');

    const all = await makeService({}).inventoryNodesLocal();
    assert.equal(all.ok, true);
    assert.equal(all.inventory.workspace, WORKSPACE);
    assert.deepEqual(all.inventory.nodes.map((node) => node.nodeId), ['analyst', 'designer']);
    assert.equal(all.inventory.libraryEntries.length, 2, 'без target libraryEntries не теряются');

    const forged = await service.inventoryNodesLocal({
      target: { workspace: 'forged-workspace', departmentId: 'forged-department' },
    });
    assert.equal(forged.ok, true);
    assert.equal(forged.inventory.workspace, WORKSPACE, 'request не является target-authority');
    assert.equal(forged.inventory.nodes.length, 1);
  });

  await test('панель с host-source: state ok и реальные узлы', async () => {
    const runtime = {
      getInventoryPanelTarget: () => ({ workspace: WORKSPACE }),
    };
    runtime.inventoryService = makeService(runtime);
    const dto = await inventoryPanelFor(runtime);
    assert.equal(dto.state, 'ok');
    assert.equal(dto.workspace, WORKSPACE);
    assert.equal(dto.nodes.length, 2);
    assert.deepEqual(dto.nodes.map((node) => node.nodeId), ['analyst', 'designer']);
    assert.equal(dto.libraryEntryCount, 2);
  });

  await test('FT inventoryNodes без consent — отказ, источник не читается', async () => {
    let sourceReads = 0;
    const service = createInventoryService({
      runtime: {},
      readSource: () => {
        sourceReads += 1;
        return sourceFixture();
      },
      now: () => new Date(NOW_MS),
    });
    const denied = await service.inventoryNodes({
      target: { workspace: WORKSPACE },
      actorContext: { sessionId: 'forged' },
      consentId: 'forged-consent',
    });
    assert.equal(denied.ok, false);
    assert.equal(denied.code, CONSENT_ERRORS.CONSENT_REQUIRED);
    assert.equal(Object.hasOwn(denied, 'inventory'), false);
    assert.equal(sourceReads, 0, 'до consent источник не читается');
  });
}

await main();

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(String(failure.error && failure.error.stack ? failure.error.stack : failure.error));
  }
  console.error('LOCAL INVENTORY EMPTY TEST FAILED: ' + failures.length + ' из '
    + (passed.length + failures.length));
  process.exit(1);
}
console.log('LOCAL INVENTORY EMPTY TEST OK: ' + passed.length + '/' + (passed.length + failures.length));
