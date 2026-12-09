/**
 * Where a project's structure lives.
 *
 * The panel used to keep the declaration inside the repository
 * (`structure/graph.json`), which made every project's git status dirty and
 * tripped the task gate. The structure is a local setting of one workspace, not
 * a source file, so by default it lives outside the repository:
 *
 *   - legacy projects keep it where it already is: `<root>/<structureDir>`;
 *   - every other project keeps it in the store:
 *       `$DSH_PROJECT_GRAPH_STORE`, otherwise
 *       `~/.dsh/project-graph/<basename(root)>-<sha1(root)[0..8]>/`
 *     with `graph.json`, `links.json` and `critic/spec.md`.
 *
 * The legacy marker is the structure folder itself: a project with
 * `structure/graph.json` (or with split fragments such as
 * `structure/nodes.json`) already declares its structure in the repository, and
 * moving it behind the person's back would hide it. A fresh project has no such
 * folder and gets the store.
 *
 * Fragment names stay in the same shape in both modes (`<structureDir>/<rel>`),
 * so the graph reader, the panel and every writer work with logical names and
 * never need to know which mode is on. `resolveStructure` maps a logical name
 * back to the real file.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Environment variable that overrides the default store folder. */
export const STORE_ENV = 'DSH_PROJECT_GRAPH_STORE';

/** Files the store holds, relative to its folder. */
export const STORE_FILES = {
  graph: 'graph.json',
  links: 'links.json',
  criticSpec: path.join('critic', 'spec.md'),
};

/** Structure folder name without surrounding separators; `structure` by default. */
export function normalizeStructureDir(value) {
  const text = typeof value === 'string' && value.trim() ? value.trim() : 'structure';
  const slashed = text.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '');
  return slashed || 'structure';
}

/** Marker file that closes an absorbed sibling store (0458). */
const SUPERSEDED_MARKER = 'superseded-by';

/** Memory of what was already read; unioned when a sibling store is adopted. */
const READ_MEMORY_FILE = 'exchange-seen.json';

/** Drop a trailing separator, keeping the filesystem root (`/`, `c:/`) intact. */
function trimSeparators(value) {
  if (/^[A-Za-z]:\/$/u.test(value)) return value;
  let text = value;
  while (text.length > 1 && (text.endsWith('/') || text.endsWith('\\'))) text = text.slice(0, -1);
  return text;
}

/**
 * Canonical form of a project root (0458).
 *
 * One workspace written differently must name ONE store: a trailing separator,
 * `.`/`..`, a symlink, a different drive-letter case or backslashes all collapse
 * here, BEFORE the sha1. Windows-style paths are normalized with the win32 rules
 * even when read on POSIX, so a test can prove the drive-letter case there too.
 */
