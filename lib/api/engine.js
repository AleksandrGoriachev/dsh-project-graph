/**
 * Движок и проверка отчётов (задание 0616).
 *
 * Тела перенесены из lib/api.js дословно: selectRoot, карта движка
 * (engineRootsFile, enginePathKey, sameEngineRoot, readEngineMap,
 * readEngineVersion, engineDeployedAt, configEngineRecord, absentEngine,
 * mappedEngine), readEngine, проверка review.json (checkReviewArtifact,
 * reviewCliCandidates, reviewSignatureProblem) и uniqueStrings. Те же проверки,
 * те же тексты отказов, тот же вердикт по review.json.
 *
 * api.js остаётся проводкой: импортирует этот модуль и сохраняет публичные
 * экспорты selectRoot, readEngine, checkReviewArtifact и DEFAULT_ENGINE_ROOTS
 * (те же объекты функций и та же строка), тел перенесённых функций не остаётся.
 *
 * Сравнение путей samePath осталось помощником api.js (он берёт его из
 * api/runtime.js) и приходит регистрацией setEngineDeps при загрузке — тот же
 * приём, что setNodeDeps у api/nodes.js: импортов api.js у модуля нет, цикла
 * импортов тоже. До регистрации вызов отказывает понятной ошибкой, а не
 * падает на undefined.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { isPlainObject } from '../api-shared.js';

/* 0616: регистрация вместо импорта: модуль не тянет api.js, цикла импортов нет. */
let engineDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setEngineDeps(deps) {
  engineDepsRecord = deps;
}

function engineDeps() {
  if (!engineDepsRecord) throw new Error('api/engine: api.js не зарегистрировал помощников');
  return engineDepsRecord;
}

/** Сравнение путей одно на репозиторий: api.js передаёт его регистрацией. */
function samePath(left, right) { return engineDeps().samePath(left, right); }

/** Pick the requested root, or the default one; refuse anything unlisted. */

export function selectRoot(runtime, requested) {
  const allowed = runtime.allowedRoots();
  const value = typeof requested === 'string' && requested.trim() ? requested.trim() : '';
  if (!value) {
    /*
     * The workspace registry may arrive after the runtime is built, so defaultRoot
     * can be null while the allowed list is already populated. Falling back to the
     * first allowed root keeps query-less requests working instead of pretending the
     * project list is empty.
     */
    const fallback = runtime.defaultRoot || (allowed.length > 0 ? allowed[0] : null);
    if (!fallback) return { root: null, error: 'нет ни одного корня проекта: задайте roots в cordis.patch.yml' };
    return { root: fallback, error: null };
  }
  if (!path.isAbsolute(value)) return { root: null, error: 'корень должен быть абсолютным путём: ' + value };
  const resolved = path.resolve(value);
  const match = allowed.find((root) => samePath(root, resolved));
  if (!match) return { root: null, error: 'корень вне разрешённого списка: ' + resolved };
  return { root: match, error: null };
}

/**
 * Read, merge, validate and lay out one project's structure.
 *
 * @returns Everything the panel shows: the graph, errors, warnings, the sources
 *   that produced it, the layout and the summary counts.
 */
/** Where the engine lives inside the repository that serves it. */
const ENGINE_SUBDIR = path.join('docs', 'subagent-workflow');

/** Default workspace -> engine-repository map; the environment overrides it. */
export const DEFAULT_ENGINE_ROOTS = path.join('.dsh', 'workflow', 'engine-roots.json');

/**
 * Absolute path of the engine map: `WF_ENGINE_ROOTS` when set, otherwise
 * `~/.dsh/workflow/engine-roots.json`. Read on every call, never cached: the
 * checks and tests point the variable at a temporary file.
 */
