/**
 * Host-wiring сервисов Structure 1.1.0 (задание 0786, FU-0779-1).
 *
 * Создаёт реальные host-сервисы 0777 (install), 0778 (consent-flow и
 * notice-flow), 0774 (node-change) и 0780 (release-gate) поверх ОДНОГО
 * общего набора host-источников и подключает их к runtime и Cordis:
 *   runtime.nodeInstallService / consentFlow / noticeFlow /
 *   nodeChangeService / releaseGate;
 *   runtime.getNodeInstallPanelTarget / nodeInstallPanelTarget;
 *   runtime.getNodeInstallRestartRequired / nodeInstallRestartRequired;
 *   runtime.requestNodeInstallRestart — только если его дал host.
 * Cordis: structure.node-install.v1, structure.node-change.v1,
 * structure.release-gate.v1.
 *
 * Authority и target/restart — ТОЛЬКО из host-источников: объекта
 * `nodeInstallHost`/`nodeRuntimeHost` в runtime/config/ctx, либо явных
 * геттеров runtime/config. Браузерные/FT-поля не являются authority:
 * identity-поля запроса удаляются до передачи host-резолверу. Без
 * host-актора/owner/consent/target сервисы честно отвечают default deny
 * (actor-required/actor-forbidden/consent-required/target-not-allowed) —
 * владелец, согласие, цель и актор не синтезируются. Сеть и ФС модуль не
 * использует; запись идёт только через host-хуки commit* или через
 * переданные host-массивы (с проверкой, что мутация сохранилась).
 */

import { createNodeInstallService, NODE_INSTALL_SERVICE } from './node-install.js';
import { createNodeChangeService, NODE_CHANGE_SERVICE } from './node-change.js';
import { createReleaseGate, NODE_RELEASE_SERVICE } from './node-release-gate.js';
import { createConsentFlow } from './node-consent-flow.js';
import { createNoticeFlow } from './node-notice.js';
import { createOwnerConsentStore } from './owner-consent.js';

export const NODE_RUNTIME_WIRING_VERSION = 'v1';

const AUTHORITY_FIELDS = Object.freeze([
  'actorContext', 'actor', 'resolvedBy', 'actorId', 'sessionId', 'runId',
  'nodeId', 'classId', 'department', 'scope', 'capabilities', 'authority', 'role',
]);

/* runtime, на который уже навешена проводка: повторный apply не плодит сервисы. */
const wiringByRuntime = new WeakMap();

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(value, key) {
  return isRecord(value) && Object.hasOwn(value, key);
}

