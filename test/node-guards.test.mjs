/**
 * Задание 0778: consent/notice/automation product-flow и host guards/roles.
 *
 * Тест изолирован: фикстуры в памяти, временный каталог только os.tmpdir()
 * (удаляется в finally), сеть и живой store не используются. Проверяются:
 * - department guard-policy: curator/writeSkills, write/shell gates, read-only
 *   analyst, scope.editStructure=false, workspaceRequirements/needs-peer,
 *   capability/класс узла (adviser без write/accept);
 * - host actorContext resolution и игнор forged полей FT;
 * - write/shell/capability/edit-structure решения, чужие воркспейсы,
 *   traversal/абсолютные пути, структурированные ошибки без утечек;
 * - install notice с installNoteId, pending-confirmation, single notification,
 *   dedupe/идемпотентность, expiry, отсутствие implicit approval;
 * - consent grant/revoke flow, UI-события, TTL/revoke без обхода, отзыв
 *   действует со следующего вызова, retries без повторных side effects;
 * - automation gate: только явно разрешённые действия, без автостарта/
 *   фонового consent/release/install/approve;
 * - audit redaction/retention/access; интеграция с 0772/0773/0774;
 * - отсутствие обхода owner approval/release-rule.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NODE_CLASSES, NODE_CAPABILITIES } from '../lib/node-classes.js';
import {
  GUARD_ERRORS,
  validateDepartmentGuardPolicy,
  normalizeGuardPath,
  isProtectedPath,
  resolveHostActorContext,
  resolveActorAuthority,
  evaluateWriteRequest,
  evaluateShellRequest,
  evaluateCapabilityRequest,
  evaluateEditStructureRequest,
  evaluateWorkspaceRequirements,
  classifyShellCommand,
  createGuardEnforcer,
  createGuardAuditLog,
  sanitizeGuardAudit,
} from '../lib/node-guards.js';
import {
  NOTICE_ERRORS,
  NOTICE_STATUSES,
  DEFAULT_NOTICE_TTL_MS,
  noticeDedupeKey,
  buildNotice,
  validateNotice,
  sanitizeNoticeAudit,
  createNoticeAuditLog,
  createNoticeFlow,
} from '../lib/node-notice.js';
import {
  CONSENT_FLOW_ERRORS,
  AUTOMATION_ALLOWED_ACTIONS,
  AUTOMATION_FORBIDDEN_ACTIONS,
  stripActorFields,
  resolveHostActorContext as resolveConsentActorContext,
  sanitizeConsentFlowAudit,
  createConsentFlowAuditLog,
  evaluateAutomation,
  createConsentFlow,
  createAutomationGate,
} from '../lib/node-consent-flow.js';
import {
  CONSENT_ERRORS,
  DEFAULT_CONSENT_TTL_MS,
  validateConsentRecord,
  consentState,
  createHostConsent,
} from '../lib/node-consent.js';
import { installNoteIdOf } from '../lib/node-install-core.js';
import { createInventoryService } from '../lib/structure-inventory-service.js';
import { createNodeChangeService, fieldValueSha256 } from '../lib/node-change.js';
import {
  artifactSha256,
  buildNodeInventory,
  nodeRefFromNode,
  templateSha256,
} from '../lib/node-inventory.js';

const DEPARTMENT = 'example-department';
const WORKSPACE = 'example-workspace';
const NOW = '2026-12-23T12:00:00.000Z';
const NOW_MS = Date.parse(NOW);
const ARTIFACT_SHA = 'a'.repeat(64);
const PROMPT = 'Секретный prompt аналитика: не показывать.';
const LEAK_MARK = 'leak-0778';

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

function baseGuard(overrides = {}) {
  return {
    guardId: 'skills-write',
    protectedPaths: ['skills/**', 'presets/**'],
    writers: ['curator'],
    capabilities: ['writeSkills'],
    requiredCapability: 'writeSkills',
    writeGate: true,
    shellGate: true,
    nonWriterPreset: 'readOnly',
    shellNonWriterPreset: 'readOnly',
    ...overrides,
  };
}

function baseDepartment(overrides = {}) {
  return {
    departmentId: DEPARTMENT,
    name: 'Example department',
    version: '1.2.0',
    structureContract: 1,
    requires: {
      'dsh-project-graph': '>=1.1.0 <2.0.0',
      dsh: '>=0.2.2-rc.5 <0.4.0',
    },
    capabilities: ['template', 'analysis', 'notice', 'automation'],
    template: {
      nodes: [
        {
          id: 'coordinator', classId: 'coordinator', role: 'coordinator',
          prompt: 'Координатор отдела.', model: 'deepseek-v4.1-flash', agentPreset: 'standard',
        },
        {
          id: 'analyst', classId: 'analyst', role: 'analyst',
          prompt: PROMPT, model: 'deepseek-v4.1-flash', agentPreset: 'readOnly',
        },
        {
          id: 'adviser-1', classId: 'adviser', role: 'adviser',
          prompt: 'Советник без записи.', model: 'deepseek-v4.1-flash', agentPreset: 'readOnly',
        },
      ],
      edges: [],
    },
    scope: { editStructure: false },
    roles: {
      analysis: {
        readOnly: true, writeTools: false, shellWrite: false, agentPreset: 'readOnly',
      },
    },
    guards: [baseGuard()],
    workspaceRequirements: {
      curator: { required: true, peer: true, autoCreate: false },
      skillCritic: { external: true, autoCreate: false },
      auditor: { external: true, autoCreate: false },
    },
    notice: { installNoteId: ARTIFACT_SHA, singleNotification: true },
    actorContext: {
      sessionId: 'host-session', runId: 'host-run', nodeId: 'coordinator',
      classId: 'coordinator', department: DEPARTMENT, scope: 'workspace', resolvedBy: 'host',
    },
    ui: { slot: 'structure-integration', phase: 2 },
    ...overrides,
  };
}

function deepClone(value) {
  return JSON.parse(JSON.stringify(value));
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

function ownerActor(overrides = {}) {
  return actorContext({
    sessionId: 'owner-session', nodeId: 'owner', classId: 'coordinator', scope: 'workspace',
    ...overrides,
  });
}

function consentRequest(overrides = {}) {
  return {
    consentId: 'consent-1',
    departmentId: DEPARTMENT,
    pluginVersion: '1.1.0',
    artifactSha256: ARTIFACT_SHA,
    structureContract: 1,
    scope: {
      tasks: true,
      workflowArtifacts: true,
      handover: true,
      anchors: true,
      releases: true,
      git: true,
      exchangeLetters: true,
      sessions: false,
      rawSessions: false,
      credentials: false,
      foreignWorkspaces: false,
      externalTraining: false,
      nodeMetadata: true,
      nodePrompts: false,
      nodeRuns: false,
    },
    targets: [{ workspace: WORKSPACE }],
    actions: ['read-only-analysis'],
    model: { provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    estimate: { tokens: 100, cost: 0, currency: 'USD' },
    reason: 'owner grant',
    idempotencyKey: 'grant-1',
    ...overrides,
  };
}

function makeOwnerFlow(options = {}) {
  const consents = options.consents || [];
  const events = [];
  const audit = [];
  let actor = options.actor === undefined ? ownerActor() : options.actor;
  let now = options.now || (() => new Date(NOW_MS));
  const flow = createConsentFlow({
    consents,
    resolveActorContext: options.resolveActorContext || (() => actor),
    isOwner: options.isOwner || (({ actorContext: ac }) => ac && ac.sessionId === 'owner-session'),
    emitEvent: options.emitEvent || ((event) => events.push(event)),
    audit: (entry) => audit.push(entry),
    now: () => now(),
    ttlMs: options.ttlMs,
    auditLimit: options.auditLimit,
    idempotencyLimit: options.idempotencyLimit,
    commitConsent: options.commitConsent,
    getConsents: options.getConsents,
  });
  return {
    flow,
    consents,
    events,
    audit,
    setActor(value) { actor = value; },
    advance(ms) { const base = now(); now = () => new Date(base.getTime() + ms); },
  };
}

function expectDeny(result, code) {
  assert.equal(result.ok, false, JSON.stringify(result).slice(0, 300));
  assert.equal(result.code, code, 'ожидался код ' + code + ', получено ' + result.code);
}

/* ------------------------------------------------------------------ */
/* 1. Department policy/guards/roles/workspaceRequirements             */
/* ------------------------------------------------------------------ */

