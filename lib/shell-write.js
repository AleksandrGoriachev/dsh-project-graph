/**
 * 0466: разбор команды оболочки на операции записи — чистый модуль.
 *
 * Вход — команда и рабочий каталог; выход — операции записи с целевыми путями
 * и отдельный список «не разобрано». Покрыты: Set-Content/Add-Content/Out-File/
 * Tee-Object, редиректы > и >>, node -e, node <скрипт>, node - <<EOF, heredoc
 * оболочки, pwsh -File/-Command, копирование и распаковка, sed -i, perl -pi,
 * tee, dd of=, install, git checkout/restore/apply/stash/switch/checkout-index
 * (с базой -C/--work-tree), [IO.File]::WriteAllText, touch/mkdir/chmod.
 * Неизвестная программа с продуктовым путём в аргументах/heredoc — «не
 * разобрано» (§5.3); правило и JS-детекторы — в lib/shell-write-rules.js.
 *
 * Модуль ничего не исполняет и не пишет: fs — только чтение скриптов и патчей.
 * Классификация и решение — здесь; продуктовые шаблоны и allowedPaths
 * передаются вызывающим (источник правил — lib/structure-policy.js).
 */
import fs from 'node:fs';
import path from 'node:path';
/* 0474: токенизация, редиректы и слив потоков — отдельный модуль (лимит 1000). */
import { inlineProcessSpawn, itemsOf, nullRedirect, tokenizeShell } from './shell-write-redirects.js';
import {
  analyzeJavaScript, cdStateOf, cleanPath, COMMIT_WRAPPER, COMMAND_POSITION, commandProgramOf, ENGINE_DIRS,
  findDeletion, firstPath, fragmentOf, gitOperations, hasUnresolvedConcatenation, isDynamic, isWithin,
  normalizePathText, prefixCwdOf, productPathArguments, productPathsInText, programName, PRODUCT_DIRS, readTextFile,
  resolveTarget, runnerRun, SAFE_PROGRAMS, sensitiveCwdAllowed, sensitiveCwdOf, sensitiveCwdReason,
  splitArguments, unwrapPrefixes,
} from './shell-write-rules.js';
/** Оболочки, команду которых можно разобрать вложенно по `-c`. */
const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'ash', 'fish']), POWERSHELLS = new Set(['pwsh', 'powershell']), MAX_DEPTH = 3;
/** Командлеты записи Windows/PowerShell. */
const WINDOWS_WRITE = new Set(['set-content', 'add-content', 'out-file', 'tee-object', 'copy-item', 'move-item', 'expand-archive']);
/** Команды записи POSIX (кроме node/оболочек/git). */
const POSIX_WRITE = new Set(['cp', 'mv', 'rsync', 'install', 'tee', 'dd', 'sed', 'perl', 'touch', 'mkdir', 'chmod', 'tar', 'robocopy', 'rm', 'unlink', 'truncate']);
/** Программы, которые разбираются отдельно: неизвестными не считаются. */
const HANDLED = new Set(['node', 'nodejs', 'git', 'cmd', 'xargs', ...SHELLS, ...POWERSHELLS, ...WINDOWS_WRITE, ...POSIX_WRITE]);
/** 0474: читающие приёмники xargs; остальные (rm/sh/cp) остаются запретом. */
const XARGS_READ = new Set(['cat', 'grep', 'egrep', 'fgrep', 'head', 'tail', 'wc', 'sort', 'uniq', 'nl']);
const XARGS_VALUE = new Set(['-I', '-n', '-L', '-P', '-s', '-d', '-E', '-a', '--arg-file', '--max-args',
  '--max-lines', '--max-procs', '--delimiter', '--eof', '--replace', '--max-chars']);

/** 0474: `xargs` с читающей программой — чтение; с rm/sh/cp — не разобрано. */
function xargsRead(args, ctx) {
  let index = 1;
  while (index < args.length && args[index].startsWith('-') && args[index] !== '-') {
    const arg = args[index];
    if (arg === '--') { index += 1; break; }
    index += XARGS_VALUE.has(arg) ? 2 : 1;
  }
  const receiver = args[index];
  if (!receiver || !XARGS_READ.has(programName(receiver))) return null;
  if (productPathArguments(args, { cwd: ctx.cwd, root: ctx.root, isProductPath: ctx.isProductPath }).length > 0) return null;
  return { operations: [], unparsed: [], programs: ['xargs'], references: args.slice(1) };
}

