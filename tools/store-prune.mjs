#!/usr/bin/env node
/*
 * Чистка хранилища project-graph: отбирает каталоги, оставленные временными
 * корнями тестов, и только по явному `--apply --yes` удаляет их.
 *
 * Хранилище — каталог, в котором lib/store.js держит графы проектов:
 *   `--store DIR`, иначе DSH_PROJECT_GRAPH_STORE, иначе `~/.dsh/project-graph`.
 *
 * Кандидат — прямой подкаталог хранилища, у которого верно одно из двух:
 *   (а) в нём есть graph.json с полем root, и этот корень лежит внутри
 *       os.tmpdir();
 *   (б) имя каталога — по образцу временного корня (`dsh-graph-*` или `pg-*`),
 *       и graph.json не объявляет корень вне os.tmpdir().
 * Живой каталог воркспейса (корень вне os.tmpdir()) кандидатом не становится
 * никогда: он называется отдельной строкой «сохранён».
 *
 * Каталог с именем временного корня, у которого graph.json есть, но не
 * читается или не разбирается, тоже не кандидат: он называется строкой
 * «не разбирается: <имя>» в разделе сохранённых. Так безопаснее: непонятный
 * каталог не удаляется.
 *
 * Хранилище `~/.dsh`, любой его предок, домашний каталог и любой каталог
 * внутри `~/.dsh`, кроме самого `~/.dsh/project-graph` и его подкаталогов,
 * отвергаются с кодом 2: при опечатке `--store ~/.dsh` или
 * `--store ~/.dsh/exchange` исчезли бы данные самого DSH.
 * Рецепт — «укажите ~/.dsh/project-graph».
 *
 *   без ключей        сухой прогон: «кандидатов N, занято X МБ», первые десять
 *                     имён с датами, строка «что сделать»; ничего не удаляется,
 *                     код 0;
 *   --apply           без --yes — отказ с кодом 2 и рецептом «повторите с --yes»;
 *   --apply --yes     удалить ровно кандидатов (рекурсивно), назвать удалённое
 *                     и освобождённый объём, код 0;
 *   --older-than N    порог в сутках (по умолчанию 1): кандидат моложе срока не
 *                     удаляется, а называется строкой «моложе срока: N»
 *                     (0 — удалять и свежие);
 *   --store DIR       каталог хранилища;
 *   --dry-run         явный сухой прогон (по умолчанию и так он);
 *   --help            эта справка.
 *
 * В сеть не ходит, ничего не публикует и не трогает пути вне хранилища.
 * Коды выхода: 0 — успех (сухой прогон и удаление), 1 — отказ (в том числе
 * частичный отказ удаления: файл занят), 2 — аргументы, --apply без --yes или
 * хранилище ~/.dsh (его предок, домашний каталог, другой путь внутри ~/.dsh).
 * Частичный отказ удаления даёт код 1, повторный запуск дочищает остаток.
 *
 *   node tools/store-prune.mjs
 *   node tools/store-prune.mjs --store ./tmp-store --older-than 3
 *   node tools/store-prune.mjs --store ./tmp-store --apply --yes
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_OLDER_THAN_DAYS = 1;
const TEMP_NAME = /^(?:dsh-graph-|pg-)/u;
const STORE_ENV = 'DSH_PROJECT_GRAPH_STORE';
const GRAPH_FILE = 'graph.json';
/* Единственный каталог внутри ~/.dsh, который чистка вправе видеть хранилищем. */
const STORE_DIR_NAME = 'project-graph';

const USAGE = [
  'Использование:',
  '  node tools/store-prune.mjs [--store DIR] [--older-than N] [--apply --yes]',
  '',
  '  --store DIR     каталог хранилища (по умолчанию DSH_PROJECT_GRAPH_STORE,',
  '                  иначе ~/.dsh/project-graph). ~/.dsh, его предки, домашний',
  '                  каталог и другие пути внутри ~/.dsh отвергаются (код 2):',
  '                  укажите ~/.dsh/project-graph',
  '  --older-than N  порог в сутках, целое неотрицательное (по умолчанию ' + DEFAULT_OLDER_THAN_DAYS + ')',
  '  --apply --yes   удалить кандидатов; без --yes — отказ с кодом 2',
  '  --dry-run       сухой прогон (поведение по умолчанию)',
  '  --help          эта справка',
  '',
  'Кандидат — прямой подкаталог хранилища с временным корнем в graph.json или',
  'с именем dsh-graph-*/pg-*. Живой каталог воркспейса не удаляется никогда.',
  'Каталог с неразбираемым graph.json сохраняется строкой «не разбирается».',
  'Частичный отказ удаления (файл занят) даёт код 1; повторный запуск дочищает',
  'остаток.',
].join('\n');