await test('guard-policy: валидный department и обязательные curator/writeSkills/readOnly/scope', () => {
  const valid = baseDepartment();
  assert.deepEqual(validateDepartmentGuardPolicy(valid), { ok: true, errors: [] });

  const edit = deepClone(valid);
  edit.scope.editStructure = true;
  assert.equal(validateDepartmentGuardPolicy(edit).ok, false);
  assert.ok(validateDepartmentGuardPolicy(edit).errors.includes('scope.editStructure'));

  const noGuards = deepClone(valid);
  noGuards.guards = [];
  assert.ok(validateDepartmentGuardPolicy(noGuards).errors.includes('guards'));

  for (const patch of [
    { writers: ['worker'] },
    { capabilities: ['other'] },
    { requiredCapability: 'other' },
    { writeGate: false },
    { shellGate: false },
    { nonWriterPreset: 'standard' },
    { shellNonWriterPreset: 'standard' },
    { protectedPaths: [] },
  ]) {
    const dept = deepClone(valid);
    dept.guards = [baseGuard(patch)];
    assert.equal(validateDepartmentGuardPolicy(dept).ok, false, JSON.stringify(patch));
  }
});

await test('guard-policy: analysis требует read-only роли, adviser без write/accept, requirements без autoCreate', () => {
  const valid = baseDepartment();
  const noAnalysisRole = deepClone(valid);
  delete noAnalysisRole.roles.analysis;
  assert.ok(validateDepartmentGuardPolicy(noAnalysisRole).errors.includes('roles.analysis'));

  const weakRole = deepClone(valid);
  weakRole.roles.analysis.writeTools = true;
  assert.ok(validateDepartmentGuardPolicy(weakRole).errors.includes('roles.analysis.writeTools'));

  const weakRole2 = deepClone(valid);
  weakRole2.roles.analysis.shellWrite = true;
  assert.ok(validateDepartmentGuardPolicy(weakRole2).errors.includes('roles.analysis.shellWrite'));

  const weakRole3 = deepClone(valid);
  weakRole3.roles.analysis.readOnly = false;
  assert.ok(validateDepartmentGuardPolicy(weakRole3).errors.includes('roles.analysis.readOnly'));

  const badReq = deepClone(valid);
  badReq.workspaceRequirements.curator.autoCreate = true;
  assert.equal(validateDepartmentGuardPolicy(badReq).ok, false);

  const badReq2 = deepClone(valid);
  badReq2.workspaceRequirements.skillCritic.external = false;
  assert.equal(validateDepartmentGuardPolicy(badReq2).ok, false);

  const adviserNode = deepClone(valid);
  const adviser = adviserNode.template.nodes.find((node) => node.classId === 'adviser');
  assert.equal(adviserNode.template.nodes.some((node) => node.classId === 'adviser'), true);
  assert.equal(NODE_CLASSES.adviser.capabilities.writeProductCode, false);
  assert.equal(NODE_CLASSES.adviser.capabilities.writeTests, false);
  assert.equal(NODE_CLASSES.adviser.capabilities.accept, false);
  assert.equal(NODE_CLASSES.adviser.capabilities.advise, true);

  const mismatch = deepClone(valid);
  mismatch.template.nodes.push({
    id: 'bad-adviser', classId: 'worker', role: 'adviser',
    prompt: 'плохой', model: 'deepseek-v4.1-flash', agentPreset: 'readOnly',
  });
  assert.equal(validateDepartmentGuardPolicy(mismatch).ok, false);
});

await test('guard-policy: protectedPaths glob, нормализация путей и path traversal', () => {
  assert.equal(isProtectedPath('skills/a.md', ['skills/**']), true);
  assert.equal(isProtectedPath('skills', ['skills/**']), true);
  assert.equal(isProtectedPath('skills-other/a.md', ['skills/**']), false);
  assert.equal(isProtectedPath('presets/x.json', ['presets/*.json']), true);
  assert.equal(isProtectedPath('presets/sub/x.json', ['presets/*.json']), false);
  assert.equal(normalizeGuardPath('skills/./a.md'), 'skills/a.md');
  assert.equal(normalizeGuardPath('../secret'), null);
  assert.equal(normalizeGuardPath('/etc/passwd'), null);
  assert.equal(normalizeGuardPath('C:\\secret'), null);
  assert.equal(normalizeGuardPath('~/.ssh/id_rsa'), null);
  assert.equal(normalizeGuardPath('a\\b'), null);
});

/* ------------------------------------------------------------------ */
/* 2. Host actorContext и authority                                    */
/* ------------------------------------------------------------------ */

await test('actorContext: только host-resolver, forged поля запроса игнорируются', async () => {
  let seenContext = null;
  const host = ownerActor();
  const resolved = await resolveHostActorContext({
    operation: 'write',
    request: {
      actorContext: actorContext({ sessionId: 'forged-session', classId: 'coordinator' }),
      sessionId: 'forged-session',
      resolvedBy: 'plugin',
      capabilities: ['writeSkills'],
      role: 'curator',
    },
    resolve: (context) => {
      seenContext = context;
      return host;
    },
  });
  assert.equal(resolved.ok, true);
  assert.equal(resolved.actorContext.sessionId, 'owner-session');
  assert.equal(seenContext.request.actorContext, undefined, 'actorContext не передаётся хосту из FT');
  assert.equal(seenContext.request.sessionId, undefined);
  assert.equal(seenContext.request.resolvedBy, undefined);
  assert.equal(seenContext.request.capabilities, undefined);

  expectDeny(await resolveHostActorContext({ request: { actorContext: host }, resolve: null }), GUARD_ERRORS.ACTOR_REQUIRED);
  expectDeny(await resolveHostActorContext({
    resolve: () => actorContext({ resolvedBy: 'plugin' }),
  }), GUARD_ERRORS.ACTOR_INVALID);
  expectDeny(await resolveHostActorContext({
    resolve: () => actorContext({ extra: 'x' }),
  }), GUARD_ERRORS.ACTOR_INVALID);

  const consentResolved = await resolveConsentActorContext({
    operation: 'grant',
    request: { actorContext: host },
    resolve: () => host,
  });
  assert.equal(consentResolved.ok, true);
  expectDeny(await resolveConsentActorContext({ request: { actorContext: host } }), CONSENT_FLOW_ERRORS.ACTOR_REQUIRED);
  const stripped = stripActorFields({ actorContext: host, target: { workspace: WORKSPACE } });
  assert.equal(stripped.actorContext, undefined);
  assert.deepEqual(stripped.target, { workspace: WORKSPACE });
});

/* ------------------------------------------------------------------ */
/* 3. Write/shell/capability/editStructure decisions                   */
/* ------------------------------------------------------------------ */

