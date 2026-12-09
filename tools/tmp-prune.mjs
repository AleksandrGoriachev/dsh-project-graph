#!/usr/bin/env node
/*
 * Чистка временного каталога документации: показывает, что там лежит, и только
 * по явному ключу удаляет файлы старше N суток (по умолчанию 14).
 *
 *   без ключей   сухой прогон: таблица «путь — файлов — старше N суток»,
 *                НИЧЕГО не удаляется;
 *   --apply      удалить файлы старше порога;
 *   --days N     порог в сутках, целое положительное (по умолчанию 14);
 *   --root DIR   каталог (по умолчанию docs/.tmp в текущем каталоге);
 *   --help       эта справка.
 *
 * Возраст считается по времени изменения файла. Удаляются только файлы:
 * каталоги остаются, пустой каталог и отсутствующий каталог — не ошибка.
 *
 * Коды выхода: 0 — успех (сухой прогон и удаление), 1 — отказ, 2 — аргументы.
 *
 *   node tools/tmp-prune.mjs
 *   node tools/tmp-prune.mjs --days 7
 *   node tools/tmp-prune.mjs --apply
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const DEFAULT_DAYS = 14;
const DEFAULT_ROOT_REL = path.join('docs', '.tmp');
const DAY_MS = 24 * 60 * 60 * 1000;

const USAGE = [
  'Использование:',
  '  node tools/tmp-prune.mjs [--days N] [--root DIR] [--apply]',
  '',
  '  --days N   порог в сутках, целое положительное (по умолчанию ' + DEFAULT_DAYS + ')',
  '  --root DIR каталог для чистки (по умолчанию docs/.tmp в текущем каталоге)',
  '  --apply    удалить файлы старше порога; без ключа — сухой прогон без удаления',
  '  --help     эта справка',
].join('\n');

/** Неверные аргументы: код выхода 2. */
class ArgError extends Error {}

/** Отказ по существу: код выхода 1. */
function refusal(message) {
  const error = new Error(message);
  error.exitCode = 1;
  return error;
}

/** Разбор аргументов; сухой прогон — поведение по умолчанию. */
function parseArgs(argv) {
  const args = { apply: false, dryRun: false, days: DEFAULT_DAYS, root: null, help: false };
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
    if (arg === '--dry-run') {
      args.dryRun = true;
      continue;
    }
    if (arg === '--days' || arg.startsWith('--days=')) {
      const value = arg === '--days' ? argv[index + 1] : arg.slice('--days='.length);
      if (arg === '--days') {
        if (!value || value.startsWith('--')) throw new ArgError('--days требует число суток');
        index += 1;
      }
      if (!/^[0-9]+$/u.test(String(value || ''))) throw new ArgError('--days требует целое число суток: ' + value);
      const days = Number(value);
      if (!Number.isInteger(days) || days < 1) throw new ArgError('--days должен быть положительным целым числом: ' + value);
      args.days = days;
      continue;
    }
    if (arg === '--root' || arg.startsWith('--root=')) {
      const value = arg === '--root' ? argv[index + 1] : arg.slice('--root='.length);
      if (arg === '--root') {
        if (!value || value.startsWith('--')) throw new ArgError('--root требует каталог');
        index += 1;
      }
      if (!String(value || '').trim()) throw new ArgError('--root требует каталог');
      args.root = value;
      continue;
    }
    throw new ArgError('неизвестный аргумент: ' + arg);
  }
  if (args.apply && args.dryRun) throw new ArgError('--apply и --dry-run взаимоисключающие');
  return args;
}

/**
 * Слишком широкий каталог опасен: с --apply из него исчезнут файлы. Отказываем
 * корню диска, домашнему каталогу и каталогу, внутри которого лежит проект.
 */
function safeRoot(root) {
  const resolved = path.resolve(root);
  if (resolved === path.parse(resolved).root) {
    throw refusal('корень диска не чистится: ' + resolved + '. Укажите временный каталог документации.');
  }
  if (resolved === path.resolve(os.homedir())) {
    throw refusal('домашний каталог не чистится: ' + resolved + '. Укажите временный каталог документации.');
  }
  const fromRootToCwd = path.relative(resolved, process.cwd());
  if (!fromRootToCwd || (!fromRootToCwd.startsWith('..') && !path.isAbsolute(fromRootToCwd))) {
    throw refusal('каталог проекта не чистится: ' + resolved + '. Укажите временный каталог документации, например docs/.tmp.');
  }
  return resolved;
}