function contextService(ctx, name) {
  try {
    return ctx && typeof ctx.get === 'function' ? ctx.get(name) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Собственное свойство ctx (совместимость с plain/fake ctx). В Cordis
 * неизвестное свойство бросает на чтении, поэтому и проверка, и чтение — в
 * try/catch: при броске возвращается undefined, apply не падает.
 */
function ctxHostValue(ctx, key) {
  try {
    if (!ctx || !Object.hasOwn(ctx, key)) return undefined;
    return ctx[key];
  } catch {
    return undefined;
  }
}

/** Убрать identity/authority-поля запроса перед host-резолвером. */
export function stripRequestAuthority(request) {
  const out = isRecord(request) ? { ...request } : {};
  for (const key of AUTHORITY_FIELDS) delete out[key];
  return out;
}

function hostObjectsOf({ runtime, config, ctx, options }) {
  const list = [];
  const add = (value) => { if (isRecord(value)) list.push(value); };
  const settings = isRecord(options) ? options : {};
  add(settings.host);
  add(settings.sources);
  add(runtime && runtime.nodeInstallHost);
  add(runtime && runtime.nodeRuntimeHost);
  add(config && config.nodeInstallHost);
  add(config && config.nodeRuntimeHost);
  /*
   * Cordis ctx не отдаёт неизвестные свойства без inject (бросает на чтении).
   * Поэтому собственное свойство читается через ctxHostValue (Object.hasOwn +
   * чтение в try/catch), а сервисные источники — через безопасный ctx.get.
   */
  add(ctxHostValue(ctx, 'nodeInstallHost'));
  add(ctxHostValue(ctx, 'nodeRuntimeHost'));
  add(contextService(ctx, 'nodeInstallHost'));
  add(contextService(ctx, 'nodeRuntimeHost'));
  add(contextService(ctx, 'structure.node-runtime.host'));
  return list;
}

/**
 * Ключи host-источников. Первый найденный в host-объекте, затем в runtime,
 * затем в config. Значения-функции — геттеры; объект/массив/булево —
 * host-состояние. Никакой ключ не читается из запроса.
 */
const SOURCE_KEYS = Object.freeze({
  target: {
    host: ['target', 'nodeInstallTarget', 'panelTarget'],
    runtime: ['getNodeInstallPanelTarget', 'nodeInstallPanelTarget', 'nodeInstallTarget'],
    config: ['nodeInstallPanelTarget', 'nodeInstallTarget'],
  },
  restartRequired: {
    host: ['restartRequired', 'getNodeInstallRestartRequired', 'nodeInstallRestartRequired'],
    runtime: ['getNodeInstallRestartRequired', 'nodeInstallRestartRequired'],
    config: ['nodeInstallRestartRequired'],
  },
  requestRestart: {
    host: ['requestRestart', 'requestNodeInstallRestart'],
    runtime: ['requestNodeInstallRestart'],
    config: ['nodeInstallRequestRestart', 'requestNodeInstallRestart'],
  },
  actor: {
    host: ['resolveActor', 'getActor'],
    runtime: ['getNodeInstallActor', 'resolveNodeInstallActor', 'nodeInstallActor'],
    config: ['nodeInstallActor'],
  },
  actorContext: {
    host: ['resolveActorContext', 'getActorContext'],
    runtime: ['getNodeInstallActorContext', 'resolveNodeInstallActorContext', 'nodeInstallActorContext'],
    config: ['nodeInstallActorContext'],
  },
  isOwner: { host: ['isOwner', 'checkOwner'], runtime: ['isNodeInstallOwner'], config: ['nodeInstallIsOwner'] },
  consents: { host: ['getConsents', 'consents'], runtime: ['getNodeInstallConsents', 'nodeInstallConsents'], config: ['nodeInstallConsents'] },
  /* 0793: owner install-consent store и его host-хуки (FT default false). */
  ftActive: {
    host: ['getFtActivation', 'isFtActive', 'ftActive'],
    runtime: ['getFtActivation', 'isFtActive', 'ftActive'],
    config: ['getFtActivation', 'isFtActive', 'ftActive'],
  },
  ownerIdentity: {
    host: ['ownerIdentity', 'getOwnerIdentity'],
    runtime: ['ownerIdentity'],
    config: ['ownerIdentity', 'ownerConsentOwner'],
  },
  ownerConsentDepartmentId: {
    host: ['ownerConsentDepartmentId'],
    runtime: ['ownerConsentDepartmentId'],
    config: ['ownerConsentDepartmentId'],
  },
  ownerConsentPluginVersion: {
    host: ['ownerConsentPluginVersion'],
    runtime: ['ownerConsentPluginVersion'],
    config: ['ownerConsentPluginVersion'],
  },
  artifactSha256: {
    host: ['getArtifactSha256', 'artifactSha256'],
    runtime: ['artifactSha256'],
    config: ['artifactSha256'],
  },
  ownerConsentModel: {
    host: ['ownerConsentModel'],
    runtime: ['ownerConsentModel'],
    config: ['ownerConsentModel'],
  },
  ownerConsentEstimate: {
    host: ['ownerConsentEstimate'],
    runtime: ['ownerConsentEstimate'],
    config: ['ownerConsentEstimate'],
  },
  ownerConsentStoreFile: {
    host: ['ownerConsentStoreFile'],
    runtime: ['ownerConsentStoreFile'],
    config: ['ownerConsentStoreFile'],
  },
  ownerConsentStoreDir: {
    host: ['ownerConsentStoreDir'],
    runtime: ['ownerConsentStoreDir'],
    config: ['ownerConsentStoreDir'],
  },
  ownerConsentExisting: {
    host: ['ownerConsentExisting', 'existingInstall'],
    runtime: ['ownerConsentExisting'],
    config: ['ownerConsentExisting', 'existingInstall'],
  },
  localTargets: {
    host: ['getInventoryLocalTargets', 'inventoryLocalTargets', 'localTargets'],
    runtime: ['getInventoryLocalTargets', 'inventoryLocalTargets', 'localTargets'],
    config: ['inventoryLocalTargets', 'localTargets'],
  },
  records: { host: ['getInstalledRecords', 'installedRecords', 'records'], runtime: ['getNodeInstallRecords', 'nodeInstallRecords'], config: ['nodeInstallRecords'] },
  library: { host: ['getLibrary', 'library'], runtime: ['getNodeInstallLibrary', 'nodeInstallLibrary'], config: ['nodeInstallLibrary'] },
  catalog: { host: ['getCatalog', 'catalog'], runtime: ['getNodeInstallCatalog', 'nodeInstallCatalog'], config: ['nodeInstallCatalog'] },
  peers: { host: ['getWorkspacePeers', 'workspacePeers', 'peers'], runtime: ['getNodeInstallPeers', 'nodeInstallPeers'], config: ['nodeInstallPeers'] },
  audit: { host: ['audit', 'writeAudit', 'auditSink'], runtime: ['nodeInstallAudit', 'auditNodeInstall', 'recordNodeInstallAudit'], config: ['nodeInstallAudit'] },
  commitRecord: { host: ['commitInstalledRecord', 'commitRecord'], runtime: ['commitNodeInstallRecord'], config: ['nodeInstallCommitRecord'] },
  commitConsent: { host: ['commitConsent'], runtime: ['commitNodeConsent'], config: ['nodeConsentCommit'] },
  emitEvent: { host: ['emitEvent', 'emitConsentEvent'], runtime: ['emitNodeInstallEvent', 'nodeInstallEmitEvent'], config: ['nodeInstallEmitEvent'] },
  emitNotice: { host: ['emitNotice', 'emit', 'emitNotification'], runtime: ['emitNodeNotice', 'nodeNoticeEmit'], config: ['nodeNoticeEmit'] },
  releaseRule: { host: ['getReleaseRule', 'releaseRule'], runtime: ['getReleaseRule', 'releaseRule', 'nodeReleaseRule'], config: ['nodeReleaseRule', 'releaseRule'] },
  contractReport: { host: ['getContractGateReport', 'contractGateReport'], runtime: ['getContractGateReport', 'contractGateReport', 'nodeContractGateReport'], config: ['nodeContractGateReport', 'contractGateReport'] },
  releaseChecks: { host: ['getReleaseChecks', 'releaseChecks'], runtime: ['getReleaseChecks', 'releaseChecks', 'nodeReleaseChecks'], config: ['nodeReleaseChecks', 'releaseChecks'] },
  contractVersion: { host: ['getContractVersion', 'contractVersion'], runtime: ['getContractVersion', 'contractVersion', 'nodeReleaseContractVersion'], config: ['nodeReleaseContractVersion', 'contractVersion'] },
  releaseHistory: { host: ['getReleaseHistory', 'releaseHistory'], runtime: ['getReleaseHistory', 'nodeReleaseHistory'], config: ['nodeReleaseHistory'] },
  currentRelease: { host: ['getCurrentRelease', 'currentRelease'], runtime: ['getCurrentRelease', 'currentRelease', 'nodeCurrentRelease'], config: ['nodeCurrentRelease'] },
  commitRelease: { host: ['commitRelease'], runtime: ['commitRelease', 'nodeCommitRelease'], config: ['nodeCommitRelease'] },
  guardContext: { host: ['getGuardContext'], runtime: ['getGuardContext', 'nodeGuardContext'], config: ['nodeGuardContext'] },
  now: { host: ['now', 'nowMs'], runtime: ['nodeInstallNow', 'nodeRuntimeNow'], config: ['nodeInstallNow', 'nodeRuntimeNow'] },
  classes: { host: ['classes'], runtime: ['nodeInstallClasses'], config: ['nodeInstallClasses'] },
  limits: { host: ['limits'], runtime: ['nodeInstallLimits'], config: ['nodeInstallLimits'] },
  rate: { host: ['rate'], runtime: ['nodeInstallRate'], config: ['nodeInstallRate'] },
});

function pickFrom(object, keys) {
  for (const key of Array.isArray(keys) ? keys : []) {
    if (hasOwn(object, key) && object[key] !== undefined) return object[key];
  }
  return undefined;
}

function extractSource(spec, hostObjects, runtime, config) {
  for (const host of hostObjects) {
    const value = pickFrom(host, spec.host);
    if (value !== undefined) return value;
  }
  const fromRuntime = pickFrom(runtime, spec.runtime);
  if (fromRuntime !== undefined) return fromRuntime;
  return pickFrom(config, spec.config);
}

async function resolveValue(value, args) {
  if (typeof value === 'function') {
    try {
      return await value(args);
    } catch {
      return undefined;
    }
  }
  return value;
}

async function readArraySource(source) {
  if (source === undefined || source === null) return null;
  const value = typeof source === 'function' ? await source() : source;
  return Array.isArray(value) ? value : null;
}

function wrapActorResolver(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'function') return async () => raw;
  return async (args = {}) => {
    const context = isRecord(args) ? args : {};
    return raw({ ...context, request: stripRequestAuthority(context.request) });
  };
}

function wrapActorContextResolver(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== 'function') return async () => raw;
  return async (args = {}) => {
    const context = isRecord(args) ? args : {};
    return raw({ ...context, request: stripRequestAuthority(context.request) });
  };
}

