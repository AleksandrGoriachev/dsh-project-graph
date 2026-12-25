/**
 * Generic minimal UI Structure (задание 0779, Structure 1.1.0).
 *
 * Мост между браузерной панелью и host-сервисами: `structure.node-install.v1`
 * (0777), consent-flow и notice-flow (0778), а также inventory-статусом
 * установленных записей. Панель не читает файлы, не строит планы и не
 * подтверждает действия сама: она вызывает контрактные host-методы и получает
 * безопасный DTO. `actorContext`, `consent`, `approval`, `scope`, `expiresAt`
 * и identity-поля запроса браузера не являются authority и отбрасываются.
 */
import { randomUUID } from 'node:crypto';

import { CONSENT_ERRORS, isSafeWorkspaceId, normalizeTarget } from '../node-consent.js';
import { CONSENT_FLOW_ERRORS } from '../node-consent-flow.js';
import {
  INSTALL_ERRORS,
  INSTALL_SOURCES,
  compareSemver,
  isRecord,
  nonEmpty,
  semverOf,
  shaOf,
  slugOf,
} from '../node-install-core.js';
import { NOTICE_ERRORS } from '../node-notice.js';

export const INSTALL_PANEL_UNAVAILABLE = 'install-unavailable';

const SAFE_CODES = new Set([
  ...Object.values(INSTALL_ERRORS),
  ...Object.values(CONSENT_ERRORS),
  ...Object.values(CONSENT_FLOW_ERRORS),
  ...Object.values(NOTICE_ERRORS),
  'install-unavailable',
  'consent-unavailable',
  'notice-unavailable',
  'restart-unavailable',
]);

const SCOPE_KEYS = Object.freeze([
  'tasks', 'workflowArtifacts', 'handover', 'anchors', 'releases', 'git',
  'exchangeLetters', 'nodeMetadata', 'nodePrompts', 'nodeRuns',
  'sessions', 'rawSessions', 'credentials', 'foreignWorkspaces', 'externalTraining',
]);
const STATUSES = new Set(['installed', 'pending', 'disabled', 'removed', 'ready', 'needs-peer', 'degraded']);
const OPERATIONS = new Set(['install', 'update', 'remove']);
const CONSENT_STATES = new Set(['active', 'expired', 'revoked', 'inactive', 'granted', 'pending']);
const MAX_NOTICES = 50;

function fail(code, extra = {}) {
  return { ok: false, code: SAFE_CODES.has(code) ? code : INSTALL_PANEL_UNAVAILABLE, ...extra };
}

function safeCode(answer) {
  const raw = isRecord(answer) ? (nonEmpty(answer.code) || nonEmpty(answer.error)) : null;
  return raw && SAFE_CODES.has(raw) ? raw : INSTALL_PANEL_UNAVAILABLE;
}

function safeToken(value, max = 256) {
  if (typeof value !== 'string' || value.length === 0 || value.length > max) return null;
  if (/[\u0000-\u001f\u007f]/u.test(value)) return null;
  return value;
}

function safeSha(value) {
  return typeof value === 'string' && shaOf(value) ? value : null;
}

function safeSlug(value) {
  return typeof value === 'string' && slugOf(value) ? value : null;
}

function safeVersion(value) {
  return semverOf(value);
}

function safeIso(value) {
  if (typeof value !== 'string') return null;
  return Number.isFinite(Date.parse(value)) ? value : null;
}

function safeList(values) {
  const out = [];
  for (const value of Array.isArray(values) ? values : []) {
    const slug = safeSlug(value);
    if (slug && !out.includes(slug)) out.push(slug);
  }
  return out;
}

function safeActor(actor) {
  if (!isRecord(actor)) return null;
  const kind = safeSlug(actor.kind);
  const actorId = safeToken(actor.actorId, 128);
  if (!kind && !actorId) return null;
  return { ...(kind ? { kind } : {}), ...(actorId ? { actorId } : {}) };
}

function targetOf(runtime) {
  let raw;
  try {
    if (runtime && typeof runtime.getNodeInstallPanelTarget === 'function') raw = runtime.getNodeInstallPanelTarget();
    else if (runtime && runtime.nodeInstallPanelTarget !== undefined) raw = runtime.nodeInstallPanelTarget;
    else if (runtime && runtime.nodeInstallTarget !== undefined) raw = runtime.nodeInstallTarget;
  } catch {
    raw = undefined;
  }
  const parsed = normalizeTarget(raw);
  if (!parsed.ok) return null;
  const target = { ...parsed.target };
  if (isRecord(raw)) {
    const consentId = safeToken(raw.consentId, 128);
    const folder = safeToken(raw.folder, 256);
    const uid = safeToken(raw.uid, 256);
    const source = INSTALL_SOURCES.includes(raw.source) ? raw.source : null;
    const reason = safeToken(raw.reason, 200);
    if (consentId) target.consentId = consentId;
    if (folder) target.folder = folder;
    if (uid) target.uid = uid;
    if (source) target.source = source;
    if (reason) target.reason = reason;
  }
  return target;
}

