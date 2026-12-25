/**
 * Release gate: построение планов и проверка состояния перед commit
 * (задание 0780, Structure 1.1.0). Вынесено из node-release-gate.js, чтобы
 * держать файлы ≤1000 строк. Только host-читатели и 0777/0773 проверки;
 * ФС/сеть не используются.
 */
import { canonicalJson, sha256Hex } from './node-inventory.js';
import {
  analyzeInstalledRecord,
  validateInstalledRecord,
} from './node-install-artifacts.js';
import { isSafeWorkspaceId } from './node-consent.js';
import { evaluateWriteRequest } from './node-guards.js';
import {
  RELEASE_ERRORS,
  clone,
  isRecord,
  nonEmpty,
  releaseBreakingProblem,
  releaseConsentCheck,
  releaseSnapshotSha,
  sameJson,
  semverOf,
  validateReleaseSnapshot,
} from './node-release-core.js';
import { CONTROL_RE, compareSemver } from './node-install-core.js';

function departmentOfRecord(record) {
  if (!isRecord(record)) return null;
  const baseline = isRecord(record.baseline) ? record.baseline : {};
  const candidate = baseline.departmentId ?? record.departmentId ?? record.department ?? record.plugin;
  return typeof candidate === 'string' && /^[a-z][a-z0-9-]*$/u.test(candidate) ? candidate : null;
}

function pluginVersionOfRecord(record) {
  if (!isRecord(record)) return null;
  const baseline = isRecord(record.baseline) ? record.baseline : {};
  return nonEmpty(baseline.pluginVersion) || nonEmpty(record.version);
}

function recordSha(record) {
  return record ? sha256Hex(canonicalJson(record)) : null;
}

