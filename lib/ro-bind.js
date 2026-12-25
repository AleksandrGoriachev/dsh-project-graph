/**
 * 0479: план физического запрета записи в mount-namespace (прототип).
 *
 * Чистая функция: никаких mount, git и файловых операций — только нормализация
 * путей и сборка команды. Доступность namespace проверяет вызывающий
 * (`detectRoBindCapabilities` в CLI), план получает её фактом.
 *
 * Продуктовые каталоги монтируются в namespace read-only; пути `--allow`
 * перемонтируются rw после ro (точечное разрешение). Команда запускается
 * через `unshare --user --map-root-user --mount`, поэтому uid снаружи не root.
 */
import path from 'node:path';

export const RO_DIRS = Object.freeze([
  'lib', 'test', 'tools', 'checks', 'spec', 'presets', 'structure',
]);

/** Доступность namespace: факты, а не догадки. */
export function roBindAvailability(capabilities = {}) {
  const value = capabilities && typeof capabilities === 'object' ? capabilities : {};
  return {
    unshare: value.unshare === true,
    userNamespace: value.userNamespace === true,
    isRoot: value.isRoot === true,
    unsharePath: typeof value.unsharePath === 'string' ? value.unsharePath : '',
  };
}

/** Причина отказа плана или null: прототип не запускается без изоляции. */
export function roBindRefusal(capabilities = {}) {
  const available = roBindAvailability(capabilities);
  if (!available.unshare) return { code: 'unshare-missing', reason: 'unshare не найден в PATH' };
  if (available.isRoot) {
    return { code: 'running-as-root', reason: 'прототип рассчитан на uid не root: root запускает без user-namespace' };
  }
  if (!available.userNamespace) {
    return { code: 'user-namespace-unavailable', reason: 'user namespace не работает (unshare --user --map-root-user --mount true завершился ошибкой)' };
  }
  return null;
}

function quote(value) {
  return "'" + String(value).replace(/'/gu, "'\\''") + "'";
}

function relativeInside(root, target) {
  const relative = path.relative(root, target);
  if (!relative) return '';
  if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return null;
  return relative.split(path.sep).join('/');
}

/**
 * План обёртки.
 *
 * @param root - корень проекта.
 * @param allow - пути задания, которые остаются rw (файлы/каталоги внутри root).
 * @param command - argv команды (без оболочки).
 * @param capabilities - { unshare, userNamespace, isRoot, unsharePath }.
 * @returns { ok, code?, reason?, root?, roDirs?, rwPaths?, command?, script? }.
 */
export function buildRoBindPlan({ root, allow = [], command = [], capabilities = {} } = {}) {
  const refusal = roBindRefusal(capabilities);
  if (refusal) return { ok: false, ...refusal };
  const base = path.resolve(String(root || ''));
  const args = Array.isArray(command) ? command.map((item) => String(item)) : [];
  if (!String(root || '').trim()) return { ok: false, code: 'root-missing', reason: '--root обязателен' };
  if (args.length === 0) return { ok: false, code: 'command-missing', reason: 'после -- нужна команда' };
  const rwPaths = [];
  for (const item of Array.isArray(allow) ? allow : []) {
    const target = path.resolve(base, String(item));
    const relative = relativeInside(base, target);
    if (relative === null) {
      return { ok: false, code: 'allow-outside-root', reason: 'разрешённый путь вне корня проекта: ' + item };
    }
    if (relative && !rwPaths.includes(relative)) rwPaths.push(relative);
  }
  const roDirs = RO_DIRS.map((dir) => path.join(base, dir));
  const lines = [
    'set -e',
    'root=' + quote(base),
    'mount_ro() { d="$1"; [ -d "$root/$d" ] || return 0; mount --bind "$root/$d" "$root/$d"; mount -o remount,ro,bind "$root/$d"; }',
    ...RO_DIRS.map((dir) => 'mount_ro ' + quote(dir)),
    'mount_rw() { d="$1"; [ -e "$root/$d" ] || return 0; mount --bind "$root/$d" "$root/$d"; mount -o remount,rw,bind "$root/$d"; }',
    ...rwPaths.map((item) => 'mount_rw ' + quote(item)),
    'cd "$root"',
    'exec "$@"',
  ];
  const script = lines.join('\n');
  return {
    ok: true,
    root: base,
    roDirs,
    rwPaths,
    script,
    command: ['unshare', '--user', '--map-root-user', '--mount', '--', 'sh', '-c', script, 'ro-bind-run', ...args],
  };
}
