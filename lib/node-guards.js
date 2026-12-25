/**
 * Host enforcement ролей/guards (задание 0778, Structure 1.1.0).
 *
 * Pure/host-модуль: проверяет department guard-policy и принимает решения
 * write/shell/capability/editStructure/workspaceRequirements только по
 * host-resolved actorContext и host-authority. Поля FT-запроса (actorContext,
 * resolvedBy, capabilities, role, authority) не доверяются: enforcer получает
 * actorContext от host-resolver, а capability/role — от host-источника.
 *
 * Инварианты:
 * - обязательны guards с `curator`/`writeSkills`/`writeGate`/`shellGate`,
 *   read-only пресеты, `scope.editStructure:false`, корректные
 *   `roles.analysis` для `analysis` и `workspaceRequirements` без autoCreate;
 * - писать/писать shell может только curator с host-capability `writeSkills`;
 *   не-куратор и read-only/analyst/adviser получают структурированный отказ;
 * - adviser по матрице классов не получает write/accept; класс — потолок;
 * - запись в чужой workspace, абсолютные/traversal-пути и structure/**
 *   отклоняются; ошибки не содержат путей, команд, prompt/raw/credentials;
 * - audit — whitelist, retention и копии на чтении.
 *
 * Модуль не пишет ФС/сеть; host-состояние приходит через getters/options.
 */
import { NODE_CLASSES, NODE_CAPABILITIES, nodeClassOf } from './node-classes.js';
import { isSafeWorkspaceId, safeActorContext, validateActorContext } from './node-consent.js';
import { validateWorkspaceRequirements, workspaceNeedsPeer } from './node-install-artifacts.js';

const CONTROL_RE = /[\u0000-\u001f\u007f]/u;
const SLUG_RE = /^[a-z][a-z0-9-]*$/u;
const SHA_RE = /^[a-f0-9]{64}$/u;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;
const GUARD_KEYS = new Set([
  'guardId', 'protectedPaths', 'writers', 'capabilities', 'requiredCapability',
  'writeGate', 'shellGate', 'nonWriterPreset', 'shellNonWriterPreset',
]);
const ROLE_ANALYSIS_KEYS = new Set(['readOnly', 'writeTools', 'shellWrite', 'agentPreset']);
const WRITE_SHELL_ACTIONS = Object.freeze(['write']);
const AUDIT_LIMIT = 500;

/** Канонические коды отказа guards/roles (без значений полей). */
export const GUARD_ERRORS = Object.freeze({
  ACTOR_REQUIRED: 'actor-required',
  ACTOR_INVALID: 'actor-invalid',
  ACTOR_FORBIDDEN: 'actor-forbidden',
  WORKSPACE_INVALID: 'workspace-invalid',
  FOREIGN_WORKSPACE: 'foreign-workspace-forbidden',
  PATH_INVALID: 'path-invalid',
  GUARD_INVALID: 'guard-invalid',
  WRITE_FORBIDDEN: 'write-forbidden',
  SHELL_WRITE_FORBIDDEN: 'shell-write-forbidden',
  CAPABILITY_REQUIRED: 'capability-required',
  CAPABILITY_FORBIDDEN: 'capability-forbidden',
  CAPABILITY_UNKNOWN: 'capability-unknown',
  CLASS_UNKNOWN: 'class-unknown',
  READ_ONLY_ROLE: 'read-only-role',
  EDIT_STRUCTURE_FORBIDDEN: 'edit-structure-forbidden',
  NEEDS_PEER: 'needs-peer',
});

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonEmpty(value) {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function slugOf(value) {
  return typeof value === 'string' && SLUG_RE.test(value) ? value : null;
}

function isTime(value) {
  return typeof value === 'string' && TIME_RE.test(value) && Number.isFinite(Date.parse(value));
}

function deny(code) {
  return { ok: false, code, error: code };
}

function allow(extra = {}) {
  return { ok: true, ...extra };
}

/* ------------------------------------------------------------------ */
/* Нормализация путей и glob-паттернов protectedPaths                  */
/* ------------------------------------------------------------------ */

/**
 * Нормализовать относительный POSIX-путь внутри своего воркспейса.
 * Абсолютные пути, drive, `~`, `..`, обратный слэш и control запрещены.
 */
export function normalizeGuardPath(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length > 512) return null;
  if (CONTROL_RE.test(value)) return null;
  if (value.includes('\\') || value.startsWith('/') || value.startsWith('~') || /^[A-Za-z]:/u.test(value)) {
    return null;
  }
  const parts = [];
  for (const part of value.split('/')) {
    if (part === '' || part === '.') continue;
    if (part === '..' || part.length > 255) return null;
    parts.push(part);
  }
  if (parts.length === 0) return null;
  const normalized = parts.join('/');
  return normalized.length > 512 ? null : normalized;
}