export function canonicalRoot(root) {
  const raw = typeof root === 'string' ? root.trim() : String(root == null ? '' : root).trim();
  const text = raw || process.cwd();
  const windows = /^[A-Za-z]:[\\/]/u.test(text) || /^\\\\/u.test(text) || path.sep === '\\';
  if (windows) {
    let resolved = path.win32.resolve(text).replace(/\\/gu, '/');
    if (/^[A-Za-z]:\//u.test(resolved)) resolved = resolved.charAt(0).toLowerCase() + resolved.slice(1);
    return trimSeparators(resolved);
  }
  let resolved = path.resolve(text);
  try {
    resolved = fs.realpathSync(resolved);
  } catch {
    /* a missing root has no symlink to resolve */
  }
  return trimSeparators(resolved);
}

/** Absolute project root; a relative or empty value resolves against cwd. */
function absoluteRoot(root) {
  return canonicalRoot(root);
}

/**
 * Folder name of one root inside the default store.
 *
 * The readable part is the project name, the stable part is the first 8 hex of
 * sha1 of the canonical root: two workspaces named `app` must not share a graph,
 * and the same workspace must find its graph in any spelling of its path.
 */
export function storeName(root) {
  const absolute = absoluteRoot(root);
  const base = path.basename(absolute) || 'root';
  const digest = crypto.createHash('sha1').update(absolute).digest('hex').slice(0, 8);
  return base + '-' + digest;
}

/**
 * What a sibling store says about its root: `graph.json` must be readable, then
 * `root` is taken from it or from `health.json`; `paths` are absolute
 * workspaces declared by folders (a second, independent witness).
 *
 * @returns `{ root, paths }`, or null when the store has no readable graph.json
 *   (nothing can be proven about a store whose declaration we cannot read).
 */
function storeEvidence(dir) {
  let graph;
  try {
    graph = JSON.parse(fs.readFileSync(path.join(dir, STORE_FILES.graph), 'utf8'));
  } catch {
    return null;
  }
  if (!graph || typeof graph !== 'object' || Array.isArray(graph)) return null;
  const declared = typeof graph.root === 'string' && graph.root.trim() ? graph.root.trim() : '';
  if (declared) return { root: declared, paths: [] };
  let health = null;
  try {
    health = JSON.parse(fs.readFileSync(path.join(dir, 'health.json'), 'utf8'));
  } catch {
    health = null;
  }
  const fromHealth = health && typeof health === 'object' && typeof health.root === 'string'
    ? health.root.trim()
    : '';
  if (fromHealth) return { root: fromHealth, paths: [] };
  const paths = [];
  for (const folder of Array.isArray(graph.folders) ? graph.folders : []) {
    const declaredPaths = folder && folder.paths && typeof folder.paths === 'object' ? Object.values(folder.paths) : [];
    for (const value of declaredPaths) {
      if (typeof value === 'string' && path.isAbsolute(value)) paths.push(value);
    }
  }
  return { root: '', paths };
}

/** Copy files that the canonical store does not have yet; the source stays intact. */
function copyMissing(from, to, skip) {
  let entries;
  try {
    entries = fs.readdirSync(from, { withFileTypes: true });
  } catch {
    return;
  }
  try {
    fs.mkdirSync(to, { recursive: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (skip.has(entry.name) || entry.name === SUPERSEDED_MARKER) continue;
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    if (entry.isDirectory()) {
      copyMissing(source, target, skip);
      continue;
    }
    if (fs.existsSync(target)) continue;
    try {
      fs.copyFileSync(source, target);
    } catch {
      /* one unreadable file must not stop the adoption */
    }
  }
}

/** Union the read memory of the absorbed store into the canonical one. */
function unionReadMemory(candidate, target) {
  let source;
  try {
    source = JSON.parse(fs.readFileSync(path.join(candidate, READ_MEMORY_FILE), 'utf8'));
  } catch {
    return false;
  }
  if (!source || typeof source !== 'object' || Array.isArray(source)) return false;
  let current = {};
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(target, READ_MEMORY_FILE), 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) current = parsed;
  } catch {
    current = {};
  }
  let changed = false;
  for (const key of Object.keys(source)) {
    if (!Object.hasOwn(current, key)) {
      current[key] = source[key];
      changed = true;
    }
  }
  if (!changed) return false;
  const sorted = {};
  for (const key of Object.keys(current).sort((left, right) => left.localeCompare(right))) sorted[key] = current[key];
  try {
    fs.mkdirSync(target, { recursive: true });
    fs.writeFileSync(path.join(target, READ_MEMORY_FILE), JSON.stringify(sorted, null, 1) + '\n', 'utf8');
    return true;
  } catch {
    return false;
  }
}

/**
 * Adopt one sibling store ONLY when its own graph.json proves the same canonical
 * root (0458). A store with another root, a broken declaration or no readable
 * graph.json is left byte-for-byte untouched: no copy, no `superseded-by`.
 *
 * The absorbed store keeps its files and gets `superseded-by` naming the
 * canonical folder; data is copied, and the read memory is unioned.
 */
function adoptCandidate(candidate, target, canonical) {
  const evidence = storeEvidence(candidate);
  if (!evidence) return false;
  if (evidence.root) {
    if (canonicalRoot(evidence.root) !== canonical) return false;
  } else if (evidence.paths.length > 0) {
    const inside = evidence.paths.some((value) => {
      const declared = canonicalRoot(value);
      return declared === canonical || declared.startsWith(canonical + '/');
    });
    if (!inside) return false;
  }
  const hadGraph = fs.existsSync(path.join(target, STORE_FILES.graph));
  copyMissing(candidate, target, new Set([READ_MEMORY_FILE]));
  if (!hadGraph && !fs.existsSync(path.join(target, STORE_FILES.graph))) return false;
  unionReadMemory(candidate, target);
  try {
    fs.writeFileSync(path.join(candidate, SUPERSEDED_MARKER), target + '\n', 'utf8');
  } catch {
    return false;
  }
  return true;
}

/**
 * Adopt every same-name sibling store of `root` whose graph.json proves the same
 * canonical root. Returns the canonical folder and the stores actually adopted.
 */
export function adoptStore(root, options = {}) {
  const canonical = canonicalRoot(root);
  const base = typeof options.base === 'string' && options.base.trim()
    ? path.resolve(options.base)
    : path.join(os.homedir(), '.dsh', 'project-graph');
  const name = storeName(canonical);
  const target = path.join(base, name);
  const prefix = name.slice(0, -8);
  let entries;
  try {
    entries = fs.readdirSync(base, { withFileTypes: true });
  } catch {
    return { dir: target, adopted: [] };
  }
  const adopted = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === name) continue;
    if (!entry.name.startsWith(prefix)) continue;
    if (!/^[0-9a-f]{8}$/iu.test(entry.name.slice(prefix.length))) continue;
    const candidate = path.join(base, entry.name);
    if (fs.existsSync(path.join(candidate, SUPERSEDED_MARKER))) continue;
    if (adoptCandidate(candidate, target, canonical)) adopted.push(candidate);
  }
  return { dir: target, adopted };
}