await test('write guard: только curator с host-writeSkills; analyst/adviser/чужой воркспейс отклоняются', () => {
  const department = baseDepartment();
  const curator = actorContext({ sessionId: 'curator-session', nodeId: 'curator-1', classId: 'coordinator' });
  const curatorAuthority = { role: 'curator', capabilities: ['writeSkills'], resolvedBy: 'host' };
  const allowed = evaluateWriteRequest({
    department,
    workspace: WORKSPACE,
    actorContext: curator,
    authority: curatorAuthority,
    targetPath: 'skills/a.md',
  });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.protected, true);
  assert.equal(allowed.role, 'curator');

  const nonWriter = actorContext({ nodeId: 'worker-1', classId: 'worker' });
  const denied = evaluateWriteRequest({
    department,
    workspace: WORKSPACE,
    actorContext: nonWriter,
    authority: { role: 'worker', capabilities: [] },
    targetPath: 'skills/a.md',
  });
  expectDeny(denied, GUARD_ERRORS.WRITE_FORBIDDEN);

  const curatorNoCap = evaluateWriteRequest({
    department,
    workspace: WORKSPACE,
    actorContext: curator,
    authority: { role: 'curator', capabilities: [] },
    targetPath: 'skills/a.md',
  });
  expectDeny(curatorNoCap, GUARD_ERRORS.CAPABILITY_REQUIRED);

  const analyst = evaluateWriteRequest({
    department,
    workspace: WORKSPACE,
    actorContext: actorContext({ classId: 'analyst', nodeId: 'analyst' }),
    authority: curatorAuthority,
    targetPath: 'skills/a.md',
  });
  expectDeny(analyst, GUARD_ERRORS.READ_ONLY_ROLE);

  const adviser = evaluateWriteRequest({
    department,
    workspace: WORKSPACE,
    actorContext: actorContext({ classId: 'adviser', nodeId: 'adviser-1' }),
    authority: curatorAuthority,
    targetPath: 'skills/a.md',
  });
  expectDeny(adviser, GUARD_ERRORS.READ_ONLY_ROLE);

  const readOnlyAuthority = { ...curatorAuthority, readOnly: true };
  expectDeny(evaluateWriteRequest({
    department,
    workspace: WORKSPACE,
    actorContext: curator,
    authority: readOnlyAuthority,
    targetPath: 'skills/a.md',
  }), GUARD_ERRORS.READ_ONLY_ROLE);

  const foreign = evaluateWriteRequest({
    department,
    workspace: WORKSPACE,
    actorContext: curator,
    authority: curatorAuthority,
    targetPath: 'skills/a.md',
    targetWorkspace: 'other-workspace',
  });
  expectDeny(foreign, GUARD_ERRORS.FOREIGN_WORKSPACE);

  const traversal = evaluateWriteRequest({
    department,
    workspace: WORKSPACE,
    actorContext: curator,
    authority: curatorAuthority,
    targetPath: '../other-workspace/skills/a.md',
  });
  expectDeny(traversal, GUARD_ERRORS.PATH_INVALID);
  assert.equal(JSON.stringify(traversal).includes('other-workspace'), false, 'ошибка не раскрывает путь');

  const structure = evaluateWriteRequest({
    department,
    workspace: WORKSPACE,
    actorContext: curator,
    authority: curatorAuthority,
    targetPath: 'structure/graph.json',
  });
  expectDeny(structure, GUARD_ERRORS.EDIT_STRUCTURE_FORBIDDEN);

  const edit = evaluateWriteRequest({
    department,
    workspace: WORKSPACE,
    actorContext: curator,
    authority: curatorAuthority,
    targetPath: 'skills/a.md',
    editStructure: true,
  });
  expectDeny(edit, GUARD_ERRORS.EDIT_STRUCTURE_FORBIDDEN);
  expectDeny(evaluateEditStructureRequest({
    department,
    workspace: WORKSPACE,
    actorContext: curator,
  }), GUARD_ERRORS.EDIT_STRUCTURE_FORBIDDEN);
});

await test('shell guard: read-only разрешён, запись/shell-write только curator; без утечек', () => {
  const department = baseDepartment();
  const nonWriter = actorContext({ nodeId: 'worker-1', classId: 'worker' });
  const nonWriterAuthority = { role: 'worker', capabilities: [] };
  const curator = actorContext({ nodeId: 'curator-1', classId: 'coordinator' });
  const curatorAuthority = { role: 'curator', capabilities: ['writeSkills'] };

  assert.equal(classifyShellCommand('git status'), 'read');
  assert.equal(classifyShellCommand('cat skills/a.md'), 'read');
  assert.equal(classifyShellCommand('rm -rf skills/a.md'), 'write');
  assert.equal(classifyShellCommand('echo x > skills/a.md'), 'write');
  assert.equal(classifyShellCommand('python3 script.py'), 'unknown');

  assert.equal(evaluateShellRequest({
    department, workspace: WORKSPACE, actorContext: nonWriter,
    authority: nonWriterAuthority, command: 'git status',
  }).ok, true);

  const write = evaluateShellRequest({
    department, workspace: WORKSPACE, actorContext: nonWriter,
    authority: nonWriterAuthority, command: 'rm -rf skills/a.md ' + LEAK_MARK,
  });
  expectDeny(write, GUARD_ERRORS.SHELL_WRITE_FORBIDDEN);
  assert.equal(JSON.stringify(write).includes(LEAK_MARK), false);
  assert.equal(JSON.stringify(write).includes('skills'), false);

  const unknown = evaluateShellRequest({
    department, workspace: WORKSPACE, actorContext: nonWriter,
    authority: nonWriterAuthority, command: 'python3 script.py',
  });
  expectDeny(unknown, GUARD_ERRORS.SHELL_WRITE_FORBIDDEN);

  const curatorWrite = evaluateShellRequest({
    department, workspace: WORKSPACE, actorContext: curator,
    authority: curatorAuthority, command: 'echo x > skills/a.md',
  });
  assert.equal(curatorWrite.ok, true);
  assert.equal(curatorWrite.action, 'shell-write');

  expectDeny(evaluateShellRequest({
    department, workspace: WORKSPACE, actorContext: curator,
    authority: { ...curatorAuthority, readOnly: true },
    command: 'rm -rf skills/a.md',
  }), GUARD_ERRORS.SHELL_WRITE_FORBIDDEN);

  const curatorStructure = evaluateShellRequest({
    department, workspace: WORKSPACE, actorContext: curator,
    authority: curatorAuthority, command: 'rm -rf structure/graph.json',
  });
  expectDeny(curatorStructure, GUARD_ERRORS.EDIT_STRUCTURE_FORBIDDEN);

  const foreign = evaluateShellRequest({
    department, workspace: WORKSPACE, actorContext: curator,
    authority: curatorAuthority, command: 'echo x > skills/a.md', targetWorkspace: 'other-workspace',
  });
  expectDeny(foreign, GUARD_ERRORS.FOREIGN_WORKSPACE);
});

await test('capability/класс: adviser без write/accept, analyst только analyze, класс — потолок', () => {
  const department = baseDepartment();
  const workspace = WORKSPACE;
  const adviser = actorContext({ classId: 'adviser', nodeId: 'adviser-1' });
  assert.equal(evaluateCapabilityRequest({
    department, workspace, actorContext: adviser, capability: 'advise',
  }).ok, true);
  expectDeny(evaluateCapabilityRequest({
    department, workspace, actorContext: adviser, capability: 'accept',
  }), GUARD_ERRORS.CAPABILITY_FORBIDDEN);
  expectDeny(evaluateCapabilityRequest({
    department, workspace, actorContext: adviser, capability: 'writeProductCode',
  }), GUARD_ERRORS.CAPABILITY_FORBIDDEN);
  expectDeny(evaluateCapabilityRequest({
    department, workspace, actorContext: adviser,
    authority: { role: 'curator', capabilities: ['writeSkills'] },
    capability: 'writeSkills',
  }), GUARD_ERRORS.CAPABILITY_FORBIDDEN);

  const analyst = actorContext({ classId: 'analyst', nodeId: 'analyst' });
  assert.equal(evaluateCapabilityRequest({
    department, workspace, actorContext: analyst, capability: 'analyze',
  }).ok, true);
  expectDeny(evaluateCapabilityRequest({
    department, workspace, actorContext: analyst, capability: 'writeProductCode',
  }), GUARD_ERRORS.CAPABILITY_FORBIDDEN);
  expectDeny(evaluateCapabilityRequest({
    department, workspace, actorContext: analyst, capability: 'accept',
  }), GUARD_ERRORS.CAPABILITY_FORBIDDEN);

  const worker = actorContext({ classId: 'worker', nodeId: 'worker-1' });
  assert.equal(evaluateCapabilityRequest({
    department, workspace, actorContext: worker, capability: 'writeProductCode',
  }).ok, true);
  expectDeny(evaluateCapabilityRequest({
    department, workspace, actorContext: worker, capability: 'accept',
  }), GUARD_ERRORS.CAPABILITY_FORBIDDEN);
  expectDeny(evaluateCapabilityRequest({
    department, workspace, actorContext: worker, capability: 'unknown-capability',
  }), GUARD_ERRORS.CAPABILITY_UNKNOWN);

  const coordinator = actorContext({ classId: 'coordinator', nodeId: 'coordinator' });
  const authority = resolveActorAuthority(coordinator, department, null);
  assert.equal(authority.capabilities.has('editStructure'), true);
});

await test('workspaceRequirements/needs-peer: host не создаёт peer молча, autoCreate=false', () => {
  const department = baseDepartment();
  assert.equal(evaluateWorkspaceRequirements({
    department,
    peers: { curator: true, skillCritic: true, auditor: true },
  }).ok, true);

  const missing = evaluateWorkspaceRequirements({
    department,
    peers: { curator: true },
  });
  expectDeny(missing, GUARD_ERRORS.NEEDS_PEER);
  assert.equal(missing.needsPeer, true);
  assert.equal(missing.autoCreate, false);
  assert.ok(missing.missing.includes('skillCritic'));
  assert.ok(missing.missing.includes('auditor'));
});

