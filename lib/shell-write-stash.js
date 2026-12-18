/**
 * 0481: `git stash drop`/`clear` — необратимая потеря работы.
 *
 * Модуль разбирает argv (с `git`, `-C`, `--work-tree=`, `--git-dir=`, `-c …`)
 * и возвращает решение по подкоманде stash. `drop`/`clear` — deny; `push`,
 * `list`, `show`, `branch` и голый stash — allow. `apply`/`pop` пишут в дерево
 * содержимым стеша, пути которого разбору неизвестны: в продуктовом контексте
 * (чувствительный cwd или активное задание с продуктовыми allowedPaths) — deny,
 * вне его — allow.
 */
import fs from 'node:fs';
import path from 'node:path';

const VALUE_OPTIONS = new Set(['-C', '--work-tree', '--git-dir', '--namespace', '--exec-path',
  '--config-env', '-c', '--message', '-m']);
const SENSITIVE_CWD_DIRS = new Set(['lib', 'test', 'tools', 'checks', 'spec', 'presets', 'structure', 'vendor']);
const PRODUCT_PREFIXES = ['lib/', 'test/', 'tools/', 'checks/', 'spec/', 'presets/'];

function startsWithValueOption(arg) {
  return ['--work-tree=', '--git-dir=', '--namespace=', '--exec-path=', '--config-env=']
    .some((prefix) => arg.startsWith(prefix));
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function inside(root, target) {
  const relative = path.relative(root, target);
  return relative && relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
    ? relative.split(path.sep).join('/') : '';
}

/** Продуктовый путь в allowedPaths задания (для контекста stash apply/pop). */
function productPattern(pattern) {
  const value = text(pattern).replace(/\\/gu, '/').replace(/[*?].*$/u, '').replace(/\/+$/u, '');
  if (!value) return false;
  return PRODUCT_PREFIXES.some((prefix) => value.startsWith(prefix)) || value === 'package.json'
    || value === 'pnpm-lock.yaml';
}

/** Активное задание с продуктовыми путями: apply/pop могут задеть продукт. */
function hasActiveProductTask(root) {
  const dir = path.join(root, 'docs', 'tasks');
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return false; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const taskDir = path.join(dir, entry.name);
    if (fs.existsSync(path.join(taskDir, 'acceptance.json')) || fs.existsSync(path.join(taskDir, 'closure.json'))) continue;
    let taskText;
    try { taskText = fs.readFileSync(path.join(taskDir, 'task.md'), 'utf8'); } catch { continue; }
    const start = taskText.indexOf('<!-- TASK-META');
    const open = start >= 0 ? taskText.indexOf('{', start) : -1;
    const close = open >= 0 ? taskText.indexOf('-->', open) : -1;
    if (open < 0 || close < 0) continue;
    let meta;
    try { meta = JSON.parse(taskText.slice(open, close)); } catch { continue; }
    if (Array.isArray(meta.allowedPaths) && meta.allowedPaths.some(productPattern)) return true;
  }
  return false;
}

function applyContext(argv, options) {
  const args = Array.isArray(argv) ? argv.map((item) => String(item)) : [];
  let index = args[0] === 'git' ? 1 : 0;
  let stashIndex = -1;
  while (index < args.length) {
    const arg = args[index];
    if (arg === 'stash') { stashIndex = index; break; }
    if (VALUE_OPTIONS.has(arg)) { index += 2; continue; }
    if (arg && arg.startsWith('-') && (startsWithValueOption(arg) || !arg.includes('='))) { index += 1; continue; }
    index += 1;
  }
  if (stashIndex < 0) return { action: '', unknownTree: false };
  index = stashIndex + 1;
  while (index < args.length && args[index].startsWith('-')) index += 1;
  const action = index < args.length ? args[index] : '';
  if (action === 'apply' || action === 'pop') {
    const cwd = path.resolve(text(options && options.cwd) || text(options && options.root) || '.');
    let root = path.resolve(text(options && options.root) || cwd);
    if (!text(options && options.root)) {
      /* gitOperations не передаёт корень: ищем его от cwd по docs/tasks. */
      let cursor = cwd;
      for (;;) {
        if (fs.existsSync(path.join(cursor, 'docs', 'tasks'))) { root = cursor; break; }
        const parent = path.dirname(cursor);
        if (parent === cursor) { root = cwd; break; }
        cursor = parent;
      }
    }
    const relative = inside(root, cwd);
    const sensitive = (Boolean(relative) && SENSITIVE_CWD_DIRS.has(relative.split('/')[0]))
      || SENSITIVE_CWD_DIRS.has(path.basename(cwd));
    if (sensitive || hasActiveProductTask(root)) {
      return {
        action,
        deny: true,
        reason: 'git stash ' + action + ': содержимое стеша меняет продуктовые пути; '
          + 'запись не доказана — удаление/применение только явным решением владельца',
      };
    }
    return { action, unknownTree: false };
  }
  return { action, unknownTree: false };
}

/**
 * Решение по `git stash …`.
 *
 * @param argv - массив аргументов; `git` в начале необязателен.
 * @param options - { cwd, root }: контекст для apply/pop (продуктовый cwd/задание).
 * @returns {{ deny: boolean, reason: string }}.
 */
export function stashVerdict(argv, options = {}) {
  const args = Array.isArray(argv) ? argv.map((item) => String(item)) : [];
  let index = args[0] === 'git' ? 1 : 0;
  let stashIndex = -1;
  while (index < args.length) {
    const arg = args[index];
    if (arg === 'stash') { stashIndex = index; break; }
    if (VALUE_OPTIONS.has(arg)) { index += 2; continue; }
    if (arg && arg.startsWith('-') && (startsWithValueOption(arg) || !arg.includes('='))) { index += 1; continue; }
    index += 1;
  }
  if (stashIndex < 0) return { deny: false, reason: '' };
  index = stashIndex + 1;
  while (index < args.length && args[index].startsWith('-')) index += 1;
  const action = index < args.length ? args[index] : '';
  if (action === 'drop' || action === 'clear') {
    return {
      deny: true,
      reason: 'git stash ' + action + ': стеш уничтожается необратимо — это потеря работы; '
        + 'удаление только явным решением владельца',
    };
  }
  if (action === 'apply' || action === 'pop') return applyContext(argv, options);
  return { deny: false, reason: '' };
}
