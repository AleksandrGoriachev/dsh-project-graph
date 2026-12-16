/**
 * 0485: узкая финализация приёмки — инструмент плагина вне песочницы.
 *
 * Инструмент делает только три шага: reset на кандидата, восстановление снимка
 * acceptance.json/gates.jsonl и metadata-коммит обёрткой, затем status accepted
 * в REGISTRY.json и коммит реестра. Проверки идут до любых записей; отказ
 * структурированный `{ ok:false, code, message }`, успех — `{ ok:true, ... }`.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { normalizeRole } from './role-policy.js';
import { sessionRoleOf } from './structure-policy.js';

export const FINALIZE_TOOL_NAME = 'project_graph_finalize';
export const FINALIZE_JOURNAL = 'docs/.tmp/finalize.jsonl';

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function codeOf(message, code, extra = {}) {
  return { ok: false, code, message, ...extra };
}

function git(root, args) {
  return spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 120000 });
}

function gitOk(result) {
  return result && result.status === 0;
}

function journalPath(root) {
  return path.join(root, FINALIZE_JOURNAL);
}

function appendJournal(root, row) {
  try {
    const file = journalPath(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(row) + '\n');
    return true;
  } catch {
    return false;
  }
}

/** Корень проекта: явный config, defaultRoot, единственный allowedRoot. */
function projectRootOf(runtime, config) {
  const explicit = text(config && config.root);
  if (explicit) return path.resolve(explicit);
  const fallback = runtime && text(runtime.defaultRoot);
  if (fallback) return path.resolve(fallback);
  const allowed = runtime && typeof runtime.allowedRoots === 'function' ? runtime.allowedRoots() : [];
  return Array.isArray(allowed) && allowed.length === 1 ? path.resolve(allowed[0]) : '';
}

/** Роль вызывающего: явная у exec, иначе журнал прогонов. */
function callerRole({ exec, root, runtime }) {
  const direct = text(exec && (exec.role || (exec.agent && exec.agent.role)));
  if (direct) return direct;
  const session = text(exec && (exec.sessionId || (exec.agent && exec.agent.id)));
  if (!session) return '';
  try {
    return text(sessionRoleOf({ root, runtime, sessionId: session }).role);
  } catch {
    return '';
  }
}

function isCoordinator(role) {
  return normalizeRole(role) === 'координатор';
}

/**
 * Id задания: `NNNN` или `NNNN-суффикс`. Путь формы docs/tasks/<id> допустим,
 * но только если канонически лежит строго внутри docs/tasks и даёт тот же id;
 * `..`, абсолютные пути и вложенность отвергаются.
 */
function taskIdOf(task, root) {
  const raw = text(task).replace(/\\/gu, '/').replace(/\/+$/u, '');
  if (!raw || raw.startsWith('/')) return '';
  const tasksRoot = path.resolve(root, 'docs', 'tasks');
  let id = raw;
  if (raw.includes('/')) {
    const absolute = path.resolve(root, raw);
    const relative = path.relative(tasksRoot, absolute);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || relative.includes('/')) return '';
    id = relative;
  }
  if (!/^[0-9]{4}(?:-[A-Za-z0-9-]+)?$/u.test(id)) return '';
  const taskDir = path.resolve(tasksRoot, id);
  const relative = path.relative(tasksRoot, taskDir);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative) || relative.includes('/')) return '';
  return id;
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Инструмент финализации.
 *
 * @param options.runtime - рантайм плагина.
 * @param options.config - конфиг плагина (root — необязательный).
 * @returns определение инструмента для ctx.tools.register.
 */
