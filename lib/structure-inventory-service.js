/**
 * Cordis-сервис `structure.inventory.v1` (задания 0772/0773).
 *
 * Сервис — host-обёртка над pure-модулем `lib/node-inventory.js`.
 * Методы контракта: `listTargets`, `inventoryNodes`, `snapshotNode`,
 * `getNodeEvaluationContext`. Вход только host-resolved: target/actorContext/
 * consentId разрешает хост, а не FT-плагин. С 0773 реальный consent-gate
 * (`lib/node-consent.js`) встроен по умолчанию: без активного consent на
 * конкретный target данные не читаются и не отдаются.
 *
 * Порядок вызова: (1) authorize (consent/actor/targets/scope) до чтения
 * источника; (2) чтение host-источника и сборка inventory; (3) host-лимиты
 * объёма/частоты per actor/target/provider; (4) безопасный host audit.
 * Ошибки (включая отказ лимита) не содержат prompt/raw/credentials и чужих
 * путей; при отказе данные не возвращаются частично.
 */
import { NODE_CLASSES } from './node-classes.js';
import { buildNodeInventory, nodeRefFromNode, nodePromptOf } from './node-inventory.js';
import {
  createInventoryAuditLog,
  createInventoryAuthorizer,
  normalizeTarget,
  sanitizeInventoryAudit,
} from './node-consent.js';