function engineRootsFile() {
  const fromEnv = typeof process !== 'undefined' && process.env ? process.env.WF_ENGINE_ROOTS : '';
  const configured = typeof fromEnv === 'string' && fromEnv.trim() ? fromEnv.trim() : '';
  if (configured) return path.resolve(configured);
  try {
    return path.join(os.homedir(), DEFAULT_ENGINE_ROOTS);
  } catch {
    return path.resolve(DEFAULT_ENGINE_ROOTS);
  }
}

/** One path key for both platforms: trailing separator dropped, case folded on Windows. */
function enginePathKey(value) {
  const resolved = path.resolve(String(value || ''));
  const trimmed = resolved.length > path.parse(resolved).root.length
    ? resolved.replace(/[\\/]+$/u, '')
    : resolved;
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

/** Does a map key name this workspace? File-system rules, not string equality. */
function sameEngineRoot(left, right) {
  try {
    return enginePathKey(left) === enginePathKey(right);
  } catch {
    return false;
  }
}

/**
 * Read the workspace -> engine-repository map and return the entry for `root`.
 *
 * A missing or broken map, a non-object document, an empty value and a record
 * whose repository has no engine are all "no record": the caller must see the
 * `absent` state, never an exception.
 */
function readEngineMap(root, mapFile) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  for (const [key, value] of Object.entries(parsed)) {
    const rawKey = String(key || '').trim();
    const rawValue = typeof value === 'string' ? value.trim() : '';
    /*
     * Only absolute paths are links. A relative key or value would be resolved
     * against the current directory of whoever reads the map, so the same file
     * would name a different engine in every process — a false link. Such a
     * record is "no record": the caller sees absent, never an engine that was
     * not declared.
     */
    if (!rawKey || !path.isAbsolute(rawKey)) continue;
    if (!rawValue || !path.isAbsolute(rawValue)) continue;
    if (!sameEngineRoot(rawKey, root)) continue;
    try {
      return { repo: path.resolve(rawValue), mapFile };
    } catch {
      return null;
    }
  }
  return null;
}

/** Version from `VERSION`, or null when the engine is not there. */
function readEngineVersion(dir) {
  try {
    const text = fs.readFileSync(path.join(dir, 'VERSION'), 'utf8').trim();
    return text || null;
  } catch {
    return null;
  }
}

/** Is a complete engine present in `dir`? VERSION alone is not an engine. */
function engineDeployedAt(dir) {
  try {
    return fs.existsSync(path.join(dir, 'workflow.config.json')) && readEngineVersion(dir) !== null;
  } catch {
    return false;
  }
}

/**
 * The engine link declared in the plugin config: `config.engines.roots`.
 *
 * The config is the declarative half of the link: it names a repository per
 * absolute workspace path, in the same block the plugin loads from
 * cordis.patch.yml. Three answers, because the caller must not guess:
 *
 * - `record`: a repository is declared for this workspace;
 * - `none`:   the config does not speak about this workspace;
 * - `broken`: the block is malformed, or the declared value is not an absolute
 *              path. The config keeps precedence over the map, so a broken
 *              declaration must read as "no link" rather than open the door to
 *              a weaker source behind the person's back.
 *
 * A key that is not an absolute path is not a declaration at all: it would be
 * resolved against the current directory of whoever reads the config, so the
 * same file would link a different workspace in every process. Such a key is
 * skipped — the config stays silent about this workspace and the map may answer,
 * exactly as it does when the block has no entry for the workspace.
 *
 * @param workspace - absolute workspace path.
 * @param runtime - plugin runtime (createGraphRuntime) or a raw config object.
 */