/** Все файлы каталога рекурсивно; каталоги и ссылки пропускаются. */
function collectFiles(root) {
  const files = [];
  const visit = (current) => {
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  };
  visit(root);
  return files;
}

/** Файл старше порога: возраст по времени изменения. */
function isOlder(file, cutoff) {
  try {
    return fs.statSync(file).mtimeMs < cutoff;
  } catch {
    return false;
  }
}

/**
 * Строки таблицы: верхний уровень временного каталога, внутри — сумма по файлам.
 * Путь в таблице относителен каталогу чистки.
 */
function tableRows(root, days) {
  const cutoff = Date.now() - days * DAY_MS;
  let entries = [];
  try {
    entries = fs.readdirSync(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const names = entries
    .filter((entry) => entry.isDirectory() || entry.isFile())
    .map((entry) => entry.name)
    .sort((left, right) => left.localeCompare(right));
  const rows = [];
  for (const name of names) {
    const full = path.join(root, name);
    let files = [];
    try {
      files = fs.statSync(full).isDirectory() ? collectFiles(full) : [full];
    } catch {
      files = [];
    }
    let older = 0;
    for (const file of files) if (isOlder(file, cutoff)) older += 1;
    rows.push({ path: name, files: files.length, older });
  }
  return rows;
}

/** Удаление файлов старше порога; возвращает число удалённых. */
function deleteOlder(root, days) {
  const cutoff = Date.now() - days * DAY_MS;
  let deleted = 0;
  for (const file of collectFiles(root)) {
    if (!isOlder(file, cutoff)) continue;
    try {
      fs.rmSync(file, { force: true });
      deleted += 1;
    } catch {
      /* файл занят или исчез: следующий прогон покажет остаток */
    }
  }
  return deleted;
}

/** Таблица «путь — файлов — старше N суток». */
function printTable(rows, days) {
  const width = Math.max('путь'.length, ...rows.map((row) => row.path.length));
  const head = 'путь'.padEnd(width) + ' | файлов | старше ' + days + ' суток';
  console.log(head);
  console.log('-'.repeat(head.length));
  if (rows.length === 0) {
    console.log('(пусто)');
    return;
  }
  for (const row of rows) {
    console.log(row.path.padEnd(width) + ' | ' + String(row.files).padStart(6) + ' | ' + String(row.older).padStart(6));
  }
}

/** Точка входа: разбор, отказ с кодом, таблица и итог. */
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
  try {
    const root = safeRoot(args.root ? path.resolve(args.root) : path.resolve(process.cwd(), DEFAULT_ROOT_REL));
    console.log('Временный каталог документации: ' + root);
    console.log('Порог: ' + args.days + ' суток (по времени изменения файла).');
    if (!fs.existsSync(root)) {
      console.log('Каталог не найден — чистить нечего.');
      return 0;
    }
    if (!fs.statSync(root).isDirectory()) {
      throw refusal('путь не каталог: ' + root);
    }
    const rows = tableRows(root, args.days);
    printTable(rows, args.days);
    const total = rows.reduce((sum, row) => sum + row.files, 0);
    const older = rows.reduce((sum, row) => sum + row.older, 0);
    console.log('Итог: файлов ' + total + ', старше ' + args.days + ' суток — ' + older + '.');
    if (!args.apply) {
      console.log('Сухой прогон: ничего не удалено. Для удаления: node tools/tmp-prune.mjs --apply');
      return 0;
    }
    const deleted = deleteOlder(root, args.days);
    console.log('Удалено файлов: ' + deleted + ' (старше ' + args.days + ' суток).');
    console.log('Итог: осталось файлов ' + (total - deleted) + '.');
    return 0;
  } catch (error) {
    const code = Number.isInteger(error && error.exitCode) ? error.exitCode : 1;
    console.error('ОТКАЗ: ' + (error && error.message ? error.message : String(error)));
    return code;
  }
}

process.exit(main());
