/**
 * 0779 — generic minimal UI Structure: install/status/restart/needs-peer/
 * pending-confirmation/consent/notice.
 *
 * Проверяется чистый слой панели (состояния loading/empty/error/ok, ru/en,
 * aria/role, target/digest/approver/consequences, минимизация PII, запрет
 * прямым действиям) и host-мост: снимок и действия идут только через
 * structure.node-install.v1, consent-flow и notice-flow. actorContext,
 * consent/approval/scope/expiry из браузерного запроса не принимаются.
 * Живой store, чужие воркспейсы, сеть и файловые записи не используются.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  nodeInstallPanelAction,
  nodeInstallPanelFor,
} from '../lib/api/node-install-panel.js';
import { artifactSha256, templateSha256 } from '../lib/node-inventory.js';
import { createNodeInstallService } from '../lib/node-install.js';
import { createConsentFlow } from '../lib/node-consent-flow.js';
import { createNoticeFlow } from '../lib/node-notice.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CLIENT_SOURCE = fs.readFileSync(path.join(REPO, 'lib', 'client.js'), 'utf8');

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

function loadBundle() {
  let registered = null;
  const window = { __ModuleLoader__: { load: (entry) => { registered = entry; } } };
  const React = {
    createElement: (type, props, ...children) => ({
      type,
      props: props && typeof props === 'object' ? props : {},
      children: children.flat(Infinity),
    }),
    Component: class Component {
      constructor(props) { this.props = props; this.state = {}; }
      setState() {}
    },
  };
  const sandboxRequire = (id) => {
    if (id === 'react') return React;
    throw new Error('unexpected require: ' + id);
  };
  new Function('window', CLIENT_SOURCE)(window);
  assert.ok(registered, 'bundle did not call window.__ModuleLoader__.load');
  return registered.factory(sandboxRequire);
}

function walk(node, visit) {
  if (node === null || node === undefined) return;
  if (Array.isArray(node)) { for (const item of node) walk(item, visit); return; }
  if (typeof node !== 'object') { visit(node); return; }
  if (Object.hasOwn(node, 'type')) {
    visit(node);
    if (node.props) for (const value of Object.values(node.props)) walk(value, visit);
    if (node.children) walk(node.children, visit);
    return;
  }
  for (const value of Object.values(node)) walk(value, visit);
}

function textOf(node) {
  const parts = [];
  walk(node, (value) => {
    if (typeof value === 'string') parts.push(value);
    else if (value && typeof value === 'object' && Object.hasOwn(value, 'type')) {
      if (value.props && typeof value.props['aria-label'] === 'string') parts.push(value.props['aria-label']);
      if (value.props && typeof value.props.title === 'string') parts.push(value.props.title);
    }
  });
  return parts.join(' | ');
}

function elements(node) {
  const out = [];
  walk(node, (value) => {
    if (value && typeof value === 'object' && Object.hasOwn(value, 'type') && typeof value.type === 'string') out.push(value);
  });
  return out;
}

const HASH = 'a'.repeat(64);
const OTHER = 'b'.repeat(64);
const SECRETS = {
  prompt: 'SECRET_PROMPT_TEXT',
  raw: 'SECRET_RAW_SESSION',
  credentials: 'SECRET_CREDENTIALS',
  actor: 'SECRET_ACTOR_CONTEXT',
  path: 'SECRET_ABSOLUTE_PATH',
  token: 'TOK-1',
  extra: 'SECRET_EXTRA_FIELD',
};

function fixtureConsent(overrides = {}) {
  return {
    consentId: 'consent-1',
    departmentId: 'example-department',
    status: 'active',
    at: '2026-12-23T10:00:00.000Z',
    expiresAt: '2026-12-24T10:00:00.000Z',
    by: 'owner-1',
    scope: {
      tasks: true, workflowArtifacts: true, handover: true, anchors: true, releases: true, git: true,
      exchangeLetters: true, nodeMetadata: true, nodePrompts: false, nodeRuns: true,
      sessions: false, rawSessions: false, credentials: false, foreignWorkspaces: false, externalTraining: false,
    },
    ...overrides,
  };
}

function fixtureItem(overrides = {}) {
  return {
    workspace: 'example-workspace',
    departmentId: 'example-department',
    departmentVersion: '1.2.0',
    nodeId: 'analyst',
    classId: 'analyst',
    role: 'analyst',
    configSha256: HASH,
    status: 'needs-peer',
    needsPeer: true,
    missingPeers: ['curator'],
    recordStatus: 'pending',
    consentId: 'consent-1',
    consent: { ...fixtureConsent(), prompt: SECRETS.prompt, actorContext: SECRETS.actor, scope: { ...fixtureConsent().scope, extraFlag: true } },
    problems: ['needs-peer'],
    availableVersion: '1.3.0',
    prompt: SECRETS.prompt,
    rawSessions: SECRETS.raw,
    credentials: SECRETS.credentials,
    actorContext: { sessionId: SECRETS.actor },
    path: SECRETS.path,
    ...overrides,
  };
}

function fixtureSnapshot(overrides = {}) {
  return {
    state: 'ok',
    workspace: 'example-workspace',
    installed: [fixtureItem()],
    library: [
      { departmentId: 'example-department', departmentVersion: '1.3.0', nodeId: 'analyst', classId: 'analyst', role: 'analyst', prompt: SECRETS.prompt },
    ],
    notices: [
      { installNoteId: HASH, consentId: 'consent-1', departmentId: 'example-department', status: 'pending-confirmation', createdAt: '2026-12-23T11:00:00.000Z', createdBy: SECRETS.actor },
    ],
    restartRequired: true,
    ...overrides,
  };
}

function fixturePlan(overrides = {}) {
  return {
    planId: 'ipl-123',
    operation: 'install',
    planSha256: HASH,
    beforeSha256: null,
    afterSha256: OTHER,
    workspace: 'example-workspace',
    departmentId: 'example-department',
    departmentVersion: '1.3.0',
    source: 'library',
    consentId: 'consent-1',
    consentSha256: OTHER,
    installNoteId: HASH,
    needsPeer: true,
    missingPeers: ['curator'],
    consequences: ['writes-installed-record', 'owner-approval-required', 'needs-peer', 'single-notice', 'restart-required'],
    consent: fixtureConsent(),
    record: { status: 'pending', prompt: SECRETS.prompt, rawSessions: SECRETS.raw, path: SECRETS.path },
    prompt: SECRETS.prompt,
    ...overrides,
  };
}

const APPROVAL = {
  approvalId: 'iap-123',
  planId: 'ipl-123',
  planSha256: HASH,
  operation: 'install',
  approvedBy: { kind: 'owner', actorId: 'owner-1', sessionId: SECRETS.actor },
  approvedAt: '2026-12-23T11:01:00.000Z',
  expiresAt: '2026-12-23T11:31:00.000Z',
  status: 'approved',
  sessionId: SECRETS.actor,
};

function assertNoSecrets(value, where) {
  const serialized = JSON.stringify(value);
  for (const [name, secret] of Object.entries(SECRETS)) {
    assert.equal(serialized.includes(secret), false, where + ': утёк ' + name);
  }
}

function assertButtonsAccessible(node) {
  const buttons = elements(node).filter((item) => item.type === 'button');
  for (const button of buttons) {
    assert.equal(button.props.type, 'button', 'кнопка без type=button');
    const hasText = button.children.some((child) => typeof child === 'string' && child.length > 0);
    assert.ok(hasText || typeof button.props['aria-label'] === 'string', 'кнопка без доступного имени');
  }
}

/* ------------------------------------------------------------------ */
/* 1. Модель и рендер состояний                                        */
/* ------------------------------------------------------------------ */

