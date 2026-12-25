/**
 * Изменение установленного узла: host-сервис propose -> approve -> apply/
 * audit/rollback (задание 0774, Structure 1.1.0).
 *
 * Публичные DTO/валидация/exact plan/hashes/audit — в lib/node-change-core.js и
 * реэкспортируются здесь. Сервис разрешает actor через host-resolver, читает
 * host installed records/library/catalog/consents и пишет через атомарный
 * commit hook; FT-поля actor/approval/consent из запроса не доверяются.
 * Нормативная state machine и матрица «кто/что/где/на каком digest/с каким
 * сроком» зафиксированы в docs/tasks/0774/report.md.
 *
 * Порядок apply: все проверки (proposal/approval exact plan, срок/отзыв,
 * consent active+unchanged, actor-разделение, актуальный baseline, валидность
 * after) и расчёт новой записи идут до единственной commit-операции; любое
 * отличие — отказ без записи; retry идемпотентен по idempotencyKey.
 */
import { NODE_CLASSES } from './node-classes.js';
import {
  buildNodeInventory,
  canonicalJson,
  nodeRefFromNode,
  sha256Hex,
} from './node-inventory.js';
import {
  CHANGE_ERRORS,
  CONTROL_RE,
  DEFAULT_APPROVAL_TTL_MS,
  DEFAULT_AUDIT_LIMIT,
  DEFAULT_IDEMPOTENCY_LIMIT,
  HASH_FIELDS,
  MAX_APPROVAL_TTL_MS,
  NODE_CHANGE_SERVICE,
  actorIs,
  afterCheck,
  applyChangesToRef,
  baselineOf,
  buildProposal,
  clockMs,
  clone,
  consentProblem,
  createNodeChangeAuditLog,
  deepFreeze,
  deny,
  hashesOf,
  hostActorOf,
  isRecord,
  nodeRefMatches,
  nonEmpty,
  normalizeChanges,
  planSha256Of,
  positiveInt,
  safeToken,
  sameJson,
  sanitizeNodeChangeAudit,
  targetOfNodeRef,
  validateApprovalArtifact,
  validateNodeRef,
  validateProposalArtifact,
} from './node-change-core.js';
/* ------------------------------------------------------------------ */
/* Host-сервис изменения узла                                         */
/* ------------------------------------------------------------------ */

/**
 * Создать host-сервис изменения узла.
 *
 * options:
 *   now | nowMs                       — часы (строка/ms/Date/функция);
 *   resolveActor({operation,request}) — host-resolver actor; request не доверяется;
 *   installedRecords | getInstalledRecords — host-записи (массив или getter);
 *   commitInstalledRecord({previous,next,...}) — атомарный commit hook (иначе
 *     массив installedRecords обновляется одной заменой элемента);
 *   library/getLibrary, catalog/getCatalog, classes;
 *   consents/getConsents              — host-consent записи;
 *   approvalTtlMs, audit, auditLimit, idempotencyLimit.
 */