function wrapOwnerCheck(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'function') return raw;
  return () => raw === true;
}

function wrapRestartGetter(raw) {
  if (typeof raw === 'function') {
    return () => {
      try { return raw() === true; } catch { return false; }
    };
  }
  if (typeof raw === 'boolean' && raw) return () => true;
  return () => false;
}

function wrapTargetGetter(raw) {
  return () => {
    if (typeof raw === 'function') {
      try { return raw(); } catch { return undefined; }
    }
    return raw;
  };
}

function wrapNow(raw) {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw === 'function') return raw;
  return () => raw;
}

function auditSinkOf(raw) {
  if (typeof raw === 'function') return raw;
  if (isRecord(raw) && typeof raw.write === 'function') return raw;
  return undefined;
}

function hookOf(raw) {
  return typeof raw === 'function' ? raw : undefined;
}

function replaceRecordInList(list, previous, next) {
  if (!Array.isArray(list)) throw new Error('node-runtime-wiring: records source is not an array');
  if (next === null || next === undefined) {
    const index = previous ? list.indexOf(previous) : -1;
    if (index < 0) throw new Error('node-runtime-wiring: installed record not found');
    list.splice(index, 1);
    return;
  }
  if (previous === null || previous === undefined) {
    list.push(next);
    return;
  }
  let index = list.indexOf(previous);
  if (index < 0) {
    const key = (record) => (isRecord(record)
      ? [record.workspace, record.uid, record.folder].map((part) => (part === undefined ? '' : String(part))).join('\u0000')
      : '');
    const wanted = key(previous);
    index = list.findIndex((item) => key(item) === wanted);
  }
  if (index < 0) throw new Error('node-runtime-wiring: installed record not found');
  list[index] = next;
}

