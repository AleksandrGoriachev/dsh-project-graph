#!/usr/bin/env node
/**
 * 0479: CLI-прототип запуска команды в mount-namespace с ro-bind продуктовых
 * каталогов. Не подключён к pre-execute и не включён по умолчанию.
 *
 * Использование:
 *   node tools/ro-bind-run.mjs --root <dir> --allow <path>... -- <command...>
 *   node tools/ro-bind-run.mjs --help
 *
 * Коды: 0 — команда успешна или показана помощь; иной код — код команды;
 * 2 — ошибка аргументов/плана/недоступность namespace (без тихого запуска).
 */
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { buildRoBindPlan, roBindRefusal } from '../lib/ro-bind.js';

function usage() {
  console.log('Использование: node tools/ro-bind-run.mjs --root <dir> --allow <path>... -- <command...>');
  console.log('  --root DIR   корень проекта');
  console.log('  --allow PATH путь задания, остающийся rw (можно несколько)');
  console.log('  --           конец опций, далее команда');
  console.log('  --help       эта справка');
}

function parseArgs(argv) {
  const args = { root: '', allow: [], command: [], help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') { args.help = true; return args; }
    if (arg === '--') { args.command = argv.slice(index + 1); return args; }
    if (arg === '--root') {
      const value = argv[index + 1];
      if (!value) throw new Error('--root требует каталог');
      args.root = value;
      index += 1;
      continue;
    }
    if (arg === '--allow') {
      const value = argv[index + 1];
      if (!value) throw new Error('--allow требует путь');
      args.allow.push(value);
      index += 1;
      continue;
    }
    throw new Error('неизвестный аргумент: ' + arg);
  }
  return args;
}

/** Факты доступности: unshare в PATH, uid не root, user-namespace работает. */
function detectCapabilities() {
  const found = spawnSync('sh', ['-c', 'command -v unshare'], { encoding: 'utf8', timeout: 10000 });
  const unsharePath = found.status === 0 ? String(found.stdout || '').trim() : '';
  const capabilities = {
    unshare: Boolean(unsharePath),
    unsharePath,
    isRoot: typeof process.getuid === 'function' && process.getuid() === 0,
    userNamespace: false,
  };
  if (capabilities.unshare) {
    const probe = spawnSync(unsharePath, ['--user', '--map-root-user', '--mount', 'sh', '-c', 'true'],
      { encoding: 'utf8', timeout: 15000 });
    capabilities.userNamespace = probe.status === 0;
  }
  return capabilities;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error('ro-bind: ' + error.message);
    usage();
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    usage();
    return;
  }
  const capabilities = detectCapabilities();
  const refusal = roBindRefusal(capabilities);
  if (refusal) {
    console.error('ro-bind: отказ (' + refusal.code + '): ' + refusal.reason + '. Запуск без изоляции запрещён.');
    process.exitCode = 2;
    return;
  }
  const plan = buildRoBindPlan({ root: args.root, allow: args.allow, command: args.command, capabilities });
  if (!plan.ok) {
    console.error('ro-bind: отказ (' + plan.code + '): ' + plan.reason);
    process.exitCode = 2;
    return;
  }
  const result = spawnSync(plan.command[0], plan.command.slice(1), {
    stdio: 'inherit',
    cwd: path.resolve(String(args.root || '.')),
    env: { ...process.env, HOME: process.env.HOME || os.homedir() },
  });
  if (result.error) {
    console.error('ro-bind: запуск не удался: ' + result.error.message);
    process.exitCode = 2;
    return;
  }
  process.exitCode = typeof result.status === 'number' ? result.status : 1;
}

main();