function installServiceOf(runtime) {
  const value = runtime && (runtime.nodeInstallService || runtime.installService);
  if (!isRecord(value)) return null;
  /*
   * 0796: локальному снимку достаточно host-only inventoryLocal; старый
   * контрактный inventory тоже принимается. Fake/старый сервис без обоих
   * по-прежнему install-unavailable.
   */
  if (typeof value.inventory !== 'function' && typeof value.inventoryLocal !== 'function') return null;
  return value;
}

function consentFlowOf(runtime) {
  const value = runtime && (runtime.consentFlow || runtime.nodeConsentFlow);
  return isRecord(value) && typeof value.get === 'function' ? value : null;
}

function noticeFlowOf(runtime) {
  const value = runtime && (runtime.noticeFlow || runtime.nodeNoticeFlow);
  return isRecord(value) && typeof value.list === 'function' ? value : null;
}

function restartRequired(runtime) {
  try {
    if (runtime && typeof runtime.getNodeInstallRestartRequired === 'function') {
      return runtime.getNodeInstallRestartRequired() === true;
    }
    if (runtime && typeof runtime.nodeInstallRestartRequired === 'function') {
      return runtime.nodeInstallRestartRequired() === true;
    }
    return Boolean(runtime) && runtime.nodeInstallRestartRequired === true;
  } catch {
    return false;
  }
}

function projectScope(scope) {
  if (!isRecord(scope)) return {};
  const out = {};
  for (const key of SCOPE_KEYS) {
    if (typeof scope[key] === 'boolean') out[key] = scope[key];
  }
  return out;
}

function projectConsent(record, state) {
  if (!isRecord(record)) return null;
  const consentId = safeToken(record.consentId, 128);
  if (!consentId) return null;
  return {
    consentId,
    departmentId: safeSlug(record.departmentId),
    status: CONSENT_STATES.has(state) ? state : (CONSENT_STATES.has(record.status) ? record.status : 'inactive'),
    at: safeIso(record.at),
    expiresAt: safeIso(record.expiresAt),
    by: safeToken(record.by, 128),
    scope: projectScope(record.scope),
  };
}

function projectConsentAnswer(record, state) {
  const value = projectConsent(record, state);
  if (!value) return null;
  const actions = (Array.isArray(record.actions) ? record.actions : [])
    .map((item) => safeSlug(item)).filter(Boolean);
  return { ...value, actions };
}

function projectLibraryEntry(entry) {
  if (!isRecord(entry)) return null;
  const departmentId = safeSlug(entry.departmentId);
  const departmentVersion = safeVersion(entry.departmentVersion);
  const nodeId = safeSlug(entry.nodeId);
  if (!departmentId || !departmentVersion || !nodeId) return null;
  return {
    departmentId,
    departmentVersion,
    nodeId,
    classId: safeSlug(entry.classId),
    role: safeSlug(entry.role),
  };
}

function projectBaseNode(node) {
  if (!isRecord(node)) return null;
  if (!isSafeWorkspaceId(node.workspace)) return null;
  const departmentId = safeSlug(node.departmentId);
  const nodeId = safeSlug(node.nodeId);
  if (!departmentId || !nodeId) return null;
  return {
    workspace: node.workspace,
    departmentId,
    departmentVersion: safeVersion(node.departmentVersion),
    nodeId,
    classId: safeSlug(node.classId) || safeSlug(node.classIdDeclared),
    role: safeSlug(node.role),
    configSha256: safeSha(node.configSha256),
  };
}