await test('guard-enforcer: host authority, forged request игнорируется, audit санитизирован', async () => {
  const department = baseDepartment();
  const audit = [];
  let resolverContext = null;
  const enforcer = createGuardEnforcer({
    department,
    workspace: WORKSPACE,
    auditLimit: 2,
    resolveActorContext: (context) => {
      resolverContext = context;
      return actorContext({ nodeId: 'worker-1', classId: 'worker' });
    },
    getActorAuthority: () => ({ role: 'worker', capabilities: [] }),
    audit: (entry) => audit.push(entry),
  });
  const denied = await enforcer.authorizeWrite({
    targetPath: 'skills/a.md ' + LEAK_MARK,
    actorContext: ownerActor(),
    capabilities: ['writeSkills'],
    role: 'curator',
    authority: { role: 'curator', capabilities: ['writeSkills'] },
    actor: { role: 'curator' },
  });
  expectDeny(denied, GUARD_ERRORS.WRITE_FORBIDDEN);
  assert.equal(resolverContext.request.actorContext, undefined);
  assert.equal(resolverContext.request.capabilities, undefined);
  assert.equal(resolverContext.request.authority, undefined);
  assert.equal(resolverContext.request.role, undefined);

  const shellRead = await enforcer.authorizeShell({ command: 'git status' });
  assert.equal(shellRead.ok, true);
  const shellDenied = await enforcer.authorizeShell({ command: 'rm -rf skills/a.md' });
  expectDeny(shellDenied, GUARD_ERRORS.SHELL_WRITE_FORBIDDEN);
  const capDenied = await enforcer.authorizeCapability({ capability: 'accept' });
  expectDeny(capDenied, GUARD_ERRORS.CAPABILITY_FORBIDDEN);
  const editDenied = await enforcer.authorizeEditStructure({});
  expectDeny(editDenied, GUARD_ERRORS.EDIT_STRUCTURE_FORBIDDEN);

  const entries = enforcer.auditEntries();
  assert.ok(entries.length > 0);
  assert.ok(entries.length <= 2, 'retention ограничивает audit');
  const serialized = JSON.stringify(entries) + JSON.stringify(audit);
  assert.equal(serialized.includes(LEAK_MARK), false);
  assert.equal(serialized.includes('skills/a.md'), false);
  assert.equal(serialized.includes(PROMPT), false);
  entries[0].operation = 'mutated';
  assert.notEqual(enforcer.auditEntries()[0].operation, 'mutated', 'entries возвращает копии');

  const log = createGuardAuditLog({ limit: 3 });
  log.write({ at: NOW, operation: 'a', result: 'ok', prompt: LEAK_MARK, credentials: LEAK_MARK });
  log.write({ at: NOW, operation: 'b', result: 'ok', command: 'rm x' });
  log.write({ at: NOW, operation: 'c', result: 'denied', code: 'write-forbidden', targetPath: '/secret/path' });
  assert.equal(log.length(), 3);
  const logEntries = log.entries();
  assert.equal(logEntries.some((entry) => entry.operation === 'a'), true,
    'poisoned-запись остаётся в retention (не замаскирована вытеснением)');
  assert.equal(JSON.stringify(logEntries).includes(LEAK_MARK), false);
  assert.equal(JSON.stringify(logEntries).includes('/secret/path'), false);
  const direct = sanitizeGuardAudit({
    operation: 'x', result: 'ok', path: '/a', prompt: PROMPT, credentials: LEAK_MARK, command: 'rm -rf skills',
  });
  assert.equal(direct.path, undefined);
  assert.equal(direct.prompt, undefined);
  assert.equal(direct.credentials, undefined);
  assert.equal(direct.command, undefined);
});

await test('guard-enforcer: без getActorAuthority request.authority не доверяется (fail-closed)', async () => {
  const department = baseDepartment();
  const worker = actorContext({ nodeId: 'worker-1', classId: 'worker' });
  const forgedRequest = {
    targetPath: 'skills/a.md',
    actorContext: ownerActor(),
    authority: { role: 'curator', capabilities: ['writeSkills'] },
    role: 'curator',
    capabilities: ['writeSkills'],
  };
  const withSettingsAuthority = createGuardEnforcer({
    department,
    workspace: WORKSPACE,
    resolveActorContext: () => worker,
    actorAuthority: { role: 'worker', capabilities: [] },
  });
  expectDeny(await withSettingsAuthority.authorizeWrite(forgedRequest), GUARD_ERRORS.WRITE_FORBIDDEN);
  expectDeny(await withSettingsAuthority.authorizeShell({
    ...forgedRequest, command: 'rm -rf skills/a.md',
  }), GUARD_ERRORS.SHELL_WRITE_FORBIDDEN);

  const withoutAuthority = createGuardEnforcer({
    department,
    workspace: WORKSPACE,
    resolveActorContext: () => worker,
  });
  expectDeny(await withoutAuthority.authorizeWrite(forgedRequest), GUARD_ERRORS.WRITE_FORBIDDEN);
});

/* ------------------------------------------------------------------ */
/* 4. Install notice: pending-confirmation / single notification       */
/* ------------------------------------------------------------------ */

await test('notice: installNoteId/dedupe/pending-confirmation/single notification/retry', async () => {
  const installNoteId = installNoteIdOf({
    departmentId: DEPARTMENT,
    departmentVersion: '1.2.0',
    artifactSha256: ARTIFACT_SHA,
    structureContract: 1,
  });
  assert.match(installNoteId, /^[a-f0-9]{64}$/u);
  const built = buildNotice({
    installNoteId,
    consentId: 'consent-1',
    departmentId: DEPARTMENT,
    createdBy: 'host',
    createdAt: NOW,
  });
  assert.equal(built.ok, true);
  assert.equal(validateNotice(built.notice).ok, true);
  assert.equal(built.notice.dedupeKey, 'install-note:' + installNoteId);
  assert.equal(built.notice.dedupeKey, noticeDedupeKey(installNoteId));
  assert.equal(built.notice.singleNotification, true);
  assert.equal(built.notice.status, 'pending-confirmation');
  assert.equal(validateNotice({ ...built.notice, singleNotification: false }).ok, false);
  assert.equal(validateNotice({ ...built.notice, status: 'unknown' }).ok, false);
  assert.equal(buildNotice({ installNoteId: 'bad' }).ok, false);
  assert.equal(buildNotice({ ...built.notice, unexpected: true }).ok, false);

  const emitted = [];
  const audit = [];
  const flow = createNoticeFlow({
    now: () => new Date(NOW_MS),
    createdBy: 'host',
    emit: (notice) => emitted.push(notice),
    audit: (entry) => audit.push(entry),
  });
  const notifyReq = {
    installNoteId, consentId: 'consent-1', departmentId: DEPARTMENT,
    createdBy: 'forged-ft-user', approved: true, grantConsent: true, autoStart: true,
  };
  const first = await flow.notify(notifyReq);
  assert.equal(first.ok, true);
  assert.equal(first.replayed, false);
  assert.equal(first.notice.createdBy, 'host', 'createdBy только от host');
  assert.equal(first.notice.status, 'pending-confirmation');
  assert.equal(flow.list().length, 1);

  const second = await flow.notify(notifyReq);
  assert.equal(second.ok, true);
  assert.equal(second.replayed, true);
  assert.equal(second.emitted, false);
  assert.equal(flow.list().length, 1, 'повтор не создаёт второе уведомление');
  assert.equal(emitted.length, 0, 'notify не отправляет до send');

  const sent = await flow.send({ installNoteId });
  assert.equal(sent.ok, true);
  assert.equal(sent.emitted, true);
  assert.equal(sent.notice.status, 'sent');
  assert.equal(emitted.length, 1);
  assert.equal(emitted[0].singleNotification, true);
  assert.equal(emitted[0].status, 'pending-confirmation');

  const sentAgain = await flow.send({ installNoteId });
  assert.equal(sentAgain.ok, true);
  assert.equal(sentAgain.replayed, true);
  assert.equal(sentAgain.emitted, false);
  assert.equal(emitted.length, 1, 'повторный send не даёт второго side effect');

  const conflict = await flow.notify({
    installNoteId, consentId: 'consent-2', departmentId: DEPARTMENT,
  });
  expectDeny(conflict, NOTICE_ERRORS.NOTICE_CONFLICT);
  assert.equal(flow.list().length, 1);

  assert.equal(JSON.stringify(audit).includes(LEAK_MARK), false);
  assert.equal(JSON.stringify(audit).includes('forged-ft-user'), false);
  assert.equal(JSON.stringify(audit).includes(PROMPT), false);
});