/** Неверные аргументы: код выхода 2. */
class ArgError extends Error {}

/** Отказ по существу: код выхода 1, для неверного хранилища — 2. */
function refusal(message, exitCode = 1) {
  const error = new Error(message);
  error.exitCode = exitCode;
  return error;
}

/** Разбор аргументов; сухой прогон — поведение по умолчанию. */
function parseArgs(argv) {
  const args = {
    apply: false,
    yes: false,
    dryRun: false,
    olderThan: DEFAULT_OLDER_THAN_DAYS,
    store: null,
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      args.help = true;
      continue;
    }
    if (arg === '--apply') {
      args.apply = true;
      continue;
    }
    if (arg === '--yes') {
      args.yes = true;
      continue;
    }
    if (arg === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    if (arg === '--older-than' || arg.startsWith('--older-than=')) {
      const attached = arg !== '--older-than';
      let value = attached ? arg.slice('--older-than='.length) : argv[index + 1];
      if (!attached) {
        if (value === undefined || value.startsWith('--')) throw new ArgError('--older-than требует число суток');
        index += 1;
      }
      if (!/^[0-9]+$/u.test(String(value || ''))) {
        throw new ArgError('--older-than требует целое неотрицательное число суток: ' + value);
      }
      const days = Number(value);
      if (!Number.isSafeInteger(days)) throw new ArgError('--older-than слишком велик: ' + value);
      args.olderThan = days;
      continue;
    }
    if (arg === '--store' || arg.startsWith('--store=')) {
      const attached = arg !== '--store';
      let value = attached ? arg.slice('--store='.length) : argv[index + 1];
      if (!attached) {
        if (value === undefined || value.startsWith('--')) throw new ArgError('--store требует каталог');
        index += 1;
      }
      if (!String(value || '').trim()) throw new ArgError('--store требует каталог');
      args.store = String(value).trim();
      continue;
    }
    throw new ArgError('неизвестный аргумент: ' + arg);
  }
  if (args.apply && args.dryRun) throw new ArgError('--apply и --dry-run взаимоисключающие');
  return args;
}

/** Каталог хранилища: явный ключ, переменная среды, затем ~/.dsh/project-graph. */
function resolveStore(explicit) {
  if (explicit) return path.resolve(explicit);
  const fromEnv = process.env && typeof process.env[STORE_ENV] === 'string'
    ? process.env[STORE_ENV].trim()
    : '';
  if (fromEnv) return path.resolve(fromEnv);
  return path.join(os.homedir(), '.dsh', 'project-graph');
}

/** Каталог DSH, данные которого чистка трогать не должна. */
function dshHome() {
  return path.join(os.homedir(), '.dsh');
}

/**
 * `--store` внутри `~/.dsh` — отказ с кодом 2.
 *
 * Сам `~/.dsh`, его предок и домашний каталог отвергаются, как и раньше: с
 * `--apply` из такого каталога исчезли бы данные DSH. Внутри `~/.dsh` разрешён
 * ровно один каталог — `~/.dsh/project-graph` — и его подкаталоги: там живёт
 * хранилище графов по умолчанию. Остальные потомки (`exchange`, `runs`,
 * настройки) — данные DSH, и чистка их не касается. Проверка идёт по
 * разрешённым путям, чтобы символическая ссылка не обходила запрет; сам
 * каталог не читается.
 */
function refuseDshStore(resolved) {
  const dsh = absoluteReal(dshHome());
  const allowed = path.join(dsh, STORE_DIR_NAME);
  const variants = [path.resolve(resolved)];
  try {
    variants.push(fs.realpathSync(resolved));
  } catch {
    /* каталога нет — сравниваем переданный путь как есть */
  }
  for (const variant of variants) {
    const target = path.resolve(variant);
    if (isWithin(dsh, target)) {
      throw refusal('хранилище не чистится: ' + resolved
        + ' — это ~/.dsh, его предок или домашний каталог, данные DSH не трогаются. '
        + 'укажите ~/.dsh/project-graph', 2);
    }
    if (isWithin(target, dsh) && !isWithin(target, allowed)) {
      throw refusal('хранилище не чистится: ' + resolved
        + ' — это каталог внутри ~/.dsh, данные DSH не трогаются. '
        + 'укажите ~/.dsh/project-graph', 2);
    }
  }
}

/**
 * Слишком широкий каталог опасен: с --apply из него исчезнут подкаталоги.
 * Корень диска отвергается кодом 1 (прежний отказ), домашний каталог и всё
 * семейство ~/.dsh — кодом 2.
 */
function safeStore(explicit) {
  const resolved = resolveStore(explicit);
  if (resolved === path.parse(resolved).root) {
    throw refusal('корень диска не чистится: ' + resolved + '. Укажите каталог хранилища project-graph.');
  }
  refuseDshStore(resolved);
  return resolved;
}