function replaceConsentInList(list, previous, next) {
  if (!Array.isArray(list)) throw new Error('node-runtime-wiring: consents source is not an array');
  if (previous === null || previous === undefined) {
    list.push(next);
    return;
  }
  let index = list.indexOf(previous);
  if (index < 0) index = list.findIndex((item) => isRecord(item) && item.consentId === previous.consentId);
  if (index < 0) throw new Error('node-runtime-wiring: consent not found');
  list[index] = next;
}

function createSharedCommit({ hook, source, mutate, verify }) {
  return async (meta) => {
    const payload = isRecord(meta) ? meta : {};
    if (hook) {
      const outcome = await hook(payload);
      return outcome;
    }
    const list = await readArraySource(source);
    if (!list) throw new Error('node-runtime-wiring: host source is not writable');
    mutate(list, payload);
    if (typeof source === 'function') {
      /* Функция-источник не должна отдавать копию: иначе коммит не сохранился. */
      const again = await readArraySource(source);
      if (!verify(again, payload)) {
        throw new Error('node-runtime-wiring: host source did not persist commit');
      }
    }
    return true;
  };
}

function createCommitInstalled(sources) {
  const hook = hookOf(sources.commitRecord);
  return createSharedCommit({
    hook,
    source: sources.records,
    mutate: (list, payload) => replaceRecordInList(list, payload.previous ?? null, payload.next ?? null),
    verify: (list, payload) => {
      if (!Array.isArray(list)) return false;
      const next = payload.next ?? null;
      const previous = payload.previous ?? null;
      if (next) return list.includes(next);
      return previous ? !list.includes(previous) : true;
    },
  });
}