await test('notice: dismiss/expiry/send failure и отсутствие implicit approval', async () => {
  let now = NOW_MS;
  const emitted = [];
  const flow = createNoticeFlow({
    now: () => new Date(now),
    ttlMs: 1000,
    createdBy: 'host',
    emit: (notice) => emitted.push(notice),
  });
  const noteId = 'b'.repeat(64);
  await flow.notify({ installNoteId: noteId, consentId: 'consent-1', departmentId: DEPARTMENT });
  const sent = await flow.send({ installNoteId: noteId });
  assert.equal(sent.ok, true);
  const reprinted = await flow.send({ installNoteId: noteId });
  assert.equal(reprinted.replayed, true);
  assert.equal(emitted.length, 1);

  const noteId2 = 'c'.repeat(64);
  await flow.notify({ installNoteId: noteId2, consentId: 'consent-1', departmentId: DEPARTMENT });
  const dismissed = await flow.dismiss({ installNoteId: noteId2 });
  assert.equal(dismissed.ok, true);
  assert.equal(dismissed.notice.status, 'dismissed');
  const dismissAgain = await flow.dismiss({ installNoteId: noteId2 });
  assert.equal(dismissAgain.replayed, true);
  expectDeny(await flow.send({ installNoteId: noteId2 }), NOTICE_ERRORS.NOTICE_TRANSITION_INVALID);

  const noteId3 = 'd'.repeat(64);
  const flow2 = createNoticeFlow({
    now: () => new Date(now), ttlMs: 1000, createdBy: 'host',
    emit: () => { throw new Error('sink down'); },
  });
  await flow2.notify({ installNoteId: noteId3, consentId: 'consent-1', departmentId: DEPARTMENT });
  expectDeny(await flow2.send({ installNoteId: noteId3 }), NOTICE_ERRORS.NOTICE_SEND_FAILED);
  assert.equal(flow2.get(noteId3).status, 'pending-confirmation', 'сбой отправки не меняет статус');

  const noteId4 = 'e'.repeat(64);
  await flow.notify({ installNoteId: noteId4, consentId: 'consent-1', departmentId: DEPARTMENT });
  now += 2000;
  const expired = await flow.send({ installNoteId: noteId4 });
  expectDeny(expired, NOTICE_ERRORS.NOTICE_EXPIRED);
  assert.equal(flow.get(noteId4).status, 'expired');
  expectDeny(await flow.notify({ installNoteId: noteId4, consentId: 'consent-1', departmentId: DEPARTMENT }), NOTICE_ERRORS.NOTICE_EXPIRED);
  assert.equal(emitted.length, 1, 'истёкшее уведомление не отправляется');

  assert.equal(NOTICE_STATUSES.includes('pending-confirmation'), true);
  assert.equal(DEFAULT_NOTICE_TTL_MS, 24 * 60 * 60 * 1000);
  assert.equal(noticeDedupeKey('x'), 'install-note:x');
  assert.equal(typeof validateNotice({}).ok, 'boolean');

  const auditLog = createNoticeAuditLog({ limit: 3 });
  auditLog.write({ at: NOW, event: 'notify', result: 'ok', installNoteId: ARTIFACT_SHA, consentId: 'c', secret: LEAK_MARK });
  auditLog.write({ at: NOW, event: 'send', result: 'ok', installNoteId: ARTIFACT_SHA, consentId: 'c' });
  auditLog.write({ at: NOW, event: 'dismiss', result: 'denied', code: 'notice-expired' });
  assert.equal(auditLog.length(), 3);
  const noticeEntries = auditLog.entries();
  assert.equal(noticeEntries.some((entry) => entry.event === 'notify'), true,
    'poisoned-запись остаётся в retention (не замаскирована вытеснением)');
  assert.equal(JSON.stringify(noticeEntries).includes(LEAK_MARK), false);
  const directNotice = sanitizeNoticeAudit({ event: 'x', prompt: PROMPT, secret: LEAK_MARK });
  assert.equal(directNotice.prompt, undefined);
  assert.equal(directNotice.secret, undefined);
});

/* ------------------------------------------------------------------ */
/* 5. Consent grant/revoke flow                                        */
/* ------------------------------------------------------------------ */

await test('consent grant: явный owner, UI-событие, TTL 24h, replay без повторного side effect', async () => {
  const world = makeOwnerFlow();
  const granted = await world.flow.grant(consentRequest());
  assert.equal(granted.ok, true, JSON.stringify(granted));
  assert.equal(granted.replayed, false);
  assert.equal(granted.emitted, true);
  assert.equal(granted.consent.status, 'granted');
  assert.equal(granted.consent.consentId, 'consent-1');
  assert.equal(granted.consent.by, 'owner-session');
  assert.equal(Date.parse(granted.consent.expiresAt) - NOW_MS, DEFAULT_CONSENT_TTL_MS);
  assert.equal(world.consents.length, 1);
  assert.equal(world.events.length, 1);
  assert.equal(world.events[0].type, 'consent-granted');
  assert.equal(world.events[0].consentId, 'consent-1');

  const replay = await world.flow.grant(consentRequest());
  assert.equal(replay.ok, true);
  assert.equal(replay.replayed, true);
  assert.equal(replay.emitted, false);
  assert.equal(replay.event, null);
  assert.equal(world.consents.length, 1, 'replay не создаёт второй consent');
  assert.equal(world.events.length, 1, 'replay не эмитит событие повторно');

  const conflict = await world.flow.grant(consentRequest({ reason: 'other reason' }));
  expectDeny(conflict, CONSENT_FLOW_ERRORS.IDEMPOTENCY_CONFLICT);
  assert.equal(world.consents.length, 1);
  assert.equal(world.events.length, 1);

  const active = await world.flow.grant(consentRequest({ idempotencyKey: 'grant-2' }));
  expectDeny(active, CONSENT_FLOW_ERRORS.ALREADY_GRANTED);
  assert.equal(Date.parse(world.consents[0].expiresAt) - NOW_MS, DEFAULT_CONSENT_TTL_MS, 'TTL не продлевается');

  const auditText = JSON.stringify(world.audit);
  assert.equal(auditText.includes(PROMPT), false);
  assert.equal(auditText.includes(LEAK_MARK), false);
  assert.equal(auditText.includes('owner grant'), false, 'reason не пишется в audit');
  assert.ok(world.audit.some((entry) => entry.operation === 'grant' && entry.result === 'ok'));
});

await test('consent grant: consent-granted event не теряется при сбое emit после commit', async () => {
  let attempts = 0;
  const delivered = [];
  const world = makeOwnerFlow({
    emitEvent: (event) => {
      attempts += 1;
      if (attempts <= 2) throw new Error('event sink down');
      delivered.push(event);
    },
  });
  const first = await world.flow.grant(consentRequest());
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.replayed, false);
  assert.equal(first.emitted, false, 'commit успешен, emit упал');
  assert.equal(first.event, null);
  assert.equal(delivered.length, 0);
  assert.equal(world.consents.length, 1);

  const retry = await world.flow.grant(consentRequest());
  assert.equal(retry.ok, true, JSON.stringify(retry));
  assert.equal(retry.replayed, true);
  assert.equal(retry.emitted, false, 'emit снова упал — событие остаётся pending');
  assert.equal(delivered.length, 0);
  assert.equal(world.consents.length, 1, 'retry не создаёт второй consent');

  const redelivered = await world.flow.grant(consentRequest());
  assert.equal(redelivered.ok, true, JSON.stringify(redelivered));
  assert.equal(redelivered.replayed, true);
  assert.equal(redelivered.emitted, true, 'retry переотправляет сохранённое событие');
  assert.equal(redelivered.event.type, 'consent-granted');
  assert.equal(redelivered.event.consentId, 'consent-1');
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].consentId, 'consent-1');

  const afterDelivery = await world.flow.grant(consentRequest());
  assert.equal(afterDelivery.ok, true);
  assert.equal(afterDelivery.emitted, false, 'доставленное событие не эмитится повторно');
  assert.equal(afterDelivery.event, null);
  assert.equal(delivered.length, 1);
  assert.ok(world.audit.some((entry) => entry.operation === 'grant'
    && entry.replayed === true && entry.emitted === true));
});