function projectPlan(plan, runtime) {
  if (!isRecord(plan)) return null;
  const planId = safeToken(plan.planId, 128);
  const planSha256 = safeSha(plan.planSha256);
  if (!planId || !planSha256) return null;
  const operation = OPERATIONS.has(plan.operation) ? plan.operation : (plan.operation === 'rollback' ? 'rollback' : null);
  if (!operation) return null;
  const consequences = [];
  if (operation === 'rollback') consequences.push('restores-previous-record');
  else consequences.push('writes-installed-record');
  consequences.push('owner-approval-required');
  if (plan.needsPeer === true) consequences.push('needs-peer');
  if (safeSha(plan.installNoteId)) consequences.push('single-notice');
  if (restartRequired(runtime)) consequences.push('restart-required');
  const record = isRecord(plan.record) ? plan.record : null;
  const before = isRecord(plan.beforeRecord) ? plan.beforeRecord : null;
  return {
    planId,
    operation,
    planSha256,
    beforeSha256: safeSha(plan.beforeSha256),
    afterSha256: safeSha(plan.afterSha256),
    workspace: isSafeWorkspaceId(plan.workspace) ? plan.workspace : null,
    departmentId: safeSlug(plan.departmentId),
    departmentVersion: safeVersion(plan.departmentVersion),
    source: INSTALL_SOURCES.includes(plan.source) ? plan.source : null,
    consentId: safeToken(plan.consentId, 128),
    consentSha256: safeSha(plan.consentSha256),
    installNoteId: safeSha(plan.installNoteId),
    needsPeer: plan.needsPeer === true,
    missingPeers: safeList(plan.missingPeers),
    recordStatus: record && STATUSES.has(record.status) ? record.status : null,
    beforeStatus: before && STATUSES.has(before.status) ? before.status : null,
    consequences,
    installCard: isRecord(plan.installCard) ? {
      plugin: safeSlug(plan.installCard.plugin),
      version: safeVersion(plan.installCard.version),
      artifactSha256: safeSha(plan.installCard.artifactSha256),
    } : null,
  };
}

function projectApproval(approval) {
  if (!isRecord(approval)) return null;
  const approvalId = safeToken(approval.approvalId, 128);
  const planId = safeToken(approval.planId, 128);
  if (!approvalId || !planId) return null;
  return {
    approvalId,
    planId,
    planSha256: safeSha(approval.planSha256),
    operation: OPERATIONS.has(approval.operation) ? approval.operation : null,
    approvedBy: safeActor(approval.approvedBy),
    approvedAt: safeIso(approval.approvedAt),
    expiresAt: safeIso(approval.expiresAt),
    status: safeSlug(approval.status),
  };
}

function projectNotice(notice) {
  if (!isRecord(notice)) return null;
  const installNoteId = safeSha(notice.installNoteId);
  if (!installNoteId) return null;
  const status = ['pending-confirmation', 'sent', 'dismissed', 'expired'].includes(notice.status)
    ? notice.status : 'pending-confirmation';
  return {
    installNoteId,
    consentId: safeToken(notice.consentId, 128),
    departmentId: safeSlug(notice.departmentId),
    dedupeKey: safeToken(notice.dedupeKey, 128),
    status,
    createdAt: safeIso(notice.createdAt),
  };
}

function projectNotices(runtime) {
  const flow = noticeFlowOf(runtime);
  if (!flow) return { notices: [], code: 'notice-unavailable' };
  let list;
  try {
    list = flow.list();
  } catch {
    return { notices: [], code: 'notice-unavailable' };
  }
  const notices = (Array.isArray(list) ? list : [])
    .slice(-MAX_NOTICES)
    .map(projectNotice)
    .filter(Boolean);
  return { notices, code: null };
}

async function consentForItem(runtime, consentId) {
  if (!consentId) return { consent: null, code: null };
  const flow = consentFlowOf(runtime);
  if (!flow) return { consent: null, code: 'consent-unavailable' };
  try {
    const record = await flow.get(consentId);
    if (!isRecord(record)) return { consent: null, code: null };
    const state = typeof flow.state === 'function' ? await flow.state(consentId) : null;
    return { consent: projectConsentAnswer(record, state), code: null };
  } catch {
    return { consent: null, code: 'consent-unavailable' };
  }
}

function latestVersionFor(library, departmentId) {
  let best = null;
  for (const entry of library) {
    if (entry.departmentId !== departmentId) continue;
    try {
      if (!best || compareSemver(entry.departmentVersion, best) > 0) best = entry.departmentVersion;
    } catch { /* некорректная версия отбрасывается проекцией */ }
  }
  return best;
}

/**
 * Read-only снимок панели: статус установленных записей, доступные
 * library-записи, notices и согласия. Только host-сервисы; ошибки — кодами.
 */
