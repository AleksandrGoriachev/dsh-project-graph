/**
 * 0590: домен обновлений lib/api.js — проверка и установка workflow, обновление
 * структуры и движка, проверка релиза и git-обвязка связанного каталога.
 *
 * Тела, коды и тексты перенесены один в один. Помощники api.js (движок, службы
 * рантайма, имя и версия плагина) здесь не копируются: api.js регистрирует их в
 * lib/api-shared.js, а модуль берёт их оттуда при вызове — импорта api.js и
 * цикла нет (тот же приём, что у setGraphReader в 0586).
 *
 * context: { runtime, url, res, rel, method, sendJson }.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { apiDeps } from './api-shared.js';
import { fetchRelease, isOutdated, releaseStatus } from './release.js';
import { installFromRelease, updateCopiedInstall } from './release-install.js';

/** Имя плагина: одно объявление живёт в api.js, здесь только чтение. */
function pluginName() { return apiDeps().PLUGIN_NAME; }

/** Версия плагина: считается один раз в api.js из package.json. */
function pluginVersion() { return apiDeps().PLUGIN_VERSION; }

/** Движок workspace: резолв корней и карты остался в api.js. */
function readEngine(root, runtime) { return apiDeps().readEngine(root, runtime); }

/** Служба рантайма: один читатель на репозиторий — в api.js. */
function readRuntimeService(runtime, name) { return apiDeps().readRuntimeService(runtime, name); }

/** Текст причины отказа службы — тот же, что в api.js. */
function reasonOf(error) { return apiDeps().reasonOf(error); }

/** What to do about each refusal of the workflow plugin install, in one sentence. */
const WORKFLOW_INSTALL_FIX = {
  'no-spec': 'Задайте workflowInstallSpec в cordis.patch.yml плагина: строку установки пакета dsh-workflow-console.',
  'no-manager': 'Установка идёт через службу pluginManager: проверьте, что в DSH загружен плагин управления плагинами.',
  'already-installed': 'Плагин уже стоит в профиле (так отвечает хост со службой hmr). Повторная установка в остальных хостах безопасна: она переустанавливает тот же пакет и отвечает applied без поля version. Версию берите из plugin.version в статусе; другую версию — удалите плагин (Настройки → Плагины) и поставьте заново.',
  'not-bundle': 'Пакет не объявляет dsh.bundle, то есть это не плагин DSH. В спеке должен быть пакет плагина (dsh-workflow-console), а не корень спецификации.',
  'incompatible-version': 'Пакет требует другую версию DSH: обновите DSH или возьмите версию плагина под свою сборку.',
  'not-found': 'Пакет не найден по спеке: проверьте ссылку и что релиз содержит этот ассет.',
  network: 'Установщик не смог скачать пакет: проверьте подключение к сети и повторите.',
  'store-mismatch': 'Несовпадение store лечится в профиле DSH, а не в панели: выполните pnpm install там, где лежит node_modules профиля (это пересоберёт store), и повторите обновление.',
  timeout: 'Установщик не успел скачать пакет: проверьте сеть и повторите.',
  'invalid-spec': 'Спека не разбирается: нужна ссылка на .tgz, имя пакета с версией или абсолютный путь.',
  unknown: 'Установщик отказал без понятной причины: смотрите вывод pnpm в ответе.',
};

/** Last lines of pnpm output; enough to explain a failure without flooding the panel. */
function tailOutput(text, limit = 3000) {
  const value = String(text || '');
  return value.length > limit ? value.slice(value.length - limit) : value;
}

/**
 * Turn a failed pnpm run into a code and a sentence a person can act on.
 *
 * A store mismatch is not a network problem: pnpm keeps dependencies in a
 * content-addressed store whose layout differs between major versions, so a
 * profile linked against store v10 cannot be extended by a pnpm that wants v11.
 * Reinstalling the package cannot fix that, and telling the person to "check the
 * network" sends them the wrong way. The remedy lives in the profile: a pnpm
 * install there rebuilds the store. Every other failure keeps the last lines of
 * pnpm output — enough to recognise the cause without flooding the panel.
 *
 * @param options - `{ exitCode, output }` from the failed pnpm run.
 * @returns `{ code: 'store-mismatch' | 'network', message }`.
 */
export function describePnpmFailure(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  const text = String(input.output || '');
  /* null, undefined and an empty string are "no code", not exit code 0. */
  const rawExit = input.exitCode;
  const exitCode = rawExit !== null && rawExit !== undefined && String(rawExit).trim() !== '' && Number.isFinite(Number(rawExit))
    ? Number(rawExit)
    : null;
  if (/ERR_PNPM_UNEXPECTED_STORE|UNEXPECTED_STORE/iu.test(text)) {
    /* Versions are named by pnpm itself ("linked from store v10 ... wants v11"). */
    const versions = [...new Set([...text.matchAll(/\bv(\d+)\b/giu)].map((match) => match[1]))];
    const pair = versions.length >= 2 ? 'store v' + versions[0] + ' ≠ v' + versions[1] : 'store не совпадает с ожидаемым';
    return {
      code: 'store-mismatch',
      message: 'pnpm не может поставить пакет: ' + pair
        + ' (ERR_PNPM_UNEXPECTED_STORE). Выполните pnpm install в профиле DSH — там, где лежит node_modules, — '
        + 'и повторите: установка не тронута, панель store не пересоздаёт.',
    };
  }
  const lines = tailOutput(text).split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  const tail = lines.slice(-5).join(' / ');
  const where = exitCode === null ? 'без кода' : 'код ' + exitCode;
  return {
    code: 'network',
    message: 'pnpm завершился с ошибкой (' + where + '): ' + (tail || 'вывод пуст')
      + '. Проверьте сеть и повторите.',
  };
}

