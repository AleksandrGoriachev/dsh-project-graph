/**
 * 0493: гигиена хранилищ project-graph.
 *
 * Классификация ничего не меняет: live/duplicate (живой корень), dead (мёртвые
 * отметки и старый каталог), unknown (трогать нельзя). Слияние отметок — union
 * sha256 с сохранением numeric; pending-read — union по session+letter.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { storeName } from './store.js';

export const DEFAULT_OLDER_THAN_MS = 7 * 24 * 60 * 60 * 1000;
const SEEN_FILE = 'exchange-seen.json';
const PENDING_FILE = 'exchange-pending-read.json';
const GRAPH_FILE = 'graph.json';
const HEALTH_FILE = 'health.json';
const ARCHIVE_RE = /\.merged-\d{4}-\d{2}-\d{2}(?:-\d+)?$/u;

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function hasFile(dir, name) {
  try {
    return fs.statSync(path.join(dir, name)).isFile();
  } catch {
    return false;
  }
}

function inside(parent, child) {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function rootOfStore(dir) {
  const graph = readJson(path.join(dir, GRAPH_FILE));
  if (graph && typeof graph === 'object' && !Array.isArray(graph)) {
    const root = typeof graph.root === 'string' ? graph.root.trim() : '';
    if (root) return root;
  }
  const health = readJson(path.join(dir, HEALTH_FILE));
  if (health && typeof health === 'object' && typeof health.root === 'string' && health.root.trim()) {
    return health.root.trim();
  }
  return '';
}

function seenRows(dir) {
  const value = readJson(path.join(dir, SEEN_FILE));
  return value && typeof value === 'object' && !Array.isArray(value) ? Object.keys(value) : null;
}

function allDeadKeys(dir) {
  const keys = seenRows(dir);
  if (keys === null) return false;
  const temp = path.resolve(os.tmpdir());
  for (const key of keys) {
    const letter = path.resolve(String(key));
    if (inside(temp, letter)) continue;
    if (fs.existsSync(letter)) return false;
  }
  return true;
}


function hasDeclaration(dir) {
  return hasFile(dir, GRAPH_FILE) || hasFile(dir, HEALTH_FILE);
}

function shaCount(dir) {
  const rows = readJson(path.join(dir, SEEN_FILE));
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) return 0;
  return Object.values(rows).filter((value) => typeof value === 'string' && /^[0-9a-f]{64}$/iu.test(value)).length;
}

function boxesOf(dir) {
  const rows = readJson(path.join(dir, SEEN_FILE));
  if (!rows || typeof rows !== 'object' || Array.isArray(rows)) return [];
  const boxes = new Set();
  for (const key of Object.keys(rows)) {
    const normalized = path.resolve(String(key)).replace(/\\/gu, '/');
    const at = normalized.indexOf('/threads/');
    if (at >= 0) boxes.add(normalized.slice(0, at));
  }
  return [...boxes].sort();
}

function namePrefix(dir) {
  return path.basename(dir).replace(/-[0-9a-f]{8}$/iu, '');
}

function dirBytes(dir) {
  let total = 0;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) total += dirBytes(file);
    else if (entry.isFile()) {
      try { total += fs.statSync(file).size; } catch { /* unreadable file counts as zero */ }
    }
  }
  return total;
}

/**
 * Классифицировать один каталог хранилища.
 * @returns {{kind:'live'|'dead'|'duplicate'|'unknown', root:string, reason:string}}
 */
export function classifyStore(dir, options = {}) {
  const store = path.resolve(String(dir || ''));
  if (ARCHIVE_RE.test(path.basename(store))) return { kind: 'archived', root: '', reason: 'архив .merged-*' };
  let stat;
  try { stat = fs.statSync(store); } catch { return { kind: 'unknown', root: '', reason: 'каталог не читается' }; }
  if (!stat.isDirectory()) return { kind: 'unknown', root: '', reason: 'не каталог' };
  const graphExists = hasFile(store, GRAPH_FILE);
  const healthExists = hasFile(store, HEALTH_FILE);
  if (graphExists) {
    const graph = readJson(path.join(store, GRAPH_FILE));
    if (!graph || typeof graph !== 'object' || Array.isArray(graph)) {
      return { kind: 'unknown', root: '', reason: 'graph.json не разбирается' };
    }
  }
  const root = rootOfStore(store);
  if (!root) {
    if (!graphExists && !healthExists) {
      if (!allDeadKeys(store)) return { kind: 'unknown', root: '', reason: 'нет declaration и есть живые отметки' };
      const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
      const older = Number.isFinite(Number(options.olderThanMs)) ? Number(options.olderThanMs) : DEFAULT_OLDER_THAN_MS;
      return stat.mtimeMs < now - older
        ? { kind: 'dead', root: '', reason: 'нет graph/health, все отметки мёртвые, каталог старый' }
        : { kind: 'unknown', root: '', reason: 'нет graph/health, но каталог моложе порога' };
    }
    return { kind: 'unknown', root: '', reason: 'root не назван' };
  }
  const resolvedRoot = path.resolve(root);
  if (!fs.existsSync(resolvedRoot)) {
    return { kind: 'unknown', root, reason: 'объявленный корень не существует' };
  }
  if (path.basename(store) !== storeName(root)) {
    return { kind: 'duplicate', root, reason: 'имя не канонично для живого корня' };
  }
  return { kind: 'live', root, reason: 'каноническое хранилище живого корня' };
}

