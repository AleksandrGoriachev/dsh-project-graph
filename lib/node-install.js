/**
 * Generic install standard: host-side lifecycle (задание 0777, Structure 1.1.0).
 *
 * Сервис `structure.node-install.v1`: plan -> owner/host approval -> install/
 * update/remove/rollback installed record, doctor/needs-peer, host-side
 * лимиты inventory/библиотечного списка и sanitized audit.
 *
 * actor разрешает только host-resolver; FT-поля actor/approval/consent и
 * request.limits не доверяются. plan — неизменяемый read-only артефакт с
 * exact hashes; approval выдаёт owner/host, не requester; исполняет
 * Structure/host, не requester/approver. Все проверки и расчёт новой записи
 * идут до единственной commit-операции; сбой commit не оставляет следа и не
 * расходует approval; retry идемпотентен. baseline и overrides раздельны;
 * folder/uid обязательны только для source=exchange/package; лимиты задаёт
 * только host. Модуль не пишет ФС/сеть: host-состояние читается через
 * getters, запись — через commitInstalledRecord hook или массив records.
 */
import { buildNodeInventory, canonicalJson, sha256Hex } from './node-inventory.js';
import { isSafeWorkspaceId } from './node-consent.js';
import {
  actorIs,
  deepFreeze,
  safeToken,
} from './node-change-core.js';
import {
  INSTALL_ERRORS,
  NODE_INSTALL_SERVICE,
  clone,
  isRecord,
  nonEmpty,
  normalizeFolder,
  positiveInt,
  sameJson,
} from './node-install-core.js';
import { analyzeInstalledRecord } from './node-install-artifacts.js';
import {
  createInstallHost,
  MAX_INSTALL_APPROVAL_TTL_MS,
} from './node-install-host.js';
import { createInstallPlanner } from './node-install-plans.js';

export { DEFAULT_INSTALL_APPROVAL_TTL_MS, MAX_INSTALL_APPROVAL_TTL_MS } from './node-install-host.js';

