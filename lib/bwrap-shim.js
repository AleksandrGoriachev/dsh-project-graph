/**
 * 0482: bwrap-совместимый план для DSH runnerCommand (на unshare).
 *
 * Чистая функция: разбирает аргументы bwrap-профиля, которые присылает DSH, и
 * собирает shell-скрипт монтирования. Ничего не исполняет и не пишет.
 *
 * Поддержано ровно то, что даёт профиль DSH: --ro-bind, --bind, --dev, --proc,
 * --tmpfs, --unshare-pid, --die-with-parent, --chdir и `--`. Неизвестный флаг —
 * отказ `unknown-bwrap-flag`, а не догадка.
 */
import path from 'node:path';

export const PRODUCT_DIRS = Object.freeze(['lib', 'test', 'tools', 'checks', 'spec', 'presets', 'structure']);

function quote(value) {
  return "'" + String(value).replace(/'/gu, "'\\''") + "'";
}

function shellScript(model) {
  const lines = [
    'set -e',
    'mount_bind() { src="$1"; dst="$2"; mode="$3"; [ -e "$src" ] || { echo "bwrap-shim: нет источника $src" >&2; exit 125; }; '
      + '[ -e "$dst" ] || { echo "bwrap-shim: нет цели $dst" >&2; exit 125; }; '
      + 'if [ "$src" = "/" ] && [ "$dst" = "/" ]; then mount -o remount,ro,bind /; '
      + 'else mount --bind "$src" "$dst"; if [ "$mode" = ro ]; then mount -o remount,ro,bind "$dst"; else mount -o remount,rw,bind "$dst"; fi; fi; }',
    'mount_ro_sub() { d="$1"; [ -d "$d" ] || return 0; mount --bind "$d" "$d" && mount -o remount,ro,bind "$d"; }',
  ];
  for (const operation of model.operations) {
    if (operation.type === 'ro' || operation.type === 'rw') {
      lines.push('mount_bind ' + quote(operation.src) + ' ' + quote(operation.dst) + ' ' + (operation.type === 'ro' ? 'ro' : 'rw'));
    } else if (operation.type === 'dev') {
      /* bwrap при недоступном dev не падает; так же и здесь — предупреждение. */
      lines.push('mount --rbind /dev ' + quote(operation.dst) + ' 2>/dev/null || echo "bwrap-shim: dev пропущен" >&2');
    } else if (operation.type === 'proc') {
      if (model.pidNamespace) {
        /* 0483: в новом PID-namespace нужен свежий procfs, иначе /proc/self пуст. */
        lines.push('mount -t proc proc ' + quote(operation.dst) + ' 2>/dev/null || { '
          + 'echo "bwrap-shim: proc-mount-failed: не удалось смонтировать свежий procfs в PID-namespace" >&2; exit 125; }');
      } else {
        lines.push('mount --rbind /proc ' + quote(operation.dst) + ' 2>/dev/null || echo "bwrap-shim: proc пропущен" >&2');
      }
    } else if (operation.type === 'tmpfs') {
      lines.push('mount -t tmpfs tmpfs ' + quote(operation.dst) + ' 2>/dev/null || { echo "bwrap-shim: tmpfs не смонтирован" >&2; exit 125; }');
    }
  }
  /* Физический запрет: после rw-bind воркспейса продуктовые подкаталоги — ro. */
  for (const root of model.rwRoots) {
    for (const dir of PRODUCT_DIRS) {
      lines.push('mount_ro_sub ' + quote(path.posix.join(root, dir)));
    }
  }
  if (model.chdir) lines.push('cd ' + quote(model.chdir));
  lines.push('exec "$@"');
  return lines.join('\n');
}

/**
 * План шима.
 *
 * @param argv - аргументы bwrap-профиля и команда после `--`.
 * @returns {{ ok: boolean, code?: string, error?: string, script?: string,
 *   operations?: Array, roDirs?: string[], rwRoots?: string[],
 *   commandArgs?: string[], unsharePid?: boolean, dieWithParent?: boolean }}.
 */
export function planShim(argv) {
  const args = (Array.isArray(argv) ? argv : []).map((item) => String(item));
  const operations = [];
  let chdir = '';
  let unsharePid = false;
  let dieWithParent = false;
  let index = 0;
  const valueOf = (name) => {
    const value = args[index + 1];
    if (value === undefined) return null;
    index += 2;
    return value;
  };
  while (index < args.length) {
    const arg = args[index];
    if (arg === '--') {
      index += 1;
      break;
    }
    if (arg === '--ro-bind' || arg === '--bind') {
      const src = valueOf(arg);
      if (src === null) return { ok: false, code: 'missing-value', error: arg + ' требует SRC DST' };
      const dst = args[index];
      if (dst === undefined) return { ok: false, code: 'missing-value', error: arg + ' требует SRC DST' };
      index += 1;
      operations.push({ type: arg === '--ro-bind' ? 'ro' : 'rw', src, dst });
      continue;
    }
    if (arg === '--dev' || arg === '--proc' || arg === '--tmpfs') {
      const dst = valueOf(arg);
      if (dst === null) return { ok: false, code: 'missing-value', error: arg + ' требует путь' };
      operations.push({ type: arg.slice(2), dst });
      continue;
    }
    if (arg === '--chdir') {
      const value = valueOf(arg);
      if (value === null) return { ok: false, code: 'missing-value', error: '--chdir требует каталог' };
      chdir = value;
      continue;
    }
    if (arg.startsWith('--chdir=')) {
      chdir = arg.slice('--chdir='.length);
      index += 1;
      continue;
    }
    if (arg === '--unshare-pid') {
      unsharePid = true;
      index += 1;
      continue;
    }
    if (arg === '--die-with-parent') {
      dieWithParent = true;
      index += 1;
      continue;
    }
    return { ok: false, code: 'unknown-bwrap-flag', error: 'неизвестный bwrap-флаг: ' + arg };
  }
  if (index >= args.length) return { ok: false, code: 'missing-command', error: 'после -- нужна команда' };
  const commandArgs = args.slice(index);
  const roDirs = operations.filter((item) => item.type === 'ro').map((item) => item.src);
  const rwRoots = [...new Set(operations.filter((item) => item.type === 'rw' && item.src === item.dst)
    .map((item) => item.dst))];
  const pidNamespace = unsharePid && !dieWithParent;
  const model = { operations, roDirs, rwRoots, chdir, commandArgs, unsharePid, dieWithParent, pidNamespace };
  return {
    ok: true,
    script: shellScript(model),
    operations,
    roDirs,
    rwRoots,
    chdir,
    commandArgs,
    unsharePid,
    dieWithParent,
    procMode: pidNamespace ? 'fresh' : 'rbind',
    pidNamespace,
  };
}

/**
 * 0483: argv unshare для плана. `--die-with-parent` намеренно НЕ даёт
 * `--kill-child`: фоновый job.mjs обязан пережить завершение раннера.
 */
export function shimUnshareArgs(plan) {
  const args = ['--user', '--map-root-user', '--mount'];
  /*
   * 0483: PID-namespace убивает фоновых детей при выходе init (ядро), даже без
   * --kill-child. Поэтому сессия с --die-with-parent (рабочий job.mjs) PID-
   * namespace не создаёт; mount/userns остаются. Без die — создаёт.
   */
  if (plan && plan.unsharePid && !plan.dieWithParent) args.push('--pid', '--fork');
  return args;
}