await test('consent grant: non-owner/forged actor/без резолвера отклоняются; TTL не обходится запросом', async () => {
  const world = makeOwnerFlow();
  const forged = await world.flow.grant({
    ...consentRequest(),
    actorContext: ownerActor(),
    actor: ownerActor(),
    resolvedBy: 'host',
  });
  assert.equal(forged.ok, true, 'host actor — owner');

  const other = makeOwnerFlow({ actor: actorContext({ sessionId: 'agent-session', nodeId: 'worker-1', classId: 'worker' }) });
  expectDeny(await other.flow.grant(consentRequest()),
    CONSENT_FLOW_ERRORS.ACTOR_FORBIDDEN);
  assert.equal(other.consents.length, 0);
  assert.equal(other.events.length, 0);

  const noResolver = createConsentFlow({
    consents: [],
    resolveActorContext: null,
    isOwner: () => true,
  });
  expectDeny(await noResolver.grant(consentRequest()), CONSENT_FLOW_ERRORS.ACTOR_REQUIRED);

  const smallTtl = makeOwnerFlow({ ttlMs: 5000 });
  const fast = await smallTtl.flow.grant(consentRequest({
    ttlMs: 999999999,
    expiresAt: '2099-01-01T00:00:00.000Z',
  }));
  assert.equal(fast.ok, true);
  assert.equal(Date.parse(fast.consent.expiresAt) - NOW_MS, 5000, 'request не задаёт TTL/expiresAt');

  smallTtl.advance(6000);
  expectDeny(await smallTtl.flow.grant(consentRequest()), CONSENT_FLOW_ERRORS.CONSENT_EXPIRED);
  expectDeny(await smallTtl.flow.grant({ ...consentRequest(), idempotencyKey: 'grant-new' }), CONSENT_FLOW_ERRORS.CONSENT_EXPIRED);
});

await test('consent revoke: отзыв owner, событие один раз, следующий вызов видит revoked, re-grant запрещён', async () => {
  const world = makeOwnerFlow();
  await world.flow.grant(consentRequest());
  assert.equal(await world.flow.state('consent-1'), 'active');

  const revoked = await world.flow.revoke({ consentId: 'consent-1', idempotencyKey: 'revoke-1' });
  assert.equal(revoked.ok, true);
  assert.equal(revoked.revoked, true);
  assert.equal(revoked.replayed, false);
  assert.equal(revoked.emitted, true);
  assert.equal(revoked.consent.status, 'revoked');
  assert.equal(await world.flow.state('consent-1'), 'revoked');
  assert.equal(world.events.length, 2);
  assert.equal(world.events[1].type, 'consent-revoked');
  assert.equal(validateConsentRecord(world.consents[0]).ok, true);
  assert.equal(consentState(world.consents[0], NOW_MS), 'revoked');

  const replay = await world.flow.revoke({ consentId: 'consent-1', idempotencyKey: 'revoke-1' });
  assert.equal(replay.ok, true);
  assert.equal(replay.replayed, true);
  assert.equal(replay.emitted, false);
  assert.equal(world.events.length, 2);
  assert.equal(world.consents.length, 1);

  const again = await world.flow.revoke({ consentId: 'consent-1', idempotencyKey: 'revoke-2' });
  assert.equal(again.ok, true);
  assert.equal(again.replayed, true);
  assert.equal(again.emitted, false);
  assert.equal(world.events.length, 2);

  const regrantSameId = await world.flow.grant(consentRequest({ idempotencyKey: 'grant-regrant' }));
  expectDeny(regrantSameId, CONSENT_FLOW_ERRORS.CONSENT_REVOKED);
  assert.equal(world.consents[0].status, 'revoked', 'revoked consent нельзя включить повторно');
  assert.equal(world.events.length, 2);

  const replayGrant = await world.flow.grant(consentRequest());
  expectDeny(replayGrant, CONSENT_FLOW_ERRORS.CONSENT_REVOKED);
  assert.equal(world.consents[0].status, 'revoked');
  assert.equal(world.events.length, 2);

  expectDeny(await world.flow.revoke({ consentId: 'missing', idempotencyKey: 'revoke-missing' }),
    CONSENT_FLOW_ERRORS.CONSENT_NOT_FOUND);

  const other = makeOwnerFlow({ actor: actorContext({ sessionId: 'agent-session', classId: 'worker' }) });
  other.consents.push(world.consents[0]);
  expectDeny(await other.flow.revoke({ consentId: 'consent-1', idempotencyKey: 'revoke-x' }),
    CONSENT_FLOW_ERRORS.ACTOR_FORBIDDEN);
  assert.equal(other.consents[0].status, 'revoked');
});

await test('consent flow: pending → granted явным owner, commit failure без события, audit retention', async () => {
  const pending = createHostConsent({
    ...consentRequest(),
    consentId: 'consent-pending',
    by: 'owner-session',
    idempotencyKey: 'pending-1',
  }, { now: NOW_MS }).consent;
  pending.status = 'pending';
  assert.equal(validateConsentRecord(pending).ok, true);
  const world = makeOwnerFlow({ consents: [pending] });
  const granted = await world.flow.grant(consentRequest({
    consentId: 'consent-pending',
    idempotencyKey: 'grant-pending',
  }));
  assert.equal(granted.ok, true, JSON.stringify(granted));
  assert.equal(granted.consent.status, 'granted');
  assert.equal(world.consents.length, 1);
  assert.equal(world.events.length, 1);

  const failing = makeOwnerFlow({
    commitConsent: () => false,
  });
  expectDeny(await failing.flow.grant(consentRequest({ consentId: 'consent-fail', idempotencyKey: 'fail-1' })),
    CONSENT_FLOW_ERRORS.REQUEST_INVALID);
  assert.equal(failing.consents.length, 0);
  assert.equal(failing.events.length, 0);
  assert.equal(failing.audit.some((entry) => entry.result === 'denied' && entry.code === CONSENT_FLOW_ERRORS.REQUEST_INVALID), true);

  const log = createConsentFlowAuditLog({ limit: 3 });
  log.write({ at: NOW, operation: 'grant', result: 'ok', consentId: 'c1', reason: LEAK_MARK, prompt: PROMPT });
  log.write({ at: NOW, operation: 'revoke', result: 'ok', consentId: 'c1' });
  log.write({ at: NOW, operation: 'grant', result: 'denied', code: 'actor-forbidden' });
  assert.equal(log.length(), 3);
  const consentEntries = log.entries();
  assert.equal(consentEntries.some((entry) => entry.operation === 'grant' && entry.result === 'ok'), true,
    'poisoned-запись остаётся в retention (не замаскирована вытеснением)');
  assert.equal(JSON.stringify(consentEntries).includes(LEAK_MARK), false);
  assert.equal(JSON.stringify(consentEntries).includes(PROMPT), false);
  log.entries()[0].operation = 'mutated';
  assert.notEqual(log.entries()[0].operation, 'mutated');
  const directConsent = sanitizeConsentFlowAudit({ operation: 'grant', prompt: PROMPT, secret: LEAK_MARK });
  assert.equal(directConsent.secret, undefined);
  assert.equal(directConsent.prompt, undefined);
});

