/**
 * Generic install standard: pure artifacts (задание 0777, Structure 1.1.0).
 *
 * Валидация и сборка install-card, install-note, department/library input,
 * baseline и installed record; doctor/needs-peer и class/override-диагностика.
 * Без ФС, сети и записи; использует примитивы lib/node-install-core.js.
 */
import {
  artifactSha256,
  baselineSha256,
  canonicalJson,
  sha256Hex,
  templateSha256,
} from './node-inventory.js';
import { NODE_CLASSES, nodeClassOf } from './node-classes.js';
import {
  CONTROL_RE,
  INSTALL_CONTRACT,
  INSTALL_ERRORS,
  INSTALL_SOURCES,
  OVERRIDABLE_NODE_FIELDS,
  TEXT_CONTROL_RE,
  clone,
  contractSha256,
  effectiveNodeConfigs,
  installNoteIdOf,
  isRecord,
  nonEmpty,
  normalizeFolder,
  normalizeUid,
  semverOf,
  shaOf,
  slugOf,
  sourceRequiresFolderUid,
} from './node-install-core.js';

const CAPABILITY_SET = new Set(['template', 'analysis', 'notice', 'automation']);
const INSTALL_CARD_REQUIRED = [
  'plugin', 'package', 'version', 'artifactUrl', 'artifactSha256', 'engines',
  'structureContract', 'capabilities', 'requires', 'lifecycle',
];
const REQUIRES_GRAPH_RE = /^>=1\.1\.0 <2\.0\.0$/u;
const REQUIRES_DSH_RE = /^>=0\.2\.2-rc\.5 <0\.4\.0$/u;