await test('модель: loading/empty/error/ok, restart, needs-peer, pending-confirmation', () => {
  const bundle = loadBundle();
  const model = bundle.__nodeInstallModel;
  assert.equal(model({ lang: 'ru' }).state, 'error');
  assert.equal(model({ loading: true, lang: 'ru' }).state, 'loading');
  assert.equal(model({ snapshot: { state: 'empty' }, lang: 'ru' }).state, 'empty');
  const error = model({ snapshot: { state: 'error', code: 'consent-revoked' }, lang: 'ru' });
  assert.equal(error.state, 'error');
  assert.equal(error.code, 'consent-revoked');
  assert.match(error.message, /Согласие отозвано/u);
  const ok = model({ snapshot: fixtureSnapshot(), lang: 'ru' });
  assert.equal(ok.state, 'ok');
  assert.equal(ok.restartRequired, true);
  assert.equal(ok.items[0].status, 'needs-peer');
  assert.equal(ok.items[0].needsPeer, true);
  assert.deepEqual(ok.items[0].missingPeers, ['curator']);
  assert.equal(ok.notices[0].status, 'pending-confirmation');
  assert.equal(ok.library[0].nodeId, 'analyst');
  const en = model({ snapshot: fixtureSnapshot(), lang: 'en' });
  assert.match(en.text.title, /Structure node install/u);
  assert.equal(en.state, 'ok');
});

