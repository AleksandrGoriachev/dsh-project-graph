/*
 * Задание 0383: префлайт контракта задания — движковый, до запуска узла.
 *
 * Эксплуатант support узнавал «нет активного задания» уже после половины работы:
 * контракт проверялся приёмкой, а не запуском. Движок отдаёт префлайт контракта
 * (письмо workflow --04, пункт 1): task-preflight.mjs --contract --audit
 * --task <каталог> --repo <корень> --json печатает
 * { task, run: { ok, missing[] }, accept: { ok, missing[] } } и разделяет
 * причины на «для запуска» и «для приёмки».
 *
 * Модуль только читает: он находит скрипт в развёрнутой копии движка и
 * возвращает его вердикт. Своей схемы контракта здесь нет — второе мнение о
 * нём было бы дороже ошибки, ровно как у проверки review.json (0361).
 *
 * Три уточнения:
 * - где искать: движок проекта (<root>/docs/subagent-workflow), затем движок из
 *   карты engine-roots.json (WF_ENGINE_ROOTS) — те же кандидаты, что у
 *   checkReviewArtifact. Нет файла — available: false и причина, без исключения.
 * - доступность проверяется до вызова (ловушка задания): развёрнутый движок
 *   2.6.112 режима контракта не знает, а его task-preflight.mjs молча принимает
 *   незнакомые флаги и гоняет mustPass — то есть чужие проверки запускались бы
 *   на каждом спавне, а поле ok из чужого ответа можно было бы принять за
 *   «не готов». Поэтому режим контракта признаётся объявленным, только если
 *   VERSION движка не ниже 2.6.115 либо сам скрипт называет флаги
 *   --contract/--audit. Не объявлен — available: false, запуск идёт по прежним
 *   правилам (инвариант 1).
 * - код 2 — «флаги не поддержаны», а не «нет скрипта»: это тоже unavailable, а
 *   не отказ контракта. Код 1 с ответом в ожидаемой форме — отказ префлайта,
 *   available: true: «код 1» отсутствием никогда не считается (ловушка 1).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

/** Движок внутри репозитория, который его разворачивает. */
const ENGINE_SUBDIR = path.join('docs', 'subagent-workflow');

/** Карта «воркспейс → репозиторий движка»; WF_ENGINE_ROOTS переопределяет. */
const DEFAULT_ENGINE_ROOTS = path.join('.dsh', 'workflow', 'engine-roots.json');

/** Скрипт префлайта в движке. */
const PREFLIGHT_SCRIPT = 'task-preflight.mjs';

/** Флаги режима контракта (письмо workflow --04, пункт 1). */
const CONTRACT_FLAGS = Object.freeze(['--contract', '--audit']);

/** Первая версия движка, где режим контракта объявлен. */
const CONTRACT_SINCE = '2.6.115';

/** Сколько ждём ответа: префлайт — гейт запуска, а не работа узла. */
const TIMEOUT_MS = 120000;

/** Мнение, которого нет: поля вердикта в штатной форме, чтобы читатель не гадал. */
function neutralVerdict() {
  return { run: { ok: true, missing: [] }, accept: { ok: true, missing: [] } };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** Причины нехватки — строки; пустые и нестроковые значения отбрасываются. */
function missingList(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (item === undefined || item === null ? '' : String(item)).trim())
    .filter((item) => item !== '');
}

/**
 * Раздел вердикта (run или accept) в ожидаемой форме.
 *
 * Форма документирована: объект с булевым ok и списком missing. Ответ без неё —
 * не «контракт не готов», а «движок говорит на другом языке», и вызывающий
 * обязан увидеть available: false (инвариант 1).
 */
function verdictSection(value) {
  if (!isPlainObject(value)) return null;
  if (typeof value.ok !== 'boolean') return null;
  if (value.missing !== undefined && value.missing !== null && !Array.isArray(value.missing)) return null;
  return { ok: value.ok, missing: missingList(value.missing) };
}

/**
 * Штатная форма ответа префлайта контракта.
 *
 * @returns {{ run: { ok: boolean, missing: string[] },
 *   accept: { ok: boolean, missing: string[] } } | null}
 */
function contractVerdict(value) {
  if (!isPlainObject(value)) return null;
  const run = verdictSection(value.run);
  const accept = verdictSection(value.accept);
  if (!run || !accept) return null;
  return { run, accept };
}

