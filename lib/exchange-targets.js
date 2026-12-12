import fs from 'node:fs';
import { toArchivedSet } from './exchange-archive.js';

/**
 * Normalize a Session header to `session-<uuid>`.
 *
 * @returns the normalized id, or an empty string when the letter carries none.
 */
export function normalizeSession(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  if (/^session-/iu.test(text)) return 'session-' + text.slice('session-'.length).trim();
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(text)
    ? 'session-' + text
    : text;
}
/**
 * 0231: сессия адресата из переписки — первой, затем самые свежие. Субагентские сессии
 * (judge) отказывают «owned by subagent routing», а собственная сессия участника — нет.
 * @param {string[]} candidates
 * @param {Map<string,string>|object} peers
 * @param {string} label
 * @returns {string[]} не больше трёх
 */
export function preferPeerSession(candidates, peers, label) {
  const list = (Array.isArray(candidates) ? candidates : []).filter((item) => typeof item === 'string' && item.trim() !== '');
  const key = String(label == null ? '' : label).trim().toLowerCase();
  const rawPeer = peers && typeof peers.get === 'function' ? peers.get(key) : (peers ? peers[key] : undefined);
  const peer = rawPeer && /^session-[0-9a-f]{8}-/iu.test(String(rawPeer)) ? String(rawPeer) : null;
  if (!peer) return list.slice(0, 3);
  return [String(peer), ...list.filter((item) => item !== peer)].slice(0, 3);
}
/**
 * 0232: childId всех запущенных узлов из launches.jsonl — это субагентские сессии,
 * им controller.prompt отказывает (owned by subagent routing). Координатора там нет.
 */
export function spawnedSessionIds(launchFile) {
  const ids = new Set();
  try {
    const text = fs.readFileSync(launchFile, 'utf8');
    for (const line of text.split(String.fromCharCode(10))) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        if (row && typeof row.childId === 'string' && row.childId) ids.add(row.childId);
      } catch { /* битая строка журнала не должна ломать доставку */ }
    }
  } catch { /* журнала нет — фильтр пуст */ }
  return ids;
}
/**
 * 0232: кандидаты доставки = свежие сессии минус субагенты, сессия адресата первой.
 * @param {string[]} candidates
 * @param {Set<string>|string[]} spawned
 * @param {Map<string,string>|object} peers
 * @param {string} label
 * @returns {string[]} не больше трёх
 */
export function deliverableSessions(candidates, spawned, peers, label, archived) {
  const blocked = spawned instanceof Set ? spawned : new Set(Array.isArray(spawned) ? spawned : []);
  const archivedSet = toArchivedSet(archived);
  const list = (Array.isArray(candidates) ? candidates : [])
    .filter((id) => typeof id === 'string' && id.trim() !== '' && !blocked.has(id) && !archivedSet.has(id));
  const key = String(label == null ? '' : label).trim().toLowerCase();
  const rawPeer = peers && typeof peers.get === 'function' ? peers.get(key) : (peers ? peers[key] : undefined);
  /* 0233: session-unknown и прочие не-сессии не должны становиться адресатом. */
  const peer = rawPeer && /^session-[0-9a-f]{8}-/iu.test(String(rawPeer)) && !archivedSet.has(String(rawPeer)) ? String(rawPeer) : null;
  const ordered = peer && !blocked.has(peer)
    ? [peer, ...list.filter((id) => id !== peer)]
    : list;
  return ordered.slice(0, 3);
}
