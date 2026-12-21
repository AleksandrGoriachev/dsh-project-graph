#!/usr/bin/env node
/**
 * Independent check of the exchange channel registry (task 0431).
 *
 * Reads `<root>/coordination/channel.json` for every `--root` and checks:
 *   1) the file exists and its form is valid (readChannel names the field);
 *   2) `self` is a participant whose `root` is the checked root (normalized
 *      path, without case on Windows);
 *   3) the copies of the channel agree (compareChannels names the participant
 *      and the field).
 *
 * The tool only reads: nothing is written, no network, no clock.
 *
 * Usage: node tools/check-channel.mjs --root <dir> [--root <dir> ...] [--json]
 *   --root DIR  workspace root to check; repeatable, at least one is required
 *   --json      machine report instead of text
 *   --help      this help
 *
 * Exit codes: 0 — every root passes and the copies agree; 1 — a violation,
 * printed as `<file>: <field> — <reason>`; 2 — bad arguments or no directory.
 * Success prints `CHANNEL OK: N участников, M корней`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { compareChannels, readChannel, samePath } from '../lib/exchange/registry.js';

/** Where the registry lives inside a workspace root. */
const CHANNEL_PARTS = ['coordination', 'channel.json'];

class ArgError extends Error {}

function usage() {
  console.error('Использование: node tools/check-channel.mjs --root <dir> [--root <dir> ...] [--json]');
  console.error('  --root DIR  корень воркспейса для проверки (можно несколько раз)');
  console.error('  --json      машинный отчёт вместо текста');
  console.error('  --help      показать справку');
}

function parseArgs(argv) {
  const args = { roots: [], json: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') args.json = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--root') {
      const value = argv[index + 1];
      if (!value || value.startsWith('-')) throw new ArgError('--root требует каталог');
      args.roots.push(value);
      index += 1;
    } else if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length);
      if (!value) throw new ArgError('--root требует каталог');
      args.roots.push(value);
    } else {
      throw new ArgError('неизвестный аргумент: ' + arg);
    }
  }
  return args;
}

function isDirectory(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/** Path of the registry of one root, as it is named in the report. */
function channelFile(root) {
  return path.join(root, ...CHANNEL_PARTS);
}

/** Text form of one side of a difference: participant as `id (root)`. */
function describeSide(value) {
  if (value === null || value === undefined) return 'нет';
  if (typeof value === 'object') return String(value.id || '') + ' (' + String(value.root || '') + ')';
  return String(value);
}

/** Why the copies diverged, in one phrase, with the side that has it. */
function describeDifference(difference) {
  if (difference.left === null) return 'участник есть только в этой копии: ' + describeSide(difference.right);
  if (difference.right === null) return 'участник есть только в первой копии: ' + describeSide(difference.left);
  return 'копии расходятся: ' + describeSide(difference.left) + ' ≠ ' + describeSide(difference.right);
}

/** Participant of this exact root, matched by id without case. */
function selfParticipant(channel) {
  const wanted = String(channel.self || '').toLowerCase();
  return channel.participants.find((entry) => entry.id.toLowerCase() === wanted) || null;
}

/**
 * Check every root and the agreement of their copies.
 * @param roots - absolute workspace roots.
 * @returns report with `ok`, counts, files and named violations.
 */
function inspect(roots) {
  const violations = [];
  const channels = [];
  for (const root of roots) {
    const file = channelFile(root);
    const channel = readChannel(file);
    if (!channel.ok) {
      for (const error of channel.errors) violations.push({ file, field: error.field, message: error.message });
      continue;
    }
    channels.push({ root, file, channel });
    const self = selfParticipant(channel);
    if (!self) {
      violations.push({
        file,
        field: 'self',
        message: 'self называет участника, которого нет в participants: ' + channel.self,
      });
    } else if (!samePath(self.root, root)) {
      violations.push({
        file,
        field: 'self',
        message: 'self=' + channel.self + ', root участника ' + self.root + ' не равен проверяемому ' + root,
      });
    }
  }
  const reference = channels[0] || null;
  for (const other of channels.slice(1)) {
    for (const difference of compareChannels(reference.channel, other.channel).differences) {
      violations.push({ file: other.file, field: difference.field, message: describeDifference(difference) });
    }
  }
  return {
    ok: violations.length === 0,
    roots: roots.length,
    participants: reference ? reference.channel.participants.length : 0,
    channel: reference ? reference.channel.channel : null,
    files: roots.map(channelFile),
    violations,
  };
}

/** Text report: one OK line, or one named violation per line. */
function printText(report) {
  if (report.ok) {
    console.log('CHANNEL OK: ' + report.participants + ' участников, ' + report.roots + ' корней');
    return;
  }
  for (const violation of report.violations) {
    console.log(violation.file + ': ' + violation.field + ' — ' + violation.message);
  }
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error('ОШИБКА: ' + error.message);
    usage();
    process.exit(2);
    return;
  }
  if (args.help) {
    usage();
    process.exit(0);
    return;
  }
  if (args.roots.length === 0) {
    console.error('ОШИБКА: нужен хотя бы один --root');
    usage();
    process.exit(2);
    return;
  }
  const roots = args.roots.map((root) => path.resolve(root));
  for (const root of roots) {
    if (!isDirectory(root)) {
      console.error('ОШИБКА: каталог не найден: ' + root);
      process.exit(2);
      return;
    }
  }
  const report = inspect(roots);
  if (args.json) console.log(JSON.stringify(report, null, 2));
  else printText(report);
  process.exit(report.ok ? 0 : 1);
}

main();