export function createFinalizeTool({ runtime, config } = {}) {
  return {
    name: FINALIZE_TOOL_NAME,
    description: 'Finalize acceptance of a task: hard-reset to the accepted candidate, restore acceptance.json/gates.jsonl, '
      + 'make the metadata commit and mark the task accepted in REGISTRY.json. Coordinator only.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        task: { type: 'string', description: 'Task id (e.g. 0485) or path docs/tasks/<id>.' },
        candidate: { type: 'string', description: 'Accepted candidate commit (must equal acceptance.candidateCommit).' },
        note: { type: 'string', description: 'Optional note for the journal; does not affect the decision.' },
      },
      required: ['task', 'candidate'],
    },
    async execute(args, exec) {
      const root = projectRootOf(runtime, config);
      if (!root) return codeOf('не задан корень проекта', 'root-unknown');
      const role = callerRole({ exec, root, runtime });
      if (!isCoordinator(role)) {
        return codeOf('финализация доступна только роли координатор', 'forbidden');
      }
      const task = taskIdOf(args && args.task, root);
      if (!task) return codeOf('недопустимый task: ожидается NNNN или путь внутри docs/tasks', 'invalid-task');
      const candidate = text(args && args.candidate);
      if (!candidate) return codeOf('candidate обязателен', 'candidate-unknown');
      /* Только коммит-хэш: не даём подсунуть git-опцию или произвольную ревизию. */
      if (!/^[0-9a-f]{7,64}$/iu.test(candidate)) {
        return codeOf('candidate должен быть хэшем коммита', 'candidate-unknown');
      }
      const tasksRoot = path.resolve(root, 'docs', 'tasks');
      const taskDir = path.resolve(tasksRoot, task);
      const relativeTask = path.relative(tasksRoot, taskDir);
      if (!relativeTask || relativeTask.startsWith('..') || path.isAbsolute(relativeTask)
        || relativeTask.includes('/')) {
        return codeOf('task выходит за docs/tasks', 'invalid-task');
      }
      if (!fs.existsSync(taskDir)) return codeOf('каталог задания не найден: ' + task, 'acceptance-missing');
      const acceptanceFile = path.join(taskDir, 'acceptance.json');
      const acceptance = readJson(acceptanceFile);
      if (!acceptance) return codeOf('нет acceptance.json задания ' + task, 'acceptance-missing');
      const status = text(acceptance.status).toLowerCase();
      if (status !== 'accepted') {
        return codeOf('задание не принято: status=' + JSON.stringify(acceptance.status), 'not-accepted');
      }
      if (text(acceptance.runId) === '') return codeOf('в acceptance.json пуст runId', 'acceptance-invalid');
      if (text(acceptance.candidateCommit) !== candidate) {
        return codeOf('кандидат не совпадает с acceptance.candidateCommit', 'candidate-mismatch');
      }
      const commit = git(root, ['rev-parse', '--verify', candidate + '^{commit}']);
      if (!gitOk(commit)) return codeOf('кандидат не найден в репозитории: ' + candidate, 'candidate-unknown');

      const headResult = git(root, ['rev-parse', 'HEAD']);
      if (!gitOk(headResult)) return codeOf('не удалось прочитать HEAD', 'head-unknown');
      const originalHead = text(headResult.stdout);
      const ancestor = git(root, ['merge-base', '--is-ancestor', candidate, 'HEAD']);
      const subjects = String(git(root, ['log', '--format=%s', candidate + '..HEAD']).stdout || '')
        .split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
      const metadata = subjects.some((line) => line.startsWith('task ' + task + ': приёмка'));
      if (gitOk(ancestor) && metadata) {
        return codeOf('задание уже финализировано', 'already-finalized');
      }

      const snapshot = {
        acceptance: fs.readFileSync(acceptanceFile, 'utf8'),
        gates: null,
      };
      const gatesFile = path.join(taskDir, 'gates.jsonl');
      try { snapshot.gates = fs.readFileSync(gatesFile, 'utf8'); } catch { snapshot.gates = null; }
      const note = text(args && args.note);
      const log = (step, result, extra = {}) => appendJournal(root, {
        at: new Date().toISOString(), task, candidate, step, result, ...(note ? { note } : {}), ...extra,
      });

      /* Шаг 1: reset --hard на кандидата. */
      const reset = git(root, ['reset', '--hard', candidate]);
      if (!gitOk(reset)) {
        log(1, 'error', { code: 'reset-failed' });
        return codeOf('git reset --hard не удался: ' + text(reset.stderr), 'reset-failed', { step: 1 });
      }
      log(1, 'ok');

      /* Шаг 2: вернуть снимок приёмки и добавить каталог задания. */
      try {
        fs.mkdirSync(taskDir, { recursive: true });
        fs.writeFileSync(acceptanceFile, snapshot.acceptance);
        if (snapshot.gates !== null) fs.writeFileSync(gatesFile, snapshot.gates);
        const add = git(root, ['add', '--', path.join('docs', 'tasks', task)]);
        if (!gitOk(add)) throw new Error(text(add.stderr) || 'git add не удался');
      } catch (error) {
        git(root, ['reset', '--hard', originalHead]);
        log(2, 'error', { code: 'restore-failed' });
        return codeOf('восстановление снимка задания не удалось: ' + String(error && error.message ? error.message : error),
          'restore-failed', { step: 2 });
      }
      log(2, 'ok');

      /* Шаг 3: metadata-коммит, затем статус реестра и его коммит. */
      const commitFile = path.join(root, 'tools', 'commit.sh');
      const commitMessage = 'task ' + task + ': приёмка';
      const metadataCommit = spawnSync(commitFile, [commitMessage], { cwd: root, encoding: 'utf8', timeout: 180000 });
      if (!gitOk(metadataCommit)) {
        git(root, ['reset', '--hard', originalHead]);
        log(3, 'error', { code: 'commit-failed' });
        return codeOf('metadata-коммит не удался: ' + text(metadataCommit.stderr), 'commit-failed', { step: 3 });
      }
      const metadataHead = text(git(root, ['rev-parse', 'HEAD']).stdout);
      const registryFile = path.join(root, 'docs', 'tasks', 'REGISTRY.json');
      const registry = readJson(registryFile);
      const entry = registry && Array.isArray(registry.tasks)
        ? registry.tasks.find((row) => row && String(row.id) === task) : null;
      try {
        if (!entry) throw new Error('задание ' + task + ' не найдено в REGISTRY.json');
        entry.status = 'accepted';
        entry.at = new Date().toISOString();
        fs.writeFileSync(registryFile, JSON.stringify(registry, null, 2) + '\n');
        const addRegistry = git(root, ['add', '--', path.join('docs', 'tasks', 'REGISTRY.json')]);
        if (!gitOk(addRegistry)) throw new Error(text(addRegistry.stderr) || 'git add реестра не удался');
        const registryCommit = spawnSync(commitFile, ['task ' + task + ': приёмка (реестр)'],
          { cwd: root, encoding: 'utf8', timeout: 180000 });
        if (!gitOk(registryCommit)) throw new Error(text(registryCommit.stderr) || 'коммит реестра не удался');
      } catch (error) {
        git(root, ['reset', '--hard', originalHead]);
        log(3, 'error', { code: 'registry-failed' });
        return codeOf('коммит реестра не удался: ' + String(error && error.message ? error.message : error),
          'registry-failed', { step: 3 });
      }
      const head = text(git(root, ['rev-parse', 'HEAD']).stdout);
      log(3, 'ok');
      log('finalize', 'finalized');
      return { ok: true, task, candidate, metadataCommit: metadataHead, head };
    },
  };
}

/** Регистрация в точке подключения плагина. */
export function registerFinalizeTool(ctx, runtime, config) {
  if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') {
    throw new Error(FINALIZE_TOOL_NAME + ': tools service is not available');
  }
  return ctx.tools.register(createFinalizeTool({ runtime, config }));
}