/** Программы, для которых разбор считается полным (иначе продуктовый путь — deny). */
const KNOWN_PROGRAMS = new Set([...SAFE_PROGRAMS, ...HANDLED]);
/** `path.relative` без исключения: ошибка резолва — не путь. */
function relativeOrNull(root, target) {
  try {
    return path.relative(path.resolve(root), path.resolve(target));
  } catch {
    return null;
  }
}
/** Сегмент вызывает штатную обёртку коммита в позиции программы (R1). */
function isWrapperSegment(segment) {
  for (let index = 0; index < segment.argv.length; index += 1) {
    const token = segment.argv[index];
    if (!COMMIT_WRAPPER.test(token.value)) continue;
    if (index === 0) return true;
    if (token.quoted) continue;
    if (COMMAND_POSITION.has(programName(segment.argv[index - 1].value))) return true;
  }
  return false;
}
/** Inline-код sed/perl вне -i: `sed -n 'w file'`, `perl -e 'open(F,">file")'`. */
function inlineInterpreterWrite(name, args, ctx, fragment) {
  const scripts = [];
  let firstPositional = null;
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-e' || arg === '--expression') {
      if (args[index + 1] !== undefined) scripts.push(args[index + 1]);
      index += 1;
      continue;
    }
    if (arg.startsWith('--expression=')) {
      scripts.push(arg.slice('--expression='.length));
      continue;
    }
    if (name === 'perl' && arg.startsWith('-e') && !arg.startsWith('--')) {
      scripts.push(arg.slice(2));
      continue;
    }
    if (arg === '-f' || arg === '--file') {
      index += 1;
      continue;
    }
    if (arg.startsWith('-')) continue;
    if (firstPositional === null) firstPositional = arg;
  }
  if (name === 'sed' && scripts.length === 0 && firstPositional !== null) scripts.push(firstPositional);
  for (const code of scripts) {
    const normalized = normalizePathText(code, { space: true });
    if (hasUnresolvedConcatenation(code)) {
      return { operations: [], unparsed: [{ fragment, reason: name + ': неразобранная склейка строк в inline-коде — запись не доказана' }] };
    }
    const writes = name === 'sed' ? /(?:^|[;/\s{}])w\s+\S/u.test(normalized) : /(?:>|\bopen\s*\()/u.test(normalized);
    if (!writes) continue;
    const product = productPathArguments([name, normalized], { cwd: ctx.cwd, root: ctx.root, isProductPath: ctx.isProductPath });
    if (product.length > 0) {
      return { operations: [], unparsed: [{ fragment, reason: name + ' пишет файл из inline-кода: ' + product[0]
        + ' — команда не разобрана' }] };
    }
  }
  return null;
}
/** Записать операцию или «не разобрано» по целевому пути команды. */
function pushTarget(operations, unparsed, ctx, fragment, command, raw, action) {
  if (!raw) return unparsed.push({ fragment, reason: command + ': целевой путь не назван' });
  if (isDynamic(raw)) return unparsed.push({ fragment, reason: command + ': подстановка в целевом пути' });
  if (ctx.cwdUnknown === true && !path.isAbsolute(cleanPath(raw))) {
    return unparsed.push({ fragment, reason: command + ': эффективный каталог неизвестен — путь не разрешён' });
  }
  const target = resolveTarget(raw, ctx.cwd);
  if (!target) return unparsed.push({ fragment, reason: command + ': путь не разобран' });
  operations.push({ command, target, fragment, action });
}
/** Команды записи PowerShell: опции пути и позиционный путь. */
function windowsOperations(name, args, ctx, fragment) {
  const operations = [], unparsed = [], push = (command, raw) => pushTarget(operations, unparsed, ctx, fragment, command, raw);
  const commonValues = new Set(['-encoding', '-delimiter', '-filter', '-include', '-exclude', '-stream', '-credential',
    '-erroraction', '-errorvariable', '-warningaction', '-warningvariable', '-informationaction', '-outvariable',
    '-outbuffer', '-pipelinevariable', '-inputobject', '-width', '-variable', '-path', '-literalpath', '-pspath', '-lp',
    '-filepath', '-destination', '-destinationpath']);
  const pathOptions = ['-path', '-literalpath', '-pspath', '-lp', '-filepath', '-destination', '-destinationpath'];
  if (name === 'set-content' || name === 'add-content' || name === 'out-file' || name === 'tee-object') {
    const { positionals, values } = splitArguments(args, commonValues);
    push(name, firstPath(values, positionals, pathOptions));
  } else if (name === 'copy-item' || name === 'move-item') {
    const { positionals, values } = splitArguments(args, commonValues);
    const destination = values.get('-destination') || values.get('-destinationpath')
      || (positionals.length >= 2 ? positionals[positionals.length - 1] : '');
    push(name, destination);
  } else if (name === 'expand-archive') {
    const { positionals, values } = splitArguments(args, commonValues);
    push(name, firstPath(values, positionals.slice(1), ['-destinationpath', '-destination']));
  }
  return { operations, unparsed };
}
/** Команды записи POSIX: cp/mv/install/tee/dd/sed/perl/tar/touch/mkdir/chmod/robocopy. */
function posixOperations(name, args, ctx, fragment) {
  const operations = [], unparsed = [], push = (command, raw, action) => pushTarget(operations, unparsed, ctx, fragment, command, raw, action);
  if (name === 'cp' || name === 'mv' || name === 'rsync') {
    const { positionals, values } = splitArguments(args, new Set(['-t', '--target-directory', '-s', '-S'])), targetDirectory = values.get('-t') || values.get('--target-directory');
    if (name === 'mv') {
      const sources = targetDirectory ? positionals : positionals.slice(0, -1);
      for (const item of sources) push(name, item, 'delete');
      if (targetDirectory) push(name, targetDirectory);
      else if (positionals.length >= 2) push(name, positionals[positionals.length - 1]);
    } else if (targetDirectory) push(name, targetDirectory);
    else if (positionals.length >= 2) push(name, positionals[positionals.length - 1]);
  } else if (name === 'rm' || name === 'unlink') {
    for (const item of args.slice(1)) if (item === '-' || !item.startsWith('-')) push(name, item);
  } else if (name === 'truncate') {
    const { positionals } = splitArguments(args, new Set(['-s', '--size', '-r', '--reference']));
    for (const item of positionals) push(name, item);
  } else if (name === 'install') {
    const flags = new Set(args.filter((item) => item.startsWith('-')));
    if (flags.has('-d')) {
      for (const item of args.filter((arg) => !arg.startsWith('-'))) push('install -d', item);
      return { operations, unparsed };
    }
    const { positionals, values } = splitArguments(args, new Set(['-m', '-o', '-g', '-t', '-s', '-S'])), targetDirectory = values.get('-t');
    if (targetDirectory) push(name, targetDirectory);
    else if (positionals.length >= 2) push(name, positionals[positionals.length - 1]);
  } else if (name === 'tee') {
    for (const item of splitArguments(args, new Set()).positionals) push(name, item);
  } else if (name === 'dd') {
    for (const arg of args.slice(1)) {
      const output = /^of=(.*)$/u.exec(arg);
      if (output) push(name, output[1]);
    }
  } else if (name === 'sed' || name === 'perl') {
    const inPlace = args.some((arg) => (name === 'sed'
    ? (arg === '--in-place' || arg.startsWith('--in-place=') || (arg.startsWith('-i') && !arg.startsWith('--')))
    : (arg === '--in-place' || arg.startsWith('--in-place=') || (arg.startsWith('-') && !arg.startsWith('--') && arg.includes('i')))));
    if (!inPlace) return { operations, unparsed };
    let expression = false;
    const rest = [];
    for (let index = 1; index < args.length; index += 1) {
      const arg = args[index];
      if (arg === '-e' || arg === '--expression') {
        expression = true;
        index += 1;
        continue;
      }
      if (arg.startsWith('--expression=') || (name === 'perl' && arg.startsWith('-e') && !arg.startsWith('--'))) {
        expression = true;
        continue;
      }
      if (arg === '-f' || arg === '--file') {
        expression = true;
        index += 1;
        continue;
      }
      if (arg.startsWith('-')) continue;
      rest.push(arg);
    }
    const files = expression || name === 'perl' ? rest : rest.slice(1);
    if (files.length === 0) unparsed.push({ fragment, reason: name + ' -i: файл не назван' });
    for (const item of files) push(name, item);
  } else if (name === 'touch' || name === 'mkdir') {
    for (const item of splitArguments(args, new Set(['-t', '-d', '-r', '-m', '-u'])).positionals) push(name, item);
  } else if (name === 'chmod') {
    const { positionals } = splitArguments(args, new Set(['--reference']));
    if (positionals.length === 1) unparsed.push({ fragment, reason: 'chmod: цель не названа' });
    for (const item of positionals.slice(1)) push(name, item);
  } else if (name === 'tar') {
    const flags = args.filter((item) => item.startsWith('-')), extract = flags.some((item) => item === '--extract' || item === '--get' || /^-[A-Za-z]*x/u.test(item)), create = flags.some((item) => item === '--create' || /^-[A-Za-z]*c/u.test(item)), { positionals, values } = splitArguments(args, new Set(['-f', '--file', '-c', '--directory'])), directory = values.get('-c') || values.get('-C') || values.get('--directory');
    if (extract) push('tar -x', directory || '.');
    else if (create) push('tar -c', values.get('-f') || values.get('--file') || positionals[0]);
  } else if (name === 'robocopy') {
    const positionals = args.slice(1).filter((item) => !/^\/[A-Za-z]{1,3}(?::.*)?$/u.test(item));
    if (positionals.length >= 2) push(name, positionals[1]);
    else unparsed.push({ fragment, reason: 'robocopy: каталог назначения не назван' });
  }
  return { operations, unparsed };
}
/** Командные подстановки `$(…)` и обратные кавычки — они исполняются. */
function substitutionsOf(text) {
  const found = [];
  let quote = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (quote === "'") {
      if (char === "'") quote = '';
      continue;
    }
    if (quote === '"') {
      if (char === '\\') {
        index += 1;
        continue;
      }
      if (char === '"') {
        quote = '';
        continue;
      }
    } else if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === '$' && text[index + 1] === '(') {
      let depth = 0;
      let cursor = index + 1;
      for (; cursor < text.length; cursor += 1) {
        if (text[cursor] === '(') depth += 1;
        else if (text[cursor] === ')') {
          depth -= 1;
          if (depth === 0) break;
        }
      }
      found.push(text.slice(index + 2, cursor));
      index = cursor;
      continue;
    }
    if (char === '`') {
      let cursor = index + 1;
      let inner = '';
      while (cursor < text.length && text[cursor] !== '`') {
        if (text[cursor] === '\\') {
          inner += text[cursor + 1] || '';
          cursor += 2;
          continue;
        }
        inner += text[cursor];
        cursor += 1;
      }
      found.push(inner);
      index = cursor;
    }
  }
  return found;
}
/* ---- heredoc: тело команды — код или данные ---------------------- */

