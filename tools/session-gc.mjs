#!/usr/bin/env node
/**
 * 0696: session-gc.mjs — CLI уборки хранилища сессий DSH.
 *
 * Тонкая обёртка над lib/janitor-gc.js: рядом с плагином скрипт входит в
 * пакет, поэтому встроенный путь из lib/janitor-default.js указывает на него.
 *
 *   node tools/session-gc.mjs                 отчёт, ничего не пишется
 *   node tools/session-gc.mjs --json          тот же отчёт одной строкой JSON
 *   node tools/session-gc.mjs --apply         перенос и чистка карантина
 *
 * Хранилище — DSH_HOME, иначе HOME/.dsh. Аргументы --prune и --home удалены
 * совсем: прунинг трогал логи субагентов, а --home позволял целиться в чужое
 * хранилище. Без --apply ни один rename/rm не выполняется и журнал не
 * пишется; журнал — <хранилище>/session-gc.log, строки JSON.
 *
 * 0700: срок карантина и текущая сессия передаются в applyPlan явно — флаг
 * --quarantine-days (или умолчание CLI) и env.DSH_SESSION_ID; план остаётся
 * только отчётом. Формат вывода не меняется.
 *
 * --subagent-days N принимается только ради совместимости с lib/janitor-run.js
 * (он передаёт срок всегда) и ни на что не влияет: субагентские сессии не
 * переносятся и не чистятся никогда.
 *
 * 0741: уборщик всегда scoped. Воркспейс — DSH_WORKSPACE_ROOT (trim) или
 * process.cwd(); глобального режима у CLI нет. workspace передаётся в
 * collectPlan и applyPlan: свои сессии, свой карантин, чужой move отвергается.
 *
 * Коды: 0 — успех (в том числе «нечего делать»); 2 — неверный аргумент.
 */
import os from 'node:os';
import path from 'node:path';
import { applyPlan, collectPlan, DEFAULT_ARCHIVE_DAYS, DEFAULT_MAX_MOVES, DEFAULT_QUARANTINE_DAYS } from '../lib/janitor-gc.js';

const USAGE = [
  'session-gc.mjs [--json] [--apply] [--archive-days N] [--quarantine-days N] [--max N]',
  '  --json             отчёт одной строкой JSON',
  '  --apply            применить план: перенос архивных и чистка карантина',
  '  --archive-days N   срок архивации, дней (по умолчанию ' + DEFAULT_ARCHIVE_DAYS + ')',
  '  --quarantine-days N срок хранения карантина, дней (по умолчанию ' + DEFAULT_QUARANTINE_DAYS + ')',
  '  --max N            переносов за прогон (по умолчанию ' + DEFAULT_MAX_MOVES + ')',
  '  --help             эта справка',
].join('\n');

function usageError(message) {
  console.error(message);
  console.error(USAGE);
  process.exit(2);
}

function positive(flag, value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    usageError(flag + ': ожидалось положительное число, получено ' + JSON.stringify(value));
  }
  return number;
}

function parseArgs(argv) {
  const options = {
    json: false,
    apply: false,
    archiveDays: DEFAULT_ARCHIVE_DAYS,
    quarantineDays: DEFAULT_QUARANTINE_DAYS,
    max: DEFAULT_MAX_MOVES,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') options.json = true;
    else if (arg === '--apply') options.apply = true;
    else if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--archive-days') options.archiveDays = positive(arg, argv[++index]);
    else if (arg === '--quarantine-days') options.quarantineDays = positive(arg, argv[++index]);
    else if (arg === '--max') options.max = positive(arg, argv[++index]);
    else if (arg === '--subagent-days') positive(arg, argv[++index]);
    else if (arg === '--prune' || arg === '--home') {
      usageError('аргумент не поддерживается (удалён): ' + arg);
    } else {
      usageError('неизвестный аргумент: ' + arg);
    }
  }
  return options;
}

/** Сводка применения: план остаётся тем же, меняются только факты. */
function appliedSummary(plan, result) {
  const movedBytes = result.journal
    .filter((entry) => entry.action === 'quarantine')
    .reduce((sum, entry) => sum + (Number(entry.bytes) || 0), 0);
  return {
    ...plan.summary,
    mode: 'apply',
    archive: { ...plan.summary.archive, moved: result.moved, movedBytes },
    trash: { ...plan.summary.trash, purged: result.purged.length, purgedDays: result.purged.slice() },
  };
}

function megabytes(bytes) {
  return (bytes / 1e6).toFixed(1) + ' МБ';
}

function printReport(summary, apply) {
  const sessions = summary.sessions;
  const archive = summary.archive;
  const trash = summary.trash;
  console.log('режим: ' + (apply ? 'ЗАПИСЬ' : 'отчёт (ничего не пишется)'));
  console.log('сессий: ' + sessions.total + ' (субагентских ' + sessions.subagent
    + ', обычных ' + sessions.top + '), объём ' + megabytes(sessions.bytes));
  const moved = apply && archive.moved ? ', перенесено ' + archive.moved + ' (' + megabytes(archive.movedBytes) + ')' : '';
  console.log('архив: в реестре ' + archive.archived + ', к переносу ' + archive.due
    + (archive.limitHit ? ' [лимит ' + archive.max + ']' : '') + moved);
  for (const item of archive.oldest) {
    console.log('  - ' + item.id.slice(0, 8) + '  ' + item.workspace + '  ' + item.rule
      + '  от ' + item.date.slice(0, 10) + ' (' + item.source + ')');
  }
  const removal = trash.purge.length ? ', к удалению: ' + trash.purge.join(', ') : '';
  const removed = apply && trash.purged ? ', удалено: ' + trash.purged : '';
  const guarded = trash.protected.length ? ', защищено: ' + trash.protected.join(', ') : '';
  console.log('карантин: ' + trash.dir + ' (хранение ' + trash.quarantineDays + ' дн.)'
    + removal + removed + guarded);
  if (!apply) console.log('применить: node tools/session-gc.mjs --apply');
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(USAGE);
    process.exit(0);
  }
  const home = process.env.DSH_HOME
    || path.join(process.env.HOME || os.homedir(), '.dsh');
  /* 0741: scope всегда есть — из окружения или текущего каталога; глобального режима нет. */
  const workspace = (process.env.DSH_WORKSPACE_ROOT || '').trim() || process.cwd();
  /*
   * 0712: план и применение — один момент. Цель переноса строится по дню плана,
   * поэтому часы применения, прочитанные заново, на границе суток дали бы другой
   * день карантина и отвергли бы собственные цели плана.
   */
  const now = Date.now();
  const plan = collectPlan({
    home,
    env: process.env,
    now,
    archiveDays: options.archiveDays,
    quarantineDays: options.quarantineDays,
    max: options.max,
    workspace,
  });
  const result = options.apply
    ? applyPlan({ plan, env: process.env, now, quarantineDays: options.quarantineDays, workspace })
    : null;
  const summary = result ? appliedSummary(plan, result) : plan.summary;
  if (options.json) {
    console.log(JSON.stringify(summary));
  } else {
    printReport(summary, options.apply);
  }
  process.exit(0);
}

main();
