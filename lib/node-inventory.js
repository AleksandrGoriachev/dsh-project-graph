/**
 * Read-only inventory библиотечных узлов Structure 1.1.0 (задание 0772).
 *
 * Модуль чистый: ни файловой системы, ни сети, ни записи. Он получает уже
 * прочитанное host-состояние (library entries, installed records, каталог
 * провайдеров/моделей и реестр классов) и собирает снимок по контрактной
 * схеме `node-inventory.schema.json`.
 *
 * Границы:
 * - effective-конфигурация = library entry + baseline + overrides; поля
 *   перезаписываются точечно, baseline и overrides не смешиваются с identity;
 * - provider resolution строгий: явный provider → единственный доступный
 *   провайдер модели → `model-ambiguous`/`model-unresolved`/`model-unavailable`,
 *   без выбора по умолчанию и без fallback на другую модель;
 * - `classId` выводится через реестр классов, не через display-роль; явный
 *   declared-класс авторитетен, но расхождение с выводом — `class-mismatch`
 *   и `evaluable:false`;
 * - nodeRef-поля выдаются только у evaluable-узла; prompt-содержимое в
 *   inventory не попадает никогда — только `promptSha256`;
 * - `configSha256` — канонический effective config, `baselineSha256` —
 *   отдельный снимок baseline; равенство между ними не требуется.
 */
import crypto from 'node:crypto';
import { NODE_CLASSES, nodeClassOf } from './node-classes.js';

const SLUG_RE = /^[a-z][a-z0-9-]*$/u;
const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/u;
const SHA_RE = /^[a-f0-9]{64}$/u;

const NODE_FIELDS = [
  'classId', 'role', 'prompt', 'model', 'provider', 'agentPreset',
  'artifactSha256', 'templateSha256',
];

const NODE_REF_REQUIRED = [
  'workspace', 'departmentId', 'departmentVersion', 'nodeId', 'classId',
  'provider', 'model', 'agentPreset', 'promptSha256', 'templateSha256',
  'artifactSha256', 'configSha256',
];

export const MODEL_STATUSES = Object.freeze([
  'resolved', 'no-model', 'model-ambiguous', 'model-unresolved', 'model-unavailable',
]);

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Непустая строка как есть; пробелы не нормализуются (prompt без нормализации). */
function nonEmpty(value) {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function slugOf(value) {
  return typeof value === 'string' && SLUG_RE.test(value) ? value : null;
}

function semverOf(value) {
  return typeof value === 'string' && SEMVER_RE.test(value) ? value : null;
}

function shaOf(value) {
  return typeof value === 'string' && SHA_RE.test(value) ? value : null;
}

/** Канонизация JSON: ключи объектов по возрастанию, пробелов нет. */
function canonicalize(value) {
  if (value === null) return null;
  if (Array.isArray(value)) {
    return value.map((item) => (item === undefined ? null : canonicalize(item)));
  }
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('canonicalJson: нечисловое число');
    return value;
  }
  if (typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value).sort()) {
      const item = value[key];
      if (item === undefined) continue;
      result[key] = canonicalize(item);
    }
    return result;
  }
  throw new TypeError('canonicalJson: неподдерживаемый тип ' + typeof value);
}

/** Канонический JSON без пробелов; объекты сортируются рекурсивно. */
export function canonicalJson(value) {
  return JSON.stringify(canonicalize(value));
}

