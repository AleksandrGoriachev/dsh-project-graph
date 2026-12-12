/**
 * Корень акта: единый резолвер проекта, к которому относится решение политики
 * структуры (0436).
 *
 * Прежний дефект: `registerStructurePolicy` фиксировал корень ОДИН раз при
 * загрузке плагина и передавал его во все обработчики. В мультикорневом хосте
 * сессия в проекте A с `structurePolicy: fail` судилась корнем B (currentRoot на
 * момент загрузки): ветка нативных `subagent`/`subagent_fork` и гейт процесса
 * `pwsh` разрешали вызов, а при пустом списке узлов ещё и не оставляли следа.
 *
 * Здесь корень ВЫЧИСЛЯЕТСЯ в момент вызова, по порядку:
 *   target  — путь акта (`rootForPath`), если передан целевой путь записи;
 *   session — корень вызывающей сессии (`sessionWorkspaceRoot` от её cwd);
 *   hint    — корень подписки (захват загрузки, только подсказка);
 *   runtime — `rootOf(runtime)`: currentRoot, первый объявленный, defaultRoot, cwd.
 *
 * Порядок и причина выбора возвращаются вместе с корнем (`{ root, source }`):
 * решение политики обязано называть, чей это проект. Резолвер не бросает.
 *
 * Модуль импортирует только `node:*` и существующий читатель кэша сессий
 * (`readSessionCwd`) — как `lib/structure-policy.js`, он проверяем без хоста.
 */
import path from 'node:path';
import { readSessionCwd } from '../exchange-watch.js';

/** Корень по умолчанию: выбранный в рантайме, иначе первый объявленный. */
export function rootOf(runtime) {
  try {
    if (runtime && typeof runtime.currentRoot === 'function') {
      const current = runtime.currentRoot();
      if (current) return path.resolve(String(current));
    }
    if (runtime && Array.isArray(runtime.roots) && runtime.roots.length > 0) return path.resolve(String(runtime.roots[0]));
    if (runtime && runtime.defaultRoot) return path.resolve(String(runtime.defaultRoot));
  } catch {
    /* резолвер корня может отказать: ниже — cwd */
  }
  return process.cwd();
}

/**
 * Объявленные корни хоста (`runtime.allowedRoots()`) — абсолютными путями.
 *
 * Функция не бросает: реестр воркспейсов может отказать, а политика не имеет
 * права падать из-за выбора корня. Пустые и нестроковые значения пропускаются,
 * повторы схлопываются по пути файловой системы.
 *
 * @param runtime - рантайм плагина.
 * @returns Список абсолютных корней; пустой — корней не объявлено.
 */
export function allowedRootsOf(runtime) {
  const out = [];
  let listed = null;
  try {
    if (runtime && typeof runtime.allowedRoots === 'function') listed = runtime.allowedRoots();
  } catch {
    return out;
  }
  if (!Array.isArray(listed)) return out;
  const seen = new Set();
  for (const item of listed) {
    if (typeof item !== 'string' || !item.trim()) continue;
    let absolute;
    try {
      absolute = path.resolve(item);
    } catch {
      continue;
    }
    const key = comparePathOf(absolute);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(absolute);
  }
  return out;
}

/**
 * Путь для сравнения корней: прямые слэши, без хвостового разделителя; на
 * Windows — нижний регистр, потому что файловая система регистр не различает.
 */
export function comparePathOf(value) {
  let text = String(value || '').replace(/\\/gu, '/').replace(/\/+$/u, '');
  if (process.platform === 'win32') text = text.toLowerCase();
  return text;
}

/** Корень содержит путь (на границе сегмента, а не по префиксу строки). */
function containsPath(root, target) {
  const base = comparePathOf(root);
  const targetKey = comparePathOf(target);
  if (!base || !targetKey) return false;
  if (targetKey === base) return true;
  return targetKey.startsWith(base + '/');
}

/** Абсолютный путь записи; null — проверять нечего. */
export function absoluteTargetOf(root, value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return null;
  try {
    return path.isAbsolute(text) ? path.resolve(text) : path.resolve(root, text);
  } catch {
    return null;
  }
}

/**
 * Корень объявленного проекта, которому принадлежит путь: САМЫЙ ДЛИННЫЙ корень
 * из `runtime.allowedRoots()`, содержащий цель (на Windows — без учёта регистра).
 *
 * @param runtime - рантайм плагина (`allowedRoots()` — список воркспейсов).
 * @param target - путь акта; относительный резолвится от корня по умолчанию.
 * @returns Абсолютный корень или пустая строка: путь вне всех корней.
 */
function targetRootOf(runtime, target) {
  const text = typeof target === 'string' ? target.trim() : '';
  if (!text) return '';
  const roots = allowedRootsOf(runtime);
  if (roots.length === 0) return '';
  const absolute = absoluteTargetOf(rootOf(runtime), text);
  if (!absolute) return '';
  let best = '';
  for (const candidate of roots) {
    if (!containsPath(candidate, absolute)) continue;
    if (!best || candidate.length > best.length) best = candidate;
  }
  return best;
}

/**
 * Корень проекта, которому принадлежит путь (`0117`).
 *
 * Из `runtime.allowedRoots()` выбирается САМЫЙ ДЛИННЫЙ корень, содержащий
 * `target` (на Windows — без учёта регистра): конфиг читается у того корня, куда
 * идёт запись, а не у первого корня хоста. Путь вне всех корней (и корни, которых
 * нет) не превращаются в корень: возвращается корень рантайма (currentRoot,
 * первый объявленный, defaultRoot), затем cwd. Сама функция не бросает.
 *
 * @param runtime - рантайм плагина (`allowedRoots()` — список воркспейсов).
 * @param target - путь записи (абсолютный или относительный — от корня по умолчанию).
 * @returns Абсолютный корень проекта.
 */