function configEngineRecord(workspace, runtime) {
  const source = runtime && typeof runtime === 'object' && !Array.isArray(runtime) ? runtime : null;
  if (!source || !workspace) return { state: 'none' };
  let engines;
  try {
    engines = source.engines;
  } catch {
    return { state: 'broken' };
  }
  if (engines === undefined || engines === null) return { state: 'none' };
  if (typeof engines !== 'object' || Array.isArray(engines)) return { state: 'broken' };
  let roots;
  try {
    roots = engines.roots;
  } catch {
    return { state: 'broken' };
  }
  if (roots === undefined || roots === null) return { state: 'none' };
  if (typeof roots !== 'object' || Array.isArray(roots)) return { state: 'broken' };
  for (const [key, value] of Object.entries(roots)) {
    const rawKey = String(key || '').trim();
    /*
     * Mirror of the map rule: only absolute keys name a workspace. A relative
     * key ("delta", ".", "..\delta") depends on the reader's current directory;
     * it is not a declaration and must not shadow the map by accident.
     */
    if (!rawKey || !path.isAbsolute(rawKey)) continue;
    let matches = false;
    try {
      matches = sameEngineRoot(rawKey, workspace);
    } catch {
      matches = false;
    }
    if (!matches) continue;
    if (typeof value !== 'string' || !value.trim()) return { state: 'broken' };
    const target = value.trim();
    if (!path.isAbsolute(target)) return { state: 'broken' };
    return { state: 'record', repo: path.resolve(target) };
  }
  return { state: 'none' };
}

/** The "no engine anywhere" answer: a state with a source, never an exception. */
function absentEngine(mapFile) {
  return {
    installed: false,
    mode: 'absent',
    path: null,
    root: null,
    version: null,
    source: 'none',
    deployed: false,
    dir: 'docs/subagent-workflow',
    mapFile,
  };
}

/** One absolute engine directory as the contract shows it, whichever source named it. */
function mappedEngine(dir, source, extra = {}) {
  const absolute = path.resolve(dir);
  return {
    installed: true,
    mode: 'mapped',
    path: absolute,
    root: absolute,
    version: readEngineVersion(absolute),
    source,
    deployed: true,
    dir: 'docs/subagent-workflow',
    ...extra,
  };
}

/**
 * Where the workflow engine is for this workspace, and which version.
 *
 * Four answers, because "the plugin is installed", "the engine is here", "the
 * link is declared in the config" and "the link is chosen in the panel map" are
 * four different facts:
 *
 * - `local`:  the engine is inside the workspace (`<root>/docs/subagent-workflow`);
 * - `mapped` + `source: 'config'`: `config.engines.roots[<workspace>]` names the
 *   repository; it wins over the map, and the map is not consulted at all;
 * - `mapped` + `source: 'mapping'`: the map (`~/.dsh/workflow/engine-roots.json`,
 *   env `WF_ENGINE_ROOTS`) names the repository;
 * - `absent`: none of the above — a choice of two routes, not a failure.
 *
 * The second argument is the plugin runtime (or a raw config object carrying
 * `engines`). Called without it, the resolver keeps the T8 behaviour: local →
 * map → absent. A broken config, a broken map, a relative path and a record
 * without an engine are all "no link", never an exception.
 *
 * The legacy `deployed`/`dir` fields stay for the panel and the old tests, but
 * `installed`, `mode`, `path`, `root`, `version` and `source` are the contract.
 */
export function readEngine(root, runtime) {
  const workspace = String(root || '').trim();
  const localDir = path.join(workspace || '.', ENGINE_SUBDIR);
  const localVersion = readEngineVersion(localDir);
  const localDeployed = Boolean(workspace) && engineDeployedAt(localDir);

  if (localDeployed) {
    const absolute = path.resolve(localDir);
    return {
      installed: true,
      mode: 'local',
      path: absolute,
      root: absolute,
      version: localVersion,
      source: 'workspace',
      deployed: true,
      dir: 'docs/subagent-workflow',
    };
  }

  /*
   * The config is consulted first and, when it names this workspace, it decides
   * alone: its broken value is "no link", not an invitation to take the map
   * instead. The map is read only when the config is silent about the workspace.
   */
  const declared = configEngineRecord(workspace, runtime);
  if (declared.state === 'broken') return absentEngine(engineRootsFile());
  if (declared.state === 'record') {
    const externalDir = path.join(declared.repo, ENGINE_SUBDIR);
    if (engineDeployedAt(externalDir)) {
      return mappedEngine(externalDir, 'config', { repo: declared.repo });
    }
    return absentEngine(engineRootsFile());
  }

  const mapFile = engineRootsFile();
  const mapped = readEngineMap(workspace, mapFile);
  if (mapped) {
    const externalDir = path.join(mapped.repo, ENGINE_SUBDIR);
    if (engineDeployedAt(externalDir)) {
      return mappedEngine(externalDir, 'mapping', { mapFile, repo: mapped.repo });
    }
  }

  return absentEngine(mapFile);
}

