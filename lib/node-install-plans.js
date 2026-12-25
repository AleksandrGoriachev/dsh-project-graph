/**
 * Generic install standard: plan builders (задание 0777, Structure 1.1.0).
 *
 * Read-only расчёт планов install/update/remove/rollback: exact hashes
 * baseline/overrides/installNoteId, consent и needs-peer. Использует
 * host-контекст lib/node-install-host.js; ФС/сеть не трогает.
 */
import { isSafeWorkspaceId } from './node-consent.js';
import {
  INSTALL_CONTRACT,
  INSTALL_ERRORS,
  INSTALL_SOURCES,
  clone,
  compareSemver,
  isRecord,
  mergeOverrides,
  mergeProvenance,
  nonEmpty,
  normalizeFolder,
  sameJson,
  slugOf,
  validateOverrides,
} from './node-install-core.js';
import {
  buildBaseline,
  validateInstalledRecord,
  workspaceNeedsPeer,
} from './node-install-artifacts.js';

export function createInstallPlanner(host) {
  const {
    classes,
    changes,
    readRecords,
    readLibrary,
    readConsents,
    readPeers,
    nowIso,
    deny,
    resolveDepartment,
    resolveIds,
    resolveCardAndNote,
    consentFor,
    findTargetRecord,
    recordIdentity,
    departmentOfRecord,
    pluginVersionOfRecord,
    collisionProblem,
    classProblemOf,
    matchesIdentity,
  } = host;

  async function buildInstallPlan(request, actor) {
    const req = isRecord(request) ? request : {};
    const workspace = nonEmpty(req.workspace);
    if (!isSafeWorkspaceId(workspace)) return deny(INSTALL_ERRORS.REQUEST_INVALID);
    const source = nonEmpty(req.source) || 'library';
    if (!INSTALL_SOURCES.includes(source)) return deny(INSTALL_ERRORS.SOURCE_INVALID);
    const ids = resolveIds(req, source, null);
    if (!ids.ok) return ids;
    const library = await readLibrary();
    const departmentResult = await resolveDepartment(req, library, null, null);
    if (!departmentResult.ok) return departmentResult;
    const department = departmentResult.department;
    if (req.departmentId !== undefined && slugOf(req.departmentId) !== department.departmentId) {
      return deny(INSTALL_ERRORS.DEPARTMENT_INVALID);
    }
    const consents = await readConsents();
    const consentId = nonEmpty(req.consentId);
    const consent = consentFor(consents, consentId, {
      workspace,
      departmentId: department.departmentId,
      artifactSha256: department.artifactSha256,
      pluginVersion: department.pluginVersion,
    });
    if (!consent.ok) return consent;
    const artifacts = resolveCardAndNote({
      department,
      request: req,
      folder: ids.folder,
      uid: ids.uid,
      consentId,
    });
    if (!artifacts.ok) return artifacts;
    const baseline = buildBaseline({
      departmentId: department.departmentId,
      departmentVersion: department.departmentVersion,
      pluginVersion: department.pluginVersion,
      artifactSha256: department.artifactSha256,
      templateSha256: department.templateSha256,
      template: department.template,
      nodes: department.nodes,
      consentId,
      source,
    });
    const nodeIds = department.nodes.map((node) => node.id);
    const overrideInput = req.overrides;
    const normalizedOverrides = validateOverrides(overrideInput, nodeIds);
    if (!normalizedOverrides.ok) return deny(INSTALL_ERRORS.OVERRIDE_INVALID, { errors: normalizedOverrides.errors });
    const at = nowIso();
    const provenance = mergeProvenance(null, normalizedOverrides.overrides, normalizedOverrides.overrides, {
      actorId: actor ? actor.actorId : '',
      at,
      baselineSha256: baseline.sha256,
    });
    const overrides = { ...normalizedOverrides.overrides, provenance };
    const peers = await readPeers(workspace);
    const needs = workspaceNeedsPeer(department.workspaceRequirements, peers);
    const classProblem = classProblemOf(department.nodes);
    if (classProblem) return deny(classProblem);
    const record = {
      plugin: artifacts.card.plugin,
      version: department.departmentVersion,
      artifactSha256: department.artifactSha256,
      templateSha256: department.templateSha256,
      contract: INSTALL_CONTRACT,
      structureContract: 1,
      baseline,
      overrides,
      consentId,
      status: needs.needsPeer ? 'pending' : 'installed',
      needsPeer: needs.needsPeer,
      workspaceRequirements: clone(department.workspaceRequirements),
      workspace,
      source,
      installedAt: at,
      updatedAt: at,
    };
    if (ids.folder !== undefined) record.folder = ids.folder;
    if (ids.uid !== undefined) record.uid = ids.uid;
    const recordCheck = validateInstalledRecord(record);
    if (!recordCheck.ok) return deny(INSTALL_ERRORS.REQUEST_INVALID, { errors: recordCheck.errors });
    const records = await readRecords();
    const collision = collisionProblem(records, record);
    if (collision) return deny(collision);
    return {
      ok: true,
      operation: 'install',
      workspace,
      departmentId: department.departmentId,
      departmentVersion: department.departmentVersion,
      source,
      uid: ids.uid,
      folder: ids.folder,
      installCard: artifacts.card,
      installNote: artifacts.note,
      installNoteId: artifacts.installNoteId,
      consentId,
      consentSha256: consent.consentSha256,
      beforeRecord: null,
      record,
      needsPeer: needs.needsPeer,
      missingPeers: needs.missing,
    };
  }

  async function buildUpdatePlan(request, actor) {
    const req = isRecord(request) ? request : {};
    const workspace = nonEmpty(req.workspace);
    if (!isSafeWorkspaceId(workspace)) return deny(INSTALL_ERRORS.REQUEST_INVALID);
    const records = await readRecords();
    const target = findTargetRecord(records, req, workspace);
    if (!target.ok) return target;
    const previous = target.record;
    const oldDepartmentId = departmentOfRecord(previous);
    const oldVersion = nonEmpty(isRecord(previous.baseline) ? previous.baseline.departmentVersion : null) || previous.version;
    const library = await readLibrary();
    const departmentResult = await resolveDepartment(req, library, oldDepartmentId, null);
    if (!departmentResult.ok) return departmentResult;
    const department = departmentResult.department;
    if (department.departmentId !== oldDepartmentId) return deny(INSTALL_ERRORS.DEPARTMENT_INVALID);
    try {
      if (compareSemver(department.departmentVersion, oldVersion) < 0) {
        return deny(INSTALL_ERRORS.DOWNGRADE_FORBIDDEN);
      }
    } catch {
      return deny(INSTALL_ERRORS.DEPARTMENT_INVALID);
    }
    const source = req.source !== undefined ? req.source : previous.source;
    if (!INSTALL_SOURCES.includes(source)) return deny(INSTALL_ERRORS.SOURCE_INVALID);
    const ids = resolveIds(req, source, previous);
    if (!ids.ok) return ids;
    const consents = await readConsents();
    const consentId = nonEmpty(req.consentId) || previous.consentId;
    const consent = consentFor(consents, consentId, {
      workspace,
      departmentId: department.departmentId,
      artifactSha256: department.artifactSha256,
      pluginVersion: department.pluginVersion,
    });
    if (!consent.ok) return consent;
    const artifacts = resolveCardAndNote({
      department,
      request: req,
      folder: ids.folder,
      uid: ids.uid,
      consentId,
    });
    if (!artifacts.ok) return artifacts;
    const baseline = buildBaseline({
      departmentId: department.departmentId,
      departmentVersion: department.departmentVersion,
      pluginVersion: department.pluginVersion,
      artifactSha256: department.artifactSha256,
      templateSha256: department.templateSha256,
      template: department.template,
      nodes: department.nodes,
      consentId,
      source,
    });
    const nodeIds = department.nodes.map((node) => node.id);
    const incoming = req.overrides === undefined
      ? { ok: true, overrides: {}, errors: [] }
      : validateOverrides(req.overrides, nodeIds);
    if (!incoming.ok) return deny(INSTALL_ERRORS.OVERRIDE_INVALID, { errors: incoming.errors });
    const existingOverrides = isRecord(previous.overrides) ? previous.overrides : {};
    const merged = mergeOverrides(existingOverrides, incoming.overrides);
    const mergedCheck = validateOverrides(merged, nodeIds);
    if (!mergedCheck.ok) {
      const drift = mergedCheck.errors.some((error) => error.startsWith('overrides.node-unknown'));
      return deny(drift ? INSTALL_ERRORS.OVERRIDE_DRIFT : INSTALL_ERRORS.OVERRIDE_INVALID,
        { errors: mergedCheck.errors });
    }
    const at = nowIso();
    const provenance = mergeProvenance(
      existingOverrides.provenance,
      mergedCheck.overrides,
      incoming.overrides,
      { actorId: actor ? actor.actorId : '', at, baselineSha256: baseline.sha256 },
    );
    const overrides = { ...mergedCheck.overrides, provenance };
    const peers = await readPeers(workspace);
    const needs = workspaceNeedsPeer(department.workspaceRequirements, peers);
    const classProblem = classProblemOf(department.nodes);
    if (classProblem) return deny(classProblem);
    const next = clone(previous);
    next.plugin = artifacts.card.plugin;
    next.version = department.departmentVersion;
    next.artifactSha256 = department.artifactSha256;
    next.templateSha256 = department.templateSha256;
    next.contract = INSTALL_CONTRACT;
    next.structureContract = 1;
    next.baseline = baseline;
    next.overrides = overrides;
    next.consentId = consentId;
    next.status = previous.status === 'disabled' ? 'disabled' : (needs.needsPeer ? 'pending' : 'installed');
    next.needsPeer = needs.needsPeer;
    next.workspaceRequirements = clone(department.workspaceRequirements);
    next.source = source;
    next.uid = ids.uid;
    next.folder = ids.folder;
    next.updatedAt = at;
    if (next.folder === undefined) delete next.folder;
    if (next.uid === undefined) delete next.uid;
    const recordCheck = validateInstalledRecord(next);
    if (!recordCheck.ok) return deny(INSTALL_ERRORS.REQUEST_INVALID, { errors: recordCheck.errors });
    const collision = collisionProblem(records, next, previous);
    if (collision) return deny(collision);
    return {
      ok: true,
      operation: 'update',
      workspace,
      departmentId: department.departmentId,
      departmentVersion: department.departmentVersion,
      source,
      uid: ids.uid,
      folder: ids.folder,
      installCard: artifacts.card,
      installNote: artifacts.note,
      installNoteId: artifacts.installNoteId,
      consentId,
      consentSha256: consent.consentSha256,
      beforeRecord: clone(previous),
      record: next,
      needsPeer: needs.needsPeer,
      missingPeers: needs.missing,
    };
  }

  async function buildRemovePlan(request) {
    const req = isRecord(request) ? request : {};
    const workspace = nonEmpty(req.workspace);
    if (!isSafeWorkspaceId(workspace)) return deny(INSTALL_ERRORS.REQUEST_INVALID);
    const records = await readRecords();
    const target = findTargetRecord(records, req, workspace);
    if (!target.ok) return target;
    const previous = target.record;
    const departmentId = departmentOfRecord(previous);
    const consents = await readConsents();
    const consentId = nonEmpty(req.consentId) || previous.consentId;
    const consent = consentFor(consents, consentId, {
      workspace,
      departmentId,
      artifactSha256: previous.artifactSha256,
      pluginVersion: pluginVersionOfRecord(previous),
    });
    if (!consent.ok) return consent;
    const at = nowIso();
    const next = clone(previous);
    next.status = 'removed';
    next.updatedAt = at;
    const recordCheck = validateInstalledRecord(next);
    if (!recordCheck.ok) return deny(INSTALL_ERRORS.REQUEST_INVALID, { errors: recordCheck.errors });
    const peers = await readPeers(workspace);
    const needs = workspaceNeedsPeer(previous.workspaceRequirements, peers);
    return {
      ok: true,
      operation: 'remove',
      workspace,
      departmentId,
      departmentVersion: nonEmpty(isRecord(previous.baseline) ? previous.baseline.departmentVersion : null) || previous.version,
      source: previous.source,
      uid: nonEmpty(previous.uid),
      folder: nonEmpty(previous.folder) ? normalizeFolder(previous.folder).folder || null : null,
      installCard: null,
      installNote: null,
      installNoteId: null,
      consentId,
      consentSha256: consent.consentSha256,
      beforeRecord: clone(previous),
      record: next,
      needsPeer: needs.needsPeer,
      missingPeers: needs.missing,
    };
  }

  async function buildRollbackPlan(request) {
    const req = isRecord(request) ? request : {};
    const workspace = nonEmpty(req.workspace);
    if (!isSafeWorkspaceId(workspace)) return deny(INSTALL_ERRORS.REQUEST_INVALID);
    const changeId = nonEmpty(req.changeId);
    const change = changeId ? changes.get(changeId) : null;
    if (!change) return deny(INSTALL_ERRORS.CHANGE_NOT_FOUND);
    if (change.status !== 'applied') return deny(INSTALL_ERRORS.ROLLBACK_CONFLICT);
    if (change.workspace !== workspace) return deny(INSTALL_ERRORS.NOT_OWNER);
    if (!isRecord(change.next)) return deny(INSTALL_ERRORS.ROLLBACK_CONFLICT);
    const records = await readRecords();
    const expected = change.next;
    const current = records.find((record) => isRecord(record)
      && matchesIdentity(record, recordIdentity(expected)));
    if (!current || !sameJson(current, expected)) return deny(INSTALL_ERRORS.ROLLBACK_CONFLICT);
    const restore = isRecord(change.previous) ? clone(change.previous) : null;
    const currentDept = departmentOfRecord(expected);
    const consents = await readConsents();
    const consentId = nonEmpty(req.consentId) || change.consentId;
    const consent = consentFor(consents, consentId, {
      workspace,
      departmentId: currentDept,
      artifactSha256: expected.artifactSha256,
      pluginVersion: pluginVersionOfRecord(expected),
    });
    if (!consent.ok) return consent;
    if (restore) {
      const recordCheck = validateInstalledRecord(restore);
      if (!recordCheck.ok) return deny(INSTALL_ERRORS.REQUEST_INVALID, { errors: recordCheck.errors });
      const others = records.filter((record) => record !== current);
      const collision = collisionProblem(others, restore);
      if (collision) return deny(INSTALL_ERRORS.ROLLBACK_CONFLICT);
    }
    const peers = await readPeers(workspace);
    const needs = restore
      ? workspaceNeedsPeer(restore.workspaceRequirements, peers)
      : { needsPeer: false, missing: [] };
    return {
      ok: true,
      operation: 'rollback',
      workspace,
      departmentId: restore ? departmentOfRecord(restore) : currentDept,
      departmentVersion: restore
        ? (nonEmpty(isRecord(restore.baseline) ? restore.baseline.departmentVersion : null) || restore.version)
        : change.departmentVersion,
      source: restore ? restore.source : expected.source,
      uid: restore ? nonEmpty(restore.uid) : null,
      folder: restore && nonEmpty(restore.folder) ? normalizeFolder(restore.folder).folder || null : null,
      installCard: null,
      installNote: null,
      installNoteId: null,
      consentId,
      consentSha256: consent.consentSha256,
      beforeRecord: clone(expected),
      record: restore,
      needsPeer: needs.needsPeer,
      missingPeers: needs.missing,
      rollback: {
        changeId: change.changeId,
        expectedNext: clone(expected),
        restoreRecord: restore,
      },
    };
  }

  return { buildInstallPlan, buildUpdatePlan, buildRemovePlan, buildRollbackPlan };
}