await test('audit: host sink пишет sanitized JSONL во временный каталог; секреты и forged audit не утекают', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0778-worker-'));
  try {
    const file = path.join(dir, 'audit.jsonl');
    const flow = createConsentFlow({
      consents: [],
      resolveActorContext: () => ownerActor(),
      isOwner: () => true,
      now: () => new Date(NOW_MS),
      emitEvent: () => {},
      audit: (entry) => fs.appendFileSync(file, JSON.stringify(entry) + '\n'),
    });
    const granted = await flow.grant(consentRequest({
      reason: LEAK_MARK + ' ' + PROMPT,
      audit: { secret: LEAK_MARK },
    }));
    assert.equal(granted.ok, true);
    const revoked = await flow.revoke({
      consentId: 'consent-1',
      idempotencyKey: 'revoke-file',
      reason: LEAK_MARK,
      audit: { secret: LEAK_MARK, prompt: PROMPT },
    });
    assert.equal(revoked.ok, true);
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(text.length > 0);
    assert.equal(text.includes(LEAK_MARK), false);
    assert.equal(text.includes(PROMPT), false);
    assert.equal(text.includes('"operation":"grant"'), true);
    assert.equal(text.includes('"operation":"revoke"'), true);
    assert.equal(text.includes('"result":"ok"'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  assert.equal(fs.existsSync(dir), false);
});

/* ------------------------------------------------------------------ */
/* 6. Automation gate                                                   */
/* ------------------------------------------------------------------ */

await test('automation: только явно разрешённые host-действия, без автостарта/grant/release', async () => {
  assert.ok(AUTOMATION_ALLOWED_ACTIONS.includes('read-only-analysis'));
  for (const forbidden of ['grant-consent', 'revoke-consent', 'enable-consent', 'auto-start', 'start',
    'approve', 'apply', 'install', 'update', 'remove', 'release', 'publish', 'rollback']) {
    assert.ok(AUTOMATION_FORBIDDEN_ACTIONS.includes(forbidden), forbidden);
  }

  const world = makeOwnerFlow();
  await world.flow.grant(consentRequest());
  const handlers = {
    'read-only-analysis': ({ action }) => ({ ok: true, performed: action }),
    'send-single-notice': ({ action }) => ({ ok: true, performed: action }),
  };
  let effectCount = 0;
  let singleCounter = 0;
  const wrappedHandlers = {
    'read-only-analysis': (ctx) => { effectCount += 1; return handlers[ctx.action](ctx); },
    'send-single-notice': (ctx) => { singleCounter += 1; return handlers[ctx.action](ctx); },
  };
  const audit = [];
  const gate = createAutomationGate({
    automation: { enabled: true, allowedActions: ['read-only-analysis', 'send-single-notice'] },
    consents: world.consents,
    now: () => new Date(NOW_MS),
    handlers: wrappedHandlers,
    audit: (entry) => audit.push(entry),
  });

  const auth = await gate.authorize({
    action: 'read-only-analysis',
    consentId: 'consent-1',
    target: { workspace: WORKSPACE },
    automation: { enabled: true, allowedActions: ['release'] },
  });
  assert.equal(auth.ok, true);

  const run = await gate.run({
    action: 'read-only-analysis',
    consentId: 'consent-1',
    target: { workspace: WORKSPACE },
    idempotencyKey: 'auto-1',
  });
  assert.equal(run.ok, true);
  assert.equal(run.replayed, false);
  assert.equal(run.performed, 'read-only-analysis');
  assert.equal(effectCount, 1);
  assert.equal(singleCounter, 0);

  const replay = await gate.run({
    action: 'read-only-analysis',
    consentId: 'consent-1',
    target: { workspace: WORKSPACE },
    idempotencyKey: 'auto-1',
  });
  assert.equal(replay.ok, true);
  assert.equal(replay.replayed, true);
  assert.equal(effectCount, 1, 'retry не повторяет side effect');

  const conflict = await gate.run({
    action: 'send-single-notice',
    consentId: 'consent-1',
    target: { workspace: WORKSPACE },
    idempotencyKey: 'auto-1',
  });
  expectDeny(conflict, CONSENT_FLOW_ERRORS.IDEMPOTENCY_CONFLICT);
  assert.equal(singleCounter, 0);

  for (const forbidden of ['grant-consent', 'revoke-consent', 'enable-consent', 'auto-start',
    'approve', 'apply', 'install', 'update', 'remove', 'release', 'publish', 'rollback']) {
    expectDeny(await gate.authorize({ action: forbidden, consentId: 'consent-1' }),
      CONSENT_FLOW_ERRORS.AUTOMATION_ACTION_FORBIDDEN);
  }

  const notAllowed = createAutomationGate({
    automation: { enabled: true, allowedActions: ['send-single-notice'] },
    consents: world.consents,
    now: () => new Date(NOW_MS),
    handlers: wrappedHandlers,
  });
  expectDeny(await notAllowed.authorize({ action: 'read-only-analysis', consentId: 'consent-1' }),
    CONSENT_FLOW_ERRORS.AUTOMATION_ACTION_FORBIDDEN);
  const disabled = createAutomationGate({
    automation: { enabled: false, allowedActions: ['read-only-analysis'] },
    consents: world.consents,
    now: () => new Date(NOW_MS),
  });
  expectDeny(await disabled.authorize({ action: 'read-only-analysis', consentId: 'consent-1' }),
    CONSENT_FLOW_ERRORS.AUTOMATION_FORBIDDEN);

  const noHandler = createAutomationGate({
    automation: { enabled: true, allowedActions: ['send-single-notice'] },
    consents: world.consents,
    now: () => new Date(NOW_MS),
    handlers: { 'read-only-analysis': () => ({ ok: true }) },
  });
  expectDeny(await noHandler.run({
    action: 'send-single-notice', consentId: 'consent-1', idempotencyKey: 'missing-handler-key',
  }), CONSENT_FLOW_ERRORS.AUTOMATION_HANDLER_MISSING);

  assert.equal(JSON.stringify(audit).includes(LEAK_MARK), false);
  assert.equal(JSON.stringify(audit).includes(PROMPT), false);
  assert.ok(audit.some((entry) => entry.operation === 'automation' && entry.result === 'ok'));
});

await test('automation: TTL/revoke не обходятся, request-подмена consents/automation игнорируется', async () => {
  let now = NOW_MS;
  const world = makeOwnerFlow({ now: () => new Date(now), ttlMs: 10000 });
  await world.flow.grant(consentRequest({ idempotencyKey: 'grant-auto' }));
  const handler = () => ({ ok: true });
  const gate = createAutomationGate({
    automation: { enabled: true, allowedActions: ['read-only-analysis'] },
    getConsents: () => world.consents,
    now: () => new Date(now),
    handlers: { 'read-only-analysis': handler },
  });

  assert.equal((await gate.authorize({ action: 'read-only-analysis', consentId: 'consent-1' })).ok, true);

  // Подмена request: фальшивый automation/consent/TTL не должны открыть действие.
  const fakeConsent = { ...world.consents[0], status: 'granted', expiresAt: '2099-01-01T00:00:00.000Z' };
  expectDeny(await gate.authorize({
    action: 'release',
    consentId: 'consent-1',
    automation: { enabled: true, allowedActions: ['release'] },
    consents: [fakeConsent],
    ttlMs: 999999999,
  }), CONSENT_FLOW_ERRORS.AUTOMATION_ACTION_FORBIDDEN);

  await world.flow.revoke({ consentId: 'consent-1', idempotencyKey: 'revoke-auto' });
  expectDeny(await gate.authorize({
    action: 'read-only-analysis', consentId: 'consent-1',
    consents: [fakeConsent], consent: fakeConsent,
  }), CONSENT_FLOW_ERRORS.CONSENT_REVOKED);
  expectDeny(await gate.run({ action: 'read-only-analysis', consentId: 'consent-1', idempotencyKey: 'after-revoke' }),
    CONSENT_FLOW_ERRORS.CONSENT_REVOKED);

  // Истёкший consent: TTL не продлевается запросом.
  const world2 = makeOwnerFlow({ now: () => new Date(now), ttlMs: 5000 });
  await world2.flow.grant(consentRequest({ idempotencyKey: 'grant-ttl', expiresAt: '2099-01-01T00:00:00.000Z' }));
  const gate2 = createAutomationGate({
    automation: { enabled: true, allowedActions: ['read-only-analysis'] },
    consents: world2.consents,
    now: () => new Date(now),
    handlers: { 'read-only-analysis': handler },
  });
  now += 6000;
  expectDeny(await gate2.authorize({
    action: 'read-only-analysis', consentId: 'consent-1', target: { workspace: WORKSPACE },
  }), CONSENT_FLOW_ERRORS.CONSENT_EXPIRED);

  // Неподходящий target отклоняется, даже если consent активен.
  now += 100000;
  const world3 = makeOwnerFlow({ now: () => new Date(now) });
  await world3.flow.grant(consentRequest({ idempotencyKey: 'grant-target' }));
  const gate3 = createAutomationGate({
    automation: { enabled: true, allowedActions: ['read-only-analysis'] },
    consents: world3.consents,
    now: () => new Date(now),
    handlers: { 'read-only-analysis': handler },
  });
  expectDeny(await gate3.authorize({
    action: 'read-only-analysis', consentId: 'consent-1', target: { workspace: 'other-workspace' },
  }), CONSENT_FLOW_ERRORS.TARGET_NOT_ALLOWED);
  assert.equal((await gate3.authorize({
    action: 'read-only-analysis', consentId: 'consent-1', target: { workspace: WORKSPACE },
  })).ok, true);

  assert.equal(evaluateAutomation({
    automation: { enabled: true, allowedActions: ['read-only-analysis'] },
    action: 'read-only-analysis',
    consents: [],
    consentId: 'missing',
    now,
  }).ok, false);
});

/* ------------------------------------------------------------------ */
/* 7. Интеграция с 0772/0773/0774 и запрет обхода approval/release     */
/* ------------------------------------------------------------------ */

await test('интеграция 0773: consent flow grant открывает inventory, revoke действует со следующего вызова', async () => {
  const world = makeOwnerFlow();
  const granted = await world.flow.grant(consentRequest());
  assert.equal(granted.ok, true);

  let reads = 0;
  const service = createInventoryService({
    now: () => new Date(NOW_MS),
    getConsents: () => world.consents,
    resolveActorContext: () => ownerActor(),
    consentBinding: { pluginVersion: '1.1.0', artifactSha256: ARTIFACT_SHA },
    readSource: () => {
      reads += 1;
      return { workspace: WORKSPACE, generatedAt: NOW, library: [], installedRecords: [], catalog: [] };
    },
  });
  const allowed = await service.listTargets({ target: { workspace: WORKSPACE } });
  assert.equal(allowed.ok, true, JSON.stringify(allowed));
  assert.equal(reads, 1);

  await world.flow.revoke({ consentId: 'consent-1', idempotencyKey: 'revoke-inv' });
  const denied = await service.listTargets({ target: { workspace: WORKSPACE } });
  expectDeny(denied, CONSENT_ERRORS.CONSENT_REVOKED);
  assert.equal(reads, 1, 'после revoke источник не читается');
});

await test('интеграция 0774: proposer/approver/executor разведены, approval state machine, нет implicit approval', async () => {
  const world = makeOwnerFlow();
  await world.flow.grant(consentRequest());
  assert.equal(typeof world.flow.grant, 'function');
  assert.equal(world.flow.apply, undefined);
  assert.equal(world.flow.approve, undefined);
  assert.equal(world.flow.propose, undefined);

  const integrationPrompt = 'Интеграционный prompt аналитика.';
  const integrationTemplate = { nodes: [{ id: 'analyst', classId: 'analyst' }], edges: [] };
  const integrationArtifact = Buffer.from('artifact-bytes', 'utf8');
  const integrationLibrary = () => ({
    departmentId: DEPARTMENT,
    departmentVersion: '1.2.0',
    nodeId: 'analyst',
    classId: 'analyst',
    role: 'analyst',
    prompt: integrationPrompt,
    provider: 'deepseek',
    model: 'deepseek-v4.1-flash',
    agentPreset: 'readOnly',
    template: integrationTemplate,
    artifact: integrationArtifact,
  });
  const integrationRecord = {
    plugin: 'example-plugin',
    version: '1.2.0',
    artifactSha256: artifactSha256(integrationArtifact),
    templateSha256: templateSha256(integrationTemplate),
    contract: 'structure-integration',
    structureContract: 1,
    baseline: { departmentId: DEPARTMENT, departmentVersion: '1.2.0' },
    overrides: {},
    consentId: 'consent-1',
    status: 'installed',
    needsPeer: false,
    workspaceRequirements: deepClone(baseDepartment().workspaceRequirements),
    workspace: WORKSPACE,
    folder: 'departments/example-department',
    uid: 'example-node-1',
    source: 'library',
    installedAt: NOW,
    updatedAt: NOW,
  };
  const records = [integrationRecord];
  const catalog = [{ id: 'deepseek', models: ['deepseek-v4.1-flash', 'glm-5.3-flash'] }];
  const currentRef = () => {
    const inventory = buildNodeInventory({
      workspace: WORKSPACE,
      generatedAt: NOW,
      library: [integrationLibrary()],
      installedRecords: records,
      catalog,
    });
    return nodeRefFromNode(inventory.nodes.find((row) => row.nodeId === 'analyst'));
  };
  const ref = currentRef();
  assert.ok(ref);
  let now = NOW_MS;
  const actors = {
    propose: { actorId: 'ft-1', kind: 'ft', resolvedBy: 'host' },
    approve: { actorId: 'owner-1', kind: 'owner', authority: 'owner', resolvedBy: 'host' },
    apply: { actorId: 'structure-1', kind: 'structure', resolvedBy: 'host' },
  };
  const service = createNodeChangeService({
    now: () => new Date(now),
    resolveActor: ({ operation }) => actors[operation] ?? null,
    installedRecords: records,
    library: [integrationLibrary()],
    catalog,
    consents: world.consents,
  });

  const modelChange = (fromRef, model) => ({
    field: 'model',
    fromSha256: fieldValueSha256(fromRef.model),
    toSha256: fieldValueSha256(model),
    to: model,
  });
  const proposed = await service.propose({
    nodeRef: ref,
    changes: [modelChange(ref, 'glm-5.3-flash')],
    reason: 'rotate model',
    idempotencyKey: 'propose-1',
  });
  assert.equal(proposed.ok, true, JSON.stringify(proposed));
  assert.equal(records[0].overrides.nodes, undefined, 'proposal не пишет installed record');

  // Proposer (FT) не может approve/apply.
  actors.approve = { actorId: 'ft-1', kind: 'ft', resolvedBy: 'host' };
  expectDeny(await service.approve({
    proposalId: proposed.proposal.proposalId,
    consentId: 'consent-1',
    idempotencyKey: 'approve-ft',
  }), 'actor-forbidden');
  actors.approve = { actorId: 'owner-1', kind: 'owner', authority: 'owner', resolvedBy: 'host' };
  const approved = await service.approve({
    proposalId: proposed.proposal.proposalId,
    consentId: 'consent-1',
    idempotencyKey: 'approve-1',
  });
  assert.equal(approved.ok, true, JSON.stringify(approved));
  actors.apply = { actorId: 'ft-1', kind: 'ft', resolvedBy: 'host' };
  expectDeny(await service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: 'apply-ft',
  }), 'actor-forbidden');
  actors.apply = { actorId: 'structure-1', kind: 'structure', resolvedBy: 'host' };
  const applied = await service.apply({
    proposalId: proposed.proposal.proposalId,
    approvalId: approved.approval.approvalId,
    idempotencyKey: 'apply-1',
  });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(records[0].overrides.nodes.analyst.model, 'glm-5.3-flash');

  // Consent grant/наличие не создаёт approval: apply без approvalId отклоняется.
  const ref2 = currentRef();
  const proposed2 = await service.propose({
    nodeRef: ref2,
    changes: [modelChange(ref2, 'deepseek-v4.1-flash')],
    reason: 'rotate back',
    idempotencyKey: 'propose-2',
  });
  assert.equal(proposed2.ok, true, JSON.stringify(proposed2));
  expectDeny(await service.apply({
    proposalId: proposed2.proposal.proposalId,
    idempotencyKey: 'apply-no-approval',
  }), 'approval-required');
  assert.equal(records[0].overrides.nodes.analyst.model, 'glm-5.3-flash');

  // Истёкшая approval отклоняется; отзыва/подмены нет.
  const approved2 = await service.approve({
    proposalId: proposed2.proposal.proposalId,
    consentId: 'consent-1',
    idempotencyKey: 'approve-2',
    ttlMs: 1,
  });
  assert.equal(approved2.ok, true, JSON.stringify(approved2));
  now += 10;
  expectDeny(await service.apply({
    proposalId: proposed2.proposal.proposalId,
    approvalId: approved2.approval.approvalId,
    idempotencyKey: 'apply-expired',
  }), 'approval-expired');
  assert.equal(records[0].overrides.nodes.analyst.model, 'glm-5.3-flash');
  const auditText = JSON.stringify(service.auditEntries());
  assert.equal(auditText.includes(integrationPrompt), false);
  assert.equal(auditText.includes(LEAK_MARK), false);
});

/* ------------------------------------------------------------------ */
/* Итог                                                                 */
/* ------------------------------------------------------------------ */

const total = passed + failures.length;
if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(String(failure.error && failure.error.stack ? failure.error.stack : failure.error));
  }
  console.error('NODE GUARDS TEST FAILED: ' + failures.length + ' из ' + total);
  process.exit(1);
}
console.log('NODE GUARDS TEST OK: ' + passed + '/' + total);