/**
 * Install a bundle through the host's own plugin manager.
 *
 * The panel does not invent an installer: it hands the spec to
 * `pluginManager.installBundle`, which runs pnpm in the profile, refuses a
 * package without a bundle patch, and reports `applied` or `restart-required`.
 * Refusals are mapped to a reason and a next step, because a bare code tells a
 * person nothing.
 *
 * @param runtime - graph runtime carrying the manager getter.
 * @param rawSpec - package spec, tarball URL or absolute path.
 * @returns `{ status, ok, application, version?, bundle?, restartReason?, spec }` or `{ status, code, error, fix }`.
 */
async function installBundleSpec(runtime, rawSpec) {
  const spec = typeof rawSpec === 'string' ? rawSpec.trim() : '';
  if (!spec) {
    return {
      status: 409,
      code: 'no-spec',
      error: 'в конфиге плагина не задан workflowInstallSpec',
      fix: WORKFLOW_INSTALL_FIX['no-spec'],
    };
  }
  const manager = readRuntimeService(runtime, 'getPluginManager');
  if (!manager || typeof manager.installBundle !== 'function') {
    return {
      status: 503,
      code: 'no-manager',
      error: 'служба pluginManager недоступна в этом хосте',
      fix: WORKFLOW_INSTALL_FIX['no-manager'],
    };
  }
  let result;
  try {
    result = await manager.installBundle(spec);
  } catch (error) {
    const raw = (error && (error.code || error.name)) || 'unknown';
    const code = Object.hasOwn(WORKFLOW_INSTALL_FIX, raw) ? raw : 'unknown';
    const message = error && error.message ? error.message : String(error);
    return {
      status: code === 'invalid-spec' ? 400 : code === 'incompatible-version' ? 409 : 409,
      code,
      error: 'установка отклонена: ' + message,
      fix: WORKFLOW_INSTALL_FIX[code],
    };
  }
  const packageResult = result && result.packageResult;
  const pnpmFailed = Boolean(packageResult && (packageResult.exitCode !== 0 || packageResult.timedOut === true));
  if (pnpmFailed) {
    if (packageResult.timedOut === true) {
      return {
        status: 502,
        code: 'timeout',
        error: 'pnpm не смог установить пакет',
        fix: WORKFLOW_INSTALL_FIX.timeout,
        output: tailOutput(packageResult.output),
      };
    }
    /* A store mismatch is named and gets its own remedy; the rest keep output. */
    const failure = describePnpmFailure({ exitCode: packageResult.exitCode, output: packageResult.output });
    return {
      status: failure.code === 'store-mismatch' ? 409 : 502,
      code: failure.code,
      error: failure.message,
      fix: WORKFLOW_INSTALL_FIX[failure.code] || WORKFLOW_INSTALL_FIX.unknown,
      output: tailOutput(packageResult.output),
    };
  }
  const application = result && result.application === 'restart-required' ? 'restart-required' : 'applied';
  return {
    status: 200,
    ok: true,
    application,
    spec,
    ...(result && result.bundle ? { bundle: result.bundle } : {}),
    ...(result && result.version ? { version: result.version } : {}),
    ...(result && result.restartReason ? { restartReason: String(result.restartReason) } : {}),
  };
}

/**
 * Install the workflow plugin through the host's own plugin manager.
 *
 * @param runtime - graph runtime carrying `workflowInstallSpec`.
 * @returns the install result, or a refusal with a code and a next step.
 */
export async function installWorkflow(runtime) {
  return installBundleSpec(runtime, specOf(runtime));
}

/** Configured install spec, trimmed, or an empty string. */
function specOf(runtime) {
  return runtime && typeof runtime.workflowInstallSpec === 'string' ? runtime.workflowInstallSpec.trim() : '';
}

/** Version of the workflow plugin currently installed in the profile, if readable. */
export function readInstalledPluginVersion(runtime) {
  const dir = runtime && typeof runtime.profileDir === 'string' && runtime.profileDir.trim()
    ? runtime.profileDir.trim()
    : (typeof process !== 'undefined' && process.env && process.env.DSH_PROFILE_DIR ? process.env.DSH_PROFILE_DIR : '');
  if (!dir) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', 'dsh-workflow-console', 'package.json'), 'utf8'));
    return typeof manifest.version === 'string' && manifest.version.trim() ? manifest.version.trim() : null;
  } catch {
    return null;
  }
}

/** Profile directory this runtime belongs to, or an empty string. */
function profileDirOf(runtime) {
  const dir = runtime && typeof runtime.profileDir === 'string' && runtime.profileDir.trim()
    ? runtime.profileDir.trim()
    : (typeof process !== 'undefined' && process.env && process.env.DSH_PROFILE_DIR ? process.env.DSH_PROFILE_DIR : '');
  return dir || '';
}

/**
 * How a plugin is installed in the profile: a package copy or a link to a folder.
 *
 * This matters before an update: reinstalling from the release replaces the link
 * with a package copy, so local edits stop applying. The panel must say that
 * plainly instead of leaving the person to guess.
 */