await test('рендер: aria/role, loading/empty/error/ok и доступные кнопки', () => {
  const bundle = loadBundle();
  const render = bundle.__nodeInstallPanelNode;
  const build = (input, options = {}) => {
    const model = bundle.__nodeInstallModel(input);
    return { model, node: render(model, options) };
  };
  const loading = build({ loading: true, lang: 'ru' });
  assert.equal(loading.node.props['data-node-install-panel'], '1');
  assert.equal(loading.node.props['aria-busy'], 'true');
  assert.equal(loading.node.props['aria-labelledby'], 'node-install-title');
  assert.ok(elements(loading.node).some((item) => item.props.role === 'status' && item.props['data-node-install-state'] === 'loading'));
  const error = build({ snapshot: { state: 'error', code: 'consent-required' }, lang: 'ru' });
  const alert = elements(error.node).find((item) => item.props.role === 'alert');
  assert.ok(alert, 'нет role=alert');
  assert.equal(alert.props['data-node-install-code'], 'consent-required');
  assert.match(textOf(error.node), /Нет действующего согласия/u);
  const empty = build({ snapshot: { state: 'empty' }, lang: 'ru' });
  assert.ok(elements(empty.node).some((item) => item.props['data-node-install-state'] === 'empty'));
  const ok = build({ snapshot: fixtureSnapshot(), plan: fixturePlan(), approval: APPROVAL, lang: 'ru' }, { onAction: () => {}, onRefresh: () => {} });
  const target = elements(ok.node).find((item) => item.props['data-node-install-target'] === 'example-workspace/example-department/analyst');
  assert.ok(target, 'нет строки target');
  assert.equal(target.props['data-node-install-status'], 'needs-peer');
  assert.ok(elements(ok.node).some((item) => item.props['data-node-install-restart'] === '1'));
  assert.ok(elements(ok.node).some((item) => item.props['data-node-install-notices'] === '1'));
  assert.ok(elements(ok.node).some((item) => item.props['data-node-install-plan'] === 'ipl-123'));
  assert.ok(elements(ok.node).some((item) => item.props['data-node-install-action'] === 'plan-apply'));
  const pending = build({ snapshot: fixtureSnapshot(), plan: fixturePlan(), lang: 'ru' }, { onAction: () => {} });
  assert.ok(elements(pending.node).some((item) => item.props['data-node-install-action'] === 'plan-approve'));
  assertButtonsAccessible(ok.node);
  const text = textOf(ok.node);
  for (const marker of ['planId', 'planSha256', 'after', 'scope', 'истекает', 'подтвердил', 'последствия']) {
    assert.ok(text.includes(marker), 'в DOM нет поля: ' + marker);
  }
});

await test('PII/запрещённые поля не попадают в модель и DOM', () => {
  const bundle = loadBundle();
  const model = bundle.__nodeInstallModel({ snapshot: fixtureSnapshot(), plan: fixturePlan(), approval: APPROVAL, lang: 'ru' });
  assertNoSecrets(model, 'model');
  const node = bundle.__nodeInstallPanelNode(model, { onAction: () => {} });
  const dom = textOf(node);
  for (const [name, secret] of Object.entries(SECRETS)) assert.equal(dom.includes(secret), false, 'DOM утёк ' + name);
  assert.equal(model.items[0].consent.scope.extraFlag, undefined, 'неизвестное scope-поле протащено');
  assert.equal(model.items[0].consent.scope.rawSessions, false);
  assert.equal(model.items[0].consent.prompt, undefined);
  assert.equal(model.items[0].actorContext, undefined);
  assert.equal(model.items[0].path, undefined);
});

