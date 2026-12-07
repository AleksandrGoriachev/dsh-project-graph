/**
 * Channel registry: the exchange path as a checked object (task 0431).
 *
 * A workspace joins the exchange by declaring `coordination/channel.json`:
 * version 2, the channel name, which participant owns this root, and the
 * participants with their absolute roots. This module reads that file, names
 * every form violation by field, resolves a participant by id or label, and
 * compares copies so that a divergence names the participant and the field.
 *
 * The registry never guesses participants from the project structure: only the
 * declared file and its paths are read. No network, no clock, nothing written.
 *
 * Shapes: `readChannel` returns the channel *name* in `channel` (exactly as the
 * file declares it) plus the resolved `self` and `participants`; `resolveParticipant`
 * and `compareChannels` accept that result, the parsed file, or any object with
 * a `participants` array.
 */
import fs from 'node:fs';
import path from 'node:path';

/** The only file version this module understands. */
const VERSION = 2;
const WINDOWS = process.platform === 'win32';

/** Trimmed string, or the empty string: nothing is guessed from other types. */
function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Participant list of a readChannel result, a parsed file or a bare array. */
function participantList(channel) {
  if (Array.isArray(channel)) return channel;
  if (channel && typeof channel === 'object' && Array.isArray(channel.participants)) return channel.participants;
  return [];
}

/** A participant is exposed by the three declared fields only. */
function participantOf(entry) {
  return {
    id: text(entry && entry.id),
    label: text(entry && entry.label),
    root: text(entry && entry.root),
  };
}

/** Channel name: a plain string, the object's own field, or nothing. */
function channelName(channel) {
  if (typeof channel === 'string') return text(channel);
  if (channel && typeof channel === 'object') return text(channel.channel);
  return '';
}

/** Readable form of an arbitrary value for a named refusal. */
function shown(value) {
  if (value === undefined) return 'ничего';
  if (typeof value === 'string') return value === '' ? 'пустая строка' : value;
  try {
    return String(JSON.stringify(value));
  } catch {
    return String(value);
  }
}

/** Absolute root: drive or UNC letter form on Windows, path.isAbsolute elsewhere. */
function absoluteRoot(value) {
  if (path.isAbsolute(value)) return true;
  return /^[A-Za-z]:[\\/]/u.test(value) || /^\\\\/u.test(value);
}

/** One form for comparison: resolved path, forward slashes, no trailing slash. */
function normalizedPath(value) {
  return path.resolve(value).replace(/[\\/]+$/u, '').replace(/\\/gu, '/');
}

/**
 * Do two declarations name the same root? Windows compares without case after
 * resolve; other systems compare exactly. Empty values never match.
 * @param left - first root.
 * @param right - second root.
 * @returns boolean.
 */
export function samePath(left, right) {
  const first = text(left);
  const second = text(right);
  if (!first || !second) return false;
  const a = normalizedPath(first);
  const b = normalizedPath(second);
  return WINDOWS ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Form violations of a parsed channel file, each addressed by field.
 * Unknown top-level fields are ignored on purpose: they are spare room for the
 * branches and statuses of stage 1.
 * @param channel - parsed `channel.json` (not the text, not the path).
 * @returns array of `{ field, message }`, empty when the form is valid.
 */
export function registryProblems(channel) {
  if (!channel || typeof channel !== 'object' || Array.isArray(channel)) {
    return [{ field: 'file', message: 'ожидается объект channel.json, получено ' + shown(channel) }];
  }
  const problems = [];
  if (!Number.isInteger(channel.version) || channel.version !== VERSION) {
    problems.push({ field: 'version', message: 'version должен быть целым ' + VERSION + ', получено ' + shown(channel.version) });
  }
  if (text(channel.channel) === '') {
    problems.push({ field: 'channel', message: 'channel должен быть непустой строкой' });
  }
  const participants = channel.participants;
  if (!Array.isArray(participants) || participants.length === 0) {
    problems.push({ field: 'participants', message: 'participants должен быть непустым массивом' });
  } else {
    const ids = new Set();
    const labels = new Set();
    for (let index = 0; index < participants.length; index += 1) {
      const entry = participants[index];
      const prefix = 'participants[' + index + ']';
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        problems.push({ field: prefix, message: 'ожидается объект участника' });
        continue;
      }
      const id = text(entry.id);
      const label = text(entry.label);
      const root = text(entry.root);
      if (id === '') problems.push({ field: prefix + '.id', message: 'id должен быть непустой строкой' });
      else if (ids.has(id.toLowerCase())) problems.push({ field: prefix + '.id', message: 'повтор id: ' + id });
      else ids.add(id.toLowerCase());
      if (label === '') problems.push({ field: prefix + '.label', message: 'label должен быть непустой строкой' });
      else if (labels.has(label.toLowerCase())) problems.push({ field: prefix + '.label', message: 'повтор label: ' + label });
      else labels.add(label.toLowerCase());
      if (root === '') problems.push({ field: prefix + '.root', message: 'root должен быть непустой строкой' });
      else if (!absoluteRoot(root)) problems.push({ field: prefix + '.root', message: 'root должен быть абсолютным путём: ' + root });
    }
  }
  const self = text(channel.self);
  const known = Array.isArray(participants) && participants.some((entry) => text(entry && entry.id).toLowerCase() === self.toLowerCase());
  if (self === '') problems.push({ field: 'self', message: 'self должен называть участника по id' });
  else if (Array.isArray(participants) && !known) {
    problems.push({ field: 'self', message: 'self называет участника, которого нет в participants: ' + self });
  }
  return problems;
}

