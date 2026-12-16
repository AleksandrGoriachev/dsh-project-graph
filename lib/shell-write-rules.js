/** 0466/0468: утилиты путей, git/JS-разбор, `cd` и fail-closed правила; только чтение. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { stashVerdict } from './shell-write-stash.js';
/** Каталоги движка: git из их скриптов разрешён границей §5.1 документа 0451. */
export const ENGINE_DIRS = Object.freeze([['docs', 'subagent-workflow'], ['spec'], ['.githooks']]);
/** Штатная обёртка коммита — единственный разрешённый путь коммита. */
export const COMMIT_WRAPPER = /(?:^|[\\/])tools[\\/]+commit\.(?:ps1|sh)$/iu;
/** Позиции, после которых токен — вызов программы, а не текст аргумента. */
export const COMMAND_POSITION = new Set(['&', '-file', '-f', '/c', '-c', 'sh', 'bash', 'pwsh', 'powershell', 'cmd', 'exec', 'call', 'start']);
/** Корни продуктовых каталогов: запись в сам каталог — тоже запись в продукт. */
export const PRODUCT_DIRS = new Set(['lib', 'test', 'tools', 'vendor']);
const PRODUCT_FILES = new Set(['package.json', 'pnpm-lock.yaml']);
/** Программы, для которых отсутствие разобранной записи считается чтением. */
export const SAFE_PROGRAMS = new Set([
  'ls', 'cat', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'head', 'tail', 'wc', 'sort', 'uniq', 'cut', 'tr',
  'diff', 'cmp', 'file', 'stat', 'du', 'df', 'pwd', 'echo', 'printf', 'which', 'whereis', 'type',
  'true', 'false', 'sleep', 'date', 'basename', 'dirname', 'realpath', 'readlink', 'md5sum', 'sha256sum',
  'jq', 'column', 'less', 'more', 'tree', 'export', 'set', 'unset', 'cd', 'test', '[', '[[',
]);
/** 0470: каталоги, из которых относительная запись чувствительна (cwd). */
const SENSITIVE_CWD_DIRS = new Set(['lib', 'test', 'tools', 'checks', 'spec', 'presets', 'structure', 'vendor']);
/** Эффективный cwd внутри продуктового или структурного каталога. */
export function sensitiveCwdOf(cwd, root) {
  const relative = relativeOf(root, cwd);
  if (!relative || relative === '..' || relative.startsWith('..' + path.sep)) return false;
  return SENSITIVE_CWD_DIRS.has(relative.split(path.sep)[0]);
}
/** В чувствительном cwd разрешены только доказанно читающие программы и node/git. */
export function sensitiveCwdAllowed(program) {
  return SAFE_PROGRAMS.has(program) || program === 'node' || program === 'nodejs' || program === 'git' || program === 'wrapper';
}
/** Причина отказа «не разобрано» для программы в чувствительном cwd. */
export function sensitiveCwdReason(program, cwd, root) {
  const relative = relativeOf(root, cwd) || cwd;
  return 'не разобрано: программа «' + program + '» в чувствительном cwd ' + String(relative).replace(/\\/gu, '/')
    + ' — запись не доказана; читайте файлы (cat/grep/ls) или выйдите из каталога продукта/структуры.';
}
/** `find … -delete` / `find … -exec rm|unlink` — удаление файлов. */
export function findDeletion(args) {
  const values = args.map((item) => String(item).toLowerCase());
  if (values.includes('-delete')) return true;
  const exec = values.indexOf('-exec');
  return exec >= 0 && values.slice(exec + 1).some((item) => item === 'rm' || item === 'unlink' || item === 'rmdir');
}
/** Префиксы-обёртки: их команда — следующий аргумент, а не запись сама по себе. */
const PREFIX_PROGRAMS = new Set(['env', 'exec', 'sudo', 'doas', 'nohup', 'command', 'builtin', 'time', 'nice', 'ionice', 'stdbuf', 'timeout']);
const PREFIX_VALUE_OPTIONS = {
  sudo: new Set(['-u', '-g', '-p', '-c', '-C', '-D', '-h', '-r', '-t', '-U', '-T']),
  env: new Set(['-u', '-C', '-S', '--unset', '--chdir', '--split-string']),
  nice: new Set(['-n', '--adjustment']),
  ionice: new Set(['-c', '-n', '-p', '-P', '-u', '--class', '--classdata']),
  timeout: new Set(['-s', '-k', '--signal', '--kill-after']),
  stdbuf: new Set(['-i', '-o', '-e']),
  exec: new Set(['-a']),
  command: new Set(['-p']),
};
export function relativeOf(root, target) {
  try {
    return path.relative(path.resolve(root), path.resolve(target));
  } catch {
    return null;
  }
}
/** Путь внутри каталога (на границе сегмента, а не по префиксу строки). */
export function isWithin(parent, child) {
  const relative = relativeOf(parent, child);
  return relative !== null && !relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative);
}
/** Чтение текста; `null` — файла нет или он не читается. */
export function readTextFile(file) {
  try {
    const stats = fs.statSync(file);
    if (!stats.isFile() || stats.size > 4 * 1024 * 1024) return null;
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}
/** Подстановка или переменная в пути: значение статически не доказать. */
export function isDynamic(value) {
  return typeof value === 'string' && (/[$`]/u.test(value) || /^~/u.test(value) || /%[A-Za-z_][A-Za-z0-9_]*%/u.test(value));
}
/** Путь в сравнении: прямые слэши, без хвостовых разделителей. */
export function cleanPath(value) {
  return String(value || '').trim().replace(/\\/gu, '/').replace(/\/+$/u, '');
}
/** Абсолютный путь цели; `null` — цель не названа. */
export function resolveTarget(value, cwd) {
  const cleaned = cleanPath(value);
  if (!cleaned) return null;
  try {
    if (path.isAbsolute(cleaned)) return path.resolve(cleaned);
    return path.resolve(cwd, cleaned);
  } catch {
    return null;
  }
}
/** Имя программы: `C:\Program Files\Git\bin\git.exe` → `git`. */
export function programName(value) {
  const text = cleanPath(value), base = text.slice(text.lastIndexOf('/') + 1);
  return base.toLowerCase().replace(/\.(?:exe|cmd|bat)$/u, '');
}
/** Текст фрагмента для причины: значения без слома строки. */
export function fragmentOf(values) {
  let text = values.filter((item) => item !== undefined && item !== null && item !== '').join(' ');
  /* Причина цитирует команду/код, а не комментарий внутри скрипта (T2). */
  text = text.replace(/\/\*[\s\S]*?\*\//gu, ' ').replace(/(?:^|\s)(?:\/\/|#)[^\n]*/gu, ' ').replace(/\s+/gu, ' ').trim();
  return text.length > 160 ? text.slice(0, 160) + '…' : text;
}
export function splitArguments(args, valueOptions) {
  const positionals = [], values = new Map();
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--') {
      positionals.push(...args.slice(index + 1));
      break;
    }
    const inline = /^(--?[A-Za-z][\w-]*)[:=](.+)$/u.exec(arg);
    if (inline) {
      values.set(inline[1], inline[2]);
      values.set(inline[1].toLowerCase(), inline[2]);
      continue;
    }
    if (arg.startsWith('-') && arg !== '-') {
      if (valueOptions.has(arg.toLowerCase()) && index + 1 < args.length) {
        values.set(arg, args[index + 1]);
        values.set(arg.toLowerCase(), args[index + 1]);
        index += 1;
      }
      continue;
    }
    positionals.push(arg);
  }
  return { positionals, values };
}
/** Первый путь из набора опций или первый позиционный аргумент. */
export function firstPath(values, positionals, optionNames) {
  for (const name of optionNames) {
    const value = values.get(name);
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return positionals.length > 0 ? positionals[0] : '';
}
/** Пути из заголовков патча; пустой список — патч путей не называет. */
export function patchPaths(text) {
  const targets = [];
  for (const line of String(text || '').split(/\r?\n/u)) {
    const plus = /^\+\+\+\s+(?:b\/)?(.+)$/u.exec(line);
    if (plus) {
      const value = plus[1].split('\t')[0].trim();
      if (value && value !== '/dev/null') targets.push(value);
      continue;
    }
    const diff = /^diff\s+--git\s+a\/(.+?)\s+b\/(.+)$/u.exec(line);
    if (diff && diff[2] !== '/dev/null') targets.push(diff[2].trim());
  }
  return targets;
}
/** База путей git: `-C` последовательно, `--work-tree`; `--git-dir` базу не меняет. */
function gitBaseOf(args, cwd) {
  let index = 1;
  let base = path.resolve(cwd);
  while (index < args.length) {
    const arg = args[index];
    if (!arg.startsWith('-')) break;
    if (arg === '-C') {
      base = path.resolve(base, args[index + 1] || '.');
      index += 2;
      continue;
    }
    if (arg === '--work-tree') {
      base = path.resolve(cwd, args[index + 1] || '.');
      index += 2;
      continue;
    }
    if (arg.startsWith('--work-tree=')) {
      base = path.resolve(cwd, arg.slice('--work-tree='.length));
      index += 1;
      continue;
    }
    if (arg === '--git-dir' || arg === '--namespace' || arg === '--exec-path' || arg === '--config-env') {
      index += 2;
      continue;
    }
    if (arg.startsWith('--git-dir=') || arg.startsWith('--namespace=') || arg.startsWith('--exec-path=') || arg.startsWith('--config-env=')) {
      index += 1;
      continue;
    }
    if (arg === '-c') {
      index += 2;
      continue;
    }
    index += 1;
  }
  return { base, index };
}
/** Read-only подкоманды git: рабочее дерево не меняют. */
const GIT_READ_SUBCOMMANDS = new Set([
  'add', 'status', 'diff', 'log', 'fetch', 'branch', 'rev-parse', 'show', 'ls-files', 'commit', 'push',
  'cat-file', 'for-each-ref', 'rev-list', 'describe', 'tag', 'remote', 'config', 'help', 'version',
]);
/** Git-операции дерева; `git add` — индекс; `-C`/`--work-tree` сдвигают базу. */
export function gitOperations(args, ctx) {
  const operations = [], unparsed = [], fragment = ctx.fragment || fragmentOf(args), { base, index } = gitBaseOf(args, ctx.cwd), subcommand = String(args[index] || '').toLowerCase(), rest = args.slice(index + 1);
  if (!subcommand || GIT_READ_SUBCOMMANDS.has(subcommand)) return { operations, unparsed };
  const push = (value) => {
    if (isDynamic(value)) {
      unparsed.push({ fragment, reason: 'подстановка в целевом пути git' });
      return;
    }
    if (ctx.cwdUnknown === true && !path.isAbsolute(cleanPath(value))) {
      unparsed.push({ fragment, reason: 'эффективный каталог неизвестен: путь git не разрешён' });
      return;
    }
    operations.push({ command: 'git ' + subcommand, target: resolveTarget(value, base), fragment });
  };
  if (subcommand === 'rm' || subcommand === 'mv') {
    const flags = new Set(rest.filter((item) => item.startsWith('-')));
    if (subcommand === 'rm' && flags.has('--cached') && !flags.has('-f') && !flags.has('--force')) {
      return { operations, unparsed };
    }
    const paths = rest.filter((item) => !item.startsWith('-'));
    if (paths.length === 0) {
      unparsed.push({ fragment, reason: 'git ' + subcommand + ' без явных путей' });
      return { operations, unparsed };
    }
    for (const value of paths) push(value);
    return { operations, unparsed };
  }
  if (subcommand === 'switch' || subcommand === 'checkout-index'
    || subcommand === 'cherry-pick' || subcommand === 'revert') {
    unparsed.push({ fragment, reason: 'git ' + subcommand + ' меняет рабочее дерево, пути не разобраны' });
    return { operations, unparsed };
  }
  if (subcommand === 'checkout' || subcommand === 'restore') {
    const separator = rest.indexOf('--');
    let paths = [];
    if (separator >= 0) paths = rest.slice(separator + 1);
    else {
      const flags = new Set(rest.filter((item) => item.startsWith('-')));
      if (subcommand === 'restore' && flags.has('--staged') && !flags.has('--worktree')) return { operations, unparsed };
      if (subcommand === 'checkout' && (flags.has('-b') || flags.has('-B'))) return { operations, unparsed };
      paths = rest.filter((item) => !item.startsWith('-'));
    }
    if (paths.length === 0) {
      unparsed.push({ fragment, reason: 'git ' + subcommand + ' без явных путей может переписать рабочее дерево' });
      return { operations, unparsed };
    }
    for (const value of paths) push(value);
    return { operations, unparsed };
  }
  if (subcommand === 'apply') {
    const positionals = [];
    let checkOnly = false;
    for (const item of rest) {
      if (item === '--check') checkOnly = true;
      else if (!item.startsWith('-')) positionals.push(item);
    }
    if (checkOnly) return { operations, unparsed };
    if (positionals.length === 0) {
      unparsed.push({ fragment, reason: 'git apply читает патч со стандартного входа: содержимое недоступно' });
      return { operations, unparsed };
    }
    for (const file of positionals) {
      const text = readTextFile(resolveTarget(file, base) || '');
      if (text === null) {
        unparsed.push({ fragment, reason: 'патч не читается: ' + cleanPath(file) });
        continue;
      }
      const targets = patchPaths(text);
      if (targets.length === 0) {
        unparsed.push({ fragment, reason: 'патч не называет путей: ' + cleanPath(file) });
        continue;
      }
      for (const target of targets) push(target);
    }
    return { operations, unparsed };
  }
  if (subcommand === 'stash') {
    const verdict = stashVerdict(args, { cwd: ctx.cwd, root: ctx.root });
    if (verdict.deny) unparsed.push({ fragment, reason: verdict.reason });
    return { operations, unparsed };
  }
  if (subcommand === 'reset' || subcommand === 'clean') {
    unparsed.push({ fragment, reason: 'git ' + subcommand + ' меняет рабочее дерево, пути не разобраны' });
  }
  return { operations, unparsed };
}
/* ------------------------------------------------------------------ */
/* JS: лексер, связывание, псевдонимы, путь из argv/env                */
/* ------------------------------------------------------------------ */
/** Лексер JS: строки/комментарии вырезаются, литералы — маркеры `\0N\0`. */
function lexJavaScript(code) {
  const values = [], skeleton = [];
  let index = 0;
  while (index < code.length) {
    const char = code[index];
    if (char === '/' && code[index + 1] === '/') {
      while (index < code.length && code[index] !== '\n') index += 1;
      continue;
    }
    if (char === '/' && code[index + 1] === '*') {
      index += 2;
      while (index < code.length && !(code[index] === '*' && code[index + 1] === '/')) index += 1;
      index += 2;
      continue;
    }
    if (char === "'" || char === '"') {
      const quote = char;
      let value = '';
      index += 1;
      while (index < code.length) {
        if (code[index] === '\\') {
          value += code[index + 1] === undefined ? '' : code[index + 1];
          index += 2;
          continue;
        }
        if (code[index] === quote) {
          index += 1;
          break;
        }
        value += code[index];
        index += 1;
      }
      values.push(value);
      skeleton.push('\0' + (values.length - 1) + '\0');
      continue;
    }
    if (char === '`') {
      let value = '';
      let dynamic = false;
      index += 1;
      while (index < code.length) {
        if (code[index] === '\\') {
          value += code[index + 1] === undefined ? '' : code[index + 1];
          index += 2;
          continue;
        }
        if (code[index] === '$' && code[index + 1] === '{') {
          dynamic = true;
          let depth = 0;
          while (index < code.length) {
            if (code[index] === '{') depth += 1;
            else if (code[index] === '}') {
              depth -= 1;
              if (depth === 0) {
                index += 1;
                break;
              }
            }
            index += 1;
          }
          continue;
        }
        if (code[index] === '`') {
          index += 1;
          break;
        }
        value += code[index];
        index += 1;
      }
      values.push(dynamic ? null : value);
      skeleton.push('\0' + (values.length - 1) + '\0');
      continue;
    }
    skeleton.push(char);
    index += 1;
  }
  return { skeleton: skeleton.join(''), values };
}
/** Базовые функции записи: имя после `fs.`/`require('fs').`/псевдонима. */
const WRITE_FUNCTIONS = new Set([
  'writeFileSync', 'writeFile', 'appendFileSync', 'appendFile', 'createWriteStream',
  'copyFileSync', 'copyFile', 'renameSync', 'rename', 'cpSync', 'cp',
  'mkdirSync', 'mkdir', 'rmSync', 'rm', 'unlinkSync', 'unlink', 'truncateSync', 'truncate',
  'rmdirSync', 'rmdir', 'open', 'openSync',
]);
/** Псевдоним ссылается на write-функцию: `fs.writeFileSync`, `require('fs').rm`. */
function functionReference(expression, values) {
  const marker = /^require\s*\(\s*\0(\d+)\0\s*\)(?:\.promises)?\.([A-Za-z_$][\w$]*)$/u.exec(expression);
  if (marker && isFsModule(values[Number(marker[1])]) && WRITE_FUNCTIONS.has(marker[2])) return marker[2];
  const direct = /^fs(?:\.promises)?\.([A-Za-z_$][\w$]*)$/u.exec(expression);
  if (direct && WRITE_FUNCTIONS.has(direct[1])) return direct[1];
  return '';
}
/** Модуль fs в любой форме: `fs`, `node:fs`. */
function isFsModule(value) {
  return value === 'fs' || value === 'node:fs';
}
/** Псевдонимы из `const { writeFileSync: w } = require('fs')` и `import { … }`. */
function collectModuleAliases(skeleton, values) {
  const aliases = new Map();
  const pairs = (text) => {
    for (const part of String(text).split(',')) {
      const [original, alias] = part.split(':').map((item) => item.trim());
      if (WRITE_FUNCTIONS.has(original)) aliases.set(alias || original, original);
    }
  };
  const required = /(?:const|let|var)\s*\{([^}]+)\}\s*=\s*require\s*\(\s*\0(\d+)\0\s*\)/gu;
  let match = required.exec(skeleton);
  while (match) {
    if (isFsModule(values[Number(match[2])])) pairs(match[1]);
    match = required.exec(skeleton);
  }
  const imported = /import\s*\{([^}]+)\}\s*from\s*\0(\d+)\0/gu;
  match = imported.exec(skeleton);
  while (match) {
    if (isFsModule(values[Number(match[2])])) {
      for (const part of String(match[1]).split(',')) {
        const [original, alias] = part.split(/\s+as\s+/u).map((item) => item.trim());
        if (WRITE_FUNCTIONS.has(original)) aliases.set(alias || original, original);
      }
    }
    match = imported.exec(skeleton);
  }
  return aliases;
}
/** `const X = …` / `let X = …`; первое связывание, самое простое. */
function collectBindings(skeleton) {
  const bindings = new Map(), re = /(?:^|[;{}\n])\s*(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*([^;\n]+)/gu;
  let match = re.exec(skeleton);
  while (match) {
    if (!bindings.has(match[1])) bindings.set(match[1], match[2].trim());
    match = re.exec(skeleton);
  }
  return bindings;
}
/** Псевдонимы write-функций с замыканием по цепочке `const` (R5). */
function collectAliases(bindings, values) {
  const aliases = new Map();
  let changed = true;
  while (changed) {
    changed = false;
    for (const [name, expression] of bindings) {
      if (aliases.has(name)) continue;
      let effective = functionReference(expression, values);
      if (!effective && aliases.has(expression.trim())) effective = aliases.get(expression.trim());
      if (effective) {
        aliases.set(name, effective);
        changed = true;
      }
    }
  }
  return aliases;
}
/** Позиция закрывающей скобки для открывающей; -1 — не найдена. */
function matchingBrace(text, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    else if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}
/** Позиция закрывающей круглой скобки; -1 — не найдена. */
function matchingCloseParen(text, openIndex) {
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    else if (text[index] === ')') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return text.length;
}
/** Номера литералов-маркеров в срезе skeleton между скобками. */
function markersIn(skeleton, from, to) {
  const found = [], re = /\0(\d+)\0/gu, slice = skeleton.slice(from, to < 0 ? skeleton.length : to);
  let match = re.exec(slice);
  while (match) {
    found.push(Number(match[1]));
    match = re.exec(slice);
  }
  return found;
}
/** Тела функций (`function f(){}`, `const f = () => {}` и выражения) для свода путей. */
function collectFunctions(skeleton) {
  const functions = new Map(), declaration = /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(([^)]*)\)\s*\{/gu;
  let match = declaration.exec(skeleton);
  while (match) {
    const open = skeleton.indexOf('{', match.index + match[0].length - 1), close = matchingBrace(skeleton, open);
    if (close > open) functions.set(match[1], { params: match[2], body: skeleton.slice(open + 1, close) });
    match = declaration.exec(skeleton);
  }
  const arrows = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(([^()]*)\)\s*=>\s*\{/gu;
  match = arrows.exec(skeleton);
  while (match) {
    const open = skeleton.indexOf('{', match.index + match[0].length - 1), close = matchingBrace(skeleton, open);
    if (close > open) functions.set(match[1], { params: match[2], body: skeleton.slice(open + 1, close) });
    match = arrows.exec(skeleton);
  }
  const expressions = /(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=\s*(?:async\s*)?\(([^()]*)\)\s*=>\s*([^;{}\n]+)/gu;
  match = expressions.exec(skeleton);
  while (match) {
    if (!functions.has(match[1])) functions.set(match[1], { params: match[2], expression: match[3].trim() });
    match = expressions.exec(skeleton);
  }
  return functions;
}
/** Имена из деструктуризации `const { P } = process.env` — путь из окружения. */
function collectEnvBindings(skeleton) {
  const names = new Set(), re = /(?:const|let|var)\s*\{([^}]+)\}\s*=\s*process\.env/gu;
  let match = re.exec(skeleton);
  while (match) {
    for (const part of match[1].split(',')) {
      const name = part.split(':').pop().trim();
      if (/^[A-Za-z_$][\w$]*$/u.test(name)) names.add(name);
    }
    match = re.exec(skeleton);
  }
  return names;
}
/** Вычислить путь из вызова известной функции скрипта (свести temp-хелперы). */
function evaluateFunction(name, argsText, ctx, depth) {
  const fn = ctx.functions.get(name), argExpressions = splitTopLevel(argsText, ',').map((item) => item.trim()).filter(Boolean), bindings = new Map(ctx.bindings);
  for (const [index, param] of fn.params.split(',').entries()) {
    const clean = param.split('=')[0].trim();
    if (!/^[A-Za-z_$][\w$]*$/u.test(clean)) continue;
    if (argExpressions[index] !== undefined) bindings.set(clean, argExpressions[index]);
    else if (param.includes('=')) bindings.set(clean, param.slice(param.indexOf('=') + 1).trim());
  }
  if (fn.body !== undefined) {
    for (const [local, expression] of collectBindings(fn.body)) if (!bindings.has(local)) bindings.set(local, expression);
    const returned = /\breturn\s+([^;]+);/u.exec(fn.body);
    if (!returned) return { kind: 'unresolved', source: 'unknown' };
    return evaluatePath(returned[1], { ...ctx, bindings }, depth);
  }
  return evaluatePath(fn.expression, { ...ctx, bindings }, depth);
}
/** Разрез по разделителю верхнего уровня (скобки/маркеры не трогаются). */
function splitTopLevel(text, separator) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    if (char === separator && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += char;
  }
  parts.push(current);
  return parts;
}
/** Убрать внешние скобки: `(expr)` → `expr`. */
function stripOuterParens(text) {
  let value = text.trim();
  while (value.startsWith('(') && value.endsWith(')')) {
    let depth = 0;
    let balanced = true;
    for (let index = 0; index < value.length; index += 1) {
      if (value[index] === '(') depth += 1;
      else if (value[index] === ')') {
        depth -= 1;
        if (depth === 0 && index !== value.length - 1) {
          balanced = false;
          break;
        }
      }
    }
    if (!balanced) break;
    value = value.slice(1, -1).trim();
  }
  return value;
}
/** Выражение пути: литерал, argv/env, temp, path.join/resolve, `+`, `const`. */
function evaluatePath(expression, ctx, depth = 0) {
  if (depth > 12) return { kind: 'unresolved', source: 'unknown' };
  const text = stripOuterParens(expression), marker = /^\0(\d+)\0$/u.exec(text);
  if (marker) {
    const value = ctx.values[Number(marker[1])];
    return typeof value === 'string' ? { kind: 'known', value } : { kind: 'unresolved', source: 'unknown' };
  }
  if (/^(?:os\.)?tmpdir\s*\(\s*\)$/u.test(text)) return { kind: 'temp' };
  if (/^(?:fs\.)?mkdtempSync\s*\(/u.test(text)) return { kind: 'temp' };
  const argv = /^(?:process\.)?argv\s*\[\s*(\d+)\s*\]$/u.exec(text);
  if (argv) {
    const value = ctx.scriptArgs[Number(argv[1]) - ctx.argvBase];
    return typeof value === 'string' ? { kind: 'known', value } : { kind: 'unresolved', source: 'argv' };
  }
  const argvSlice = /^(?:process\.)?argv\.slice\(\s*(\d+)\s*\)\s*\[\s*(\d+)\s*\]$/u.exec(text);
  if (argvSlice) {
    const value = ctx.scriptArgs[Number(argvSlice[1]) + Number(argvSlice[2]) - ctx.argvBase];
    return typeof value === 'string' ? { kind: 'known', value } : { kind: 'unresolved', source: 'argv' };
  }
  const env = /^process\.env\.([A-Za-z_$][\w$]*)$/u.exec(text);
  if (env) return { kind: 'unresolved', source: 'env' };
  const envIndexed = /^process\.env\[\s*\0(\d+)\0\s*\]$/u.exec(text);
  if (envIndexed) return { kind: 'unresolved', source: 'env' };
  const call = /^(?:path\.)?(join|resolve|dirname|basename)\s*\(([\s\S]*)\)$/u.exec(text);
  if (call) {
    const parts = splitTopLevel(call[2], ',').filter((item) => item.trim()), values = [];
    for (const part of parts) {
      const result = evaluatePath(part, ctx, depth + 1);
      if (result.kind === 'temp') return result;
      if (result.kind !== 'known') return result;
      values.push(result.value);
    }
    if (call[1] === 'join') return { kind: 'known', value: path.join(...values) };
    if (call[1] === 'resolve') return { kind: 'known', value: path.resolve(ctx.cwd, ...values) };
    return { kind: 'known', value: path[call[1]](...values) };
  }
  const plus = splitTopLevel(text, '+');
  if (plus.length > 1) {
    let value = '';
    for (const part of plus) {
      const result = evaluatePath(part, ctx, depth + 1);
      if (result.kind === 'temp') return result;
      if (result.kind !== 'known') return result;
      value += result.value;
    }
    return { kind: 'known', value };
  }
  const callExpression = /^([A-Za-z_$][\w$]*)\s*\(([\s\S]*)\)$/u.exec(text);
  if (callExpression && ctx.functions && ctx.functions.has(callExpression[1])) {
    return evaluateFunction(callExpression[1], callExpression[2], ctx, depth + 1);
  }
  if (/^[A-Za-z_$][\w$]*$/u.test(text)) {
    if (ctx.envBindings && ctx.envBindings.has(text)) return { kind: 'unresolved', source: 'env' };
    if (ctx.bindings.has(text)) return evaluatePath(ctx.bindings.get(text), ctx, depth + 1);
  }
  return { kind: 'unresolved', source: 'unknown' };
}
/** Первый аргумент вызова начиная с `(`: срез верхнего уровня. */
function firstArgumentAt(skeleton, openIndex) {
  let depth = 1;
  let index = openIndex + 1;
  const start = index;
  while (index < skeleton.length && depth > 0) {
    const char = skeleton[index];
    if (char === '(' || char === '[' || char === '{') depth += 1;
    else if (char === ')' || char === ']' || char === '}') depth -= 1;
    if (char === ',' && depth === 1) return skeleton.slice(start, index);
    index += 1;
  }
  return skeleton.slice(start, Math.max(start, index - 1));
}
/** Второй аргумент вызова (для copyFile/rename и open): тоже верхнего уровня. */
function secondArgumentAt(skeleton, openIndex) {
  let depth = 1;
  let index = openIndex + 1;
  let current = '';
  let seenComma = false;
  while (index < skeleton.length && depth > 0) {
    const char = skeleton[index];
    if (char === '(' || char === '[' || char === '{') {
      depth += 1;
      if (seenComma) current += char;
      index += 1;
      continue;
    }
    if (char === ')' || char === ']' || char === '}') {
      depth -= 1;
      if (depth === 0) break;
      if (seenComma) current += char;
      index += 1;
      continue;
    }
    if (char === ',' && depth === 1) {
      if (seenComma) break;
      seenComma = true;
      index += 1;
      continue;
    }
    if (seenComma) current += char;
    index += 1;
  }
  return seenComma ? current : '';
}
const CALL_RE = /\b([A-Za-z_$][\w$]*)\s*\(/gu, EXEC_RE = /\b(execSync|exec|spawnSync|spawn|execFileSync|execFile)\s*\(\s*\0(\d+)\0/gu;
/** Записи JS (R4/R5): argv сводится к scriptArgs, temp законен, env — deny. */
export function analyzeJavaScript(code, { cwd, root, isProductPath, trusted, harness, fragment, scriptArgs = [], argvBase = 2 }) {
  const operations = [], unparsed = [], { skeleton, values } = lexJavaScript(String(code || '')), bindings = collectBindings(skeleton), aliases = collectAliases(bindings, values);
  for (const [name, fn] of collectModuleAliases(skeleton, values)) aliases.set(name, fn);
  const functions = collectFunctions(skeleton), envBindings = collectEnvBindings(skeleton), ctx = { cwd, values, bindings, functions, envBindings, scriptArgs, argvBase };
  /*
   * T3, остаточный риск: harness-исключение — сознательная граница доверия.
   * Скрипты test/** и tools/** (собственные прогоны: node test/*.mjs,
   * node tools/*.mjs) не считают прочую динамику, git и Function записью:
   * иначе гейт блокировал бы самопроверку движка. Скрытая запись в таком
   * скрипте этим гейтом не ловится — но сам скрипт лежит под гейтом записи.
   */
  const relaxed = trusted && harness === true;
  if (!relaxed) {
    for (const pattern of [/\beval\s*\(/u, /\bFunction\s*\(/u, /\bfs\s*\[/u, /require\s*\([^)]*\)\s*\[/u, /\bglobalThis\s*\[|process\s*\[/u]) {
      if (pattern.test(skeleton)) unparsed.push({ fragment, reason: 'неразобранная конструкция JS (eval/Function/вычисляемый доступ): запись не доказана' });
    }
  }
  let activeCwd = cwd;
  let activeUnknown = false;
  const push = (command, expression, callText) => {
    const result = evaluatePath(expression, { ...ctx, cwd: activeCwd });
    if (result.kind === 'temp') return;
    if (result.kind === 'known') {
      if (activeUnknown && !path.isAbsolute(cleanPath(result.value))) {
        unparsed.push({ fragment, reason: 'cwd после process.chdir неизвестен: ' + callText });
        return;
      }
      const target = resolveTarget(result.value, activeCwd);
      if (!target) unparsed.push({ fragment, reason: 'путь записи не разобран: ' + callText });
      else operations.push({ command: 'node ' + command, target, fragment });
      return;
    }
    if (result.source === 'argv' || result.source === 'env') {
      unparsed.push({ fragment, reason: 'путь записи из ' + (result.source === 'argv' ? 'аргументов процесса' : 'окружения')
        + ' не разобран: ' + callText });
      return;
    }
    if (!(trusted && harness === true)) unparsed.push({ fragment, reason: 'динамический путь не из литерала/argv/env: ' + callText });
  };
  CALL_RE.lastIndex = 0;
  for (let match = CALL_RE.exec(skeleton); match; match = CALL_RE.exec(skeleton)) {
    const name = match[1], prefix = skeleton.slice(Math.max(0, match.index - 16), match.index);
    if (name === 'chdir' && /process\.\s*$/u.test(prefix)) {
      const openIndex = match.index + match[0].length - 1, result = evaluatePath(firstArgumentAt(skeleton, openIndex), { ...ctx, cwd: activeCwd });
      if (result.kind === 'known' && !activeUnknown) activeCwd = resolveTarget(result.value, activeCwd) || activeCwd;
      else if (result.kind === 'known') activeUnknown = true;
      else activeUnknown = true;
      continue;
    }
    const aliased = aliases.get(name), effective = aliased || name;
    if (!WRITE_FUNCTIONS.has(effective)) continue;
    if (!aliased && !WRITE_FUNCTIONS.has(name)) continue;
    if (/\bfunction\s+$/u.test(prefix)) continue;
    const openIndex = match.index + match[0].length - 1, first = firstArgumentAt(skeleton, openIndex), callText = name + first.slice(0, 80);
    if (effective === 'open' || effective === 'openSync') {
      const mode = evaluatePath(secondArgumentAt(skeleton, openIndex), { ...ctx, cwd: activeCwd });
      if (mode.kind !== 'known' || !/[wa+]/u.test(mode.value)) {
        if (mode.kind === 'known') continue;
        if (!trusted) unparsed.push({ fragment, reason: 'режим open не разобран: ' + callText });
        continue;
      }
      push(effective, first, callText);
      continue;
    }
    push(effective, first, callText);
    if (effective === 'copyFileSync' || effective === 'copyFile' || effective === 'renameSync'
      || effective === 'rename' || effective === 'cpSync' || effective === 'cp') {
      push(effective, secondArgumentAt(skeleton, openIndex), callText);
    }
  }
  EXEC_RE.lastIndex = 0;
  for (let match = EXEC_RE.exec(skeleton); !relaxed && match; match = EXEC_RE.exec(skeleton)) {
    const first = values[Number(match[2])];
    if (typeof first !== 'string') continue;
    const open = skeleton.indexOf('(', match.index + match[1].length), close = matchingCloseParen(skeleton, open), literals = markersIn(skeleton, open, close).map((index) => values[index]).filter((value) => typeof value === 'string');
    literals.unshift(first);
    const command = literals.join(' ');
    if (/(?:^|[\s;&|])git(?:\s|$)/u.test(command)) {
      unparsed.push({ fragment, reason: 'скрипт вызывает git вне каталога движка: ' + command.slice(0, 80) });
      break;
    }
    const hit = literals.find((value) => (typeof isProductPath === 'function'
      ? productPathArguments(['exec', value], { cwd, root: root || cwd, isProductPath }).length > 0 : false));
    if (hit) {
      unparsed.push({ fragment, reason: 'внешняя команда с продуктовым путём ' + hit.slice(0, 80) });
      break;
    }
  }
  return { operations, unparsed };
}
/* ------------------------------------------------------------------ */
/* Неизвестная программа и префиксы (R2)                               */
/* ------------------------------------------------------------------ */
/** Снять префиксы `env`/`exec`/`sudo`/`timeout` и присваивания `FOO=1`. */
export function unwrapPrefixes(args) {
  let index = 0;
  let guard = 0;
  while (index < args.length && guard < 100) {
    guard += 1;
    const word = args[index];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word)) {
      index += 1;
      continue;
    }
    const name = programName(word);
    if (!PREFIX_PROGRAMS.has(name)) break;
    index += 1;
    const withValue = PREFIX_VALUE_OPTIONS[name] || new Set();
    while (index < args.length) {
      const arg = args[index];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(arg)) {
        index += 1;
        continue;
      }
      if (arg.startsWith('-') && arg !== '-') {
        const key = arg.split('=')[0];
        index += withValue.has(key) && !arg.includes('=') ? 2 : 1;
        continue;
      }
      break;
    }
    if (name === 'timeout' && index < args.length && /^\d/u.test(args[index])) index += 1;
  }
  return args.slice(index);
}
const LITERAL_RE = /'((?:\\.|[^'\\])*)'|"((?:\\.|[^"\\])*)"/gu;
/** Склеить соседние литералы через `+`/`.`/пробел (в скобках) — T1. */
function foldStringLiterals(text, allowSpace) {
  let value = String(text || '');
  let changed = true;
  let guard = 0;
  while (changed && guard < 20) {
    guard += 1;
    changed = false;
    const matches = [];
    LITERAL_RE.lastIndex = 0;
    let match = LITERAL_RE.exec(value);
    while (match) {
      const body = match[1] !== undefined ? match[1] : match[2];
      matches.push({ start: match.index, end: LITERAL_RE.lastIndex, body });
      match = LITERAL_RE.exec(value);
    }
    for (let index = 0; index + 1 < matches.length; index += 1) {
      const left = matches[index], right = matches[index + 1], between = value.slice(left.end, right.start);
      if (between.includes('\n')) continue;
      const allowed = allowSpace ? /^[\s+.()\[\]]*$/u.test(between) : /^[\s+.]*$/u.test(between);
      if (!allowed) continue;
      /* Без пробельной склейки нужен явный оператор `+`/`.`: иначе это два аргумента. */
      if (!allowSpace && !/[+.]/u.test(between)) continue;
      const combined = left.body.replace(/\\(.)/gu, '$1') + right.body.replace(/\\(.)/gu, '$1'), quoted = "'" + combined.replace(/\\/gu, '\\\\').replace(/'/gu, "\\'") + "'";
      value = value.slice(0, left.start) + quoted + value.slice(right.end);
      changed = true;
      break;
    }
  }
  return value;
}
/** Развернуть `p = 'литерал'` в последующих вхождениях (T1). */
function expandLiteralVariables(text) {
  let value = String(text || '');
  const assignment = /\b([A-Za-z_$][\w$]*)\s*=\s*('(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*")/gu, found = [];
  let match = assignment.exec(value);
  while (match) {
    found.push({ name: match[1], literal: match[2], end: assignment.lastIndex });
    match = assignment.exec(value);
  }
  for (const item of found) {
    const head = value.slice(0, item.end), tail = value.slice(item.end).replace(new RegExp('\\b' + item.name.replace(/[$]/gu, '\\$&') + '\\b', 'gu'), item.literal);
    value = head + tail;
  }
  return value;
}
/** Нормализация строк для поиска продукт-пути: склейка и переменные (T1). */
export function normalizePathText(text, { space = true } = {}) {
  let value = foldStringLiterals(text, space);
  value = expandLiteralVariables(value);
  return foldStringLiterals(value, space);
}
/** Есть склейка со строковым литералом, которую нельзя доказать (T1). */
export function hasUnresolvedConcatenation(text) {
  const value = String(text || '');
  LITERAL_RE.lastIndex = 0;
  let match = LITERAL_RE.exec(value);
  while (match) {
    const before = value.slice(0, match.index).replace(/\s+$/u, ''), after = value.slice(LITERAL_RE.lastIndex).replace(/^\s+/u, '');
    if (before.endsWith('+') || before.endsWith('.')) {
      const left = before.slice(0, -1).replace(/\s+$/u, '');
      if (!(left.endsWith("'") || left.endsWith('"') || left.endsWith(')') || left.endsWith(']'))) return true;
    }
    if (after.startsWith('+') || after.startsWith('.')) {
      const right = after.slice(1).replace(/^\s+/u, '');
      if (!(right.startsWith("'") || right.startsWith('"') || right.startsWith('(') || right.startsWith('['))) return true;
    }
    match = LITERAL_RE.exec(value);
  }
  return false;
}
/**
 * 0470-R1: префиксы с переносом cwd (`env -C dir`, `env --chdir=dir`) и
 * присваивания; возвращает команду после префиксов и эффективный cwd.
 */
export function prefixCwdOf(args, cwd) {
  let index = 0;
  let current = cwd;
  let unknown = false;
  while (index < args.length) {
    const word = args[index];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(word)) {
      index += 1;
      continue;
    }
    const name = programName(word);
    if (!PREFIX_PROGRAMS.has(name)) break;
    index += 1;
    const withValue = PREFIX_VALUE_OPTIONS[name] || new Set();
    while (index < args.length) {
      const arg = args[index];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(arg)) {
        index += 1;
        continue;
      }
      if (name === 'env' && (arg === '-C' || arg === '--chdir' || arg.startsWith('--chdir='))) {
        const target = arg.includes('=') ? arg.slice(arg.indexOf('=') + 1) : args[index + 1];
        index += arg.includes('=') ? 1 : 2;
        if (target === undefined || isDynamic(target)) unknown = true;
        else current = resolveTarget(target, current) || current;
        continue;
      }
      if (arg.startsWith('-') && arg !== '-') {
        index += withValue.has(arg.split('=')[0]) && !arg.includes('=') ? 2 : 1;
        continue;
      }
      break;
    }
    if (name === 'timeout' && index < args.length && /^\d/u.test(args[index])) index += 1;
  }
  return { args: args.slice(index), cwd: current, cwdUnknown: unknown };
}

/** Пути-кандидаты внутри одного аргумента: токен и подстроки в коде/шаблоне. */
function productCandidates(text, options = {}) {
  const value = normalizePathText(String(text || ''), { space: options.space !== false }).replace(/\\/gu, '/'), candidates = [];
  if (path.isAbsolute(value)) candidates.push(value);
  if (/^(?:\.{1,2}\/)?(?:lib|test|tools|vendor)(?:\/|$)/u.test(value)) candidates.push(value);
  if (PRODUCT_FILES.has(value)) candidates.push(value);
  const embedded = /(?:^|[\s'"`=<>|;&(){}\[\],:])((?:\.{1,2}\/)?(?:lib|test|tools|vendor)(?:\/[^\s'"`<>|;&(){}\[\],:]+)?)/gu;
  let match = embedded.exec(value);
  while (match) {
    candidates.push(match[1]);
    match = embedded.exec(value);
  }
  const absolute = /(?:^|[\s'"`=<>|;&(){}\[\],:])((?:[A-Za-z]:)?\/[^\s'"`<>|;&(){}\[\],:]+)/gu;
  match = absolute.exec(value);
  while (match) {
    candidates.push(match[1]);
    match = absolute.exec(value);
  }
  const file = /(?:^|[\s'"=<>|;&(){}\[\],:])(package\.json|pnpm-lock\.yaml)(?=$|[\s'"<>|;&(){}\[\],:])/u.exec(value);
  if (file) candidates.push(file[1]);
  return candidates;
}
/** Продуктовые пути среди аргументов неизвестной программы (§5.3). */
export function productPathArguments(args, { cwd, root, isProductPath, space } = {}) {
  const found = [];
  for (const arg of args.slice(1)) {
    for (const candidate of productCandidates(arg, { space })) {
      const absolute = resolveTarget(candidate, cwd);
      if (!absolute) continue;
      const relative = relativeOf(root, absolute);
      if (relative === null || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) continue;
      const display = relative.split(path.sep).join('/');
      if (isProductPath(display) || PRODUCT_DIRS.has(display.split('/')[0]) || PRODUCT_FILES.has(display)) found.push(display);
    }
  }
  return found;
}
/** 0468: новый `{cwd, previousCwd, cwdUnknown}` после `cd` (путь — по значению). */
export function cdStateOf(argsAfterCd, state = {}) {
  const cwd = String(state.cwd || ''), previousCwd = String(state.previousCwd || cwd), words = argsAfterCd.filter((arg) => arg === '-' || !(arg.startsWith('-') || /^\/[A-Za-z]$/u.test(arg))), target = words[0] || '';
  if (!target || target === '~' || target.startsWith('~/')) {
    const home = target.length > 2 ? path.resolve(os.homedir(), target.slice(2)) : os.homedir();
    return { cwd: home, previousCwd: cwd, cwdUnknown: false };
  }
  if (target === '-') return { cwd: previousCwd || cwd, previousCwd: cwd, cwdUnknown: false };
  if (isDynamic(target)) return { cwd, previousCwd, cwdUnknown: true };
  const absolute = resolveTarget(target, cwd);
  if (!absolute) return { cwd, previousCwd, cwdUnknown: true };
  return { cwd: absolute, previousCwd: cwd, cwdUnknown: false };
}
/** Прогоны тестов (npm/pnpm/yarn/bun test): harness-каталог доверен. */
const HARNESS_RUNNERS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
/** 0468: `npm/pnpm/yarn/bun test` — доверенный прогон; иное — null, явный продукт — deny. */
export function runnerRun(args, { cwd, root, isProductPath, fragment } = {}) {
  const name = programName(args[0]);
  if (!HARNESS_RUNNERS.has(name)) return null;
  let index = 1;
  while (index < args.length && args[index].startsWith('-')) index += 1;
  let script = args[index] || '';
  if (script === 'run') {
    index += 1;
    script = args[index] || '';
  }
  if (script !== 'test') return null;
  /* Явная запись в продукт ловится разбором самой команды (редирект/сегмент),
     а не списком аргументов npm: `npm test <путь>` — фильтр, не запись. */
  return { operations: [], unparsed: [], programs: [name], references: args.slice(1) };
}
/** Продуктовый путь в тексте heredoc неизвестной программы (R2/R5). */
export function productPathsInText(text, options = {}) {
  return productPathArguments(['text', String(text || '')], options);
}
/** Имя программы из сырой строки (для heredoc-заголовка). */
export function commandProgramOf(text) {
  const parts = String(text || '').trim().split(/\s+/u), unwrapped = unwrapPrefixes(parts);
  return unwrapped.length > 0 ? programName(unwrapped[0]) : '';
}