/** Найти `<<DELIM` вне кавычек: `{index,length,delimiter}` или null. */
function findHeredoc(line) {
  let quote = '';
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index];
    if (quote) {
      if (char === '\\') index += 1;
      else if (char === quote) quote = '';
      continue;
    }
    if (char === "'" || char === '"') {
      quote = char;
      continue;
    }
    if (char === '<' && line[index + 1] === '<' && line[index + 2] !== '<') {
      let cursor = index + 2;
      if (line[cursor] === '-') cursor += 1;
      while (cursor < line.length && /\s/u.test(line[cursor])) cursor += 1;
      let delimiter = '', delimiterQuote = '';
      if (line[cursor] === "'" || line[cursor] === '"') {
        delimiterQuote = line[cursor];
        cursor += 1;
        while (cursor < line.length && line[cursor] !== delimiterQuote) delimiter += line[cursor++];
        if (line[cursor] === delimiterQuote) cursor += 1;
      } else {
        while (cursor < line.length && /[A-Za-z0-9_.-]/u.test(line[cursor])) delimiter += line[cursor++];
      }
      if (delimiter) return { index, length: cursor - index, delimiter };
    }
  }
  return null;
}

/** Вынести heredoc-тела из текста: `{main, blocks}` (блоки — с программой). */
function extractHeredocs(command) {
  const lines = String(command).split(/\r?\n/u), main = [], blocks = [];
  for (let index = 0; index < lines.length; index += 1) {
    const found = findHeredoc(lines[index]);
    if (!found) {
      main.push(lines[index]);
      continue;
    }
    const body = [];
    let cursor = index + 1;
    while (cursor < lines.length && lines[cursor].trim() !== found.delimiter) body.push(lines[cursor++]);
    const opener = lines[index].slice(0, found.index) + lines[index].slice(found.index + found.length);
    main.push(opener);
    blocks.push({ opener, body: body.join('\n'), program: commandProgramOf(opener), used: false });
    index = cursor;
  }
  return { main: main.join('\n'), blocks };
}

/** Взять первое неиспользованное heredoc-тело для stdin программы. */
function takeHeredoc(ctx) {
  const blocks = Array.isArray(ctx.heredocs) ? ctx.heredocs : [], block = blocks.find((item) => item.used !== true);
  if (block) block.used = true;
  return block || null;
}

/* ---- разбор отдельных программ ----------------------------------- */