await test('тема: новые стили используют только theme-tokens, без литеральных цветов', () => {
  const start = CLIENT_SOURCE.indexOf('const NODE_INSTALL_LOCALE = {');
  const end = CLIENT_SOURCE.indexOf('function edgeStroke(kind)');
  assert.ok(start > 0 && end > start);
  const block = CLIENT_SOURCE.slice(start, end);
  assert.equal(/#[0-9a-fA-F]{3,8}\b/u.test(block), false, 'в новых стилях есть литеральный цвет');
  assert.ok(block.includes('T.border1') && block.includes('T.danger'), 'нет theme-tokens панели');
});

/* ------------------------------------------------------------------ */
/* 2. Host-мост: снимок и trust boundaries                             */
/* ------------------------------------------------------------------ */

function fakeConsentFlow(consent = fixtureConsent(), calls = []) {
  return {
    async get(id) { calls.push(['consent-get', id]); return consent; },
    async state(id) { calls.push(['consent-state', id]); return 'active'; },
    async revoke(request) {
      calls.push(['consent-revoke', request]);
      return { ok: true, consentId: request.consentId, consent: { ...consent, status: 'revoked' }, revoked: true, replayed: false };
    },
    async grant() { calls.push(['consent-grant']); throw new Error('grant must not be called by panel'); },
  };
}

function fakeNoticeFlow(calls = []) {
  const notice = {
    installNoteId: HASH, consentId: 'consent-1', departmentId: 'example-department',
    dedupeKey: 'install-note:' + HASH, singleNotification: true,
    status: 'pending-confirmation', createdBy: 'owner-1', createdAt: '2026-12-23T11:00:00.000Z',
    rawSessions: SECRETS.raw,
  };
  return {
    list() { calls.push(['notice-list']); return [notice]; },
    async notify() { calls.push(['notice-notify']); throw new Error('panel must not notify'); },
    async send(request) { calls.push(['notice-send', request]); return { ok: true, notice: { ...notice, status: 'sent' }, emitted: true, replayed: false }; },
    async dismiss(request) { calls.push(['notice-dismiss', request]); return { ok: true, notice: { ...notice, status: 'dismissed' }, replayed: false }; },
  };
}

function fakeInstallService(calls = []) {
  return {
    async inventory(request) {
      calls.push(['inventory', request]);
      return {
        ok: true,
        workspace: request.workspace,
        inventory: {
          nodes: [{
            ...fixtureItem(),
            prompt: SECRETS.prompt, promptText: SECRETS.prompt, rawSessions: SECRETS.raw,
            credentials: SECRETS.credentials, actorContext: { sessionId: SECRETS.actor }, folder: SECRETS.path,
          }],
          libraryEntries: [{ departmentId: 'example-department', nodeId: 'analyst' }],
          generatedAt: '2026-12-23T12:00:00.000Z',
        },
      };
    },
    async listLibrary(request) {
      calls.push(['listLibrary', request]);
      return {
        ok: true,
        entries: [{ departmentId: 'example-department', departmentVersion: '1.3.0', nodeId: 'analyst', classId: 'analyst', role: 'analyst', prompt: SECRETS.prompt }],
      };
    },
    async doctor(request) {
      calls.push(['doctor', request]);
      return {
        ok: true,
        status: 'needs-peer',
        needsPeer: true,
        missingPeers: ['curator'],
        problems: [{ code: 'needs-peer', message: SECRETS.path }],
        record: { status: 'pending', consentId: 'consent-1', prompt: SECRETS.prompt, rawSessions: SECRETS.raw, folder: SECRETS.path },
      };
    },
    async plan(request) { calls.push(['plan', request]); return { ok: true, plan: fixturePlan() }; },
    async approve(request) { calls.push(['approve', request]); return { ok: true, approval: APPROVAL, replayed: false }; },
    async install(request) { calls.push(['install', request]); return { ok: true, committed: true, operation: 'install', changeId: 'ich-1', workspace: 'example-workspace', departmentId: 'example-department', departmentVersion: '1.3.0', needsPeer: true, missingPeers: ['curator'], installNoteId: HASH, consentId: 'consent-1', record: { prompt: SECRETS.prompt }, replayed: false }; },
    async update(request) { calls.push(['update', request]); return { ok: true, committed: true, operation: 'update', changeId: 'ich-2' }; },
    async remove(request) { calls.push(['remove', request]); return { ok: true, committed: true, operation: 'remove', changeId: 'ich-3' }; },
    getPlan() { return { operation: 'install' }; },
  };
}

await test('снимок: только host-сервисы, target от хоста, без запрещённых полей', async () => {
  const calls = [];
  const runtime = {
    nodeInstallService: fakeInstallService(calls),
    consentFlow: fakeConsentFlow(fixtureConsent(), calls),
    noticeFlow: fakeNoticeFlow(calls),
    nodeInstallPanelTarget: { workspace: 'example-workspace', consentId: 'consent-1', source: 'library' },
    getNodeInstallRestartRequired: () => true,
  };
  const snapshot = await nodeInstallPanelFor(runtime);
  assert.equal(snapshot.state, 'ok');
  assert.equal(snapshot.workspace, 'example-workspace');
  assert.equal(snapshot.installed.length, 1);
  assert.equal(snapshot.installed[0].status, 'needs-peer');
  assert.equal(snapshot.installed[0].consent.status, 'active');
  assert.equal(snapshot.installed[0].consent.scope.nodeMetadata, true);
  assert.equal(snapshot.notices[0].status, 'pending-confirmation');
  assert.equal(snapshot.restartRequired, true);
  assertNoSecrets(snapshot, 'snapshot');
  assert.deepEqual(calls.map((entry) => entry[0]).sort(), ['consent-get', 'consent-state', 'doctor', 'inventory', 'listLibrary', 'notice-list']);
  assert.equal(calls.some((entry) => ['plan', 'approve', 'install', 'update', 'remove'].includes(entry[0])), false, 'снимок вызвал write-метод');
  assert.deepEqual(calls.find((entry) => entry[0] === 'inventory')[1], { workspace: 'example-workspace' });
});

await test('снимок: батч doctor и дедупликация consent — без N+1 последовательных вызовов', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  let doctorCalls = 0;
  const nodes = [0, 1, 2].map((index) => fixtureItem({ nodeId: 'node-' + index }));
  const service = {
    async inventory(request) {
      return {
        ok: true,
        workspace: request.workspace,
        inventory: {
          workspace: 'example-workspace',
          nodes,
          libraryEntries: [],
          generatedAt: '2026-12-23T12:00:00.000Z',
        },
      };
    },
    async listLibrary() {
      return { ok: true, entries: [] };
    },
    async doctor() {
      doctorCalls += 1;
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
      return {
        ok: true,
        status: 'ready',
        needsPeer: false,
        missingPeers: [],
        problems: [],
        record: { status: 'installed', consentId: 'consent-1' },
      };
    },
  };
  const consentCalls = [];
  const consentFlow = {
    async get(id) {
      consentCalls.push(['get', id]);
      return fixtureConsent({ consentId: id });
    },
    async state(id) {
      consentCalls.push(['state', id]);
      return 'active';
    },
  };
  const runtime = {
    nodeInstallService: service,
    consentFlow,
    nodeInstallPanelTarget: { workspace: 'example-workspace' },
    getNodeInstallRestartRequired: () => false,
  };
  const snapshot = await nodeInstallPanelFor(runtime);
  assert.equal(snapshot.installed.length, 3);
  assert.equal(doctorCalls, 3, 'doctor один на узел');
  assert.ok(maxInFlight > 1, 'doctor-вызовы идут батчем, а не последовательным N+1');
  assert.deepEqual(consentCalls, [['get', 'consent-1'], ['state', 'consent-1']],
    'consent с одинаковым consentId читается один раз на снимок');
});