/** Refusal result with the same shape as a successful read. */
function refusal(errors) {
  return { ok: false, channel: null, self: null, participants: [], errors };
}

/**
 * Read a channel file. A missing or unreadable file is a refusal whose message
 * carries the file name; broken JSON is a refusal as well. Refusals carry
 * `{ field, message }` errors, so a caller names what to fix.
 * @param file - path to `coordination/channel.json`.
 * @returns `{ ok, channel, self, participants, errors }`.
 */
export function readChannel(file) {
  const name = typeof file === 'string' ? file : shown(file);
  let source;
  try {
    source = fs.readFileSync(name, 'utf8');
  } catch (error) {
    const reason = error && error.code ? String(error.code) : 'ошибка чтения';
    return refusal([{ field: 'file', message: 'файл не читается: ' + name + ' (' + reason + ')' }]);
  }
  let data;
  try {
    data = JSON.parse(source.replace(/^\uFEFF/u, ''));
  } catch (error) {
    return refusal([{ field: 'file', message: 'файл не разбирается как JSON: ' + name + ' (' + error.message + ')' }]);
  }
  const errors = registryProblems(data);
  if (errors.length > 0) return refusal(errors);
  return {
    ok: true,
    channel: text(data.channel),
    self: text(data.self),
    participants: data.participants.map((entry) => participantOf(entry)),
    errors: [],
  };
}

/**
 * Resolve a participant by id first, then by label; both without case. A
 * foreign token is `null` — the registry never invents a participant.
 * @param channel - readChannel result, parsed file or object with participants.
 * @param token - id or label as written by a person.
 * @returns `{ id, label, root }` or null.
 */
export function resolveParticipant(channel, token) {
  const wanted = text(token).toLowerCase();
  if (wanted === '') return null;
  const entries = participantList(channel);
  for (const entry of entries) {
    if (text(entry && entry.id).toLowerCase() === wanted) return participantOf(entry);
  }
  for (const entry of entries) {
    if (text(entry && entry.label).toLowerCase() === wanted) return participantOf(entry);
  }
  return null;
}

/** Participants by lower-cased id: the id is the identity, order is not. */
function participantMap(channel) {
  const map = new Map();
  for (const entry of participantList(channel)) {
    const id = text(entry && entry.id);
    if (id === '') continue;
    const key = id.toLowerCase();
    if (!map.has(key)) map.set(key, entry);
  }
  return map;
}

/**
 * Compare two copies of the channel. Participants are matched by id regardless
 * of order; a divergence is named by field: `channel`, `participants.<id>.root`,
 * `participants.<id>.label`, or `participants.<id>` when a participant is only
 * in one copy.
 * @param left - first channel (reference copy).
 * @param right - second channel.
 * @returns `{ same, differences: [{ field, left, right }] }`.
 */
export function compareChannels(left, right) {
  const differences = [];
  const leftName = channelName(left);
  const rightName = channelName(right);
  if (leftName !== rightName) differences.push({ field: 'channel', left: leftName, right: rightName });
  const leftMap = participantMap(left);
  const rightMap = participantMap(right);
  const keys = [...new Set([...leftMap.keys(), ...rightMap.keys()])].sort();
  for (const key of keys) {
    const a = leftMap.get(key);
    const b = rightMap.get(key);
    if (!a || !b) {
      const present = participantOf(a || b);
      differences.push({
        field: 'participants.' + present.id,
        left: a ? present : null,
        right: b ? present : null,
      });
      continue;
    }
    const id = text(a.id) || text(b.id);
    if (text(a.label) !== text(b.label)) {
      differences.push({ field: 'participants.' + id + '.label', left: text(a.label), right: text(b.label) });
    }
    if (!samePath(a.root, b.root)) {
      differences.push({ field: 'participants.' + id + '.root', left: text(a.root), right: text(b.root) });
    }
  }
  return { same: differences.length === 0, differences };
}