function createCommitConsent(sources) {
  const hook = hookOf(sources.commitConsent);
  return createSharedCommit({
    hook,
    source: sources.consents,
    mutate: (list, payload) => replaceConsentInList(list, payload.previous ?? null, payload.next ?? null),
    verify: (list, payload) => Array.isArray(list) && list.includes(payload.next),
  });
}

/**
 * Собрать общий host-контекст из runtime/config/ctx. Чистая функция: только
 * читает переданные объекты, ничего не синтезирует и не пишет.
 */
export function createNodeRuntimeHost({ runtime = null, config = null, ctx = null, options = {} } = {}) {
  const hostObjects = hostObjectsOf({ runtime, config, ctx, options });
  const sources = {};
  for (const [name, spec] of Object.entries(SOURCE_KEYS)) {
    sources[name] = extractSource(spec, hostObjects, runtime, config);
  }
  const host = {
    sources,
    runtimePluginVersion: runtime && isRecord(runtime.plugin) && typeof runtime.plugin.version === 'string'
      ? runtime.plugin.version : undefined,
    target: wrapTargetGetter(sources.target),
    restartRequired: wrapRestartGetter(sources.restartRequired),
    requestRestart: hookOf(sources.requestRestart),
    resolveActor: wrapActorResolver(sources.actor),
    resolveActorContext: wrapActorContextResolver(sources.actorContext),
    isOwner: wrapOwnerCheck(sources.isOwner),
    audit: auditSinkOf(sources.audit),
    now: wrapNow(sources.now),
    emitEvent: hookOf(sources.emitEvent),
    emitNotice: hookOf(sources.emitNotice),
    commitInstalledRecord: createCommitInstalled(sources),
    commitConsent: createCommitConsent(sources),
    commitRelease: hookOf(sources.commitRelease),
  };
  host.hasOwnerCheck = sources.isOwner !== undefined;
  return host;
}