/** Абсолютный путь карты движков: WF_ENGINE_ROOTS, иначе ~/.dsh/workflow/engine-roots.json. */
function engineRootsFile() {
  const fromEnv = typeof process !== 'undefined' && process.env ? process.env.WF_ENGINE_ROOTS : '';
  const configured = typeof fromEnv === 'string' ? fromEnv.trim() : '';
  if (configured) return path.resolve(configured);
  try {
    return path.join(os.homedir(), DEFAULT_ENGINE_ROOTS);
  } catch {
    return path.resolve(DEFAULT_ENGINE_ROOTS);
  }
}

/** Один ключ пути на обеих платформах: хвостовой разделитель снят, регистр на Windows сложен. */
function enginePathKey(value) {
  const resolved = path.resolve(String(value || ''));
  const trimmed = resolved.length > path.parse(resolved).root.length
    ? resolved.replace(/[\\/]+$/u, '')
    : resolved;
  return process.platform === 'win32' ? trimmed.toLowerCase() : trimmed;
}

/**
 * Запись карты движков для этого воркспейса; null — записи нет.
 *
 * Ссылками считаются только абсолютные пути: относительный ключ или значение
 * резолвился бы от текущего каталога читающего, и одна запись называла бы разный
 * движок в разных процессах — ложная ссылка. Битый файл, не объект, пустое
 * значение и репозиторий без движка — тоже «записи нет», а не исключение.
 */
function readEngineMap(root, mapFile) {
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(mapFile, 'utf8'));
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  for (const [key, value] of Object.entries(parsed)) {
    const rawKey = String(key || '').trim();
    const rawValue = typeof value === 'string' ? value.trim() : '';
    if (!rawKey || !path.isAbsolute(rawKey)) continue;
    if (!rawValue || !path.isAbsolute(rawValue)) continue;
    if (enginePathKey(rawKey) !== enginePathKey(root)) continue;
    return { repo: path.resolve(rawValue), mapFile };
  }
  return null;
}

/** Кандидаты пути префлайта: подстановка теста, движок проекта, затем движок из карты. */
function preflightCandidates(workspace, options) {
  const list = [];
  const explicit = options && typeof options.script === 'string' ? options.script.trim() : '';
  if (explicit) list.push(path.resolve(String(options.base || workspace), explicit));
  list.push(path.join(workspace, ENGINE_SUBDIR, 'scripts', PREFLIGHT_SCRIPT));
  const mapped = readEngineMap(workspace, engineRootsFile());
  if (mapped) list.push(path.join(mapped.repo, ENGINE_SUBDIR, 'scripts', PREFLIGHT_SCRIPT));
  return list;
}

/** Версия движка из его VERSION; пустая строка — файла нет. */
function engineVersion(engineDir) {
  try {
    const value = fs.readFileSync(path.join(engineDir, 'VERSION'), 'utf8').trim();
    return /^\d+\.\d+\.\d+$/u.test(value) ? value : '';
  } catch {
    return '';
  }
}