export function rootForPath(runtime, target) {
  return targetRootOf(runtime, target) || rootOf(runtime);
}

/**
 * Рабочий каталог вызывающей сессии, как его записал хост (0342).
 *
 * Читается существующим резолвером кэша сессий (`readSessionCwd`) — тем же, что
 * использует присутствие в lib/index.js. Каталог кэша рантайм называет явно,
 * если хост его задал; иначе действует умолчание резолвера. Нет сессии, нет
 * записи или сбой чтения — пустая строка: гейт обязан откатиться к прежнему
 * поведению, а не открыть запись. Функция не бросает.
 *
 * @param runtime - рантайм плагина (`sessionCacheDir` необязателен).
 * @param sessionId - вызывающая сессия.
 * @returns Абсолютный каталог сессии или пустая строка.
 */
function sessionCwdOf(runtime, sessionId) {
  const id = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!id) return '';
  let cacheDir = '';
  try {
    if (runtime && typeof runtime.sessionCacheDir === 'string') cacheDir = runtime.sessionCacheDir.trim();
  } catch {
    cacheDir = '';
  }
  try {
    const cwd = readSessionCwd(id, cacheDir ? { sessionCacheDir: cacheDir } : {});
    return typeof cwd === 'string' ? cwd.trim() : '';
  } catch {
    return '';
  }
}

/**
 * Корень проекта, в котором лежит каталог сессии (0342).
 *
 * То же правило, что у присутствия (`ownWorkspaceRoot` в lib/index.js): сначала
 * точное совпадение с объявленным корнем, затем самый длинный корень, содержащий
 * cwd. Каталог вне всех корней корнем не становится: возвращается пустая строка,
 * и гейт работает как раньше. Функция не бросает.
 *
 * @param roots - объявленные корни (`allowedRootsOf`).
 * @param cwd - каталог сессии.
 * @returns Абсолютный корень или пустая строка.
 */
function sessionWorkspaceRoot(roots, cwd) {
  const list = Array.isArray(roots) ? roots : [];
  const text = typeof cwd === 'string' ? cwd.trim() : '';
  if (!text) return '';
  let resolved;
  try {
    resolved = path.resolve(text);
  } catch {
    return '';
  }
  const exact = list.find((candidate) => comparePathOf(candidate) === comparePathOf(resolved));
  if (exact) return exact;
  let best = '';
  for (const candidate of list) {
    if (!containsPath(candidate, resolved)) continue;
    if (!best || candidate.length > best.length) best = candidate;
  }
  return best;
}

/**
 * Корень вызывающей сессии для относительного пути записи (0342).
 *
 * Нет сессии, нет cwd или каталог вне объявленных корней — пустая строка:
 * вызывающий оставляет путь относительным, и действует прежнее поведение
 * (`rootForPath` от корня рантайма). Ошибка чтения не бросается наружу.
 *
 * @param runtime - рантайм плагина.
 * @param sessionId - вызывающая сессия.
 * @returns Абсолютный корень сессии или пустая строка.
 */
export function writeSessionRoot(runtime, sessionId) {
  try {
    return sessionWorkspaceRoot(allowedRootsOf(runtime), sessionCwdOf(runtime, sessionId));
  } catch {
    return '';
  }
}

/**
 * Корень акта: проект, к которому относится решение политики (0436).
 *
 * Порядок источников — target, session, hint, runtime; первый найденный решает,
 * и его имя возвращается полем `source`, чтобы решение и журнал называли не
 * только путь, но и причину выбора. Подсказка подписки (hint) — именно подсказка:
 * она не перебивает корень вызывающей сессии. Функция не бросает.
 *
 * @param options.runtime - рантайм плагина.
 * @param options.session - id вызывающей сессии (может быть пустым).
 * @param options.target - путь акта, если решение вызвано записью.
 * @param options.hint - корень подписки (захват загрузки плагина).
 * @returns `{ root, source }`, source ∈ target|session|hint|runtime.
 */
export function resolveActRoot({ runtime, session, target, hint } = {}) {
  try {
    const fromTarget = targetRootOf(runtime, target);
    if (fromTarget) return { root: fromTarget, source: 'target' };
    const fromSession = sessionWorkspaceRoot(allowedRootsOf(runtime), sessionCwdOf(runtime, session));
    if (fromSession) return { root: fromSession, source: 'session' };
    const text = typeof hint === 'string' ? hint.trim() : '';
    if (text) {
      try {
        return { root: path.resolve(text), source: 'hint' };
      } catch {
        /* подсказка не путь: решает рантайм */
      }
    }
  } catch {
    /* резолвер не имеет права падать: ниже — последний резерв */
  }
  return { root: rootOf(runtime), source: 'runtime' };
}

/**
 * Событие журнала, когда у корня акта нет объявленных узлов (0436).
 *
 * Молчаливый allow при пустом списке узлов — дыра: вызов прошёл мимо политики и
 * не оставил следа. Detail называет корень и источник решения.
 *
 * @param act - результат {@link resolveActRoot}.
 * @returns Текст события для поля `detail`.
 */
export function actRootMissDetail(act) {
  const root = act && act.root ? String(act.root) : '';
  const source = act && act.source ? String(act.source) : 'runtime';
  return 'structure-miss: корень акта ' + root + ' (' + source + '), узлов нет';
}
