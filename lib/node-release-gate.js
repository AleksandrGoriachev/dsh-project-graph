/**
 * Release/acceptance gate: host-сервис (задание 0780, Structure 1.1.0).
 *
 * Один owner go/no-go: release-rule 1.1.0 читается только из host-источника;
 * per-release требует явного owner approval на неизменяемый plan (TTL,
 * idempotency, отдельный исполнитель), standing — явное постоянное разрешение
 * владельца; autoPublish разрешён только при standing. contract-gate-report
 * (verify, полные mustPass/mustFail/checks, compat 1.0.0), host-checks,
 * scope.version, mapping 0770→1.0.139 / 0780→1.1.0 и consent re-check
 * проверяются на plan, approve и повторно прямо перед единственным commit.
 *
 * Publish/rollback не пишут installed record сами: lifecycle 0777 (изменения
 * install/update/rollback) и guards 0778 используются как источник истины и
 * проверка записи; consent 0773 перепроверяется, отзыв не откатывается.
 * Rollback возвращает предыдущий принятый снимок релиза/записи и версию,
 * только если 0777 rollback уже применён; частичной публикации нет.
 */
import {
  RELEASE_ERRORS,
  NODE_RELEASE_SERVICE,
  DEFAULT_APPROVAL_TTL_MS,
  DEFAULT_CONTRACT_VERSION,
  MAX_APPROVAL_TTL_MS,
  RELEASE_CONTRACT,
  checksSha256,
  clone,
  clockMs,
  contractGateProblem,
  createReleaseAuditLog,
  deepFreeze,
  deriveReleaseChecks,
  hostActorOf,
  isRecord,
  nonEmpty,
  positiveInt,
  releaseSnapshotSha,
  releaseTaskMappingProblem,
  safeToken,
  sameJson,
  validateReleaseChecks,
  validateReleaseRule,
  validateReleaseSnapshot,
} from './node-release-core.js';
import { isSafeWorkspaceId } from './node-consent.js';
import { canonicalJson, sha256Hex } from './node-inventory.js';
import { NODE_CLASSES } from './node-classes.js';
import { semverOf } from './node-install-core.js';
import { createReleasePlanHelpers } from './node-release-plans.js';

export { NODE_RELEASE_SERVICE } from './node-release-core.js';
export {
  RELEASE_ERRORS,
  RELEASE_TASK_MAP,
  RELEASE_RULE_VERSION,
  validateReleaseRule,
  validateReleaseChecks,
  validateReleaseSnapshot,
  releaseTaskMappingProblem,
  releaseConsentCheck,
  releaseSnapshotSha,
  sanitizeReleaseAudit,
  createReleaseAuditLog,
} from './node-release-core.js';

const DEFAULT_AUDIT_LIMIT = 500;
const DEFAULT_IDEMPOTENCY_LIMIT = 500;

function deny(code, extra = {}) {
  return { ok: false, code, error: code, ...extra };
}

/**
 * Создать host-сервис release/acceptance gate.
 *
 * options:
 *   now | nowMs                         — host-часы;
 *   resolveActor({operation, request})  — host-resolver actor;
 *   getReleaseRule | releaseRule        — host release-rule 1.1.0 (не request);
 *   getContractGateReport | contractGateReport — host report или {reportName, report};
 *   getReleaseChecks | releaseChecks    — host checks (optional);
 *   getContractVersion | contractVersion — версия контракта (default 1.1.0);
 *   getInstalledRecords | installedRecords — host installed records 0777;
 *   installService                      — сервис structure.node-install.v1 (0777);
 *   getConsents | consents              — host consents 0773;
 *   getWorkspacePeers | workspacePeers  — peer-состояние;
 *   getReleaseHistory | releaseHistory  — история принятых релизов;
 *   getCurrentRelease | currentRelease  — внешний текущий релиз;
 *   commitRelease({previous,next,operation,planId,approvalId}) — атомарный commit;
 *   getGuardContext({plan, actor, request}) — {department, actorContext, authority, workspace};
 *   classes, approvalTtlMs, audit, auditLimit, idempotencyLimit.
 */
