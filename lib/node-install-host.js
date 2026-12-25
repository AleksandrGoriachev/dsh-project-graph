/**
 * Generic install standard: host-side helpers (задание 0777, Structure 1.1.0).
 *
 * Фабрика host-контекста сервиса structure.node-install.v1: host-геттеры
 * состояния, actor-resolver, consentFor, identity/collision-проверки,
 * department lookup, plan store, commit hook и audit. Без ФС/сети.
 */
import { NODE_CLASSES, nodeClassOf } from './node-classes.js';
import { canonicalJson, sha256Hex } from './node-inventory.js';
import {
  createInventoryRateLimiter,
  isSafeWorkspaceId,
  validateConsentRecord,
  consentState,
  normalizeTarget,
  targetMatches,
} from './node-consent.js';
import { deepFreeze, hostActorOf } from './node-change-core.js';
import {
  INSTALL_ERRORS,
  INSTALL_SOURCES,
  clone,
  compareSemver,
  createInstallAuditLog,
  installNoteIdOf,
  isRecord,
  nonEmpty,
  normalizeFolder,
  normalizeInstallLimits,
  normalizeUid,
  positiveInt,
  sanitizeInstallAudit,
  slugOf,
  sourceRequiresFolderUid,
} from './node-install-core.js';
import {
  buildInstallNote,
  normalizeDepartmentInput,
  validateInstallCard,
  validateInstallNote,
} from './node-install-artifacts.js';

export const DEFAULT_INSTALL_APPROVAL_TTL_MS = 30 * 60 * 1000;
export const MAX_INSTALL_APPROVAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_AUDIT_LIMIT = 500;
const DEFAULT_IDEMPOTENCY_LIMIT = 500;

