/**
 * Снимок инвентаря для Phase 2 UI Structure (задание 0775).
 *
 * UI не читает файлы и не обращается к чужим воркспейсам: снимок отдаёт
 * host-сервис `structure.inventory.v1` (0772/0773), а этот модуль только
 * вызывает его с target, разрешённым хостом, и проецирует ответ в безопасный
 * DTO. Поля prompt-содержимого, сессий, credentials, actorContext/consentId
 * и путей в DTO не попадают; ошибки — только канонический код.
 */
import { CONSENT_ERRORS, normalizeTarget } from '../node-consent.js';

export const INVENTORY_PANEL_UNAVAILABLE = 'inventory-unavailable';

const SAFE_CODES = new Set([
  ...Object.values(CONSENT_ERRORS),
  'node-not-found',
  'node-not-evaluable',
  'inventory-unavailable',
]);

const NODE_TEXT_FIELDS = Object.freeze([
  'classId', 'provider', 'model', 'agentPreset',
  'promptSha256', 'templateSha256', 'artifactSha256', 'configSha256', 'role',
]);

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonEmpty(value) {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function safeWorkspace(value) {
  const text = nonEmpty(value);
  if (!text || text.length > 200) return null;
  if (text.startsWith('/') || text.startsWith('~') || text.includes('..') || text.includes('\\') || text.includes(':')) return null;
  return text;
}

function safeCode(answer) {
  const code = isRecord(answer) ? nonEmpty(answer.code) || nonEmpty(answer.error) : null;
  return code && SAFE_CODES.has(code) ? code : INVENTORY_PANEL_UNAVAILABLE;
}

/**
 * Проекция установленного узла: только контрактные поля статуса/идентичности.
 * `folder`/`uid` намеренно не выводятся, prompt-текст и прочие поля
 * отбрасываются даже если host-источник их прислал.
 */
export function projectInventoryNode(node) {
  if (!isRecord(node)) return null;
  const workspace = safeWorkspace(node.workspace);
  if (!workspace) return null;
  const required = ['departmentId', 'departmentVersion', 'nodeId', 'classIdDeclared', 'modelStatus'];
  for (const field of required) {
    if (!nonEmpty(node[field])) return null;
  }
  if (typeof node.evaluable !== 'boolean' || typeof node.classIdMismatch !== 'boolean') return null;
  const derived = node.classIdDerived === null || typeof node.classIdDerived === 'string' ? node.classIdDerived : null;
  const skipReason = node.skipReason === null || typeof node.skipReason === 'string' ? node.skipReason : null;
  const row = {
    workspace,
    departmentId: node.departmentId,
    departmentVersion: node.departmentVersion,
    nodeId: node.nodeId,
    classIdDeclared: node.classIdDeclared,
    classIdDerived: derived,
    classIdMismatch: node.classIdMismatch,
    evaluable: node.evaluable,
    skipReason,
    modelStatus: node.modelStatus,
  };
  for (const field of NODE_TEXT_FIELDS) {
    const value = nonEmpty(node[field]);
    if (value) row[field] = value;
  }
  row.hasNodeRef = node.evaluable === true && ['classId', 'provider', 'model', 'agentPreset',
    'promptSha256', 'templateSha256', 'artifactSha256', 'configSha256']
    .every((field) => typeof row[field] === 'string' && row[field].length > 0);
  return row;
}

/** Target для UI разрешает хост (runtime-хук/конфиг), а не браузерный запрос. */
export function inventoryPanelTarget(runtime) {
  let value;
  try {
    if (runtime && typeof runtime.getInventoryPanelTarget === 'function') value = runtime.getInventoryPanelTarget();
    else if (runtime && runtime.inventoryPanelTarget !== undefined) value = runtime.inventoryPanelTarget;
  } catch {
    value = undefined;
  }
  const parsed = normalizeTarget(value);
  return parsed.ok ? parsed.target : null;
}

/** DTO панели: { state: 'ok'|'empty'|'error', code?, nodes?, ... }. */
export async function inventoryPanelFor(runtime) {
  const service = runtime && runtime.inventoryService;
  if (!service || typeof service.inventoryNodes !== 'function') {
    return { state: 'error', code: INVENTORY_PANEL_UNAVAILABLE };
  }
  const target = inventoryPanelTarget(runtime);
  let answer;
  try {
    /*
     * 0793 (D1): локальный Structure Inventory — host-only путь без
     * FT-consent. Старый fake/сервис без inventoryNodesLocal сохраняет
     * прежний consent-gated вызов inventoryNodes.
     */
    answer = typeof service.inventoryNodesLocal === 'function'
      ? await service.inventoryNodesLocal({})
      : await service.inventoryNodes({ target });
  } catch {
    return { state: 'error', code: INVENTORY_PANEL_UNAVAILABLE };
  }
  if (!isRecord(answer) || answer.ok !== true) return { state: 'error', code: safeCode(answer) };
  const inventory = isRecord(answer.inventory) ? answer.inventory : null;
  if (!inventory) return { state: 'error', code: INVENTORY_PANEL_UNAVAILABLE };
  const nodes = (Array.isArray(inventory.nodes) ? inventory.nodes : [])
    .map(projectInventoryNode)
    .filter(Boolean);
  const libraryEntryCount = Array.isArray(inventory.libraryEntries) ? inventory.libraryEntries.length : 0;
  const generatedAt = nonEmpty(inventory.generatedAt);
  if (nodes.length === 0) {
    return {
      state: 'empty',
      workspace: safeWorkspace(inventory.workspace),
      libraryEntryCount,
      ...(generatedAt ? { generatedAt } : {}),
    };
  }
  return {
    state: 'ok',
    workspace: safeWorkspace(inventory.workspace),
    nodes,
    libraryEntryCount,
    ...(generatedAt ? { generatedAt } : {}),
  };
}