/** Абсолютный путь с разрешёнными ссылками, если путь существует. */
function absoluteReal(value) {
  const resolved = path.resolve(String(value));
  try {
    return fs.realpathSync(resolved);
  } catch {
    return resolved;
  }
}

/** Лежит ли child внутри parent (равенство тоже внутри). */
function isWithin(child, parent) {
  const relative = path.relative(parent, child);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

/** Корень лежит внутри os.tmpdir(): проверка по разрешённым путям. */
function insideTemp(root) {
  return isWithin(absoluteReal(root), absoluteReal(os.tmpdir()));
}

/** Суммарный объём файлов каталога; ссылки и ошибки чтения пропускаются. */
function directorySize(dir) {
  let total = 0;
  const visit = (current) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        visit(full);
        continue;
      }
      if (!entry.isFile()) continue;
      try {
        total += fs.statSync(full).size;
      } catch {
        /* файл исчез между readdir и stat */
      }
    }
  };
  visit(dir);
  return total;
}

/**
 * Состояние graph.json каталога:
 *   'missing' — файла нет (кандидат по имени остаётся кандидатом);
 *   'broken'  — файл есть, но не читается или не разбирается (каталог
 *               сохраняется строкой «не разбирается»);
 *   'ok'      — разобран; поле root может отсутствовать.
 */