await test('снимок: нет target/сервиса — честный отказ без fallback', async () => {
  assert.equal((await nodeInstallPanelFor({})).code, 'install-unavailable');
  assert.equal((await nodeInstallPanelFor({ nodeInstallService: fakeInstallService() })).code, 'target-not-allowed');
  assert.equal((await nodeInstallPanelFor({
    nodeInstallService: { async inventory() { return { ok: false, code: 'consent-revoked' }; } },
    nodeInstallPanelTarget: { workspace: 'example-workspace' },
  })).code, 'consent-revoked');
});

await test('plan: запрос не принимает actor/consent/approval/scope/TTL, DTO несёт digest/consent/consequences', async () => {
  const calls = [];
  const runtime = {
    nodeInstallService: fakeInstallService(calls),
    consentFlow: fakeConsentFlow(fixtureConsent(), calls),
    noticeFlow: fakeNoticeFlow(calls),
    nodeInstallPanelTarget: { workspace: 'example-workspace', consentId: 'consent-1', source: 'library' },
  };
  const answer = await nodeInstallPanelAction(runtime, {
    action: 'plan', operation: 'install', departmentId: 'example-department', departmentVersion: '1.3.0',
    workspace: 'foreign-workspace',
    actorContext: { sessionId: SECRETS.actor, resolvedBy: 'host' }, approvedBy: { actorId: 'owner-forged' },
    consent: { consentId: 'forged' }, consentId: 'forged-consent', scope: { rawSessions: true },
    targets: [{ workspace: 'foreign-workspace' }], expiresAt: '2099-01-01T00:00:00.000Z', ttlMs: 999999,
    approved: true, approval: { approvalId: 'forged' },
  });
  assert.equal(answer.ok, true);
  const sent = calls.find((entry) => entry[0] === 'plan')[1];
  assert.deepEqual(Object.keys(sent).sort(), ['consentId', 'departmentId', 'departmentVersion', 'operation', 'source', 'workspace']);
  assert.equal(sent.workspace, 'example-workspace');
  assert.equal(sent.consentId, 'consent-1');
  assert.equal(sent.actorContext, undefined);
  assert.equal(sent.scope, undefined);
  assert.equal(sent.targets, undefined);
  assert.equal(sent.expiresAt, undefined);
  assert.equal(sent.approved, undefined);
  assert.equal(answer.plan.planSha256, HASH);
  assert.equal(answer.plan.afterSha256, OTHER);
  assert.equal(answer.consent.status, 'active');
  assert.ok(answer.plan.consequences.includes('owner-approval-required'));
  assertNoSecrets(answer, 'plan answer');
  assert.equal((await nodeInstallPanelAction(runtime, { action: 'plan', operation: 'rm -rf' })).code, 'request-invalid');
});