/** `node -e`, `node <скрипт>`, `node -` (stdin): запись видна по коду. */
function nodeSegment(args, ctx, fragment) {
  const option = args[1] || '';
  const evalInline = option.startsWith('--eval=') ? option.slice('--eval='.length)
    : (option.startsWith('--print=') ? option.slice('--print='.length) : '');
  if (evalInline || option === '-e' || option === '--eval' || option === '-p' || option === '--print') {
    const code = evalInline || args[2] || '';
    if (!code) return { operations: [], unparsed: [] };
    /* 0480: child_process/eval/Function (и динамика в чувствительном cwd) — deny. */
    const sensitive = sensitiveCwdOf(ctx.cwd, ctx.root);
    if (inlineProcessSpawn(code, sensitive)) {
      return { operations: [], unparsed: [{ fragment,
        hint: cleanPath(path.relative(ctx.root, ctx.cwd)),
        reason: sensitive
          ? 'node -e в чувствительном cwd порождает процессы/вычисляет код; запись не доказана'
          : 'node -e порождает процессы/вычисляет код вне белого списка; запись не доказана' }],
      programs: ['node'], references: [] };
    }
    return analyzeJavaScript(code, { cwd: ctx.cwd, root: ctx.root, isProductPath: ctx.isProductPath,
      trusted: false, fragment, scriptArgs: args.slice(evalInline ? 2 : 3), argvBase: 1 });
  }
  if (args.slice(1).includes('--test') || args.slice(1).includes('--test-only')) {
    return { operations: [], unparsed: [], programs: [], references: args.slice(1) };
  }
  const scriptIndex = (() => {
    for (let index = 1; index < args.length; index += 1) {
      if (args[index] === '-') return index;
      if (!args[index].startsWith('-')) return index;
    }
    return -1;
  })();
  if (scriptIndex < 0) {
    const block = takeHeredoc(ctx);
    if (block) return analyzeJavaScript(block.body, { cwd: ctx.cwd, root: ctx.root, isProductPath: ctx.isProductPath, trusted: false, fragment: fragment + ' <<', scriptArgs: args.slice(1), argvBase: 2 });
    return { operations: [], unparsed: [] };
  }
  const script = args[scriptIndex], scriptArgs = args.slice(scriptIndex + 1);
  if (script === '-') {
    const block = takeHeredoc(ctx);
    if (!block) return { operations: [], unparsed: [{ fragment, reason: 'node читает скрипт со stdin: содержимое недоступно' }] };
    return analyzeJavaScript(block.body, { cwd: ctx.cwd, root: ctx.root, isProductPath: ctx.isProductPath, trusted: false, fragment: fragment + ' <<', scriptArgs, argvBase: 2 });
  }
  return analyzeScriptFile(script, 'node', { ...ctx, scriptArgs }, 'node ' + script);
}

/** `pwsh -File <скрипт>`, `pwsh -Command '<команда>'`, `pwsh <скрипт>`. */
function powershellSegment(args, ctx, fragment) {
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-File' || arg === '-f') {
      const script = args[index + 1] || '';
      if (!script) return { operations: [], unparsed: [{ fragment, reason: 'pwsh -File без скрипта' }] };
      return analyzeScriptFile(script, 'shell', ctx, 'pwsh -File ' + script);
    }
    if (arg === '-Command' || arg === '-c') return parseShellText(args.slice(index + 1).join(' '), { ...ctx, depth: ctx.depth + 1, fragment });
    if (arg === '-EncodedCommand' || arg === '-e' || arg === '-ec') {
      return { operations: [], unparsed: [{ fragment, reason: 'pwsh -EncodedCommand: команда не разобрана' }] };
    }
    if (!arg.startsWith('-')) return analyzeScriptFile(arg, 'shell', ctx, 'pwsh ' + arg);
  }
  return { operations: [], unparsed: [] };
}

/** `bash -c '<команда>'`, `sh <скрипт>`, `sh <<EOF` (stdin). */
function shellSegment(args, ctx, fragment) {
  for (let index = 1; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '-c' || arg === '--command' || /^-[A-Za-z]*c[A-Za-z]*$/u.test(arg)) {
      return parseShellText(args.slice(index + 1).join(' '), { ...ctx, depth: ctx.depth + 1, fragment });
    }
    if (arg.startsWith('-')) continue;
    return analyzeScriptFile(arg, 'shell', ctx, args[0] + ' ' + arg);
  }
  const block = takeHeredoc(ctx);
  if (block) return parseShellText(block.body, { ...ctx, depth: ctx.depth + 1, fragment: fragment + ' <<' });
  return { operations: [], unparsed: [] };
}

/** Чтение скрипта и разбор его текста теми же правилами. */
function analyzeScriptFile(scriptPath, kind, ctx, fragment) {
  if (ctx.cwdUnknown === true && !path.isAbsolute(cleanPath(scriptPath))) {
    return { operations: [], unparsed: [{ fragment, reason: 'эффективный каталог неизвестен: скрипт не разрешён' }] };
  }
  const absolute = resolveTarget(scriptPath, ctx.cwd);
  if (!absolute) return { operations: [], unparsed: [{ fragment, reason: 'путь скрипта не разобран' }] };
  if (!ctx.engine && isEngineScript(absolute, ctx)) return { operations: [], unparsed: [], engine: true };
  const harnessPath = isWithin(path.join(ctx.root, 'test'), absolute) || isWithin(path.join(ctx.root, 'tools'), absolute), raw = readTextFile(absolute);
  if (raw === null) {
    /* 0468: доверенный harness-каталог — allow и для отсутствующего файла (`node test/all.mjs`). */
    if (harnessPath) return { operations: [], unparsed: [], references: [scriptPath] };
    return { operations: [], unparsed: [{ fragment, reason: 'скрипт не читается: ' + cleanPath(scriptPath) }] };
  }
  /*
   * T2: `bash <файл>` может получить не-shell файл (ошибка вызова) или shell-
   * скрипт с комментариями. Комментарии не исполняются и не должны давать ни
   * отказа, ни цитаты комментария в причине — строки-комментарии вырезаются.
   */
  const text = kind === 'node' ? raw : raw.split(/\r?\n/u).filter((line) => {
    const trimmed = line.trim();
    return !(trimmed.startsWith('#') || trimmed.startsWith('//') || trimmed.startsWith('/*')
      || trimmed.startsWith('*') || trimmed.startsWith('*/'));
  }).join('\n');
  const trusted = isWithin(ctx.cwd, absolute);
  /* T3: harness-исключение для собственных прогонов — см. комментарий в analyzeJavaScript. */
  const harness = harnessPath;
  const parsed = kind === 'node'
    ? analyzeJavaScript(text, { cwd: ctx.cwd, root: ctx.root, isProductPath: ctx.isProductPath, trusted, harness,
      fragment, scriptArgs: ctx.scriptArgs || [], argvBase: 2 })
    : parseShellText(text, { ...ctx, depth: ctx.depth + 1, trusted, harness, fragment });
  /* Сам файл скрипта — чтение, а не запись: путь команды покрыт. */
  return { ...parsed, references: [scriptPath, ...(parsed.references || [])] };
}