function readPluginInstall(runtime, name) {
  const dir = profileDirOf(runtime);
  if (!dir) return { link: false, source: null };
  const target = path.join(dir, 'node_modules', name);
  try {
    const stat = fs.lstatSync(target);
    if (!stat.isSymbolicLink()) return { link: false, source: null };
    let source = null;
    try { source = fs.readlinkSync(target); } catch { source = null; }
    return { link: true, source };
  } catch {
    return { link: false, source: null };
  }
}

/** Is the workflow plugin a symlink to a local folder (`link:` install)? */
export function readPluginLink(runtime) {
  return readPluginInstall(runtime, 'dsh-workflow-console');
}

/**
 * Install mode of this very plugin, as the panel must read it before updating.
 *
 * Three answers, not two. 'link' — the profile points at a folder, so the update
 * is a fast-forward of that folder and never a pnpm install. 'package' — a real
 * copy sits in the profile's node_modules, so the release may replace it.
 * 'unknown' — the profile itself is not known, so there is nothing to inspect:
 * the panel refuses with a recipe instead of guessing 'package' and sending the
 * update into pnpm, where a store mismatch used to surface as a network error.
 *
 * @param runtime - graph runtime carrying `profileDir` (or DSH_PROFILE_DIR).
 * @returns 'link' | 'package' | 'unknown'.
 */
export function readStructureInstallMode(runtime) {
  if (!profileDirOf(runtime)) return 'unknown';
  return readPluginInstall(runtime, pluginName()).link ? 'link' : 'package';
}

/**
 * Where the engine is updated, in the words the panel may show.
 *
 * The three answers are not a mirror of readEngine: they answer a different
 * question. A local engine is updated here, in the workspace; an external one is
 * updated in the repository that owns it — the update runs there, not in this
 * workspace, so the scope names the repository root, not the engine subfolder
 * inside it. When there is no engine anywhere, there is nothing to update.
 *
 * @param engine - the answer of readEngine for this workspace.
 * @returns { mode, where, path } with an absolute path or null.
 */
function engineScopeOf(engine) {
  if (!engine || engine.mode === 'absent' || !engine.installed) {
    return { mode: 'absent', where: 'none', path: null };
  }
  if (engine.mode === 'local') {
    return { mode: 'local', where: 'workspace', path: engine.path ? path.resolve(engine.path) : null };
  }
  if (engine.mode === 'mapped') {
    /* The repository, not <repo>/docs/subagent-workflow: the update is a repo action. */
    const repository = engine.repo
      ? engine.repo
      : (engine.path ? path.dirname(path.dirname(path.resolve(engine.path))) : null);
    return { mode: 'mapped', where: 'engine-repo', path: repository ? path.resolve(repository) : null };
  }
  return { mode: 'absent', where: 'none', path: null };
}

/**
 * Compare the installed pair (plugin in the profile, engine in the workspace)
 * with the released tarball. Only an explicit check fetches the release: the
 * panel must not go to the network on page load.
 */
export async function checkWorkflow(runtime, root) {
  const spec = specOf(runtime);
  if (!spec) {
    return { status: 409, code: 'no-spec', error: 'в конфиге плагина не задан workflowInstallSpec', fix: WORKFLOW_INSTALL_FIX['no-spec'] };
  }
  const target = typeof root === 'string' && root.trim() ? path.resolve(root.trim()) : null;
  const engine = target
    ? readEngine(target, runtime)
    : {
      installed: false, mode: 'absent', path: null, root: null, version: null, source: 'none',
      deployed: false, dir: 'docs/subagent-workflow',
    };
  const installed = readInstalledPluginVersion(runtime);
  const fetchLatest = typeof runtime.fetchRelease === 'function' ? runtime.fetchRelease : (url) => fetchRelease(url);
  let latest;
  try {
    latest = await fetchLatest(spec);
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    return {
      status: 502,
      code: 'release-unreachable',
      error: 'не удалось прочитать релиз: ' + message,
      fix: 'Проверьте сеть и повторите. Установка и развёртывание от этой проверки не зависят.',
    };
  }
  const details = isOutdated({ plugin: installed, engine: engine.version }, latest);
  const link = readPluginLink(runtime);
  /*
   * Our update reinstalls the plugin from the release and rewrites the engine. That
   * is fine for a package install and destructive for a linked one: the local folder
   * would be detached and the running setup replaced. When it is not safe, the panel
   * must not offer the button at all — it recommends updating through the workflow
   * plugin's own interface instead.
   */
  /*
   * Our update downloads the release tarball with pnpm. In this environment that
   * download does not pass the TLS checks (proxy/antivirus certificate), so the
   * button would fail every time — a promise we cannot keep. The panel says what to
   * do instead: update the plugin through the workflow plugin's own interface.
   */
  const safe = false;
  const why = link.link
    ? 'плагин подключён локальной папкой ' + (link.source || 'link') + ', а загрузка пакета с GitHub не проходит проверку сертификата'
    : 'загрузка пакета с GitHub не проходит проверку сертификата (прокси/антивирус)';
  const engineScope = engineScopeOf(engine);
  /*
   * A mapped engine is updated in its own repository, not in this workspace. The
   * recommendation must say that plainly and name the repository path: the panel
   * then repeats the same fact in its freshness line, and nobody waits for an
   * update here that only ever happens there.
   */
  const engineNote = engineScope.mode === 'mapped'
    ? ' Движок обновляется в репозитории движка, а не здесь: ' + engineScope.path + '.'
    : '';
  return {
    status: 200,
    ok: true,
    current: { plugin: installed, engine: engine.version, deployed: engine.deployed, link: link.link, source: link.source },
    latest,
    details,
    outdated: details.plugin || details.engine,
    safe,
    /* Where the engine is updated: workspace, its own repository, or nowhere. */
    engineScope,
    recommendation: {
      code: link.link ? 'linked' : 'download-blocked',
      text: 'Обновление из панели недоступно: ' + why + '. Обновите плагин через интерфейс самого workflow'
        + (link.source ? ': ' + link.source : '') + '.' + engineNote,
    },
  };
}