export function createNodeChangeService(options = {}) {
  const settings = isRecord(options) ? options : {};
  const classes = isRecord(settings.classes) ? settings.classes : NODE_CLASSES;
  const approvalTtlMs = positiveInt(settings.approvalTtlMs, DEFAULT_APPROVAL_TTL_MS);
  const auditLimit = positiveInt(settings.auditLimit, DEFAULT_AUDIT_LIMIT);
  const idempotencyLimit = positiveInt(settings.idempotencyLimit, DEFAULT_IDEMPOTENCY_LIMIT);
  const auditLog = createNodeChangeAuditLog({ limit: auditLimit });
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

  const proposals = new Map();
  const proposalIdempotency = new Map();
  const approvals = new Map();
  const approvalIdempotency = new Map();
  const applyIdempotency = new Map();
  const rollbackIdempotency = new Map();
  const appliedByProposal = new Map();
  const changes = new Map();
  const versions = new Map();

  function nowMs() {
    return clockMs(settings.now ?? settings.nowMs);
  }

  function nowIso() {
    return new Date(nowMs()).toISOString();
  }

  async function readRecords() {
    try {
      const value = typeof recordsSource === 'function' ? await recordsSource() : recordsSource;
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
    }
  }

  async function readLibrary() {
    try {
      const value = typeof librarySource === 'function' ? await librarySource() : librarySource;
      return value === undefined ? [] : value;
    } catch {
      return [];
    }
  }

  async function readCatalog() {
    try {
      const value = typeof catalogSource === 'function' ? await catalogSource() : catalogSource;
      return value === undefined ? [] : value;
    } catch {
      return [];
    }
  }

  async function readConsents() {
    try {
      const value = typeof consentsSource === 'function' ? await consentsSource() : consentsSource;
      return Array.isArray(value) ? value : [];
    } catch {
      return [];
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
    const clean = sanitizeNodeChangeAudit({
      ...entry,
      at: nonEmpty(entry.at) ? entry.at : nowIso(),
      actorContext: actor || entry.actorContext,
    });
    auditLog.write(clean);
    if (auditSink) {
      try {
        await auditSink(clone(clean));
      } catch {
        /* host sink недоступен: внутренний retention уже записан */
      }
    }
    return clean;
  }

  function remember(map, key, value) {
    map.set(key, value);
    while (map.size > idempotencyLimit) map.delete(map.keys().next().value);
  }

  function findNodeByRef(records, library, catalog, nodeRef) {
    const target = targetOfNodeRef(nodeRef);
    const generatedAt = nowIso();
    const matches = [];
    let notEvaluable = 0;
    for (let index = 0; index < records.length; index += 1) {
      const record = records[index];
      if (!isRecord(record)) continue;
      if (nonEmpty(record.workspace) && record.workspace !== target.workspace) continue;
      let inventory;
      try {
        inventory = buildNodeInventory({
          workspace: target.workspace,
          generatedAt,
          library,
          installedRecords: [record],
          catalog,
          classes,
        });
      } catch {
        continue;
      }
      const node = inventory.nodes.find((row) => row.nodeId === target.nodeId
        && row.departmentId === target.departmentId
        && (!nodeRef.departmentVersion || row.departmentVersion === nodeRef.departmentVersion));
      if (!node) continue;
      if (node.evaluable !== true) {
        notEvaluable += 1;
        continue;
      }
      const ref = nodeRefFromNode(node);
      if (ref) matches.push({ record, index, node, ref });
    }
    if (matches.length > 1) return { ok: false, code: CHANGE_ERRORS.NODE_AMBIGUOUS };
    if (matches.length === 1) return { ok: true, ...matches[0] };
    if (notEvaluable > 0) return { ok: false, code: CHANGE_ERRORS.NODE_NOT_EVALUABLE };
    return { ok: false, code: CHANGE_ERRORS.NODE_NOT_FOUND };
  }

  async function currentState(nodeRef) {
    const records = await readRecords();
    const library = await readLibrary();
    const catalog = await readCatalog();
    const found = findNodeByRef(records, library, catalog, nodeRef);
    return { found, records, library, catalog };
  }

  function requestDigestOf(value) {
    return sha256Hex(canonicalJson(value));
  }

  function validEvidenceRefs(value) {
    if (value === undefined) return [];
    if (!Array.isArray(value) || value.length > 100) return null;
    const out = [];
    const seen = new Set();
    for (const item of value) {
      if (typeof item !== 'string' || item.length === 0 || item.length > 500) return null;
      if (CONTROL_RE.test(item)) return null;
      if (seen.has(item)) continue;
      seen.add(item);
      out.push(item);
    }
    return out;
  }

  async function propose(request) {
    const operation = 'propose';
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor(operation, req);
    if (!actor) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ACTOR_REQUIRED });
      return deny(CHANGE_ERRORS.ACTOR_REQUIRED);
    }
    const key = safeToken(req.idempotencyKey);
    if (!key) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.IDEMPOTENCY_KEY_REQUIRED }, actor);
      return deny(CHANGE_ERRORS.IDEMPOTENCY_KEY_REQUIRED);
    }
    const nodeRef = req.nodeRef;
    const refCheck = validateNodeRef(nodeRef);
    if (!refCheck.ok) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.PROPOSAL_INVALID }, actor);
      return deny(CHANGE_ERRORS.PROPOSAL_INVALID);
    }
    const reason = nonEmpty(req.reason);
    if (!reason || reason.length > 4000) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.PROPOSAL_INVALID }, actor);
      return deny(CHANGE_ERRORS.PROPOSAL_INVALID);
    }
    const evidenceRefs = validEvidenceRefs(req.evidenceRefs);
    if (evidenceRefs === null) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.PROPOSAL_INVALID }, actor);
      return deny(CHANGE_ERRORS.PROPOSAL_INVALID);
    }
    if (isRecord(req.target) && !sameJson(req.target, targetOfNodeRef(nodeRef))) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.PROPOSAL_INVALID }, actor);
      return deny(CHANGE_ERRORS.PROPOSAL_INVALID);
    }
    const normalized = normalizeChanges(req.changes, nodeRef);
    if (!normalized.ok) {
      await emitAudit({ phase: operation, result: 'denied', code: normalized.code }, actor);
      return deny(normalized.code);
    }
    const state = await currentState(nodeRef);
    if (!state.found.ok) {
      await emitAudit({ phase: operation, result: 'denied', code: state.found.code }, actor);
      return deny(state.found.code);
    }
    if (!nodeRefMatches(nodeRef, state.found.ref)) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.NODE_REF_STALE }, actor);
      return deny(CHANGE_ERRORS.NODE_REF_STALE);
    }
    const afterNodeRef = applyChangesToRef(nodeRef, normalized.changes);
    const afterProblem = afterCheck(afterNodeRef, classes, state.catalog);
    if (afterProblem) {
      await emitAudit({ phase: operation, result: 'denied', code: afterProblem }, actor);
      return deny(afterProblem);
    }
    const digest = requestDigestOf({
      actorId: actor.actorId,
      nodeRef,
      changes: normalized.changes,
      reason,
      evidenceRefs,
    });
    const existing = proposalIdempotency.get(key);
    if (existing) {
      if (existing.digest !== digest) {
        await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.IDEMPOTENCY_CONFLICT }, actor);
        return deny(CHANGE_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      const proposal = proposals.get(existing.proposalId);
      if (!proposal) {
        await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.IDEMPOTENCY_CONFLICT }, actor);
        return deny(CHANGE_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      await emitAudit({
        phase: operation, result: 'ok', proposalId: proposal.proposalId,
        nodeRef: proposal.nodeRef, planSha256: proposal.plan.planSha256,
        before: proposal.plan.baseline, after: proposal.plan.after, replayed: true,
      }, actor);
      return { ok: true, proposal, replayed: true };
    }
    const proposal = deepFreeze(buildProposal({
      idempotencyKey: key,
      nodeRef,
      changes: normalized.changes,
      reason,
      evidenceRefs,
      actor,
      createdAt: nowIso(),
      classes,
      catalog: state.catalog,
    }));
    proposals.set(proposal.proposalId, proposal);
    while (proposals.size > idempotencyLimit) proposals.delete(proposals.keys().next().value);
    remember(proposalIdempotency, key, { digest, proposalId: proposal.proposalId });
    await emitAudit({
      phase: operation, result: 'ok', proposalId: proposal.proposalId,
      nodeRef: proposal.nodeRef, planSha256: proposal.plan.planSha256,
      before: proposal.plan.baseline, after: proposal.plan.after, replayed: false,
    }, actor);
    return { ok: true, proposal, replayed: false };
  }

  async function preview(request) {
    const operation = 'preview';
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor(operation, req);
    if (!actor) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ACTOR_REQUIRED });
      return deny(CHANGE_ERRORS.ACTOR_REQUIRED);
    }
    const nodeRef = req.nodeRef;
    if (!validateNodeRef(nodeRef).ok) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.PROPOSAL_INVALID }, actor);
      return deny(CHANGE_ERRORS.PROPOSAL_INVALID);
    }
    const normalized = normalizeChanges(req.changes, nodeRef);
    if (!normalized.ok) {
      await emitAudit({ phase: operation, result: 'denied', code: normalized.code }, actor);
      return deny(normalized.code);
    }
    const state = await currentState(nodeRef);
    if (!state.found.ok) {
      await emitAudit({ phase: operation, result: 'denied', code: state.found.code }, actor);
      return deny(state.found.code);
    }
    if (!nodeRefMatches(nodeRef, state.found.ref)) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.NODE_REF_STALE }, actor);
      return deny(CHANGE_ERRORS.NODE_REF_STALE);
    }
    let afterNodeRef;
    try {
      afterNodeRef = applyChangesToRef(nodeRef, normalized.changes);
    } catch {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.PROPOSAL_INVALID }, actor);
      return deny(CHANGE_ERRORS.PROPOSAL_INVALID);
    }
    const afterProblem = afterCheck(afterNodeRef, classes, state.catalog);
    if (afterProblem) {
      await emitAudit({ phase: operation, result: 'denied', code: afterProblem }, actor);
      return deny(afterProblem);
    }
    const planCore = {
      target: targetOfNodeRef(nodeRef),
      nodeRef,
      configSha256: nodeRef.configSha256,
      baseline: baselineOf(nodeRef),
      actions: normalized.changes.map((change) => ({
        field: change.field, fromSha256: change.fromSha256, toSha256: change.toSha256,
      })),
      after: hashesOf(afterNodeRef),
      afterNodeRef,
    };
    const plan = { ...planCore, planSha256: planSha256Of(planCore) };
    await emitAudit({
      phase: operation, result: 'ok', nodeRef, planSha256: plan.planSha256,
      before: plan.baseline, after: plan.after,
    }, actor);
    return { ok: true, preview: clone(plan), writes: false };
  }

  async function approve(request) {
    const operation = 'approve';
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor(operation, req);
    if (!actor) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ACTOR_REQUIRED });
      return deny(CHANGE_ERRORS.ACTOR_REQUIRED);
    }
    if (!actorIs(actor, ['owner', 'host'])) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ACTOR_FORBIDDEN }, actor);
      return deny(CHANGE_ERRORS.ACTOR_FORBIDDEN);
    }
    const key = safeToken(req.idempotencyKey);
    if (!key) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.IDEMPOTENCY_KEY_REQUIRED }, actor);
      return deny(CHANGE_ERRORS.IDEMPOTENCY_KEY_REQUIRED);
    }
    const proposalId = nonEmpty(req.proposalId);
    const proposal = proposalId ? proposals.get(proposalId) : null;
    if (!proposal) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.PROPOSAL_NOT_FOUND }, actor);
      return deny(CHANGE_ERRORS.PROPOSAL_NOT_FOUND);
    }
    const proposalCheck = validateProposalArtifact(proposal);
    if (!proposalCheck.ok) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.PROPOSAL_INVALID }, actor);
      return deny(CHANGE_ERRORS.PROPOSAL_INVALID);
    }
    if (actor.actorId === proposal.createdBy.actorId) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ACTOR_FORBIDDEN, proposalId }, actor);
      return deny(CHANGE_ERRORS.ACTOR_FORBIDDEN);
    }
    const state = await currentState(proposal.nodeRef);
    if (!state.found.ok) {
      await emitAudit({ phase: operation, result: 'denied', code: state.found.code, proposalId }, actor);
      return deny(state.found.code);
    }
    if (!nodeRefMatches(proposal.nodeRef, state.found.ref)) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.BASELINE_CHANGED, proposalId }, actor);
      return deny(CHANGE_ERRORS.BASELINE_CHANGED);
    }
    const afterProblem = afterCheck(proposal.plan.afterNodeRef, classes, state.catalog);
    if (afterProblem) {
      await emitAudit({ phase: operation, result: 'denied', code: afterProblem, proposalId }, actor);
      return deny(afterProblem);
    }
    const consentId = nonEmpty(req.consentId);
    if (!consentId) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.CONSENT_REQUIRED, proposalId }, actor);
      return deny(CHANGE_ERRORS.CONSENT_REQUIRED);
    }
    const consents = await readConsents();
    const consent = consentProblem(consents, consentId, proposal.nodeRef, nowMs());
    if (!consent.ok) {
      await emitAudit({ phase: operation, result: 'denied', code: consent.code, proposalId }, actor);
      return deny(consent.code);
    }
    const ttlMs = Math.min(positiveInt(req.ttlMs, approvalTtlMs), MAX_APPROVAL_TTL_MS);
    const digest = requestDigestOf({
      actorId: actor.actorId,
      proposalId,
      consentId,
      consentSha256: consent.consentSha256,
      ttlMs,
    });
    const existing = approvalIdempotency.get(key);
    if (existing) {
      if (existing.digest !== digest) {
        await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.IDEMPOTENCY_CONFLICT, proposalId }, actor);
        return deny(CHANGE_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      const approval = approvals.get(existing.approvalId);
      if (!approval) {
        await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.IDEMPOTENCY_CONFLICT }, actor);
        return deny(CHANGE_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      await emitAudit({ phase: operation, result: 'ok', proposalId, approvalId: approval.approvalId, replayed: true }, actor);
      return { ok: true, approval, replayed: true };
    }
    const approvedAt = nowIso();
    const expiresAt = new Date(nowMs() + ttlMs).toISOString();
    const approvedBy = { actorId: actor.actorId, kind: actor.kind, resolvedBy: 'host' };
    if (nonEmpty(actor.sessionId)) approvedBy.sessionId = actor.sessionId;
    const approvalCore = {
      kind: 'node-change-approval',
      idempotencyKey: key,
      proposalId: proposal.proposalId,
      proposalSha256: proposal.proposalSha256,
      planSha256: proposal.plan.planSha256,
      target: proposal.target,
      nodeRef: proposal.nodeRef,
      configSha256: proposal.nodeRef.configSha256,
      baseline: proposal.plan.baseline,
      consentId: consent.consentId,
      consentSha256: consent.consentSha256,
      approvedBy,
      approvedAt,
      expiresAt,
      status: 'approved',
    };
    const approvalId = 'apr-' + sha256Hex(canonicalJson(approvalCore)).slice(0, 16);
    const approval = deepFreeze({ ...approvalCore, approvalId });
    approvals.set(approvalId, approval);
    while (approvals.size > idempotencyLimit) approvals.delete(approvals.keys().next().value);
    remember(approvalIdempotency, key, { digest, approvalId });
    await emitAudit({
      phase: operation, result: 'ok', proposalId, approvalId, consentId: consent.consentId,
      nodeRef: proposal.nodeRef, planSha256: proposal.plan.planSha256, replayed: false,
    }, actor);
    return { ok: true, approval, replayed: false };
  }

  function approvalInvalidReason(approval, proposal) {
    if (!validateApprovalArtifact(approval).ok) return { code: CHANGE_ERRORS.APPROVAL_INVALID };
    if (approval.status === 'revoked') return { code: CHANGE_ERRORS.APPROVAL_REVOKED };
    if (Date.parse(approval.expiresAt) <= nowMs()) return { code: CHANGE_ERRORS.APPROVAL_EXPIRED };
    if (approval.proposalId !== proposal.proposalId) return { code: CHANGE_ERRORS.APPROVAL_STALE };
    if (approval.proposalSha256 !== proposal.proposalSha256) return { code: CHANGE_ERRORS.APPROVAL_STALE };
    if (approval.planSha256 !== proposal.plan.planSha256) return { code: CHANGE_ERRORS.APPROVAL_STALE };
    if (!sameJson(approval.nodeRef, proposal.nodeRef)) return { code: CHANGE_ERRORS.APPROVAL_STALE };
    if (!sameJson(approval.target, proposal.target)) return { code: CHANGE_ERRORS.APPROVAL_STALE };
    if (approval.configSha256 !== proposal.nodeRef.configSha256) return { code: CHANGE_ERRORS.APPROVAL_STALE };
    if (!sameJson(approval.baseline, proposal.plan.baseline)) return { code: CHANGE_ERRORS.APPROVAL_STALE };
    if (approval.configSha256 !== proposal.plan.configSha256) return { code: CHANGE_ERRORS.APPROVAL_STALE };
    return null;
  }

  function patchOverrides(record, nodeRef, changes, updatedAt) {
    const next = clone(record);
    const overrides = isRecord(next.overrides) ? next.overrides : {};
    const patch = {};
    for (const change of changes) {
      const field = change.field;
      if (field === 'prompt') patch.prompt = change.to;
      else if (HASH_FIELDS.has(field)) patch[field] = change.toSha256;
      else patch[field] = change.to;
    }
    if (Array.isArray(overrides.nodes)) {
      const row = overrides.nodes.find((item) => isRecord(item)
        && (String(item.id ?? '') === nodeRef.nodeId || String(item.nodeId ?? '') === nodeRef.nodeId));
      if (row) Object.assign(row, patch);
      else overrides.nodes.push({ id: nodeRef.nodeId, ...patch });
    } else {
      const nodes = isRecord(overrides.nodes) ? overrides.nodes : {};
      const existing = isRecord(nodes[nodeRef.nodeId]) ? nodes[nodeRef.nodeId] : {};
      nodes[nodeRef.nodeId] = { ...existing, ...patch };
      overrides.nodes = nodes;
    }
    next.overrides = overrides;
    next.updatedAt = updatedAt;
    return next;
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
      const index = recordsSource.indexOf(previous);
      if (index < 0) throw new Error('record not found');
      recordsSource[index] = next;
      return;
    }
    throw new Error('no commit path');
  }

  /* TOCTOU: непосредственно перед commit ещё раз читаем host-источники
     (approval/consent/current state) и сверяем с immutable plan/approval;
     конкурентная мутация в окне после первичных проверок даёт отказ без записи. */
  async function recheckBeforeCommit(proposal, approval, previousRecord) {
    const currentApproval = approvals.get(approval.approvalId);
    if (!currentApproval) return CHANGE_ERRORS.APPROVAL_INVALID;
    const invalid = approvalInvalidReason(currentApproval, proposal);
    if (invalid) return invalid.code;
    const consents = await readConsents();
    const consent = consentProblem(consents, currentApproval.consentId, proposal.nodeRef, nowMs());
    if (!consent.ok) return consent.code;
    if (consent.consentSha256 !== currentApproval.consentSha256) return CHANGE_ERRORS.CONSENT_MISMATCH;
    const current = await currentState(proposal.nodeRef);
    if (!current.found.ok) return current.found.code;
    if (!nodeRefMatches(proposal.nodeRef, current.found.ref)) return CHANGE_ERRORS.BASELINE_CHANGED;
    if (!sameJson(current.found.record, previousRecord)) return CHANGE_ERRORS.BASELINE_CHANGED;
    return null;
  }

  async function apply(request) {
    const operation = 'apply';
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor(operation, req);
    if (!actor) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ACTOR_REQUIRED });
      return deny(CHANGE_ERRORS.ACTOR_REQUIRED);
    }
    if (!actorIs(actor, ['structure', 'host'])) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ACTOR_FORBIDDEN }, actor);
      return deny(CHANGE_ERRORS.ACTOR_FORBIDDEN);
    }
    const key = safeToken(req.idempotencyKey);
    if (!key) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.IDEMPOTENCY_KEY_REQUIRED }, actor);
      return deny(CHANGE_ERRORS.IDEMPOTENCY_KEY_REQUIRED);
    }
    const proposalId = nonEmpty(req.proposalId);
    const approvalId = nonEmpty(req.approvalId);
    if (!proposalId) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.PROPOSAL_NOT_FOUND }, actor);
      return deny(CHANGE_ERRORS.PROPOSAL_NOT_FOUND);
    }
    if (!approvalId) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.APPROVAL_REQUIRED, proposalId }, actor);
      return deny(CHANGE_ERRORS.APPROVAL_REQUIRED);
    }
    const digest = requestDigestOf({ actorId: actor.actorId, proposalId, approvalId });
    const replay = applyIdempotency.get(key);
    if (replay) {
      if (replay.digest !== digest) {
        await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.IDEMPOTENCY_CONFLICT, proposalId, approvalId }, actor);
        return deny(CHANGE_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      const result = { ...clone(replay.result), idempotent: true, replayed: true };
      await emitAudit({
        ...auditFactsFromResult(replay.result), phase: operation, result: 'ok',
        proposalId, approvalId, replayed: true,
      }, actor);
      return result;
    }
    const already = appliedByProposal.get(proposalId);
    if (already) {
      await emitAudit({
        phase: operation, result: 'denied', code: CHANGE_ERRORS.ALREADY_APPLIED,
        proposalId, approvalId, changeId: already,
      }, actor);
      return deny(CHANGE_ERRORS.ALREADY_APPLIED, { changeId: already });
    }
    const proposal = proposals.get(proposalId);
    if (!proposal) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.PROPOSAL_NOT_FOUND, approvalId }, actor);
      return deny(CHANGE_ERRORS.PROPOSAL_NOT_FOUND);
    }
    if (!validateProposalArtifact(proposal).ok) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.PROPOSAL_INVALID, proposalId, approvalId }, actor);
      return deny(CHANGE_ERRORS.PROPOSAL_INVALID);
    }
    const approval = approvals.get(approvalId);
    if (!approval) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.APPROVAL_INVALID, proposalId, approvalId }, actor);
      return deny(CHANGE_ERRORS.APPROVAL_INVALID);
    }
    const invalid = approvalInvalidReason(approval, proposal);
    if (invalid) {
      await emitAudit({ phase: operation, result: 'denied', code: invalid.code, proposalId, approvalId }, actor);
      return deny(invalid.code);
    }
    if (actor.actorId === proposal.createdBy.actorId
      || actor.actorId === approval.approvedBy.actorId) {
      await emitAudit({
        phase: operation, result: 'denied', code: CHANGE_ERRORS.ACTOR_FORBIDDEN, proposalId, approvalId,
      }, actor);
      return deny(CHANGE_ERRORS.ACTOR_FORBIDDEN);
    }
    const consents = await readConsents();
    const consent = consentProblem(consents, approval.consentId, proposal.nodeRef, nowMs());
    if (!consent.ok) {
      await emitAudit({ phase: operation, result: 'denied', code: consent.code, proposalId, approvalId, consentId: approval.consentId }, actor);
      return deny(consent.code);
    }
    if (consent.consentSha256 !== approval.consentSha256) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.CONSENT_MISMATCH, proposalId, approvalId, consentId: approval.consentId }, actor);
      return deny(CHANGE_ERRORS.CONSENT_MISMATCH);
    }
    const state = await currentState(proposal.nodeRef);
    if (!state.found.ok) {
      await emitAudit({ phase: operation, result: 'denied', code: state.found.code, proposalId, approvalId }, actor);
      return deny(state.found.code);
    }
    if (!nodeRefMatches(proposal.nodeRef, state.found.ref)) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.BASELINE_CHANGED, proposalId, approvalId }, actor);
      return deny(CHANGE_ERRORS.BASELINE_CHANGED);
    }
    const afterProblem = afterCheck(proposal.plan.afterNodeRef, classes, state.catalog);
    if (afterProblem) {
      await emitAudit({ phase: operation, result: 'denied', code: afterProblem, proposalId, approvalId }, actor);
      return deny(afterProblem);
    }
    const updatedAt = nowIso();
    const nextRecord = patchOverrides(state.found.record, proposal.nodeRef, proposal.changes, updatedAt);
    let verified;
    try {
      const inventory = buildNodeInventory({
        workspace: proposal.target.workspace,
        generatedAt: updatedAt,
        library: state.library,
        installedRecords: [nextRecord],
        catalog: state.catalog,
        classes,
      });
      const node = inventory.nodes.find((row) => row.nodeId === proposal.target.nodeId
        && row.departmentId === proposal.target.departmentId
        && row.departmentVersion === proposal.nodeRef.departmentVersion);
      verified = node && node.evaluable === true ? nodeRefFromNode(node) : null;
    } catch {
      verified = null;
    }
    if (!verified || !nodeRefMatches(proposal.plan.afterNodeRef, verified)) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.APPLY_FAILED, proposalId, approvalId }, actor);
      return deny(CHANGE_ERRORS.APPLY_FAILED);
    }
    const recheckCode = await recheckBeforeCommit(proposal, approval, state.found.record);
    if (recheckCode) {
      await emitAudit({ phase: operation, result: 'denied', code: recheckCode, proposalId, approvalId }, actor);
      return deny(recheckCode);
    }
    const versionKey = [proposal.target.workspace, proposal.target.departmentId, proposal.target.nodeId].join('\u0000');
    const version = (versions.get(versionKey) || 0) + 1;
    const changeId = 'chg-' + sha256Hex(canonicalJson({ proposalId, approvalId, key })).slice(0, 16);
    try {
      await commitRecord(state.found.record, nextRecord, {
        changeId, proposalId, approvalId, version, recordIndex: state.found.index,
      });
    } catch {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.APPLY_FAILED, proposalId, approvalId }, actor);
      return deny(CHANGE_ERRORS.APPLY_FAILED);
    }
    versions.set(versionKey, version);
    const change = {
      changeId,
      proposalId,
      approvalId,
      consentId: approval.consentId,
      proposalSha256: proposal.proposalSha256,
      planSha256: proposal.plan.planSha256,
      nodeRef: proposal.nodeRef,
      before: proposal.plan.baseline,
      after: proposal.plan.after,
      version,
      record: clone(nextRecord),
      previousRecord: clone(state.found.record),
      appliedAt: updatedAt,
      status: 'applied',
      proposerActorId: proposal.createdBy.actorId,
      approverActorId: approval.approvedBy.actorId,
    };
    changes.set(changeId, change);
    appliedByProposal.set(proposalId, changeId);
    const result = {
      ok: true,
      applied: true,
      idempotent: false,
      replayed: false,
      changeId,
      proposalId,
      approvalId,
      consentId: approval.consentId,
      nodeRef: proposal.nodeRef,
      before: proposal.plan.baseline,
      after: proposal.plan.after,
      version,
      record: nextRecord,
    };
    const digestKey = { digest, result: clone(result) };
    remember(applyIdempotency, key, digestKey);
    await emitAudit({
      ...auditFactsFromResult(result), phase: operation, result: 'ok', replayed: false,
    }, actor);
    return result;
  }

  function auditFactsFromResult(result) {
    const source = isRecord(result) ? result : {};
    const out = {
      proposalId: source.proposalId,
      approvalId: source.approvalId,
      consentId: source.consentId,
      changeId: source.changeId,
      nodeRef: source.nodeRef,
      before: source.before,
      after: source.after,
      version: source.version,
    };
    return out;
  }

  async function rollback(request) {
    const operation = 'rollback';
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor(operation, req);
    if (!actor) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ACTOR_REQUIRED });
      return deny(CHANGE_ERRORS.ACTOR_REQUIRED);
    }
    if (!actorIs(actor, ['structure', 'host'])) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ACTOR_FORBIDDEN }, actor);
      return deny(CHANGE_ERRORS.ACTOR_FORBIDDEN);
    }
    const key = safeToken(req.idempotencyKey);
    if (!key) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.IDEMPOTENCY_KEY_REQUIRED }, actor);
      return deny(CHANGE_ERRORS.IDEMPOTENCY_KEY_REQUIRED);
    }
    const changeId = nonEmpty(req.changeId);
    if (!changeId) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.CHANGE_NOT_FOUND }, actor);
      return deny(CHANGE_ERRORS.CHANGE_NOT_FOUND);
    }
    const digest = requestDigestOf({ actorId: actor.actorId, changeId });
    const replay = rollbackIdempotency.get(key);
    if (replay) {
      if (replay.digest !== digest) {
        await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.IDEMPOTENCY_CONFLICT, changeId }, actor);
        return deny(CHANGE_ERRORS.IDEMPOTENCY_CONFLICT);
      }
      const result = { ...clone(replay.result), idempotent: true, replayed: true };
      await emitAudit({ phase: operation, result: 'ok', changeId, replayed: true, ...auditFactsFromResult(replay.result) }, actor);
      return result;
    }
    const change = changes.get(changeId);
    if (!change) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.CHANGE_NOT_FOUND }, actor);
      return deny(CHANGE_ERRORS.CHANGE_NOT_FOUND);
    }
    if (change.status !== 'applied') {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ROLLBACK_CONFLICT, changeId }, actor);
      return deny(CHANGE_ERRORS.ROLLBACK_CONFLICT);
    }
    if (actor.actorId === change.proposerActorId || actor.actorId === change.approverActorId) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ACTOR_FORBIDDEN, changeId }, actor);
      return deny(CHANGE_ERRORS.ACTOR_FORBIDDEN);
    }
    const records = await readRecords();
    let index = -1;
    for (let i = 0; i < records.length; i += 1) {
      if (sameJson(records[i], change.record)) {
        index = i;
        break;
      }
    }
    if (index < 0) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ROLLBACK_CONFLICT, changeId }, actor);
      return deny(CHANGE_ERRORS.ROLLBACK_CONFLICT);
    }
    try {
      await commitRecord(records[index], clone(change.previousRecord), {
        changeId, rollback: true, reason: safeToken(req.reason, 500),
      });
    } catch {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ROLLBACK_CONFLICT, changeId }, actor);
      return deny(CHANGE_ERRORS.ROLLBACK_CONFLICT);
    }
    change.status = 'rolled-back';
    change.rolledBackAt = nowIso();
    const result = {
      ok: true,
      rolledBack: true,
      idempotent: false,
      replayed: false,
      changeId,
      proposalId: change.proposalId,
      nodeRef: change.nodeRef,
      version: change.version,
      record: clone(change.previousRecord),
    };
    remember(rollbackIdempotency, key, { digest, result: clone(result) });
    await emitAudit({
      phase: operation, result: 'ok', changeId, nodeRef: change.nodeRef,
      before: change.after, after: change.before, version: change.version,
    }, actor);
    return result;
  }

  async function revokeApproval(request) {
    const operation = 'revoke';
    const req = isRecord(request) ? request : {};
    const actor = await resolveActor(operation, req);
    if (!actor) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ACTOR_REQUIRED });
      return deny(CHANGE_ERRORS.ACTOR_REQUIRED);
    }
    if (!actorIs(actor, ['owner', 'host'])) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.ACTOR_FORBIDDEN }, actor);
      return deny(CHANGE_ERRORS.ACTOR_FORBIDDEN);
    }
    const approvalId = nonEmpty(req.approvalId);
    const approval = approvalId ? approvals.get(approvalId) : null;
    if (!approval) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.APPROVAL_INVALID }, actor);
      return deny(CHANGE_ERRORS.APPROVAL_INVALID);
    }
    if (approval.status === 'revoked') {
      await emitAudit({ phase: operation, result: 'ok', approvalId, replayed: true }, actor);
      return { ok: true, approval, revoked: true, replayed: true };
    }
    if (appliedByProposal.has(approval.proposalId)) {
      await emitAudit({ phase: operation, result: 'denied', code: CHANGE_ERRORS.APPROVAL_USED, approvalId }, actor);
      return deny(CHANGE_ERRORS.APPROVAL_USED);
    }
    const revokeCore = {
      ...approval,
      status: 'revoked',
      revokedAt: nowIso(),
      revokedBy: { actorId: actor.actorId, kind: actor.kind, resolvedBy: 'host' },
    };
    const revokeReason = safeToken(req.reason, 500);
    if (revokeReason) revokeCore.revokeReason = revokeReason;
    const revoked = deepFreeze(revokeCore);
    approvals.set(approvalId, revoked);
    await emitAudit({
      phase: operation, result: 'ok', approvalId, proposalId: approval.proposalId, replayed: false,
    }, actor);
    return { ok: true, approval: revoked, revoked: true, replayed: false };
  }

  return {
    name: NODE_CHANGE_SERVICE,
    version: 'v1',
    methods: ['preview', 'propose', 'submit', 'approve', 'apply', 'rollback', 'revokeApproval', 'audit'],

    propose,
    submit: propose,
    preview,
    approve,
    apply,
    rollback,
    revokeApproval,

    getProposal(proposalId) {
      return proposals.get(nonEmpty(proposalId)) || null;
    },
    getApproval(approvalId) {
      return approvals.get(nonEmpty(approvalId)) || null;
    },
    auditEntries() {
      return auditLog.entries();
    },
    audit: {
      entries: () => auditLog.entries(),
      length: () => auditLog.length(),
      write: (entry) => auditLog.write(entry),
    },
    changes() {
      return [...changes.values()].map((change) => clone(change));
    },
  };
}

export {
  CHANGE_FIELDS,
  CHANGE_ERRORS,
  DEFAULT_APPROVAL_TTL_MS,
  NODE_CHANGE_SERVICE,
  createNodeChangeAuditLog,
  fieldValueSha256,
  planSha256Of,
  proposalSha256Of,
  sanitizeNodeChangeAudit,
  targetOfNodeRef,
  validateApprovalArtifact,
  validateNodeRef,
  validateProposalArtifact,
} from './node-change-core.js';