export function createReleaseGate(options = {}) {
  const settings = isRecord(options) ? options : {};
  const classes = isRecord(settings.classes) ? settings.classes : NODE_CLASSES;
  const approvalTtlMs = positiveInt(settings.approvalTtlMs, DEFAULT_APPROVAL_TTL_MS);
  const auditLimit = positiveInt(settings.auditLimit, DEFAULT_AUDIT_LIMIT);
  const idempotencyLimit = positiveInt(settings.idempotencyLimit, DEFAULT_IDEMPOTENCY_LIMIT);
  const auditLog = createReleaseAuditLog({ limit: auditLimit });
  const auditSinkSource = settings.audit;
  const auditSink = typeof auditSinkSource === 'function'
    ? auditSinkSource
    : (isRecord(auditSinkSource) && typeof auditSinkSource.write === 'function'
      ? (entry) => auditSinkSource.write(entry)
      : null);

  const ruleSource = settings.getReleaseRule ?? settings.releaseRule;
  const reportSource = settings.getContractGateReport ?? settings.contractGateReport;
  const checksSource = settings.getReleaseChecks ?? settings.releaseChecks;
  const contractVersionSource = settings.getContractVersion ?? settings.contractVersion;
  const recordsSource = settings.getInstalledRecords ?? settings.installedRecords;
  const consentsSource = settings.getConsents ?? settings.consents;
  const peersSource = settings.getWorkspacePeers ?? settings.workspacePeers ?? settings.peers;
  const historySource = settings.getReleaseHistory ?? settings.releaseHistory;
  const currentSource = settings.getCurrentRelease ?? settings.currentRelease;
  const installService = settings.installService && typeof settings.installService === 'object'
    ? settings.installService
    : null;

  const plans = new Map();
  const approvals = new Map();
  const approvalIdempotency = new Map();
  const mutationIdempotency = new Map();
  const history = [];
  let internalCurrent = null;
  let mutating = false;

  function nowMs() {
    return clockMs(settings.now ?? settings.nowMs);
  }
  function nowIso() {
    return new Date(nowMs()).toISOString();
  }
  function remember(map, key, value) {
    map.set(key, value);
    while (map.size > idempotencyLimit) map.delete(map.keys().next().value);
  }

  async function readSource(source) {
    try {
      const value = typeof source === 'function' ? await source() : source;
      return { readable: true, value };
    } catch {
      return { readable: false, value: undefined };
    }
  }

  async function resolveActor(operation, request) {
    let raw = null;
    try {
      raw = typeof settings.resolveActor === 'function'
        ? await settings.resolveActor({ operation, request: isRecord(request) ? request : {} })
        : null;
    } catch {
      raw = null;
    }
    return hostActorOf(raw);
  }

  async function emitAudit(entry, actor) {
    const clean = {
      ...entry,
      at: nonEmpty(entry.at) ? entry.at : nowIso(),
      actorContext: actor || entry.actorContext || null,
    };
    const written = auditLog.write(clean);
    if (auditSink) {
      try {
        await auditSink(clone(written));
      } catch {
        /* host sink недоступен: внутренний retention уже записан */
      }
    }
    return written;
  }

  async function readRule() {
    const read = await readSource(ruleSource);
    if (!read.readable) return { ok: false, code: RELEASE_ERRORS.RELEASE_RULE_INVALID };
    if (read.value === undefined || read.value === null) {
      return { ok: false, code: RELEASE_ERRORS.RELEASE_RULE_REQUIRED };
    }
    const check = validateReleaseRule(read.value);
    if (!check.ok) return { ok: false, code: RELEASE_ERRORS.RELEASE_RULE_INVALID };
    return { ok: true, rule: read.value, sha256: sha256Hex(canonicalJson(read.value)) };
  }

  async function readReport(contractVersion) {
    const read = await readSource(reportSource);
    if (!read.readable) return { ok: false, code: RELEASE_ERRORS.CONTRACT_GATE_REQUIRED };
    const raw = read.value;
    if (raw === undefined || raw === null) return { ok: false, code: RELEASE_ERRORS.CONTRACT_GATE_REQUIRED };
    let report = raw;
    let name = null;
    if (isRecord(raw) && isRecord(raw.report)) {
      report = raw.report;
      name = nonEmpty(raw.reportName) || nonEmpty(raw.name);
    }
    // contractGateProblem проверяет форму, verify, счётчики, checks и compat 1.0.0.
    const problem = contractGateProblem(report, { contractVersion });
    if (problem) return { ok: false, code: problem };
    return { ok: true, report, name, sha256: sha256Hex(canonicalJson(report)) };
  }

  async function readChecks(report) {
    const read = await readSource(checksSource);
    if (!read.readable) return { ok: false, code: RELEASE_ERRORS.RELEASE_CHECKS_REQUIRED };
    const check = validateReleaseChecks(read.value);
    if (!check.ok) return { ok: false, code: check.code };
    const combined = [...deriveReleaseChecks(report), ...check.checks];
    if (combined.some((item) => item.ok !== true)) {
      return { ok: false, code: RELEASE_ERRORS.RELEASE_CHECKS_FAILED };
    }
    return { ok: true, checks: combined, sha256: checksSha256(combined) };
  }

  async function readContractVersion() {
    const read = await readSource(contractVersionSource);
    if (!read.readable) return { ok: false, code: RELEASE_ERRORS.REQUEST_INVALID };
    const value = read.value === undefined || read.value === null || read.value === ''
      ? DEFAULT_CONTRACT_VERSION
      : read.value;
    if (!semverOf(value)) return { ok: false, code: RELEASE_ERRORS.REQUEST_INVALID };
    return { ok: true, value };
  }

  async function readCurrentRelease() {
    if (currentSource === undefined) return internalCurrent ? clone(internalCurrent) : null;
    const read = await readSource(currentSource);
    if (!read.readable) return undefined;
    if (read.value === undefined || read.value === null) return null;
    return clone(read.value);
  }

  async function readHistory(current) {
    const read = await readSource(historySource);
    const list = [];
    for (const item of [...(read.readable && Array.isArray(read.value) ? read.value : []), ...history]) {
      if (!isRecord(item) || !nonEmpty(item.releaseId)) continue;
      if (!list.some((existing) => existing.releaseId === item.releaseId)) list.push(clone(item));
    }
    if (isRecord(current) && !list.some((item) => item.releaseId === current.releaseId)) {
      list.push(clone(current));
    }
    return list;
  }

  async function readRecords() {
    const read = await readSource(recordsSource);
    return read.readable && Array.isArray(read.value) ? read.value : [];
  }

  async function readConsents() {
    const read = await readSource(consentsSource);
    return read.readable && Array.isArray(read.value) ? read.value : [];
  }

  async function readPeers(workspace) {
    let value;
    try {
      value = typeof peersSource === 'function' ? await peersSource(workspace) : peersSource;
    } catch {
      value = undefined;
    }
    return isRecord(value) ? value : {};
  }

  function installChanges() {
    if (!installService || typeof installService.changes !== 'function') return [];
    try {
      const list = installService.changes();
      return Array.isArray(list) ? list : [];
    } catch {
      return [];
    }
  }

  const helpers = createReleasePlanHelpers({
    classes,
    nowMs,
    nowIso,
    readRule,
    readReport,
    readChecks,
    readCurrentRelease,
    readHistory,
    readRecords,
    readConsents,
    readPeers,
    installChanges,
    installService,
    getGuardContext: async (args) => {
      if (typeof settings.getGuardContext !== 'function') return null;
      try {
        return await settings.getGuardContext(args);
      } catch {
        return null;
      }
    },
  });

  function finishPlan(core) {
    const planId = 'rpl-' + sha256Hex(canonicalJson(core)).slice(0, 16);
    const withId = { ...core, planId };
    const planSha256 = sha256Hex(canonicalJson(withId));
    const plan = deepFreeze({ ...withId, planSha256 });
    plans.set(planId, plan);
    return plan;
  }

  function isSafeReleaseRequest(req) {
    if (req.kind !== undefined && !['release', 'rollback'].includes(req.kind)) return false;
    if (req.autoPublish !== undefined && typeof req.autoPublish !== 'boolean') return false;
    return true;
  }

  function buildCorePlan(rule, contractVersion, req) {
    const scope = rule.scope;
    const packageVersion = req.packageVersion === undefined ? null : req.packageVersion;
    const taskId = req.taskId === undefined ? null : req.taskId;
    return {
      contract: scope.contract,
      contractVersion,
      packageVersion,
      taskId: taskId === null ? null : String(taskId),
      department: scope.department,
    };
  }

  async function plan(request) {
    const req = isRecord(request) ? request : {};
    const operation = 'plan';
    if (!isSafeReleaseRequest(req)) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.REQUEST_INVALID });
      return deny(RELEASE_ERRORS.REQUEST_INVALID);
    }
    const kind = req.kind === undefined ? 'release' : req.kind;
    const actor = await resolveActor(operation, req);
    if (!actor) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: RELEASE_ERRORS.ACTOR_REQUIRED });
      return deny(RELEASE_ERRORS.ACTOR_REQUIRED);
    }
    if (!['owner', 'host', 'structure'].includes(actor.kind)) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: RELEASE_ERRORS.ACTOR_FORBIDDEN }, actor);
      return deny(RELEASE_ERRORS.ACTOR_FORBIDDEN);
    }
    const ruleRead = await readRule();
    if (!ruleRead.ok) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: ruleRead.code }, actor);
      return deny(ruleRead.code);
    }
    const rule = ruleRead.rule;
    if (req.autoPublish === true && (rule.approvalMode !== 'standing' || rule.autoPublish !== true)) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: RELEASE_ERRORS.AUTO_PUBLISH_FORBIDDEN }, actor);
      return deny(RELEASE_ERRORS.AUTO_PUBLISH_FORBIDDEN);
    }
    if (Date.parse(rule.approvedAt) > nowMs()) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: RELEASE_ERRORS.RELEASE_RULE_NOT_YET_VALID }, actor);
      return deny(RELEASE_ERRORS.RELEASE_RULE_NOT_YET_VALID);
    }
    if (rule.scope.contract !== RELEASE_CONTRACT) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: RELEASE_ERRORS.RELEASE_RULE_INVALID }, actor);
      return deny(RELEASE_ERRORS.RELEASE_RULE_INVALID);
    }
    const contractVersion = await readContractVersion();
    if (!contractVersion.ok) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: contractVersion.code }, actor);
      return deny(contractVersion.code);
    }
    if (req.contractVersion !== undefined && req.contractVersion !== contractVersion.value) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: RELEASE_ERRORS.REQUEST_INVALID }, actor);
      return deny(RELEASE_ERRORS.REQUEST_INVALID);
    }
    if ((req.taskId !== undefined && req.taskId !== null
        && (typeof req.taskId !== 'string' || !/^[0-9]{4}$/u.test(req.taskId)))
      || (req.packageVersion !== undefined && req.packageVersion !== null
        && (typeof req.packageVersion !== 'string' || !semverOf(req.packageVersion)))) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: RELEASE_ERRORS.REQUEST_INVALID }, actor);
      return deny(RELEASE_ERRORS.REQUEST_INVALID);
    }
    const mapping = releaseTaskMappingProblem({
      taskId: req.taskId,
      packageVersion: req.packageVersion,
      contractVersion: contractVersion.value,
    });
    if (mapping) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: mapping }, actor);
      return deny(mapping);
    }
    if (req.version !== undefined && req.version !== rule.scope.version) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: RELEASE_ERRORS.SCOPE_VERSION_MISMATCH }, actor);
      return deny(RELEASE_ERRORS.SCOPE_VERSION_MISMATCH);
    }
    const report = await readReport(contractVersion.value);
    if (!report.ok) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: report.code }, actor);
      return deny(report.code);
    }
    if (rule.contractGate.report && report.name !== rule.contractGate.report) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: RELEASE_ERRORS.CONTRACT_GATE_REPORT_MISMATCH }, actor);
      return deny(RELEASE_ERRORS.CONTRACT_GATE_REPORT_MISMATCH);
    }
    const checks = await readChecks(report.report);
    if (!checks.ok) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: checks.code }, actor);
      return deny(checks.code);
    }
    const current = await readCurrentRelease();
    if (current === undefined) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: RELEASE_ERRORS.RELEASE_STATE_INVALID }, actor);
      return deny(RELEASE_ERRORS.RELEASE_STATE_INVALID);
    }
    const common = {
      base: buildCorePlan(rule, contractVersion.value, req),
      current,
      ruleSha256: ruleRead.sha256,
    };
    const built = kind === 'rollback'
      ? await helpers.planRollbackCore(req, actor, rule, report, checks, common)
      : await helpers.planReleaseCore(req, actor, rule, report, checks, common);
    if (!built.core) {
      await emitAudit({ phase: operation, operation: kind, result: 'denied', code: built.code }, actor);
      return deny(built.code);
    }
    const stored = finishPlan(built.core);
    await emitAudit({
      phase: operation,
      operation: kind,
      result: 'ok',
      planId: stored.planId,
      planSha256: stored.planSha256,
      version: stored.version,
      contract: stored.contract,
      contractVersion: stored.contractVersion,
      packageVersion: stored.packageVersion,
      taskId: stored.taskId,
      department: stored.department,
      artifactSha256: stored.artifactSha256,
      recordSha256: stored.recordSha256,
      ruleSha256: stored.ruleSha256,
      contractGateReportSha256: stored.contractGate.reportSha256,
      checksSha256: stored.checks.sha256,
      checksCount: stored.checks.list.length,
      checkNames: stored.checks.list.map((item) => item.name),
      contractGateOk: stored.contractGate.ok === true,
      approvalMode: stored.approvalMode,
      approvalBy: stored.approvalBy,
      approvedAt: stored.approvedAt,
      autoPublish: stored.autoPublish === true,
    }, actor);
    return { ok: true, plan: clone(stored) };
  }

  async function approve(request) {
    const operation = 'approve';
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor(operation, req);
    if (!actor) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.ACTOR_REQUIRED });
      return deny(RELEASE_ERRORS.ACTOR_REQUIRED);
    }
    if (actor.kind !== 'owner') {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.ACTOR_FORBIDDEN }, actor);
      return deny(RELEASE_ERRORS.ACTOR_FORBIDDEN);
    }
    const key = safeToken(req.idempotencyKey);
    if (!key) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.IDEMPOTENCY_KEY_REQUIRED }, actor);
      return deny(RELEASE_ERRORS.IDEMPOTENCY_KEY_REQUIRED);
    }
    const planId = nonEmpty(req.planId);
    const targetPlan = planId ? plans.get(planId) : null;
    if (!targetPlan) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.PLAN_NOT_FOUND }, actor);
      return deny(RELEASE_ERRORS.PLAN_NOT_FOUND);
    }
    if (actor.actorId === targetPlan.createdBy.actorId) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.ACTOR_FORBIDDEN, planId }, actor);
      return deny(RELEASE_ERRORS.ACTOR_FORBIDDEN);
    }
    if (actor.actorId !== targetPlan.approvalBy) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.APPROVAL_ACTOR_MISMATCH, planId }, actor);
      return deny(RELEASE_ERRORS.APPROVAL_ACTOR_MISMATCH);
    }
    const state = await helpers.validatePlanState(targetPlan);
    if (!state.ok) {
      await emitAudit({ phase: operation, result: 'denied', code: state.code, planId }, actor);
      return deny(state.code);
    }
    const ttlMs = Math.min(positiveInt(req.ttlMs, approvalTtlMs), MAX_APPROVAL_TTL_MS);
    const digest = sha256Hex(canonicalJson({
      actorId: actor.actorId, planId, planSha256: targetPlan.planSha256, ttlMs,
    }));
    const existing = approvalIdempotency.get(key);
    if (existing) {
      if (existing.digest !== digest) {
        await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.IDEMPOTENCY_CONFLICT, planId }, actor);
        return deny(RELEASE_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      const approval = approvals.get(existing.approvalId);
      await emitAudit({ phase: operation, result: 'ok', planId, approvalId: approval.approvalId, replayed: true }, actor);
      return { ok: true, approval: clone(approval), replayed: true };
    }
    let installRollbackApprovalId = null;
    if (targetPlan.kind === 'rollback' && state.installRollbackState === 'pending') {
      if (!installService || typeof installService.approve !== 'function' || !targetPlan.installRollbackPlanId) {
        await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.INSTALL_ROLLBACK_REQUIRED, planId }, actor);
        return deny(RELEASE_ERRORS.INSTALL_ROLLBACK_REQUIRED);
      }
      let installApproved = null;
      try {
        installApproved = await installService.approve({
          planId: targetPlan.installRollbackPlanId,
          idempotencyKey: 'release-install-' + targetPlan.planId,
        });
      } catch {
        installApproved = null;
      }
      if (!installApproved || installApproved.ok !== true) {
        const code = (isRecord(installApproved) && nonEmpty(installApproved.code))
          || RELEASE_ERRORS.INSTALL_ROLLBACK_REQUIRED;
        await emitAudit({ phase: operation, result: 'denied', code, planId }, actor);
        return deny(code);
      }
      installRollbackApprovalId = installApproved.approval.approvalId;
    }
    const approvedAt = nowIso();
    const expiresAt = new Date(nowMs() + ttlMs).toISOString();
    const approvedBy = { actorId: actor.actorId, kind: actor.kind, resolvedBy: 'host' };
    if (nonEmpty(actor.sessionId)) approvedBy.sessionId = actor.sessionId;
    const approvalCore = {
      kind: 'release-approval',
      idempotencyKey: key,
      planId: targetPlan.planId,
      planSha256: targetPlan.planSha256,
      releaseKind: targetPlan.kind,
      version: targetPlan.version,
      artifactSha256: targetPlan.artifactSha256,
      recordSha256: targetPlan.recordSha256 ?? null,
      approvalMode: targetPlan.approvalMode,
      approvalBy: targetPlan.approvalBy,
      ruleSha256: targetPlan.ruleSha256,
      contractGateReportSha256: targetPlan.contractGate.reportSha256,
      checksSha256: targetPlan.checks.sha256,
      installRollbackApprovalId,
      approvedBy,
      approvedAt,
      expiresAt,
      status: 'approved',
    };
    const approvalId = 'rap-' + sha256Hex(canonicalJson(approvalCore)).slice(0, 16);
    const approval = deepFreeze({ ...approvalCore, approvalId });
    approvals.set(approvalId, approval);
    while (approvals.size > idempotencyLimit) approvals.delete(approvals.keys().next().value);
    remember(approvalIdempotency, key, { digest, approvalId });
    await emitAudit({
      phase: operation,
      result: 'ok',
      planId,
      approvalId,
      approvalMode: targetPlan.approvalMode,
      approvalBy: targetPlan.approvalBy,
      approvedAt,
      replayed: false,
    }, actor);
    return { ok: true, approval: clone(approval), replayed: false };
  }

  async function publish(request) {
    const operation = 'release';
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor('publish', req);
    if (!actor) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.ACTOR_REQUIRED });
      return deny(RELEASE_ERRORS.ACTOR_REQUIRED);
    }
    if (!['structure', 'host'].includes(actor.kind)) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.ACTOR_FORBIDDEN }, actor);
      return deny(RELEASE_ERRORS.ACTOR_FORBIDDEN);
    }
    const key = safeToken(req.idempotencyKey);
    if (!key) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.IDEMPOTENCY_KEY_REQUIRED }, actor);
      return deny(RELEASE_ERRORS.IDEMPOTENCY_KEY_REQUIRED);
    }
    const planId = nonEmpty(req.planId);
    const targetPlan = planId ? plans.get(planId) : null;
    if (!targetPlan) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.PLAN_NOT_FOUND }, actor);
      return deny(RELEASE_ERRORS.PLAN_NOT_FOUND);
    }
    if (targetPlan.kind !== 'release') {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.REQUEST_INVALID, planId }, actor);
      return deny(RELEASE_ERRORS.REQUEST_INVALID);
    }
    const approvalId = nonEmpty(req.approvalId) || null;
    const digest = sha256Hex(canonicalJson({ actorId: actor.actorId, planId, approvalId }));
    const replay = mutationIdempotency.get(key);
    if (replay) {
      if (replay.digest !== digest) {
        await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.IDEMPOTENCY_CONFLICT, planId, approvalId }, actor);
        return deny(RELEASE_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      const result = { ...clone(replay.result), idempotent: true, replayed: true };
      await emitAudit({ ...helpers.auditFacts(targetPlan, actor), phase: operation, result: 'ok',
        releaseId: result.releaseId, approvalId: result.approvalId, replayed: true }, actor);
      return result;
    }
    if (mutating) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.RELEASE_IN_PROGRESS, planId }, actor);
      return deny(RELEASE_ERRORS.RELEASE_IN_PROGRESS);
    }
    mutating = true;
    try {
      const approval = helpers.requireApproval(approvals, req, targetPlan, actor);
      if (!approval.ok) {
        await emitAudit({ phase: operation, result: 'denied', code: approval.code, planId }, actor);
        return deny(approval.code);
      }
      const state = await helpers.validatePlanState(targetPlan);
      if (!state.ok) {
        await emitAudit({ phase: operation, result: 'denied', code: state.code, planId }, actor);
        return deny(state.code);
      }
      const current = state.current;
      const releaseId = 'rel-' + sha256Hex(canonicalJson({
        planId, approvalId: approval.approval ? approval.approval.approvalId : null, key, operation,
      })).slice(0, 16);
      const snapshot = deepFreeze({
        releaseId,
        version: targetPlan.version,
        contract: targetPlan.contract,
        contractVersion: targetPlan.contractVersion,
        packageVersion: targetPlan.packageVersion,
        taskId: targetPlan.taskId,
        department: targetPlan.department,
        breaking: targetPlan.breaking,
        artifactSha256: targetPlan.artifactSha256,
        workspace: targetPlan.workspace,
        installChangeId: targetPlan.installChangeId,
        installedRecord: targetPlan.installedRecord ? clone(targetPlan.installedRecord) : null,
        recordSha256: targetPlan.recordSha256,
        consentIds: targetPlan.consentChecks.map((check) => check.consentId),
        ruleSha256: targetPlan.ruleSha256,
        contractGateReportSha256: targetPlan.contractGate.reportSha256,
        checksSha256: targetPlan.checks.sha256,
        planSha256: targetPlan.planSha256,
        approvalMode: targetPlan.approvalMode,
        approvalBy: targetPlan.approvalBy,
        approvedAt: targetPlan.approvedAt,
        acceptedAt: nowIso(),
        acceptedBy: actor.actorId,
      });
      try {
        if (typeof settings.commitRelease === 'function') {
          const outcome = await settings.commitRelease({
            previous: current ? clone(current) : null,
            next: clone(snapshot),
            operation,
            planId,
            approvalId: approval.approval ? approval.approval.approvalId : null,
            releaseId,
          });
          if (outcome === false || (isRecord(outcome) && outcome.ok === false)) throw new Error('commit rejected');
        }
      } catch {
        await emitAudit({
          ...helpers.auditFacts(targetPlan, actor), phase: operation, result: 'denied',
          code: RELEASE_ERRORS.RELEASE_COMMIT_FAILED, planId,
        }, actor);
        return deny(RELEASE_ERRORS.RELEASE_COMMIT_FAILED);
      }
      internalCurrent = snapshot;
      history.push(clone(snapshot));
      while (history.length > idempotencyLimit) history.shift();
      if (approval.approval) {
        approvals.set(approval.approval.approvalId, deepFreeze({
          ...approval.approval, status: 'used', usedAt: nowIso(), usedBy: releaseId,
        }));
      }
      const result = {
        ok: true,
        released: true,
        idempotent: false,
        replayed: false,
        releaseId,
        planId,
        approvalId: approval.approval ? approval.approval.approvalId : null,
        version: snapshot.version,
        contract: snapshot.contract,
        contractVersion: snapshot.contractVersion,
        department: snapshot.department,
        artifactSha256: snapshot.artifactSha256,
        recordSha256: snapshot.recordSha256,
        installChangeId: snapshot.installChangeId,
        installedRecord: snapshot.installedRecord ? clone(snapshot.installedRecord) : null,
        record: snapshot.installedRecord ? clone(snapshot.installedRecord) : null,
        approvalMode: snapshot.approvalMode,
        approvalBy: snapshot.approvalBy,
        autoPublish: targetPlan.autoPublish === true,
        release: clone(snapshot),
      };
      remember(mutationIdempotency, key, { digest, result: clone(result) });
      await emitAudit({
        ...helpers.auditFacts(targetPlan, actor), phase: operation, result: 'ok',
        releaseId, approvalId: result.approvalId, replayed: false, idempotent: false,
      }, actor);
      return result;
    } finally {
      mutating = false;
    }
  }

  async function rollback(request) {
    const operation = 'rollback';
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor(operation, req);
    if (!actor) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.ACTOR_REQUIRED });
      return deny(RELEASE_ERRORS.ACTOR_REQUIRED);
    }
    if (!['structure', 'host'].includes(actor.kind)) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.ACTOR_FORBIDDEN }, actor);
      return deny(RELEASE_ERRORS.ACTOR_FORBIDDEN);
    }
    const key = safeToken(req.idempotencyKey);
    if (!key) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.IDEMPOTENCY_KEY_REQUIRED }, actor);
      return deny(RELEASE_ERRORS.IDEMPOTENCY_KEY_REQUIRED);
    }
    const planId = nonEmpty(req.planId);
    const targetPlan = planId ? plans.get(planId) : null;
    if (!targetPlan) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.PLAN_NOT_FOUND }, actor);
      return deny(RELEASE_ERRORS.PLAN_NOT_FOUND);
    }
    if (targetPlan.kind !== 'rollback') {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.REQUEST_INVALID, planId }, actor);
      return deny(RELEASE_ERRORS.REQUEST_INVALID);
    }
    const approvalId = nonEmpty(req.approvalId) || null;
    const digest = sha256Hex(canonicalJson({ actorId: actor.actorId, planId, approvalId }));
    const replay = mutationIdempotency.get(key);
    if (replay) {
      if (replay.digest !== digest) {
        await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.IDEMPOTENCY_CONFLICT, planId, approvalId }, actor);
        return deny(RELEASE_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      const result = { ...clone(replay.result), idempotent: true, replayed: true };
      await emitAudit({ ...helpers.auditFacts(targetPlan, actor), phase: operation, result: 'ok',
        releaseId: result.releaseId, approvalId: result.approvalId, replayed: true, rolledBack: true }, actor);
      return result;
    }
    if (mutating) {
      await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.RELEASE_IN_PROGRESS, planId }, actor);
      return deny(RELEASE_ERRORS.RELEASE_IN_PROGRESS);
    }
    mutating = true;
    try {
      const approval = helpers.requireApproval(approvals, req, targetPlan, actor);
      if (!approval.ok) {
        await emitAudit({ phase: operation, result: 'denied', code: approval.code, planId }, actor);
        return deny(approval.code);
      }
      const state = await helpers.validatePlanState(targetPlan);
      if (!state.ok) {
        await emitAudit({ phase: operation, result: 'denied', code: state.code, planId }, actor);
        return deny(state.code);
      }
      const rollbackState = state.installRollbackState;
      let installPlanId = null;
      let installApprovalId = null;
      if (rollbackState === 'pending') {
        installPlanId = targetPlan.installRollbackPlanId;
        if (!installPlanId || !installService || typeof installService.rollbackInstalledRecord !== 'function') {
          await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.INSTALL_ROLLBACK_REQUIRED, planId }, actor);
          return deny(RELEASE_ERRORS.INSTALL_ROLLBACK_REQUIRED);
        }
        installApprovalId = isRecord(approval.approval) && nonEmpty(approval.approval.installRollbackApprovalId)
          ? approval.approval.installRollbackApprovalId
          : nonEmpty(req.installApprovalId);
        if (!installApprovalId) {
          await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.INSTALL_APPROVAL_REQUIRED, planId }, actor);
          return deny(RELEASE_ERRORS.INSTALL_APPROVAL_REQUIRED);
        }
        if (typeof installService.getPlan === 'function') {
          const installPlan = installService.getPlan(installPlanId);
          if (!isRecord(installPlan) || installPlan.operation !== 'rollback') {
            await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.INSTALL_ROLLBACK_REQUIRED, planId }, actor);
            return deny(RELEASE_ERRORS.INSTALL_ROLLBACK_REQUIRED);
          }
        }
        if (typeof installService.getApproval === 'function') {
          const installApproval = installService.getApproval(installApprovalId);
          if (!isRecord(installApproval) || installApproval.status !== 'approved'
            || installApproval.planId !== installPlanId) {
            await emitAudit({ phase: operation, result: 'denied', code: RELEASE_ERRORS.INSTALL_APPROVAL_REQUIRED, planId }, actor);
            return deny(RELEASE_ERRORS.INSTALL_APPROVAL_REQUIRED);
          }
        }
      }
      const guard = await helpers.checkGuard(targetPlan, actor, req, targetPlan.workspace);
      if (!guard.ok) {
        await emitAudit({ phase: operation, result: 'denied', code: guard.code, planId }, actor);
        return deny(guard.code);
      }
      const current = state.current;
      const target = state.target;
      try {
        if (typeof settings.commitRelease === 'function') {
          const outcome = await settings.commitRelease({
            previous: clone(current),
            next: clone(target),
            operation,
            planId,
            approvalId: approval.approval ? approval.approval.approvalId : null,
            releaseId: target.releaseId,
          });
          if (outcome === false || (isRecord(outcome) && outcome.ok === false)) throw new Error('commit rejected');
        }
      } catch {
        await emitAudit({
          ...helpers.auditFacts(targetPlan, actor), phase: operation, result: 'denied',
          code: RELEASE_ERRORS.RELEASE_COMMIT_FAILED, planId,
        }, actor);
        return deny(RELEASE_ERRORS.RELEASE_COMMIT_FAILED);
      }
      internalCurrent = clone(target);
      if (rollbackState === 'pending') {
        let installResult = null;
        try {
          installResult = await installService.rollbackInstalledRecord({
            planId: installPlanId,
            approvalId: installApprovalId,
            idempotencyKey: 'rollback-install-' + key,
          });
        } catch {
          installResult = null;
        }
        if (!isRecord(installResult) || installResult.ok !== true) {
          const code = (isRecord(installResult) && nonEmpty(installResult.code))
            || RELEASE_ERRORS.INSTALL_STATE_MISMATCH;
          let compensated = false;
          try {
            if (typeof settings.commitRelease === 'function') {
              const outcome = await settings.commitRelease({
                previous: clone(target),
                next: clone(current),
                operation: 'rollback-compensate',
                planId,
                approvalId: approval.approval ? approval.approval.approvalId : null,
                releaseId: current.releaseId,
              });
              if (outcome === false || (isRecord(outcome) && outcome.ok === false)) throw new Error('compensation rejected');
            }
            internalCurrent = clone(current);
            compensated = true;
          } catch {
            compensated = false;
          }
          await emitAudit({
            ...helpers.auditFacts(targetPlan, actor), phase: operation, result: 'denied',
            code: compensated ? code : RELEASE_ERRORS.RELEASE_COMMIT_FAILED, planId,
          }, actor);
          return deny(compensated ? code : RELEASE_ERRORS.RELEASE_COMMIT_FAILED, { compensated });
        }
      }
      if (approval.approval) {
        approvals.set(approval.approval.approvalId, deepFreeze({
          ...approval.approval, status: 'used', usedAt: nowIso(), usedBy: 'rollback:' + target.releaseId,
        }));
      }
      const result = {
        ok: true,
        rolledBack: true,
        idempotent: false,
        replayed: false,
        releaseId: target.releaseId,
        fromReleaseId: current.releaseId,
        previousVersion: current.version,
        version: target.version,
        contract: target.contract,
        contractVersion: target.contractVersion,
        department: target.department,
        artifactSha256: target.artifactSha256,
        recordSha256: target.recordSha256,
        installedRecord: target.installedRecord ? clone(target.installedRecord) : null,
        record: target.installedRecord ? clone(target.installedRecord) : null,
        release: clone(target),
        planId,
        approvalId: approval.approval ? approval.approval.approvalId : null,
        approvalMode: targetPlan.approvalMode,
        approvalBy: targetPlan.approvalBy,
      };
      remember(mutationIdempotency, key, { digest, result: clone(result) });
      await emitAudit({
        ...helpers.auditFacts(targetPlan, actor), phase: operation, result: 'ok',
        releaseId: target.releaseId, approvalId: result.approvalId,
        previousVersion: current.version, version: target.version,
        targetReleaseSha256: releaseSnapshotSha(target),
        replayed: false, idempotent: false, rolledBack: true,
      }, actor);
      return result;
    } finally {
      mutating = false;
    }
  }

  async function revokeApproval(request) {
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor('revoke', req);
    if (!actor) return deny(RELEASE_ERRORS.ACTOR_REQUIRED);
    if (actor.kind !== 'owner') return deny(RELEASE_ERRORS.ACTOR_FORBIDDEN);
    const approvalId = nonEmpty(req.approvalId);
    const approval = approvalId ? approvals.get(approvalId) : null;
    if (!approval) return deny(RELEASE_ERRORS.APPROVAL_INVALID);
    if (approval.status === 'revoked') return { ok: true, approval: clone(approval), revoked: true, replayed: true };
    if (approval.status !== 'approved') return deny(RELEASE_ERRORS.APPROVAL_USED);
    const revoked = deepFreeze({
      ...approval,
      status: 'revoked',
      revokedAt: nowIso(),
      revokedBy: { actorId: actor.actorId, kind: actor.kind, resolvedBy: 'host' },
    });
    approvals.set(approvalId, revoked);
    await emitAudit({ phase: 'revoke', result: 'ok', approvalId, planId: approval.planId, replayed: false }, actor);
    return { ok: true, approval: clone(revoked), revoked: true, replayed: false };
  }

  return {
    name: NODE_RELEASE_SERVICE,
    version: 'v1',
    methods: ['plan', 'approve', 'publish', 'accept', 'rollback', 'revokeApproval', 'audit'],
    plan,
    approve,
    publish,
    accept: publish,
    rollback,
    revokeApproval,
    getPlan(planId) {
      const value = plans.get(nonEmpty(planId));
      return value ? clone(value) : null;
    },
    getApproval(approvalId) {
      const value = approvals.get(nonEmpty(approvalId));
      return value ? clone(value) : null;
    },
    async currentRelease() {
      const current = await readCurrentRelease();
      return current === undefined || current === null ? null : clone(current);
    },
    async releases() {
      const current = await readCurrentRelease();
      const list = await readHistory(current === undefined ? null : current);
      return list.map((item) => clone(item));
    },
    auditEntries() {
      return auditLog.entries();
    },
    audit: {
      entries: () => auditLog.entries(),
      length: () => auditLog.length(),
      write: (entry) => auditLog.write(entry),
    },
  };
}

export { checksSha256 };