function baseInstallOptions(host) {
  const options = {};
  if (host.now) options.now = host.now;
  if (host.resolveActor) options.resolveActor = host.resolveActor;
  if (host.audit) options.audit = host.audit;
  if (host.sources.records !== undefined) options.installedRecords = host.sources.records;
  if (host.sources.library !== undefined) options.library = host.sources.library;
  if (host.sources.catalog !== undefined) options.catalog = host.sources.catalog;
  if (host.sources.consents !== undefined) options.consents = host.sources.consents;
  if (host.sources.peers !== undefined) options.getWorkspacePeers = host.sources.peers;
  if (host.sources.classes !== undefined) options.classes = host.sources.classes;
  if (host.sources.limits !== undefined) options.limits = host.sources.limits;
  if (host.sources.rate !== undefined) options.rate = host.sources.rate;
  return options;
}

/** 0793: собрать owner consent store из host-источников (ФС ленивая). */
function createOwnerConsentForHost(host) {
  const sources = host.sources;
  const options = {};
  if (host.now) options.now = host.now;
  if (sources.ownerIdentity !== undefined) options.ownerIdentity = sources.ownerIdentity;
  if (sources.ownerConsentDepartmentId !== undefined) options.departmentId = sources.ownerConsentDepartmentId;
  if (sources.ownerConsentPluginVersion !== undefined) options.pluginVersion = sources.ownerConsentPluginVersion;
  else if (host.runtimePluginVersion !== undefined) options.pluginVersion = host.runtimePluginVersion;
  if (sources.artifactSha256 !== undefined) options.artifactSha256 = sources.artifactSha256;
  if (sources.ownerConsentModel !== undefined) options.model = sources.ownerConsentModel;
  if (sources.ownerConsentEstimate !== undefined) options.estimate = sources.ownerConsentEstimate;
  if (sources.ownerConsentStoreFile !== undefined) options.storeFile = sources.ownerConsentStoreFile;
  if (sources.ownerConsentStoreDir !== undefined) options.storeDir = sources.ownerConsentStoreDir;
  if (sources.ownerConsentExisting !== undefined) options.existingInstall = sources.ownerConsentExisting;
  if (sources.ftActive !== undefined) options.ftActive = sources.ftActive;
  if (host.hasOwnerCheck) options.isOwner = host.isOwner;
  return createOwnerConsentStore(options);
}

async function readConsentArray(source) {
  if (source === undefined || source === null) return [];
  try {
    const value = typeof source === 'function' ? await source() : source;
    if (Array.isArray(value)) return value;
    if (isRecord(value)) {
      if (Array.isArray(value.consents)) return value.consents;
      if (Array.isArray(value.items)) return value.items;
    }
  } catch {
    /* host источник недоступен — пустой список, не исключение */
  }
  return [];
}