await test('approve/apply: только ссылки planId/approvalId, authority остаётся у host', async () => {
  const calls = [];
  const runtime = {
    nodeInstallService: fakeInstallService(calls),
    consentFlow: fakeConsentFlow(fixtureConsent(), calls),
    noticeFlow: fakeNoticeFlow(calls),
    nodeInstallPanelTarget: { workspace: 'example-workspace', consentId: 'consent-1' },
  };
  const approved = await nodeInstallPanelAction(runtime, {
    action: 'approve', planId: 'ipl-123', actorContext: { sessionId: SECRETS.actor },
    approvedBy: { actorId: 'forged' }, approval: { approvalId: 'forged' }, consentId: 'forged-consent',
  });
  assert.equal(approved.ok, true);
  const approveRequest = calls.find((entry) => entry[0] === 'approve')[1];
  assert.deepEqual(Object.keys(approveRequest).sort(), ['idempotencyKey', 'planId']);
  assert.equal(approveRequest.planId, 'ipl-123');
  assert.equal(approved.approval.approvedBy.kind, 'owner');
  assert.equal(approved.approval.approvedBy.actorId, 'owner-1');
  assert.equal(approved.approval.approvedBy.sessionId, undefined);
  assertNoSecrets(approved, 'approval answer');
  const applied = await nodeInstallPanelAction(runtime, {
    action: 'apply', operation: 'install', planId: 'ipl-123', approvalId: 'iap-123',
    actorContext: { sessionId: SECRETS.actor }, approvedBy: { actorId: 'forged' }, approval: { approvalId: 'forged' },
    consent: { consentId: 'forged' }, record: { prompt: SECRETS.prompt },
  });
  assert.equal(applied.ok, true);
  assert.equal(applied.committed, true);
  assert.equal(applied.needsPeer, true);
  const installRequest = calls.find((entry) => entry[0] === 'install')[1];
  assert.deepEqual(Object.keys(installRequest).sort(), ['approvalId', 'idempotencyKey', 'planId']);
  assertNoSecrets(applied, 'apply answer');
  assert.equal((await nodeInstallPanelAction(runtime, { action: 'approve' })).code, 'plan-not-found');
  assert.equal((await nodeInstallPanelAction(runtime, { action: 'apply', planId: 'ipl-123' })).code, 'approval-required');
});

await test('consent-revoke/notice/restart: только явные ссылки, ошибки без утечек', async () => {
  const calls = [];
  const runtime = {
    nodeInstallService: fakeInstallService(calls),
    consentFlow: fakeConsentFlow(fixtureConsent(), calls),
    noticeFlow: fakeNoticeFlow(calls),
    nodeInstallPanelTarget: { workspace: 'example-workspace', consentId: 'consent-1' },
    requestNodeInstallRestart: async (request) => { calls.push(['restart', request]); return true; },
  };
  const revoked = await nodeInstallPanelAction(runtime, {
    action: 'consent-revoke', consentId: 'consent-1', scope: { rawSessions: true },
    expiresAt: '2099-01-01T00:00:00.000Z', ttlMs: 1, actorContext: { sessionId: SECRETS.actor },
  });
  assert.equal(revoked.ok, true);
  assert.equal(revoked.revoked, true);
  const revokeRequest = calls.find((entry) => entry[0] === 'consent-revoke')[1];
  assert.deepEqual(Object.keys(revokeRequest).sort(), ['consentId', 'idempotencyKey']);
  assert.equal(revokeRequest.scope, undefined);
  assert.equal(revokeRequest.expiresAt, undefined);
  const sent = await nodeInstallPanelAction(runtime, { action: 'notice-send', installNoteId: HASH, createdBy: 'forged', approved: true });
  assert.equal(sent.ok, true);
  const sendRequest = calls.find((entry) => entry[0] === 'notice-send')[1];
  assert.deepEqual(Object.keys(sendRequest), ['installNoteId']);
  const dismissed = await nodeInstallPanelAction(runtime, { action: 'notice-dismiss', installNoteId: HASH });
  assert.equal(dismissed.ok, true);
  assert.equal((await nodeInstallPanelAction(runtime, { action: 'restart' })).ok, true);
  assert.equal((await nodeInstallPanelAction(runtime, { action: 'unknown' })).code, 'request-invalid');
  assert.equal((await nodeInstallPanelAction(runtime, { action: 'notice-send', installNoteId: 'not-a-digest' })).code, 'notice-not-found');
  const throwing = {
    ...runtime,
    nodeInstallService: { ...fakeInstallService(), async plan() { throw new Error('SECRET_PROMPT_TEXT /secret/path'); } },
  };
  const failed = await nodeInstallPanelAction(throwing, { action: 'plan', operation: 'install' });
  assert.equal(failed.ok, false);
  assert.equal(failed.code, 'install-unavailable');
  assertNoSecrets(failed, 'failed plan');
  delete runtime.requestNodeInstallRestart;
  assert.equal((await nodeInstallPanelAction(runtime, { action: 'restart' })).code, 'restart-unavailable');
});

