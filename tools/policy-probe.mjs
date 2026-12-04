#!/usr/bin/env node
/**
 * 0465: CLI-пробник гейта записи по команде оболочки.
 *
 * Принимает команду и целевой путь, печатает ОДНО решение объектом
 * `{ kind, reason, pathClass, task, fragment }`. Это основная точка внешней
 * приёмки: она переживает смену внутренних имён модулей.
 *
 * Решение зеркалит `tools/pre-execute`:
 *   1) гейт процесса (git commit|push|merge|rebase при processPolicy=fail);
 *   2) гейт записи по разобранным путям при writePolicy=off|warn|fail.
 * Пробник ничего не исполняет и не пишет: ни журнала, ни файлов, ни сети.
 * `--root` задаёт проект (по умолчанию текущий каталог), относительные пути
 * команды резолвятся от него; `--path` — целевой путь для случаев, где
 * содержимое операции недоступно (например, `git stash pop`).
 *
 * Коды: 0 — решение напечатано; 2 — неверные аргументы.
 */
import path from 'node:path';
import {
  commitWrapperFile, detectProcessSubcommand, hasCommitWrapper, processDenyReason,
  readProcessPolicy, shellWriteDecision,
} from '../lib/structure-policy.js';

class ArgError extends Error {}

function usage() {
  console.error('Использование: node tools/policy-probe.mjs --command "<строка>" --path "<путь>" [--root <каталог>] [--json]');
  console.error('  --command  команда оболочки для разбора (обязательно)');
  console.error('  --path     целевой путь для проверки/подсказки (необязательно)');
  console.error('  --root     корень проекта (по умолчанию текущий каталог)');
  console.error('  --json     решение в JSON вместо человекочитаемой строки');
  console.error('  --help     эта справка');
}

function parseArgs(argv) {
  const args = { command: '', target: '', root: '', json: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') { args.help = true; continue; }
    if (arg === '--json') { args.json = true; continue; }
    const key = ['--command', '--path', '--root'].find((name) => arg === name || arg.startsWith(name + '='));
    if (!key) throw new ArgError('неизвестный аргумент: ' + arg);
    const inline = arg.startsWith(key + '=') ? arg.slice(key.length + 1) : null;
    const value = inline === null ? argv[index + 1] : inline;
    if (value === undefined || value === '' || (inline === null && value.startsWith('--'))) {
      throw new ArgError(key + ' требует значение');
    }
    if (key === '--command') args.command = value;
    else if (key === '--path') args.target = value;
    else args.root = value;
    if (inline === null) index += 1;
  }
  if (!args.command.trim()) throw new ArgError('--command обязателен');
  return args;
}

/** Гейт процесса без журнала: та же последовательность, что в pre-execute. */
function processVerdict(command, root) {
  if (!command || hasCommitWrapper(command)) return null;
  const subcommand = detectProcessSubcommand(command);
  if (!subcommand) return null;
  const policy = readProcessPolicy(root);
  if (policy.mode === 'off') return null;
  if (policy.mode === 'warn') {
    return { kind: 'allow', reason: 'processPolicy=warn: git ' + subcommand + ' пропущен с записью решения.', pathClass: 'process', task: null, fragment: command };
  }
  if (!commitWrapperFile(root)) {
    return { kind: 'allow', reason: 'processPolicy=fail, но tools/commit.ps1 (или .sh) не найден: отказ деградирует до warn.', pathClass: 'process', task: null, fragment: command };
  }
  return { kind: 'deny', reason: processDenyReason('shell', subcommand), pathClass: 'process', task: null, fragment: command };
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error.message);
    usage();
    process.exitCode = 2;
    return;
  }
  if (args.help) {
    usage();
    return;
  }
  const root = path.resolve(args.root || process.cwd());
  try {
    const processDecision = processVerdict(args.command, root);
    const decision = processDecision || shellWriteDecision({
      command: args.command,
      cwd: root,
      root,
      pathHint: args.target,
    });
    const output = {
      kind: decision.kind === 'deny' ? 'deny' : 'allow',
      reason: String(decision.reason || ''),
      pathClass: String(decision.pathClass || 'none'),
      task: decision.task === undefined ? null : decision.task,
      fragment: String(decision.fragment || ''),
    };
    if (args.json) {
      console.log(JSON.stringify(output));
      return;
    }
    const where = output.task ? ' [' + output.pathClass + ', задание ' + output.task + ']' : ' [' + output.pathClass + ']';
    console.log(output.kind.toUpperCase() + where + ' ' + output.reason);
  } catch (error) {
    // Ошибка политики не превращается в молчаливый allow: решение deny с причиной.
    const output = {
      kind: 'deny',
      reason: 'ошибка политики не превращается в разрешение: ' + (error && error.message ? error.message : String(error)),
      pathClass: 'unknown',
      task: null,
      fragment: args.command,
    };
    if (args.json) console.log(JSON.stringify(output));
    else console.log('DENY [unknown] ' + output.reason);
  }
}

main();