export function createReleasePlanHelpers(env) {
  const input = isRecord(env) ? env : {};
  const classes = input.classes;
  const nowMs = input.nowMs;
  const nowIso = input.nowIso;
  const readRecordList = input.readRecords;
  const readConsentList = input.readConsents;
  const readPeers = input.readPeers;
  const readHistory = input.readHistory;
  const installChanges = input.installChanges;
  const installService = input.installService || null;
  const getGuardContext = typeof input.getGuardContext === 'function' ? input.getGuardContext : null;

  function applyInstalledChecks(record, workspace, peers) {
    const check = validateInstalledRecord(record);
    if (!check.ok) return RELEASE_ERRORS.INSTALL_RECORD_INVALID;
    if (record.status === 'pending' || record.needsPeer === true) return RELEASE_ERRORS.INSTALL_RECORD_PENDING;
    if (record.status !== 'installed') return RELEASE_ERRORS.INSTALL_RECORD_INVALID;
    if (!isSafeWorkspaceId(workspace)) return RELEASE_ERRORS.INSTALL_RECORD_INVALID;
    let analysis;
    try {
      analysis = analyzeInstalledRecord(record, { classes, peers });
    } catch {
      return RELEASE_ERRORS.INSTALL_RECORD_INVALID;
    }
    if (analysis.needsPeer) return RELEASE_ERRORS.INSTALL_RECORD_PENDING;
    if (Array.isArray(analysis.problems) && analysis.problems.length > 0) {
      return RELEASE_ERRORS.INSTALL_RECORD_INVALID;
    }
    return null;
  }

  function consentChecksFor(entries, rule, artifactSha256, version) {
    const list = [];
    for (const entry of entries) {
      if (!isRecord(entry)) continue;
      const record = entry.record;
      let consentId = nonEmpty(entry.consentId);
      let expected;
      if (isRecord(record)) {
        consentId = consentId || nonEmpty(record.consentId);
        expected = {
          workspace: entry.workspace ?? record.workspace,
          departmentId: departmentOfRecord(record) || rule.scope.department,
          artifactSha256: record.artifactSha256,
          pluginVersion: pluginVersionOfRecord(record),
        };
      } else {
        expected = {
          workspace: entry.workspace,
          departmentId: rule.scope.department,
          artifactSha256,
          pluginVersion: entry.pluginVersion || version,
        };
      }
      if (!consentId) continue;
      if (list.some((item) => item.consentId === consentId && sameJson(item.expected, expected))) continue;
      list.push({ consentId, expected });
    }
    return list;
  }

  async function validateConsents(checks) {
    const consents = await readConsentList();
    const out = [];
    for (const check of checks) {
      const result = releaseConsentCheck(consents, check, nowMs());
      if (!result.ok) return { ok: false, code: result.code };
      out.push({ ...check, consentSha256: result.consentSha256 });
    }
    return { ok: true, checks: out };
  }

  async function planReleaseCore(req, actor, rule, report, checks, common) {
    const current = common.current;
    if (current !== null) {
      if (!validateReleaseSnapshot(current).ok) return { code: RELEASE_ERRORS.RELEASE_STATE_INVALID };
      if (current.department !== rule.scope.department) return { code: RELEASE_ERRORS.RELEASE_STATE_INVALID };
      const breaking = releaseBreakingProblem(current.version, rule.scope.version, rule.scope.breaking);
      if (breaking) return { code: breaking };
    } else if (Number(rule.scope.version.split('.')[0]) === 1 && rule.scope.breaking === true) {
      return { code: RELEASE_ERRORS.COMPAT_BREAKING_MISMATCH };
    }
    const version = rule.scope.version;
    if (req.restorePath !== undefined) {
      if (typeof req.restorePath !== 'string' || req.restorePath.length === 0
        || req.restorePath.length > 512 || CONTROL_RE.test(req.restorePath)) {
        return { code: RELEASE_ERRORS.REQUEST_INVALID };
      }
    }
    const artifactSha256 = req.artifactSha256;
    if (typeof artifactSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(artifactSha256)) {
      return { code: RELEASE_ERRORS.REQUEST_INVALID };
    }
    let workspace = nonEmpty(req.workspace);
    if (workspace && !isSafeWorkspaceId(workspace)) return { code: RELEASE_ERRORS.REQUEST_INVALID };
    if (req.installedRecord !== undefined && req.installedRecord !== null && !isRecord(req.installedRecord)) {
      return { code: RELEASE_ERRORS.REQUEST_INVALID };
    }
    let installChangeId = nonEmpty(req.installChangeId);
    let record = isRecord(req.installedRecord) ? req.installedRecord : null;
    const changes = installChanges();
    if (installChangeId) {
      const change = changes.find((item) => isRecord(item) && item.changeId === installChangeId);
      if (!change) return { code: RELEASE_ERRORS.INSTALL_CHANGE_NOT_FOUND };
      if (change.status !== 'applied' || !isRecord(change.next)) {
        return { code: RELEASE_ERRORS.INSTALL_STATE_MISMATCH };
      }
      if (record && !sameJson(record, change.next)) return { code: RELEASE_ERRORS.INSTALL_STATE_MISMATCH };
      record = change.next;
    } else if (record && installService) {
      const applied = changes.filter((change) => isRecord(change) && change.status === 'applied'
        && isRecord(change.next) && sameJson(change.next, record));
      if (applied.length === 0) return { code: RELEASE_ERRORS.INSTALL_CHANGE_NOT_FOUND };
      installChangeId = applied[applied.length - 1].changeId;
    }
    if (record) {
      const department = departmentOfRecord(record);
      if (department !== rule.scope.department) return { code: RELEASE_ERRORS.REQUEST_INVALID };
      if (record.version !== version) return { code: RELEASE_ERRORS.SCOPE_VERSION_MISMATCH };
      if (record.artifactSha256 !== artifactSha256) return { code: RELEASE_ERRORS.REQUEST_INVALID };
      if (workspace && record.workspace !== workspace) return { code: RELEASE_ERRORS.REQUEST_INVALID };
      if (!isSafeWorkspaceId(record.workspace)) return { code: RELEASE_ERRORS.REQUEST_INVALID };
      workspace = record.workspace;
      const problem = applyInstalledChecks(record, workspace, await readPeers(workspace));
      if (problem) return { code: problem };
      const records = await readRecordList();
      if (!records.some((item) => sameJson(item, record))) {
        return { code: RELEASE_ERRORS.INSTALL_STATE_MISMATCH };
      }
    }
    const consentDraft = consentChecksFor([
      ...(record ? [{ record, workspace }] : []),
      ...(nonEmpty(req.consentId)
        ? [{ consentId: nonEmpty(req.consentId), workspace, pluginVersion: nonEmpty(req.pluginVersion) }]
        : []),
    ], rule, artifactSha256, version);
    const consentResult = await validateConsents(consentDraft);
    if (!consentResult.ok) return { code: consentResult.code };
    const baseline = current
      ? { releaseId: current.releaseId, version: current.version, snapshotSha256: releaseSnapshotSha(current) }
      : { releaseId: null, version: null, snapshotSha256: null };
    const core = {
      ...common.base,
      kind: 'release',
      version,
      breaking: rule.scope.breaking,
      artifactSha256,
      workspace: workspace || null,
      restorePath: nonEmpty(req.restorePath) || null,
      installChangeId: installChangeId || null,
      installedRecord: record ? clone(record) : null,
      recordSha256: recordSha(record),
      consentChecks: consentResult.checks,
      baseline,
      ruleSha256: common.ruleSha256,
      contractGate: {
        reportSha256: report.sha256,
        reportName: report.name,
        version: report.report.version,
        tool: report.report.tool,
        checkedAt: report.report.checkedAt,
        ok: report.report.ok,
      },
      checks: { list: checks.checks, sha256: checks.sha256 },
      approvalMode: rule.approvalMode,
      approvalBy: rule.approvalBy,
      approvedAt: rule.approvedAt,
      autoPublish: rule.autoPublish === true,
      createdBy: { actorId: actor.actorId, kind: actor.kind },
      createdAt: nowIso(),
    };
    return { core };
  }

  function resolveRollbackTarget(current, list, requestedId) {
    if (nonEmpty(requestedId)) {
      return list.find((item) => isRecord(item) && item.releaseId === requestedId) || null;
    }
    const candidates = list.filter((item) => isRecord(item)
      && item.releaseId !== current.releaseId
      && semverOf(item.version)
      && compareSemver(item.version, current.version) < 0);
    candidates.sort((left, right) => compareSemver(left.version, right.version));
    return candidates.length > 0 ? candidates[candidates.length - 1] : null;
  }

  async function planRollbackCore(req, actor, rule, report, checks, common) {
    const current = common.current;
    if (current === null) return { code: RELEASE_ERRORS.ROLLBACK_TARGET_MISSING };
    if (!validateReleaseSnapshot(current).ok) return { code: RELEASE_ERRORS.RELEASE_STATE_INVALID };
    const list = await readHistory(current);
    const target = resolveRollbackTarget(current, list, req.toReleaseId);
    if (!target) return { code: RELEASE_ERRORS.ROLLBACK_TARGET_MISSING };
    if (!validateReleaseSnapshot(target).ok) return { code: RELEASE_ERRORS.RELEASE_STATE_INVALID };
    if (target.department !== current.department) return { code: RELEASE_ERRORS.ROLLBACK_CONFLICT };
    if (rule.scope.department !== target.department) return { code: RELEASE_ERRORS.REQUEST_INVALID };
    if (rule.scope.version !== target.version) return { code: RELEASE_ERRORS.SCOPE_VERSION_MISMATCH };
    if (req.version !== undefined && req.version !== target.version) {
      return { code: RELEASE_ERRORS.SCOPE_VERSION_MISMATCH };
    }
    if (req.artifactSha256 !== undefined && req.artifactSha256 !== target.artifactSha256) {
      return { code: RELEASE_ERRORS.REQUEST_INVALID };
    }
    if (compareSemver(target.version, current.version) >= 0) {
      return { code: RELEASE_ERRORS.ROLLBACK_CONFLICT };
    }
    if (req.restorePath !== undefined) {
      if (typeof req.restorePath !== 'string' || req.restorePath.length === 0
        || req.restorePath.length > 512 || CONTROL_RE.test(req.restorePath)) {
        return { code: RELEASE_ERRORS.REQUEST_INVALID };
      }
    }
    const workspace = nonEmpty(req.workspace) || target.workspace || current.workspace || null;
    if (workspace && !isSafeWorkspaceId(workspace)) return { code: RELEASE_ERRORS.REQUEST_INVALID };
    if (req.workspace !== undefined && workspace !== req.workspace) return { code: RELEASE_ERRORS.REQUEST_INVALID };
    const records = await readRecordList();
    const currentRecord = isRecord(current.installedRecord) ? current.installedRecord : null;
    const targetRecord = isRecord(target.installedRecord) ? target.installedRecord : null;
    if (currentRecord && !records.some((item) => sameJson(item, currentRecord))) {
      return { code: RELEASE_ERRORS.ROLLBACK_CONFLICT };
    }
    if (targetRecord) {
      const targetWorkspace = target.workspace || workspace;
      const problem = applyInstalledChecks(targetRecord, targetWorkspace, await readPeers(targetWorkspace));
      if (problem) return { code: problem };
      const targetDept = departmentOfRecord(targetRecord);
      if (targetDept !== rule.scope.department) return { code: RELEASE_ERRORS.REQUEST_INVALID };
      if (targetRecord.version !== target.version) return { code: RELEASE_ERRORS.SCOPE_VERSION_MISMATCH };
      if (targetRecord.artifactSha256 !== target.artifactSha256) return { code: RELEASE_ERRORS.REQUEST_INVALID };
      if (target.recordSha256 !== recordSha(targetRecord)) return { code: RELEASE_ERRORS.RELEASE_STATE_INVALID };
    }
    const consentDraft = consentChecksFor([
      ...(currentRecord ? [{ record: currentRecord, workspace: current.workspace || workspace }] : []),
      ...(targetRecord && !sameJson(currentRecord, targetRecord)
        ? [{ record: targetRecord, workspace: target.workspace || workspace }]
        : []),
    ], rule, target.artifactSha256, target.version);
    const consentResult = await validateConsents(consentDraft);
    if (!consentResult.ok) return { code: consentResult.code };
    const changes = installChanges();
    const rollbackState = await installRollbackState(current, target, currentRecord, targetRecord, records, changes);
    if (rollbackState === 'conflict') return { code: RELEASE_ERRORS.ROLLBACK_CONFLICT };
    let installRollbackPlanId = null;
    if (rollbackState === 'pending') {
      if (!installService || typeof installService.plan !== 'function') {
        return { code: RELEASE_ERRORS.INSTALL_ROLLBACK_REQUIRED };
      }
      const rollbackWorkspace = (currentRecord && currentRecord.workspace) || workspace;
      if (!isSafeWorkspaceId(rollbackWorkspace)) return { code: RELEASE_ERRORS.INSTALL_ROLLBACK_REQUIRED };
      const installPlan = await installService.plan({
        operation: 'rollback',
        workspace: rollbackWorkspace,
        changeId: current.installChangeId,
        ...(currentRecord && currentRecord.consentId ? { consentId: currentRecord.consentId } : {}),
      });
      if (!installPlan || installPlan.ok !== true) {
        return { code: (installPlan && installPlan.code) || RELEASE_ERRORS.INSTALL_ROLLBACK_REQUIRED };
      }
      installRollbackPlanId = installPlan.plan.planId;
    }
    const core = {
      ...common.base,
      kind: 'rollback',
      version: target.version,
      breaking: target.breaking,
      artifactSha256: target.artifactSha256,
      workspace,
      restorePath: nonEmpty(req.restorePath) || null,
      installChangeId: current.installChangeId ?? null,
      targetInstallChangeId: target.installChangeId ?? null,
      installRollbackPlanId,
      installedRecord: null,
      recordSha256: target.recordSha256 ?? null,
      consentChecks: consentResult.checks,
      baseline: {
        releaseId: current.releaseId,
        version: current.version,
        snapshotSha256: releaseSnapshotSha(current),
      },
      target: {
        releaseId: target.releaseId,
        version: target.version,
        snapshotSha256: releaseSnapshotSha(target),
        artifactSha256: target.artifactSha256,
        recordSha256: target.recordSha256 ?? null,
      },
      ruleSha256: common.ruleSha256,
      contractGate: {
        reportSha256: report.sha256,
        reportName: report.name,
        version: report.report.version,
        tool: report.report.tool,
        checkedAt: report.report.checkedAt,
        ok: report.report.ok,
      },
      checks: { list: checks.checks, sha256: checks.sha256 },
      approvalMode: rule.approvalMode,
      approvalBy: rule.approvalBy,
      approvedAt: rule.approvedAt,
      autoPublish: rule.autoPublish === true,
      createdBy: { actorId: actor.actorId, kind: actor.kind },
      createdAt: nowIso(),
    };
    return { core };
  }

  async function installRollbackState(current, target, currentRecord, targetRecord, records, changes) {
    if (sameJson(currentRecord, targetRecord)) {
      if (currentRecord && !records.some((item) => sameJson(item, currentRecord))) return 'conflict';
      return 'same';
    }
    if (!installService) {
      if (targetRecord) {
        return records.some((item) => sameJson(item, targetRecord))
          && !(currentRecord && records.some((item) => sameJson(item, currentRecord)))
          ? 'done' : 'pending';
      }
      return currentRecord && !records.some((item) => sameJson(item, currentRecord)) ? 'done' : 'pending';
    }
    const rollbackChange = changes.find((change) => isRecord(change)
      && change.operation === 'rollback'
      && change.status === 'applied'
      && sameJson(change.next ?? null, targetRecord)
      && (!current.installChangeId || change.rollbackOf === current.installChangeId));
    if (!rollbackChange) {
      if (currentRecord && !records.some((item) => sameJson(item, currentRecord))) return 'conflict';
      if (!currentRecord && targetRecord && records.some((item) => sameJson(item, targetRecord))) return 'done';
      return 'pending';
    }
    const original = current.installChangeId
      ? changes.find((change) => isRecord(change) && change.changeId === current.installChangeId)
      : null;
    if (original && original.status !== 'rolled-back') return 'conflict';
    if (targetRecord) {
      if (!records.some((item) => sameJson(item, targetRecord))) return 'pending';
      if (currentRecord && records.some((item) => sameJson(item, currentRecord))) return 'conflict';
      return 'done';
    }
    if (currentRecord && records.some((item) => sameJson(item, currentRecord))) return 'pending';
    return 'done';
  }

  function approvalInvalidReason(approval, targetPlan) {
    if (!isRecord(approval) || approval.kind !== 'release-approval') return RELEASE_ERRORS.APPROVAL_INVALID;
    if (!isRecord(approval.approvedBy) || approval.approvedBy.resolvedBy !== 'host') return RELEASE_ERRORS.APPROVAL_INVALID;
    if (approval.status === 'revoked') return RELEASE_ERRORS.APPROVAL_REVOKED;
    if (approval.status === 'used') return RELEASE_ERRORS.APPROVAL_USED;
    if (approval.status !== 'approved') return RELEASE_ERRORS.APPROVAL_INVALID;
    if (Date.parse(approval.expiresAt) <= nowMs()) return RELEASE_ERRORS.APPROVAL_EXPIRED;
    if (approval.planId !== targetPlan.planId || approval.planSha256 !== targetPlan.planSha256) return RELEASE_ERRORS.APPROVAL_STALE;
    for (const key of ['releaseKind', 'version', 'artifactSha256', 'recordSha256', 'approvalMode', 'approvalBy', 'ruleSha256']) {
      const expected = key === 'releaseKind' ? targetPlan.kind : targetPlan[key];
      if ((approval[key] ?? null) !== (expected ?? null)) return RELEASE_ERRORS.APPROVAL_STALE;
    }
    if (approval.contractGateReportSha256 !== targetPlan.contractGate.reportSha256) return RELEASE_ERRORS.APPROVAL_STALE;
    if (approval.checksSha256 !== targetPlan.checks.sha256) return RELEASE_ERRORS.APPROVAL_STALE;
    if (approval.approvedBy.actorId !== targetPlan.approvalBy) return RELEASE_ERRORS.APPROVAL_STALE;
    return null;
  }

  async function validatePlanState(targetPlan, flags = {}) {
    const requireInstallRolledBack = flags.requireInstallRolledBack === true;
    const ruleRead = await input.readRule();
    if (!ruleRead.ok) return { ok: false, code: ruleRead.code };
    if (ruleRead.sha256 !== targetPlan.ruleSha256) return { ok: false, code: RELEASE_ERRORS.RELEASE_RULE_CHANGED };
    const rule = ruleRead.rule;
    if (Date.parse(rule.approvedAt) > nowMs()) return { ok: false, code: RELEASE_ERRORS.RELEASE_RULE_NOT_YET_VALID };
    if (rule.approvalMode !== targetPlan.approvalMode || rule.approvalBy !== targetPlan.approvalBy
      || rule.scope.version !== targetPlan.version || rule.scope.contract !== targetPlan.contract
      || rule.scope.department !== targetPlan.department || rule.autoPublish !== targetPlan.autoPublish) {
      return { ok: false, code: RELEASE_ERRORS.RELEASE_RULE_CHANGED };
    }
    if (targetPlan.autoPublish === true && targetPlan.approvalMode !== 'standing') {
      return { ok: false, code: RELEASE_ERRORS.AUTO_PUBLISH_FORBIDDEN };
    }
    const report = await input.readReport(targetPlan.contractVersion);
    if (!report.ok) return { ok: false, code: report.code };
    if (rule.contractGate.report && report.name !== rule.contractGate.report) {
      return { ok: false, code: RELEASE_ERRORS.CONTRACT_GATE_REPORT_MISMATCH };
    }
    if (report.sha256 !== targetPlan.contractGate.reportSha256) {
      return { ok: false, code: RELEASE_ERRORS.CONTRACT_GATE_CHANGED };
    }
    if (!sameJson({
      version: report.report.version, tool: report.report.tool, checkedAt: report.report.checkedAt,
      ok: report.report.ok,
    }, {
      version: targetPlan.contractGate.version, tool: targetPlan.contractGate.tool,
      checkedAt: targetPlan.contractGate.checkedAt, ok: targetPlan.contractGate.ok,
    })) {
      return { ok: false, code: RELEASE_ERRORS.CONTRACT_GATE_CHANGED };
    }
    const checks = await input.readChecks(report.report);
    if (!checks.ok) return { ok: false, code: checks.code };
    if (checks.sha256 !== targetPlan.checks.sha256 || !sameJson(checks.checks, targetPlan.checks.list)) {
      return { ok: false, code: RELEASE_ERRORS.RELEASE_CHECKS_CHANGED };
    }
    const current = await input.readCurrentRelease();
    if (current === undefined) return { ok: false, code: RELEASE_ERRORS.RELEASE_STATE_INVALID };
    if (current !== null && !validateReleaseSnapshot(current).ok) {
      return { ok: false, code: RELEASE_ERRORS.RELEASE_STATE_INVALID };
    }
    const currentSha = current ? releaseSnapshotSha(current) : null;
    if ((targetPlan.baseline.releaseId ?? null) !== (current ? current.releaseId : null)
      || (targetPlan.baseline.snapshotSha256 ?? null) !== currentSha) {
      return { ok: false, code: RELEASE_ERRORS.RELEASE_PLAN_STALE };
    }
    const records = await readRecordList();
    const changes = installChanges();
    let target = null;
    let rollbackState = null;
    if (targetPlan.kind === 'rollback') {
      const list = await readHistory(current);
      target = list.find((item) => isRecord(item) && item.releaseId === targetPlan.target.releaseId) || null;
      if (!target) return { ok: false, code: RELEASE_ERRORS.ROLLBACK_TARGET_MISSING };
      if (releaseSnapshotSha(target) !== targetPlan.target.snapshotSha256) {
        return { ok: false, code: RELEASE_ERRORS.ROLLBACK_CONFLICT };
      }
      if (target.version !== targetPlan.target.version
        || target.artifactSha256 !== targetPlan.target.artifactSha256
        || (target.recordSha256 ?? null) !== (targetPlan.target.recordSha256 ?? null)) {
        return { ok: false, code: RELEASE_ERRORS.ROLLBACK_CONFLICT };
      }
      const currentRecord = isRecord(current.installedRecord) ? current.installedRecord : null;
      const targetRecord = isRecord(target.installedRecord) ? target.installedRecord : null;
      rollbackState = await installRollbackState(current, target, currentRecord, targetRecord, records, changes);
      if (rollbackState === 'conflict') return { ok: false, code: RELEASE_ERRORS.ROLLBACK_CONFLICT };
      if (requireInstallRolledBack && rollbackState === 'pending') {
        return { ok: false, code: RELEASE_ERRORS.INSTALL_ROLLBACK_REQUIRED };
      }
    } else if (targetPlan.installedRecord) {
      if (!records.some((item) => sameJson(item, targetPlan.installedRecord))) {
        return { ok: false, code: RELEASE_ERRORS.INSTALL_STATE_MISMATCH };
      }
      if (installService && targetPlan.installChangeId) {
        const change = changes.find((item) => isRecord(item) && item.changeId === targetPlan.installChangeId);
        if (!change || change.status !== 'applied' || !sameJson(change.next, targetPlan.installedRecord)) {
          return { ok: false, code: RELEASE_ERRORS.INSTALL_STATE_MISMATCH };
        }
      }
    }
    const consents = await readConsentList();
    for (const check of targetPlan.consentChecks) {
      const result = releaseConsentCheck(consents, check, nowMs());
      if (!result.ok) return { ok: false, code: result.code };
      if (result.consentSha256 !== check.consentSha256) {
        return { ok: false, code: RELEASE_ERRORS.CONSENT_MISMATCH };
      }
    }
    return {
      ok: true, rule, report: report.report, checks: checks.checks,
      current, target, records, changes, installRollbackState: rollbackState,
    };
  }

  function auditFacts(planValue, actor, extra = {}) {
    return {
      planId: planValue.planId,
      planSha256: planValue.planSha256,
      version: planValue.version,
      contract: planValue.contract,
      contractVersion: planValue.contractVersion,
      packageVersion: planValue.packageVersion,
      taskId: planValue.taskId,
      department: planValue.department,
      artifactSha256: planValue.artifactSha256,
      recordSha256: planValue.recordSha256,
      ruleSha256: planValue.ruleSha256,
      contractGateReportSha256: planValue.contractGate.reportSha256,
      checksSha256: planValue.checks.sha256,
      checksCount: planValue.checks.list.length,
      checkNames: planValue.checks.list.map((item) => item.name),
      contractGateOk: true,
      approvalMode: planValue.approvalMode,
      approvalBy: planValue.approvalBy,
      approvedAt: planValue.approvedAt,
      autoPublish: planValue.autoPublish === true,
      actorContext: actor,
      ...extra,
    };
  }

  function requireApproval(approvals, request, targetPlan, actor) {
    const req = isRecord(request) ? request : {};
    if (req.autoPublish === true
      && (targetPlan.approvalMode !== 'standing' || targetPlan.autoPublish !== true)) {
      return { ok: false, code: RELEASE_ERRORS.AUTO_PUBLISH_FORBIDDEN };
    }
    if (targetPlan.approvalMode === 'standing') return { ok: true, approval: null };
    const approvalId = nonEmpty(req.approvalId);
    if (!approvalId) return { ok: false, code: RELEASE_ERRORS.APPROVAL_REQUIRED };
    const approval = approvals.get(approvalId);
    if (!approval) return { ok: false, code: RELEASE_ERRORS.APPROVAL_INVALID };
    const invalid = approvalInvalidReason(approval, targetPlan);
    if (invalid) return { ok: false, code: invalid };
    if (actor.actorId === approval.approvedBy.actorId) {
      return { ok: false, code: RELEASE_ERRORS.ACTOR_FORBIDDEN };
    }
    return { ok: true, approval };
  }

  async function checkGuard(planValue, actor, request, workspace) {
    if (!planValue.restorePath) return { ok: true };
    let context = null;
    try {
      context = getGuardContext ? await getGuardContext({ plan: planValue, actor, request }) : null;
    } catch {
      context = null;
    }
    if (!isRecord(context) || !isRecord(context.department) || !isRecord(context.actorContext)) {
      return { ok: false, code: RELEASE_ERRORS.GUARD_CONTEXT_REQUIRED };
    }
    if (context.editStructure === true) {
      return { ok: false, code: 'edit-structure-forbidden' };
    }
    let decision;
    try {
      decision = evaluateWriteRequest({
        department: context.department,
        workspace: context.workspace || workspace,
        actorContext: context.actorContext,
        authority: context.authority,
        targetPath: planValue.restorePath,
      });
    } catch {
      decision = { ok: false, code: RELEASE_ERRORS.GUARD_DENIED };
    }
    if (!isRecord(decision) || decision.ok !== true) {
      return { ok: false, code: nonEmpty(decision && decision.code) || RELEASE_ERRORS.GUARD_DENIED };
    }
    return { ok: true };
  }

  return {
    planReleaseCore,
    planRollbackCore,
    validatePlanState,
    approvalInvalidReason,
    auditFacts,
    requireApproval,
    checkGuard,
  };
}
