/**
 * Release/acceptance gate: pure core (задание 0780, Structure 1.1.0).
 *
 * Здесь только данные и проверки без ФС/сети: release-rule 1.1.0,
 * contract-gate-report, checks, compat-матрица 1.0.0, явное соответствие
 * задача/релиз (0770 → 1.0.139, 0780 → 1.1.0), проверка consent-installed
 * record, снимок принятого релиза, sanitized audit и retention.
 *
 * Host-сервис plan → approve → publish/rollback живёт в
 * lib/node-release-gate.js. Правило и contract-gate-report читает только
 * host-источник: FT/UI-поля запроса не являются approval/standing.
 */
import { canonicalJson, sha256Hex } from './node-inventory.js';
import {
  consentState,
  isSafeWorkspaceId,
  normalizeTarget,
  targetMatches,
  validateConsentRecord,
} from './node-consent.js';
import {
  INSTALL_CONTRACT,
  compareSemver,
  isRecord,
  isTime,
  nonEmpty,
  positiveInt,
  sameJson,
  semverOf,
  shaOf,
} from './node-install-core.js';
import {
  actorIs,
  clockMs,
  clone,
  deepFreeze,
  hostActorOf,
  safeToken,
} from './node-change-core.js';

export const NODE_RELEASE_SERVICE = 'structure.release-gate.v1';
export const RELEASE_RULE_VERSION = '1.1.0';
export const RELEASE_CONTRACT = INSTALL_CONTRACT;
export const DEFAULT_CONTRACT_VERSION = '1.1.0';
export const RELEASE_COMPAT_BASELINE = '1.0.0';
export const DEFAULT_APPROVAL_TTL_MS = 30 * 60 * 1000;
export const MAX_APPROVAL_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const DEFAULT_AUDIT_LIMIT = 500;
export const DEFAULT_IDEMPOTENCY_LIMIT = 500;

const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
const SHA_RE = /^[a-f0-9]{64}$/u;
const TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;
const TASK_RE = /^[0-9]{4}$/u;
const ID_RE = /^[a-z]{3}-[a-f0-9]{16}$/u;

/**
 * Явное соответствие задачи и релиза (Adviser-41 / follow-up 0770).
 *
 * 0770 — bug-fix 1.0.138 → release 1.0.139 (контракт 1.0.0): его нельзя
 * выдавать за 1.1.0. 0780 — release 1.1.0 (контракт 1.1.0). Алиасы
 * запрещены: task/package/contract проверяются вместе.
 */
export const RELEASE_TASK_MAP = Object.freeze({
  '0770': Object.freeze({
    taskId: '0770',
    packageVersion: '1.0.139',
    contractVersion: '1.0.0',
    previousPackageVersion: '1.0.138',
    previousContractVersion: null,
  }),
  '0780': Object.freeze({
    taskId: '0780',
    packageVersion: '1.1.0',
    contractVersion: '1.1.0',
    previousPackageVersion: '1.0.139',
    previousContractVersion: '1.0.0',
  }),
});

const TASK_BY_PACKAGE_VERSION = new Map(
  Object.values(RELEASE_TASK_MAP).map((entry) => [entry.packageVersion, entry]),
);

