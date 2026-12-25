#!/usr/bin/env node
/**
 * Задание 0796 — локальная панель установки: host-валидированный workspace
 * из текущего graph root, host-only read-only snapshot без FT-consent/actor.
 *
 * Доказываем: (1) inventoryLocal/listLibraryLocal — host-only методы (не
 * входят в methods, не резолвят actor и не читают actor/consent/scope/target
 * из запроса); (2) панель без host-target, но с localWorkspace и local-методами
 * отдаёт empty/ok, а не target-not-allowed; (3) без localWorkspace/local-методов
 * сохраняется прежний отказ; (4) host-target/FT/consent-путь не ослаблен;
 * (5) write/plan/approve/apply не получили локального обхода.
 *
 * Сеть, живой store и чужие воркспейсы не используются: сервисы собираются
 * на in-memory фикстурах, панель вызывает только их.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  nodeInstallPanelAction,
  nodeInstallPanelFor,
} from '../lib/api/node-install-panel.js';
import { INSTALL_ERRORS } from '../lib/node-install-core.js';
import { createNodeInstallService } from '../lib/node-install.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const ROUTER_PANEL = fs.readFileSync(path.join(REPO, 'lib', 'api', 'router-panel.js'), 'utf8');
const WORKSPACE = 'local-workspace';
const ABSENT = () => [];
const NO_ACTOR = async () => null;

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
    console.error('FAIL ' + name + ': ' + (error && error.message ? error.message : error));
  }
}

function localService(overrides = {}, actorCalls = []) {
  return createNodeInstallService({
    getInstalledRecords: ABSENT,
    getLibrary: ABSENT,
    getCatalog: ABSENT,
    getConsents: ABSENT,
    resolveActor: async ({ operation }) => {
      actorCalls.push(operation);
      return null;
    },
    ...overrides,
  });
}

function observe(service, calls) {
  const wrap = (name) => (...args) => {
    calls.push(name);
    return service[name](...args);
  };
  return {
    methods: service.methods,
    inventory: wrap('inventory'),
    listLibrary: wrap('listLibrary'),
    doctor: wrap('doctor'),
    inventoryLocal: wrap('inventoryLocal'),
    listLibraryLocal: wrap('listLibraryLocal'),
  };
}

function fakeService(calls) {
  return {
    async inventory(request) {
      calls.push(['inventory', request.workspace]);
      return { ok: false, code: 'consent-required', error: 'consent-required' };
    },
    async listLibrary(request) {
      calls.push(['listLibrary', request.workspace]);
      return { ok: true, entries: [] };
    },
    async inventoryLocal(request) {
      calls.push(['inventoryLocal', request.workspace]);
      return { ok: true, workspace: request.workspace, inventory: { nodes: [], libraryEntries: [] } };
    },
    async listLibraryLocal(request) {
      calls.push(['listLibraryLocal', request.workspace]);
      return { ok: true, entries: [] };
    },
  };
}

await test('сервис: local-методы host-only, не в methods и без actor/consent', async () => {
  const actorCalls = [];
  const service = localService({}, actorCalls);
  assert.equal(typeof service.inventoryLocal, 'function', 'inventoryLocal отсутствует');
  assert.equal(typeof service.listLibraryLocal, 'function', 'listLibraryLocal отсутствует');
  assert.equal(service.methods.includes('inventoryLocal'), false, 'inventoryLocal попал в methods');
  assert.equal(service.methods.includes('listLibraryLocal'), false, 'listLibraryLocal попал в methods');
  assert.ok(service.methods.includes('inventory') && service.methods.includes('listLibrary'),
    'контрактные read-методы пропали');
  assert.equal(Object.keys(service).includes('inventoryLocal'), false,
    'host-only метод виден в перечислении сервиса');
  assert.equal(Object.keys(service).includes('listLibraryLocal'), false,
    'host-only метод виден в перечислении сервиса');

  const inventory = await service.inventoryLocal({
    workspace: WORKSPACE,
    actorContext: { actorId: 'forged-actor' },
    actor: { actorId: 'forged-actor' },
    consentId: 'forged-consent',
    scope: { credentials: true },
    target: { workspace: 'foreign-workspace' },
  });
  assert.equal(inventory.ok, true, JSON.stringify(inventory));
  assert.equal(inventory.workspace, WORKSPACE);
  assert.deepEqual(inventory.inventory.nodes, []);
  assert.deepEqual(inventory.inventory.libraryEntries, []);

  const library = await service.listLibraryLocal({ workspace: WORKSPACE, actorId: 'forged' });
  assert.equal(library.ok, true, JSON.stringify(library));
  assert.equal(library.workspace, WORKSPACE);
  assert.deepEqual(library.entries, []);
  assert.deepEqual(actorCalls, [], 'local-метод резолвил actor');

  for (const bad of ['', '../etc', '/abs/path', 'a/b', 'C:\\\\x', 'a\\u0001b']) {
    const answer = await service.inventoryLocal({ workspace: bad });
    assert.equal(answer.ok, false, 'небезопасный workspace ' + JSON.stringify(bad) + ' принят');
    assert.equal(answer.code, INSTALL_ERRORS.REQUEST_INVALID);
  }
});

await test('панель: localWorkspace без target/actor — local snapshot/empty, не target-not-allowed', async () => {
  const calls = [];
  const runtime = {
    nodeInstallService: observe(localService(), calls),
  };
  const snapshot = await nodeInstallPanelFor(runtime, { localWorkspace: WORKSPACE });
  assert.equal(snapshot.state, 'empty', JSON.stringify(snapshot));
  assert.equal(snapshot.code, undefined, 'пустой local-снимок вернул код отказа');
  assert.equal(snapshot.workspace, WORKSPACE);
  assert.deepEqual(snapshot.installed, []);
  assert.deepEqual(snapshot.library, []);
  assert.deepEqual(calls, ['inventoryLocal', 'listLibraryLocal'],
    'панель должна использовать host-only local-методы');

  const invalid = await nodeInstallPanelFor(runtime, { localWorkspace: '../foreign' });
  assert.equal(invalid.code, 'target-not-allowed', 'путь/невалидный workspace принят как local');

  const localOnlyFake = {
    async inventoryLocal(request) {
      return { ok: true, workspace: request.workspace, inventory: { nodes: [], libraryEntries: [] } };
    },
    async listLibraryLocal() { return { ok: true, entries: [] }; },
  };
  const minimal = await nodeInstallPanelFor({ nodeInstallService: localOnlyFake }, { localWorkspace: WORKSPACE });
  assert.equal(minimal.state, 'empty', JSON.stringify(minimal));
  assert.equal(minimal.workspace, WORKSPACE);
});

await test('панель: local snapshot с library отдаёт ok и не зовёт FT-мишени', async () => {
  const calls = [];
  const real = localService({
    getLibrary: () => [{
      departmentId: 'example-department',
      departmentVersion: '1.3.0',
      nodeId: 'analyst',
      classId: 'analyst',
      role: 'analyst',
      model: 'deepseek-v4.1-flash',
      agentPreset: 'default',
      prompt: 'local snapshot prompt',
      templateSha256: 'a'.repeat(64),
      artifactSha256: 'a'.repeat(64),
    }],
  });
  const runtime = { nodeInstallService: observe(real, calls) };
  const snapshot = await nodeInstallPanelFor(runtime, { localWorkspace: WORKSPACE });
  assert.equal(snapshot.state, 'ok', JSON.stringify(snapshot));
  assert.equal(snapshot.workspace, WORKSPACE);
  assert.deepEqual(snapshot.library, [{
    departmentId: 'example-department',
    departmentVersion: '1.3.0',
    nodeId: 'analyst',
    classId: 'analyst',
    role: 'analyst',
  }]);
  assert.deepEqual(calls, ['inventoryLocal', 'listLibraryLocal']);
});

await test('панель: fake-сервис без local-методов сохраняет прежний отказ', async () => {
  const calls = [];
  const fake = {
    async inventory(request) {
      calls.push(['inventory', request]);
      return { ok: true, workspace: request.workspace, inventory: { nodes: [], libraryEntries: [] } };
    },
    async listLibrary() { return { ok: true, entries: [] }; },
  };
  const runtime = { nodeInstallService: fake };
  assert.equal((await nodeInstallPanelFor(runtime)).code, 'target-not-allowed');
  assert.equal((await nodeInstallPanelFor(runtime, { localWorkspace: WORKSPACE })).code,
    'target-not-allowed');
  assert.equal(calls.length, 0, 'fake-сервис вызван до проверки target/workspace');
});

await test('host-target/FT-путь: target сильнее local, consent-отказ не подменяется', async () => {
  const calls = [];
  const runtime = {
    nodeInstallService: fakeService(calls),
    nodeInstallPanelTarget: { workspace: 'example-workspace' },
  };
  const snapshot = await nodeInstallPanelFor(runtime, { localWorkspace: WORKSPACE });
  assert.equal(snapshot.state, 'error');
  assert.equal(snapshot.code, 'consent-required');
  assert.deepEqual(calls, [['inventory', 'example-workspace']],
    'при host-target панель обязана идти прежним FT-путём');
});

await test('действия: local не обходит actor/owner/consent и не меняет methods', async () => {
  const actorCalls = [];
  const service = localService({}, actorCalls);
  const localRuntime = { nodeInstallService: service };
  assert.equal((await nodeInstallPanelAction(localRuntime, {
    action: 'plan', operation: 'install', workspace: WORKSPACE,
  })).code, 'target-not-allowed', 'локальный action получил обход target');

  const runtime = {
    nodeInstallService: service,
    nodeInstallPanelTarget: { workspace: WORKSPACE },
  };
  assert.equal((await nodeInstallPanelAction(runtime, {
    action: 'plan', operation: 'install', workspace: WORKSPACE,
  })).code, INSTALL_ERRORS.ACTOR_REQUIRED);
  assert.equal((await nodeInstallPanelAction(runtime, {
    action: 'approve', planId: 'ipl-123',
  })).code, INSTALL_ERRORS.ACTOR_REQUIRED);
  assert.equal((await nodeInstallPanelAction(runtime, {
    action: 'apply', operation: 'install', planId: 'ipl-123', approvalId: 'iap-123',
  })).code, INSTALL_ERRORS.ACTOR_REQUIRED);
  for (const method of ['plan', 'approve', 'install', 'update', 'remove', 'rollbackInstalledRecord', 'doctor', 'inventory', 'listLibrary']) {
    const answer = await service[method]({
      workspace: WORKSPACE, operation: 'install', planId: 'ipl-123', approvalId: 'iap-123',
      idempotencyKey: 'test-key', departmentId: 'example-department', departmentVersion: '1.3.0', nodeId: 'analyst',
    });
    assert.equal(answer.ok, false, method + ' выполнился без actor');
    assert.equal(answer.code, INSTALL_ERRORS.ACTOR_REQUIRED, method + ' вернул ' + answer.code);
  }
  assert.equal(actorCalls.length > 0, true, 'actor-resolver не вызывался для действий');
});

await test('router-panel: localWorkspace — только из валидированного selection.root', async () => {
  assert.ok(ROUTER_PANEL.includes('nodeInstallPanelFor(runtime, { localWorkspace })'),
    'router-panel не передаёт localWorkspace в панель');
  assert.ok(ROUTER_PANEL.includes('path.basename(selection.root)'),
    'localWorkspace не берётся из host-валидированного root');
  assert.ok(ROUTER_PANEL.includes('isSafeWorkspaceId(localName)'),
    'basename root не валидируется перед передачей');
});

const total = passed + failures.length;
if (failures.length === 0) {
  console.log('LOCAL INSTALL PANEL TEST OK: ' + passed + '/' + total);
} else {
  console.error('LOCAL INSTALL PANEL TEST FAILED: ' + passed + '/' + total);
  process.exitCode = 1;
}