function globToRegExp(pattern) {
  let out = '^';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*') {
      if (pattern[index + 1] === '*') {
        out += '.*';
        index += 1;
      } else {
        out += '[^/]*';
      }
    } else if (char === '?') {
      out += '[^/]';
    } else {
      out += char.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&');
    }
  }
  return new RegExp(out + '$', 'u');
}

function pathMatchesPattern(relative, pattern) {
  if (typeof pattern !== 'string' || pattern.length === 0) return false;
  if (pattern === relative) return true;
  if (pattern.endsWith('/**')) {
    const prefix = pattern.slice(0, -3);
    return relative === prefix || relative.startsWith(prefix + '/');
  }
  return globToRegExp(pattern).test(relative);
}

/** Путь защищён guards-паттернами (skills/** и т.п.). */
export function isProtectedPath(relativePath, protectedPaths) {
  const pathValue = normalizeGuardPath(relativePath);
  if (!pathValue) return false;
  const patterns = Array.isArray(protectedPaths) ? protectedPaths : [];
  return patterns.some((pattern) => pathMatchesPattern(pathValue, pattern));
}

/* ------------------------------------------------------------------ */
/* Валидация department guard-policy                                   */
/* ------------------------------------------------------------------ */

function validateGuard(guard, errors) {
  if (!isRecord(guard)) {
    errors.push('guard');
    return;
  }
  for (const key of Object.keys(guard)) {
    if (!GUARD_KEYS.has(key)) errors.push('guard.unexpected');
  }
  if (guard.guardId !== undefined && !slugOf(guard.guardId)) errors.push('guard.guardId');
  if (!Array.isArray(guard.protectedPaths) || guard.protectedPaths.length === 0) {
    errors.push('guard.protectedPaths');
  } else {
    const seen = new Set();
    for (const item of guard.protectedPaths) {
      if (typeof item !== 'string' || item.length === 0 || CONTROL_RE.test(item)) errors.push('guard.protectedPaths');
      else if (seen.has(item)) errors.push('guard.protectedPaths.duplicate');
      seen.add(item);
    }
  }
  if (!Array.isArray(guard.writers) || guard.writers.length === 0
    || new Set(guard.writers).size !== guard.writers.length
    || guard.writers.some((item) => item !== 'curator')) {
    errors.push('guard.writers');
  }
  if (!Array.isArray(guard.capabilities) || guard.capabilities.length === 0
    || new Set(guard.capabilities).size !== guard.capabilities.length
    || guard.capabilities.some((item) => item !== 'writeSkills')) {
    errors.push('guard.capabilities');
  }
  if (guard.requiredCapability !== 'writeSkills') errors.push('guard.requiredCapability');
  if (guard.writeGate !== true) errors.push('guard.writeGate');
  if (guard.shellGate !== true) errors.push('guard.shellGate');
  if (guard.nonWriterPreset !== 'readOnly') errors.push('guard.nonWriterPreset');
  if (guard.shellNonWriterPreset !== 'readOnly') errors.push('guard.shellNonWriterPreset');
}

function validateAnalysisRole(role, errors) {
  if (!isRecord(role)) {
    errors.push('roles.analysis');
    return;
  }
  for (const key of Object.keys(role)) {
    if (!ROLE_ANALYSIS_KEYS.has(key)) errors.push('roles.analysis.unexpected');
  }
  if (role.readOnly !== true) errors.push('roles.analysis.readOnly');
  if (role.writeTools !== false) errors.push('roles.analysis.writeTools');
  if (role.shellWrite !== false) errors.push('roles.analysis.shellWrite');
  if (!nonEmpty(role.agentPreset)) errors.push('roles.analysis.agentPreset');
}