/** Скрипт лежит в каталоге движка (docs/subagent-workflow, spec, .githooks). */
function isEngineScript(absolute, ctx) {
  for (const base of [ctx.root, ctx.cwd]) {
    for (const parts of ENGINE_DIRS) {
      try {
        if (isWithin(path.resolve(base, ...parts), absolute)) return true;
      } catch {
        /* каталога движка может не быть */
      }
    }
  }
  return false;
}

/** Вызов `[IO.File]::WriteAllText('lib/x','…')` и родственные методы (кавычки уважаются). */
function dotNetOperations(command, ctx) {
  const operations = [], unparsed = [];
  const pattern = /\[(?:System\.)?IO\.File\]::(WriteAllText|WriteAllLines|AppendAllText|AppendAllLines|Create|WriteAllBytes)\s*\(/giu;
  for (let match = pattern.exec(command); match; match = pattern.exec(command)) {
    let index = pattern.lastIndex;
    let depth = 1;
    let quote = '';
    while (index < command.length && depth > 0) {
      const char = command[index];
      if (quote) {
        if (char === '\\') index += 2;
        else {
          if (char === quote) quote = '';
          index += 1;
        }
        continue;
      }
      if (char === '"' || char === "'") {
        quote = char;
        index += 1;
        continue;
      }
      if (char === '(') depth += 1;
      else if (char === ')') depth -= 1;
      index += 1;
    }
    const call = command.slice(match.index, index);
    const args = call.slice(call.indexOf('(') + 1, call.lastIndexOf(')'));
    const first = /^\s*(['"])([^'"]*)\1/u.exec(args);
    if (!first) {
      unparsed.push({ fragment: fragmentOf([match[0]]), reason: 'динамический путь в ' + match[1] });
      continue;
    }
    if (isDynamic(first[2])) {
      unparsed.push({ fragment: fragmentOf([call]), reason: 'подстановка в пути ' + match[1] });
      continue;
    }
    if (ctx.cwdUnknown === true && !path.isAbsolute(cleanPath(first[2]))) {
      unparsed.push({ fragment: fragmentOf([call]), reason: 'эффективный каталог неизвестен: путь не разрешён' });
      continue;
    }
    operations.push({ command: match[1], target: resolveTarget(first[2], ctx.cwd), fragment: fragmentOf([call]) });
  }
  return { operations, unparsed };
}

/** Разбор одной простой команды: обёртка, префиксы, известные и неизвестные. */
function segmentOperations(segment, ctx) {
  const operations = [], unparsed = [];
  const original = segment.argv.map((token) => token.value);
  const fragment = fragmentOf(original);
  for (const redirect of segment.redirects) {
    if (redirect.unresolved) {
      unparsed.push({ fragment, reason: 'цель перенаправления не разобрана' });
      continue;
    }
    /* 0474: слив в &1/&2/&- и /dev/null|stdout|stderr — не запись в путь. */
    if (nullRedirect(redirect.target)) continue;
    if (isDynamic(redirect.target)) {
      if (ctx.trusted && ctx.harness) continue;
      unparsed.push({ fragment, reason: 'подстановка в цели перенаправления >' });
      continue;
    }
    if (ctx.cwdUnknown === true && !path.isAbsolute(cleanPath(redirect.target))) {
      unparsed.push({ fragment, reason: 'эффективный каталог неизвестен: цель перенаправления не разрешена' });
      continue;
    }
    const target = resolveTarget(redirect.target, ctx.cwd);
    if (!target) unparsed.push({ fragment, reason: 'цель перенаправления не разобрана' });
    else operations.push({ command: '>', target, fragment });
  }
  if (original.length === 0) return { operations, unparsed, programs: [], references: [] };
  if (isWrapperSegment(segment)) return { operations, unparsed, wrapper: true, programs: [programName(original[0])], references: [] };
  const prefixed = prefixCwdOf(original, ctx.cwd);
  const args = prefixed.args;
  if (args.length === 0) return { operations, unparsed, programs: [], references: [] };
  if (prefixed.cwd !== ctx.cwd || prefixed.cwdUnknown) {
    ctx = { ...ctx, cwd: prefixed.cwd, cwdUnknown: ctx.cwdUnknown || prefixed.cwdUnknown };
  }
  const name = programName(args[0]);
  const callFragment = fragmentOf(args);
  const references = (SHELLS.has(name) || POWERSHELLS.has(name) || name === 'cmd') ? [] : args.slice(1);
  const result = (parsed) => ({ ...parsed, programs: [...(parsed.programs || []), name],
    references: [...(parsed.references || []), ...references] });
  const run = (parsed) => result(merge(operations, unparsed, parsed));
  const runner = runnerRun(args, { cwd: ctx.cwd, root: ctx.root, isProductPath: ctx.isProductPath, fragment: callFragment });
  if (runner) return run(runner);
  if (name === 'node' || name === 'nodejs') return run(nodeSegment(args, ctx, callFragment));
  if (POWERSHELLS.has(name)) return run(powershellSegment(args, ctx, callFragment));
  if (SHELLS.has(name)) return run(shellSegment(args, ctx, callFragment));
  if (name === 'cmd') {
    const commandIndex = args.findIndex((item) => item === '/c' || item === '/C');
    return run(parseShellText(commandIndex >= 0 ? args.slice(commandIndex + 1).join(' ') : args.slice(1).join(' '),
      { ...ctx, depth: ctx.depth + 1, fragment: callFragment }));
  }
  if (name === 'git') return run(gitOperations(args, { cwd: ctx.cwd, cwdUnknown: ctx.cwdUnknown, fragment: callFragment }));
  if (name === 'find' && findDeletion(args)) {
    return { operations, unparsed: [...unparsed, { fragment: callFragment,
      reason: 'find удаляет файлы (-delete/-exec rm): команда не разобрана' }], programs: [name], references: [] };
  }
  if (name === 'xargs') {
    const read = xargsRead(args, ctx);
    if (read) return run(read);
    return { operations, unparsed: [...unparsed, { fragment: callFragment,
      reason: 'xargs: состав записи не доказан (приёмник не из читающего списка)' }], programs: [name], references: [] };
  }
  if (name === 'sed' || name === 'perl') {
    const inline = inlineInterpreterWrite(name, args, ctx, callFragment);
    if (inline) return run(inline);
  }
  if (WINDOWS_WRITE.has(name)) return run(windowsOperations(name, args, ctx, callFragment));
  if (POSIX_WRITE.has(name)) return run(posixOperations(name, args, ctx, callFragment));
  if (SAFE_PROGRAMS.has(name)) return { operations, unparsed, programs: [name], references };
  if (args.slice(1).some((argument) => hasUnresolvedConcatenation(argument))) {
    unparsed.push({ fragment: callFragment, reason: 'неизвестная программа ' + name
      + ': неразобранная склейка строк — запись не доказана' });
    return { operations, unparsed, programs: [name], references: [] };
  }
  const product = productPathArguments(args, { cwd: ctx.cwd, root: ctx.root, isProductPath: ctx.isProductPath });
  if (product.length > 0) {
    unparsed.push({ fragment: callFragment, reason: 'неизвестная программа ' + name + ' с продуктовым путём '
      + product[0] + ': команда не разобрана' });
  }
  return { operations, unparsed, programs: [name], references: [] };
}

/** Слить части разбора одной команды. */
function merge(operations, unparsed, extra) {
  return { operations: [...operations, ...(extra.operations || [])], unparsed: [...unparsed, ...(extra.unparsed || [])],
    wrapper: extra.wrapper === true, programs: extra.programs || [], references: extra.references || [] };
}

/**
 * Разбор текста команды/скрипта: heredoc → токены → простые команды.
 * Вложенность ограничена; глубокая конструкция — «не разобрано».
 */
function parseShellText(command, ctx) {
  const operations = [], unparsed = [], programs = [], references = [];
  const mergePart = (part) => {
    operations.push(...(part.operations || []));
    unparsed.push(...(part.unparsed || []));
    programs.push(...(part.programs || []));
    references.push(...(part.references || []));
  };
  if (!command || !String(command).trim()) return { operations, unparsed, wrapper: false, programs, references };
  if (ctx.depth > MAX_DEPTH) {
    unparsed.push({ fragment: fragmentOf([command]), reason: 'слишком глубокая вложенность оболочки' });
    return { operations, unparsed, wrapper: false, programs, references };
  }
  const { main, blocks } = extractHeredocs(String(command));
  const local = { ...ctx, heredocs: blocks };
  const dotNet = dotNetOperations(main, local);
  operations.push(...dotNet.operations);
  unparsed.push(...dotNet.unparsed);
  const items = itemsOf(tokenizeShell(main));
  let wrapper = false;
  let cwd = local.cwd;
  let previousCwd = local.previousCwd || local.cwd;
  let cwdUnknown = local.cwdUnknown === true;
  const frames = [];
  let pipeline = null;
  let beforeSegment = { cwd, previousCwd, cwdUnknown };
  for (const item of items) {
    if (item.type === 'op') {
      const op = item.value;
      if (op === '(') {
        frames.push({ cwd, previousCwd, cwdUnknown, pipeline });
        pipeline = null;
        continue;
      }
      if (op === ')') {
        const saved = frames.pop();
        if (saved) ({ cwd, previousCwd, cwdUnknown, pipeline } = saved);
        continue;
      }
      if (op === '|') {
        if (!pipeline) pipeline = { ...beforeSegment };
        continue;
      }
      if (pipeline) ({ cwd, previousCwd, cwdUnknown } = pipeline);
      pipeline = null;
      continue;
    }
    const segmentCtx = { ...local, cwd, previousCwd, cwdUnknown };
    const values = item.argv.map((token) => token.value);
    beforeSegment = { cwd, previousCwd, cwdUnknown };
    if (programName(values[0] || '') === 'cd') {
      const state = cdStateOf(values.slice(1), { cwd, previousCwd });
      const target = values.slice(1).find((value) => value === '-' || !value.startsWith('-')) || '';
      cwd = state.cwd;
      previousCwd = state.previousCwd;
      cwdUnknown = state.cwdUnknown || (cwdUnknown && !path.isAbsolute(cleanPath(target)));
      programs.push('cd');
      references.push(...values.slice(1));
      continue;
    }
    const parsed = segmentOperations(item, segmentCtx);
    operations.push(...parsed.operations);
    unparsed.push(...parsed.unparsed);
    programs.push(...(parsed.programs || []));
    references.push(...(parsed.references || []));
    if (parsed.wrapper === true) wrapper = true;
    /*
     * 0470: в cwd продукта/структуры неизвестный писатель не моделируется — deny.
     * Осознанные ложные отказы: `cd lib && npm test` (npm вне белого списка),
     * `env -C lib <не-read>` (env-обёртка сама вне списка); чтение cat/grep/ls
     * в продукте остаётся allow.
     */
    if (sensitiveCwdOf(cwd, ctx.root) && parsed.wrapper !== true
      && parsed.operations.length === 0 && parsed.unparsed.length === 0) {
      const top = programName(values[0] || '');
      if (!sensitiveCwdAllowed(top)) {
        unparsed.push({ fragment: fragmentOf(values), reason: sensitiveCwdReason(top, cwd, ctx.root) });
      }
    }
  }
  /* Подстановки исполняются и вне heredoc: `$(…)` и обратные кавычки — рекурсивно. */
  for (const inner of substitutionsOf(main)) {
    mergePart(parseShellText(inner, { ...local, depth: ctx.depth + 1, fragment: '$(…)' }));
  }
  for (const block of blocks) {
    for (const inner of substitutionsOf(block.body)) {
      mergePart(parseShellText(inner, { ...local, depth: ctx.depth + 1, fragment: '$(…)' }));
    }
    if (block.used) continue;
    const program = block.program;
    programs.push(program);
    if (HANDLED.has(program) || SAFE_PROGRAMS.has(program)) continue;
    const product = productPathsInText(block.body, { cwd: local.cwd, root: local.root, isProductPath: local.isProductPath });
    if (product.length > 0) {
      unparsed.push({ fragment: fragmentOf(block.opener.split(/\s+/u)), reason: 'неизвестная программа ' + program
        + ' с продуктовым путём ' + product[0] + ' в heredoc: команда не разобрана' });
    }
  }
  return { operations, unparsed, wrapper, programs: [...new Set(programs.filter(Boolean))], references };
}

/**
 * Разбор команды оболочки.
 *
 * @param command - строка команды.
 * @param options.cwd - рабочий каталог; @param options.root - корень проекта.
 * @param options.isProductPath - проверка продуктового пути (для неизвестных).
 * @returns `{operations, unparsed, wrapper}`.
 */
export function parseShellWrites(command, options = {}) {
  const cwd = path.resolve(String(options.cwd || process.cwd()));
  const root = path.resolve(String(options.root || cwd));
  const isProductPath = typeof options.isProductPath === 'function'
    ? options.isProductPath
    : (relative) => PRODUCT_DIRS.has(String(relative).split('/')[0]);
  const parsed = parseShellText(String(command || ''), { cwd, root, depth: 0, trusted: false, fragment: '', isProductPath });
  return { operations: parsed.operations.filter((operation) => operation.target), unparsed: parsed.unparsed,
    wrapper: parsed.wrapper === true, programs: parsed.programs || [], references: parsed.references || [] };
}

/* ---- классификация пути и решение -------------------------------- */

function productReason(fragment, display, tasks, action) {
  const active = tasks.length > 0 ? tasks.map((task) => task.id).join(', ') : 'нет активных заданий';
  return 'product: команда «' + fragment + '» ' + (action === 'delete' ? 'удаляет/переносит из ' : 'пишет в ')
    + display + ' (класс product): путь вне allowedPaths'
    + ' активного задания (' + active + '); продуктовый код пишет исполнитель только внутри задания —'
    + ' добавьте путь в allowedPaths в docs/tasks/<id>/task.md и повторите.';
}

function structureReason(fragment, display, action) {
  return 'structure: команда «' + fragment + '» ' + (action === 'delete' ? 'удаляет/переносит из ' : 'пишет в ')
    + display + ' (класс structure): structure/**'
    + ' принадлежит владельцу и allowedPaths его не разрешает; правку структуры выполняет владелец.';
}

function taskArtifactReason(fragment, display, activeId, frozenContract) {
  return 'task-artifact: команда «' + fragment + '» пишет в ' + display + ' (класс task-artifact):'
    + ' артефакты задания пишет движок; запись разрешена только в каталог активного задания'
    + (activeId ? ' (' + activeId + ')' : ' (активных заданий нет)') + '.'
    + (frozenContract ? ' Контракт принятого задания заморожен — правку оформляйте новым заданием.' : '');
}

function unparsedReason(fragment, display, pathClass) {
  const target = display
    ? '; целевой путь по подсказке ' + display + ' (класс ' + pathClass + ')'
    : '; целевой путь не установлен (класс unknown)';
  return 'не разобрано: фрагмент «' + fragment + '» — разбор не доказал отсутствие записи' + target
    + '; перепишите команду без подстановок, с явным путём и без внешних оболочек.';
}

/** 0474: финализация принятого задания и выдача нового контракта. */
const FINALIZATION_FILES = new Set(['acceptance.json', 'gates.jsonl', 'gates.jsonl.tip', 'verify.executor.json']);
const DRAFT_FILES = new Set(['task.md', 'criteria.json', 'criteria.lock']);

/** Классификация относительного пути: product/structure/task-artifact/allowed/outside/free. */
function classifyPath(relative, { activeTasks, isProductPath, matchesGlob, root }) {
  const display = String(relative || '').replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
  if (!display || display === '.') return { pathClass: 'product', task: null, display: '.' };
  if (display === 'structure' || display.startsWith('structure/')) return { pathClass: 'structure', task: null, display };
  const taskMatch = /^docs\/tasks\/([^/]+)(?:\/|$)/u.exec(display);
  if (taskMatch) {
    const taskId = taskMatch[1];
    const active = activeTasks.find((task) => String(task.id) === taskId);
    if (active) return { pathClass: 'task-artifact', task: String(active.id), display, allow: true };
    /*
     * 0474: закрытый/принятый каталог не активен, но координатору нужно
     * финализировать квитанции; выдача нового контракта — единственный другой
     * разрешённый случай. Остальные файлы и чужие каталоги — прежний deny.
     */
    const taskDir = root ? path.join(root, 'docs', 'tasks', taskId) : '';
    const rest = display.slice(('docs/tasks/' + taskId).length).replace(/^\//u, '');
    const accepted = Boolean(taskDir) && fs.existsSync(path.join(taskDir, 'acceptance.json'));
    const closed = Boolean(taskDir) && fs.existsSync(path.join(taskDir, 'closure.json'));
    if (accepted && FINALIZATION_FILES.has(rest)) {
      return { pathClass: 'task-artifact', task: taskId, display, allow: true, finalization: true };
    }
    if (!accepted && !closed && DRAFT_FILES.has(rest)) {
      return { pathClass: 'task-artifact', task: taskId, display, allow: true, issuance: true };
    }
    if (!accepted && !closed && rest === '' && taskDir) {
      return { pathClass: 'task-artifact', task: taskId, display, allow: true, issuance: true };
    }
    return { pathClass: 'task-artifact', task: null, display,
      frozenContract: (accepted || closed) && DRAFT_FILES.has(rest) };
  }
  const covering = activeTasks.find((task) => Array.isArray(task.allowedPaths)
    && task.allowedPaths.some((pattern) => matchesGlob(display, pattern)));
  if (covering) return { pathClass: 'allowed', task: String(covering.id), display, allow: true };
  if (isProductPath(display) || PRODUCT_DIRS.has(display.split('/')[0])) return { pathClass: 'product', task: null, display };
  return { pathClass: 'free', task: null, display, allow: true };
}

/** Покрыт ли каждый продуктовый путь результатом разбора (операцией или чтением). */
function rawPathsCovered(rawPaths, operations, references, base) {
  const operationPaths = operations.map((operation) => {
    const relative = relativeOrNull(base, operation.target);
    return relative === null ? cleanPath(operation.target) : cleanPath(relative.split(path.sep).join('/'));
  });
  return rawPaths.every((raw) => {
    const inOperation = operationPaths.some((value) => value === raw || value.includes(raw));
    const inReference = references.some((reference) => {
      const value = cleanPath(reference);
      return value === raw || value.includes(raw);
    });
    return inOperation || inReference;
  });
}

/**
 * Решение по разобранным операциям: deny по первой запрещённой операции,
 * иначе deny по неразобранному фрагменту, иначе allow. Режим применяет вызывающий.
 */
export function evaluateShellWrite({ command, cwd, root, activeTasks = [], isProductPath, matchesGlob, pathHint = '' } = {}) {
  const base = path.resolve(String(root || cwd || process.cwd()));
  const workdir = path.resolve(String(cwd || base));
  const tasks = Array.isArray(activeTasks) ? activeTasks : [];
  const parsed = parseShellWrites(command, { cwd: workdir, root: base, isProductPath });
  const allow = (pathClass, task, fragment, reason) => ({ kind: 'allow', reason, pathClass, task, fragment });
  if (!String(command || '').trim()) return allow('none', null, '', 'пустая команда: записи нет.');
  /* Fail-closed: любой продуктовый путь в сыром тексте — повод доказать отсутствие записи. */
  /*
   * Сырой текст: склейка только через +/. по всей строке (пробел между
   * аргументами — не склейка) плюс нормализация каждого слова отдельно.
   */
  const rawWords = tokenizeShell(command).filter((token) => token.type === 'word').map((token) => token.value);
  const rawPaths = [...new Set([
    ...productPathsInText(command, { cwd: workdir, root: base, isProductPath, space: false }),
    ...productPathArguments(['raw', ...rawWords], { cwd: workdir, root: base, isProductPath, space: true }),
  ])];
  const classify = (absolute) => {
    const relative = relativeOrNull(base, absolute);
    if (relative === null || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
      return { pathClass: 'outside', task: null, display: cleanPath(absolute), allow: true };
    }
    return classifyPath(relative.split(path.sep).join('/'), { activeTasks: tasks, isProductPath, matchesGlob, root: base });
  };
  for (const operation of parsed.operations) {
    const info = classify(operation.target);
    if (info.pathClass === 'structure') {
      return { kind: 'deny', reason: structureReason(operation.fragment, info.display, operation.action), pathClass: 'structure',
        task: null, fragment: operation.fragment, unconditional: true };
    }
    if (info.allow === true) continue;
    if (info.pathClass === 'task-artifact') {
      return { kind: 'deny', reason: taskArtifactReason(operation.fragment, info.display, tasks[0] && tasks[0].id,
        info.frozenContract),
        pathClass: 'task-artifact', task: null, fragment: operation.fragment };
    }
    if (info.pathClass === 'product') {
      return { kind: 'deny', reason: productReason(operation.fragment, info.display, tasks, operation.action), pathClass: 'product',
        task: null, fragment: operation.fragment };
    }
  }
  if (parsed.unparsed.length > 0) {
    const first = parsed.unparsed[0];
    const hint = String(first.hint || pathHint || rawPaths[0] || '').trim();
    const info = hint ? classify(resolveTarget(hint, workdir) || hint) : null;
    return { kind: 'deny',
      reason: unparsedReason(first.fragment || fragmentOf([command]), info ? info.display : '', info ? info.pathClass : 'unknown')
        + (first.reason ? ' Причина разбора: ' + first.reason + '.' : ''),
      pathClass: info ? info.pathClass : 'unknown', task: info && info.task ? info.task : null,
      fragment: first.fragment || fragmentOf([command]) };
  }
  if (parsed.wrapper) {
    return allow('none', null, 'tools/commit', 'разрешено: штатная обёртка коммита (tools/commit.ps1|tools/commit.sh) — единственный путь коммита.');
  }
  if (rawPaths.length > 0) {
    const programs = parsed.programs || [];
    const exempt = programs.length > 0 && programs.every((program) => ['node', 'nodejs', 'git', 'wrapper'].includes(program));
    const covered = rawPathsCovered(rawPaths, parsed.operations, parsed.references || [], base);
    if (!exempt && !covered) {
      const display = rawPaths[0];
      const info = classify(resolveTarget(display, workdir) || display);
      return { kind: 'deny',
        reason: unparsedReason(fragmentOf([command]), info.display, info.pathClass)
          + ' Причина разбора: продуктовый путь в команде не покрыт разобранной записью или чтением.',
        pathClass: info.pathClass, task: info.task || null, fragment: fragmentOf([command]) };
    }
  }
  if (parsed.operations.length === 0) {
    return allow('none', null, '', 'команда «' + fragmentOf([command]) + '» не содержит операций записи.');
  }
  const first = parsed.operations[0];
  const info = classify(first.target);
  if (info.pathClass === 'outside') {
    return allow('outside', null, first.fragment, 'outside: запись в ' + info.display
      + ' вне корня проекта (класс outside) — гейт записи не применяется.');
  }
  if (info.pathClass === 'task-artifact') {
    if (info.issuance) {
      return allow('task-artifact', info.task, first.fragment, 'task-artifact: ' + info.display
        + ' — выдача нового задания ' + info.task + ' (каталог без acceptance.json/closure.json) — разрешено.');
    }
    if (info.finalization) {
      return allow('task-artifact', info.task, first.fragment, 'task-artifact: ' + info.display
        + ' — финализация принятого задания ' + info.task + ' (acceptance.json) — разрешено.');
    }
    return allow('task-artifact', info.task, first.fragment, 'task-artifact: ' + info.display
      + ' — артефакт активного задания ' + info.task + ' (класс task-artifact) — разрешено.');
  }
  if (info.pathClass === 'allowed') {
    return allow('allowed', info.task, first.fragment, 'allowed: запись в ' + info.display
      + ' разрешена заданием ' + info.task + ' (класс allowed).');
  }
  if (info.pathClass === 'free') {
    return allow('free', null, first.fragment, 'free: запись в ' + info.display
      + ' вне гейта записи — документы и данные (класс free).');
  }
  return allow(info.pathClass, info.task, first.fragment, 'запись в ' + info.display + ' разрешена.');
}