function mergeJsonObject(canonicalFile, otherFile) {
  const canonical = readJson(canonicalFile) || {};
  const other = readJson(otherFile) || {};
  if (!canonical || typeof canonical !== 'object' || Array.isArray(canonical)) return false;
  if (!other || typeof other !== 'object' || Array.isArray(other)) return false;
  let changed = false;
  for (const [key, value] of Object.entries(other)) {
    if (!(key in canonical)) { canonical[key] = value; changed = true; continue; }
    const current = canonical[key];
    /* numeric delivery mark не затирается; sha256 union leaves existing. */
    if (typeof current === 'number') continue;
    if (typeof value === 'string' && /^[0-9a-f]{64}$/iu.test(value)
      && typeof current === 'string' && /^[0-9a-f]{64}$/iu.test(current)) continue;
    if (typeof value === 'number') continue;
    if (!current && value) { canonical[key] = value; changed = true; }
  }
  if (changed) fs.writeFileSync(canonicalFile, JSON.stringify(canonical, null, 1) + '\n');
  return changed;
}

function pendingKey(entry) {
  return String(entry && entry.session ? entry.session : '') + '\u0000'
    + path.resolve(String(entry && entry.letter ? entry.letter : ''));
}

function mergePending(canonicalFile, otherFile) {
  const canonical = readJson(canonicalFile);
  const other = readJson(otherFile);
  if (!canonical || !Array.isArray(canonical.entries) || !other || !Array.isArray(other.entries)) return false;
  const known = new Set(canonical.entries.map(pendingKey));
  let changed = false;
  for (const entry of other.entries) {
    const key = pendingKey(entry);
    if (!key || known.has(key)) continue;
    known.add(key);
    canonical.entries.push(entry);
    changed = true;
  }
  if (changed) fs.writeFileSync(canonicalFile, JSON.stringify(canonical, null, 1) + '\n');
  return changed;
}

/** Слить память обмена дубля в канонический каталог. */
export function mergeDuplicate(canonical, other) {
  const seen = path.join(canonical, SEEN_FILE);
  const pending = path.join(canonical, PENDING_FILE);
  if (!fs.existsSync(seen) && hasFile(other, SEEN_FILE)) {
    fs.mkdirSync(canonical, { recursive: true });
    fs.copyFileSync(path.join(other, SEEN_FILE), seen);
  }
  mergeJsonObject(seen, path.join(other, SEEN_FILE));
  if (!fs.existsSync(pending) && hasFile(other, PENDING_FILE)) {
    fs.mkdirSync(canonical, { recursive: true });
    fs.copyFileSync(path.join(other, PENDING_FILE), pending);
  }
  mergePending(pending, path.join(other, PENDING_FILE));
  return { seen, pending };
}