export const STRUCTURE_INVENTORY_SERVICE = 'structure.inventory.v1';
export const INVENTORY_METHODS = Object.freeze([
  'listTargets', 'inventoryNodes', 'snapshotNode', 'getNodeEvaluationContext',
]);
export const CONSENT_REQUIRED = 'consent-required';
const DEFAULT_AUDIT_LIMIT = 500;
const DEFAULT_IDEMPOTENCY_TTL_MS = 60000;
const DEFAULT_IDEMPOTENCY_LIMIT = 200;
/* 0795: безопасный workspace для честного пустого локального снимка. */
const LOCAL_EMPTY_WORKSPACE = 'local';

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonEmpty(value) {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function positiveInt(value, fallback) {
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

/** Канонический fail-closed отказ до проверки consent/actorContext. */
export function denyConsent() {
  return { ok: false, code: CONSENT_REQUIRED, error: CONSENT_REQUIRED };
}

function denialOf(decision) {
  if (!isRecord(decision)) return denyConsent();
  const code = nonEmpty(decision.code) || nonEmpty(decision.error) || CONSENT_REQUIRED;
  const out = { ok: false, code, error: code };
  if (Number.isFinite(decision.retryAfterMs) && decision.retryAfterMs >= 0) {
    out.retryAfterMs = Math.ceil(decision.retryAfterMs);
  }
  if (Number.isFinite(decision.retryAfter) && decision.retryAfter >= 0) {
    out.retryAfter = Math.ceil(decision.retryAfter);
  }
  return out;
}

/** Read-only host-источник: runtime.inventorySource/getInventorySource. */
export function hostInventorySource(runtime) {
  if (!runtime) return {};
  try {
    if (typeof runtime.getInventorySource === 'function') {
      const value = runtime.getInventorySource();
      return isRecord(value) ? value : {};
    }
    if (isRecord(runtime.inventorySource)) return runtime.inventorySource;
  } catch {
    /* недоступный источник — пустой снимок, а не чужой путь */
  }
  return {};
}

function firstDefined(...values) {
  for (const value of values) {
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

/** Host-источники consent/actorContext/limits/audit; request сюда не входит. */
function hostAuthority(settings, runtime, config) {
  const limitsSource = firstDefined(
    settings.limits,
    runtime && runtime.getInventoryLimits,
    runtime && runtime.inventoryLimits,
    isRecord(config) ? config.inventoryLimits : undefined,
  );
  let limits = limitsSource;
  if (typeof limitsSource === 'function') {
    try {
      limits = limitsSource();
    } catch {
      limits = undefined;
    }
  }
  const auditSource = firstDefined(
    settings.audit,
    runtime && runtime.recordInventoryAudit,
    runtime && runtime.auditInventory,
    runtime && runtime.inventoryAudit,
  );
  return {
    consents: firstDefined(
      settings.getConsents,
      settings.consents,
      settings.consentStore,
      runtime && runtime.getInventoryConsents,
      runtime && runtime.getConsents,
      runtime && runtime.inventoryConsents,
      runtime && runtime.consents,
      isRecord(config) ? config.inventoryConsents : undefined,
    ),
    actorContext: firstDefined(
      settings.resolveActorContext,
      settings.actorContext,
      runtime && runtime.getInventoryActorContext,
      runtime && runtime.getActorContext,
      runtime && runtime.inventoryActorContext,
      isRecord(config) ? config.inventoryActorContext : undefined,
    ),
    limits,
    audit: typeof auditSource === 'function'
      ? auditSource
      : (isRecord(auditSource) && typeof auditSource.write === 'function'
        ? (entry) => auditSource.write(entry)
        : null),
    consentBinding: firstDefined(
      settings.getConsentBinding,
      settings.consentBinding,
      runtime && runtime.getInventoryConsentBinding,
      runtime && runtime.inventoryConsentBinding,
      isRecord(config) ? config.inventoryConsentBinding : undefined,
    ),
    /* 0793: host-local allowlist для standing consent targetSet=host-local. */
    hostTargets: firstDefined(
      settings.getHostTargets,
      settings.hostTargets,
      settings.localTargets,
      runtime && runtime.getInventoryLocalTargets,
      runtime && runtime.inventoryLocalTargets,
      runtime && runtime.getInventoryPanelTarget,
      runtime && runtime.inventoryPanelTarget,
      isRecord(config) ? config.inventoryLocalTargets : undefined,
      isRecord(config) ? config.inventoryPanelTarget : undefined,
    ),
    /* 0793: host-target локального Inventory (никогда из request). */
    localTarget: firstDefined(
      settings.localTarget,
      settings.inventoryPanelTarget,
      runtime && runtime.getInventoryPanelTarget,
      runtime && runtime.inventoryPanelTarget,
      isRecord(config) ? config.inventoryPanelTarget : undefined,
    ),
    idempotencyTtlMs: positiveInt(firstDefined(settings.idempotencyTtlMs, runtime && runtime.inventoryIdempotencyTtlMs),
      DEFAULT_IDEMPOTENCY_TTL_MS),
    idempotencyLimit: positiveInt(firstDefined(settings.idempotencyLimit, runtime && runtime.inventoryIdempotencyLimit),
      DEFAULT_IDEMPOTENCY_LIMIT),
    auditLimit: positiveInt(firstDefined(settings.auditLimit, runtime && runtime.inventoryAuditLimit),
      DEFAULT_AUDIT_LIMIT),
  };
}

/** Каталог провайдеров/моделей хоста; источник может задать его явно. */
async function catalogOf(runtime, source) {
  if (source.catalog !== undefined) return source.catalog;
  if (source.providers !== undefined) return source.providers;
  let llm = null;
  try {
    llm = runtime && typeof runtime.getLlm === 'function' ? runtime.getLlm() : null;
  } catch {
    return [];
  }
  if (!llm || typeof llm.listProviders !== 'function') return [];
  let rows;
  try {
    rows = await llm.listProviders();
  } catch {
    return [];
  }
  if (!Array.isArray(rows)) return [];
  const providers = [];
  for (const row of rows) {
    const id = typeof row === 'string'
      ? nonEmpty(row)
      : (isRecord(row) ? (nonEmpty(row.id) || nonEmpty(row.name)) : null);
    if (!id) continue;
    let models = [];
    if (typeof llm.listModels === 'function') {
      try {
        const list = await llm.listModels(id);
        if (Array.isArray(list)) {
          models = list
            .map((model) => (typeof model === 'string'
              ? model
              : (isRecord(model) ? (nonEmpty(model.id) || nonEmpty(model.model) || nonEmpty(model.name)) : null)))
            .filter(Boolean);
        }
      } catch {
        models = [];
      }
    }
    providers.push({ id, models });
  }
  return providers;
}

function targetOf(request) {
  const value = isRecord(request) ? request : {};
  return isRecord(value.target) ? value.target : value;
}

function findNode(inventory, request) {
  const target = targetOf(request);
  const workspace = nonEmpty(target.workspace) || nonEmpty(request && request.workspace);
  const departmentId = nonEmpty(target.departmentId) || nonEmpty(request && request.departmentId);
  const nodeId = nonEmpty(target.nodeId) || nonEmpty(request && request.nodeId) || nonEmpty(request && request.node);
  if (!nodeId) return null;
  return inventory.nodes.find((node) => (workspace ? node.workspace === workspace : true)
    && (departmentId ? node.departmentId === departmentId : true)
    && node.nodeId === nodeId) || null;
}

function targetsOf(inventory) {
  const targets = [];
  const seen = new Set();
  for (const node of inventory.nodes) {
    const key = node.workspace + '\u0000' + node.departmentId + '\u0000' + node.nodeId;
    if (seen.has(key)) continue;
    seen.add(key);
    targets.push({ workspace: node.workspace, departmentId: node.departmentId, nodeId: node.nodeId });
  }
  return targets;
}

/** Target запроса; для legacy authorize без host-гранта — из request. */
function targetFor(grant, request) {
  if (isRecord(grant) && isRecord(grant.target)) {
    const parsed = normalizeTarget(grant.target);
    if (parsed.ok) return parsed.target;
  }
  const parsed = normalizeTarget(targetOf(request));
  return parsed.ok ? parsed.target : null;
}

/** Фильтр выдачи по target: вне allowlist ничего не раскрываем. */
function filterInventory(inventory, target) {
  if (!target || !nonEmpty(target.workspace)) return inventory;
  const nodes = inventory.nodes.filter((node) => node.workspace === target.workspace
    && (target.departmentId === undefined || node.departmentId === target.departmentId)
    && (target.nodeId === undefined || node.nodeId === target.nodeId));
  const departments = new Set(nodes.map((node) => node.departmentId));
  if (target.departmentId !== undefined) departments.add(target.departmentId);
  const libraryEntries = inventory.libraryEntries.filter((entry) => departments.has(entry.departmentId)
    && (target.departmentId === undefined || entry.departmentId === target.departmentId)
    && (target.nodeId === undefined || entry.nodeId === target.nodeId));
  return { ...inventory, nodes, libraryEntries };
}

function grantScope(grant) {
  if (isRecord(grant) && isRecord(grant.scope)) return grant.scope;
  if (isRecord(grant) && isRecord(grant.consent) && isRecord(grant.consent.scope)) return grant.consent.scope;
  return null;
}

function auditFacts(operation, answer) {
  if (!isRecord(answer) || answer.ok !== true) return {};
  if (operation === 'snapshotNode' && isRecord(answer.node)) {
    return {
      nodeRef: nodeRefFromNode(answer.node),
      configSha256: answer.node.configSha256,
      nodeCount: 1,
      promptLength: Number.isInteger(answer.promptLength) ? answer.promptLength : undefined,
    };
  }
  if (operation === 'getNodeEvaluationContext' && isRecord(answer.context)) {
    const ref = answer.context.nodeRef;
    return {
      nodeRef: ref,
      configSha256: isRecord(ref) ? ref.configSha256 : undefined,
      nodeCount: 1,
    };
  }
  if (operation === 'inventoryNodes' && isRecord(answer.inventory)) {
    return { nodeCount: Array.isArray(answer.inventory.nodes) ? answer.inventory.nodes.length : 0 };
  }
  if (operation === 'listTargets' && Array.isArray(answer.targets)) {
    return { nodeCount: answer.targets.length };
  }
  return {};
}

/**
 * Создать сервис. `authorize` — host-side проверка; по умолчанию реальный
 * consent-gate 0773. `readSource` читает только host-состояние после успешной
 * проверки. Ни один метод не принимает actor-поля/consentId FT как доверенные.
 */
export function createInventoryService(options = {}) {
  const settings = isRecord(options) ? options : {};
  const runtime = settings.runtime;
  const readSource = typeof settings.readSource === 'function' ? settings.readSource : () => hostInventorySource(runtime);
  const now = typeof settings.now === 'function' ? settings.now : () => new Date();
  const classes = isRecord(settings.classes) ? settings.classes : NODE_CLASSES;
  const host = hostAuthority(settings, runtime, settings.config);
  const authorize = typeof settings.authorize === 'function' ? settings.authorize : createInventoryAuthorizer({
    now,
    getConsents: host.consents,
    ...(host.hostTargets !== undefined ? { getHostTargets: host.hostTargets } : {}),
    resolveActorContext: host.actorContext,
    consentBinding: host.consentBinding,
    limits: host.limits,
    rate: settings.rate,
    rateLimiter: settings.rateLimiter,
  });
  const auditSink = host.audit;
  const idempotencyTtlMs = host.idempotencyTtlMs;
  const idempotencyLimit = host.idempotencyLimit;
  const internalAudit = createInventoryAuditLog({ limit: host.auditLimit });
  const idempotencyCache = new Map();

  function nowMs() {
    try {
      const value = now();
      if (value instanceof Date) return value.getTime();
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      if (typeof value === 'string' && Number.isFinite(Date.parse(value))) return Date.parse(value);
    } catch {
      /* fallback */
    }
    return Date.now();
  }

  function nowIso() {
    try {
      return new Date(nowMs()).toISOString();
    } catch {
      return new Date().toISOString();
    }
  }

  async function emitAudit(entry) {
    const clean = sanitizeInventoryAudit({ ...entry, at: entry.at || nowIso() });
    internalAudit.write(clean);
    if (auditSink) {
      try {
        await auditSink(clean);
      } catch {
        /* host audit sink недоступен: внутренний retention уже записан */
      }
    }
    return clean;
  }

  async function guard(operation, request) {
    let decision;
    try {
      decision = await authorize({ operation, request: isRecord(request) ? request : {} });
    } catch {
      decision = denyConsent();
    }
    if (isRecord(decision) && decision.ok === true) return { grant: decision };
    return { denied: denialOf(decision), meta: isRecord(decision) ? decision : {} };
  }

  async function admitGrant(grant, context) {
    if (!isRecord(grant) || typeof grant.admit !== 'function') return null;
    let decision;
    try {
      decision = await grant.admit(context);
    } catch {
      decision = { ok: false, code: 'inventory-limit-exceeded' };
    }
    if (isRecord(decision) && decision.ok === true) return null;
    return denialOf(decision);
  }

  async function inventoryFromSource(source, request) {
    const base = isRecord(source) ? source : {};
    const target = targetOf(request);
    const workspace = nonEmpty(base.workspace)
      || nonEmpty(target.workspace)
      || nonEmpty(request && request.workspace);
    const generatedAt = nonEmpty(base.generatedAt) || nowIso();
    const catalog = await catalogOf(runtime, base);
    return {
      source: base,
      inventory: buildNodeInventory({
        ...base,
        workspace,
        generatedAt,
        catalog,
        classes,
      }),
    };
  }

  async function inventoryFor(request) {
    const source = await readSource({ request });
    return inventoryFromSource(source, request);
  }

  /**
   * 0795: workspace локального snapshot или null, если его неоткуда взять.
   * Порядок повторяет buildNodeInventory: host-target/источник, затем
   * единственный workspace установленных записей. Пути/чужие каталоги
   * сюда не попадают — только уже прочитанное host-состояние.
   */
  function localWorkspaceOf(base, target) {
    const explicit = nonEmpty(base.workspace) || nonEmpty(target && target.workspace);
    if (explicit) return explicit;
    const installed = Array.isArray(base.installedRecords)
      ? base.installedRecords
      : (Array.isArray(base.installed) ? base.installed : []);
    const workspaces = [...new Set(installed
      .filter(isRecord)
      .map((record) => nonEmpty(record.workspace))
      .filter(Boolean))];
    return workspaces.length === 1 ? workspaces[0] : null;
  }

  /** Host-target локального Inventory: только host/runtime/config, не request. */
  async function resolveLocalTarget() {
    let raw = host.localTarget;
    if (typeof raw === 'function') {
      try {
        raw = await raw();
      } catch {
        return { ok: false, code: 'target-not-allowed' };
      }
    }
    if (raw === undefined || raw === null) return { ok: true, target: null };
    const parsed = normalizeTarget(raw);
    return parsed.ok
      ? { ok: true, target: parsed.target }
      : { ok: false, code: 'target-not-allowed' };
  }

  function idempotencyKeyOf(grant, request) {
    const req = isRecord(request) ? request : {};
    const value = nonEmpty(grant && grant.idempotencyKey) || nonEmpty(req.idempotencyKey);
    return value ? value.slice(0, 256) : '';
  }

  function idempotencyCacheKey(grant, operation, target, key, includePrompt) {
    const actor = isRecord(grant.actorContext) ? grant.actorContext : {};
    return JSON.stringify([
      nonEmpty(actor.sessionId), nonEmpty(actor.nodeId), nonEmpty(grant.consentId),
      operation, target ? [target.workspace, target.departmentId ?? '', target.nodeId ?? ''] : [],
      key, includePrompt === true,
    ]);
  }

  function cacheRead(cacheKey) {
    const row = idempotencyCache.get(cacheKey);
    if (!row) return null;
    if (row.until !== null && row.until <= nowMs()) {
      idempotencyCache.delete(cacheKey);
      return null;
    }
    return JSON.parse(JSON.stringify(row.answer));
  }

  function cacheWrite(cacheKey, answer, grant) {
    if (idempotencyTtlMs <= 0) return;
    let until = nowMs() + idempotencyTtlMs;
    if (isRecord(grant.consent) && typeof grant.consent.expiresAt === 'string') {
      const expires = Date.parse(grant.consent.expiresAt);
      if (Number.isFinite(expires)) until = Math.min(until, expires);
    }
    if (until <= nowMs()) return;
    idempotencyCache.set(cacheKey, { answer: JSON.parse(JSON.stringify(answer)), until });
    while (idempotencyCache.size > idempotencyLimit) {
      idempotencyCache.delete(idempotencyCache.keys().next().value);
    }
  }

  async function run(operation, request, handler) {
    const ready = await guard(operation, request);
    const req = isRecord(request) ? request : {};
    const reqTarget = targetOf(req);
    if (ready.denied) {
      await emitAudit({
        actorContext: ready.meta.actorContext,
        consentId: ready.meta.consentId,
        target: ready.meta.target || reqTarget,
        operation,
        result: 'denied',
        code: ready.denied.code,
      });
      return ready.denied;
    }
    const grant = ready.grant;
    const target = targetFor(grant, request);
    const key = idempotencyKeyOf(grant, request);
    const includePrompt = isRecord(request) && request.includePrompt === true;
    const cacheKey = key ? idempotencyCacheKey(grant, operation, target, key, includePrompt) : '';
    if (cacheKey) {
      const cached = cacheRead(cacheKey);
      if (cached) {
        await emitAudit({
          actorContext: grant.actorContext,
          consentId: grant.consentId,
          target: grant.target || target,
          operation,
          result: 'ok',
          code: null,
          replayed: true,
          ...auditFacts(operation, cached),
        });
        return cached;
      }
    }
    try {
      const outcome = await handler(grant, request, { target });
      const answer = isRecord(outcome) && isRecord(outcome.answer)
        ? outcome.answer
        : { ok: false, code: 'inventory-unavailable', error: 'inventory-unavailable' };
      const facts = isRecord(outcome) && isRecord(outcome.audit) ? outcome.audit : auditFacts(operation, answer);
      if (answer.ok === true) {
        if (cacheKey) cacheWrite(cacheKey, answer, grant);
        await emitAudit({
          actorContext: grant.actorContext,
          consentId: grant.consentId,
          target: grant.target || target,
          operation,
          result: 'ok',
          code: null,
          ...facts,
        });
      } else {
        await emitAudit({
          actorContext: grant.actorContext,
          consentId: grant.consentId,
          target: grant.target || target,
          operation,
          result: 'denied',
          code: nonEmpty(answer.code) || 'inventory-unavailable',
          ...facts,
        });
      }
      return answer;
    } catch {
      const failed = { ok: false, code: 'inventory-unavailable', error: 'inventory-unavailable' };
      await emitAudit({
        actorContext: grant.actorContext,
        consentId: grant.consentId,
        target: grant.target || target,
        operation,
        result: 'denied',
        code: 'inventory-unavailable',
      });
      return failed;
    }
  }

  /**
   * 0793 (D1): локальный Structure Inventory — host-only, без FT-consent.
   * Не входит в контрактные methods; request (включая target/actor/consent)
   * не является authority. Читает только host-target и локальный snapshot.
   */
  async function inventoryNodesLocal() {
    const resolved = await resolveLocalTarget();
    if (!resolved.ok) {
      await emitAudit({
        operation: 'inventoryNodesLocal',
        result: 'denied',
        code: resolved.code,
      });
      return { ok: false, code: resolved.code, error: resolved.code };
    }
    const target = resolved.target;
    try {
      const source = await readSource({ request: {} });
      const base = isRecord(source) ? source : {};
      const workspace = localWorkspaceOf(base, target);
      let loaded;
      if (workspace) {
        loaded = await inventoryFromSource(source, target ? { workspace: target.workspace } : {});
      } else {
        /*
         * 0795 (D1): host-source отсутствует или не содержит workspace —
         * честный пустой снимок без FT-consent и без чтения файлов.
         */
        loaded = {
          source: base,
          inventory: {
            generatedAt: nonEmpty(base.generatedAt) || nowIso(),
            workspace: LOCAL_EMPTY_WORKSPACE,
            nodes: [],
            libraryEntries: [],
          },
        };
      }
      const filtered = filterInventory(loaded.inventory, target);
      await emitAudit({
        operation: 'inventoryNodesLocal',
        ...(target ? { target } : {}),
        result: 'ok',
        nodeCount: filtered.nodes.length,
      });
      return { ok: true, inventory: filtered };
    } catch {
      await emitAudit({
        operation: 'inventoryNodesLocal',
        ...(target ? { target } : {}),
        result: 'denied',
        code: 'inventory-unavailable',
      });
      return { ok: false, code: 'inventory-unavailable', error: 'inventory-unavailable' };
    }
  }

  const service = {
    name: STRUCTURE_INVENTORY_SERVICE,
    version: 'v1',
    methods: [...INVENTORY_METHODS],

    async listTargets(request) {
      return run('listTargets', request, async (grant) => {
        const loaded = await inventoryFor(request);
        const target = targetFor(grant, request);
        const filtered = filterInventory(loaded.inventory, target);
        const targets = targetsOf(filtered);
        const denied = await admitGrant(grant, {
          operation: 'listTargets', target, inventory: filtered, targets,
        });
        if (denied) return { answer: denied };
        return { answer: { ok: true, targets }, audit: { nodeCount: targets.length } };
      });
    },

    async inventoryNodes(request) {
      return run('inventoryNodes', request, async (grant) => {
        const loaded = await inventoryFor(request);
        const target = targetFor(grant, request);
        const filtered = filterInventory(loaded.inventory, target);
        const denied = await admitGrant(grant, {
          operation: 'inventoryNodes', target, inventory: filtered,
        });
        if (denied) return { answer: denied, audit: { nodeCount: filtered.nodes.length } };
        return { answer: { ok: true, inventory: filtered }, audit: { nodeCount: filtered.nodes.length } };
      });
    },

    async snapshotNode(request) {
      return run('snapshotNode', request, async (grant) => {
        const loaded = await inventoryFor(request);
        const target = targetFor(grant, request);
        const filtered = filterInventory(loaded.inventory, target);
        const node = findNode(filtered, request);
        if (!node) return { answer: { ok: false, code: 'node-not-found', error: 'node-not-found' } };
        const includePrompt = isRecord(request) && request.includePrompt === true;
        if (includePrompt && !(isRecord(grantScope(grant)) && grantScope(grant).nodePrompts === true)) {
          return { answer: { ok: false, code: 'prompt-consent-required', error: 'prompt-consent-required' } };
        }
        let prompt = null;
        if (includePrompt) {
          prompt = nodePromptOf(loaded.source, node);
          if (!prompt) return { answer: { ok: false, code: 'node-not-evaluable', error: 'node-not-evaluable' } };
        }
        const denied = await admitGrant(grant, {
          operation: 'snapshotNode', target, inventory: filtered, node,
          promptLength: prompt ? prompt.length : undefined,
        });
        if (denied) return { answer: denied, audit: { nodeCount: 1 } };
        const answer = { ok: true, node };
        if (includePrompt) {
          answer.prompt = prompt;
          answer.promptLength = prompt.length;
        }
        const facts = auditFacts('snapshotNode', answer);
        if (includePrompt) facts.promptLength = prompt.length;
        return { answer, audit: facts };
      });
    },

    async getNodeEvaluationContext(request) {
      return run('getNodeEvaluationContext', request, async (grant) => {
        const loaded = await inventoryFor(request);
        const target = targetFor(grant, request);
        const filtered = filterInventory(loaded.inventory, target);
        const node = findNode(filtered, request);
        if (!node) return { answer: { ok: false, code: 'node-not-found', error: 'node-not-found' } };
        if (node.evaluable !== true) {
          return { answer: { ok: false, code: 'node-not-evaluable', error: 'node-not-evaluable' } };
        }
        const denied = await admitGrant(grant, {
          operation: 'getNodeEvaluationContext', target, inventory: filtered, node,
        });
        if (denied) return { answer: denied, audit: { nodeCount: 1 } };
        const context = {
          workspace: node.workspace,
          departmentId: node.departmentId,
          departmentVersion: node.departmentVersion,
          nodeId: node.nodeId,
          classIdDeclared: node.classIdDeclared,
          classIdDerived: node.classIdDerived,
          classIdMismatch: node.classIdMismatch,
          evaluable: node.evaluable,
          skipReason: node.skipReason,
          modelStatus: node.modelStatus,
          nodeRef: nodeRefFromNode(node),
        };
        const answer = { ok: true, context };
        return {
          answer,
          audit: {
            nodeRef: context.nodeRef,
            configSha256: node.configSha256,
            nodeCount: 1,
          },
        };
      });
    },
  };
  /*
   * Host-only метод не перечисляется FT-поверхности: Object.keys/methods
   * остаются прежними, вызов доступен host/панели явно.
   */
  Object.defineProperty(service, 'inventoryNodesLocal', {
    value: inventoryNodesLocal,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return service;
}

/**
 * Зарегистрировать сервис в Cordis. По умолчанию подключается реальный
 * consent/actorContext enforcement 0773; host-источники consent/actor/limits/
 * audit берутся из runtime/options, но не из FT-запроса.
 */
export function registerInventoryService(ctx, runtime, config = {}, options = {}) {
  if (!ctx || typeof ctx.provide !== 'function') return null;
  const settings = isRecord(options) ? options : {};
  const service = createInventoryService({
    runtime,
    config,
    authorize: typeof settings.authorize === 'function' ? settings.authorize : undefined,
    readSource: typeof settings.readSource === 'function'
      ? settings.readSource
      : () => hostInventorySource(runtime),
    now: settings.now,
    classes: settings.classes,
    getConsents: settings.getConsents,
    consents: settings.consents,
    consentStore: settings.consentStore,
    resolveActorContext: settings.resolveActorContext,
    actorContext: settings.actorContext,
    consentBinding: settings.consentBinding,
    getConsentBinding: settings.getConsentBinding,
    limits: settings.limits,
    rate: settings.rate,
    rateLimiter: settings.rateLimiter,
    audit: settings.audit,
    auditLimit: settings.auditLimit,
    idempotencyTtlMs: settings.idempotencyTtlMs,
    idempotencyLimit: settings.idempotencyLimit,
  });
  try {
    const dispose = ctx.provide(STRUCTURE_INVENTORY_SERVICE, service);
    /*
     * 0775: панель Structure читает снимок в существующем ответе /api/graph.
     * Сервис доступен хост-половине через runtime, а не браузеру напрямую.
     */
    try {
      if (runtime && typeof runtime === 'object') runtime.inventoryService = service;
    } catch {
      /* runtime может быть заморожен в чужой сборке — сервис уже зарегистрирован */
    }
    return { service, dispose };
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    try {
      if (ctx.logger && typeof ctx.logger.warn === 'function') {
        ctx.logger.warn('structure.inventory.v1 was not registered: ' + message);
      } else {
        console.warn('[dsh-project-graph] structure.inventory.v1 was not registered: ' + message);
      }
    } catch {
      /* сервис не обязан ронять apply */
    }
    return null;
  }
}