/** Создать реальные сервисы 0777/0778/0774/0780 на общем host-состоянии. */
export function createNodeRuntimeServices(host) {
  if (!isRecord(host) || !isRecord(host.sources)) {
    throw new Error('node-runtime-wiring: host context is required');
  }
  const ownerConsent = createOwnerConsentForHost(host);
  const explicitConsents = host.sources.consents;
  const combinedConsents = async () => {
    const list = [];
    const seen = new Set();
    const add = (item) => {
      if (!isRecord(item)) return;
      const key = typeof item.consentId === 'string' && item.consentId ? item.consentId : null;
      if (key && seen.has(key)) return;
      if (key) seen.add(key);
      list.push(item);
    };
    for (const item of await readConsentArray(explicitConsents)) add(item);
    for (const item of ownerConsent.listConsents()) add(item);
    return list;
  };
  const shared = { ...baseInstallOptions(host), getConsents: combinedConsents };
  const installService = createNodeInstallService({
    ...shared,
    commitInstalledRecord: host.commitInstalledRecord,
  });
  const consentFlow = createConsentFlow({
    ...(host.now ? { now: host.now } : {}),
    ...(host.audit ? { audit: host.audit } : {}),
    getConsents: combinedConsents,
    ...(host.sources.consents !== undefined ? { consents: host.sources.consents } : {}),
    commitConsent: host.commitConsent,
    ...(host.resolveActorContext ? { resolveActorContext: host.resolveActorContext } : {}),
    ...(host.isOwner ? { isOwner: host.isOwner } : {}),
    ...(host.emitEvent ? { emitEvent: host.emitEvent } : {}),
  });
  const noticeFlow = createNoticeFlow({
    ...(host.now ? { now: host.now } : {}),
    ...(host.audit ? { audit: host.audit } : {}),
    ...(host.resolveActorContext ? { resolveActorContext: host.resolveActorContext } : {}),
    ...(host.emitNotice ? { emit: host.emitNotice } : {}),
  });
  const nodeChangeService = createNodeChangeService({
    ...shared,
    commitInstalledRecord: host.commitInstalledRecord,
  });
  const releaseGate = createReleaseGate({
    ...(host.now ? { now: host.now } : {}),
    ...(host.audit ? { audit: host.audit } : {}),
    ...(host.resolveActor ? { resolveActor: host.resolveActor } : {}),
    ...(host.sources.records !== undefined ? { getInstalledRecords: host.sources.records } : {}),
    getConsents: combinedConsents,
    ...(host.sources.peers !== undefined ? { getWorkspacePeers: host.sources.peers } : {}),
    ...(host.sources.releaseRule !== undefined ? { getReleaseRule: host.sources.releaseRule } : {}),
    ...(host.sources.contractReport !== undefined ? { getContractGateReport: host.sources.contractReport } : {}),
    ...(host.sources.releaseChecks !== undefined ? { getReleaseChecks: host.sources.releaseChecks } : {}),
    ...(host.sources.contractVersion !== undefined ? { getContractVersion: host.sources.contractVersion } : {}),
    ...(host.sources.releaseHistory !== undefined ? { getReleaseHistory: host.sources.releaseHistory } : {}),
    ...(host.sources.currentRelease !== undefined ? { getCurrentRelease: host.sources.currentRelease } : {}),
    ...(host.sources.guardContext !== undefined ? { getGuardContext: host.sources.guardContext } : {}),
    ...(host.sources.classes !== undefined ? { classes: host.sources.classes } : {}),
    ...(host.commitRelease ? { commitRelease: host.commitRelease } : {}),
    installService,
  });
  return { installService, consentFlow, noticeFlow, nodeChangeService, releaseGate, ownerConsent };
}

function attachRuntime(runtime, host, services) {
  const attach = (key, value) => {
    try { runtime[key] = value; } catch { /* runtime может быть заморожен: сервис уже создан */ }
  };
  attach('nodeInstallService', services.installService);
  attach('consentFlow', services.consentFlow);
  attach('noticeFlow', services.noticeFlow);
  attach('nodeChangeService', services.nodeChangeService);
  attach('releaseGate', services.releaseGate);
  /* 0793: owner consent store для API/snapshot и будущего UI 0794. */
  if (services.ownerConsent) {
    attach('ownerConsent', services.ownerConsent);
    attach('getOwnerConsent', () => services.ownerConsent.snapshot());
    attach('getOwnerConsentSnapshot', () => services.ownerConsent.snapshot());
  }
  /*
   * 0793: consents инвентаря/install из store + явного host-источника.
   * Ранее установленный runtime.getInventoryConsents сохраняется в обёртке.
   */
  try {
    const priorGet = runtime.getInventoryConsents;
    const priorArray = runtime.inventoryConsents;
    const priorConsents = runtime.consents;
    const ownerConsent = services.ownerConsent;
    runtime.getInventoryConsents = async () => {
      const list = [];
      const seen = new Set();
      const add = (item) => {
        if (!isRecord(item)) return;
        const key = typeof item.consentId === 'string' && item.consentId ? item.consentId : null;
        if (key && seen.has(key)) return;
        if (key) seen.add(key);
        list.push(item);
      };
      for (const source of [host.sources.consents, priorGet, priorArray, priorConsents]) {
        for (const item of await readConsentArray(source)) add(item);
      }
      if (ownerConsent) {
        for (const item of ownerConsent.listConsents()) add(item);
      }
      return list;
    };
  } catch {
    /* runtime заморожен — сервисы уже получили getConsents напрямую */
  }
  if (host.sources.localTargets !== undefined) {
    const raw = host.sources.localTargets;
    attach('getInventoryLocalTargets', async () => {
      try {
        return typeof raw === 'function' ? await raw() : raw;
      } catch {
        return undefined;
      }
    });
  }
  /*
   * Target и restart — только host-источники. Геттер всегда отвечает
   * честно: без target панель получит target-not-allowed; флага restart нет —
   * false. Хук перезапуска не выдумывается: его даёт только host.
   */
  attach('getNodeInstallPanelTarget', () => host.target());
  try { runtime.nodeInstallPanelTarget = host.target(); } catch { /* заморожен */ }
  attach('getNodeInstallRestartRequired', () => host.restartRequired());
  try { runtime.nodeInstallRestartRequired = () => host.restartRequired(); } catch { /* заморожен */ }
  if (host.requestRestart) attach('requestNodeInstallRestart', host.requestRestart);
}

