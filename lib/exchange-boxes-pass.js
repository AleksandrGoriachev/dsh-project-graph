import fs from 'node:fs';
import path from 'node:path';
import { isInsideRoot } from './live.js';
import { normalizePath } from './live.js';
import { shouldWatchBox } from './exchange-state.js';

/**
 * Boxes that exist beside the workspaces but are NOT scanned by the watcher
 * (задание 0339).
 *
 * The watcher sees only the roots it is given and the folders the structure
 * declares. A mailbox created as a sibling workspace — its own
 * `coordination/threads` — therefore stayed invisible: nobody scanned it and
 * nobody said so. This inventory names that gap. It is a READ-ONLY diagnostic:
 * it adds no root, delivers nothing and changes no decision.
 *
 * Candidates are the shared portal `<parent>/coordination` of every allowed
 * root and `<parent>/<sibling>/coordination` for every sibling directory in
 * that parent. A candidate counts as a box only when its `threads` is a real
 * directory. Watched boxes (`boxDirs`/`declaredBoxes`/`watchedBoxes`) never
 * enter the result; comparison is case-insensitive on Windows, and the result
 * has no duplicate paths.
 *
 * @param {{ allowedRoots?: string[], boxDirs?: string[], declaredBoxes?: string[],
 *   watchedBoxes?: string[], candidateBoxes?: string[], maxSiblings?: number }} [options]
 * @returns {{ unwatchedBoxes: string[], watchedBoxes: string[], watchedCount: number,
 *   unwatchedCount: number }}
 */
export function unwatchedExchangeBoxes(options = {}) {
  const roots = [];
  const rootKeys = new Set();
  const addRoot = (value) => {
    if (typeof value !== 'string' || !value.trim()) return;
    const resolved = path.resolve(value.trim());
    const key = normalizePath(resolved);
    if (!key || rootKeys.has(key)) return;
    rootKeys.add(key);
    roots.push(resolved);
  };
  for (const root of Array.isArray(options.allowedRoots) ? options.allowedRoots : []) addRoot(root);

  const watched = [];
  const watchedKeys = new Set();
  const addWatched = (value) => {
    if (typeof value !== 'string' || !value.trim()) return;
    const resolved = path.resolve(value.trim());
    const key = normalizePath(resolved);
    if (!key || watchedKeys.has(key)) return;
    watchedKeys.add(key);
    watched.push(resolved);
  };
  for (const list of [options.boxDirs, options.declaredBoxes, options.watchedBoxes]) {
    for (const item of Array.isArray(list) ? list : []) addWatched(item);
  }
  const isWatched = (candidate) => {
    const key = normalizePath(candidate);
    if (!key) return true;
    if (watchedKeys.has(key)) return true;
    /* A candidate inside a scanned box is scanned as part of it. */
    return watched.some((box) => isInsideRoot(candidate, box));
  };

  const maxSiblings = Number.isFinite(options.maxSiblings) && options.maxSiblings > 0
    ? Math.trunc(options.maxSiblings)
    : 1000;
  const parents = [];
  const parentKeys = new Set();
  for (const root of roots) {
    const parent = path.dirname(root);
    const key = normalizePath(parent);
    /* A drive/share root has no meaningful sibling list and is its own parent. */
    if (!key || key === normalizePath(root) || parentKeys.has(key)) continue;
    parentKeys.add(key);
    parents.push(parent);
  }

  const found = [];
  const foundKeys = new Set();
  const addCandidate = (candidate) => {
    const resolved = path.resolve(candidate);
    const key = normalizePath(resolved);
    if (!key || foundKeys.has(key)) return;
    let stat;
    try {
      stat = fs.statSync(path.join(resolved, 'threads'));
    } catch {
      return;
    }
    if (!stat.isDirectory() || isWatched(resolved)) return;
    foundKeys.add(key);
    found.push(resolved);
  };
  for (const item of Array.isArray(options.candidateBoxes) ? options.candidateBoxes : []) addCandidate(item);
  for (const parent of parents) {
    /* The shared portal beside the workspaces (usually already watched). */
    addCandidate(path.join(parent, 'coordination'));
    let entries = [];
    try {
      entries = fs.readdirSync(parent, { withFileTypes: true });
    } catch {
      continue;
    }
    let inspected = 0;
    for (const entry of entries) {
      if (inspected >= maxSiblings) break;
      if (!entry.isDirectory()) continue;
      inspected += 1;
      addCandidate(path.join(parent, entry.name, 'coordination'));
    }
  }
  found.sort((left, right) => normalizePath(left).localeCompare(normalizePath(right)));
  return {
    unwatchedBoxes: found,
    watchedBoxes: watched,
    watchedCount: watched.length,
    unwatchedCount: found.length,
  };
}

/**
 * Boxes of the inventory that may join the scan of THIS pass (задание 0340).
 *
 * In-memory only; a watched box is not added twice; `threads` is re-checked.
 * @param {{ allowedRoots?: string[], unwatchedBoxes?: string[], watchedBoxes?: string[] }} [options]
 */
export function autowatchExchangeBoxes(options = {}) {
  const parents = [];
  const parentKeys = new Set();
  const roots = [];
  for (const root of Array.isArray(options.allowedRoots) ? options.allowedRoots : []) {
    if (typeof root !== 'string' || !root.trim()) continue;
    const resolved = path.resolve(root.trim());
    roots.push(resolved);
    const parent = path.dirname(resolved);
    const key = normalizePath(parent);
    /* A drive/share root has no meaningful sibling list and is its own parent. */
    if (!key || key === normalizePath(resolved) || parentKeys.has(key)) continue;
    parentKeys.add(key);
    parents.push(parent);
  }
  const watched = [];
  const watchedKeys = new Set();
  for (const item of Array.isArray(options.watchedBoxes) ? options.watchedBoxes : []) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const resolved = path.resolve(item.trim());
    const key = normalizePath(resolved);
    if (!key || watchedKeys.has(key)) continue;
    watchedKeys.add(key);
    watched.push(resolved);
  }
  const isWatched = (candidate) => {
    const key = normalizePath(candidate);
    if (!key) return true;
    if (watchedKeys.has(key)) return true;
    return watched.some((box) => isInsideRoot(candidate, box));
  };
  const added = [];
  const addedKeys = new Set();
  const skipped = [];
  for (const item of Array.isArray(options.unwatchedBoxes) ? options.unwatchedBoxes : []) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const resolved = path.resolve(item.trim());
    const key = normalizePath(resolved);
    if (!key || addedKeys.has(key) || isWatched(resolved)) continue;
    /* Вне родителя корней: для временного корня это чужой ящик, код в статусе. */
    if (!parents.some((parent) => isInsideRoot(resolved, parent))) {
      if (roots.some((root) => !shouldWatchBox({ root, box: resolved }))) {
        skipped.push({ box: resolved, code: 'box-temp-outside' });
      }
      continue;
    }
    const owner = roots.find((root) => isInsideRoot(resolved, path.dirname(root)));
    if (owner && !shouldWatchBox({ root: owner, box: resolved })) {
      skipped.push({ box: resolved, code: 'box-temp-outside' });
      continue;
    }
    try {
      if (!fs.statSync(path.join(resolved, 'threads')).isDirectory()) continue;
    } catch {
      continue;
    }
    addedKeys.add(key);
    added.push(resolved);
  }
  if (skipped.length > 0) added.skippedBoxes = skipped;
  return added;
}