/**
 * 0361: проверка review.json движковым CLI до квитанции.
 *
 * Отказ приёмки 0355 стоил лишнего прогона ревьюера: форма review.json (нет
 * reviewer/verdict) выяснялась на спавне приёмщика. Движок отдал свой
 * валидатор (письмо workflow--246): check-review.mjs --file <review.json>
 * --task <каталог> [--json]; коды 0 — ок, 1 — отказ, 2 — нет файла или
 * аргумента; с --json печатает {ok, errors, hints, releaseReady, remarks}.
 * Функция запускает этот CLI и возвращает его вердикт, поэтому второго мнения
 * о схеме здесь нет.
 *
 * Два уточнения к ответу:
 * - где искать CLI: движок проекта (<root>/docs/subagent-workflow), затем
 *   движок из карты ~/.dsh/workflow/engine-roots.json (WF_ENGINE_ROOTS). Нет
 *   ни одного — available: false и причина в errors, но не исключение: проект
 *   без движка работает как раньше (инвариант 1).
 * - подпись ревью: непустые reviewer (или reviewerNode — плагин считает их
 *   одним фактом, см. lib/review-receipts.js) и verdict. Схема движка знает
 *   decision, а отказ 0355 называл именно эти поля, поэтому причина называется
 *   по имени поля; значение verdict не толкуется — его проверяет приёмка.
 *
 * @param root - корень проекта.
 * @param taskDir - каталог задания: абсолютный или относительно корня.
 * @returns {{ ok: boolean, code: number|null, errors: string[],
 *   hints: string[], available: boolean }} code — код выхода CLI (0/1/2),
 *   null — CLI не найден или не запустился; ok — CLI сказал ok и подпись на месте.
 */
export function checkReviewArtifact(root, taskDir) {
  const workspace = path.resolve(String(root || '.'));
  const task = path.resolve(workspace, String(taskDir || '.'));
  const reviewFile = path.join(task, 'review.json');
  const candidates = reviewCliCandidates(workspace);
  let cli = null;
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) { cli = candidate; break; }
    } catch { /* the next candidate may be the engine this project actually has */ }
  }
  if (!cli) {
    return {
      ok: false,
      code: null,
      errors: ['движковый CLI check-review.mjs не найден: ' + candidates.join(', ')],
      hints: ['Без движка review.json проверяется при приёмке: '
        + 'проверка до квитанции доступна только в проекте с движком.'],
      available: false,
    };
  }
  if (!fs.existsSync(reviewFile)) {
    return {
      ok: false,
      code: 2,
      errors: ['нет файла review.json: ' + reviewFile],
      hints: ['Ревьюер пишет review.json в каталог задания: ' + task],
      available: true,
    };
  }
  let run;
  try {
    run = spawnSync(process.execPath, [cli, '--file', reviewFile, '--task', task, '--json'], {
      cwd: workspace, encoding: 'utf8', timeout: 120000, windowsHide: true,
    });
  } catch (error) {
    return {
      ok: false,
      code: null,
      errors: ['движковый CLI не запустился: ' + (error && error.message ? error.message : String(error))],
      hints: ['Проверьте, что Node может запустить ' + cli + ', и повторите.'],
      available: true,
    };
  }
  const status = typeof run.status === 'number' ? run.status : null;
  const stdout = String(run.stdout || '').trim();
  let parsed = null;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const said = stdout || String(run.stderr || '').trim() || 'нет вывода';
    return {
      ok: false,
      code: status,
      errors: ['check-review.mjs не вернул JSON (код ' + String(status) + '): ' + said],
      hints: [],
      available: true,
    };
  }
  const signature = reviewSignatureProblem(reviewFile);
  const errors = uniqueStrings([
    ...(Array.isArray(parsed.errors) ? parsed.errors : []),
    ...signature.errors,
  ]);
  const hints = uniqueStrings([
    ...(Array.isArray(parsed.hints) ? parsed.hints : []),
    ...signature.hints,
  ]);
  const ok = parsed.ok === true && signature.ok === true && errors.length === 0;
  return {
    ok,
    code: ok ? 0 : (status === 2 ? 2 : 1),
    errors,
    hints,
    available: true,
  };
}