function warn(ctx, message) {
  try {
    if (ctx && ctx.logger && typeof ctx.logger.warn === 'function') {
      ctx.logger.warn('[dsh-project-graph] ' + message);
    } else {
      console.warn('[dsh-project-graph] ' + message);
    }
  } catch {
    /* журнал не имеет права ломать apply */
  }
}

function provideAll(ctx, services) {
  let provide;
  try {
    provide = ctx && typeof ctx.provide === 'function' ? ctx.provide.bind(ctx) : undefined;
  } catch {
    /* Cordis ctx может бросить на чтении неизвестного свойства: не роняем apply */
    provide = undefined;
  }
  if (!provide) return [];
  const entries = [
    [NODE_INSTALL_SERVICE, services.installService],
    [NODE_CHANGE_SERVICE, services.nodeChangeService],
    [NODE_RELEASE_SERVICE, services.releaseGate],
  ];
  const handles = [];
  for (const [name, service] of entries) {
    try {
      handles.push({ name, dispose: provide(name, service) });
    } catch (error) {
      const message = error && error.message ? error.message : String(error);
      warn(ctx, name + ' was not registered: ' + message);
    }
  }
  return handles;
}

/**
 * Подключить сервисы 0777–0780 к runtime и Cordis. Не роняет apply при
 * отказе provide (warn) и не создаёт дубль при повторном вызове на том же
 * runtime. Второй аргумент — runtime, третий — config; ctx нужен для
 * ctx.provide и ctx.get('nodeInstallHost').
 */
export function registerNodeRuntimeWiring(ctx, runtime, config = {}, options = {}) {
  const targetRuntime = isRecord(runtime) ? runtime : {};
  const existing = isRecord(targetRuntime) ? wiringByRuntime.get(targetRuntime) : undefined;
  if (existing) {
    existing.handles = existing.handles.length > 0 ? existing.handles : provideAll(ctx, existing.services);
    return existing;
  }
  const host = createNodeRuntimeHost({ runtime: targetRuntime, config, ctx, options });
  const services = createNodeRuntimeServices(host);
  attachRuntime(targetRuntime, host, services);
  const handles = provideAll(ctx, services);
  const wiring = {
    runtime: targetRuntime,
    host,
    services,
    handles,
    target: host.target,
    restartRequired: host.restartRequired,
    requestRestart: host.requestRestart,
  };
  wiringByRuntime.set(targetRuntime, wiring);
  return wiring;
}

export const wireNodeRuntime = registerNodeRuntimeWiring;
export default registerNodeRuntimeWiring;