/** Where the latest release of this structure is published. */
export const STRUCTURE_RELEASE_API =
  'https://api.github.com/repos/AleksandrGoriachev/dsh-project-graph/releases/latest';

/** `v1.0.10` and `1.0.10` name the same release; only the number is compared. */
function releaseVersion(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return null;
  return text.replace(/^v/iu, '').trim() || null;
}

/** First `.tgz` asset of the release — the bundle the panel can install. */
function releaseAssetUrl(payload) {
  const assets = payload && Array.isArray(payload.assets) ? payload.assets : [];
  const asset = assets.find((item) => item
    && typeof item.name === 'string' && /\.(?:tgz|tar\.gz)$/iu.test(item.name)
    && typeof item.browser_download_url === 'string' && item.browser_download_url.trim());
  return asset ? asset.browser_download_url.trim() : null;
}

/** GitHub releases/latest with a timeout: a hung request must not hang the panel. */
async function defaultStructureReleaseFetcher(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);
  try {
    return await fetch(url, {
      signal: controller.signal,
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': pluginName() },
    });
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Compare the installed structure version with the latest GitHub release.
 *
 * The check is a network read, so it never throws: a failed request, a non-OK
 * answer or a payload without a tag comes back as `outdated: null` plus an
 * `error` sentence, and the panel offers a retry instead of a broken card.
 * `fetcher` is the seam for tests and for a host that fetches differently.
 *
 * @param options - `{ current, mode, fetcher }`.
 * @returns `{ current, latest, outdated, canUpdate, mode, assetUrl?, reason?, error? }`.
 */
export async function checkStructureRelease(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  const current = typeof input.current === 'string' && input.current.trim() ? input.current.trim() : null;
  const mode = typeof input.mode === 'string' && input.mode.trim() ? input.mode.trim() : 'package';
  const fetcher = typeof input.fetcher === 'function' ? input.fetcher : defaultStructureReleaseFetcher;
  let response;
  try {
    response = await fetcher(STRUCTURE_RELEASE_API);
  } catch (error) {
    return { current, latest: null, outdated: null, canUpdate: false, mode, error: 'не удалось проверить релиз: ' + reasonOf(error) };
  }
  if (!response || response.ok !== true) {
    const status = response && response.status !== undefined ? response.status : '?';
    return { current, latest: null, outdated: null, canUpdate: false, mode, error: 'GitHub не отдал релиз: HTTP ' + status };
  }
  let payload;
  try {
    payload = await response.json();
  } catch (error) {
    return { current, latest: null, outdated: null, canUpdate: false, mode, error: 'ответ GitHub не разбирается как JSON: ' + reasonOf(error) };
  }
  const latest = releaseVersion(payload && payload.tag_name);
  if (!latest) {
    return { current, latest: null, outdated: null, canUpdate: false, mode, error: 'в релизе нет tag_name — сравнивать не с чем' };
  }
  const status = releaseStatus({ current, latest, mode, publishedAt: payload && payload.published_at });
  const assetUrl = releaseAssetUrl(payload);
  /*
   * Режим установки едет вместе со статусом (задание 0107): панель решает, чем
   * обновлять — пакетом из релиза или fast-forward-ом связанного каталога, — по
   * факту профиля, а не по догадке о текущем хосте.
   */
  return assetUrl ? { ...status, mode, assetUrl } : { ...status, mode };
}

/** Version from a checkout's own `package.json`, or null. */
function readCheckoutVersion(dir) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
    return typeof manifest.version === 'string' && manifest.version.trim() ? manifest.version.trim() : null;
  } catch {
    return null;
  }
}

/** Default git runner for the linked checkout: full argv, no shell. */
function defaultGitRun(args) {
  let result;
  try {
    result = spawnSync('git', args, { encoding: 'utf8', timeout: 120000, windowsHide: true });
  } catch (error) {
    return { code: -1, stdout: '', stderr: String(error && error.message ? error.message : error) };
  }
  const failed = result && result.error ? String(result.error.message || result.error) : '';
  return {
    code: typeof result.status === 'number' ? result.status : (failed ? -1 : 0),
    stdout: String(result.stdout || ''),
    stderr: String(result.stderr || '') + (failed ? failed : ''),
  };
}

/**
 * One git call through the seam. A runner that throws or returns nothing is a
 * failure of the tool, not of the repository: it is reported, never masked.
 */
function callGit(run, args) {
  let result;
  try {
    result = run(args);
  } catch (error) {
    return { code: -1, stdout: '', stderr: '', failed: String(error && error.message ? error.message : error) };
  }
  if (!result || typeof result !== 'object') {
    return { code: -1, stdout: '', stderr: '', failed: 'git-раннер вернул пустой ответ' };
  }
  const code = typeof result.code === 'number' ? result.code : (typeof result.status === 'number' ? result.status : 0);
  return { code, stdout: String(result.stdout || ''), stderr: String(result.stderr || ''), failed: null };
}