/** Части semver-версии; null — не версия. */
function versionParts(value) {
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(String(value || '').trim());
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

/** Сравнение версий: -1, 0, 1; неверсия считается нулём. */
function compareVersions(left, right) {
  const a = versionParts(left) || [0, 0, 0];
  const b = versionParts(right) || [0, 0, 0];
  for (let i = 0; i < 3; i += 1) {
    if (a[i] !== b[i]) return a[i] < b[i] ? -1 : 1;
  }
  return 0;
}

/**
 * Объявлен ли в движке режим контракта — до вызова (ловушка 2).
 *
 * Два признака, потому что «движок обновили» и «скрипт научили» — разные факты:
 * VERSION не ниже 2.6.115 (режим появился в этой версии) либо сам скрипт
 * называет оба флага контракта. Ни одного — режим не объявлен, и вызывать
 * нельзя: на 2.6.112 вызов молча гоняет mustPass.
 *
 * @returns {{ ok: true } | { ok: false, reason: string }}
 */
function contractModeDeclared(script) {
  const engineDir = path.resolve(path.dirname(script), '..');
  const version = engineVersion(engineDir);
  if (version && compareVersions(version, CONTRACT_SINCE) >= 0) return { ok: true };
  let source = '';
  try {
    source = fs.readFileSync(script, 'utf8');
  } catch {
    source = '';
  }
  if (CONTRACT_FLAGS.every((flag) => source.includes(flag))) return { ok: true };
  return {
    ok: false,
    reason: 'движковый ' + PREFLIGHT_SCRIPT + ' режима контракта не объявляет (нет '
      + CONTRACT_FLAGS.join(' ') + '): ' + (version ? 'движок ' + version + ', ' : '')
      + 'префлайт контракта уступает — запуск идёт по прежним правилам',
  };
}

/**
 * Префлайт контракта задания движком.
 *
 * @param root - корень проекта: от него ищется движок и сюда идёт --repo.
 * @param taskDir - каталог задания: абсолютный или относительно корня.
 * @param options - { script }: подстановка скрипта для тестов, реальный движок не трогается.
 * @returns {{ available: boolean, code: number|null,
 *   run: { ok: boolean, missing: string[] },
 *   accept: { ok: boolean, missing: string[] },
 *   errors: string[] }} available — движок понял режим контракта и ответил в
 *   ожидаемой форме; code — код выхода (0/1/2), null — скрипта нет или он не
 *   запустился; при available: false run/accept — «мнения нет» (не отказ).
 */
export function checkTaskPreflight(root, taskDir, options = {}) {
  const workspace = path.resolve(String(root || '.'));
  const neutral = neutralVerdict();
  const taskArg = taskDir === undefined || taskDir === null ? '' : String(taskDir).trim();
  if (!taskArg) {
    return {
      available: false,
      code: null,
      ...neutral,
      errors: ['каталог задания не назван: префлайт контракта не спрашивается'],
    };
  }
  const task = path.resolve(workspace, taskArg);
  const candidates = preflightCandidates(workspace, options);
  let script = null;
  for (const candidate of candidates) {
    try {
      if (fs.statSync(candidate).isFile()) {
        script = candidate;
        break;
      }
    } catch {
      /* следующий кандидат может быть тем движком, который в проекте есть */
    }
  }
  if (!script) {
    return {
      available: false,
      code: null,
      ...neutral,
      errors: ['движковый ' + PREFLIGHT_SCRIPT + ' не найден: ' + candidates.join(', ')],
    };
  }
  const declared = contractModeDeclared(script);
  if (!declared.ok) {
    return { available: false, code: null, ...neutral, errors: [declared.reason] };
  }
  let run;
  try {
    run = spawnSync(process.execPath, [
      script,
      ...CONTRACT_FLAGS,
      '--task', task,
      '--repo', workspace,
      '--json',
    ], {
      cwd: workspace,
      encoding: 'utf8',
      timeout: TIMEOUT_MS,
      windowsHide: true,
    });
  } catch (error) {
    return {
      available: false,
      code: null,
      ...neutral,
      errors: ['движковый ' + PREFLIGHT_SCRIPT + ' не запустился: '
        + (error && error.message ? error.message : String(error))],
    };
  }
  const status = typeof run.status === 'number' ? run.status : null;
  const stdout = String(run.stdout || '').trim().replace(/^\uFEFF/u, '');
  let parsed = null;
  try {
    parsed = JSON.parse(stdout);
  } catch {
    parsed = null;
  }
  const said = stdout || String(run.stderr || '').trim() || 'нет вывода';
  if (status === 2) {
    return {
      available: false,
      code: 2,
      ...neutral,
      errors: ['движковый ' + PREFLIGHT_SCRIPT + ' отвечает кодом 2 на флаги режима контракта '
        + CONTRACT_FLAGS.join(' ') + ': ' + said],
    };
  }
  const verdict = contractVerdict(parsed);
  if (!verdict) {
    return {
      available: false,
      code: status,
      ...neutral,
      errors: [PREFLIGHT_SCRIPT + ' не вернул вердикт в ожидаемой форме '
        + '{ task, run: { ok, missing[] }, accept: { ok, missing[] } } (код '
        + String(status) + '): ' + said],
    };
  }
  return {
    available: true,
    code: status,
    run: verdict.run,
    accept: verdict.accept,
    errors: [],
  };
}

export const PREFLIGHT = Object.freeze({
  script: PREFLIGHT_SCRIPT,
  flags: CONTRACT_FLAGS,
  since: CONTRACT_SINCE,
  timeoutMs: TIMEOUT_MS,
});