/**
 * Где может лежать движковый check-review.mjs (0361).
 *
 * Сначала движок проекта: панель уже считает его движком при <root>/docs/
 * subagent-workflow (readEngine, режим local). Затем внешний движок из карты
 * engine-roots.json — тот же резолвер, что у ссылки движка, но без конфига
 * плагина: у функции нет рантайма. Обе точки читаются только на существование
 * файла; порядок не меняет вердикт, если CLI есть в одной из них.
 */
function reviewCliCandidates(workspace) {
  const list = [path.join(workspace, ENGINE_SUBDIR, 'scripts', 'check-review.mjs')];
  const mapped = readEngineMap(workspace, engineRootsFile());
  if (mapped) list.push(path.join(mapped.repo, ENGINE_SUBDIR, 'scripts', 'check-review.mjs'));
  return list;
}

/**
 * Подпись ревью в review.json (0361): непустые reviewer/reviewerNode и verdict.
 *
 * Схема движка проверяет decision и remarks; отказ приёмки 0355 называл
 * отсутствие reviewer/verdict, и узнавать об этом после ревью — потерянный
 * прогон. Нечитаемый файл и не объект не дают новых ошибок: форму уже назвал
 * движковый CLI, дублировать его отказ незачем.
 */
function reviewSignatureProblem(reviewFile) {
  let review;
  try {
    review = JSON.parse(fs.readFileSync(reviewFile, 'utf8').replace(/^\uFEFF/u, ''));
  } catch {
    return { ok: true, errors: [], hints: [] };
  }
  if (!isPlainObject(review)) return { ok: true, errors: [], hints: [] };
  const reviewer = typeof review.reviewer === 'string' ? review.reviewer.trim() : '';
  const reviewerNode = typeof review.reviewerNode === 'string' ? review.reviewerNode.trim() : '';
  const verdict = typeof review.verdict === 'string' ? review.verdict.trim() : '';
  const errors = [];
  if (!reviewer && !reviewerNode) {
    errors.push('review.reviewer: не назван ревьюер — нужно непустое reviewer или reviewerNode');
  }
  if (!verdict) errors.push('review.verdict: не назван вердикт ревьюера — нужна непустая строка');
  return {
    ok: errors.length === 0,
    errors,
    hints: errors.length === 0
      ? []
      : ['Подпись ревью: reviewer — кто проверил, verdict — его решение; '
        + 'приёмка 0355 отказывала без них уже после ревью.'],
  };
}

/** Unique non-empty strings in first-seen order: CLI and our checks must not echo twice. */
function uniqueStrings(list) {
  const seen = new Set();
  const rows = [];
  for (const item of list) {
    const value = String(item === undefined || item === null ? '' : item).trim();
    if (!value || seen.has(value)) continue;
    seen.add(value);
    rows.push(value);
  }
  return rows;
}

/* 0616: uniqueStrings отдаётся наружу, чтобы домен движка проверялся отдельно. */
export { uniqueStrings };
