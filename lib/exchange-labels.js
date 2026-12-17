import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { exchangeDirs } from './exchange.js';
import { isInsideRoot, normalizePath } from './live.js';

/**
 * Actual working directory of one session, as the host recorded it.
 *
 * The record must carry the FACT, not our request: workflow's --52 is right that a field
 * repeating the addressee lets acceptance pass without evidence. The host writes the real
 * value into its session cache, so the watcher reads it after the start.
 *
 * @returns the path, or null when the host has not written it yet.
 */
export function readSessionCwd(sessionId, options = {}) {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!id) return null;
  const dir = options.sessionCacheDir
    || path.join(os.homedir(), '.dsh', 'storages', 'session_projcache', 'sessions');
  const file = path.join(dir, id + '.json');
  try {
    const doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    const rows = doc && doc.record && doc.record.rows ? doc.record.rows : {};
    const working = rows.workingDirectory && rows.workingDirectory.val;
    const value = working && typeof working === 'object' ? working.path || working.cwd : working;
    if (typeof value === 'string' && value.trim()) return value.trim();
  } catch {
    /* not written yet, or an unexpected shape */
  }
  return null;
}

/** Label of one workspace: the exchange spec next to it, then the config, then its name. */
export function participantLabel(root, participants, exchange) {
  const dirs = exchangeDirs(root, exchange);
  for (const dir of dirs) {
    for (const candidate of [path.join(root, 'docs', 'exchange.md'), path.join(dir, 'participants.md')]) {
      let text = '';
      try {
        text = fs.readFileSync(candidate, 'utf8');
      } catch {
        continue;
      }
      for (const match of text.matchAll(/^-\s+([^:\n]+):\s+`([^`]+)`/gmu)) {
        if (normalizePath(match[2].trim()) === normalizePath(root)) return match[1].trim();
      }
    }
  }
  const configured = participants && typeof participants === 'object' ? Object.entries(participants) : [];
  for (const [label, value] of configured) {
    if (typeof value === 'string' && normalizePath(value) === normalizePath(root)) return label;
  }
  return path.basename(root);
}

export function labelRoots(roots, options = {}) {
  const result = new Map();
  const list = Array.isArray(roots) ? roots.filter((root) => typeof root === 'string' && root.trim()) : [];
  const add = (label, root) => {
    const name = typeof label === 'string' ? label.trim() : '';
    if (!name || !root) return;
    /*
     * A side is often declared by its package folder, not by the workspace root:
     * the channel README points `workflow` at `…/default-workspace/subagent-workflow-v2`.
     * The addressee is the workspace that CONTAINS that folder, otherwise the label
     * silently maps to nothing and nobody is woken.
     */
    const target = list.find((item) => normalizePath(item) === normalizePath(root))
      || list
        .filter((item) => isInsideRoot(root, item))
        .sort((left, right) => normalizePath(right).length - normalizePath(left).length)[0];
    if (!target) return;
    if (!result.has(name)) result.set(name, target);
    const lower = name.toLowerCase();
    if (!result.has(lower)) result.set(lower, target);
  };
  const participants = options.participants && typeof options.participants === 'object' ? options.participants : {};
  for (const [label, value] of Object.entries(participants)) add(label, value);
  const extra = options.exchangeLabels && typeof options.exchangeLabels === 'object' ? options.exchangeLabels : {};
  for (const [label, value] of Object.entries(extra)) {
    const match = list.find((item) => normalizePath(item) === normalizePath(value))
      || list.find((item) => path.basename(item).toLowerCase() === String(value).toLowerCase());
    if (match) add(label, match);
  }
  for (const root of list) {
    try {
      const text = fs.readFileSync(path.join(root, 'docs', 'exchange.md'), 'utf8');
      for (const match of text.matchAll(/^-\s+([^:\n]+):\s+`([^`]+)`/gmu)) add(match[1].trim(), match[2].trim());
    } catch {
      /* no spec in this workspace: the next source decides */
    }
  }
  for (const root of list) {
    const dirs = exchangeDirs(root, options.exchange);
    for (const dir of dirs) {
      let text = '';
      try {
        text = fs.readFileSync(path.join(dir, 'README.md'), 'utf8');
      } catch {
        continue;
      }
      for (const match of text.matchAll(/^\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|/gmu)) add(match[1].trim(), match[2].trim());
    }
  }
  for (const root of list) add(path.basename(root), root);
  return result;
}

/** Addressee labels of one message: `To: a`, `To: a, b` and `To: a; b` all work. */
export function addresseeLabels(to) {
  return String(to || '')
    .split(/[,;]/u)
    .map((item) => item.trim())
    .filter(Boolean);
}