export async function nodeInstallPanelFor(runtime, options) {
  const service = installServiceOf(runtime);
  if (!service) return { state: 'error', code: INSTALL_PANEL_UNAVAILABLE };
  const target = targetOf(runtime);
  /*
   * 0796: локальный owner-снимок без host-target/actor. Рабочий столбец —
   * только host-валидированный localWorkspace (корень графа из router-panel),
   * и только при наличии host-only local-методов сервиса. Fake/старый сервис
   * без них сохраняет прежний отказ target-not-allowed.
   */
  const localWorkspace = isRecord(options) && isSafeWorkspaceId(options.localWorkspace)
    ? options.localWorkspace : null;
  const localOnly = !target && localWorkspace !== null
    && typeof service.inventoryLocal === 'function';
  if (!target && !localOnly) return { state: 'error', code: 'target-not-allowed' };
  const workspace = target ? target.workspace : localWorkspace;
  let inventoryAnswer;
  try {
    inventoryAnswer = localOnly
      ? await service.inventoryLocal({ workspace })
      : await service.inventory({ workspace });
  } catch {
    return { state: 'error', code: INSTALL_PANEL_UNAVAILABLE };
  }
  if (!isRecord(inventoryAnswer) || inventoryAnswer.ok !== true) {
    return { state: 'error', code: safeCode(inventoryAnswer) };
  }
  const inventory = isRecord(inventoryAnswer.inventory) ? inventoryAnswer.inventory : null;
  if (!inventory) return { state: 'error', code: INSTALL_PANEL_UNAVAILABLE };
  let library = [];
  let libraryCode = null;
  const libraryMethod = localOnly ? service.listLibraryLocal : service.listLibrary;
  if (typeof libraryMethod === 'function') {
    try {
      const answer = await libraryMethod.call(service, { workspace });
      if (isRecord(answer) && answer.ok === true && Array.isArray(answer.entries)) {
        library = answer.entries.map(projectLibraryEntry).filter(Boolean);
      } else {
        libraryCode = safeCode(answer);
      }
    } catch {
      libraryCode = INSTALL_PANEL_UNAVAILABLE;
    }
  } else {
    libraryCode = INSTALL_PANEL_UNAVAILABLE;
  }
  const bases = (Array.isArray(inventory.nodes) ? inventory.nodes : [])
    .map(projectBaseNode)
    .filter(Boolean);
  const rawLocalByKey = new Map();
  if (localOnly) {
    for (const node of (Array.isArray(inventory.nodes) ? inventory.nodes : [])) {
      if (!isRecord(node)) continue;
      const departmentId = safeSlug(node.departmentId);
      const nodeId = safeSlug(node.nodeId);
      if (!departmentId || !nodeId) continue;
      rawLocalByKey.set([departmentId, nodeId].join('\u0000'), node);
    }
  }
  const doctorCache = new Map();
  const consentCache = new Map();
  const versionCache = new Map();
  const lookupDoctor = (base) => {
    const key = [workspace, base.departmentId, base.nodeId].join('\u0000');
    if (!doctorCache.has(key)) {
      doctorCache.set(key, (async () => {
        try {
          if (typeof service.doctor === 'function') {
            return await service.doctor({
              workspace,
              departmentId: base.departmentId,
              nodeId: base.nodeId,
            });
          }
        } catch { /* doctor недоступен: деградация в item.code */ }
        return null;
      })());
    }
    return doctorCache.get(key);
  };
  const lookupConsent = (consentId) => {
    if (!consentId) return Promise.resolve({ consent: null, code: null });
    if (!consentCache.has(consentId)) consentCache.set(consentId, consentForItem(runtime, consentId));
    return consentCache.get(consentId);
  };
  const availableVersionFor = (departmentId) => {
    if (!versionCache.has(departmentId)) versionCache.set(departmentId, latestVersionFor(library, departmentId));
    return versionCache.get(departmentId);
  };
  /* 0782: снимок — батч, а не N+1 последовательных await: doctor по узлам
     идут параллельно (с дедупликацией по target), consent-запросы
     кешируются на снимок по consentId. */
  const rows = await Promise.all(bases.map(async (base) => {
    const localNode = localOnly
      ? rawLocalByKey.get([base.departmentId, base.nodeId].join('\u0000'))
      : null;
    const doctor = localOnly ? null : await lookupDoctor(base);
    const doctorOk = isRecord(doctor) && doctor.ok === true;
    const record = isRecord(doctor) && isRecord(doctor.record) ? doctor.record : null;
    const status = localOnly
      ? (isRecord(localNode) && localNode.evaluable === true ? 'ready' : 'degraded')
      : (isRecord(doctor) && STATUSES.has(doctor.status)
        ? doctor.status : (doctorOk ? 'ready' : 'degraded'));
    const problems = [];
    if (localOnly) {
      const skipReason = isRecord(localNode) && nonEmpty(localNode.skipReason) ? localNode.skipReason : null;
      if (skipReason && SAFE_CODES.has(skipReason)) problems.push(skipReason);
    }
    for (const problem of (isRecord(doctor) && Array.isArray(doctor.problems) ? doctor.problems : [])) {
      const code = isRecord(problem) && nonEmpty(problem.code) ? problem.code : null;
      if (code && SAFE_CODES.has(code) && !problems.includes(code)) problems.push(code);
    }
    const consentId = record && nonEmpty(record.consentId) ? safeToken(record.consentId, 128) : null;
    const consentResult = await lookupConsent(consentId);
    const item = {
      ...base,
      status,
      needsPeer: isRecord(doctor) && doctor.needsPeer === true,
      missingPeers: isRecord(doctor) ? safeList(doctor.missingPeers) : [],
      recordStatus: record && STATUSES.has(record.status) ? record.status : null,
      consentId,
      consent: consentResult.consent,
      problems,
      availableVersion: availableVersionFor(base.departmentId),
    };
    const doctorCode = isRecord(doctor) && doctor.ok !== true ? safeCode(doctor) : null;
    if (doctorCode) item.code = doctorCode;
    return { item, consentCode: consentResult.code };
  }));
  const installed = [];
  let consentCode = null;
  for (const row of rows) {
    if (row.consentCode && !consentCode) consentCode = row.consentCode;
    installed.push(row.item);
  }
  const noticeResult = projectNotices(runtime);
  return {
    state: installed.length > 0 || library.length > 0 || noticeResult.notices.length > 0 ? 'ok' : 'empty',
    workspace,
    installed,
    library,
    notices: noticeResult.notices,
    ...(libraryCode ? { libraryCode } : {}),
    ...(noticeResult.code ? { noticeCode: noticeResult.code } : {}),
    ...(consentCode ? { consentCode } : {}),
    ...(restartRequired(runtime) ? { restartRequired: true } : {}),
  };
}