/** План без изменений на диске. */
export function planHygiene({ storeRoot, now = Date.now(), olderThanMs = DEFAULT_OLDER_THAN_MS } = {}) {
  const base = path.resolve(String(storeRoot || ''));
  let entries = [];
  try { entries = fs.readdirSync(base, { withFileTypes: true }); } catch { entries = []; }
  const dead = [];
  const duplicateMap = new Map();
  const noGraph = [];
  const declaredStores = [];
  const duplicates = [];
  let stores = 0;
  let bytes = 0;
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    stores += 1;
    const dir = path.join(base, entry.name);
    const verdict = classifyStore(dir, { now, olderThanMs });
    if (verdict.kind === 'dead') {
      dead.push({ dir, root: verdict.root, reason: verdict.reason });
      bytes += dirBytes(dir);
    } else if (verdict.kind === 'duplicate') {
      const group = duplicateMap.get(verdict.root) || {
        root: verdict.root,
        canonical: path.join(base, storeName(verdict.root)),
        others: [],
      };
      group.others.push(dir);
      group.marks = (group.marks || 0) + shaCount(dir);
      duplicateMap.set(verdict.root, group);
    } else {
      const boxes = boxesOf(dir);
      if (boxes.length > 0 && hasDeclaration(dir)) {
        declaredStores.push({ dir, boxes, prefix: namePrefix(dir) });
      } else if (verdict.kind === 'unknown' && !hasDeclaration(dir) && boxes.length > 0) {
        noGraph.push({ dir, boxes, prefix: namePrefix(dir) });
      }
    }
  }
  const boxGroups = new Map();
  for (const row of noGraph) {
    const key = row.prefix + '\u0000' + row.boxes.join('|');
    const group = boxGroups.get(key) || { root: '', boxes: row.boxes, members: [] };
    group.members.push(row.dir);
    boxGroups.set(key, group);
  }
  for (const group of duplicateMap.values()) duplicates.push(group);
  for (const group of boxGroups.values()) {
    if (group.members.length < 2) continue;
    const pool = [...group.members];
    for (const declared of declaredStores) {
      if (declared.prefix === namePrefix(group.members[0]) && declared.boxes.join('|') === group.boxes.join('|')
        && !pool.includes(declared.dir)) pool.push(declared.dir);
    }
    const ranked = pool.sort((left, right) => {
      const decl = Number(hasDeclaration(right)) - Number(hasDeclaration(left));
      return decl !== 0 ? decl : shaCount(right) - shaCount(left);
    });
    const canonical = ranked[0];
    const others = ranked.slice(1).filter((dir) => !hasDeclaration(dir));
    if (others.length === 0) continue;
    duplicates.push({
      root: '',
      canonical,
      others,
      boxes: group.boxes,
      marks: pool.reduce((sum, dir) => sum + shaCount(dir), 0),
    });
  }
  return {
    dead,
    duplicates,
    totals: { stores, deadCount: dead.length, bytes, duplicateGroups: duplicates.length },
  };
}


/** Имя архива с первым свободным суффиксом: .merged-<date>, -2, -3… */
export function archivedName(name, date, taken) {
  const base = String(name || '');
  const stamp = String(date || '');
  const used = (candidate) => {
    if (typeof taken === 'function') return Boolean(taken(candidate));
    if (taken instanceof Set) return taken.has(candidate);
    if (Array.isArray(taken)) return taken.includes(candidate);
    return false;
  };
  const first = base + '.merged-' + stamp;
  if (!used(first)) return first;
  for (let index = 2; ; index += 1) {
    const candidate = first + '-' + index;
    if (!used(candidate)) return candidate;
  }
}

/** Выполнить план: слить дубли и переименовать, удалить dead. */
export function applyHygiene({ storeRoot, now = Date.now(), olderThanMs = DEFAULT_OLDER_THAN_MS, date } = {}) {
  const plan = planHygiene({ storeRoot, now, olderThanMs });
  const stamp = String(date || new Date(now).toISOString().slice(0, 10)).replace(/[^0-9A-Za-z._-]/gu, '-');
  const renamed = [];
  const deleted = [];
  const merged = [];
  for (const group of plan.duplicates) {
    for (const other of group.others) {
      try {
        mergeDuplicate(group.canonical, other);
        const first = path.basename(other) + '.merged-' + stamp;
        const targetName = archivedName(path.basename(other), stamp,
          (name) => fs.existsSync(path.join(path.dirname(other), name)));
        const target = path.join(path.dirname(other), targetName);
        fs.renameSync(other, target);
        renamed.push({ from: other, to: target, suffix: targetName === first ? 0 : Number(targetName.slice(first.length + 1)) || 2 });
        merged.push(group.canonical);
      } catch (error) {
        return { ok: false, error: String(error && error.message ? error.message : error), plan, renamed, deleted, merged };
      }
    }
  }
  for (const item of plan.dead) {
    try {
      fs.rmSync(item.dir, { recursive: true, force: true });
      deleted.push(item.dir);
    } catch (error) {
      return { ok: false, error: String(error && error.message ? error.message : error), plan, renamed, deleted, merged };
    }
  }
  return { ok: true, plan, renamed, deleted, merged };
}
