import path from 'node:path';
import { readGraph } from './api.js';
import { identityOf } from './identity.js';
import { isInsideRoot, normalizePath } from './live.js';
import { readStructure } from './load.js';
import { resolveBox } from './boxes.js';

function declaredFolderPaths(runtime, root) {
  const map = new Map();
  const dirName = runtime && typeof runtime.structureDir === 'string' && runtime.structureDir.trim()
    ? runtime.structureDir
    : 'structure';
  let read;
  try {
    read = readStructure(root, dirName);
  } catch {
    return map;
  }
  for (const file of Array.isArray(read.files) ? read.files : []) {
    let parsed;
    try {
      parsed = JSON.parse(file.text);
    } catch {
      continue;
    }
    const folders = parsed && Array.isArray(parsed.folders) ? parsed.folders : [];
    for (const folder of folders) {
      if (!folder || typeof folder.id !== 'string' || !folder.id.trim()) continue;
      const paths = folder.paths;
      if (!paths || typeof paths !== 'object' || Array.isArray(paths)) continue;
      const id = folder.id.trim();
      if (!map.has(id)) map.set(id, {});
      const target = map.get(id);
      for (const [label, value] of Object.entries(paths)) {
        const name = typeof label === 'string' ? label.trim() : '';
        if (!name || Object.prototype.hasOwnProperty.call(target, name)) continue;
        if (typeof value !== 'string' || !value.trim()) continue;
        target[name] = value.trim();
      }
    }
  }
  return map;
}
export function declaredExchangeScope(runtime, allowedRoots) {
  const allowed = Array.isArray(allowedRoots) ? allowedRoots.filter((root) => typeof root === 'string' && root.trim()) : [];
  const roots = [];
  const sources = [];
  if (allowed.length === 0) return { roots, sources };
  const participants = runtime && runtime.participants && typeof runtime.participants === 'object'
    && !Array.isArray(runtime.participants)
    ? runtime.participants
    : {};
  /*
   * 0374: правило одно — lib/identity.js. Объявление может быть ЯРЛЫКОМ (карта
   * профиля сильнее объявленных путей папки) или АБСОЛЮТНЫМ ПУТЁМ. Путь, который
   * identity не поставил (вложенный каталог воркспейса, старая форма), матчится к
   * разрешённым корням как прежде: это запасная (legacy) часть лестницы.
   */
  const record = (declaration, identity, fallbackSource) => {
    const text = typeof declaration === 'string' ? declaration.trim() : '';
    let candidate = '';
    let source = identity && identity.source ? identity.source : '';
    let label = identity && identity.label ? identity.label : '';
    if (identity && (identity.kind === 'label' || identity.kind === 'path') && identity.root) {
      candidate = identity.root;
    } else if (text && path.isAbsolute(text)) {
      candidate = text;
      source = source || fallbackSource || '';
      label = label || path.basename(path.resolve(text));
    }
    if (!candidate) return;
    const match = allowed.find((root) => normalizePath(root) === normalizePath(candidate))
      || allowed
        .filter((root) => isInsideRoot(candidate, root))
        .sort((left, right) => normalizePath(right).length - normalizePath(left).length)[0];
    if (!match) return;
    const key = normalizePath(match);
    const known = sources.find((item) => normalizePath(item.root) === key);
    if (known) {
      /* Карта участников сильнее объявленного пути папки и в журнале источников. */
      if (known.source !== 'participants' && source === 'participants') {
        known.source = source;
        known.label = label;
      }
      return;
    }
    roots.push(match);
    sources.push({ root: match, source: source || fallbackSource || '', label });
  };
  for (const root of allowed) {
    let payload;
    try {
      payload = readGraph(runtime, root);
    } catch {
      continue;
    }
    const folders = payload && payload.graph && Array.isArray(payload.graph.folders) ? payload.graph.folders : [];
    if (folders.length === 0) continue;
    /* Объявленные пути папок graph.js не отдаёт — берём их из фрагментов структуры. */
    const pathsByFolder = declaredFolderPaths(runtime, root);
    for (const folder of folders) {
      if (!folder) continue;
      const byId = folder.id && pathsByFolder.get(folder.id) ? pathsByFolder.get(folder.id) : {};
      const ownDeclared = folder.paths && typeof folder.paths === 'object' && !Array.isArray(folder.paths)
        ? folder.paths
        : {};
      const own = { ...ownDeclared, ...byId };
      const context = { participants, folders: [{ ...folder, paths: own }], roots: allowed };
      /* Участники папки — как прежде; метка разрешается картой, путь — объявлением. */
      for (const item of Array.isArray(folder.participants) ? folder.participants : []) {
        record(item, identityOf(item, context), 'participants');
      }
      for (const [label, value] of Object.entries(own)) {
        const name = typeof label === 'string' ? label.trim() : '';
        if (!name) continue;
        /*
         * Метка, которую знает карта профиля, путём папки не переуказывается:
         * приоритет источников предсказуем. Путь папки работает для метки, которой
         * в карте нет, — в этом и состоит адресация объявленными путями (0374).
         */
        const known = identityOf(name, { participants });
        if (known.kind === 'label' && known.source === 'participants') continue;
        record(value, identityOf(value, context), 'folders.paths');
      }
    }
  }
  return { roots, sources };
}

