/**
 * Задание 0793: consent 1.2.0 runtime.
 *
 * Проверяет (только temp /tmp/pg-0793-worker/, без live store и сети):
 * D1 — локальный Structure Inventory (inventoryNodesLocal/панель) работает
 *      без FT-consent, читает host-target/локальный snapshot; FT-вызов
 *      inventoryNodes остаётся consent-gated (consent-required/revoked/
 *      target-not-allowed);
 * D2 — owner install-consent store под temp plugin-store: new/existing,
 *      один install prompt, grant/decline/revoke, persistence, standing
 *      consent 1.2.0 без TTL, FT-хуки default false;
 * D3 — additive standing-валидация в node-consent.js; 1.1.0 TTL сохранён;
 * D4 — /api/graph ownerConsent, POST /api/owner-consent (owner-only,
 *      без браузерных scope/targets/identity).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';

import {
  CONSENT_ERRORS,
  consentState,
  createHostConsent,
  selectConsent,
  validateConsentRecord,
} from '../lib/node-consent.js';
import {
  OWNER_CONSENT_ERRORS,
  STANDING_NODE_METADATA_SCOPE,
  createOwnerConsentStore,
} from '../lib/owner-consent.js';
import {
  createInventoryService,
} from '../lib/structure-inventory-service.js';
import { inventoryPanelFor } from '../lib/api/inventory-panel.js';
import { API_PREFIX, createGraphRuntime, createWebHandler } from '../lib/api.js';
import {
  handleOwnerConsentPost,
  ownerConsentAction,
} from '../lib/api/router-panel.js';
import { artifactSha256, templateSha256 } from '../lib/node-inventory.js';

const BASE = '/tmp/pg-0793-worker';
const NOW = '2026-12-25T10:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const WORKSPACE = 'ws-local';
const DEPARTMENT = 'example-department';
const VERSION = ['1', '2', '0'].join('.');
const SHA = 'a'.repeat(64);
const TEMPLATE = { nodes: [{ id: 'analyst', classId: 'analyst' }], edges: [] };
const ARTIFACT = Buffer.from('artifact-bytes-0793', 'utf8');
const PROMPT = 'Аналитик: проверь факты.';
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

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function freshDir(name) {
  const dir = path.join(BASE, name);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function standingFixture(overrides = {}) {
  return {
    consentId: 'consent-standing-0001',
    departmentId: DEPARTMENT,
    pluginVersion: VERSION,
    artifactSha256: SHA,
    structureContract: 1,
    mode: 'standing',
    standing: true,
    targetSet: 'host-local',
    scope: clone(STANDING_NODE_METADATA_SCOPE),
    actions: ['read-only-analysis'],
    model: { provider: 'deepseek', model: 'deepseek-v4.1-flash', reasoningEffort: 'medium' },
    estimate: { tokens: 40000, cost: 0.1, currency: 'USD' },
    status: 'granted',
    at: '2026-12-25T10:00:00.000Z',
    by: 'owner-0001',
    revokedAt: null,
    reason: 'install-level standing consent for nodeMetadata',
    idempotencyKey: 'standing-consent-1.2.0',
    ...overrides,
  };
}

function ordinaryConsent(overrides = {}) {
  return {
    consentId: 'consent-ordinary-1',
    departmentId: DEPARTMENT,
    pluginVersion: '1.1.0',
    artifactSha256: SHA,
    structureContract: 1,
    scope: {
      tasks: true, workflowArtifacts: true, handover: true, anchors: true, releases: true,
      git: true, exchangeLetters: true, sessions: false, rawSessions: false,
      credentials: false, foreignWorkspaces: false, externalTraining: false,
      nodeMetadata: true, nodePrompts: false, nodeRuns: false,
    },
    targets: [{ workspace: WORKSPACE }],
    actions: ['read-only-analysis'],
    model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    estimate: { tokens: 100, cost: 0, currency: 'USD' },
    status: 'granted',
    at: '2026-12-25T09:00:00.000Z',
    by: 'host-session',
    expiresAt: '2026-12-26T09:00:00.000Z',
    reason: 'read-only analysis',
    idempotencyKey: 'ordinary-1',
    ...overrides,
  };
}

function actorContext(overrides = {}) {
  return {
    sessionId: 'host-session',
    runId: 'host-run',
    nodeId: 'worker-1',
    classId: 'worker',
    department: DEPARTMENT,
    scope: 'read-only',
    resolvedBy: 'host',
    ...overrides,
  };
}

function makeStore(dir, options = {}) {
  return createOwnerConsentStore({
    storeDir: dir,
    pluginVersion: VERSION,
    artifactSha256: SHA,
    departmentId: DEPARTMENT,
    model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    estimate: { tokens: 100, cost: 0, currency: 'USD' },
    ownerIdentity: 'owner-test',
    now: () => new Date(NOW_MS),
    ...options,
  });
}

function sourceFixture(overrides = {}) {
  return {
    workspace: WORKSPACE,
    generatedAt: NOW,
    library: [{
      departmentId: DEPARTMENT,
      departmentVersion: VERSION,
      nodeId: 'analyst',
      classId: 'analyst',
      role: 'analyst',
      prompt: PROMPT,
      model: 'deepseek-v4.1-flash',
      agentPreset: 'readOnly',
      template: TEMPLATE,
      artifact: ARTIFACT,
    }],
    installedRecords: [{
      workspace: WORKSPACE,
      version: VERSION,
      baseline: { departmentId: DEPARTMENT, departmentVersion: VERSION },
      overrides: {},
      templateSha256: templateSha256(TEMPLATE),
      artifactSha256: artifactSha256(ARTIFACT),
      folder: 'departments/example-department',
      uid: 'example-node-1',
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

function fakeResponse() {
  return {
    status: 0,
    body: null,
    writableEnded: false,
    writeHead(status) { this.status = status; },
    end(body) {
      this.body = JSON.parse(String(body));
      this.writableEnded = true;
    },
  };
}

function invoke(handler, method, url, body) {
  const res = fakeResponse();
  const req = Readable.from(body === undefined ? [] : [Buffer.from(String(body))]);
  req.method = method;
  req.url = url;
  req.socket = { remoteAddress: '127.0.0.1' };
  return Promise.resolve(handler(req, res)).then(() => res);
}

async function main() {
  fs.rmSync(BASE, { recursive: true, force: true });
  fs.mkdirSync(BASE, { recursive: true });
  try {
    /* ------------------------------------------------------------ */
    /* 1. D3: additive standing-валидация и 1.1.0-совместимость       */
    /* ------------------------------------------------------------ */

    await test('D3: standing 1.2.0 валиден, standing-мутации отклоняются', () => {
      assert.deepEqual(validateConsentRecord(standingFixture()), { ok: true, errors: [] });
      assert.equal(validateConsentRecord(standingFixture({
        revokedAt: '2026-12-26T10:00:00.000Z',
        revokedBy: 'owner-0001',
      })).ok, true, 'revokedAt/revokedBy допустимы для standing');

      const bad = [
        { name: 'missing revokedAt', value: (() => { const v = standingFixture(); delete v.revokedAt; return v; })() },
        { name: 'bad targetSet', value: standingFixture({ targetSet: 'explicit-targets' }) },
        { name: 'expiresAt', value: standingFixture({ expiresAt: '2026-12-26T10:00:00.000Z' }) },
        { name: 'targets', value: standingFixture({ targets: [{ workspace: WORKSPACE }] }) },
        { name: 'status revoked', value: standingFixture({ status: 'revoked' }) },
        { name: 'mode request', value: standingFixture({ mode: 'request' }) },
        { name: 'bad revokedAt', value: standingFixture({ revokedAt: 'not-a-time' }) },
        { name: 'nodePrompts true', value: standingFixture({ scope: { ...STANDING_NODE_METADATA_SCOPE, nodePrompts: true } }) },
        { name: 'nodeRuns true', value: standingFixture({ scope: { ...STANDING_NODE_METADATA_SCOPE, nodeRuns: true } }) },
        { name: 'tasks true', value: standingFixture({ scope: { ...STANDING_NODE_METADATA_SCOPE, tasks: true } }) },
        { name: 'sessions true', value: standingFixture({ scope: { ...STANDING_NODE_METADATA_SCOPE, sessions: true } }) },
        { name: 'foreign true', value: standingFixture({ scope: { ...STANDING_NODE_METADATA_SCOPE, foreignWorkspaces: true } }) },
        { name: 'nodeMetadata false', value: standingFixture({ scope: { ...STANDING_NODE_METADATA_SCOPE, nodeMetadata: false } }) },
      ];
      for (const row of bad) {
        assert.equal(validateConsentRecord(row.value).ok, false, row.name);
      }
      const noMetadata = standingFixture();
      delete noMetadata.scope.nodeMetadata;
      assert.equal(validateConsentRecord(noMetadata).ok, false, 'standing требует nodeMetadata');
    });

    await test('D3: обычные 1.1.0 consent и TTL остаются валидными', () => {
      assert.equal(validateConsentRecord(ordinaryConsent()).ok, true);
      const withoutExpiry = ordinaryConsent();
      delete withoutExpiry.expiresAt;
      assert.equal(validateConsentRecord(withoutExpiry).ok, false, 'ordinary требует expiresAt');
      assert.equal(validateConsentRecord(ordinaryConsent({ targetSet: 'host-local' })).ok, false,
        'ordinary запрещает targetSet');
      assert.equal(validateConsentRecord(ordinaryConsent({ standing: false, mode: 'request' })).ok, true,
        'явный request-mode валиден');

      const created = createHostConsent({
        consentId: 'consent-ttl',
        departmentId: DEPARTMENT,
        pluginVersion: '1.1.0',
        artifactSha256: SHA,
        model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
        estimate: { tokens: 1, cost: 0, currency: 'USD' },
        by: 'host-session',
        reason: 'ttl check',
        idempotencyKey: 'ttl-1',
        scope: { nodeMetadata: true },
        targets: [{ workspace: WORKSPACE }],
      }, { now: NOW_MS, ttlMs: 3600000 });
      assert.equal(created.ok, true);
      assert.equal(created.consent.expiresAt, '2026-12-25T11:00:00.000Z');
      assert.equal(consentState(created.consent, NOW_MS), 'active');
      assert.equal(consentState(created.consent, NOW_MS + 3600001), 'expired');
    });

    await test('D3: standing состояние/выбор consent по host-local allowlist', () => {
      const active = standingFixture();
      const target = { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' };
      assert.equal(consentState(active, NOW_MS), 'active');
      const chosen = selectConsent({
        consents: [active],
        actorContext: actorContext(),
        target,
        now: NOW_MS,
        hostTargets: [{ workspace: WORKSPACE }],
      });
      assert.equal(chosen.ok, true);
      assert.equal(chosen.consentId, active.consentId);
      assert.equal(chosen.scope.nodeMetadata, true);
      assert.equal(chosen.scope.nodePrompts, false);

      const outside = selectConsent({
        consents: [active],
        actorContext: actorContext(),
        target: { workspace: 'other-workspace' },
        now: NOW_MS,
        hostTargets: [{ workspace: WORKSPACE }],
      });
      assert.equal(outside.ok, false);
      assert.equal(outside.code, CONSENT_ERRORS.TARGET_NOT_ALLOWED);

      const noAllowlist = selectConsent({
        consents: [active],
        actorContext: actorContext(),
        target,
        now: NOW_MS,
      });
      assert.equal(noAllowlist.ok, false);
      assert.equal(noAllowlist.code, CONSENT_ERRORS.TARGET_NOT_ALLOWED);

      const revoked = standingFixture({ revokedAt: '2026-12-25T10:30:00.000Z', revokedBy: 'owner-0001' });
      assert.equal(consentState(revoked, NOW_MS), 'revoked');
      const denied = selectConsent({
        consents: [revoked],
        actorContext: actorContext(),
        target,
        now: NOW_MS,
        hostTargets: [{ workspace: WORKSPACE }],
      });
      assert.equal(denied.ok, false);
      assert.equal(denied.code, CONSENT_ERRORS.CONSENT_REVOKED);
    });

    /* ------------------------------------------------------------ */
    /* 2. D2: owner store new/existing, grant/decline/revoke        */
    /* ------------------------------------------------------------ */

    await test('D2: новая установка — новый store, install prompt и persist', async () => {
      const dir = freshDir('owner-new');
      const store = makeStore(dir);
      const initial = store.snapshot();
      assert.equal(initial.installMode, 'new');
      assert.equal(initial.status, 'prompt');
      assert.equal(initial.needsPrompt, true);
      assert.equal(initial.consent, null);
      assert.equal(initial.ftActive, false, 'FT-хук по умолчанию false');
      assert.equal(initial.isFtActive, false);
      assert.equal(fs.existsSync(path.join(dir, 'owner-consent.json')), true);
      assert.equal(fs.readdirSync(dir).some((name) => name.includes('.tmp-')), false,
        'атомарная запись без temp-хвостов');

      const declined = await store.decline({});
      assert.equal(declined.ok, true);
      assert.equal(declined.declined, true);
      assert.equal(declined.snapshot.status, 'declined');
      assert.equal(declined.snapshot.needsPrompt, false);
      const againDecline = await store.decline({});
      assert.equal(againDecline.ok, true);
      assert.equal(againDecline.replayed, true, 'отказ сохраняется, повторно не спрашиваем');

      const fresh = makeStore(dir);
      const persisted = fresh.snapshot();
      assert.equal(persisted.installMode, 'new');
      assert.equal(persisted.status, 'declined');
      assert.equal(persisted.needsPrompt, false);
      assert.equal(persisted.declinedBy, 'owner-test');
      assert.equal(Array.isArray(fresh.listConsents()) && fresh.listConsents().length, 0);
    });

    await test('D2: grant создаёт standing 1.2.0 consent; revoke немедленный и без prompt', async () => {
      const dir = freshDir('owner-grant');
      const store = makeStore(dir);
      await store.snapshot();
      await store.decline({});

      const granted = await store.grant({});
      assert.equal(granted.ok, true);
      assert.equal(granted.replayed, false);
      const record = granted.consent;
      assert.equal(validateConsentRecord(record).ok, true);
      assert.equal(record.mode, 'standing');
      assert.equal(record.standing, true);
      assert.equal(record.targetSet, 'host-local');
      assert.equal(record.status, 'granted');
      assert.equal(record.revokedAt, null);
      assert.equal(Object.hasOwn(record, 'expiresAt'), false, 'standing без TTL');
      assert.equal(Object.hasOwn(record, 'targets'), false, 'standing не задаёт targets');
      assert.equal(record.by, 'owner-test');
      assert.equal(record.at, NOW);
      assert.equal(record.scope.nodeMetadata, true);
      assert.equal(record.scope.nodePrompts, false);
      assert.equal(record.scope.nodeRuns, false);
      assert.equal(record.scope.sessions, false);
      assert.equal(record.scope.rawSessions, false);
      assert.equal(record.scope.credentials, false);
      assert.equal(record.scope.foreignWorkspaces, false);
      assert.equal(record.scope.externalTraining, false);
      assert.equal(record.scope.tasks, false);
      assert.equal(granted.snapshot.status, 'granted');
      assert.equal(granted.snapshot.needsPrompt, false);

      const fresh = makeStore(dir);
      assert.equal(fresh.snapshot().status, 'granted');
      assert.equal(fresh.listConsents().length, 1);
      assert.equal(fresh.listConsents()[0].consentId, record.consentId);

      const revoked = await store.revoke({});
      assert.equal(revoked.ok, true);
      assert.equal(revoked.revoked, true);
      assert.equal(revoked.consent.revokedAt, NOW);
      assert.equal(revoked.consent.revokedBy, 'owner-test');
      assert.equal(revoked.snapshot.status, 'revoked');
      assert.equal(revoked.snapshot.consentState, 'revoked');
      assert.equal(revoked.snapshot.needsPrompt, false, 'revoke не запускает новый prompt');
      assert.equal(consentState(revoked.consent, NOW_MS), 'revoked');

      const afterRestart = makeStore(dir);
      assert.equal(afterRestart.snapshot().status, 'revoked');
      assert.equal(afterRestart.listConsents()[0].revokedAt, NOW);
      assert.equal(consentState(afterRestart.listConsents()[0], NOW_MS), 'revoked');

      const restored = await afterRestart.grant({});
      assert.equal(restored.ok, true);
      assert.equal(restored.replayed, false);
      assert.equal(restored.consent.revokedAt, null);
      assert.equal(restored.snapshot.status, 'granted');
    });

    await test('D2: существующая установка без FT не получает prompt; с FT — один prompt', async () => {
      const dir = freshDir('owner-existing');
      fs.mkdirSync(path.join(dir, 'runs'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'runs', 'journal.jsonl'), '{}\n');
      let ft = false;
      const store = makeStore(dir, { isFtActive: () => ft });
      const initial = store.snapshot();
      assert.equal(initial.installMode, 'existing');
      assert.equal(initial.status, 'not-required');
      assert.equal(initial.needsPrompt, false);
      assert.equal(initial.consent, null);
      assert.equal(initial.ftActive, false);

      ft = true;
      const activated = store.snapshot();
      assert.equal(activated.status, 'prompt');
      assert.equal(activated.needsPrompt, true);
      assert.equal(activated.consent, null, 'FT не получает self-grant');
      assert.equal(activated.ftActive, true);

      const declined = await store.decline({});
      assert.equal(declined.snapshot.status, 'declined');
      assert.equal(declined.snapshot.needsPrompt, false);
      const still = makeStore(dir, { isFtActive: () => true });
      assert.equal(still.snapshot().status, 'declined');
      assert.equal(still.snapshot().needsPrompt, false, 'повторный prompt после отказа запрещён');
      assert.equal(still.listConsents().length, 0);

      const granted = await store.grant({});
      assert.equal(granted.ok, true);
      assert.equal(granted.consent.standing, true);
      assert.equal(granted.snapshot.status, 'granted');
    });

    await test('D2: FT-активация из getFtActivation; по умолчанию false', async () => {
      const dir = freshDir('owner-ft-default');
      const off = makeStore(dir);
      assert.equal(off.snapshot().ftActive, false);
      assert.equal(off.getFtActivation().active, false);

      const dir2 = freshDir('owner-ft-hook');
      fs.mkdirSync(path.join(dir2, 'existing-data'));
      const on = makeStore(dir2, { getFtActivation: () => ({ active: true }) });
      assert.equal(on.snapshot().ftActive, true);
      assert.equal(on.snapshot().status, 'prompt');
    });

    /* ------------------------------------------------------------ */
    /* 3. D1: локальный Inventory без FT-consent, FT gate           */
    /* ------------------------------------------------------------ */

    await test('D1: inventoryNodesLocal читает host-target без consent; метод не в FT methods', async () => {
      const target = { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' };
      const runtime = {
        getInventoryPanelTarget: () => target,
        getInventoryConsents: () => [],
      };
      const service = makeService(runtime);
      assert.equal(typeof service.inventoryNodesLocal, 'function');
      assert.equal(service.methods.includes('inventoryNodesLocal'), false);
      assert.equal(Object.keys(service).includes('inventoryNodesLocal'), false,
        'host-only метод не попадает в enumerable/FT-поверхность');

      const local = await service.inventoryNodesLocal();
      assert.equal(local.ok, true);
      assert.equal(local.inventory.workspace, WORKSPACE);
      assert.equal(local.inventory.nodes.length, 1);
      assert.equal(local.inventory.nodes[0].nodeId, 'analyst');

      const forged = await service.inventoryNodesLocal({
        target: { workspace: 'other-workspace' },
        actorContext: actorContext(),
        consentId: 'forged-consent',
        scope: { foreignWorkspaces: true },
      });
      assert.equal(forged.ok, true, 'request не является authority/не ломает local read');
      assert.equal(forged.inventory.workspace, WORKSPACE);

      const denied = await service.inventoryNodes({
        target,
        actorContext: actorContext(),
        consentId: 'forged-consent',
      });
      assert.equal(denied.ok, false);
      assert.equal(denied.code, CONSENT_ERRORS.CONSENT_REQUIRED, 'FT-путь consent-gated');
      assert.equal(Object.hasOwn(denied, 'inventory'), false);
    });

    await test('D1: панель использует локальный путь и работает без FT-consent', async () => {
      const target = { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' };
      let ftCalls = 0;
      const runtime = {
        getInventoryPanelTarget: () => target,
        getInventoryConsents: () => [],
        inventoryService: null,
      };
      const service = makeService(runtime);
      service.inventoryNodes = async () => { ftCalls += 1; throw new Error('FT path must not be used'); };
      runtime.inventoryService = service;
      const dto = await inventoryPanelFor(runtime);
      assert.equal(dto.state, 'ok');
      assert.equal(dto.nodes.length, 1);
      assert.equal(dto.nodes[0].nodeId, 'analyst');
      assert.equal(ftCalls, 0, 'панель не вызывает consent-gated inventoryNodes');
    });

    await test('D1: standing consent открывает FT-путь на host-local target, revoke закрывает', async () => {
      const dir = freshDir('gate-standing');
      const store = makeStore(dir);
      await store.grant({});
      const target = { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' };
      const runtime = {
        inventoryPanelTarget: target,
        getInventoryConsents: () => store.listConsents(),
        getInventoryActorContext: () => actorContext(),
      };
      const service = makeService(runtime);
      const granted = await service.inventoryNodes({ target });
      assert.equal(granted.ok, true);
      assert.equal(granted.inventory.nodes.length, 1);

      const outside = await service.inventoryNodes({ target: { workspace: 'other-workspace' } });
      assert.equal(outside.ok, false);
      assert.equal(outside.code, CONSENT_ERRORS.TARGET_NOT_ALLOWED);

      await store.revoke({});
      const revoked = await service.inventoryNodes({ target });
      assert.equal(revoked.ok, false);
      assert.equal(revoked.code, CONSENT_ERRORS.CONSENT_REVOKED);
      assert.equal(Object.hasOwn(revoked, 'inventory'), false);
      const localAfterRevoke = await service.inventoryNodesLocal();
      assert.equal(localAfterRevoke.ok, true, 'revoke не ломает локальный Structure Inventory');
    });

    await test('D1/D3: обычный 1.1.0 consent с TTL по-прежнему проходит gate', async () => {
      const ordinary = createHostConsent({
        consentId: 'consent-1.1.0',
        departmentId: DEPARTMENT,
        pluginVersion: '1.1.0',
        artifactSha256: SHA,
        model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
        estimate: { tokens: 100, cost: 0, currency: 'USD' },
        by: 'host-session',
        reason: 'read-only analysis',
        idempotencyKey: 'ordinary-1',
        scope: { nodeMetadata: true },
        targets: [{ workspace: WORKSPACE }],
      }, { now: NOW_MS, ttlMs: 3600000 });
      assert.equal(ordinary.ok, true);
      const target = { workspace: WORKSPACE };
      const runtime = {
        getInventoryConsents: () => [ordinary.consent],
        getInventoryActorContext: () => actorContext(),
      };
      const service = makeService(runtime);
      const answer = await service.inventoryNodes({ target });
      assert.equal(answer.ok, true);
      assert.equal(answer.inventory.nodes.length, 1);

      const expiredRuntime = {
        getInventoryConsents: () => [ordinary.consent],
        getInventoryActorContext: () => actorContext(),
      };
      const expiredService = createInventoryService({
        runtime: expiredRuntime,
        readSource: () => sourceFixture(),
        now: () => new Date(NOW_MS + 3600001),
      });
      const expired = await expiredService.inventoryNodes({ target });
      assert.equal(expired.ok, false);
      assert.equal(expired.code, CONSENT_ERRORS.CONSENT_EXPIRED);
    });

    /* ------------------------------------------------------------ */
    /* 4. D4: API snapshot / owner-only action                      */
    /* ------------------------------------------------------------ */

    await test('D4: ownerConsentAction owner-only и игнорирует браузерный scope', async () => {
      const dir = freshDir('api-action');
      const store = makeStore(dir);
      await store.snapshot();
      const runtime = { ownerConsent: store, isOwner: () => false };
      const denied = await ownerConsentAction(runtime, { action: 'grant' });
      assert.equal(denied.ok, false);
      assert.equal(denied.code, OWNER_CONSENT_ERRORS.ACTOR_FORBIDDEN);

      runtime.isOwner = () => true;
      const bad = await ownerConsentAction(runtime, { action: 'drop-database' });
      assert.equal(bad.ok, false);
      assert.equal(bad.code, OWNER_CONSENT_ERRORS.REQUEST_INVALID);

      const grant = await ownerConsentAction(runtime, {
        action: 'grant',
        reason: 'owner approved',
        scope: { sessions: true, rawSessions: true, credentials: true, foreignWorkspaces: true },
        targets: [{ workspace: 'other-workspace' }],
        actorContext: { sessionId: 'forged' },
        owner: 'forged-owner',
        consentId: 'forged-consent',
      });
      assert.equal(grant.ok, true);
      assert.equal(grant.action, 'grant');
      assert.equal(grant.consent.mode, 'standing');
      assert.equal(grant.consent.targetSet, 'host-local');
      assert.equal(grant.consent.by, 'owner-test', 'owner identity только host-side');
      assert.equal(grant.consent.scope.sessions, false);
      assert.equal(grant.consent.scope.rawSessions, false);
      assert.equal(grant.consent.scope.credentials, false);
      assert.equal(grant.consent.scope.foreignWorkspaces, false);
      assert.equal(Object.hasOwn(grant.consent, 'targets'), false);
      assert.equal(grant.ownerConsent.status, 'granted');

      const revoke = await ownerConsentAction(runtime, { action: 'revoke' });
      assert.equal(revoke.ok, true);
      assert.equal(revoke.ownerConsent.status, 'revoked');

      const wrongRuntime = { ownerConsent: null };
      const unavailable = await ownerConsentAction(wrongRuntime, { action: 'grant' });
      assert.equal(unavailable.ok, false);
      assert.equal(unavailable.code, 'owner-consent-unavailable');
    });

    await test('D4: GET /api/graph ownerConsent и POST /api/owner-consent', async () => {
      const storeDir = freshDir('api-store');
      const root = freshDir('api-root');
      fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
      fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
        version: 1,
        nodes: [{ id: 'coordinator', role: 'координатор' }],
        edges: [],
      }));
      const ownerStore = makeStore(storeDir);
      assert.equal(ownerStore.snapshot().installMode, 'new');
      const previousStore = process.env.DSH_PROJECT_GRAPH_STORE;
      process.env.DSH_PROJECT_GRAPH_STORE = storeDir;
      try {
        const runtime = createGraphRuntime({ roots: [root], me: 'structure' });
        runtime.ownerConsent = ownerStore;
        runtime.isOwner = () => true;
        const handler = createWebHandler(runtime);
        const query = '?root=' + encodeURIComponent(root);

        const graph = await invoke(handler, 'GET', API_PREFIX + '/api/graph' + query);
        assert.equal(graph.status, 200, JSON.stringify(graph.body));
        assert.equal(isRecord(graph.body.ownerConsent), true);
        assert.equal(graph.body.ownerConsent.installMode, 'new');
        assert.equal(graph.body.ownerConsent.status, 'prompt');
        assert.equal(graph.body.ownerConsent.needsPrompt, true);

        const declined = await invoke(handler, 'POST', API_PREFIX + '/api/owner-consent',
          JSON.stringify({ action: 'decline' }));
        assert.equal(declined.status, 200, JSON.stringify(declined.body));
        assert.equal(declined.body.ok, true);
        assert.equal(declined.body.ownerConsent.status, 'declined');

        const granted = await invoke(handler, 'POST', API_PREFIX + '/api/owner-consent',
          JSON.stringify({ action: 'grant', scope: { sessions: true }, targets: [{ workspace: 'other' }] }));
        assert.equal(granted.status, 200, JSON.stringify(granted.body));
        assert.equal(granted.body.ok, true);
        assert.equal(granted.body.consent.scope.sessions, false);

        const graphAfter = await invoke(handler, 'GET', API_PREFIX + '/api/graph' + query);
        assert.equal(graphAfter.body.ownerConsent.status, 'granted');
        assert.equal(graphAfter.body.ownerConsent.consent.targetSet, 'host-local');

        const revoked = await invoke(handler, 'POST', API_PREFIX + '/api/owner-consent',
          JSON.stringify({ action: 'revoke' }));
        assert.equal(revoked.status, 200, JSON.stringify(revoked.body));
        assert.equal(revoked.body.ok, true);
        assert.equal(revoked.body.ownerConsent.status, 'revoked');

        runtime.isOwner = () => false;
        const forbidden = await invoke(handler, 'POST', API_PREFIX + '/api/owner-consent',
          JSON.stringify({ action: 'grant' }));
        assert.equal(forbidden.status, 200);
        assert.equal(forbidden.body.ok, false);
        assert.equal(forbidden.body.code, OWNER_CONSENT_ERRORS.ACTOR_FORBIDDEN);

        const invalid = await invoke(handler, 'POST', API_PREFIX + '/api/owner-consent', '{bad');
        assert.equal(invalid.status, 400);
        assert.equal(invalid.body.code, 'request-invalid');
      } finally {
        if (previousStore === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
        else process.env.DSH_PROJECT_GRAPH_STORE = previousStore;
      }
    });

    await test('D4: handleOwnerConsentPost не обрабатывает чужие маршруты', async () => {
      const sent = [];
      const context = {
        runtime: {},
        req: {},
        res: {},
        rel: '/api/other',
        method: 'POST',
        sendJson: (...args) => sent.push(args),
        readJsonBody: async () => '',
      };
      assert.equal(await handleOwnerConsentPost(context), false);
      assert.equal(sent.length, 0);
    });
  } finally {
    fs.rmSync(BASE, { recursive: true, force: true });
  }
}

await main();

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(String(failure.error && failure.error.stack ? failure.error.stack : failure.error));
  }
  console.error('OWNER CONSENT 1.2.0 TEST FAILED: ' + failures.length + ' из ' + (passed.length + failures.length));
  process.exit(1);
}
console.log('OWNER CONSENT 1.2.0 TEST OK: ' + passed.length + '/' + (passed.length + failures.length));