/** Canonical folders already checked in this process (the scan runs once). */
const adoptedDirs = new Set();

/**
 * Absolute store folder of one root: the environment override, or the default
 * `~/.dsh/project-graph/<name>-<sha1[0..8]>`.
 */
export function storeDir(root) {
  const override = process.env && typeof process.env[STORE_ENV] === 'string'
    ? process.env[STORE_ENV].trim()
    : '';
  if (override) return path.resolve(override);
  const dir = path.join(os.homedir(), '.dsh', 'project-graph', storeName(root));
  if (!adoptedDirs.has(dir)) {
    adoptedDirs.add(dir);
    try {
      adoptStore(root);
    } catch {
      /* compatibility must never break the resolver */
    }
  }
  return dir;
}

/** Deepest structure sub-folder inspected for a fragment (the reader's limit). */
const LEGACY_SCAN_DEPTH = 3;

/**
 * Does the repository already declare this project's structure?
 *
 * `<structureDir>/graph.json` is the legacy marker named by the contract. A
 * folder with any other JSON fragment (a split structure such as `nodes.json` +
 * `links.json`, or `teams/code.json`) is the same declaration and counts too:
 * reading it from the store instead would silently show an empty graph in a
 * working project. An empty folder declares nothing and does not turn a project
 * into a legacy one — a fresh project must not get `structure/` back.
 */
function declaredInRepo(root, structureDir) {
  const dir = path.join(root, structureDir);
  if (fs.existsSync(path.join(dir, 'graph.json'))) return true;
  const walk = (current, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
      if (entry.isDirectory()) {
        if (depth < LEGACY_SCAN_DEPTH && walk(path.join(current, entry.name), depth + 1)) return true;
        continue;
      }
      if (entry.name.toLowerCase().endsWith('.json')) return true;
    }
    return false;
  };
  return walk(dir, 0);
}

/**
 * Resolve the real folder and files of one project's structure.
 *
 * @param root - project root (absolute, or resolved against cwd).
 * @param structureDir - logical folder name inside the project (default `structure`).
 * @returns `{ mode, root, structureDir, dir, graphFile, linksFile, criticSpecFile }`.
 *   `mode` is `repo` for a legacy project and `store` for the external store.
 */
export function resolveStructure(root, structureDir = 'structure') {
  const base = absoluteRoot(root);
  const dirName = normalizeStructureDir(structureDir);
  if (declaredInRepo(base, dirName)) {
    const dir = path.join(base, dirName);
    return {
      mode: 'repo',
      root: base,
      structureDir: dirName,
      dir,
      graphFile: path.join(dir, 'graph.json'),
      linksFile: path.join(dir, 'links.json'),
      criticSpecFile: path.join(base, 'docs', 'critic', 'spec.md'),
    };
  }
  const dir = storeDir(base);
  return {
    mode: 'store',
    root: base,
    structureDir: dirName,
    dir,
    graphFile: path.join(dir, STORE_FILES.graph),
    linksFile: path.join(dir, STORE_FILES.links),
    criticSpecFile: path.join(dir, STORE_FILES.criticSpec),
  };
}

/** `repo` or `store` for one project. */
export function mode(root, structureDir = 'structure') {
  return resolveStructure(root, structureDir).mode;
}

/** Real path of the graph file (`structure/graph.json` or the store's copy). */
export function graphFile(root, structureDir = 'structure') {
  return resolveStructure(root, structureDir).graphFile;
}

/** Real path of the links fragment. */
export function linksFile(root, structureDir = 'structure') {
  return resolveStructure(root, structureDir).linksFile;
}

/** Real path of the critic's base spec. */
export function criticSpecFile(root, structureDir = 'structure') {
  return resolveStructure(root, structureDir).criticSpecFile;
}