export function createInstallHost(options = {}) {
  const settings = isRecord(options) ? options : {};
  const classes = isRecord(settings.classes) ? settings.classes : NODE_CLASSES;
  const approvalTtlMs = positiveInt(settings.approvalTtlMs, DEFAULT_INSTALL_APPROVAL_TTL_MS);
  const auditLimit = positiveInt(settings.auditLimit, DEFAULT_AUDIT_LIMIT);
  const idempotencyLimit = positiveInt(settings.idempotencyLimit, DEFAULT_IDEMPOTENCY_LIMIT);
  const auditLog = createInstallAuditLog({ limit: auditLimit });
  const auditSinkSource = settings.audit;
  const auditSink = typeof auditSinkSource === 'function'
    ? auditSinkSource
    : (isRecord(auditSinkSource) && typeof auditSinkSource.write === 'function'
      ? (entry) => auditSinkSource.write(entry)
      : null);
  const recordsSource = settings.getInstalledRecords ?? settings.installedRecords;
  const librarySource = settings.getLibrary ?? settings.library;
  const catalogSource = settings.getCatalog ?? settings.catalog;
  const consentsSource = settings.getConsents ?? settings.consents;
  const peersSource = settings.getWorkspacePeers ?? settings.workspacePeers ?? settings.peers;
  const limits = normalizeInstallLimits(settings.limits, settings.rate);
  const rateLimiter = settings.rateLimiter || createInventoryRateLimiter({
    burst: limits.burst,
    windowMs: limits.windowMs,
    now: settings.now,
  });

  const plans = new Map();
  const approvals = new Map();
  const approvalIdempotency = new Map();
  const mutationIdempotency = new Map();
  const changes = new Map();

  function nowMs() {
    try {
      const value = typeof settings.now === 'function' ? settings.now() : settings.now;
      if (value instanceof Date) return value.getTime();
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return Date.parse(value);
    } catch { /* default ниже */ }
    return Date.now();
  }
  function nowIso() {
    return new Date(nowMs()).toISOString();
  }
  function deny(code, extra = {}) {
    return { ok: false, code, error: code, ...extra };
  }
  function remember(map, key, value) {
    map.set(key, value);
    while (map.size > idempotencyLimit) map.delete(map.keys().next().value);
  }

  async function readSource(source) {
    try {
      const value = typeof source === 'function' ? await source() : source;
      return value;
    } catch {
      return undefined;
    }
  }
  async function readRecords() {
    const value = await readSource(recordsSource);
    return Array.isArray(value) ? value : [];
  }
  async function readLibrary() {
    const value = await readSource(librarySource);
    return Array.isArray(value) ? value : [];
  }
  async function readCatalog() {
    const value = await readSource(catalogSource);
    return value === undefined ? [] : value;
  }
  async function readConsents() {
    const value = await readSource(consentsSource);
    return Array.isArray(value) ? value : [];
  }
  function inventoryLibrary(entries) {
    const list = Array.isArray(entries) ? entries : [];
    const out = [];
    for (const entry of list) {
      if (!isRecord(entry)) continue;
      const template = isRecord(entry.template) ? entry.template : null;
      const nodes = template && Array.isArray(template.nodes) ? template.nodes : null;
      const hasNode = nonEmpty(entry.nodeId) || slugOf(entry.id);
      if (nodes && !hasNode) {
        for (const node of nodes) {
          if (!isRecord(node)) continue;
          out.push({
            ...entry,
            ...node,
            id: node.id ?? node.nodeId,
            nodeId: node.id ?? node.nodeId,
            departmentVersion: entry.departmentVersion ?? entry.version,
            template,
            templateSha256: entry.templateSha256,
            artifactSha256: entry.artifactSha256,
            artifact: entry.artifact,
          });
        }
        continue;
      }
      out.push(entry);
    }
    return out;
  }

  async function readPeers(workspace) {
    try {
      const value = typeof peersSource === 'function'
        ? await peersSource(workspace)
        : peersSource;
      return isRecord(value) ? value : {};
    } catch {
      return {};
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
    const clean = sanitizeInstallAudit({
      ...entry,
      at: nonEmpty(entry.at) ? entry.at : nowIso(),
      actor: actor || entry.actor || null,
    });
    auditLog.write(clean);
    if (auditSink) {
      try { await auditSink(clone(clean)); } catch { /* host sink недоступен */ }
    }
    return clean;
  }

  /* ---------------------------------------------------------------- */
  /* Host helpers: consent, identity, collisions, department lookup    */
  /* ---------------------------------------------------------------- */

  function consentFor(consents, consentId, expected) {
    const list = Array.isArray(consents) ? consents : [];
    if (!nonEmpty(consentId)) return deny(INSTALL_ERRORS.CONSENT_REQUIRED);
    const found = list.filter((item) => isRecord(item) && item.consentId === consentId);
    if (found.length !== 1) return deny(INSTALL_ERRORS.CONSENT_REQUIRED);
    const consent = found[0];
    if (!validateConsentRecord(consent).ok) return deny(INSTALL_ERRORS.CONSENT_REQUIRED);
    const state = consentState(consent, nowMs());
    if (state === 'revoked') return deny(INSTALL_ERRORS.CONSENT_REVOKED);
    if (state === 'expired') return deny(INSTALL_ERRORS.CONSENT_EXPIRED);
    if (state !== 'active') return deny(INSTALL_ERRORS.CONSENT_REQUIRED);
    if (consent.departmentId !== expected.departmentId) return deny(INSTALL_ERRORS.CONSENT_MISMATCH);
    if (consent.artifactSha256 !== expected.artifactSha256) return deny(INSTALL_ERRORS.CONSENT_MISMATCH);
    if (expected.pluginVersion && consent.pluginVersion !== expected.pluginVersion) {
      return deny(INSTALL_ERRORS.CONSENT_MISMATCH);
    }
    const target = normalizeTarget({ workspace: expected.workspace, departmentId: expected.departmentId });
    if (!target.ok) return deny(INSTALL_ERRORS.TARGET_NOT_ALLOWED);
    const targets = Array.isArray(consent.targets) ? consent.targets : [];
    if (!targets.some((item) => targetMatches(item, target.target))) {
      return deny(INSTALL_ERRORS.TARGET_NOT_ALLOWED);
    }
    return {
      ok: true,
      consent,
      consentId: consent.consentId,
      consentSha256: sha256Hex(canonicalJson(consent)),
    };
  }

  function departmentOfRecord(record) {
    if (!isRecord(record)) return null;
    return slugOf(isRecord(record.baseline) ? record.baseline.departmentId : null)
      || slugOf(record.departmentId) || slugOf(record.plugin);
  }

  function pluginVersionOfRecord(record) {
    if (!isRecord(record)) return null;
    return nonEmpty(isRecord(record.baseline) ? record.baseline.pluginVersion : null) || record.version;
  }

  function recordIdentity(record) {
    return {
      workspace: nonEmpty(record.workspace),
      departmentId: departmentOfRecord(record),
      uid: nonEmpty(record.uid),
      folder: nonEmpty(record.folder) ? normalizeFolder(record.folder).folder || null : null,
    };
  }

  function identityRequest(request) {
    const out = {};
    if (request.uid !== undefined) {
      const uid = normalizeUid(request.uid);
      if (!uid.ok) return { ok: false, code: INSTALL_ERRORS.UID_INVALID };
      out.uid = uid.uid;
    }
    if (request.folder !== undefined) {
      const folder = normalizeFolder(request.folder);
      if (!folder.ok) return { ok: false, code: INSTALL_ERRORS.FOLDER_INVALID };
      out.folder = folder.folder;
    }
    if (request.departmentId !== undefined) {
      const departmentId = slugOf(request.departmentId);
      if (!departmentId) return { ok: false, code: INSTALL_ERRORS.REQUEST_INVALID };
      out.departmentId = departmentId;
    }
    return { ok: true, ...out };
  }

  function matchesIdentity(record, identity) {
    if (!isRecord(record)) return false;
    if (identity.workspace !== undefined && record.workspace !== identity.workspace) return false;
    if (identity.uid !== undefined && record.uid !== identity.uid) return false;
    if (identity.folder !== undefined) {
      const folder = nonEmpty(record.folder) ? normalizeFolder(record.folder) : null;
      if (!folder || !folder.ok || folder.folder !== identity.folder) return false;
    }
    if (identity.departmentId !== undefined && departmentOfRecord(record) !== identity.departmentId) return false;
    return true;
  }

  function findTargetRecord(records, request, workspace) {
    const identity = identityRequest(request);
    if (!identity.ok) return identity;
    if (identity.uid === undefined && identity.folder === undefined && identity.departmentId === undefined) {
      return deny(INSTALL_ERRORS.IDENTITY_REQUIRED);
    }
    const active = records.map((record, index) => ({ record, index }))
      .filter((item) => isRecord(item.record) && item.record.workspace === workspace
        && item.record.status !== 'removed');
    const matches = active.filter((item) => matchesIdentity(item.record, identity));
    if (matches.length > 1) return deny(INSTALL_ERRORS.AMBIGUOUS);
    if (matches.length === 1) return { ok: true, record: matches[0].record, index: matches[0].index };
    const elsewhere = records.some((record) => isRecord(record)
      && record.status !== 'removed'
      && record.workspace !== workspace
      && ((identity.uid !== undefined && record.uid === identity.uid)
        || (identity.folder !== undefined && nonEmpty(record.folder)
          && normalizeFolder(record.folder).ok && normalizeFolder(record.folder).folder === identity.folder)));
    return deny(elsewhere ? INSTALL_ERRORS.NOT_OWNER : INSTALL_ERRORS.NOT_INSTALLED_TARGET);
  }

  function collisionProblem(records, record, exclude = null) {
    const workspace = nonEmpty(record.workspace);
    const departmentId = departmentOfRecord(record);
    const uid = nonEmpty(record.uid);
    const folder = nonEmpty(record.folder) ? normalizeFolder(record.folder) : null;
    for (const other of records) {
      if (!isRecord(other) || other === exclude || other.status === 'removed') continue;
      if (other.workspace !== workspace) continue;
      if (departmentId && departmentOfRecord(other) === departmentId) return INSTALL_ERRORS.ALREADY_INSTALLED;
      if (uid && nonEmpty(other.uid) && other.uid === uid) return INSTALL_ERRORS.UID_DUPLICATE;
      if (folder && folder.ok && nonEmpty(other.folder)) {
        const otherFolder = normalizeFolder(other.folder);
        if (otherFolder.ok && otherFolder.folder === folder.folder) return INSTALL_ERRORS.FOLDER_COLLISION;
      }
    }
    return null;
  }

  function classProblemOf(nodes) {
    for (const node of Array.isArray(nodes) ? nodes : []) {
      const classId = slugOf(node && node.classId);
      if (!classId || !Object.hasOwn(classes, classId)) return INSTALL_ERRORS.CLASS_UNKNOWN;
      const mapping = nodeClassOf({
        role: typeof node.role === 'string' ? node.role : '',
        type: classId,
        kind: classId,
      });
      if (mapping.ok && mapping.classId !== classId) return INSTALL_ERRORS.CLASS_MISMATCH;
    }
    return null;
  }

  function pickDepartmentEntry(entries, departmentId, version) {
    const packages = entries.filter((entry) => isRecord(entry)
      && slugOf(entry.departmentId) === departmentId
      && isRecord(entry.template) && Array.isArray(entry.template.nodes)
      && (!version || (entry.departmentVersion ?? entry.version) === version));
    if (packages.length > 0) {
      return packages.sort((left, right) => {
        try { return -compareSemver(left.departmentVersion ?? left.version, right.departmentVersion ?? right.version); }
        catch { return 0; }
      })[0];
    }
    const nodeEntries = entries.filter((entry) => isRecord(entry)
      && slugOf(entry.departmentId) === departmentId
      && (nonEmpty(entry.nodeId) || slugOf(entry.id))
      && (!version || (entry.departmentVersion ?? entry.version) === version));
    if (nodeEntries.length === 0) return null;
    const first = nodeEntries[0];
    const template = isRecord(first.template) ? first.template : {
      nodes: nodeEntries.map((entry) => ({
        id: entry.id ?? entry.nodeId,
        classId: entry.classId,
        role: entry.role,
        prompt: entry.prompt,
        model: entry.model,
        ...(nonEmpty(entry.provider) ? { provider: entry.provider } : {}),
        agentPreset: entry.agentPreset,
      })),
      edges: Array.isArray(first.edges) ? first.edges : [],
    };
    return {
      ...first,
      departmentVersion: first.departmentVersion ?? first.version,
      template,
      templateSha256: first.templateSha256,
      artifactSha256: first.artifactSha256,
      artifact: first.artifact,
    };
  }

  function resolveDepartment(request, library, fallbackDepartmentId, fallbackVersion) {
    const explicit = isRecord(request.department) ? request.department
      : (isRecord(request.libraryEntry) ? request.libraryEntry : null);
    if (explicit) {
      const normalized = normalizeDepartmentInput(explicit);
      return normalized.ok
        ? { ok: true, department: normalized.department }
        : deny(INSTALL_ERRORS.DEPARTMENT_INVALID, { errors: normalized.errors });
    }
    const departmentId = slugOf(request.departmentId) || fallbackDepartmentId;
    const version = nonEmpty(request.departmentVersion) || fallbackVersion || null;
    if (!departmentId) return deny(INSTALL_ERRORS.LIBRARY_NOT_FOUND);
    const entry = pickDepartmentEntry(Array.isArray(library) ? library : [], departmentId, version);
    if (!entry) return deny(INSTALL_ERRORS.LIBRARY_NOT_FOUND);
    const normalized = normalizeDepartmentInput(entry);
    return normalized.ok
      ? { ok: true, department: normalized.department }
      : deny(INSTALL_ERRORS.DEPARTMENT_INVALID, { errors: normalized.errors });
  }

  function resolveCardAndNote({ department, request, folder, uid, consentId }) {
    let card = department.installCard;
    if (isRecord(request.installCard)) {
      const check = validateInstallCard(request.installCard);
      if (!check.ok) return deny(INSTALL_ERRORS.INSTALL_CARD_INVALID, { errors: check.errors });
      card = clone(request.installCard);
    }
    if (!isRecord(card)) return deny(INSTALL_ERRORS.INSTALL_CARD_INVALID);
    if (card.version !== department.pluginVersion) return deny(INSTALL_ERRORS.INSTALL_CARD_INVALID);
    if (card.artifactSha256 !== department.artifactSha256) return deny(INSTALL_ERRORS.INSTALL_CARD_INVALID);
    const installNoteId = installNoteIdOf({
      departmentId: department.departmentId,
      departmentVersion: department.departmentVersion,
      artifactSha256: department.artifactSha256,
      structureContract: 1,
    });
    let note = null;
    const provided = isRecord(request.installNote) ? request.installNote : department.installNote;
    if (isRecord(provided)) {
      const check = validateInstallNote(provided);
      if (!check.ok) return deny(INSTALL_ERRORS.INSTALL_NOTE_INVALID, { errors: check.errors });
      note = clone(provided);
    } else if (folder && uid) {
      try {
        note = buildInstallNote({
          ...department,
          folder,
          uid,
          consentId,
        });
      } catch (error) {
        return deny(INSTALL_ERRORS.INSTALL_NOTE_INVALID, { errors: [String(error && error.message ? error.message : error)] });
      }
    }
    if (note) {
      if (!folder || !uid || note.folder !== folder || note.uid !== uid
        || note.installNoteId !== installNoteId
        || note.departmentId !== department.departmentId
        || note.departmentVersion !== department.departmentVersion
        || note.artifactSha256 !== department.artifactSha256
        || note.templateSha256 !== department.templateSha256
        || note.pluginVersion !== department.pluginVersion
        || note.structureContract !== 1
        || (note.consentId !== undefined && note.consentId !== consentId)) {
        return deny(INSTALL_ERRORS.INSTALL_NOTE_INVALID);
      }
    }
    return { ok: true, card, note, installNoteId };
  }

  function resolveIds(request, source, record = null) {
    let folder = request.folder !== undefined
      ? request.folder
      : (record && record.folder !== undefined ? record.folder : undefined);
    let uid = request.uid !== undefined
      ? request.uid
      : (record && record.uid !== undefined ? record.uid : undefined);
    let folderOut;
    let uidOut;
    if (folder !== undefined) {
      const normalized = normalizeFolder(folder);
      if (!normalized.ok) return deny(INSTALL_ERRORS.FOLDER_INVALID);
      folderOut = normalized.folder;
    }
    if (uid !== undefined) {
      const normalized = normalizeUid(uid);
      if (!normalized.ok) return deny(INSTALL_ERRORS.UID_INVALID);
      uidOut = normalized.uid;
    }
    if (sourceRequiresFolderUid(source)) {
      if (folderOut === undefined) return deny(INSTALL_ERRORS.FOLDER_REQUIRED);
      if (uidOut === undefined) return deny(INSTALL_ERRORS.UID_REQUIRED);
    }
    return { ok: true, folder: folderOut, uid: uidOut };
  }

  function planDigestFields(plan) {
    return {
      kind: 'node-install-plan',
      operation: plan.operation,
      workspace: plan.workspace,
      departmentId: plan.departmentId,
      departmentVersion: plan.departmentVersion,
      source: plan.source,
      uid: plan.uid ?? null,
      folder: plan.folder ?? null,
      installNoteId: plan.installNoteId ?? null,
      installCardSha256: plan.installCardSha256 ?? null,
      installNoteSha256: plan.installNoteSha256 ?? null,
      consentId: plan.consentId,
      consentSha256: plan.consentSha256,
      beforeSha256: plan.beforeSha256 ?? null,
      afterSha256: plan.afterSha256 ?? null,
      requestedById: plan.requestedBy.actorId,
      needsPeer: plan.needsPeer === true,
      missingPeers: plan.missingPeers ?? [],
      rollbackChangeId: plan.rollback ? plan.rollback.changeId : null,
    };
  }

  function storePlan(built, actor) {
    const base = {
      kind: 'node-install-plan',
      operation: built.operation,
      requestedBy: { actorId: actor.actorId, kind: actor.kind, resolvedBy: 'host' },
      createdAt: nowIso(),
      workspace: built.workspace,
      departmentId: built.departmentId,
      departmentVersion: built.departmentVersion,
      source: built.source,
      uid: built.uid,
      folder: built.folder,
      installCard: built.installCard ?? null,
      installNote: built.installNote ?? null,
      installNoteId: built.installNoteId ?? null,
      installCardSha256: isRecord(built.installCard) ? sha256Hex(canonicalJson(built.installCard)) : null,
      installNoteSha256: isRecord(built.installNote) ? sha256Hex(canonicalJson(built.installNote)) : null,
      consentId: built.consentId,
      consentSha256: built.consentSha256,
      beforeRecord: built.beforeRecord ?? null,
      beforeSha256: isRecord(built.beforeRecord) ? sha256Hex(canonicalJson(built.beforeRecord)) : null,
      record: built.record ?? null,
      afterSha256: isRecord(built.record) ? sha256Hex(canonicalJson(built.record)) : null,
      needsPeer: built.needsPeer === true,
      missingPeers: built.missingPeers ?? [],
      rollback: built.rollback ?? null,
    };
    const planSha256 = sha256Hex(canonicalJson(planDigestFields(base)));
    const planId = 'ipl-' + planSha256.slice(0, 16);
    const plan = deepFreeze({ ...base, planId, planSha256 });
    plans.set(planId, plan);
    while (plans.size > idempotencyLimit) plans.delete(plans.keys().next().value);
    return plan;
  }

  async function commitRecord(previous, next, meta) {
    if (typeof settings.commitInstalledRecord === 'function') {
      const outcome = await settings.commitInstalledRecord({ previous, next, ...meta });
      if (outcome === false || (isRecord(outcome) && outcome.ok === false)) {
        throw new Error('commit rejected');
      }
      return;
    }
    if (Array.isArray(recordsSource)) {
      if (next === null) {
        const index = previous ? recordsSource.indexOf(previous) : -1;
        if (index < 0) throw new Error('record not found');
        recordsSource.splice(index, 1);
        return;
      }
      if (previous === null) {
        recordsSource.push(next);
        return;
      }
      const index = recordsSource.indexOf(previous);
      if (index < 0) throw new Error('record not found');
      recordsSource[index] = next;
      return;
    }
    throw new Error('no commit path');
  }

  return {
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
    identityRequest,
    matchesIdentity,
    findTargetRecord,
    collisionProblem,
    classProblemOf,
    pickDepartmentEntry,
    resolveDepartment,
    resolveCardAndNote,
    resolveIds,
    planDigestFields,
    storePlan,
    commitRecord,
  };
}