export function createNodeInstallService(options = {}) {
  const host = createInstallHost(options);
  const planner = createInstallPlanner(host);
  const {
    settings,
    classes,
    approvalTtlMs,
    idempotencyLimit,
    auditLog,
    limits,
    rateLimiter,
    plans,
    approvals,
    approvalIdempotency,
    mutationIdempotency,
    changes,
    nowMs,
    nowIso,
    deny,
    remember,
    readRecords,
    readLibrary,
    inventoryLibrary,
    readCatalog,
    readConsents,
    readPeers,
    resolveActor,
    emitAudit,
    consentFor,
    departmentOfRecord,
    pluginVersionOfRecord,
    recordIdentity,
    matchesIdentity,
    findTargetRecord,
    collisionProblem,
    storePlan,
    commitRecord,
  } = host;
  const { buildInstallPlan, buildUpdatePlan, buildRemovePlan, buildRollbackPlan } = planner;

  async function plan(request) {
    const req = isRecord(request) ? request : {};
    const operation = nonEmpty(req.operation) || 'install';
    if (!['install', 'update', 'remove', 'rollback'].includes(operation)) {
      return deny(INSTALL_ERRORS.REQUEST_INVALID);
    }
    const actor = await resolveActor('plan', req);
    if (!actor) {
      await emitAudit({ phase: 'plan', operation, result: 'denied', code: INSTALL_ERRORS.ACTOR_REQUIRED });
      return deny(INSTALL_ERRORS.ACTOR_REQUIRED);
    }
    let built;
    if (operation === 'install') built = await buildInstallPlan(req, actor);
    else if (operation === 'update') built = await buildUpdatePlan(req, actor);
    else if (operation === 'remove') built = await buildRemovePlan(req);
    else built = await buildRollbackPlan(req);
    if (!built.ok) {
      await emitAudit({
        phase: 'plan', operation, result: 'denied', code: built.code,
        workspace: req.workspace, reason: req.reason,
      }, actor);
      const response = deny(built.code);
      if (built.errors) response.errors = built.errors;
      return response;
    }
    const stored = storePlan(built, actor);
    await emitAudit({
      phase: 'plan', operation, result: 'ok', planId: stored.planId,
      planSha256: stored.planSha256, workspace: stored.workspace,
      departmentId: stored.departmentId, departmentVersion: stored.departmentVersion,
      uid: stored.uid, folder: stored.folder, installNoteId: stored.installNoteId,
      consentId: stored.consentId, needsPeer: stored.needsPeer,
      missingPeers: stored.missingPeers,
      before: stored.beforeRecord, after: stored.record, reason: req.reason,
    }, actor);
    return { ok: true, plan: clone(stored) };
  }

  async function approve(request) {
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor('approve', req);
    if (!actor) {
      await emitAudit({ phase: 'approve', result: 'denied', code: INSTALL_ERRORS.ACTOR_REQUIRED });
      return deny(INSTALL_ERRORS.ACTOR_REQUIRED);
    }
    if (!actorIs(actor, ['owner', 'host'])) {
      await emitAudit({ phase: 'approve', result: 'denied', code: INSTALL_ERRORS.ACTOR_FORBIDDEN }, actor);
      return deny(INSTALL_ERRORS.ACTOR_FORBIDDEN);
    }
    const key = safeToken(req.idempotencyKey);
    if (!key) {
      await emitAudit({ phase: 'approve', result: 'denied', code: INSTALL_ERRORS.IDEMPOTENCY_KEY_REQUIRED }, actor);
      return deny(INSTALL_ERRORS.IDEMPOTENCY_KEY_REQUIRED);
    }
    const planId = nonEmpty(req.planId);
    const targetPlan = planId ? plans.get(planId) : null;
    if (!targetPlan) {
      await emitAudit({ phase: 'approve', result: 'denied', code: INSTALL_ERRORS.PLAN_NOT_FOUND }, actor);
      return deny(INSTALL_ERRORS.PLAN_NOT_FOUND);
    }
    if (actor.actorId === targetPlan.requestedBy.actorId) {
      await emitAudit({ phase: 'approve', result: 'denied', code: INSTALL_ERRORS.ACTOR_FORBIDDEN, planId }, actor);
      return deny(INSTALL_ERRORS.ACTOR_FORBIDDEN);
    }
    const consents = await readConsents();
    const consentRecord = targetPlan.operation === 'rollback'
      ? targetPlan.beforeRecord
      : (targetPlan.record || targetPlan.beforeRecord);
    const consent = consentFor(consents, targetPlan.consentId, {
      workspace: targetPlan.workspace,
      departmentId: targetPlan.departmentId,
      artifactSha256: consentRecord ? consentRecord.artifactSha256 : null,
      pluginVersion: consentRecord ? pluginVersionOfRecord(consentRecord) : null,
    });
    if (!consent.ok) {
      await emitAudit({ phase: 'approve', result: 'denied', code: consent.code, planId, consentId: targetPlan.consentId }, actor);
      return deny(consent.code);
    }
    if (consent.consentSha256 !== targetPlan.consentSha256) {
      await emitAudit({ phase: 'approve', result: 'denied', code: INSTALL_ERRORS.CONSENT_MISMATCH, planId }, actor);
      return deny(INSTALL_ERRORS.CONSENT_MISMATCH);
    }
    const ttlMs = Math.min(positiveInt(req.ttlMs, approvalTtlMs), MAX_INSTALL_APPROVAL_TTL_MS);
    const digest = sha256Hex(canonicalJson({
      actorId: actor.actorId, planId, consentId: targetPlan.consentId, ttlMs,
    }));
    const existing = approvalIdempotency.get(key);
    if (existing) {
      if (existing.digest !== digest) {
        await emitAudit({ phase: 'approve', result: 'denied', code: INSTALL_ERRORS.IDEMPOTENCY_CONFLICT, planId }, actor);
        return deny(INSTALL_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      const approval = approvals.get(existing.approvalId);
      await emitAudit({ phase: 'approve', result: 'ok', planId, approvalId: approval.approvalId, replayed: true }, actor);
      return { ok: true, approval: clone(approval), replayed: true };
    }
    const approvedAt = nowIso();
    const expiresAt = new Date(nowMs() + ttlMs).toISOString();
    const approvedBy = { actorId: actor.actorId, kind: actor.kind, resolvedBy: 'host' };
    if (nonEmpty(actor.sessionId)) approvedBy.sessionId = actor.sessionId;
    const approvalCore = {
      kind: 'node-install-approval',
      idempotencyKey: key,
      planId: targetPlan.planId,
      planSha256: targetPlan.planSha256,
      operation: targetPlan.operation,
      workspace: targetPlan.workspace,
      departmentId: targetPlan.departmentId,
      departmentVersion: targetPlan.departmentVersion,
      uid: targetPlan.uid ?? null,
      folder: targetPlan.folder ?? null,
      beforeSha256: targetPlan.beforeSha256 ?? null,
      afterSha256: targetPlan.afterSha256 ?? null,
      installNoteId: targetPlan.installNoteId ?? null,
      consentId: targetPlan.consentId,
      consentSha256: targetPlan.consentSha256,
      approvedBy,
      approvedAt,
      expiresAt,
      status: 'approved',
    };
    const approvalId = 'iap-' + sha256Hex(canonicalJson(approvalCore)).slice(0, 16);
    const approval = deepFreeze({ ...approvalCore, approvalId });
    approvals.set(approvalId, approval);
    while (approvals.size > idempotencyLimit) approvals.delete(approvals.keys().next().value);
    remember(approvalIdempotency, key, { digest, approvalId });
    await emitAudit({
      phase: 'approve', result: 'ok', planId, approvalId,
      consentId: targetPlan.consentId, installNoteId: targetPlan.installNoteId, replayed: false,
    }, actor);
    return { ok: true, approval: clone(approval), replayed: false };
  }

  function approvalInvalidReason(approval, targetPlan) {
    if (!isRecord(approval) || approval.kind !== 'node-install-approval') return INSTALL_ERRORS.APPROVAL_INVALID;
    if (!isRecord(approval.approvedBy) || approval.approvedBy.resolvedBy !== 'host') return INSTALL_ERRORS.APPROVAL_INVALID;
    if (approval.status === 'revoked') return INSTALL_ERRORS.APPROVAL_REVOKED;
    if (approval.status === 'used') return INSTALL_ERRORS.APPROVAL_USED;
    if (approval.status !== 'approved') return INSTALL_ERRORS.APPROVAL_INVALID;
    if (Date.parse(approval.expiresAt) <= nowMs()) return INSTALL_ERRORS.APPROVAL_EXPIRED;
    if (approval.planId !== targetPlan.planId) return INSTALL_ERRORS.APPROVAL_STALE;
    if (approval.planSha256 !== targetPlan.planSha256) return INSTALL_ERRORS.APPROVAL_STALE;
    if (approval.operation !== targetPlan.operation) return INSTALL_ERRORS.APPROVAL_STALE;
    if (approval.workspace !== targetPlan.workspace) return INSTALL_ERRORS.APPROVAL_STALE;
    if (approval.departmentId !== targetPlan.departmentId) return INSTALL_ERRORS.APPROVAL_STALE;
    if (approval.departmentVersion !== targetPlan.departmentVersion) return INSTALL_ERRORS.APPROVAL_STALE;
    if ((approval.uid ?? null) !== (targetPlan.uid ?? null)) return INSTALL_ERRORS.APPROVAL_STALE;
    if ((approval.folder ?? null) !== (targetPlan.folder ?? null)) return INSTALL_ERRORS.APPROVAL_STALE;
    if (approval.beforeSha256 !== (targetPlan.beforeSha256 ?? null)) return INSTALL_ERRORS.APPROVAL_STALE;
    if (approval.afterSha256 !== (targetPlan.afterSha256 ?? null)) return INSTALL_ERRORS.APPROVAL_STALE;
    if ((approval.installNoteId ?? null) !== (targetPlan.installNoteId ?? null)) return INSTALL_ERRORS.APPROVAL_STALE;
    if (approval.consentId !== targetPlan.consentId) return INSTALL_ERRORS.APPROVAL_STALE;
    if (approval.consentSha256 !== targetPlan.consentSha256) return INSTALL_ERRORS.APPROVAL_STALE;
    return null;
  }

  async function execute(operation, request) {
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor(operation, req);
    if (!actor) {
      await emitAudit({ phase: operation, result: 'denied', code: INSTALL_ERRORS.ACTOR_REQUIRED });
      return deny(INSTALL_ERRORS.ACTOR_REQUIRED);
    }
    if (!actorIs(actor, ['structure', 'host'])) {
      await emitAudit({ phase: operation, result: 'denied', code: INSTALL_ERRORS.ACTOR_FORBIDDEN }, actor);
      return deny(INSTALL_ERRORS.ACTOR_FORBIDDEN);
    }
    const key = safeToken(req.idempotencyKey);
    if (!key) {
      await emitAudit({ phase: operation, result: 'denied', code: INSTALL_ERRORS.IDEMPOTENCY_KEY_REQUIRED }, actor);
      return deny(INSTALL_ERRORS.IDEMPOTENCY_KEY_REQUIRED);
    }
    const planId = nonEmpty(req.planId);
    const approvalId = nonEmpty(req.approvalId);
    if (!planId) {
      await emitAudit({ phase: operation, result: 'denied', code: INSTALL_ERRORS.PLAN_NOT_FOUND }, actor);
      return deny(INSTALL_ERRORS.PLAN_NOT_FOUND);
    }
    if (!approvalId) {
      await emitAudit({ phase: operation, result: 'denied', code: INSTALL_ERRORS.APPROVAL_REQUIRED, planId }, actor);
      return deny(INSTALL_ERRORS.APPROVAL_REQUIRED);
    }
    const digest = sha256Hex(canonicalJson({ actorId: actor.actorId, planId, approvalId }));
    const replay = mutationIdempotency.get(key);
    if (replay) {
      if (replay.digest !== digest) {
        await emitAudit({ phase: operation, result: 'denied', code: INSTALL_ERRORS.IDEMPOTENCY_CONFLICT, planId, approvalId }, actor);
        return deny(INSTALL_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      const result = { ...clone(replay.result), idempotent: true, replayed: true };
      await emitAudit({
        phase: operation, result: result.ok ? 'ok' : 'denied', code: result.code,
        planId, approvalId, changeId: result.changeId, workspace: result.workspace,
        after: result.record, replayed: true, idempotent: true, reason: req.reason,
      }, actor);
      return result;
    }
    const targetPlan = plans.get(planId);
    if (!targetPlan) {
      await emitAudit({ phase: operation, result: 'denied', code: INSTALL_ERRORS.PLAN_NOT_FOUND, approvalId }, actor);
      return deny(INSTALL_ERRORS.PLAN_NOT_FOUND);
    }
    if (targetPlan.operation !== operation) {
      await emitAudit({ phase: operation, result: 'denied', code: INSTALL_ERRORS.REQUEST_INVALID, planId, approvalId }, actor);
      return deny(INSTALL_ERRORS.REQUEST_INVALID);
    }
    const approval = approvals.get(approvalId);
    if (!approval) {
      await emitAudit({ phase: operation, result: 'denied', code: INSTALL_ERRORS.APPROVAL_INVALID, planId, approvalId }, actor);
      return deny(INSTALL_ERRORS.APPROVAL_INVALID);
    }
    const invalid = approvalInvalidReason(approval, targetPlan);
    if (invalid) {
      await emitAudit({ phase: operation, result: 'denied', code: invalid, planId, approvalId }, actor);
      return deny(invalid);
    }
    if (actor.actorId === targetPlan.requestedBy.actorId
      || actor.actorId === approval.approvedBy.actorId) {
      await emitAudit({ phase: operation, result: 'denied', code: INSTALL_ERRORS.ACTOR_FORBIDDEN, planId, approvalId }, actor);
      return deny(INSTALL_ERRORS.ACTOR_FORBIDDEN);
    }
    const consents = await readConsents();
    const expectedForConsent = targetPlan.operation === 'rollback'
      ? targetPlan.beforeRecord
      : (targetPlan.record || targetPlan.beforeRecord);
    const consent = consentFor(consents, targetPlan.consentId, {
      workspace: targetPlan.workspace,
      departmentId: targetPlan.departmentId,
      artifactSha256: expectedForConsent ? expectedForConsent.artifactSha256 : null,
      pluginVersion: expectedForConsent ? pluginVersionOfRecord(expectedForConsent) : null,
    });
    if (!consent.ok) {
      await emitAudit({
        phase: operation, result: 'denied', code: consent.code,
        planId, approvalId, consentId: targetPlan.consentId, workspace: targetPlan.workspace,
      }, actor);
      return deny(consent.code);
    }
    if (consent.consentSha256 !== targetPlan.consentSha256) {
      await emitAudit({
        phase: operation, result: 'denied', code: INSTALL_ERRORS.CONSENT_MISMATCH,
        planId, approvalId, consentId: targetPlan.consentId, workspace: targetPlan.workspace,
      }, actor);
      return deny(INSTALL_ERRORS.CONSENT_MISMATCH);
    }
    const records = await readRecords();
    let previous = null;
    let next = null;
    if (operation === 'install') {
      const collision = collisionProblem(records, targetPlan.record);
      if (collision) {
        await emitAudit({ phase: operation, result: 'denied', code: collision, planId, approvalId }, actor);
        return deny(collision);
      }
      previous = null;
      next = clone(targetPlan.record);
    } else if (operation === 'update' || operation === 'remove') {
      const identity = recordIdentity(targetPlan.beforeRecord);
      const current = records.find((record) => isRecord(record) && matchesIdentity(record, identity));
      if (!current || !sameJson(current, targetPlan.beforeRecord)) {
        await emitAudit({ phase: operation, result: 'denied', code: INSTALL_ERRORS.PLAN_STALE, planId, approvalId }, actor);
        return deny(INSTALL_ERRORS.PLAN_STALE);
      }
      previous = current;
      next = clone(targetPlan.record);
      if (operation === 'update') {
        const collision = collisionProblem(records, next, current);
        if (collision) {
          await emitAudit({ phase: operation, result: 'denied', code: collision, planId, approvalId }, actor);
          return deny(collision);
        }
      }
    } else {
      const rollback = targetPlan.rollback;
      const expected = rollback.expectedNext;
      const current = records.find((record) => isRecord(record)
        && matchesIdentity(record, recordIdentity(expected)));
      if (!current || !sameJson(current, expected)) {
        await emitAudit({ phase: operation, result: 'denied', code: INSTALL_ERRORS.ROLLBACK_CONFLICT, planId, approvalId }, actor);
        return deny(INSTALL_ERRORS.ROLLBACK_CONFLICT);
      }
      previous = current;
      next = rollback.restoreRecord ? clone(rollback.restoreRecord) : null;
    }
    const changeId = 'ich-' + sha256Hex(canonicalJson({ planId, approvalId, key })).slice(0, 16);
    try {
      await commitRecord(previous, next, {
        operation,
        changeId,
        planId,
        approvalId,
        rollback: operation === 'rollback',
      });
    } catch {
      await emitAudit({
        phase: operation, result: 'denied', code: INSTALL_ERRORS.COMMIT_FAILED,
        planId, approvalId, workspace: targetPlan.workspace, reason: req.reason,
      }, actor);
      return deny(INSTALL_ERRORS.COMMIT_FAILED);
    }
    const appliedAt = nowIso();
    const change = {
      changeId,
      operation,
      planId,
      planSha256: targetPlan.planSha256,
      approvalId,
      consentId: targetPlan.consentId,
      workspace: targetPlan.workspace,
      departmentId: targetPlan.departmentId,
      departmentVersion: targetPlan.departmentVersion,
      uid: targetPlan.uid ?? null,
      folder: targetPlan.folder ?? null,
      installNoteId: targetPlan.installNoteId ?? null,
      previous: clone(previous),
      next: next ? clone(next) : null,
      before: previous ? clone(previous) : null,
      after: next ? clone(next) : null,
      appliedAt,
      status: 'applied',
      requestedBy: { actorId: targetPlan.requestedBy.actorId, kind: targetPlan.requestedBy.kind },
      approvedBy: { actorId: approval.approvedBy.actorId, kind: approval.approvedBy.kind },
      executedBy: { actorId: actor.actorId, kind: actor.kind },
    };
    if (operation === 'rollback') {
      const original = changes.get(targetPlan.rollback.changeId);
      if (original) {
        original.status = 'rolled-back';
        original.rolledBackAt = appliedAt;
        original.rolledBackBy = changeId;
      }
      change.rollbackOf = targetPlan.rollback.changeId;
    }
    changes.set(changeId, change);
    approvals.set(approvalId, deepFreeze({
      ...approval,
      status: 'used',
      usedAt: appliedAt,
      usedBy: changeId,
    }));
    const needsPeerFail = (operation === 'install' || operation === 'update') && targetPlan.needsPeer === true;
    const result = {
      ok: !needsPeerFail,
      ...(needsPeerFail ? { code: INSTALL_ERRORS.NEEDS_PEER, error: INSTALL_ERRORS.NEEDS_PEER } : {}),
      operation,
      committed: true,
      planId,
      approvalId,
      changeId,
      consentId: targetPlan.consentId,
      workspace: targetPlan.workspace,
      departmentId: targetPlan.departmentId,
      departmentVersion: targetPlan.departmentVersion,
      uid: targetPlan.uid ?? null,
      folder: targetPlan.folder ?? null,
      installNoteId: targetPlan.installNoteId ?? null,
      installCard: targetPlan.installCard ?? null,
      installNote: targetPlan.installNote ?? null,
      needsPeer: targetPlan.needsPeer === true,
      missingPeers: targetPlan.missingPeers ?? [],
      before: previous ? clone(previous) : null,
      after: next ? clone(next) : null,
      record: next ? clone(next) : null,
      replayed: false,
      idempotent: false,
    };
    remember(mutationIdempotency, key, { digest, result: clone(result) });
    await emitAudit({
      phase: operation, result: needsPeerFail ? 'denied' : 'ok', code: needsPeerFail ? INSTALL_ERRORS.NEEDS_PEER : null,
      planId, approvalId, changeId, consentId: targetPlan.consentId,
      workspace: targetPlan.workspace, departmentId: targetPlan.departmentId,
      departmentVersion: targetPlan.departmentVersion, uid: targetPlan.uid, folder: targetPlan.folder,
      installNoteId: targetPlan.installNoteId, needsPeer: targetPlan.needsPeer,
      missingPeers: targetPlan.missingPeers, committed: true, replayed: false, idempotent: false,
      before: previous, after: next, reason: req.reason,
    }, actor);
    return result;
  }

  async function doctor(request) {
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor('doctor', req);
    if (!actor) return deny(INSTALL_ERRORS.ACTOR_REQUIRED);
    const workspace = nonEmpty(req.workspace);
    if (!isSafeWorkspaceId(workspace)) return deny(INSTALL_ERRORS.REQUEST_INVALID);
    const records = await readRecords();
    const target = findTargetRecord(records, req, workspace);
    if (!target.ok) return target;
    const record = target.record;
    const peers = await readPeers(workspace);
    const analysis = analyzeInstalledRecord(record, { classes, peers });
    const problems = [...analysis.problems];
    for (const other of records) {
      if (!isRecord(other) || other === record || other.status === 'removed' || other.workspace !== workspace) continue;
      if (nonEmpty(record.uid) && other.uid === record.uid) problems.push({ code: INSTALL_ERRORS.UID_DUPLICATE });
      if (nonEmpty(record.folder) && nonEmpty(other.folder)) {
        const left = normalizeFolder(record.folder);
        const right = normalizeFolder(other.folder);
        if (left.ok && right.ok && left.folder === right.folder) problems.push({ code: INSTALL_ERRORS.FOLDER_COLLISION });
      }
    }
    const consents = await readConsents();
    const consent = consentFor(consents, record.consentId, {
      workspace,
      departmentId: departmentOfRecord(record),
      artifactSha256: record.artifactSha256,
      pluginVersion: pluginVersionOfRecord(record),
    });
    if (!consent.ok) problems.push({ code: consent.code });
    const ok = problems.length === 0 && !analysis.needsPeer;
    const result = {
      ok,
      needsPeer: analysis.needsPeer,
      missingPeers: analysis.missingPeers,
      status: analysis.needsPeer ? 'needs-peer' : (ok ? 'ready' : 'degraded'),
      problems,
      consentActive: consent.ok,
      record: clone(record),
    };
    await emitAudit({
      phase: 'doctor', operation: 'doctor', result: ok ? 'ok' : 'denied',
      code: ok ? null : (analysis.needsPeer ? INSTALL_ERRORS.NEEDS_PEER : (problems[0] ? problems[0].code : INSTALL_ERRORS.REQUEST_INVALID)),
      workspace, departmentId: departmentOfRecord(record), departmentVersion: record.version,
      uid: record.uid, folder: record.folder, needsPeer: analysis.needsPeer,
      missingPeers: analysis.missingPeers,
    }, actor);
    return result;
  }

  async function readInventory(request, kind) {
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor(kind, req);
    if (!actor) return deny(INSTALL_ERRORS.ACTOR_REQUIRED);
    const workspace = nonEmpty(req.workspace);
    if (!isSafeWorkspaceId(workspace)) return deny(INSTALL_ERRORS.REQUEST_INVALID);
    const library = inventoryLibrary(await readLibrary());
    const records = await readRecords();
    const catalog = await readCatalog();
    let inventory;
    try {
      inventory = buildNodeInventory({
        workspace,
        library,
        installedRecords: records,
        catalog,
        classes,
      });
    } catch {
      return deny(INSTALL_ERRORS.REQUEST_INVALID);
    }
    const libraryCount = inventory.libraryEntries.length;
    const nodeCount = inventory.nodes.length;
    const recordCount = records.length;
    const limitReason = () => {
      if (libraryCount > limits.maxLibraryEntries) return 'maxLibraryEntries';
      if (kind === 'inventory' && nodeCount > limits.maxNodes) return 'maxNodes';
      if (kind === 'inventory' && nodeCount + libraryCount > limits.maxElements) return 'maxElements';
      if (kind === 'listLibrary' && libraryCount > limits.maxElements) return 'maxElements';
      if (kind === 'inventory' && recordCount > limits.maxInstalledRecords) return 'maxInstalledRecords';
      return null;
    };
    const exceeded = limitReason();
    if (exceeded) {
      await emitAudit({
        phase: kind, operation: kind, result: 'denied', code: INSTALL_ERRORS.INVENTORY_LIMIT_EXCEEDED,
        workspace,
      }, actor);
      return deny(INSTALL_ERRORS.INVENTORY_LIMIT_EXCEEDED);
    }
    const rate = rateLimiter.consume([
      'install-actor:' + actor.actorId,
      'install-workspace:' + workspace,
      'install-operation:' + kind,
    ]);
    if (!rate.ok) {
      await emitAudit({
        phase: kind, operation: kind, result: 'denied', code: INSTALL_ERRORS.RATE_LIMITED,
        workspace,
      }, actor);
      return deny(INSTALL_ERRORS.RATE_LIMITED, {
        retryAfterMs: rate.retryAfterMs, retryAfter: rate.retryAfter,
      });
    }
    await emitAudit({
      phase: kind, operation: kind, result: 'ok', workspace,
      nodeCount, libraryCount, recordCount,
    }, actor);
    if (kind === 'listLibrary') {
      return {
        ok: true,
        workspace,
        generatedAt: inventory.generatedAt,
        entries: inventory.libraryEntries,
        libraryCount,
      };
    }
    return { ok: true, workspace, inventory };
  }

  /*
   * 0796: host-only read-only снимок для локальной панели установки.
   * Метод не входит в контрактные `methods`, не резолвит actor и не читает
   * actor/consent/scope/approval из request: workspace приходит от host-панели
   * (валидированный корень графа), а не от браузера. Пишется только audit;
   * plan/approve/install/update/remove идут прежним actor/owner/consent-путём.
   */
  async function readLocalInventory(request, kind) {
    const req = isRecord(request) ? request : {};
    const workspace = nonEmpty(req.workspace);
    if (!isSafeWorkspaceId(workspace)) return deny(INSTALL_ERRORS.REQUEST_INVALID);
    const library = inventoryLibrary(await readLibrary());
    const records = await readRecords();
    const catalog = await readCatalog();
    let inventory;
    try {
      inventory = buildNodeInventory({
        workspace,
        library,
        installedRecords: records,
        catalog,
        classes,
      });
    } catch {
      return deny(INSTALL_ERRORS.REQUEST_INVALID);
    }
    const libraryCount = inventory.libraryEntries.length;
    const nodeCount = inventory.nodes.length;
    const recordCount = records.length;
    const limitReason = () => {
      if (libraryCount > limits.maxLibraryEntries) return 'maxLibraryEntries';
      if (kind === 'inventory' && nodeCount > limits.maxNodes) return 'maxNodes';
      if (kind === 'inventory' && nodeCount + libraryCount > limits.maxElements) return 'maxElements';
      if (kind === 'listLibrary' && libraryCount > limits.maxElements) return 'maxElements';
      if (kind === 'inventory' && recordCount > limits.maxInstalledRecords) return 'maxInstalledRecords';
      return null;
    };
    if (limitReason()) {
      await emitAudit({
        phase: kind, operation: kind, result: 'denied', code: INSTALL_ERRORS.INVENTORY_LIMIT_EXCEEDED,
        workspace,
      });
      return deny(INSTALL_ERRORS.INVENTORY_LIMIT_EXCEEDED);
    }
    const rate = rateLimiter.consume([
      'install-local-workspace:' + workspace,
      'install-operation:' + kind,
    ]);
    if (!rate.ok) {
      await emitAudit({
        phase: kind, operation: kind, result: 'denied', code: INSTALL_ERRORS.RATE_LIMITED,
        workspace,
      });
      return deny(INSTALL_ERRORS.RATE_LIMITED, {
        retryAfterMs: rate.retryAfterMs, retryAfter: rate.retryAfter,
      });
    }
    await emitAudit({
      phase: kind, operation: kind, result: 'ok', workspace,
      nodeCount, libraryCount, recordCount,
    });
    if (kind === 'listLibrary') {
      return {
        ok: true,
        workspace,
        generatedAt: inventory.generatedAt,
        entries: inventory.libraryEntries,
        libraryCount,
      };
    }
    return { ok: true, workspace, inventory };
  }

  const service = {
    name: NODE_INSTALL_SERVICE,
    version: 'v1',
    methods: [
      'plan', 'approve', 'install', 'update', 'remove', 'rollbackInstalledRecord',
      'rollback', 'doctor', 'listLibrary', 'inventory', 'audit',
    ],
    plan,
    approve,
    install: (request) => execute('install', request),
    update: (request) => execute('update', request),
    remove: (request) => execute('remove', request),
    rollbackInstalledRecord: (request) => execute('rollback', request),
    rollback: (request) => execute('rollback', request),
    doctor,
    listLibrary: (request) => readInventory(request, 'listLibrary'),
    inventory: (request) => readInventory(request, 'inventory'),
    getPlan(planId) {
      const value = plans.get(nonEmpty(planId));
      return value ? clone(value) : null;
    },
    getApproval(approvalId) {
      const value = approvals.get(nonEmpty(approvalId));
      return value ? clone(value) : null;
    },
    changes() {
      return [...changes.values()].map((change) => clone(change));
    },
    auditEntries() {
      return auditLog.entries();
    },
    audit: {
      entries: () => auditLog.entries(),
      length: () => auditLog.length(),
      write: (entry) => auditLog.write(entry),
    },
    limits,
  };
  /*
   * Host-only методы не перечисляются FT-поверхности: `methods`/Object.keys
   * остаются прежними, вызов доступен host/панели явно.
   */
  Object.defineProperty(service, 'inventoryLocal', {
    value: (request) => readLocalInventory(request, 'inventory'),
    enumerable: false,
    configurable: false,
    writable: false,
  });
  Object.defineProperty(service, 'listLibraryLocal', {
    value: (request) => readLocalInventory(request, 'listLibrary'),
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return service;
}

export * from './node-install-core.js';
export * from './node-install-artifacts.js';