function safeRequestIdempotency(request) {
  const key = isRecord(request) ? safeToken(request.idempotencyKey, 128) : null;
  return key || 'ui-' + randomUUID();
}

function selectionOf(request, target) {
  const req = isRecord(request) ? request : {};
  const operation = OPERATIONS.has(req.operation) ? req.operation : null;
  const departmentId = target.departmentId || safeSlug(req.departmentId);
  return {
    operation,
    departmentId,
    departmentVersion: target.departmentVersion || safeVersion(req.departmentVersion),
    nodeId: target.nodeId || safeSlug(req.nodeId),
  };
}

/**
 * Host-mediated действие панели. Возвращает только безопасный DTO; authority
 * (actor/consent/approval/scope/ttl) из браузерного запроса не принимается.
 */
export async function nodeInstallPanelAction(runtime, request) {
  const req = isRecord(request) ? request : {};
  const action = nonEmpty(req.action);
  const target = targetOf(runtime);
  if (!target) return fail('target-not-allowed');
  const service = installServiceOf(runtime);
  if (!service) return fail(INSTALL_PANEL_UNAVAILABLE);
  const selection = selectionOf(req, target);

  if (action === 'plan') {
    if (!selection.operation) return fail('request-invalid');
    const args = {
      operation: selection.operation,
      workspace: target.workspace,
      source: target.source || 'library',
      ...(selection.departmentId ? { departmentId: selection.departmentId } : {}),
      ...(selection.departmentVersion ? { departmentVersion: selection.departmentVersion } : {}),
      ...(target.consentId ? { consentId: target.consentId } : {}),
      ...(target.folder ? { folder: target.folder } : {}),
      ...(target.uid ? { uid: target.uid } : {}),
      ...(target.reason ? { reason: target.reason } : {}),
    };
    let answer;
    try { answer = await service.plan(args); } catch { return fail(INSTALL_PANEL_UNAVAILABLE); }
    if (!isRecord(answer) || answer.ok !== true) return { ok: false, code: safeCode(answer) };
    const plan = projectPlan(answer.plan, runtime);
    if (!plan) return fail(INSTALL_PANEL_UNAVAILABLE);
    const consent = plan.consentId ? await consentForItem(runtime, plan.consentId) : { consent: null };
    return { ok: true, plan, ...(consent.consent ? { consent: consent.consent } : {}) };
  }

  if (action === 'approve') {
    const planId = safeToken(req.planId, 128);
    if (!planId) return fail('plan-not-found');
    let answer;
    try {
      answer = await service.approve({ planId, idempotencyKey: safeRequestIdempotency(req) });
    } catch { return fail(INSTALL_PANEL_UNAVAILABLE); }
    if (!isRecord(answer) || answer.ok !== true) return { ok: false, code: safeCode(answer) };
    const approval = projectApproval(answer.approval);
    if (!approval) return fail(INSTALL_PANEL_UNAVAILABLE);
    return { ok: true, approval, replayed: answer.replayed === true };
  }

  if (action === 'apply') {
    const planId = safeToken(req.planId, 128);
    const approvalId = safeToken(req.approvalId, 128);
    if (!planId || !approvalId) return fail('approval-required');
    let operation = selection.operation;
    if (!operation && typeof service.getPlan === 'function') {
      try {
        const stored = service.getPlan(planId);
        if (isRecord(stored) && OPERATIONS.has(stored.operation)) operation = stored.operation;
      } catch { operation = null; }
    }
    if (!operation) return fail('request-invalid');
    const key = safeRequestIdempotency(req);
    const args = { planId, approvalId, idempotencyKey: key };
    let answer;
    try {
      if (operation === 'install') answer = await service.install(args);
      else if (operation === 'update') answer = await service.update(args);
      else answer = await service.remove(args);
    } catch { return fail(INSTALL_PANEL_UNAVAILABLE); }
    if (!isRecord(answer)) return fail(INSTALL_PANEL_UNAVAILABLE);
    const ok = answer.ok === true;
    const code = ok ? null : safeCode(answer);
    return {
      ok,
      ...(code ? { code } : {}),
      committed: answer.committed === true,
      operation,
      planId,
      approvalId,
      changeId: safeToken(answer.changeId, 128),
      workspace: isSafeWorkspaceId(answer.workspace) ? answer.workspace : target.workspace,
      departmentId: safeSlug(answer.departmentId),
      departmentVersion: safeVersion(answer.departmentVersion),
      needsPeer: answer.needsPeer === true,
      missingPeers: safeList(answer.missingPeers),
      installNoteId: safeSha(answer.installNoteId),
      consentId: safeToken(answer.consentId, 128),
      replayed: answer.replayed === true,
      idempotent: answer.idempotent === true,
      ...(restartRequired(runtime) ? { restartRequired: true } : {}),
    };
  }

  if (action === 'consent-revoke') {
    const flow = consentFlowOf(runtime);
    if (!flow || typeof flow.revoke !== 'function') return fail('consent-unavailable');
    const consentId = safeToken(req.consentId, 128) || target.consentId || null;
    if (!consentId) return fail('consent-not-found');
    let answer;
    try {
      answer = await flow.revoke({ consentId, idempotencyKey: safeRequestIdempotency(req) });
    } catch { return fail('consent-unavailable'); }
    if (!isRecord(answer) || answer.ok !== true) return { ok: false, code: safeCode(answer) };
    return {
      ok: true,
      consentId: safeToken(answer.consentId, 128) || consentId,
      revoked: answer.revoked === true,
      replayed: answer.replayed === true,
    };
  }

  if (action === 'notice-send' || action === 'notice-dismiss') {
    const flow = noticeFlowOf(runtime);
    if (!flow) return fail('notice-unavailable');
    const installNoteId = safeSha(req.installNoteId);
    if (!installNoteId) return fail('notice-not-found');
    const method = action === 'notice-send' ? 'send' : 'dismiss';
    if (typeof flow[method] !== 'function') return fail('notice-unavailable');
    let answer;
    try { answer = await flow[method]({ installNoteId }); } catch { return fail('notice-unavailable'); }
    if (!isRecord(answer) || answer.ok !== true) return { ok: false, code: safeCode(answer) };
    return {
      ok: true,
      notice: projectNotice(answer.notice),
      replayed: answer.replayed === true,
      ...(answer.emitted === true ? { emitted: true } : {}),
    };
  }

  if (action === 'restart') {
    if (!runtime || typeof runtime.requestNodeInstallRestart !== 'function') return fail('restart-unavailable');
    try {
      const answer = await runtime.requestNodeInstallRestart({ workspace: target.workspace });
      return { ok: answer !== false, ...(restartRequired(runtime) ? { restartRequired: true } : {}) };
    } catch {
      return fail('restart-unavailable');
    }
  }

  return fail('request-invalid');
}
