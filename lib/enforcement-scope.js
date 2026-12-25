/**
 * 0484: граница защищённого воркспейса.
 *
 * Чистая функция: по рабочему каталогу и списку защищённых корней отвечает,
 * действует ли физическая защита (mount-namespace/ro-bind/песочница) и что
 * именно отключено снаружи. Пути сравниваются лексически после path.resolve:
 * `..` нормализуется, симлинки не разыгрываются как «внутри», сосед с общим
 * префиксом (`/repo-other` при `/repo`) остаётся снаружи.
 */
import path from 'node:path';

export const DISABLED_OUTSIDE = Object.freeze(['physical-write-ban', 'sandbox', 'task-root-guard']);

export const OUTSIDE_WORKSPACE_WARNING = 'Репозиторий вне защищённого воркспейса: '
  + 'физический запрет записи и песочница отключены; действует только текстовый гейт.';

function insideRoot(target, root) {
  const relative = path.relative(root, target);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

/**
 * Граница защиты.
 *
 * @param cwd - рабочий каталог (строка).
 * @param protectedRoots - корни, покрытые физической защитой.
 * @returns {{ protected: boolean, root: string|null, disabled: string[], warning: string }}.
 */
export function enforcementScope({ cwd, protectedRoots } = {}) {
  const target = typeof cwd === 'string' && cwd.trim() ? path.resolve(cwd) : '';
  const roots = (Array.isArray(protectedRoots) ? protectedRoots : [])
    .filter((item) => typeof item === 'string' && item.trim())
    .map((item) => path.resolve(item));
  if (target) {
    for (const root of roots) {
      if (insideRoot(target, root)) {
        return { protected: true, root, disabled: [], warning: '' };
      }
    }
  }
  return {
    protected: false,
    root: null,
    disabled: [...DISABLED_OUTSIDE],
    warning: OUTSIDE_WORKSPACE_WARNING,
  };
}