function readGraphState(dir) {
  let text;
  try {
    text = fs.readFileSync(path.join(dir, GRAPH_FILE), 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return { state: 'missing', root: null };
    return { state: 'broken', root: null };
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { state: 'broken', root: null };
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return { state: 'ok', root: null };
  const root = data.root;
  return {
    state: 'ok',
    root: typeof root === 'string' && root.trim() ? root.trim() : null,
  };
}

/**
 * Строки отчёта по прямым подкаталогам хранилища. Файлы в корне хранилища
 * (например, служебные) не рассматриваются вовсе; символические ссылки — тоже.
 */
function inspectStore(storeRoot) {
  let entries = [];
  try {
    entries = fs.readdirSync(storeRoot, { withFileTypes: true });
  } catch (error) {
    throw refusal('хранилище не читается: ' + storeRoot + ' — ' + error.message);
  }
  const names = entries
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith('.'))
    .sort((left, right) => left.localeCompare(right));
  const rows = [];
  for (const name of names) {
    const dir = path.join(storeRoot, name);
    let stat;
    try {
      stat = fs.lstatSync(dir);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) {
      rows.push({ name, dir, kind: 'other', reason: 'символическая ссылка', size: 0, mtimeMs: 0 });
      continue;
    }
    if (!stat.isDirectory()) continue;
    const row = { name, dir, kind: 'other', reason: '', size: 0, mtimeMs: stat.mtimeMs };
    row.size = directorySize(dir);
    const graph = readGraphState(dir);
    if (graph.state === 'broken') {
      row.kind = 'broken';
      row.reason = GRAPH_FILE + ' не читается или не разбирается';
    } else if (graph.root && insideTemp(graph.root)) {
      row.kind = 'candidate';
      row.reason = 'graph.json: временный корень ' + graph.root;
    } else if (graph.root) {
      row.kind = 'live';
      row.reason = 'живой корень вне временного: ' + graph.root;
    } else if (TEMP_NAME.test(name)) {
      row.kind = 'candidate';
      row.reason = 'имя временного корня';
    } else {
      row.reason = 'нет graph.json с временным корнем и имя не временное';
    }
    rows.push(row);
  }
  return rows;
}

/** План: кандидаты, из них старше порога и моложе порога. */
function buildPlan(storeRoot, days) {
  const rows = inspectStore(storeRoot);
  const candidates = rows.filter((row) => row.kind === 'candidate');
  const cutoff = Date.now() - days * DAY_MS;
  const eligible = candidates.filter((row) => row.mtimeMs <= cutoff);
  const younger = candidates.filter((row) => row.mtimeMs > cutoff);
  return {
    storeRoot,
    rows,
    candidates,
    eligible,
    younger,
    bytes: candidates.reduce((sum, row) => sum + row.size, 0),
    eligibleBytes: eligible.reduce((sum, row) => sum + row.size, 0),
  };
}

/** Мегабайты с одним знаком после запятой. */
function megabytes(bytes) {
  return (bytes / (1024 * 1024)).toFixed(1);
}

/** Дата каталога для списка: «2026-11-27 10:15». */
function formatDate(ms) {
  const value = new Date(ms);
  const pad = (part) => String(part).padStart(2, '0');
  return value.getFullYear() + '-' + pad(value.getMonth() + 1) + '-' + pad(value.getDate())
    + ' ' + pad(value.getHours()) + ':' + pad(value.getMinutes());
}

/** Отчёт сухого прогона: счётчики, первые десять имён, сохранённые, «что сделать». */
function printPlan(plan, days) {
  console.log('Хранилище: ' + plan.storeRoot);
  console.log('Порог: старше ' + days + ' сут. (возраст — по времени изменения каталога).');
  console.log('кандидатов ' + plan.candidates.length + ', занято ' + megabytes(plan.bytes) + ' МБ');
  if (plan.candidates.length > 0) {
    console.log('Кандидаты (первые 10 из ' + plan.candidates.length + '):');
    for (const row of plan.candidates.slice(0, 10)) {
      console.log('  ' + row.name + ' — ' + formatDate(row.mtimeMs) + ' — ' + megabytes(row.size) + ' МБ');
    }
  }
  for (const row of plan.rows) {
    if (row.kind === 'live') console.log('сохранён: ' + row.name + ' — ' + row.reason);
  }
  for (const row of plan.rows) {
    if (row.kind === 'broken') console.log('не разбирается: ' + row.name);
  }
  for (const row of plan.rows) {
    if (row.kind === 'other') console.log('не кандидат: ' + row.name + ' — ' + row.reason);
  }
  console.log('моложе срока: ' + plan.younger.length + ' (порог ' + days + ' сут.)');
  console.log('Частичный отказ удаления (файл занят) даёт код 1: удалённые каталоги'
    + ' остаются удалёнными, повторный запуск дочищает остаток.');
}

/** Кандидат обязан быть прямым подкаталогом хранилища — иначе не удаляем. */
function directChild(storeRoot, dir) {
  const relative = path.relative(path.resolve(storeRoot), path.resolve(dir));
  return Boolean(relative)
    && !path.isAbsolute(relative)
    && !relative.startsWith('..')
    && !relative.includes(path.sep)
    && !relative.includes('/');
}

/** Удаление ровно переданных кандидатов; возвращает счётчики и отказы. */
function removeCandidates(storeRoot, candidates) {
  const failed = [];
  let deleted = 0;
  let freed = 0;
  for (const row of candidates) {
    if (!directChild(storeRoot, row.dir)) {
      failed.push({ name: row.name, message: 'путь не является прямым подкаталогом хранилища' });
      continue;
    }
    try {
      fs.rmSync(row.dir, { recursive: true, force: true });
      deleted += 1;
      freed += row.size;
      console.log('удалён: ' + row.name);
    } catch (error) {
      failed.push({ name: row.name, message: error && error.message ? error.message : String(error) });
    }
  }
  return { deleted, freed, failed };
}

/** Точка входа: разбор, отказ без --yes, план и (по ключу) удаление. */
function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error('ОШИБКА АРГУМЕНТОВ: ' + error.message);
    console.error(USAGE);
    return 2;
  }
  if (args.help) {
    console.log(USAGE);
    return 0;
  }
  if (args.apply && !args.yes) {
    console.error('ОТКАЗ: --apply без --yes ничего не удаляет.');
    console.error('повторите с --yes: node tools/store-prune.mjs --apply --yes'
      + (args.store ? ' --store ' + args.store : ''));
    return 2;
  }
  try {
    const storeRoot = safeStore(args.store);
    if (!fs.existsSync(storeRoot)) {
      console.log('Хранилище не найдено — чистить нечего: ' + storeRoot);
      return 0;
    }
    if (!fs.statSync(storeRoot).isDirectory()) {
      throw refusal('путь хранилища не каталог: ' + storeRoot);
    }
    const plan = buildPlan(storeRoot, args.olderThan);
    printPlan(plan, args.olderThan);
    if (!args.apply) {
      console.log('Сухой прогон: ничего не удалено.');
      console.log('Что сделать: проверьте список; удаление — node tools/store-prune.mjs --apply --yes'
        + (args.store ? ' --store ' + args.store : ''));
      return 0;
    }
    const result = removeCandidates(storeRoot, plan.eligible);
    console.log('Удалено каталогов: ' + result.deleted + ', освобождено ' + megabytes(result.freed) + ' МБ.');
    if (result.failed.length > 0) {
      for (const failure of result.failed) {
        console.error('не удалось удалить: ' + failure.name + ' — ' + failure.message);
      }
      return 1;
    }
    if (plan.younger.length > 0) {
      console.log('Осталось кандидатов моложе срока: ' + plan.younger.length
        + ' — повторите позже или укажите --older-than 0.');
    }
    return 0;
  } catch (error) {
    const code = Number.isInteger(error && error.exitCode) ? error.exitCode : 1;
    console.error('ОТКАЗ: ' + (error && error.message ? error.message : String(error)));
    return code;
  }
}

process.exit(main());