/** Head of git output, squeezed for a one-sentence refusal. */
function gitOutputTail(git, limit = 600) {
  const text = (String(git.stdout || '') + ' ' + String(git.stderr || '')).trim();
  return tailOutput(text.replace(/\s+/gu, ' ').trim(), limit);
}

/** First lines of git output — enough for a dirty-tree refusal. */
function gitFirstLines(git, limit = 5) {
  const lines = (String(git.stdout || '') + String(git.stderr || ''))
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean);
  return lines.slice(0, limit).join('; ');
}

/**
 * Absolute checkout behind the profile's `link:` entry, or null.
 *
 * The target is read from the profile, never from a request: the panel updates
 * the folder the person linked, not an arbitrary path someone posts. A relative
 * symlink target resolves against the profile's `node_modules`, where it sits.
 */
function linkCheckoutPath(runtime, source) {
  const raw = typeof source === 'string' ? source.trim().replace(/^\\\\\?\\/u, '') : '';
  if (!raw) return null;
  try {
    if (path.isAbsolute(raw)) return path.resolve(raw);
    const profile = profileDirOf(runtime);
    return path.resolve(profile ? path.join(profile, 'node_modules') : process.cwd(), raw);
  } catch {
    return null;
  }
}

/**
 * Update a linked structure checkout with a fast-forward pull.
 *
 * A `link:` install is a live folder the person edits, so the panel never
 * reinstalls it from the release and never rewrites it. The one safe repository
 * action stays: `git pull --ff-only` moves a clean checkout forward and refuses
 * to invent merges. A dirty tree is a refusal, not a cleanup — someone else's
 * work is not the panel's to commit, stash or reset. Force never appears in the
 * argv.
 *
 * `run(args)` is the seam: it receives the full git argv and answers
 * `{ code, stdout, stderr }`; the default runs git itself. Refusals carry a
 * reason and, where the person has something to do, a next step.
 *
 * @param options - `{ linkPath, run? }`: the linked folder (absolute or resolvable).
 * @returns `{ status, updated, version?, reason?, fix? }`.
 */
export function updateLinkRelease(options = {}) {
  const input = options && typeof options === 'object' ? options : {};
  const rawPath = typeof input.linkPath === 'string' ? input.linkPath.trim() : '';
  if (!rawPath) {
    return {
      status: 409,
      updated: false,
      reason: 'не передан каталог связанной установки: обновлять нечего',
      fix: 'Профиль должен держать плагин ссылкой на каталог — проверьте node_modules профиля DSH.',
    };
  }
  const linkPath = path.resolve(rawPath);
  let stat = null;
  try { stat = fs.statSync(linkPath); } catch { stat = null; }
  if (!stat || !stat.isDirectory()) {
    return {
      status: 409,
      updated: false,
      reason: 'связанный каталог не найден: ' + linkPath,
      fix: 'Восстановите ссылку в профиле DSH или переустановите плагин.',
    };
  }
  const run = typeof input.run === 'function' ? input.run : defaultGitRun;
  const state = callGit(run, ['-C', linkPath, 'status', '--porcelain']);
  if (state.failed) {
    return {
      status: 409,
      updated: false,
      reason: 'не удалось проверить каталог: git не запустился — ' + state.failed,
      fix: 'Проверьте, что git установлен и доступен в PATH, и повторите.',
    };
  }
  if (state.code !== 0) {
    return {
      status: 409,
      updated: false,
      reason: 'каталог не git-репозиторий или git отказал: ' + gitOutputTail(state),
      fix: 'Обновите связанный каталог вручную: панель не трогает папку, которую git не признаёт.',
    };
  }
  if (String(state.stdout || '').trim()) {
    return {
      status: 409,
      updated: false,
      reason: 'есть локальные правки — закоммитьте или уберите их: ' + gitFirstLines(state),
      fix: 'Панель не коммитит, не прячет и не откатывает чужую работу; повторите на чистом дереве.',
    };
  }
  const branchResult = callGit(run, ['-C', linkPath, 'rev-parse', '--abbrev-ref', 'HEAD']);
  const branch = branchResult.failed || branchResult.code !== 0 ? null : String(branchResult.stdout || '').trim() || null;
  const pull = callGit(run, ['-C', linkPath, 'pull', '--ff-only']);
  if (pull.failed) {
    return {
      status: 409,
      updated: false,
      reason: 'не удалось запустить git pull' + (branch ? ' в ветке ' + branch : '') + ': ' + pull.failed,
      fix: 'Проверьте, что git установлен и доступен в PATH, и повторите.',
    };
  }
  if (pull.code !== 0) {
    return {
      status: 409,
      updated: false,
      reason: 'git pull --ff-only не удался' + (branch ? ' в ветке ' + branch : '') + ': '
        + (gitOutputTail(pull) || ('код ' + pull.code)),
      fix: 'Разберите конфликт в связанном каталоге и повторите: force, reset и stash панель не делает.',
    };
  }
  const version = readCheckoutVersion(linkPath);
  return {
    status: 200,
    updated: true,
    ...(version ? { version } : {}),
    reason: 'обновлено' + (branch ? ' в ветке ' + branch : '') + ' — перезапустите DSH, чтобы панель взяла новую сборку',
  };
}