function validateTemplateNodes(template, errors) {
  if (!isRecord(template) || !Array.isArray(template.nodes) || template.nodes.length === 0) {
    errors.push('template.nodes');
    return;
  }
  for (const node of template.nodes) {
    if (!isRecord(node)) {
      errors.push('template.node');
      continue;
    }
    const classId = slugOf(node.classId);
    if (!classId || !Object.hasOwn(NODE_CLASSES, classId)) {
      errors.push('template.node.classId');
      continue;
    }
    const mapping = nodeClassOf({
      role: typeof node.role === 'string' ? node.role : '',
      type: classId,
      kind: classId,
    });
    if (!mapping.ok) errors.push('template.node.class');
    else if (mapping.classId !== classId) errors.push('template.node.class-mismatch');
    const capabilities = NODE_CLASSES[classId].capabilities;
    if (classId === 'adviser'
      && (capabilities.writeProductCode || capabilities.writeTests || capabilities.accept)) {
      errors.push('template.node.adviser-capability');
    }
  }
}

/**
 * Проверить department на обязательные guard/role/scope/requirements
 * инварианты 0778. Ошибки — только имена полей/кодов, без значений.
 */
export function validateDepartmentGuardPolicy(department) {
  const errors = [];
  if (!isRecord(department)) return { ok: false, errors: ['department'] };
  if (!isRecord(department.scope) || department.scope.editStructure !== false) {
    errors.push('scope.editStructure');
  }
  if (!Array.isArray(department.guards) || department.guards.length === 0) {
    errors.push('guards');
  } else {
    for (const guard of department.guards) validateGuard(guard, errors);
  }
  const capabilities = Array.isArray(department.capabilities) ? department.capabilities : [];
  const roles = isRecord(department.roles) ? department.roles : {};
  if (capabilities.includes('analysis') && !isRecord(roles.analysis)) {
    errors.push('roles.analysis');
  } else if (roles.analysis !== undefined) {
    validateAnalysisRole(roles.analysis, errors);
  }
  for (const key of Object.keys(roles)) {
    if (key !== 'analysis') errors.push('roles.unexpected');
  }
  const requirements = validateWorkspaceRequirements(department.workspaceRequirements);
  if (!requirements.ok) errors.push(...requirements.errors);
  validateTemplateNodes(department.template, errors);
  if (department.actorContext !== undefined) {
    const actor = validateActorContext(department.actorContext);
    if (!actor.ok) errors.push('actorContext');
  }
  if (department.notice !== undefined) {
    if (!isRecord(department.notice)) errors.push('notice');
    else {
      if (!(typeof department.notice.installNoteId === 'string' && SHA_RE.test(department.notice.installNoteId))) {
        errors.push('notice.installNoteId');
      }
      if (department.notice.singleNotification !== true) errors.push('notice.singleNotification');
      for (const key of Object.keys(department.notice)) {
        if (!['installNoteId', 'singleNotification'].includes(key)) errors.push('notice.unexpected');
      }
    }
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

/* ------------------------------------------------------------------ */
/* Authority/host actorContext                                         */
/* ------------------------------------------------------------------ */

/** Убрать из request поля authority/actor, которые нельзя отдавать резолверу. */
export function sanitizeActorRequest(request) {
  const source = isRecord(request) ? request : {};
  const out = { ...source };
  for (const key of [
    'actorContext', 'actor', 'resolvedBy', 'actorId', 'sessionId', 'runId',
    'nodeId', 'classId', 'department', 'scope', 'capabilities', 'authority', 'role',
  ]) {
    delete out[key];
  }
  return out;
}

/**
 * Разрешить actorContext только host-резолвером.
 * request.actorContext/resolvedBy и прочие identity-поля запроса игнорируются;
 * резолвер получает только безопасные поля запроса.
 */
export async function resolveHostActorContext({ resolve, request, operation } = {}) {
  let raw = null;
  try {
    if (typeof resolve === 'function') {
      raw = await resolve({
        ...(operation ? { operation } : {}),
        request: sanitizeActorRequest(request),
      });
    }
  } catch {
    raw = null;
  }
  if (!isRecord(raw)) return deny(GUARD_ERRORS.ACTOR_REQUIRED);
  const check = validateActorContext(raw);
  if (!check.ok) return deny(GUARD_ERRORS.ACTOR_INVALID);
  return allow({ actorContext: check.value });
}

/** Host-authority актора: role/capabilities/readOnly. Не из FT-запроса. */
export function resolveActorAuthority(actorContext, department, hostAuthority) {
  const provided = isRecord(hostAuthority) ? hostAuthority : {};
  let role = slugOf(provided.role);
  if (!role && isRecord(department) && isRecord(department.template)
    && Array.isArray(department.template.nodes)) {
    const node = department.template.nodes.find((item) => isRecord(item)
      && (item.id === actorContext.nodeId || item.id === actorContext.nodeId));
    if (node && slugOf(node.role)) role = node.role;
  }
  if (!role) role = slugOf(actorContext.classId);
  const classCapabilities = isRecord(NODE_CLASSES[actorContext.classId])
    ? NODE_CLASSES[actorContext.classId].capabilities
    : null;
  const capabilities = new Set();
  if (classCapabilities) {
    for (const capability of NODE_CAPABILITIES) {
      if (classCapabilities[capability] === true) capabilities.add(capability);
    }
  }
  if (Array.isArray(provided.capabilities)) {
    for (const capability of provided.capabilities) {
      if (typeof capability === 'string' && capability.length > 0) capabilities.add(capability);
    }
  }
  const readOnly = provided.readOnly === true
    || actorContext.classId === 'analyst'
    || actorContext.classId === 'adviser'
    || role === 'analyst'
    || role === 'adviser';
  return { role, capabilities, readOnly, classId: actorContext.classId, classCapabilities };
}

function authorityAllowsWrite(authority, department) {
  if (!authority || authority.readOnly) return { ok: false, code: GUARD_ERRORS.READ_ONLY_ROLE };
  if (authority.classId === 'adviser' || authority.classId === 'analyst') {
    return { ok: false, code: GUARD_ERRORS.READ_ONLY_ROLE };
  }
  const guardList = Array.isArray(department.guards) ? department.guards : [];
  const writers = new Set();
  const requiredCapabilities = new Set();
  for (const guard of guardList) {
    if (!isRecord(guard)) continue;
    if (Array.isArray(guard.writers)) for (const writer of guard.writers) writers.add(writer);
    if (guard.requiredCapability) requiredCapabilities.add(guard.requiredCapability);
    if (Array.isArray(guard.capabilities)) {
      for (const capability of guard.capabilities) requiredCapabilities.add(capability);
    }
  }
  if (!writers.has(authority.role)) return { ok: false, code: GUARD_ERRORS.WRITE_FORBIDDEN };
  for (const capability of requiredCapabilities) {
    if (!authority.capabilities.has(capability)) {
      return { ok: false, code: GUARD_ERRORS.CAPABILITY_REQUIRED };
    }
  }
  return { ok: true };
}

function baseChecks(department, workspace, actorContext) {
  const actorCheck = validateActorContext(actorContext);
  if (!actorCheck.ok) {
    const code = isRecord(actorContext) ? GUARD_ERRORS.ACTOR_INVALID : GUARD_ERRORS.ACTOR_REQUIRED;
    return { ok: false, code };
  }
  const policy = validateDepartmentGuardPolicy(department);
  if (!policy.ok) return { ok: false, code: GUARD_ERRORS.GUARD_INVALID };
  if (!isSafeWorkspaceId(workspace)) return { ok: false, code: GUARD_ERRORS.WORKSPACE_INVALID };
  return { ok: true, actorContext: actorCheck.value };
}

/* ------------------------------------------------------------------ */
/* Write / shell / capability / structure decisions                     */
/* ------------------------------------------------------------------ */

/** Решение write-запроса: только curator с writeSkills в своём workspace. */
export function evaluateWriteRequest({
  department, workspace, actorContext, authority, targetPath, targetWorkspace, editStructure,
} = {}) {
  const base = baseChecks(department, workspace, actorContext);
  if (!base.ok) return deny(base.code);
  if (editStructure === true) return deny(GUARD_ERRORS.EDIT_STRUCTURE_FORBIDDEN);
  if (targetWorkspace !== undefined && targetWorkspace !== workspace) {
    return deny(GUARD_ERRORS.FOREIGN_WORKSPACE);
  }
  const relative = normalizeGuardPath(targetPath);
  if (!relative) return deny(GUARD_ERRORS.PATH_INVALID);
  if (relative === 'structure' || relative.startsWith('structure/')) {
    return deny(GUARD_ERRORS.EDIT_STRUCTURE_FORBIDDEN);
  }
  const auth = resolveActorAuthority(base.actorContext, department, authority);
  const write = authorityAllowsWrite(auth, department);
  if (!write.ok) return deny(write.code);
  const protectedHit = isProtectedPath(relative, department.guards.flatMap((guard) => guard.protectedPaths));
  return allow({ action: 'write', protected: protectedHit, role: auth.role });
}

/** Классификация shell-команды: read/write/unknown (host-side, без запуска). */
export function classifyShellCommand(command) {
  if (typeof command !== 'string' || command.trim().length === 0 || CONTROL_RE.test(command)) {
    return 'invalid';
  }
  const cmd = command.trim();
  const writePatterns = [
    /(^|[^<])>>?(?!&)/u,
    /\btee\b/u,
    /(^|[;&|]\s*)(rm|mv|cp|mkdir|rmdir|touch|chmod|chown|ln|dd|truncate|install|patch)\b/u,
    /\bsed\s+-i\b/u,
    /\bperl\s+-i\b/u,
    /\bfind\b[^\n]*\s-(delete|exec)\b/u,
    /\bgit\s+(commit|push|add|apply|checkout|switch|reset|clean|merge|rebase|tag|stash)\b/u,
    /\b(npm|pnpm|yarn)\s+(install|add|remove|publish|update)\b/u,
    /\b(curl|wget)\b[^\n]*(\s-o\s|\s-O\b|--output\b)/u,
  ];
  for (const pattern of writePatterns) {
    if (pattern.test(cmd)) return 'write';
  }
  const readPatterns = [
    /(^|[;&|]\s*)(pwd|ls|cat|head|tail|grep|rg|find|wc|sort|uniq|diff|stat|file)\b/u,
    /(^|[;&|]\s*)echo\b/u,
    /(^|[;&|]\s*)printf\b/u,
    /\bgit\s+(status|diff|log|show|rev-parse)\b/u,
    /\bnode\s+(--version|-v)\b/u,
  ];
  for (const pattern of readPatterns) {
    if (pattern.test(cmd)) return 'read';
  }
  return 'unknown';
}

/** Решение shell-запроса: read-only разрешён не-писателю, запись — только curator. */
export function evaluateShellRequest({
  department, workspace, actorContext, authority, command, targetWorkspace,
} = {}) {
  const base = baseChecks(department, workspace, actorContext);
  if (!base.ok) return deny(base.code);
  if (targetWorkspace !== undefined && targetWorkspace !== workspace) {
    return deny(GUARD_ERRORS.FOREIGN_WORKSPACE);
  }
  const kind = classifyShellCommand(command);
  if (kind === 'invalid') return deny(GUARD_ERRORS.PATH_INVALID);
  const auth = resolveActorAuthority(base.actorContext, department, authority);
  if (kind === 'read') {
    if (auth.readOnly) return allow({ action: 'shell-read', role: auth.role });
    return allow({ action: 'shell-read', role: auth.role });
  }
  const write = authorityAllowsWrite(auth, department);
  if (!write.ok) {
    if (write.code === GUARD_ERRORS.CAPABILITY_REQUIRED) return deny(write.code);
    return deny(GUARD_ERRORS.SHELL_WRITE_FORBIDDEN);
  }
  if (typeof command === 'string' && /(^|[\s'"/])structure(\/|\b)/u.test(command)) {
    return deny(GUARD_ERRORS.EDIT_STRUCTURE_FORBIDDEN);
  }
  return allow({ action: kind === 'write' ? 'shell-write' : 'shell-write', role: auth.role });
}

/** Решение по capability: матрица класса — потолок; adviser без write/accept. */
export function evaluateCapabilityRequest({
  department, workspace, actorContext, authority, capability,
} = {}) {
  const base = baseChecks(department, workspace, actorContext);
  if (!base.ok) return deny(base.code);
  if (typeof capability !== 'string' || capability.length === 0) {
    return deny(GUARD_ERRORS.CAPABILITY_UNKNOWN);
  }
  const auth = resolveActorAuthority(base.actorContext, department, authority);
  if (capability === 'writeSkills') {
    if (auth.classId === 'adviser' || auth.classId === 'analyst' || auth.readOnly) {
      return deny(GUARD_ERRORS.CAPABILITY_FORBIDDEN);
    }
    if (auth.role !== 'curator') return deny(GUARD_ERRORS.CAPABILITY_FORBIDDEN);
    if (!auth.capabilities.has('writeSkills')) return deny(GUARD_ERRORS.CAPABILITY_REQUIRED);
    return allow({ capability });
  }
  if (!NODE_CAPABILITIES.includes(capability)) return deny(GUARD_ERRORS.CAPABILITY_UNKNOWN);
  if (!isRecord(NODE_CLASSES[auth.classId])) return deny(GUARD_ERRORS.CLASS_UNKNOWN);
  const classCapabilities = NODE_CLASSES[auth.classId].capabilities;
  if (classCapabilities[capability] !== true) return deny(GUARD_ERRORS.CAPABILITY_FORBIDDEN);
  if (isRecord(authority) && Array.isArray(authority.capabilities)
    && !authority.capabilities.includes(capability)) {
    return deny(GUARD_ERRORS.CAPABILITY_REQUIRED);
  }
  return allow({ capability });
}

/** Department-узел не редактирует структуру (scope.editStructure=false). */
export function evaluateEditStructureRequest({ department, workspace, actorContext } = {}) {
  const base = baseChecks(department, workspace, actorContext);
  if (!base.ok) return deny(base.code);
  return deny(GUARD_ERRORS.EDIT_STRUCTURE_FORBIDDEN);
}

/** WorkspaceRequirements/needs-peer: host не создаёт peer молча. */
export function evaluateWorkspaceRequirements({ department, peers } = {}) {
  const policy = validateDepartmentGuardPolicy(department);
  if (!policy.ok) return deny(GUARD_ERRORS.GUARD_INVALID);
  const result = workspaceNeedsPeer(department.workspaceRequirements, peers);
  if (result.needsPeer) {
    return {
      ok: false,
      code: GUARD_ERRORS.NEEDS_PEER,
      error: GUARD_ERRORS.NEEDS_PEER,
      needsPeer: true,
      missing: result.missing,
      autoCreate: false,
    };
  }
  return { ok: true, needsPeer: false, missing: [], autoCreate: false };
}

/* ------------------------------------------------------------------ */
/* Audit: redaction, retention, access                                  */
/* ------------------------------------------------------------------ */

/** Whitelist-санитизация audit guards: без путей/команд/prompt/credentials. */
export function sanitizeGuardAudit(entry) {
  const source = isRecord(entry) ? entry : {};
  const out = {};
  if (isTime(source.at)) out.at = source.at;
  for (const key of ['operation', 'code', 'capability', 'role']) {
    if (typeof source[key] === 'string' && source[key].length > 0 && source[key].length <= 64
      && !CONTROL_RE.test(source[key])) out[key] = source[key];
  }
  if (source.result === 'ok' || source.result === 'denied') out.result = source.result;
  const actor = safeActorContext(source.actorContext);
  if (actor) out.actorContext = actor;
  if (isSafeWorkspaceId(source.workspace)) out.workspace = source.workspace;
  if (typeof source.protected === 'boolean') out.protected = source.protected;
  if (typeof source.replayed === 'boolean') out.replayed = source.replayed;
  if (typeof source.role === 'string' && !out.role) out.role = source.role;
  return out;
}

/** Poison-proof host audit log guards с ограниченной retention. */
export function createGuardAuditLog(options = {}) {
  const settings = isRecord(options) ? options : {};
  const limit = Number.isInteger(settings.limit) && settings.limit > 0 ? settings.limit : AUDIT_LIMIT;
  const entries = [];
  return {
    write(entry) {
      const clean = sanitizeGuardAudit(entry);
      entries.push(clean);
      while (entries.length > limit) entries.shift();
      return clean;
    },
    entries() {
      return entries.map((entry) => JSON.parse(JSON.stringify(entry)));
    },
    length() {
      return entries.length;
    },
    clear() {
      entries.length = 0;
    },
    limit,
  };
}

/* ------------------------------------------------------------------ */
/* Host enforcer                                                       */
/* ------------------------------------------------------------------ */

function nowMsOf(source) {
  try {
    if (typeof source === 'function') return nowMsOf(source());
    if (source instanceof Date) return source.getTime();
    if (typeof source === 'number' && Number.isFinite(source)) return source;
    if (typeof source === 'string' && Number.isFinite(Date.parse(source))) return Date.parse(source);
  } catch {
    /* fallback */
  }
  return Date.now();
}

/**
 * Host-enforcer guards: actorContext только от resolveActorContext,
 * authority только от getActorAuthority; request identity-поля игнорируются.
 * Каждое решение пишется в sanitized audit (внутренний retention + host sink).
 */
export function createGuardEnforcer(options = {}) {
  const settings = isRecord(options) ? options : {};
  const department = settings.department;
  const workspace = settings.workspace;
  const auditLog = createGuardAuditLog({ limit: settings.auditLimit });
  const auditSink = typeof settings.audit === 'function'
    ? settings.audit
    : (isRecord(settings.audit) && typeof settings.audit.write === 'function'
      ? (entry) => settings.audit.write(entry)
      : null);

  async function actorAndAuthority(operation, request) {
    const actorResult = await resolveHostActorContext({
      operation,
      request,
      resolve: typeof settings.resolveActorContext === 'function'
        ? async ({ operation: op, request: safeReq }) => settings.resolveActorContext({
          operation: op, request: safeReq,
        })
        : null,
    });
    if (!actorResult.ok) return actorResult;
    let hostAuthority = null;
    if (typeof settings.getActorAuthority === 'function') {
      try {
        hostAuthority = await settings.getActorAuthority({
          operation,
          actorContext: actorResult.actorContext,
          request: sanitizeActorRequest(request),
        });
      } catch {
        hostAuthority = null;
      }
    } else if (isRecord(settings.actorAuthority)) {
      hostAuthority = settings.actorAuthority;
    }
    return { ok: true, actorContext: actorResult.actorContext, authority: hostAuthority };
  }

  async function emitAudit(entry, actorContext) {
    const clean = sanitizeGuardAudit({
      at: new Date(nowMsOf(settings.now)).toISOString(),
      ...entry,
      ...(actorContext ? { actorContext } : {}),
    });
    auditLog.write(clean);
    if (auditSink) {
      try { await auditSink(clean); } catch { /* host sink недоступен */ }
    }
    return clean;
  }

  async function decide(operation, request, evaluator) {
    const req = isRecord(request) ? request : {};
    const resolved = await actorAndAuthority(operation, req);
    if (!resolved.ok) {
      await emitAudit({ operation, result: 'denied', code: resolved.code, workspace });
      return deny(resolved.code);
    }
    const result = evaluator(resolved.actorContext, resolved.authority, req);
    await emitAudit({
      operation,
      result: result.ok ? 'ok' : 'denied',
      ...(result.ok ? {} : { code: result.code }),
      ...(result.capability ? { capability: result.capability } : {}),
      ...(result.role ? { role: result.role } : {}),
      ...(typeof result.protected === 'boolean' ? { protected: result.protected } : {}),
      workspace,
      ...(result.ok ? {} : {}),
    }, resolved.actorContext);
    return result;
  }

  return {
    department,
    workspace,

    authorizeWrite(request = {}) {
      return decide('write', request, (actorContext, authority, req) => evaluateWriteRequest({
        department,
        workspace,
        actorContext,
        authority,
        targetPath: req.targetPath ?? req.path,
        targetWorkspace: req.targetWorkspace,
        editStructure: req.editStructure === true,
      }));
    },

    authorizeShell(request = {}) {
      return decide('shell', request, (actorContext, authority, req) => evaluateShellRequest({
        department,
        workspace,
        actorContext,
        authority,
        command: req.command,
        targetWorkspace: req.targetWorkspace,
      }));
    },

    authorizeCapability(request = {}) {
      return decide('capability', request, (actorContext, authority, req) => evaluateCapabilityRequest({
        department,
        workspace,
        actorContext,
        authority,
        capability: req.capability,
      }));
    },

    authorizeEditStructure(request = {}) {
      return decide('edit-structure', request, (actorContext) => evaluateEditStructureRequest({
        department,
        workspace,
        actorContext,
      }));
    },

    async authorizeWorkspaceRequirements(peers) {
      const result = evaluateWorkspaceRequirements({ department, peers });
      await emitAudit({
        operation: 'workspace-requirements',
        result: result.ok ? 'ok' : 'denied',
        ...(result.ok ? {} : { code: result.code }),
        workspace,
      });
      return result;
    },

    auditEntries() {
      return auditLog.entries();
    },
    auditLength() {
      return auditLog.length();
    },
  };
}

export { WRITE_SHELL_ACTIONS };