/** SHA-256 нижним hex: Buffer/Uint8Array — сырые байты, строка — UTF-8. */
export function sha256Hex(value) {
  const bytes = value instanceof Uint8Array
    ? Buffer.from(value)
    : Buffer.from(String(value), 'utf8');
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/** SHA-256 сырых байтов релизного артефакта (без чтения ФС). */
export function artifactSha256(artifact) {
  if (artifact instanceof Uint8Array) return sha256Hex(Buffer.from(artifact));
  if (typeof artifact === 'string') return sha256Hex(Buffer.from(artifact, 'utf8'));
  throw new TypeError('artifactSha256: ожидались сырые байты (Buffer/Uint8Array) или строка');
}

/** SHA-256 UTF-8 effective prompt-строки без нормализации. */
export function promptSha256(prompt) {
  if (typeof prompt !== 'string') throw new TypeError('promptSha256: prompt должен быть строкой');
  return sha256Hex(Buffer.from(prompt, 'utf8'));
}

/** SHA-256 канонического снимка шаблона {nodes, edges}. */
export function templateSha256(template) {
  if (!isRecord(template)) throw new TypeError('templateSha256: шаблон должен быть объектом');
  const nodes = Array.isArray(template.nodes) ? template.nodes : [];
  const edges = Array.isArray(template.edges) ? template.edges : [];
  return sha256Hex(Buffer.from(canonicalJson({ nodes, edges }), 'utf8'));
}

/**
 * SHA-256 канонического JSON effective-конфигурации:
 * {agentPreset, classId, model, provider, promptSha256, role}.
 * Дополнительные ключи игнорируются; role вне slug-паттерна или пустая — null.
 */
export function configSha256(config) {
  const source = isRecord(config) ? config : {};
  for (const field of ['agentPreset', 'model', 'provider']) {
    if (!nonEmpty(source[field])) throw new TypeError('configSha256: ' + field + ' должен быть непустой строкой');
  }
  if (!slugOf(source.classId)) throw new TypeError('configSha256: classId должен быть slug');
  if (!shaOf(source.promptSha256)) throw new TypeError('configSha256: promptSha256 должен быть SHA-256 нижним hex');
  const role = slugOf(source.role);
  return sha256Hex(Buffer.from(canonicalJson({
    agentPreset: source.agentPreset,
    classId: source.classId,
    model: source.model,
    provider: source.provider,
    promptSha256: source.promptSha256,
    role,
  }), 'utf8'));
}

/**
 * Отдельный снимок baseline (не configSha256): canonical JSON baseline.
 * Нужен, чтобы baseline.sha256 и configSha256 не склеивались в один digest.
 */
export function baselineSha256(baseline) {
  if (!isRecord(baseline)) throw new TypeError('baselineSha256: baseline должен быть объектом');
  return sha256Hex(Buffer.from(canonicalJson(baseline), 'utf8'));
}

/* ------------------------------------------------------------------ */
/* Каталог провайдеров/моделей и строгий provider resolution           */
/* ------------------------------------------------------------------ */

function catalogAvailability(row) {
  if (!isRecord(row)) return true;
  if (row.available === false || row.enabled === false) return false;
  const status = typeof row.status === 'string' ? row.status.trim().toLowerCase() : '';
  return !['unavailable', 'disabled', 'offline', 'error', 'revoked'].includes(status);
}

/**
 * Нормализовать каталог в Map provider → { id, available, models: Map(model, available) }.
 * Принимаются: массив провайдеров с models, массив маршрутов {provider, model},
 * объект {provider: [models]|{models}} и {providers: [...], models: [...]}.
 */
export function normalizeCatalog(catalog) {
  const providers = new Map();
  const ensure = (id) => {
    if (!providers.has(id)) providers.set(id, { id, available: true, models: new Map() });
    return providers.get(id);
  };
  const addModel = (provider, modelId, available) => {
    const value = nonEmpty(String(modelId ?? ''));
    if (!value) return;
    const previous = provider.models.get(value);
    provider.models.set(value, previous === undefined ? available : (previous || available));
  };
  const handleRow = (row, forcedProvider) => {
    if (typeof row === 'string') {
      ensure(row);
      return;
    }
    if (!isRecord(row)) return;
    const id = nonEmpty(row.provider) || nonEmpty(row.id) || nonEmpty(row.name) || forcedProvider;
    if (!id) return;
    const provider = ensure(id);
    if (!catalogAvailability(row)) provider.available = false;
    const models = row.models;
    if (Array.isArray(models)) {
      for (const model of models) {
        if (typeof model === 'string') addModel(provider, model, catalogAvailability(row));
        else if (isRecord(model)) {
          const modelId = nonEmpty(model.id) || nonEmpty(model.model) || nonEmpty(model.name);
          addModel(provider, modelId, catalogAvailability(row) && catalogAvailability(model));
        }
      }
    } else if (isRecord(models)) {
      for (const [modelId, modelValue] of Object.entries(models)) {
        const available = modelValue && typeof modelValue === 'object'
          ? catalogAvailability(modelValue)
          : modelValue !== false;
        addModel(provider, modelId, catalogAvailability(row) && available);
      }
    }
    if (nonEmpty(row.model)) {
      addModel(provider, row.model, catalogAvailability(row) && catalogAvailability(row));
    }
  };
  if (Array.isArray(catalog)) {
    for (const row of catalog) handleRow(row);
  } else if (isRecord(catalog)) {
    if (Array.isArray(catalog.providers)) for (const row of catalog.providers) handleRow(row);
    if (Array.isArray(catalog.models)) for (const row of catalog.models) handleRow(row);
    for (const [key, value] of Object.entries(catalog)) {
      if (key === 'providers' || key === 'models') continue;
      if (value === false) {
        ensure(key).available = false;
      } else if (Array.isArray(value)) {
        const provider = ensure(key);
        for (const model of value) {
          if (typeof model === 'string') addModel(provider, model, true);
          else if (isRecord(model)) {
            const modelId = nonEmpty(model.id) || nonEmpty(model.model) || nonEmpty(model.name);
            addModel(provider, modelId, catalogAvailability(model));
          }
        }
      } else if (isRecord(value)) {
        handleRow({ ...value, provider: nonEmpty(value.provider) || key });
      } else if (typeof value === 'string') {
        addModel(ensure(key), value, true);
      } else if (value === true || value === null || value === undefined) {
        ensure(key);
      }
    }
  }
  return providers;
}

/**
 * Строгий provider resolution без выбора по умолчанию и без fallback.
 * @returns {{ status: string, provider: string|null, model: string|null }}
 */
export function resolveProvider({ provider, model, catalog } = {}) {
  const requestedModel = nonEmpty(model);
  const explicitProvider = nonEmpty(provider);
  if (!requestedModel) {
    return { status: 'no-model', provider: null, model: null };
  }
  const providers = catalog instanceof Map ? catalog : normalizeCatalog(catalog);
  if (explicitProvider) {
    const entry = providers.get(explicitProvider);
    if (!entry) return { status: 'model-unresolved', provider: null, model: requestedModel };
    if (!entry.available) return { status: 'model-unavailable', provider: null, model: requestedModel };
    if (!entry.models.has(requestedModel)) return { status: 'model-unresolved', provider: null, model: requestedModel };
    if (entry.models.get(requestedModel) === false) {
      return { status: 'model-unavailable', provider: null, model: requestedModel };
    }
    return { status: 'resolved', provider: explicitProvider, model: requestedModel };
  }
  const offering = [];
  for (const entry of providers.values()) {
    if (!entry.models.has(requestedModel)) continue;
    offering.push(entry);
  }
  const available = offering.filter((entry) => entry.available && entry.models.get(requestedModel) !== false);
  if (available.length === 1) {
    return { status: 'resolved', provider: available[0].id, model: requestedModel };
  }
  if (available.length > 1) {
    return { status: 'model-ambiguous', provider: null, model: requestedModel };
  }
  if (offering.length > 0) {
    return { status: 'model-unavailable', provider: null, model: requestedModel };
  }
  return { status: 'model-unresolved', provider: null, model: requestedModel };
}

/* ------------------------------------------------------------------ */
/* Классы и effective config                                           */
/* ------------------------------------------------------------------ */

function deriveClassId(classes, declared, role) {
  const declaredKnown = Object.hasOwn(classes, declared);
  const mapping = nodeClassOf({
    role: typeof role === 'string' ? role : '',
    type: declaredKnown ? declared : '',
    kind: declaredKnown ? declared : '',
  });
  if (!mapping.ok) return null;
  return Object.hasOwn(classes, mapping.classId) ? mapping.classId : null;
}

function classMapping(classes, declaredValue, roleValue) {
  const declared = slugOf(declaredValue) || 'unknown';
  const declaredKnown = Object.hasOwn(classes, declared);
  const derived = deriveClassId(classes, declared, roleValue);
  const mismatch = derived === null || derived !== declared;
  let skip = null;
  if (!declaredKnown || derived === null) skip = 'class-unknown';
  else if (derived !== declared) skip = 'class-mismatch';
  return { declared, declaredKnown, derived, mismatch, skip };
}

function readOverlay(section, nodeId) {
  const out = {};
  if (!isRecord(section)) return out;
  const candidates = [];
  const collectNodes = (nodes) => {
    if (Array.isArray(nodes)) {
      for (const row of nodes) {
        if (!isRecord(row)) continue;
        if (String(row.id ?? '') === nodeId || String(row.nodeId ?? '') === nodeId) candidates.push(row);
      }
      return;
    }
    if (!isRecord(nodes)) return;
    if (isRecord(nodes[nodeId])) candidates.push(nodes[nodeId]);
  };
  collectNodes(section.nodes);
  if (isRecord(section.template)) collectNodes(section.template.nodes);
  if (isRecord(section[nodeId])) candidates.push(section[nodeId]);
  if (isRecord(section.node) && (String(section.node.id ?? '') === nodeId || String(section.node.nodeId ?? '') === nodeId)) {
    candidates.push(section.node);
  }
  const directId = String(section.nodeId ?? '') === nodeId || String(section.id ?? '') === nodeId;
  const hasDirectField = NODE_FIELDS.some((field) => Object.hasOwn(section, field));
  if (directId || (!nonEmpty(section.nodeId) && !nonEmpty(section.id) && hasDirectField)) candidates.push(section);
  for (const candidate of candidates) {
    for (const field of NODE_FIELDS) {
      if (Object.hasOwn(candidate, field) && candidate[field] !== undefined) out[field] = candidate[field];
    }
  }
  return out;
}

function collectNodeIds(record, libraryForDepartment) {
  const ids = new Set();
  const add = (value) => {
    if (typeof value === 'string' && value) ids.add(value);
  };
  add(nonEmpty(record.nodeId));
  if (isRecord(record.baseline)) add(nonEmpty(record.baseline.nodeId));
  for (const entry of libraryForDepartment) add(entry.nodeId);
  const collectSection = (section) => {
    if (!isRecord(section)) return;
    const collectNodes = (nodes) => {
      if (Array.isArray(nodes)) {
        for (const row of nodes) {
          if (!isRecord(row)) continue;
          add(nonEmpty(row.id));
          add(nonEmpty(row.nodeId));
        }
        return;
      }
      if (!isRecord(nodes)) return;
      for (const key of Object.keys(nodes)) {
        if (isRecord(nodes[key]) || typeof nodes[key] === 'string') add(key);
      }
    };
    collectNodes(section.nodes);
    if (isRecord(section.template)) collectNodes(section.template.nodes);
    for (const [key, value] of Object.entries(section)) {
      if (['nodes', 'template', 'node'].includes(key)) continue;
      if (key === 'nodeId' || key === 'id' || key === 'departmentId' || key === 'departmentVersion') continue;
      if (isRecord(value) && NODE_FIELDS.some((field) => Object.hasOwn(value, field))) add(key);
    }
  };
  collectSection(record.baseline);
  collectSection(record.overrides);
  return [...ids].filter((id) => SLUG_RE.test(id)).sort();
}

function hashOrCompute(provided, raw) {
  if (nonEmpty(provided)) {
    return { sha: shaOf(provided), invalid: !shaOf(provided), raw: provided };
  }
  if (raw !== undefined && raw !== null) {
    try {
      return { sha: artifactSha256(raw), invalid: false, raw };
    } catch {
      return { sha: null, invalid: true, raw };
    }
  }
  return { sha: null, invalid: false, raw: null };
}

/* ------------------------------------------------------------------ */
/* Library entries                                                     */
/* ------------------------------------------------------------------ */

function expandLibrary(library) {
  const items = [];
  const list = Array.isArray(library) ? library : [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const template = isRecord(item.template) ? item.template : null;
    const directNodeId = nonEmpty(item.nodeId) || nonEmpty(item.id);
    const templateNodes = template && Array.isArray(template.nodes) ? template.nodes : null;
    if (templateNodes && !directNodeId) {
      for (const node of templateNodes) {
        if (!isRecord(node)) continue;
        items.push({
          ...item,
          ...node,
          id: node.id ?? node.nodeId,
          departmentId: item.departmentId,
          departmentVersion: item.departmentVersion ?? item.version,
          template,
          templateSha256: item.templateSha256,
          artifactSha256: item.artifactSha256,
          artifact: item.artifact,
        });
      }
      continue;
    }
    items.push({ ...item, template: template || item.template });
  }
  return items;
}

function libraryHashes(entry) {
  const identity = entry.departmentId + '/' + entry.nodeId;
  let prompt = null;
  if (typeof entry.prompt === 'string' && entry.prompt.length > 0) prompt = promptSha256(entry.prompt);
  if (!prompt) throw new TypeError('node-inventory: library entry ' + identity + ': нужен непустой prompt');
  let templateSha = null;
  if (isRecord(entry.template)) {
    templateSha = templateSha256(entry.template);
    if (nonEmpty(entry.templateSha256) && shaOf(entry.templateSha256) !== templateSha) {
      throw new TypeError('node-inventory: library entry ' + identity + ': templateSha256 не сходится со снимком шаблона');
    }
  } else {
    templateSha = shaOf(entry.templateSha256);
  }
  if (!templateSha) throw new TypeError('node-inventory: library entry ' + identity + ': нужен templateSha256 или снимок шаблона');
  let artifactSha = null;
  if (entry.artifact !== undefined && entry.artifact !== null) {
    try {
      artifactSha = artifactSha256(entry.artifact);
    } catch {
      throw new TypeError('node-inventory: library entry ' + identity + ': artifact должен быть сырыми байтами или строкой');
    }
    if (nonEmpty(entry.artifactSha256) && shaOf(entry.artifactSha256) !== artifactSha) {
      throw new TypeError('node-inventory: library entry ' + identity + ': artifactSha256 не сходится с артефактом');
    }
  } else {
    artifactSha = shaOf(entry.artifactSha256);
  }
  if (!artifactSha) throw new TypeError('node-inventory: library entry ' + identity + ': нужен artifactSha256 или артефакт');
  return { promptSha: prompt, templateSha, artifactSha };
}

function buildLibraryEntry(entry, catalog, classes) {
  const departmentId = slugOf(entry.departmentId);
  const departmentVersion = semverOf(entry.departmentVersion);
  const nodeId = slugOf(entry.nodeId);
  const classId = slugOf(entry.classId);
  const role = slugOf(entry.role);
  const model = nonEmpty(entry.model);
  const agentPreset = nonEmpty(entry.agentPreset);
  const label = [entry.departmentId, entry.nodeId].filter(Boolean).join('/') || '?';
  if (!departmentId) throw new TypeError('node-inventory: library entry ' + label + ': departmentId не slug');
  if (!departmentVersion) throw new TypeError('node-inventory: library entry ' + label + ': departmentVersion не SemVer');
  if (!nodeId) throw new TypeError('node-inventory: library entry ' + label + ': nodeId не slug');
  if (!classId) throw new TypeError('node-inventory: library entry ' + label + ': classId не slug');
  if (!role) throw new TypeError('node-inventory: library entry ' + label + ': role не slug');
  if (!model) throw new TypeError('node-inventory: library entry ' + label + ': model обязателен');
  if (!agentPreset) throw new TypeError('node-inventory: library entry ' + label + ': agentPreset обязателен');
  const mapping = classMapping(classes, classId, role);
  const resolved = resolveProvider({ provider: entry.provider, model, catalog });
  const hashes = libraryHashes(entry);
  let skipReason = null;
  if (mapping.skip) skipReason = mapping.skip;
  else if (resolved.status !== 'resolved') skipReason = resolved.status;
  const row = {
    departmentId,
    departmentVersion,
    nodeId,
    classId,
    role,
    model,
    agentPreset,
    promptSha256: hashes.promptSha,
    templateSha256: hashes.templateSha,
    artifactSha256: hashes.artifactSha,
    evaluable: skipReason === null,
    skipReason,
  };
  if (nonEmpty(entry.provider)) row.provider = entry.provider;
  return row;
}

/* ------------------------------------------------------------------ */
/* Installed nodes                                                     */
/* ------------------------------------------------------------------ */

function uniqueValue(values) {
  const unique = [...new Set(values.filter(Boolean))];
  return unique.length === 1 ? unique[0] : null;
}

function libraryIdentity(record, entries) {
  const baseline = isRecord(record.baseline) ? record.baseline : {};
  let departmentId = slugOf(nonEmpty(record.departmentId) || nonEmpty(baseline.departmentId));
  if (!departmentId) departmentId = uniqueValue(entries.map((entry) => entry.departmentId));
  let departmentVersion = semverOf(nonEmpty(record.departmentVersion)
    || nonEmpty(baseline.departmentVersion) || nonEmpty(record.version));
  if (!departmentVersion) departmentVersion = uniqueValue(entries.map((entry) => entry.departmentVersion));
  return { departmentId, departmentVersion };
}

function buildInstalledNode({
  record, workspace, nodeId, libraryEntry, catalog, classes, departmentId, departmentVersion,
}) {
  const base = libraryEntry || null;
  const baseline = readOverlay(record.baseline, nodeId);
  const overrides = readOverlay(record.overrides, nodeId);
  const overlay = { ...baseline, ...overrides };
  const baseFields = base ? {
    classId: base.classId,
    role: base.role,
    prompt: base.prompt,
    model: base.model,
    provider: base.provider,
    agentPreset: base.agentPreset,
    artifactSha256: base.artifactSha256,
    templateSha256: base.templateSha256,
  } : {};
  const effective = { ...baseFields, ...overlay };

  const mapping = classMapping(classes, effective.classId, effective.role);
  const resolved = resolveProvider({ provider: effective.provider, model: effective.model, catalog });
  const modelStatus = resolved.status;
  const promptValue = typeof effective.prompt === 'string' ? effective.prompt : '';
  const promptOk = promptValue.length > 0;
  const agentPresetOk = Boolean(nonEmpty(effective.agentPreset));
  const role = slugOf(effective.role);

  const baseTemplateSha = base
    ? (isRecord(base.template) ? templateSha256(base.template) : shaOf(base.templateSha256))
    : null;
  const baseArtifactSha = base
    ? (base.artifact !== undefined && base.artifact !== null
      ? (() => { try { return artifactSha256(base.artifact); } catch { return null; } })()
      : shaOf(base.artifactSha256))
    : null;
  const recordTemplateRaw = nonEmpty(record.templateSha256);
  const recordArtifactRaw = nonEmpty(record.artifactSha256);
  const overrideTemplateRaw = nonEmpty(overlay.templateSha256);
  const overrideArtifactRaw = nonEmpty(overlay.artifactSha256);

  let templateSha = null;
  let templateProblem = null;
  const templateRaw = overrideTemplateRaw || recordTemplateRaw || baseTemplateSha;
  if (templateRaw) {
    if (!shaOf(templateRaw)) templateProblem = 'invalid-template-sha';
    else templateSha = templateRaw;
  }
  if (!templateProblem && recordTemplateRaw && baseTemplateSha && shaOf(recordTemplateRaw) !== baseTemplateSha) {
    templateProblem = 'template-drift';
  }
  if (!templateProblem && !templateSha) templateProblem = 'missing-template-sha';

  let artifactSha = null;
  let artifactProblem = null;
  const artifactRaw = overrideArtifactRaw || recordArtifactRaw || baseArtifactSha;
  if (artifactRaw) {
    if (!shaOf(artifactRaw)) artifactProblem = 'invalid-artifact-sha';
    else artifactSha = artifactRaw;
  }
  if (!artifactProblem && recordArtifactRaw && baseArtifactSha && shaOf(recordArtifactRaw) !== baseArtifactSha) {
    artifactProblem = 'artifact-drift';
  }
  if (!artifactProblem && !artifactSha) artifactProblem = 'missing-artifact-sha';

  let skipReason = null;
  if (mapping.skip) skipReason = mapping.skip;
  else if (modelStatus !== 'resolved') skipReason = modelStatus;
  else if (!promptOk) skipReason = 'missing-prompt';
  else if (!agentPresetOk) skipReason = 'missing-agent-preset';
  else if (templateProblem) skipReason = templateProblem;
  else if (artifactProblem) skipReason = artifactProblem;
  const evaluable = skipReason === null;

  const row = {
    workspace,
    departmentId,
    departmentVersion,
    nodeId,
    classIdDeclared: mapping.declared,
    classIdDerived: mapping.derived,
    classIdMismatch: mapping.mismatch,
    evaluable,
    skipReason,
    modelStatus,
  };
  if (evaluable) {
    const promptSha = promptSha256(promptValue);
    const configSha = configSha256({
      agentPreset: effective.agentPreset,
      classId: mapping.declared,
      model: effective.model,
      provider: resolved.provider,
      promptSha256: promptSha,
      role,
    });
    Object.assign(row, {
      classId: mapping.declared,
      provider: resolved.provider,
      model: resolved.model,
      agentPreset: effective.agentPreset,
      promptSha256: promptSha,
      templateSha256: templateSha,
      artifactSha256: artifactSha,
      configSha256: configSha,
    });
    const folder = nonEmpty(record.folder);
    if (folder) row.folder = folder;
    const uid = nonEmpty(record.uid);
    if (uid) row.uid = uid;
    if (role) row.role = role;
  }
  return row;
}

/**
 * Собрать read-only inventory.
 *
 * @param {object} options
 * @param {string} options.workspace — id воркспейса (не путь).
 * @param {string} [options.generatedAt] — ISO-время снимка; по умолчанию сейчас.
 * @param {Array} [options.library] — library entries или department-пакеты с template.
 * @param {Array} [options.installedRecords] — installed records с baseline/overrides.
 * @param {Array|object} [options.catalog] — каталог провайдеров/моделей.
 * @param {object} [options.classes] — реестр классов (по умолчанию NODE_CLASSES).
 * @returns {{generatedAt: string, workspace: string, nodes: object[], libraryEntries: object[]}}
 */
export function buildNodeInventory(options = {}) {
  const source = isRecord(options) ? options : {};
  const entries = expandLibrary(source.library ?? source.libraryEntries ?? source.departments ?? []);
  const installed = Array.isArray(source.installedRecords)
    ? source.installedRecords
    : (Array.isArray(source.installed) ? source.installed : []);
  const catalog = normalizeCatalog(source.catalog ?? source.providers ?? []);
  const classes = isRecord(source.classes) ? source.classes : NODE_CLASSES;
  const records = installed.filter(isRecord);
  const generatedAt = nonEmpty(source.generatedAt) || new Date().toISOString();
  const workspace = nonEmpty(source.workspace)
    || uniqueValue(records.map((record) => nonEmpty(record.workspace)))
    || '';
  if (!workspace) throw new TypeError('node-inventory: workspace обязателен');

  const nodes = [];
  for (const record of records) {
    const recordWorkspace = nonEmpty(record.workspace) || workspace;
    if (recordWorkspace !== workspace) continue;
    const { departmentId, departmentVersion } = libraryIdentity(record, entries);
    if (!departmentId || !departmentVersion) continue;
    const departmentEntries = entries.filter((entry) => entry.departmentId === departmentId
      && entry.departmentVersion === departmentVersion && slugOf(entry.nodeId));
    const nodeIds = collectNodeIds(record, departmentEntries);
    if (nodeIds.length === 0) {
      const single = nonEmpty(record.nodeId);
      if (single && SLUG_RE.test(single)) nodeIds.push(single);
    }
    for (const nodeId of nodeIds) {
      if (!SLUG_RE.test(nodeId)) continue;
      const libraryEntry = departmentEntries.find((entry) => entry.nodeId === nodeId) || null;
      nodes.push(buildInstalledNode({
        record, workspace, nodeId, libraryEntry, catalog, classes, departmentId, departmentVersion,
      }));
    }
  }
  nodes.sort((left, right) => [left.departmentId, left.departmentVersion, left.nodeId]
    .join('\u0000').localeCompare([right.departmentId, right.departmentVersion, right.nodeId].join('\u0000')));

  const libraryEntries = entries
    .filter((entry) => slugOf(entry.nodeId))
    .map((entry) => buildLibraryEntry(entry, catalog, classes))
    .sort((left, right) => [left.departmentId, left.departmentVersion, left.nodeId]
      .join('\u0000').localeCompare([right.departmentId, right.departmentVersion, right.nodeId].join('\u0000')));

  return { generatedAt, workspace, nodes, libraryEntries };
}

/**
 * Effective prompt установленного узла для host-выдачи (0773).
 *
 * Inventory-снимок никогда не содержит prompt-текста: только `promptSha256`.
 * Когда host-consent разрешает `nodePrompts` и вызывающий явно просит
 * содержимое, сервис берёт эффективный prompt из того же источника, что и
 * `buildNodeInventory`: library entry + baseline/overrides установленной
 * записи. Нет library entry / непустого prompt — null (ничего не выдумываем).
 * Модуль по-прежнему pure: ФС и сети нет.
 */
export function nodePromptOf(options, node) {
  const source = isRecord(options) ? options : {};
  if (!isRecord(node)) return null;
  const departmentId = slugOf(node.departmentId);
  const nodeId = slugOf(node.nodeId);
  if (!departmentId || !nodeId) return null;
  const workspace = nonEmpty(node.workspace);
  const departmentVersion = semverOf(node.departmentVersion);
  const entries = expandLibrary(source.library ?? source.libraryEntries ?? source.departments ?? []);
  const installed = Array.isArray(source.installedRecords)
    ? source.installedRecords
    : (Array.isArray(source.installed) ? source.installed : []);
  const entry = entries.find((item) => item.departmentId === departmentId
    && (!departmentVersion || item.departmentVersion === departmentVersion)
    && item.nodeId === nodeId) || null;
  const departmentEntries = entries.filter((item) => item.departmentId === departmentId
    && (!departmentVersion || item.departmentVersion === departmentVersion)
    && slugOf(item.nodeId));
  let record = null;
  for (const item of installed) {
    if (!isRecord(item)) continue;
    const identity = libraryIdentity(item, entries);
    if (identity.departmentId !== departmentId) continue;
    if (departmentVersion && identity.departmentVersion !== departmentVersion) continue;
    if (!collectNodeIds(item, departmentEntries).includes(nodeId)) continue;
    const itemWorkspace = nonEmpty(item.workspace)
      || nonEmpty(source.workspace)
      || identityWorkspace(installed);
    if (workspace && itemWorkspace && itemWorkspace !== workspace) continue;
    record = item;
    break;
  }
  const overlay = record
    ? { ...readOverlay(record.baseline, nodeId), ...readOverlay(record.overrides, nodeId) }
    : {};
  const basePrompt = entry && typeof entry.prompt === 'string' && entry.prompt.length > 0
    ? entry.prompt
    : null;
  const prompt = typeof overlay.prompt === 'string' && overlay.prompt.length > 0
    ? overlay.prompt
    : basePrompt;
  return typeof prompt === 'string' && prompt.length > 0 ? prompt : null;
}

function identityWorkspace(records) {
  const values = [...new Set(records
    .filter(isRecord)
    .map((record) => nonEmpty(record.workspace))
    .filter(Boolean))];
  return values.length === 1 ? values[0] : null;
}

/**
 * Проекция nodeRef из evaluable-строки inventory; иначе null.
 * Возвращает только контрактные поля node-ref (без prompt-содержимого).
 */
export function nodeRefFromNode(node) {
  if (!isRecord(node) || node.evaluable !== true) return null;
  const ref = {};
  for (const field of NODE_REF_REQUIRED) {
    if (typeof node[field] !== 'string' || node[field].length === 0) return null;
    ref[field] = node[field];
  }
  for (const field of ['folder', 'uid', 'role']) {
    if (typeof node[field] === 'string' && node[field].length > 0) ref[field] = node[field];
  }
  return ref;
}