/**
 * Версия установленной копии за ссылкой, или null.
 *
 * 0649: в профиле ссылка может вести не в git-каталог, а в установленную копию
 * (`<plugins>/<name>-<версия>`). Признак однозначный: `.git` нет, а package.json
 * называет наш пакет. Это не рабочий каталог человека, поэтому панель ставит
 * свежий релиз рядом и переключает ссылку, а не отказывает «не git-репозиторий».
 */
function copiedInstallVersion(linkPath, name) {
  if (!linkPath || fs.existsSync(path.join(linkPath, '.git'))) return null;
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(linkPath, 'package.json'), 'utf8'));
    if (!manifest || manifest.name !== name) return null;
    return typeof manifest.version === 'string' && manifest.version.trim() ? manifest.version.trim() : pluginVersion();
  } catch {
    return null;
  }
}

/**
 * Update the structure plugin from the latest release, or refuse with a reason.
 *
 * A package install is replaced by the released bundle through the same manager
 * the workflow install uses; the answer says whether anything was installed and
 * which version now runs. A `link:` install is a live folder: the panel does not
 * detach it and does not put a package in its place. It runs the one safe
 * repository action instead — `git pull --ff-only` in that folder — and asks for
 * a restart; a dirty tree or a failed pull is a refusal with the reason. The
 * answer keeps the 0105 shape, so the panel and the route read it unchanged.
 *
 * @param runtime - graph runtime carrying the profile and the manager getter.
 * @returns `{ status, updated, version?, reason?, fix? }`.
 */
export async function updateStructureRelease(runtime) {
  const mode = readStructureInstallMode(runtime);
  if (mode === 'unknown') {
    /*
     * Без профиля панель не знает, чем установлен плагин: пакетом или ссылкой.
     * Идти в pnpm наугад — тот самый путь, на котором junction-установка падала
     * с ERR_PNPM_UNEXPECTED_STORE и выглядела как сбой сети. Отказ с рецептом
     * честнее: обновление остаётся человеку, а не выдуманному режиму.
     */
    return {
      status: 409,
      updated: false,
      reason: 'не удалось определить способ установки плагина: профиль DSH не найден в этом хосте',
      fix: 'Перезапустите DSH — панель получит профиль из процесса — или обновите каталог вручную: '
        + 'скопируйте свежую сборку в каталог, на который указывает node_modules/' + pluginName()
        + ' (или поставьте пакет из релиза через Настройки → Плагины), и перезапустите DSH.',
    };
  }
  if (mode === 'link') {
    const install = readPluginInstall(runtime, pluginName());
    const linkPath = linkCheckoutPath(runtime, install.source);
    if (!linkPath) {
      return {
        status: 409,
        updated: false,
        reason: 'ссылка профиля не называет каталог: обновлять из репозитория нечего',
        fix: 'Проверьте, что node_modules/' + pluginName() + ' в профиле DSH — ссылка на существующий каталог.',
      };
    }
    const copiedVersion = copiedInstallVersion(linkPath, pluginName());
    if (copiedVersion) {
      /*
       * 0649: копия обновляется из релиза, как это делали руками: скачать ассет,
       * разложить <plugins>/<name>-<версия>, переключить симлинк профиля.
       */
      const fetcher = runtime && typeof runtime.fetchStructureRelease === 'function' ? runtime.fetchStructureRelease : null;
      const checked = await checkStructureRelease({ current: copiedVersion, mode, ...(fetcher ? { fetcher } : {}) });
      if (checked.error) {
        return {
          status: 502,
          updated: false,
          reason: checked.error,
          fix: 'Проверьте сеть и повторите: проверка релиза не зависит от структуры проекта.',
        };
      }
      if (!checked.outdated) {
        return { status: 200, updated: false, version: checked.current, reason: 'установлена последняя версия — обновлять нечего' };
      }
      if (!checked.assetUrl) {
        return {
          status: 409,
          updated: false,
          reason: 'в релизе ' + checked.latest + ' нет файла .tgz — кнопке нечего ставить',
          fix: 'Добавьте пакет в релиз на GitHub и повторите.',
        };
      }
      const copy = await updateCopiedInstall({
        name: pluginName(),
        linkPath,
        profileDir: profileDirOf(runtime),
        latest: checked.latest,
        assetUrl: checked.assetUrl,
        ...(runtime && typeof runtime.fetchStructureAsset === 'function' ? { fetchAsset: runtime.fetchStructureAsset } : {}),
        ...(runtime && typeof runtime.extractStructureAsset === 'function' ? { extract: runtime.extractStructureAsset } : {}),
      });
      return {
        status: copy.status,
        updated: copy.updated === true,
        ...(copy.version ? { version: copy.version } : {}),
        ...(copy.reason ? { reason: copy.reason } : {}),
        ...(copy.fix ? { fix: copy.fix } : {}),
        ...(copy.code ? { code: copy.code } : {}),
      };
    }
    const runner = runtime && typeof runtime.runGit === 'function' ? runtime.runGit : null;
    const updated = updateLinkRelease({ linkPath, ...(runner ? { run: runner } : {}) });
    return {
      status: updated.status,
      updated: updated.updated === true,
      ...(updated.version ? { version: updated.version } : {}),
      ...(updated.reason ? { reason: updated.reason } : {}),
      ...(updated.fix ? { fix: updated.fix } : {}),
    };
  }
  const fetcher = runtime && typeof runtime.fetchStructureRelease === 'function' ? runtime.fetchStructureRelease : null;
  const checked = await checkStructureRelease({ current: pluginVersion(), mode, ...(fetcher ? { fetcher } : {}) });
  if (checked.error) {
    return {
      status: 502,
      updated: false,
      reason: checked.error,
      fix: 'Проверьте сеть и повторите: проверка релиза не зависит от структуры проекта.',
    };
  }
  if (!checked.outdated) {
    return { status: 200, updated: false, version: checked.current, reason: 'установлена последняя версия — обновлять нечего' };
  }
  if (!checked.assetUrl) {
    return {
      status: 409,
      updated: false,
      reason: 'в релизе ' + checked.latest + ' нет файла .tgz — кнопке нечего ставить',
      fix: 'Добавьте пакет в релиз на GitHub и повторите.',
    };
  }
  /*
   * 0649: «пакет» — замена установленного бандла. DSH 0.2.1+ отвечает
   * already-installed на installBundle поверх пакета, поэтому менеджер сначала
   * удаляет прежний бандл, а при сбое установки возвращает прежний источник.
   */
  const installed = await installFromRelease({
    name: pluginName(),
    spec: checked.assetUrl,
    manager: readRuntimeService(runtime, 'getPluginManager'),
  });
  if (installed.status !== 200) {
    return {
      status: installed.status,
      updated: false,
      reason: String(installed.reason || 'установка из релиза отклонена'),
      ...(installed.code ? { code: installed.code } : {}),
      ...(installed.fix ? { fix: installed.fix } : {}),
    };
  }
  return {
    status: 200,
    updated: true,
    version: installed.version || checked.latest,
    ...(installed.application ? { application: installed.application } : {}),
    ...(installed.restartReason ? { reason: String(installed.restartReason) } : {}),
  };
}