/** Канонические коды отказа release gate (стабильные, без значений полей). */
export const RELEASE_ERRORS = Object.freeze({
  ACTOR_REQUIRED: 'actor-required',
  ACTOR_FORBIDDEN: 'actor-forbidden',
  REQUEST_INVALID: 'request-invalid',
  RELEASE_RULE_REQUIRED: 'release-rule-required',
  RELEASE_RULE_INVALID: 'release-rule-invalid',
  RELEASE_RULE_CHANGED: 'release-rule-changed',
  RELEASE_RULE_NOT_YET_VALID: 'release-rule-not-yet-valid',
  SCOPE_VERSION_MISMATCH: 'scope-version-mismatch',
  RELEASE_DOWNGRADE: 'release-downgrade',
  COMPAT_BREAKING_MISMATCH: 'compat-breaking-mismatch',
  VERSION_ALIAS_CONFLICT: 'version-alias-conflict',
  CONTRACT_GATE_REQUIRED: 'contract-gate-required',
  CONTRACT_GATE_INVALID: 'contract-gate-invalid',
  CONTRACT_GATE_FAILED: 'contract-gate-failed',
  CONTRACT_GATE_INCOMPLETE: 'contract-gate-incomplete',
  CONTRACT_GATE_REPORT_MISMATCH: 'contract-gate-report-mismatch',
  CONTRACT_GATE_CHANGED: 'contract-gate-changed',
  CONTRACT_COMPAT_MISMATCH: 'contract-compat-mismatch',
  RELEASE_CHECKS_REQUIRED: 'release-checks-required',
  RELEASE_CHECKS_INVALID: 'release-checks-invalid',
  RELEASE_CHECKS_FAILED: 'release-checks-failed',
  RELEASE_CHECKS_CHANGED: 'release-checks-changed',
  APPROVAL_REQUIRED: 'approval-required',
  APPROVAL_INVALID: 'approval-invalid',
  APPROVAL_STALE: 'approval-stale',
  APPROVAL_EXPIRED: 'approval-expired',
  APPROVAL_REVOKED: 'approval-revoked',
  APPROVAL_USED: 'approval-used',
  APPROVAL_ACTOR_MISMATCH: 'approval-actor-mismatch',
  AUTO_PUBLISH_FORBIDDEN: 'auto-publish-forbidden',
  CONSENT_REQUIRED: 'consent-required',
  CONSENT_REVOKED: 'consent-revoked',
  CONSENT_EXPIRED: 'consent-expired',
  CONSENT_MISMATCH: 'consent-mismatch',
  TARGET_NOT_ALLOWED: 'target-not-allowed',
  INSTALL_CHANGE_NOT_FOUND: 'install-change-not-found',
  INSTALL_STATE_MISMATCH: 'install-state-mismatch',
  INSTALL_RECORD_INVALID: 'install-record-invalid',
  INSTALL_RECORD_PENDING: 'install-record-pending',
  INSTALL_ROLLBACK_REQUIRED: 'install-rollback-required',
  INSTALL_APPROVAL_REQUIRED: 'install-approval-required',
  ROLLBACK_TARGET_MISSING: 'rollback-target-missing',
  ROLLBACK_CONFLICT: 'rollback-conflict',
  RELEASE_STATE_INVALID: 'release-state-invalid',
  RELEASE_PLAN_STALE: 'release-plan-stale',
  RELEASE_IN_PROGRESS: 'release-in-progress',
  RELEASE_COMMIT_FAILED: 'commit-failed',
  GUARD_CONTEXT_REQUIRED: 'guard-context-required',
  GUARD_DENIED: 'guard-denied',
  IDEMPOTENCY_KEY_REQUIRED: 'idempotency-key-required',
  IDEMPOTENCY_CONFLICT: 'idempotency-conflict',
  PLAN_NOT_FOUND: 'plan-not-found',
});

const RULE_KEYS = new Set(['approvalMode', 'approvalBy', 'approvedAt', 'scope', 'contractGate', 'autoPublish']);
const SCOPE_KEYS = new Set(['version', 'contract', 'breaking', 'department']);
const GATE_KEYS = new Set(['required', 'report']);
const REPORT_KEYS = new Set([
  'ok', 'contract', 'version', 'apiVersion', 'structureContract', 'mode', 'modes',
  'manifestSha256', 'packageSha256', 'checks', 'mustPass', 'mustFail', 'compat',
  'errors', 'checkedAt', 'tool',
]);
const CHECK_MODES = new Set(['verify', 'mustpass', 'mustfail', 'compat']);

function hasOwner(record, key) {
  return Object.hasOwn(record, key);
}

function safeSlug(value) {
  return typeof value === 'string' && /^[a-z][a-z0-9-]*$/u.test(value) ? value : null;
}

/* ------------------------------------------------------------------ */
/* Release rule 1.1.0                                                   */
/* ------------------------------------------------------------------ */