/* ------------------------------------------------------------------ */
/* 3. Интеграция с реальными host-сервисами 0777/0778                  */
/* ------------------------------------------------------------------ */

const WORKSPACE = 'example-workspace';
const DEPARTMENT = 'example-department';
const VERSION = ['1', '2', '0'].join('.');
const NOW = '2026-12-23T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const TEMPLATE = {
  nodes: [
    { id: 'orchestrator', classId: 'coordinator', role: 'coordinator', prompt: 'Coordinate the department.', model: 'deepseek-v4.1-flash', provider: 'deepseek', agentPreset: 'standard' },
    { id: 'analyst', classId: 'analyst', role: 'analyst', prompt: 'Analyze read-only.', model: 'deepseek-v4.1-flash', provider: 'deepseek', agentPreset: 'readOnly' },
  ],
  edges: [],
};
const ARTIFACT = Buffer.from('artifact-bytes-ui', 'utf8');
const REQUIREMENTS = {
  curator: { required: true, peer: true, autoCreate: false },
  skillCritic: { external: true, autoCreate: false },
  auditor: { external: true, autoCreate: false },
};
const FULL_PEERS = { curator: true, skillCritic: true, auditor: true };
const FT = { actorId: 'ft-proposer', kind: 'ft', sessionId: 'ft-session', resolvedBy: 'host' };
const OWNER = { actorId: 'owner-1', kind: 'owner', sessionId: 'owner-session', resolvedBy: 'host' };
const STRUCTURE = { actorId: 'structure-1', kind: 'structure', sessionId: 'structure-session', resolvedBy: 'host' };
const OWNER_CTX = {
  sessionId: 'owner-session', runId: 'owner-run', nodeId: 'owner-node', classId: 'curator',
  department: 'example-department', scope: 'workspace', resolvedBy: 'host', resolvedAt: NOW,
};

function realDepartment() {
  return {
    departmentId: DEPARTMENT,
    plugin: DEPARTMENT,
    departmentVersion: VERSION,
    pluginVersion: VERSION,
    template: TEMPLATE,
    artifact: ARTIFACT,
    capabilities: ['template', 'analysis'],
    requires: { 'dsh-project-graph': '>=1.1.0 <2.0.0', dsh: '>=0.2.2-rc.5 <0.4.0' },
    workspaceRequirements: REQUIREMENTS,
    artifactUrl: 'https://example.invalid/artifacts/example.tgz',
    lifecycle: { link: 'https://example.invalid/docs/lifecycle' },
    guardedPaths: ['skills/**'],
  };
}

function realConsent() {
  return {
    consentId: 'consent-1',
    departmentId: DEPARTMENT,
    pluginVersion: VERSION,
    artifactSha256: artifactSha256(ARTIFACT),
    structureContract: 1,
    scope: {
      tasks: true, workflowArtifacts: true, handover: true, anchors: true, releases: true, git: true,
      exchangeLetters: true, nodeMetadata: true, nodePrompts: false, nodeRuns: true,
      sessions: false, rawSessions: false, credentials: false, foreignWorkspaces: false, externalTraining: false,
    },
    targets: [{ workspace: WORKSPACE, departmentId: DEPARTMENT }],
    actions: ['read-only-analysis'],
    model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    estimate: { tokens: 10, cost: 0, currency: 'USD' },
    status: 'granted',
    at: '2026-12-23T10:00:00.000Z',
    by: 'owner-1',
    expiresAt: '2026-12-24T10:00:00.000Z',
    reason: 'install consent',
    idempotencyKey: 'consent-idem-1',
  };
}