/** Run the deployed engine's own init --force from the freshly installed package. */
function defaultRunEngineInit(runtime, root) {
  const profileDir = runtime && typeof runtime.profileDir === 'string' && runtime.profileDir.trim()
    ? runtime.profileDir.trim()
    : (process.env.DSH_PROFILE_DIR || '');
  const init = path.join(profileDir, 'node_modules', 'dsh-workflow-console', 'vendor', 'spec', 'scripts', 'init.mjs');
  if (!fs.existsSync(init)) {
    return { updated: false, reason: 'в установленном пакете нет vendor/spec — обновите панель workflow' };
  }
  /* ELECTRON_RUN_AS_NODE turns the desktop binary into a plain node for the script. */
  const result = spawnSync(process.execPath, [init, '--repo', root, '--force'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 180000,
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
  });
  const engine = readEngine(root, runtime);
  const output = String(result.stdout || '') + String(result.stderr || '');
  if (result.status !== 0) {
    return { updated: false, version: engine.version, reason: 'init --force завершился с кодом ' + result.status, output: tailOutput(output) };
  }
  return { updated: true, version: engine.version, output: tailOutput(output, 400) };
}

/**
 * Update the engine inside the workspace after the plugin was updated: both
 * layers must move together, otherwise a new plugin would serve an old engine.
 */
export function updateEngine(runtime, root) {
  if (!root || typeof root !== 'string' || !fs.existsSync(root)) {
    return { updated: false, reason: 'не выбран воркспейс для обновления движка' };
  }
  const runner = runtime && typeof runtime.runEngineInit === 'function' ? runtime.runEngineInit : defaultRunEngineInit;
  return runner(runtime, root);
}

/**
 * Replace the installed workflow plugin with the configured spec.
 *
 * This is an update, not an install: the bundle is removed through the manager
 * (`pnpm remove`) and then installed from the spec, so the profile ends with the
 * released package instead of whatever was there. A local `link:` installation is
 * replaced too — the panel says so before asking, because that is the difference
 * between a dev loop and a released copy.
 *
 * @param runtime - graph runtime carrying the spec and the manager.
 * @returns the install result plus `removed`, or a refusal with a code and a next step.
 */