/**
 * Roots of the exchange scope; the shape stays an array for panel/watcher callers.
 *
 * The per-root source used by the journal lives in {@link declaredExchangeScope}:
 * the same roots, each with the source that placed it (participants | folders.paths).
 */
export function declaredExchangeWorkspaces(runtime, allowedRoots) {
  return declaredExchangeScope(runtime, allowedRoots).roots;
}

/**
 * The box of ONE declared folder, resolved to an absolute directory.
 *
 * Shared by {@link declaredExchangeBoxes} and {@link readExchangeFolders}: the
 * panel must name the same directory the watcher reads, and a per-folder portal
 * needs the failure of ITS folder instead of the first error of the list.
 *
 * @returns `{ dir }` when the box resolves, `{ error, code, candidates? }` when the
 *   declaration is invalid, `{ missing: true }` when the folder carries no box.
 */
export function resolveFolderBox(folder, root, resolved) {
  const result = resolveBox({ root, folder, roots: Array.isArray(resolved) ? resolved : [] });
  if (result.code === 'box-missing') return { missing: true };
  if (result.status !== 'ok' || !result.path) {
    return {
      error: result.message,
      code: result.code || 'box-error',
      ...(Array.isArray(result.candidates) ? { candidates: result.candidates } : {}),
    };
  }
  return { dir: result.path };
}

/**
 * 0230: каталог ящика по uid папки. Неизвестный/пустой uid — null (запасной путь остаётся).
 * @param {string} uid
 * @param {Map<string,string>|object} index
 */
export function resolveBoxByUid(uid, index) {
  const key = String(uid == null ? '' : uid).trim();
  if (key === '' || !index) return null;
  if (typeof index.get === 'function') return index.get(key) || null;
  return index[key] || null;
}
/**
 * The exchange box as the STRUCTURE declares it, resolved to a real directory.
 *
 * The customer's requirement is that the box does not depend on one workspace: the
 * folder carries a relative path and a root mode, and every workspace that declares the
 * same folder resolves it to the same directory. Folders are read from `graph.folders`,
 * never from `graph.nodes`: a folder is a portal, not an agent (task 0011).
 *
 * - `root: "shared"` (default) — relative to the deepest common parent of the declared
 *   participants, so `coordination` means the folder beside both workspaces;
 * - `root: "workspace"` — relative to the declaring workspace, for a box that belongs to
 *   that workspace alone.
 *
 * @returns absolute box directories, in declaration order, without duplicates.
 */
export function declaredExchangeBoxes(runtime, allowedRoots) {
  const allowed = Array.isArray(allowedRoots) ? allowedRoots.filter((root) => typeof root === 'string' && root.trim()) : [];
  const dirs = [];
  const errors = [];
  /* 0230: индекс uid -> каталог ящика: адресация папки по uid, а не по пути. */
  const byUid = new Map();
  /* The participant scope is the same for every folder of a pass: compute it once. */
  const scope = declaredExchangeWorkspaces(runtime, allowed);
  const resolvedScope = scope.length > 0 ? scope : allowed;
  for (const root of allowed) {
    let payload;
    try {
      payload = readGraph(runtime, root);
    } catch {
      continue;
    }
    const folders = payload && payload.graph && Array.isArray(payload.graph.folders) ? payload.graph.folders : [];
    for (const folder of folders) {
      const resolved = resolveFolderBox(folder, root, resolvedScope);
      /* A folder without a box is a graph error, reported there; this list only names real boxes. */
      if (resolved.missing) continue;
      if (resolved.error) {
        errors.push(resolved.error);
        continue;
      }
      if (!dirs.includes(resolved.dir)) dirs.push(resolved.dir);
      const uid = folder && typeof folder.uid === 'string' ? folder.uid.trim() : '';
      if (uid) byUid.set(uid, resolved.dir);
    }
  }
  return { dirs, errors, byUid };
}