function makeRealWorld() {
  const world = {
    now: NOW_MS,
    records: [],
    consents: [realConsent()],
    library: [realDepartment()],
    catalog: [{ id: 'deepseek', models: ['deepseek-v4.1-flash'] }],
    peers: { ...FULL_PEERS },
    emitted: [],
  };
  world.service = createNodeInstallService({
    now: () => world.now,
    installedRecords: world.records,
    library: () => world.library,
    catalog: () => world.catalog,
    consents: () => world.consents,
    resolveActor: ({ operation }) => (operation === 'approve' ? OWNER : (operation === 'plan' ? FT : STRUCTURE)),
    getWorkspacePeers: () => world.peers,
  });
  world.consentFlow = createConsentFlow({
    now: () => world.now,
    consents: world.consents,
    resolveActorContext: () => OWNER_CTX,
    isOwner: () => true,
  });
  world.noticeFlow = createNoticeFlow({
    now: () => world.now,
    resolveActorContext: () => OWNER_CTX,
    emit: (notice) => { world.emitted.push(notice); },
  });
  world.runtime = {
    nodeInstallService: world.service,
    consentFlow: world.consentFlow,
    noticeFlow: world.noticeFlow,
    nodeInstallPanelTarget: { workspace: WORKSPACE, consentId: 'consent-1', source: 'library' },
    getNodeInstallRestartRequired: () => false,
  };
  return world;
}

await test('интеграция: plan -> approve -> install -> снимок -> notice-send -> consent-revoke', async () => {
  const world = makeRealWorld();
  const planned = await nodeInstallPanelAction(world.runtime, {
    action: 'plan', operation: 'install', departmentId: DEPARTMENT, departmentVersion: VERSION,
  });
  assert.equal(planned.ok, true, 'plan: ' + planned.code);
  assert.equal(planned.plan.workspace, WORKSPACE);
  assert.equal(planned.plan.operation, 'install');
  assert.equal(planned.plan.afterSha256 !== null, true);
  assertNoSecrets(planned, 'real plan');
  await world.noticeFlow.notify({
    installNoteId: planned.plan.installNoteId,
    consentId: planned.plan.consentId,
    departmentId: DEPARTMENT,
  });
  const before = await nodeInstallPanelFor(world.runtime);
  assert.equal(before.state, 'ok');
  assert.equal(before.notices[0].status, 'pending-confirmation');
  assert.equal(before.installed.length, 0);
  const approved = await nodeInstallPanelAction(world.runtime, { action: 'approve', planId: planned.plan.planId });
  assert.equal(approved.ok, true, 'approve: ' + approved.code);
  assert.equal(approved.approval.approvedBy.kind, 'owner');
  assert.equal(approved.approval.approvedBy.actorId, 'owner-1');
  const applied = await nodeInstallPanelAction(world.runtime, {
    action: 'apply', operation: 'install', planId: planned.plan.planId, approvalId: approved.approval.approvalId,
  });
  assert.equal(applied.ok, true, 'apply: ' + applied.code);
  assert.equal(applied.committed, true);
  assert.equal(world.records.length, 1);
  const after = await nodeInstallPanelFor(world.runtime);
  assert.equal(after.state, 'ok');
  assert.equal(after.installed.length, 2);
  const analyst = after.installed.find((item) => item.nodeId === 'analyst');
  assert.ok(analyst, 'нет установленного analyst');
  assert.equal(analyst.status, 'ready');
  assert.equal(analyst.consent.status, 'active');
  assert.equal(analyst.consent.scope.nodeMetadata, true);
  assert.equal(after.notices[0].status, 'pending-confirmation');
  assertNoSecrets(after, 'real snapshot');
  const sent = await nodeInstallPanelAction(world.runtime, { action: 'notice-send', installNoteId: planned.plan.installNoteId });
  assert.equal(sent.ok, true, 'notice-send: ' + sent.code);
  assert.equal(world.emitted.length, 1);
  const revoked = await nodeInstallPanelAction(world.runtime, { action: 'consent-revoke', consentId: 'consent-1' });
  assert.equal(revoked.ok, true, 'consent-revoke: ' + revoked.code);
  assert.equal(world.consents[0].status, 'revoked');
  const degraded = await nodeInstallPanelFor(world.runtime);
  assert.equal(degraded.installed.find((item) => item.nodeId === 'analyst').consent.status, 'revoked');
  assert.equal(degraded.installed.find((item) => item.nodeId === 'analyst').status, 'degraded');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.stack ? failure.error.stack : String(failure.error)));
}
console.log('NODE INSTALL UI TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
