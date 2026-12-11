#!/usr/bin/env node
/**
 * 0482: bwrap-совместимый раннер DSH на unshare.
 *
 *   node tools/bwrap-shim.mjs --ro-bind / / --dev /dev --unshare-pid --proc /proc \
 *     --die-with-parent --tmpfs /tmp --bind <root> <root> --chdir <root> -- <command...>
 *   node tools/bwrap-shim.mjs --probe
 *
 * Код возврата команды пробрасывается. Namespace недоступен — отказ с кодом 125
 * (никогда не запускаем без изоляции). Ошибка профиля — 2.
 */
import { spawnSync } from 'node:child_process';
import { planShim, shimUnshareArgs } from '../lib/bwrap-shim.js';

function usage() {
  console.log('Использование: node tools/bwrap-shim.mjs [bwrap-профиль] -- <command...>');
  console.log('  --probe  проверить доступность unshare/user-namespace (0/125)');
  console.log('  --help   эта справка');
}

function detect() {
  const found = spawnSync('sh', ['-c', 'command -v unshare'], { encoding: 'utf8', timeout: 10000 });
  const unsharePath = found.status === 0 ? String(found.stdout || '').trim() : '';
  if (!unsharePath) return { available: false, unsharePath: '', reason: 'unshare не найден в PATH' };
  const probe = spawnSync(unsharePath, ['--user', '--map-root-user', '--mount', 'sh', '-c', 'true'],
    { encoding: 'utf8', timeout: 15000 });
  if (probe.status !== 0) {
    return { available: false, unsharePath, reason: 'user namespace не работает (unshare --user --map-root-user --mount)' };
  }
  return { available: true, unsharePath, reason: '' };
}

function main() {
  const argv = process.argv.slice(2);
  if (argv.length === 0 || argv[0] === '--help' || argv[0] === '-h') {
    usage();
    return;
  }
  if (argv[0] === '--probe') {
    const capability = detect();
    if (!capability.available) console.error('bwrap-shim: отказ (125): ' + capability.reason);
    process.exitCode = capability.available ? 0 : 125;
    return;
  }
  const capability = detect();
  if (!capability.available) {
    console.error('bwrap-shim: отказ (125): ' + capability.reason + '. Запуск без изоляции запрещён.');
    process.exitCode = 125;
    return;
  }
  const plan = planShim(argv);
  if (!plan.ok) {
    console.error('bwrap-shim: отказ (' + plan.code + '): ' + plan.error);
    process.exitCode = 2;
    return;
  }
  /* 0483: --die-with-parent НЕ маппится в --kill-child: фоновый job.mjs должен пережить раннер. */
  const command = [capability.unsharePath, ...shimUnshareArgs(plan), '--', 'sh', '-c', plan.script, 'bwrap-shim', ...plan.commandArgs];
  const result = spawnSync(command[0], command.slice(1), { stdio: 'inherit' });
  if (result.error) {
    console.error('bwrap-shim: запуск не удался: ' + result.error.message);
    process.exitCode = 125;
    return;
  }
  process.exitCode = typeof result.status === 'number' ? result.status : 1;
}

main();