export async function updateWorkflow(runtime, root) {
  const spec = runtime && typeof runtime.workflowInstallSpec === 'string' ? runtime.workflowInstallSpec.trim() : '';
  if (!spec) {
    return { status: 409, code: 'no-spec', error: 'в конфиге плагина не задан workflowInstallSpec', fix: WORKFLOW_INSTALL_FIX['no-spec'] };
  }
  const manager = readRuntimeService(runtime, 'getPluginManager');
  if (!manager || typeof manager.installBundle !== 'function') {
    return { status: 503, code: 'no-manager', error: 'служба pluginManager недоступна в этом хосте', fix: WORKFLOW_INSTALL_FIX['no-manager'] };
  }
  /*
   * An update is a replacement: the old bundle is removed before the new one is
   * installed. If the install then fails, the profile would lose the plugin, so
   * the previous spec is captured first and restored on failure. A local
   * `link:` spec is valid here — the manager resolves it the same way.
   */
  let previous = null;
  if (typeof manager.listBundles === 'function') {
    try {
      const rows = await manager.listBundles();
      const row = Array.isArray(rows) ? rows.find((item) => item && item.name === 'dsh-workflow-console') : null;
      if (row) {
        if (row.removable === false) {
          return {
            status: 409,
            code: 'not-removable',
            error: 'плагин dsh-workflow-console нельзя удалить из профиля',
            fix: 'Удалите его в «Настройки → Плагины» вручную и нажмите «Обновить Workflow» снова.',
          };
        }
        previous = typeof row.source === 'string' && row.source.trim() ? row.source.trim() : null;
      }
    } catch {
      /* A list failure must not block the update: the install path still works. */
    }
  }
  let removed = false;
  if (typeof manager.removeBundle === 'function') {
    try {
      await manager.removeBundle('dsh-workflow-console');
      removed = true;
    } catch (error) {
      const code = error && (error.code || error.name);
      /* Nothing to remove is not a failure: the install below is the whole job. */
      if (code !== 'not-removable' && code !== 'unknown-plugin' && code !== 'not-installed') {
        const message = error && error.message ? error.message : String(error);
        return {
          status: 409,
          code: code || 'remove-failed',
          error: 'не удалось удалить прежнюю версию плагина: ' + message,
          fix: 'Удалите dsh-workflow-console в «Настройки → Плагины» и нажмите «Обновить Workflow» снова.',
        };
      }
    }
  }
  const installed = await installWorkflow(runtime);
  if (installed.status !== 200) {
    if (!removed || !previous) return installed;
    /* Put the profile back the way it was, so a failed update is not a loss. */
    try {
      await manager.installBundle(previous);
      return {
        ...installed,
        error: installed.error + ' — прежняя установка восстановлена',
        fix: 'Плагин остался в прежнем виде (' + previous + '). Проверьте сеть или спеку и повторите.',
        previous,
        restored: true,
      };
    } catch (restoreError) {
      const message = restoreError && restoreError.message ? restoreError.message : String(restoreError);
      return {
        ...installed,
        error: installed.error + ' — восстановить прежнюю установку не удалось: ' + message,
        fix: 'Поставьте плагин вручную: ' + previous + '.',
        previous,
        restored: false,
      };
    }
  }
  /*
   * Both layers move together: a new plugin serving an old engine is exactly the
   * mismatch the freshness check exists for. The engine is updated from the
   * freshly installed package's vendored spec, never from the old copy.
   */
  const engine = updateEngine(runtime, typeof root === 'string' ? path.resolve(root) : null);
  return { ...installed, removed, action: 'update', previous, engine };
}

/*
 * 0590: четыре маршрута домена обновлений, перенесённые из api.js дословно.
 * Проверка и установка workflow и обновление структуры — действия профиля, а не
 * проекта: они отвечают раньше выбора корня, как и прежде.
 */
export async function handleReleaseRoutes(context) {
  const { runtime, url, res, rel, sendJson } = context;
  const method = String((context && context.method) || '').toUpperCase();
  if (method === 'POST' && rel === '/api/workflow-check') {
    const checked = await checkWorkflow(runtime, url.searchParams.get('root') || runtime.defaultRoot);
    if (checked.status !== 200) {
      sendJson(res, checked.status, {
        error: checked.error,
        fix: checked.fix,
        ...(checked.code ? { code: checked.code } : {}),
      });
      return true;
    }
    sendJson(res, 200, checked);
    return true;
  }
  if (method === 'POST' && rel === '/api/workflow-install') {
    const action = url.searchParams.get('action') || 'install';
    if (action !== 'install' && action !== 'update') {
      sendJson(res, 400, { error: 'действие установки должно быть install или update', fix: 'Передайте action=install или action=update.' });
      return true;
    }
    const requestedRoot = url.searchParams.get('root') || runtime.defaultRoot || null;
    const installed = action === 'update' ? await updateWorkflow(runtime, requestedRoot) : await installWorkflow(runtime);
    if (installed.status !== 200) {
      sendJson(res, installed.status, {
        error: installed.error,
        fix: installed.fix,
        ...(installed.code ? { code: installed.code } : {}),
        ...(installed.output ? { output: installed.output } : {}),
        ...(typeof installed.restored === 'boolean' ? { restored: installed.restored } : {}),
        ...(installed.previous ? { previous: installed.previous } : {}),
        ...(installed.engine ? { engine: installed.engine } : {}),
      });
      return true;
    }
    sendJson(res, 200, installed);
    return true;
  }
  if (method === 'POST' && rel === '/api/release/update') {
    const updated = await updateStructureRelease(runtime);
    sendJson(res, updated.status, {
      updated: updated.updated === true,
      ...(updated.version ? { version: updated.version } : {}),
      ...(updated.reason ? { reason: updated.reason } : {}),
      ...(updated.fix ? { fix: updated.fix } : {}),
      ...(updated.code ? { code: updated.code } : {}),
      ...(updated.application ? { application: updated.application } : {}),
    });
    return true;
  }
  /*
   * Версия структуры против последнего релиза (задание 0105). Режим установки
   * (пакет или ссылка на каталог) — свойство профиля, а не проекта, поэтому
   * root принимается для симметрии с панелью и на ответ не влияет. Проверка
   * ходит в сеть и не бросает: сбой возвращается полем error, панель
   * показывает повтор.
   */
  if ((method === 'GET' || method === 'HEAD') && rel === '/api/release') {
    const fetcher = typeof runtime.fetchStructureRelease === 'function' ? runtime.fetchStructureRelease : null;
    const checked = await checkStructureRelease({
      current: pluginVersion(),
      mode: readStructureInstallMode(runtime),
      ...(fetcher ? { fetcher } : {}),
    });
    sendJson(res, 200, checked);
    return true;
  }
  return false;
}