/** Проверить release-rule по схеме 1.1.0; ошибки — только имена полей. */
export function validateReleaseRule(rule) {
  const errors = [];
  if (!isRecord(rule)) return { ok: false, errors: ['releaseRule'] };
  for (const key of RULE_KEYS) {
    if (!hasOwner(rule, key)) errors.push(key);
  }
  for (const key of Object.keys(rule)) {
    if (!RULE_KEYS.has(key)) errors.push('unexpected-property');
  }
  if (hasOwner(rule, 'approvalMode') && !['per-release', 'standing'].includes(rule.approvalMode)) {
    errors.push('approvalMode');
  }
  if (hasOwner(rule, 'approvalBy')) {
    if (typeof rule.approvalBy !== 'string' || rule.approvalBy.length === 0) errors.push('approvalBy');
  }
  if (hasOwner(rule, 'approvedAt')) {
    if (typeof rule.approvedAt !== 'string' || !TIME_RE.test(rule.approvedAt)
      || !Number.isFinite(Date.parse(rule.approvedAt))) errors.push('approvedAt');
  }
  if (hasOwner(rule, 'autoPublish') && typeof rule.autoPublish !== 'boolean') errors.push('autoPublish');
  if (hasOwner(rule, 'scope')) {
    if (!isRecord(rule.scope)) errors.push('scope');
    else {
      for (const key of SCOPE_KEYS) {
        if (!hasOwner(rule.scope, key)) errors.push('scope.' + key);
      }
      for (const key of Object.keys(rule.scope)) {
        if (!SCOPE_KEYS.has(key)) errors.push('scope.unexpected-property');
      }
      if (hasOwner(rule.scope, 'version')) {
        if (typeof rule.scope.version !== 'string' || !SEMVER_RE.test(rule.scope.version)) errors.push('scope.version');
      }
      if (hasOwner(rule.scope, 'contract')
        && (typeof rule.scope.contract !== 'string' || rule.scope.contract.length === 0)) errors.push('scope.contract');
      if (hasOwner(rule.scope, 'breaking') && typeof rule.scope.breaking !== 'boolean') errors.push('scope.breaking');
      if (hasOwner(rule.scope, 'department')
        && (typeof rule.scope.department !== 'string' || rule.scope.department.length === 0)) errors.push('scope.department');
    }
  }
  if (hasOwner(rule, 'contractGate')) {
    if (!isRecord(rule.contractGate)) errors.push('contractGate');
    else {
      for (const key of GATE_KEYS) {
        if (key === 'required' && !hasOwner(rule.contractGate, key)) errors.push('contractGate.required');
      }
      for (const key of Object.keys(rule.contractGate)) {
        if (!GATE_KEYS.has(key)) errors.push('contractGate.unexpected-property');
      }
      if (hasOwner(rule.contractGate, 'required') && rule.contractGate.required !== true) {
        errors.push('contractGate.required');
      }
      if (hasOwner(rule.contractGate, 'report')) {
        if (typeof rule.contractGate.report !== 'string' || rule.contractGate.report.length === 0) {
          errors.push('contractGate.report');
        }
      }
    }
  }
  if (rule.autoPublish === true && rule.approvalMode !== 'standing') errors.push('autoPublish');
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

/* ------------------------------------------------------------------ */
/* contract-gate-report и compat 1.0.0                                  */
/* ------------------------------------------------------------------ */

function reportErrorItems(value) {
  if (!Array.isArray(value)) return ['errors'];
  const errors = [];
  for (const item of value) {
    if (!isRecord(item) || typeof item.message !== 'string' || item.message.length === 0) errors.push('errors');
  }
  return errors;
}

function gateReportErrors(report) {
  const errors = [];
  if (!isRecord(report)) return ['report'];
  for (const key of REPORT_KEYS) {
    if (!hasOwner(report, key)) errors.push(key);
  }
  for (const key of Object.keys(report)) {
    if (!REPORT_KEYS.has(key)) errors.push('unexpected-property');
  }
  if (hasOwner(report, 'ok') && typeof report.ok !== 'boolean') errors.push('ok');
  if (hasOwner(report, 'contract') && (typeof report.contract !== 'string' || report.contract.length === 0)) errors.push('contract');
  if (hasOwner(report, 'version') && (typeof report.version !== 'string' || !SEMVER_RE.test(report.version))) errors.push('version');
  if (hasOwner(report, 'apiVersion')
    && (typeof report.apiVersion !== 'string' || !/^v[0-9]+$/u.test(report.apiVersion))) errors.push('apiVersion');
  if (hasOwner(report, 'structureContract')
    && !(Number.isInteger(report.structureContract) && report.structureContract >= 1)) errors.push('structureContract');
  if (hasOwner(report, 'mode') && !CHECK_MODES.has(report.mode)) errors.push('mode');
  if (hasOwner(report, 'modes')) {
    if (!Array.isArray(report.modes) || report.modes.length === 0) errors.push('modes');
    else if (report.modes.some((mode) => !CHECK_MODES.has(mode))) errors.push('modes');
  }
  for (const key of ['manifestSha256', 'packageSha256']) {
    if (hasOwner(report, key) && (typeof report[key] !== 'string' || !SHA_RE.test(report[key]))) errors.push(key);
  }
  if (hasOwner(report, 'checks')) {
    if (!Array.isArray(report.checks) || report.checks.length === 0) errors.push('checks');
    else {
      for (const check of report.checks) {
        if (!isRecord(check)) { errors.push('checks'); continue; }
        if (typeof check.name !== 'string' || check.name.length === 0) errors.push('checks.name');
        if (typeof check.ok !== 'boolean') errors.push('checks.ok');
        if (!Array.isArray(check.errors)) errors.push('checks.errors');
        for (const key of Object.keys(check)) {
          if (!['name', 'ok', 'errors'].includes(key)) errors.push('checks.unexpected-property');
        }
      }
    }
  }
  for (const key of ['mustPass', 'mustFail']) {
    if (!hasOwner(report, key)) continue;
    const value = report[key];
    if (!isRecord(value)) { errors.push(key); continue; }
    const required = key === 'mustPass' ? ['total', 'passed'] : ['total', 'rejected'];
    for (const field of required) {
      if (!hasOwner(value, field)) errors.push(key + '.' + field);
      else if (!(Number.isInteger(value[field]) && value[field] >= 0)) errors.push(key + '.' + field);
    }
    for (const field of Object.keys(value)) {
      if (!required.includes(field)) errors.push(key + '.unexpected-property');
    }
  }
  if (hasOwner(report, 'compat')) {
    const compat = report.compat;
    if (!isRecord(compat)) errors.push('compat');
    else {
      for (const key of ['ok', 'previousVersion', 'apiVersion', 'breaking']) {
        if (!hasOwner(compat, key)) errors.push('compat.' + key);
      }
      for (const key of Object.keys(compat)) {
        if (!['ok', 'previousVersion', 'apiVersion', 'breaking'].includes(key)) errors.push('compat.unexpected-property');
      }
      if (typeof compat.ok !== 'boolean') errors.push('compat.ok');
      if (typeof compat.breaking !== 'boolean') errors.push('compat.breaking');
      for (const key of ['previousVersion', 'apiVersion']) {
        if (hasOwner(compat, key) && compat[key] !== null && typeof compat[key] !== 'string') {
          errors.push('compat.' + key);
        }
      }
    }
  }
  errors.push(...reportErrorItems(hasOwner(report, 'errors') ? report.errors : undefined));
  if (hasOwner(report, 'checkedAt')
    && (typeof report.checkedAt !== 'string' || !TIME_RE.test(report.checkedAt))) errors.push('checkedAt');
  if (hasOwner(report, 'tool') && (typeof report.tool !== 'string' || report.tool.length === 0)) errors.push('tool');
  return [...new Set(errors)];
}

/** COMPAT-матрица 1.0.0 для контракта: 1.x — не breaking к 1.0.0. */
export function contractCompatProblem(contractVersion, report) {
  if (!semverOf(contractVersion) || !isRecord(report) || !isRecord(report.compat)) {
    return RELEASE_ERRORS.CONTRACT_GATE_INVALID;
  }
  if (report.compat.ok !== true) return RELEASE_ERRORS.CONTRACT_GATE_FAILED;
  if (contractVersion === RELEASE_COMPAT_BASELINE) {
    if (report.compat.breaking !== false) return RELEASE_ERRORS.CONTRACT_COMPAT_MISMATCH;
    if (report.compat.previousVersion !== null && report.compat.previousVersion !== RELEASE_COMPAT_BASELINE) {
      return RELEASE_ERRORS.CONTRACT_COMPAT_MISMATCH;
    }
    if (report.apiVersion !== 'v1') return RELEASE_ERRORS.CONTRACT_COMPAT_MISMATCH;
    return null;
  }
  let order;
  try {
    order = compareSemver(contractVersion, RELEASE_COMPAT_BASELINE);
  } catch {
    return RELEASE_ERRORS.CONTRACT_GATE_INVALID;
  }
  if (order < 0) return RELEASE_ERRORS.CONTRACT_COMPAT_MISMATCH;
  const major = Number(contractVersion.split('.')[0]);
  if (major === 1) {
    if (report.compat.breaking !== false) return RELEASE_ERRORS.CONTRACT_COMPAT_MISMATCH;
    if (report.compat.previousVersion !== null && report.compat.previousVersion !== RELEASE_COMPAT_BASELINE) {
      return RELEASE_ERRORS.CONTRACT_COMPAT_MISMATCH;
    }
    if (report.apiVersion !== 'v1') return RELEASE_ERRORS.CONTRACT_COMPAT_MISMATCH;
    return null;
  }
  if (report.compat.breaking !== true) return RELEASE_ERRORS.CONTRACT_COMPAT_MISMATCH;
  if (report.compat.previousVersion !== null && report.compat.previousVersion !== RELEASE_COMPAT_BASELINE) {
    return RELEASE_ERRORS.CONTRACT_COMPAT_MISMATCH;
  }
  return null;
}

/**
 * Проверить contract-gate-report для релиза. Возвращает код отказа или null.
 * Неполный gate (не verify, нет checks, неполные mustPass/mustFail) — отказ.
 */
export function contractGateProblem(report, options = {}) {
  const settings = isRecord(options) ? options : {};
  if (report === undefined || report === null) return RELEASE_ERRORS.CONTRACT_GATE_REQUIRED;
  if (!isRecord(report)) return RELEASE_ERRORS.CONTRACT_GATE_INVALID;
  if (gateReportErrors(report).length > 0) return RELEASE_ERRORS.CONTRACT_GATE_INVALID;
  if (report.contract !== RELEASE_CONTRACT) return RELEASE_ERRORS.CONTRACT_GATE_INVALID;
  const expectedVersion = nonEmpty(settings.contractVersion) || null;
  if (expectedVersion && report.version !== expectedVersion) return RELEASE_ERRORS.CONTRACT_GATE_INVALID;
  if (report.mode !== 'verify' || !Array.isArray(report.modes) || !report.modes.includes('verify')) {
    return RELEASE_ERRORS.CONTRACT_GATE_INCOMPLETE;
  }
  if (report.ok !== true) return RELEASE_ERRORS.CONTRACT_GATE_FAILED;
  if (!Array.isArray(report.errors) || report.errors.length > 0) return RELEASE_ERRORS.CONTRACT_GATE_FAILED;
  if (!Array.isArray(report.checks) || report.checks.length === 0) return RELEASE_ERRORS.CONTRACT_GATE_INCOMPLETE;
  for (const check of report.checks) {
    if (!isRecord(check) || typeof check.ok !== 'boolean') return RELEASE_ERRORS.CONTRACT_GATE_INVALID;
    if (check.ok !== true) return RELEASE_ERRORS.CONTRACT_GATE_FAILED;
  }
  if (report.mustPass.total <= 0 || report.mustPass.passed !== report.mustPass.total) {
    return RELEASE_ERRORS.CONTRACT_GATE_INCOMPLETE;
  }
  if (report.mustFail.total <= 0 || report.mustFail.rejected !== report.mustFail.total) {
    return RELEASE_ERRORS.CONTRACT_GATE_INCOMPLETE;
  }
  const compat = contractCompatProblem(expectedVersion || report.version, report);
  if (compat) return compat;
  return null;
}

/** Checks, которые gate выводит из самого contract-gate-report. */
export function deriveReleaseChecks(report) {
  if (!isRecord(report)) return [];
  const checks = report.checks;
  const mustPass = isRecord(report.mustPass) ? report.mustPass : {};
  const mustFail = isRecord(report.mustFail) ? report.mustFail : {};
  const compat = isRecord(report.compat) ? report.compat : {};
  const major = Number(String(report.version || '0').split('.')[0]);
  return [
    { name: 'contract-gate', ok: report.ok === true },
    {
      name: 'contract-gate-checks',
      ok: Array.isArray(checks) && checks.length > 0 && checks.every((check) => isRecord(check) && check.ok === true),
    },
    {
      name: 'contract-must-pass',
      ok: Number.isInteger(mustPass.total) && mustPass.total > 0 && mustPass.passed === mustPass.total,
    },
    {
      name: 'contract-must-fail',
      ok: Number.isInteger(mustFail.total) && mustFail.total > 0 && mustFail.rejected === mustFail.total,
    },
    {
      name: 'contract-compat-1.0.0',
      ok: compat.ok === true && compat.breaking === (major > 1),
    },
  ];
}

/** Проверить дополнительные host-checks; undefined — их нет. */
export function validateReleaseChecks(checks) {
  if (checks === undefined) return { ok: true, checks: [], code: null };
  if (!Array.isArray(checks) || checks.length === 0) {
    return { ok: false, checks: [], code: RELEASE_ERRORS.RELEASE_CHECKS_REQUIRED };
  }
  const out = [];
  const seen = new Set();
  for (const check of checks) {
    if (!isRecord(check) || typeof check.name !== 'string' || check.name.length === 0
      || check.name.length > 128 || typeof check.ok !== 'boolean') {
      return { ok: false, checks: [], code: RELEASE_ERRORS.RELEASE_CHECKS_INVALID };
    }
    if (seen.has(check.name)) return { ok: false, checks: [], code: RELEASE_ERRORS.RELEASE_CHECKS_INVALID };
    seen.add(check.name);
    out.push({ name: check.name, ok: check.ok });
  }
  if (out.some((check) => check.ok !== true)) {
    return { ok: false, checks: [], code: RELEASE_ERRORS.RELEASE_CHECKS_FAILED };
  }
  return { ok: true, checks: out, code: null };
}

/** Канонический sha256 набора checks (имена + ok). */
export function checksSha256(checks) {
  const list = Array.isArray(checks) ? checks : [];
  return sha256Hex(canonicalJson(list.map((check) => ({ name: check.name, ok: check.ok }))));
}

/* ------------------------------------------------------------------ */
/* Версии, mapping задача/релиз и compat выпуска                        */
/* ------------------------------------------------------------------ */

/** Явное соответствие taskId/packageVersion/contractVersion без алиасов. */
export function releaseTaskMappingProblem(input = {}) {
  const source = isRecord(input) ? input : {};
  const taskId = nonEmpty(source.taskId);
  const packageVersion = nonEmpty(source.packageVersion);
  const contractVersion = nonEmpty(source.contractVersion);
  if (taskId && !TASK_RE.test(taskId)) return RELEASE_ERRORS.REQUEST_INVALID;
  if (packageVersion && !SEMVER_RE.test(packageVersion)) return RELEASE_ERRORS.REQUEST_INVALID;
  if (contractVersion && !SEMVER_RE.test(contractVersion)) return RELEASE_ERRORS.REQUEST_INVALID;
  if (taskId && Object.hasOwn(RELEASE_TASK_MAP, taskId)) {
    const entry = RELEASE_TASK_MAP[taskId];
    if (packageVersion && packageVersion !== entry.packageVersion) return RELEASE_ERRORS.VERSION_ALIAS_CONFLICT;
    if (contractVersion && contractVersion !== entry.contractVersion) return RELEASE_ERRORS.VERSION_ALIAS_CONFLICT;
  }
  if (packageVersion) {
    const byPackage = TASK_BY_PACKAGE_VERSION.get(packageVersion);
    if (byPackage) {
      if (contractVersion && contractVersion !== byPackage.contractVersion) {
        return RELEASE_ERRORS.VERSION_ALIAS_CONFLICT;
      }
      if (taskId && byPackage.taskId !== taskId) return RELEASE_ERRORS.VERSION_ALIAS_CONFLICT;
    }
  }
  return null;
}

/** Никакого downgrade/ложного breaking относительно предыдущего релиза. */
export function releaseBreakingProblem(previousVersion, nextVersion, breaking) {
  if (!semverOf(nextVersion) || typeof breaking !== 'boolean') return RELEASE_ERRORS.REQUEST_INVALID;
  if (!previousVersion) return null;
  if (!semverOf(previousVersion)) return RELEASE_ERRORS.RELEASE_STATE_INVALID;
  let order;
  try {
    order = compareSemver(nextVersion, previousVersion);
  } catch {
    return RELEASE_ERRORS.REQUEST_INVALID;
  }
  if (order <= 0) return RELEASE_ERRORS.RELEASE_DOWNGRADE;
  const prevMajor = Number(previousVersion.split('.')[0]);
  const nextMajor = Number(nextVersion.split('.')[0]);
  if (nextMajor > prevMajor && breaking !== true) return RELEASE_ERRORS.COMPAT_BREAKING_MISMATCH;
  if (nextMajor === prevMajor && breaking === true) return RELEASE_ERRORS.COMPAT_BREAKING_MISMATCH;
  return null;
}

/* ------------------------------------------------------------------ */
/* Consent для release/rollback (повторно используется 0773)            */
/* ------------------------------------------------------------------ */

/**
 * Проверить один consent-check {@code {consentId, expected}}.
 * Возвращает {@code {ok, code?, consentSha256?}}.
 */
export function releaseConsentCheck(consents, check, now) {
  const list = Array.isArray(consents) ? consents : [];
  if (!isRecord(check)) return { ok: false, code: RELEASE_ERRORS.CONSENT_REQUIRED };
  const consentId = nonEmpty(check.consentId);
  if (!consentId) return { ok: false, code: RELEASE_ERRORS.CONSENT_REQUIRED };
  const found = list.filter((item) => isRecord(item) && item.consentId === consentId);
  if (found.length !== 1) return { ok: false, code: RELEASE_ERRORS.CONSENT_REQUIRED };
  const consent = found[0];
  if (!validateConsentRecord(consent).ok) return { ok: false, code: RELEASE_ERRORS.CONSENT_REQUIRED };
  const state = consentState(consent, now);
  if (state === 'revoked') return { ok: false, code: RELEASE_ERRORS.CONSENT_REVOKED };
  if (state === 'expired') return { ok: false, code: RELEASE_ERRORS.CONSENT_EXPIRED };
  if (state !== 'active') return { ok: false, code: RELEASE_ERRORS.CONSENT_REQUIRED };
  const expected = isRecord(check.expected) ? check.expected : {};
  if (expected.departmentId !== undefined && consent.departmentId !== expected.departmentId) {
    return { ok: false, code: RELEASE_ERRORS.CONSENT_MISMATCH };
  }
  if (expected.artifactSha256 !== undefined && consent.artifactSha256 !== expected.artifactSha256) {
    return { ok: false, code: RELEASE_ERRORS.CONSENT_MISMATCH };
  }
  if (expected.pluginVersion && consent.pluginVersion !== expected.pluginVersion) {
    return { ok: false, code: RELEASE_ERRORS.CONSENT_MISMATCH };
  }
  if (!isSafeWorkspaceId(expected.workspace)) {
    return { ok: false, code: RELEASE_ERRORS.TARGET_NOT_ALLOWED };
  }
  const target = normalizeTarget({ workspace: expected.workspace, departmentId: expected.departmentId });
  if (!target.ok) return { ok: false, code: RELEASE_ERRORS.TARGET_NOT_ALLOWED };
  const targets = Array.isArray(consent.targets) ? consent.targets : [];
  if (!targets.some((item) => targetMatches(item, target.target))) {
    return { ok: false, code: RELEASE_ERRORS.TARGET_NOT_ALLOWED };
  }
  return { ok: true, consentSha256: sha256Hex(canonicalJson(consent)) };
}

/* ------------------------------------------------------------------ */
/* Снимок принятого релиза                                              */
/* ------------------------------------------------------------------ */

/** Канонический sha256 снимка релиза. */
export function releaseSnapshotSha(snapshot) {
  return sha256Hex(canonicalJson(snapshot));
}

/** Проверить снимок принятого релиза; ошибки — имена полей. */
export function validateReleaseSnapshot(snapshot) {
  const errors = [];
  if (!isRecord(snapshot)) return { ok: false, errors: ['release'] };
  const required = [
    'releaseId', 'version', 'contract', 'contractVersion', 'department', 'artifactSha256',
    'recordSha256', 'installedRecord', 'approvalMode', 'approvalBy', 'approvedAt',
    'acceptedAt', 'acceptedBy', 'ruleSha256', 'contractGateReportSha256', 'checksSha256',
    'planSha256', 'installChangeId',
  ];
  for (const key of required) {
    if (!hasOwner(snapshot, key)) errors.push(key);
  }
  if (hasOwner(snapshot, 'releaseId')
    && (typeof snapshot.releaseId !== 'string' || !ID_RE.test(snapshot.releaseId))) errors.push('releaseId');
  if (hasOwner(snapshot, 'version') && !semverOf(snapshot.version)) errors.push('version');
  if (hasOwner(snapshot, 'contract') && snapshot.contract !== RELEASE_CONTRACT) errors.push('contract');
  if (hasOwner(snapshot, 'contractVersion') && !semverOf(snapshot.contractVersion)) errors.push('contractVersion');
  if (hasOwner(snapshot, 'department') && !nonEmpty(snapshot.department)) errors.push('department');
  if (hasOwner(snapshot, 'artifactSha256')
    && (typeof snapshot.artifactSha256 !== 'string' || !SHA_RE.test(snapshot.artifactSha256))) errors.push('artifactSha256');
  for (const key of ['ruleSha256', 'contractGateReportSha256', 'checksSha256', 'planSha256']) {
    if (hasOwner(snapshot, key) && (typeof snapshot[key] !== 'string' || !SHA_RE.test(snapshot[key]))) errors.push(key);
  }
  if (hasOwner(snapshot, 'approvalMode') && !['per-release', 'standing'].includes(snapshot.approvalMode)) errors.push('approvalMode');
  if (hasOwner(snapshot, 'approvalBy') && !nonEmpty(snapshot.approvalBy)) errors.push('approvalBy');
  for (const key of ['approvedAt', 'acceptedAt']) {
    if (hasOwner(snapshot, key) && !isTime(snapshot[key])) errors.push(key);
  }
  if (hasOwner(snapshot, 'acceptedBy') && !nonEmpty(snapshot.acceptedBy)) errors.push('acceptedBy');
  if (hasOwner(snapshot, 'installChangeId') && snapshot.installChangeId !== null
    && !nonEmpty(snapshot.installChangeId)) errors.push('installChangeId');
  if (hasOwner(snapshot, 'installedRecord')) {
    if (snapshot.installedRecord !== null && !isRecord(snapshot.installedRecord)) errors.push('installedRecord');
  }
  if (hasOwner(snapshot, 'recordSha256')) {
    if (snapshot.recordSha256 !== null && (typeof snapshot.recordSha256 !== 'string' || !SHA_RE.test(snapshot.recordSha256))) {
      errors.push('recordSha256');
    }
    const record = snapshot.installedRecord;
    if (record === null && snapshot.recordSha256 !== null) errors.push('recordSha256');
    if (isRecord(record) && snapshot.recordSha256 !== sha256Hex(canonicalJson(record))) errors.push('recordSha256');
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

/** Безопасный actor для audit (host-resolved fields only). */
export function safeReleaseActor(value) {
  if (!isRecord(value)) return null;
  const out = {};
  for (const key of ['actorId', 'sessionId', 'runId', 'nodeId', 'classId', 'department']) {
    const item = safeToken(value[key], 256);
    if (item) out[key] = item;
  }
  const kind = safeSlug(value.kind);
  if (kind) out.kind = kind;
  if (value.resolvedBy === 'host') out.resolvedBy = 'host';
  return Object.keys(out).length > 0 ? out : null;
}

/** Whitelist-санитизация audit release gate. */
export function sanitizeReleaseAudit(entry) {
  const source = isRecord(entry) ? entry : {};
  const out = {};
  if (isTime(source.at)) out.at = source.at;
  for (const key of ['phase', 'operation']) {
    const value = safeToken(source[key], 32);
    if (value) out[key] = value;
  }
  if (source.result === 'ok' || source.result === 'denied') out.result = source.result;
  const code = safeToken(source.code, 64);
  if (code) out.code = code;
  for (const [key, pattern] of [
    ['planId', /^rpl-[a-f0-9]{16}$/u],
    ['approvalId', /^rap-[a-f0-9]{16}$/u],
    ['releaseId', /^rel-[a-f0-9]{16}$/u],
  ]) {
    const value = safeToken(source[key], 64);
    if (value && pattern.test(value)) out[key] = value;
  }
  for (const key of ['contract', 'contractVersion', 'version', 'packageVersion', 'previousVersion', 'department', 'taskId']) {
    const value = safeToken(source[key], 64);
    if (value) out[key] = value;
  }
  for (const key of ['approvalBy', 'consentId']) {
    const value = safeToken(source[key], 256);
    if (value) out[key] = value;
  }
  if (isTime(source.approvedAt)) out.approvedAt = source.approvedAt;
  if (['per-release', 'standing'].includes(source.approvalMode)) out.approvalMode = source.approvalMode;
  for (const key of [
    'planSha256', 'ruleSha256', 'contractGateReportSha256', 'checksSha256',
    'artifactSha256', 'recordSha256', 'targetReleaseSha256',
  ]) {
    if (typeof source[key] === 'string' && SHA_RE.test(source[key])) out[key] = source[key];
  }
  for (const key of ['autoPublish', 'replayed', 'idempotent', 'rolledBack', 'contractGateOk']) {
    if (typeof source[key] === 'boolean') out[key] = source[key];
  }
  if (Number.isInteger(source.checksCount) && source.checksCount >= 0) out.checksCount = source.checksCount;
  if (Array.isArray(source.checkNames)) {
    const names = source.checkNames
      .map((name) => safeToken(name, 128))
      .filter(Boolean)
      .slice(0, 100);
    if (names.length > 0) out.checkNames = names;
  }
  const actor = safeReleaseActor(source.actorContext || source.actor);
  if (actor) out.actorContext = actor;
  return out;
}

/** Poison-proof host audit log с retention и копиями на чтении. */
export function createReleaseAuditLog(options = {}) {
  const settings = isRecord(options) ? options : {};
  const limit = positiveInt(settings.limit, DEFAULT_AUDIT_LIMIT);
  const entries = [];
  return {
    write(entry) {
      const clean = sanitizeReleaseAudit(entry);
      entries.push(clean);
      while (entries.length > limit) entries.shift();
      return clean;
    },
    entries() {
      return entries.map((entry) => clone(entry));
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

export {
  actorIs,
  clockMs,
  clone,
  deepFreeze,
  hostActorOf,
  isRecord,
  nonEmpty,
  positiveInt,
  safeToken,
  sameJson,
  shaOf,
  semverOf,
};