export function validateWorkspaceRequirements(value) {
  const errors = [];
  if (!isRecord(value)) return { ok: false, errors: ['workspaceRequirements'] };
  for (const key of ['curator', 'skillCritic', 'auditor']) {
    if (!isRecord(value[key])) {
      errors.push('workspaceRequirements.' + key);
      continue;
    }
    const item = value[key];
    for (const field of Object.keys(item)) {
      const allowed = key === 'curator' ? ['required', 'peer', 'autoCreate'] : ['external', 'autoCreate'];
      if (!allowed.includes(field)) errors.push('workspaceRequirements.' + key + '.' + field);
    }
    if (key === 'curator') {
      if (item.required !== true) errors.push('workspaceRequirements.curator.required');
      if (item.peer !== true) errors.push('workspaceRequirements.curator.peer');
      if (item.autoCreate !== false) errors.push('workspaceRequirements.curator.autoCreate');
    } else {
      if (item.external !== true) errors.push('workspaceRequirements.' + key + '.external');
      if (item.autoCreate !== false) errors.push('workspaceRequirements.' + key + '.autoCreate');
    }
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

export function validateRequires(value, options = {}) {
  const requireDsh = options.requireDsh !== false;
  const errors = [];
  if (!isRecord(value)) return { ok: false, errors: ['requires'] };
  if (!(typeof value['dsh-project-graph'] === 'string' && REQUIRES_GRAPH_RE.test(value['dsh-project-graph']))) {
    errors.push('requires.dsh-project-graph');
  }
  if (requireDsh && !(typeof value.dsh === 'string' && REQUIRES_DSH_RE.test(value.dsh))) {
    errors.push('requires.dsh');
  }
  if (value.dsh !== undefined && !(typeof value.dsh === 'string' && REQUIRES_DSH_RE.test(value.dsh))) {
    errors.push('requires.dsh');
  }
  for (const [key, item] of Object.entries(value)) {
    if (key === 'dsh-project-graph' || key === 'dsh') continue;
    if (typeof item !== 'string' || item.length === 0) errors.push('requires.' + key);
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

/** Проверка install-card по схеме 1.1.0 (без ФС/сети). */
export function validateInstallCard(card) {
  const errors = [];
  if (!isRecord(card)) return { ok: false, errors: ['card'] };
  for (const key of INSTALL_CARD_REQUIRED) {
    if (!Object.hasOwn(card, key)) errors.push('required:' + key);
  }
  for (const key of Object.keys(card)) {
    if (!INSTALL_CARD_REQUIRED.includes(key)) errors.push('unexpected:' + key);
  }
  if (!slugOf(card.plugin)) errors.push('plugin');
  if (!nonEmpty(card.package)) errors.push('package');
  if (!semverOf(card.version)) errors.push('version');
  if (!(typeof card.artifactUrl === 'string' && /^https?:\/\/\S+$/u.test(card.artifactUrl))) errors.push('artifactUrl');
  if (!shaOf(card.artifactSha256)) errors.push('artifactSha256');
  if (card.structureContract !== 1) errors.push('structureContract');
  if (!Array.isArray(card.capabilities) || card.capabilities.length === 0
    || new Set(card.capabilities).size !== card.capabilities.length
    || card.capabilities.some((item) => !CAPABILITY_SET.has(item))) {
    errors.push('capabilities');
  }
  errors.push(...validateRequires(card.requires, { requireDsh: false }).errors);
  if (!isRecord(card.engines) || card.engines.dsh !== '>=0.2.2-rc.5 <0.4.0') errors.push('engines.dsh');
  if (isRecord(card.engines)) {
    for (const key of Object.keys(card.engines)) {
      if (!['dsh', 'node'].includes(key)) errors.push('engines.' + key);
    }
    if (card.engines.node !== undefined && !nonEmpty(card.engines.node)) errors.push('engines.node');
  }
  if (!isRecord(card.lifecycle) || !nonEmpty(card.lifecycle.link)) errors.push('lifecycle.link');
  if (isRecord(card.lifecycle)) {
    for (const key of Object.keys(card.lifecycle)) {
      if (key !== 'link') errors.push('lifecycle.' + key);
    }
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

/** Построить install-card из полей department/library; вернуть {ok, card}. */
export function buildInstallCard(input) {
  const source = isRecord(input) ? input : {};
  let artifactDigest = null;
  if (source.artifact !== undefined && source.artifact !== null) {
    try { artifactDigest = artifactSha256(source.artifact); } catch { artifactDigest = null; }
  }
  const provided = shaOf(source.artifactSha256);
  if (provided) artifactDigest = provided;
  const engines = isRecord(source.engines) ? source.engines : {};
  const card = {
    plugin: source.plugin,
    package: source.package,
    version: source.version,
    artifactUrl: source.artifactUrl,
    artifactSha256: artifactDigest,
    engines: {
      dsh: engines.dsh === undefined ? '>=0.2.2-rc.5 <0.4.0' : engines.dsh,
      ...(engines.node !== undefined ? { node: engines.node } : {}),
    },
    structureContract: 1,
    capabilities: Array.isArray(source.capabilities) ? [...source.capabilities] : ['template'],
    requires: isRecord(source.requires)
      ? { ...source.requires }
      : { 'dsh-project-graph': '>=1.1.0 <2.0.0', dsh: '>=0.2.2-rc.5 <0.4.0' },
    lifecycle: isRecord(source.lifecycle) ? { link: source.lifecycle.link } : { link: source.lifecycleLink },
  };
  const check = validateInstallCard(card);
  return check.ok ? { ok: true, card, errors: [] } : { ok: false, card: null, errors: check.errors };
}

/* ------------------------------------------------------------------ */
/* Department/library input и install-note                             */
/* ------------------------------------------------------------------ */

function normalizeTemplateNode(raw) {
  if (!isRecord(raw)) return { ok: false, node: null, errors: ['template.node'] };
  const errors = [];
  const id = slugOf(raw.id ?? raw.nodeId);
  const classId = slugOf(raw.classId);
  const role = slugOf(raw.role);
  const prompt = nonEmpty(raw.prompt);
  const model = nonEmpty(raw.model);
  const agentPreset = nonEmpty(raw.agentPreset);
  if (!id) errors.push('template.node.id');
  if (!classId) errors.push('template.node.classId');
  if (!role) errors.push('template.node.role');
  if (!prompt) errors.push('template.node.prompt');
  else if (TEXT_CONTROL_RE.test(prompt)) errors.push('template.node.prompt.control');
  if (!model) errors.push('template.node.model');
  if (!agentPreset) errors.push('template.node.agentPreset');
  if (errors.length > 0) return { ok: false, node: null, errors };
  const node = { id, classId, role, prompt, model, agentPreset };
  if (nonEmpty(raw.provider)) node.provider = raw.provider;
  return { ok: true, node, errors: [] };
}

function normalizeSessions(source, nodes) {
  if (Array.isArray(source.sessions)) {
    const sessions = [];
    for (const item of source.sessions) {
      if (!isRecord(item)) return null;
      if (!slugOf(item.nodeId) || !nonEmpty(item.preset)) return null;
      const session = { nodeId: item.nodeId, preset: item.preset };
      if (item.readOnly !== undefined) {
        if (typeof item.readOnly !== 'boolean') return null;
        session.readOnly = item.readOnly;
      }
      sessions.push(session);
    }
    return sessions.length > 0 ? sessions : null;
  }
  return nodes.map((node) => ({
    nodeId: node.id,
    preset: node.agentPreset,
    ...(node.agentPreset === 'readOnly' ? { readOnly: true } : {}),
  }));
}

function normalizeStringList(value, fallback) {
  const list = Array.isArray(value) ? value : fallback;
  if (!Array.isArray(list) || list.length === 0) return null;
  if (list.some((item) => typeof item !== 'string' || item.length === 0)) return null;
  if (new Set(list).size !== list.length) return null;
  return [...list];
}

/**
 * Нормализовать department/library entry в форму install standard.
 * Принимает department schema-подобный объект, library entry с template
 * или одиночную node-entry. Возвращает {ok, department, errors}.
 */
export function normalizeDepartmentInput(input) {
  const source = isRecord(input) ? input : {};
  const errors = [];
  const departmentId = slugOf(source.departmentId);
  const departmentVersion = semverOf(source.departmentVersion ?? source.version);
  if (!departmentId) errors.push('departmentId');
  if (!departmentVersion) errors.push('departmentVersion');

  const rawTemplate = isRecord(source.template) ? source.template : null;
  let rawNodes = [];
  let edges = [];
  if (rawTemplate && Array.isArray(rawTemplate.nodes)) {
    rawNodes = rawTemplate.nodes;
    edges = Array.isArray(rawTemplate.edges) ? rawTemplate.edges : [];
  } else if (Array.isArray(source.nodes)) {
    rawNodes = source.nodes;
    edges = Array.isArray(source.edges) ? source.edges : [];
  } else if (nonEmpty(source.nodeId) || slugOf(source.id)) {
    rawNodes = [source];
    edges = [];
  }
  if (rawNodes.length === 0) errors.push('template.nodes');
  const template = { nodes: clone(rawNodes), edges: clone(edges) };
  let templateDigest = null;
  if (rawNodes.length > 0) {
    try { templateDigest = templateSha256(template); } catch { errors.push('template'); }
  }
  const providedTemplate = nonEmpty(source.templateSha256);
  if (providedTemplate) {
    if (!shaOf(providedTemplate)) errors.push('templateSha256');
    else if (templateDigest && templateDigest !== providedTemplate) errors.push('templateSha256');
    else templateDigest = providedTemplate;
  }
  if (!templateDigest) errors.push('templateSha256');

  let artifactDigest = null;
  if (source.artifact !== undefined && source.artifact !== null) {
    try { artifactDigest = artifactSha256(source.artifact); } catch { errors.push('artifact'); }
  }
  const providedArtifact = nonEmpty(source.artifactSha256);
  if (providedArtifact) {
    if (!shaOf(providedArtifact)) errors.push('artifactSha256');
    else if (artifactDigest && artifactDigest !== providedArtifact) errors.push('artifactSha256');
    else artifactDigest = providedArtifact;
  }
  if (!artifactDigest) errors.push('artifactSha256');

  const nodes = [];
  const seenNodes = new Set();
  for (const raw of rawNodes) {
    const normalized = normalizeTemplateNode(raw);
    if (!normalized.ok) {
      errors.push(...normalized.errors);
      continue;
    }
    if (seenNodes.has(normalized.node.id)) errors.push('template.nodes.duplicate-id');
    seenNodes.add(normalized.node.id);
    nodes.push(normalized.node);
  }

  const capabilities = normalizeStringList(source.capabilities, ['template']);
  if (!capabilities || capabilities.some((item) => !CAPABILITY_SET.has(item))) errors.push('capabilities');

  const requires = isRecord(source.requires)
    ? { ...source.requires }
    : { 'dsh-project-graph': '>=1.1.0 <2.0.0', dsh: '>=0.2.2-rc.5 <0.4.0' };
  errors.push(...validateRequires(requires, { requireDsh: true }).errors);

  const requirementsCheck = validateWorkspaceRequirements(source.workspaceRequirements);
  if (!requirementsCheck.ok) {
    errors.push('workspaceRequirements');
    errors.push(...requirementsCheck.errors);
  }

  const pluginVersion = semverOf(source.pluginVersion ?? departmentVersion);
  if (!pluginVersion) errors.push('pluginVersion');

  let installCard = null;
  if (isRecord(source.installCard)) {
    const cardCheck = validateInstallCard(source.installCard);
    if (!cardCheck.ok) errors.push('installCard');
    else {
      installCard = clone(source.installCard);
      if (installCard.version !== pluginVersion) errors.push('installCard.version');
      if (artifactDigest && installCard.artifactSha256 !== artifactDigest) errors.push('installCard.artifactSha256');
    }
  } else {
    const built = buildInstallCard({
      plugin: nonEmpty(source.plugin) || departmentId,
      package: nonEmpty(source.package) || (departmentId ? 'dsh-plugin-' + departmentId : undefined),
      version: pluginVersion,
      artifactUrl: nonEmpty(source.artifactUrl),
      artifactSha256: artifactDigest,
      engines: isRecord(source.engines) ? source.engines : undefined,
      capabilities,
      requires,
      lifecycleLink: nonEmpty(source.lifecycleLink)
        || (isRecord(source.lifecycle) ? nonEmpty(source.lifecycle.link) : null),
    });
    if (!built.ok) errors.push('installCard');
    else installCard = built.card;
  }

  let installNote = null;
  if (source.installNote !== undefined && source.installNote !== null) {
    const noteCheck = validateInstallNote(source.installNote);
    if (!noteCheck.ok) errors.push('installNote');
    else installNote = clone(source.installNote);
  }

  const sessions = normalizeSessions(source, nodes);
  if (!sessions) errors.push('sessions');
  const presets = normalizeStringList(source.presets, [...new Set(nodes.map((node) => node.agentPreset))]);
  if (!presets) errors.push('presets');
  const guardsPaths = Array.isArray(source.guards)
    ? source.guards.flatMap((guard) => (isRecord(guard) && Array.isArray(guard.protectedPaths) ? guard.protectedPaths : []))
    : [];
  const guardedPaths = normalizeStringList(
    source.guardedPaths,
    guardsPaths.length > 0 ? [...new Set(guardsPaths)] : ['skills/**'],
  );
  if (!guardedPaths) errors.push('guardedPaths');
  let orchestrator = nonEmpty(source.orchestrator);
  if (!orchestrator) {
    const preferred = nodes.find((node) => node.role === 'coordinator' || node.classId === 'coordinator')
      || nodes.find((node) => node.classId === 'orchestrator')
      || nodes[0];
    orchestrator = preferred ? preferred.id : null;
  }
  if (!orchestrator) errors.push('orchestrator');

  return {
    ok: errors.length === 0,
    errors: [...new Set(errors)],
    department: errors.length === 0 ? {
      departmentId,
      departmentVersion,
      pluginVersion,
      template,
      templateSha256: templateDigest,
      nodes,
      artifactSha256: artifactDigest,
      capabilities,
      requires,
      workspaceRequirements: clone(source.workspaceRequirements),
      installCard,
      installNote,
      sessions,
      presets,
      guardedPaths,
      orchestrator,
    } : null,
  };
}

/** Построить install-note по схеме 1.1.0 (folder/uid обязательны в note). */
export function buildInstallNote(input) {
  const source = isRecord(input) ? input : {};
  const folderResult = normalizeFolder(source.folder);
  if (!folderResult.ok) throw new TypeError('buildInstallNote: нужен относительный folder');
  const uidResult = normalizeUid(source.uid);
  if (!uidResult.ok) throw new TypeError('buildInstallNote: нужен стабильный uid');
  const departmentId = slugOf(source.departmentId);
  const departmentVersion = semverOf(source.departmentVersion);
  const pluginVersion = semverOf(source.pluginVersion ?? source.departmentVersion);
  const artifactSha = shaOf(source.artifactSha256);
  const templateSha = shaOf(source.templateSha256);
  if (!departmentId || !departmentVersion || !pluginVersion || !artifactSha || !templateSha) {
    throw new TypeError('buildInstallNote: неполные identity/hash поля');
  }
  const requires = isRecord(source.requires)
    ? { ...source.requires }
    : { 'dsh-project-graph': '>=1.1.0 <2.0.0', dsh: '>=0.2.2-rc.5 <0.4.0' };
  if (!validateRequires(requires, { requireDsh: true }).ok) throw new TypeError('buildInstallNote: requires');
  const capabilities = Array.isArray(source.capabilities) ? [...source.capabilities] : ['template'];
  if (capabilities.length === 0 || capabilities.some((item) => !CAPABILITY_SET.has(item))) {
    throw new TypeError('buildInstallNote: capabilities');
  }
  const nodes = (Array.isArray(source.nodes) ? source.nodes : []).map((node) => {
    const normalized = normalizeTemplateNode(node);
    if (!normalized.ok) throw new TypeError('buildInstallNote: node');
    return {
      id: normalized.node.id,
      classId: normalized.node.classId,
      role: normalized.node.role,
      prompt: normalized.node.prompt,
      model: normalized.node.model,
      agentPreset: normalized.node.agentPreset,
    };
  });
  if (nodes.length === 0) throw new TypeError('buildInstallNote: nodes');
  const requirements = validateWorkspaceRequirements(source.workspaceRequirements);
  if (!requirements.ok) throw new TypeError('buildInstallNote: workspaceRequirements');
  const sessions = normalizeSessions(source, nodes);
  if (!sessions) throw new TypeError('buildInstallNote: sessions');
  const presets = normalizeStringList(source.presets, [...new Set(nodes.map((node) => node.agentPreset))]);
  const guardedPaths = normalizeStringList(source.guardedPaths, ['skills/**']);
  const orchestrator = nonEmpty(source.orchestrator) || nodes[0].id;
  if (!presets || !guardedPaths || !orchestrator) throw new TypeError('buildInstallNote: sessions/presets/paths');
  const note = {
    installNoteId: installNoteIdOf({ departmentId, departmentVersion, artifactSha256: artifactSha, structureContract: 1 }),
    departmentId,
    departmentVersion,
    pluginVersion,
    artifactSha256: artifactSha,
    templateSha256: templateSha,
    structureContract: 1,
    requires,
    capabilities,
    nodes,
    folder: folderResult.folder,
    uid: uidResult.uid,
    orchestrator,
    sessions,
    presets,
    guardedPaths,
    workspaceRequirements: clone(source.workspaceRequirements),
  };
  if (nonEmpty(source.consentId)) note.consentId = source.consentId;
  return note;
}

/** Проверка install-note по схеме 1.1.0 (без ФС/сети). */
export function validateInstallNote(note) {
  const errors = [];
  if (!isRecord(note)) return { ok: false, errors: ['note'] };
  const required = [
    'installNoteId', 'departmentId', 'departmentVersion', 'pluginVersion',
    'artifactSha256', 'templateSha256', 'structureContract', 'requires',
    'capabilities', 'nodes', 'folder', 'uid', 'orchestrator', 'sessions',
    'presets', 'guardedPaths', 'workspaceRequirements',
  ];
  const allowed = new Set([...required, 'consentId']);
  for (const key of required) {
    if (!Object.hasOwn(note, key)) errors.push('required:' + key);
  }
  for (const key of Object.keys(note)) {
    if (!allowed.has(key)) errors.push('unexpected:' + key);
  }
  if (!shaOf(note.installNoteId)) errors.push('installNoteId');
  if (!slugOf(note.departmentId)) errors.push('departmentId');
  if (!semverOf(note.departmentVersion)) errors.push('departmentVersion');
  if (!semverOf(note.pluginVersion)) errors.push('pluginVersion');
  if (!shaOf(note.artifactSha256)) errors.push('artifactSha256');
  if (!shaOf(note.templateSha256)) errors.push('templateSha256');
  if (note.structureContract !== 1) errors.push('structureContract');
  errors.push(...validateRequires(note.requires, { requireDsh: true }).errors);
  if (!Array.isArray(note.capabilities) || note.capabilities.length === 0
    || note.capabilities.some((item) => !CAPABILITY_SET.has(item))) errors.push('capabilities');
  if (!Array.isArray(note.nodes) || note.nodes.length === 0) errors.push('nodes');
  else {
    for (const node of note.nodes) {
      if (!isRecord(node)) { errors.push('nodes.node'); continue; }
      for (const field of ['id', 'classId', 'role']) if (!slugOf(node[field])) errors.push('nodes.' + field);
      for (const field of ['prompt', 'model', 'agentPreset']) if (!nonEmpty(node[field])) errors.push('nodes.' + field);
      for (const key of Object.keys(node)) {
        if (!['id', 'classId', 'role', 'prompt', 'model', 'agentPreset'].includes(key)) errors.push('nodes.unexpected');
      }
    }
  }
  if (typeof note.folder !== 'string' || !/^(?![A-Za-z]:)(?!\/).+$/u.test(note.folder)) errors.push('folder');
  if (!nonEmpty(note.uid)) errors.push('uid');
  if (!nonEmpty(note.orchestrator)) errors.push('orchestrator');
  if (!Array.isArray(note.sessions) || note.sessions.length === 0) errors.push('sessions');
  else {
    for (const session of note.sessions) {
      if (!isRecord(session) || !slugOf(session.nodeId) || !nonEmpty(session.preset)) errors.push('sessions.item');
      else if (session.readOnly !== undefined && typeof session.readOnly !== 'boolean') errors.push('sessions.readOnly');
      else if (Object.keys(session).some((key) => !['nodeId', 'preset', 'readOnly'].includes(key))) errors.push('sessions.unexpected');
    }
  }
  for (const field of ['presets', 'guardedPaths']) {
    if (!Array.isArray(note[field]) || note[field].length === 0
      || new Set(note[field]).size !== note[field].length
      || note[field].some((item) => !nonEmpty(item))) errors.push(field);
  }
  errors.push(...validateWorkspaceRequirements(note.workspaceRequirements).errors);
  if (note.consentId !== undefined && !nonEmpty(note.consentId)) errors.push('consentId');
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

/* ------------------------------------------------------------------ */
/* baseline + installed record                                         */
/* ------------------------------------------------------------------ */

/** Immutable source baseline с отдельным digest; sha256 не входит в свой digest. */
export function buildBaseline(input) {
  const source = isRecord(input) ? input : {};
  const departmentId = slugOf(source.departmentId);
  const departmentVersion = semverOf(source.departmentVersion);
  const artifactSha = shaOf(source.artifactSha256);
  const templateSha = shaOf(source.templateSha256);
  if (!departmentId || !departmentVersion || !artifactSha || !templateSha) {
    throw new TypeError('buildBaseline: неполные identity/hash поля');
  }
  const contract = nonEmpty(source.contract) || INSTALL_CONTRACT;
  const structureContract = source.structureContract === undefined ? 1 : source.structureContract;
  const core = {
    departmentId,
    departmentVersion,
    contract,
    structureContract,
    artifactSha256: artifactSha,
    templateSha256: templateSha,
    contractSha256: contractSha256(contract, structureContract),
    template: clone(isRecord(source.template) ? source.template : { nodes: [], edges: [] }),
    nodes: clone(Array.isArray(source.nodes) ? source.nodes : []),
  };
  if (nonEmpty(source.pluginVersion)) core.pluginVersion = source.pluginVersion;
  if (nonEmpty(source.consentId)) core.consentId = source.consentId;
  if (nonEmpty(source.source)) core.source = source.source;
  return { ...core, sha256: baselineSha256(core) };
}

/** Проверка installed record по схеме 1.1.0 + additive folder/uid rule. */
export function validateInstalledRecord(record) {
  const errors = [];
  if (!isRecord(record)) return { ok: false, errors: ['record'] };
  const required = [
    'plugin', 'version', 'artifactSha256', 'templateSha256', 'contract',
    'structureContract', 'baseline', 'overrides', 'consentId', 'status',
    'needsPeer', 'workspaceRequirements', 'workspace', 'source', 'installedAt', 'updatedAt',
  ];
  const allowed = new Set([...required, 'folder', 'uid']);
  for (const key of required) {
    if (!Object.hasOwn(record, key)) errors.push('required:' + key);
  }
  for (const key of Object.keys(record)) {
    if (!allowed.has(key)) errors.push('unexpected:' + key);
  }
  if (!nonEmpty(record.plugin)) errors.push('plugin');
  if (!semverOf(record.version)) errors.push('version');
  if (!shaOf(record.artifactSha256)) errors.push('artifactSha256');
  if (!shaOf(record.templateSha256)) errors.push('templateSha256');
  if (!nonEmpty(record.contract)) errors.push('contract');
  if (record.structureContract !== 1) errors.push('structureContract');
  if (!isRecord(record.baseline)) errors.push('baseline');
  if (!isRecord(record.overrides)) errors.push('overrides');
  if (!nonEmpty(record.consentId)) errors.push('consentId');
  if (!['pending', 'installed', 'disabled', 'removed'].includes(record.status)) errors.push('status');
  if (typeof record.needsPeer !== 'boolean') errors.push('needsPeer');
  errors.push(...validateWorkspaceRequirements(record.workspaceRequirements).errors);
  if (!nonEmpty(record.workspace)) errors.push('workspace');
  if (!INSTALL_SOURCES.includes(record.source)) errors.push('source');
  if (!isTimeValue(record.installedAt)) errors.push('installedAt');
  if (!isTimeValue(record.updatedAt)) errors.push('updatedAt');
  const requiresIds = sourceRequiresFolderUid(record.source);
  if (record.folder === undefined) {
    if (requiresIds) errors.push('required:folder');
  } else if (!normalizeFolder(record.folder).ok) {
    errors.push('folder');
  }
  if (record.uid === undefined) {
    if (requiresIds) errors.push('required:uid');
  } else if (!normalizeUid(record.uid).ok) {
    errors.push('uid');
  }
  return { ok: errors.length === 0, errors: [...new Set(errors)] };
}

function isTimeValue(value) {
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u.test(value)
    && Number.isFinite(Date.parse(value));
}

/* ------------------------------------------------------------------ */
/* Doctor / needs-peer / class mapping                                 */
/* ------------------------------------------------------------------ */

export function workspaceNeedsPeer(requirements, peers) {
  const requirementsCheck = validateWorkspaceRequirements(requirements);
  const peerState = isRecord(peers) ? peers : {};
  const missing = [];
  if (!requirementsCheck.ok) missing.push('workspaceRequirements');
  if (peerState.curator !== true) missing.push('curator');
  if (peerState.skillCritic !== true) missing.push('skillCritic');
  if (peerState.auditor !== true) missing.push('auditor');
  return { needsPeer: missing.length > 0, missing, requirementsOk: requirementsCheck.ok };
}

/**
 * Read-only анализ installed record: схема 1.1.0, workspaceRequirements/peers,
 * class mapping effective-узлов, overrides/provenance drift.
 */
export function analyzeInstalledRecord(record, options = {}) {
  const classes = isRecord(options.classes) ? options.classes : NODE_CLASSES;
  const peers = isRecord(options.peers) ? options.peers : {};
  const problems = [];
  const recordCheck = validateInstalledRecord(record);
  if (!recordCheck.ok) problems.push({ code: INSTALL_ERRORS.REQUEST_INVALID, detail: recordCheck.errors });
  const requirements = workspaceNeedsPeer(record && record.workspaceRequirements, peers);
  const needsPeer = requirements.needsPeer;
  const baseNodes = isRecord(record) && isRecord(record.baseline) && Array.isArray(record.baseline.nodes)
    ? record.baseline.nodes
    : [];
  const baseIds = new Set(baseNodes.filter((node) => isRecord(node) && nonEmpty(node.id)).map((node) => node.id));
  const overrides = isRecord(record) && isRecord(record.overrides) ? record.overrides : {};
  const overrideNodes = isRecord(overrides.nodes) ? overrides.nodes : {};
  const provenance = isRecord(overrides.provenance) && isRecord(overrides.provenance.nodes)
    ? overrides.provenance.nodes
    : {};
  for (const [nodeId, fields] of Object.entries(overrideNodes)) {
    if (!baseIds.has(nodeId)) problems.push({ code: INSTALL_ERRORS.OVERRIDE_ORPHAN, nodeId });
    if (!isRecord(fields)) continue;
    for (const [field, value] of Object.entries(fields)) {
      if (!OVERRIDABLE_NODE_FIELDS.includes(field)) {
        problems.push({ code: INSTALL_ERRORS.OVERRIDE_INVALID, nodeId, field });
        continue;
      }
      const meta = isRecord(provenance[nodeId]) ? provenance[nodeId][field] : null;
      if (!isRecord(meta)) {
        problems.push({ code: INSTALL_ERRORS.OVERRIDE_PROVENANCE_MISSING, nodeId, field });
      } else if (meta.sha256 !== sha256Hex(canonicalJson(value))) {
        problems.push({ code: INSTALL_ERRORS.OVERRIDE_DRIFT, nodeId, field });
      }
    }
  }
  const effective = effectiveNodeConfigs(baseNodes, overrides);
  for (const node of effective) {
    if (!isRecord(node) || !slugOf(node.id)) continue;
    const classId = slugOf(node.classId);
    if (!classId || !Object.hasOwn(classes, classId)) {
      problems.push({ code: INSTALL_ERRORS.CLASS_UNKNOWN, nodeId: node.id });
      continue;
    }
    const mapping = nodeClassOf({
      role: typeof node.role === 'string' ? node.role : '',
      type: classId,
      kind: classId,
    });
    if (mapping.ok && mapping.classId !== classId) {
      problems.push({ code: INSTALL_ERRORS.CLASS_MISMATCH, nodeId: node.id });
    }
  }
  return {
    ok: problems.length === 0 && !needsPeer,
    needsPeer,
    missingPeers: requirements.missing,
    problems,
    effectiveNodes: effective,
  };
}
