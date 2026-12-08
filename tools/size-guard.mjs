#!/usr/bin/env node
/**
 * Страж размера (0395): правило «файл не длиннее 1000 строк, один
 * экспортируемый класс на файл» становится машинной проверкой.
 *
 * Правила:
 *   1) файл кода длиннее 1000 строк — нарушение;
 *   2) больше одного export class в файле — нарушение;
 *   3) файл из списка исключений не может быть длиннее зафиксированного
 *      размера; короче — можно (распил разрешён);
 *   4) список исключений не растёт: запись для имени, которого нет в
 *      allowedFiles, — нарушение.
 *
 * Обход: lib/**, tools/** и client.js в корне проекта. Считаются только
 * файлы кода (.js, .mjs, .cjs, .ts, .tsx, .jsx). Длина — число логических
 * строк: перевод строки в конце файла даёт пустую последнюю строку (так
 * посчитаны сегодняшние размеры в задании).
 *
 * Режимы:
 *   --json      отчёт в JSON вместо таблицы;
 *   --root DIR  каталог проекта (по умолчанию текущий);
 *   --check     совместимость с докторами: проверка и так выполняется всегда;
 *   --help      эта справка.
 *
 * Коды: 0 — нарушений нет; 1 — нарушения или ошибка списка исключений;
 * 2 — неверные аргументы или нет каталога. Инструмент только читает файлы,
 * ничего не пишет и в сеть не ходит.
 */
import fs from 'node:fs';
import path from 'node:path';

const LIMIT = 1000;
const ALLOWLIST = 'docs/size-guard.allowlist.json';
const SCAN_DIRS = ['lib', 'tools'];
const SCAN_FILES = ['client.js'];
const CODE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx']);
const SKIP_DIRS = new Set(['node_modules', '.git', '.tmp', '.dsh']);
const MAX_FILE_BYTES = 4 * 1024 * 1024;
const EXPORT_CLASS = /\bexport\s+(?:default\s+)?class\b/gu;

class ArgError extends Error {}

function usage() {
  console.error('Использование: node tools/size-guard.mjs [--json] [--root DIR] [--check]');
  console.error('  --json      отчёт в JSON');
  console.error('  --root DIR  каталог проекта (по умолчанию текущий)');
  console.error('  --check     выполнить проверку (она выполняется всегда)');
  console.error('  --help      показать справку');
}

function parseArgs(argv) {
  const args = { json: false, check: false, root: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--json') args.json = true;
    else if (arg === '--check') args.check = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--root') {
      const value = argv[index + 1];
      if (!value || value.startsWith('-')) throw new ArgError('--root требует каталог');
      args.root = value;
      index += 1;
    } else if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length);
      if (!value) throw new ArgError('--root требует каталог');
      args.root = value;
    } else {
      throw new ArgError('неизвестный аргумент: ' + arg);
    }
  }
  return args;
}

function isFile(target) {
  try {
    return fs.statSync(target).isFile();
  } catch {
    return false;
  }
}

function isDirectory(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}

function normalizePath(value) {
  return value.trim().replace(/\\/gu, '/');
}

function walk(root, relative, files) {
  const directory = path.join(root, relative);
  let entries;
  try {
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((left, right) => left.name.localeCompare(right.name));
  for (const entry of entries) {
    const child = relative + '/' + entry.name;
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(root, child, files);
    } else if (entry.isFile()) {
      files.push(child);
    }
  }
}

function collectFiles(root) {
  const files = [];
  for (const directory of SCAN_DIRS) walk(root, directory, files);
  for (const file of SCAN_FILES) {
    if (isFile(path.join(root, file))) files.push(file);
  }
  const unique = [...new Set(files)].filter((file) => CODE_EXTENSIONS.has(path.extname(file).toLowerCase()));
  unique.sort((left, right) => left.localeCompare(right));
  return unique;
}

function readText(file) {
  let stats;
  try {
    stats = fs.statSync(file);
  } catch {
    return null;
  }
  if (!stats.isFile() || stats.size > MAX_FILE_BYTES) return null;
  let buffer;
  try {
    buffer = fs.readFileSync(file);
  } catch {
    return null;
  }
  if (buffer.includes(0)) return null;
  return buffer.toString('utf8');
}

function countLines(text) {
  return text.split(/\r?\n/u).length;
}

function countExportClasses(text) {
  let count = 0;
  let inBlockComment = false;
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (inBlockComment) {
      if (trimmed.includes('*/')) inBlockComment = false;
      continue;
    }
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*')) continue;
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlockComment = true;
      continue;
    }
    const matches = trimmed.match(EXPORT_CLASS);
    if (matches) count += matches.length;
  }
  return count;
}

function loadAllowlist(root) {
  const relative = ALLOWLIST;
  const result = {
    relative,
    exists: false,
    allowedFiles: new Set(),
    entries: new Map(),
    problems: [],
  };
  const file = path.join(root, ALLOWLIST);
  if (!isFile(file)) return result;
  result.exists = true;
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    result.problems.push('не читается ' + ALLOWLIST + ': ' + error.message);
    return result;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    result.problems.push('в ' + ALLOWLIST + ' ожидается объект');
    return result;
  }
  if (!Array.isArray(data.allowedFiles)) {
    result.problems.push('в ' + ALLOWLIST + ' нет массива allowedFiles: нужен замороженный набор имён, иначе список может расти');
    return result;
  }
  for (const rawName of data.allowedFiles) {
    if (typeof rawName !== 'string' || rawName.trim() === '') {
      result.problems.push('allowedFiles: имя файла должно быть непустой строкой');
      continue;
    }
    const name = normalizePath(rawName);
    if (result.allowedFiles.has(name)) {
      result.problems.push('allowedFiles: повторяется ' + name);
      continue;
    }
    result.allowedFiles.add(name);
  }
  if (!Array.isArray(data.entries)) {
    result.problems.push('в ' + ALLOWLIST + ' нет массива entries');
    return result;
  }
  for (let index = 0; index < data.entries.length; index += 1) {
    const raw = data.entries[index];
    const prefix = 'entries[' + index + ']';
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      result.problems.push(prefix + ': ожидается объект');
      continue;
    }
    const name = typeof raw.file === 'string' ? normalizePath(raw.file) : '';
    if (!name) {
      result.problems.push(prefix + ': нет имени файла');
      continue;
    }
    if (!Number.isInteger(raw.lines) || raw.lines <= 0) {
      result.problems.push(prefix + ' (' + name + '): lines должен быть целым больше нуля');
      continue;
    }
    if (typeof raw.reason !== 'string' || raw.reason.trim() === '') {
      result.problems.push(prefix + ' (' + name + '): нужна непустая причина');
      continue;
    }
    if (result.entries.has(name)) {
      result.problems.push(prefix + ': повторяется ' + name);
      continue;
    }
    if (!result.allowedFiles.has(name)) {
      result.problems.push('новая запись: ' + name + ' не входит в allowedFiles (список исключений может только сокращаться)');
      continue;
    }
    result.entries.set(name, { file: name, lines: raw.lines, reason: raw.reason.trim() });
  }
  return result;
}

function inspect(root) {
  const allowlist = loadAllowlist(root);
  const files = collectFiles(root);
  const scanned = new Set(files);
  const rows = [];
  const violations = [];
  const allowlisted = [];

  for (const relative of files) {
    const text = readText(path.join(root, relative));
    if (text === null) continue;
    const lines = countLines(text);
    const classes = countExportClasses(text);
    const entry = allowlist.entries.get(relative);
    const messages = [];

    if (entry) {
      if (lines > entry.lines) {
        messages.push('вырос: ' + lines + ' > ' + entry.lines + ' (зафиксировано в списке)');
      }
    } else if (lines > LIMIT) {
      messages.push('длиннее ' + LIMIT + ' строк: ' + lines);
    }
    if (classes > 1) {
      messages.push('больше одного export class: ' + classes);
    }

    if (messages.length > 0) {
      const violation = { file: relative, lines, violation: messages.join('; ') };
      rows.push(violation);
      violations.push(violation);
    } else if (entry) {
      rows.push({ file: relative, lines, violation: 'исключение: в списке до ' + entry.lines });
      allowlisted.push({ file: relative, lines, limit: entry.lines, reason: entry.reason });
    }
  }

  for (const [relative, entry] of allowlist.entries) {
    if (scanned.has(relative)) continue;
    if (isFile(path.join(root, relative))) {
      const violation = { file: relative, lines: null, violation: 'файл вне области проверки: не код или не читается' };
      rows.push(violation);
      violations.push(violation);
      continue;
    }
    const violation = {
      file: relative,
      lines: null,
      violation: 'файл из списка не найден (зафиксировано ' + entry.lines + ' строк)',
    };
    rows.push(violation);
    violations.push(violation);
  }

  for (const problem of allowlist.problems) {
    const violation = { file: allowlist.relative, lines: null, violation: problem };
    rows.push(violation);
    violations.push(violation);
  }

  rows.sort((left, right) => left.file.localeCompare(right.file));
  violations.sort((left, right) => left.file.localeCompare(right.file));
  return { allowlist, files, rows, violations, allowlisted };
}

function printTable(report) {
  if (report.allowlist.exists) {
    console.log(
      'СПИСОК ИСКЛЮЧЕНИЙ: ' + report.allowlist.relative
      + ' (записей ' + report.allowlist.entries.size
      + ', имён ' + report.allowlist.allowedFiles.size + ')',
    );
  } else {
    console.log('СПИСОК ИСКЛЮЧЕНИЙ: ' + report.allowlist.relative + ' отсутствует — исключений нет');
  }
  console.log('ФАЙЛ | СТРОК | НАРУШЕНИЕ');
  if (report.rows.length === 0) {
    console.log('— | — | нарушений нет');
  } else {
    for (const row of report.rows) {
      console.log(row.file + ' | ' + (row.lines === null ? '—' : row.lines) + ' | ' + row.violation);
    }
  }
  console.log(
    'ИТОГО: проверено ' + report.files.length + ' файлов, нарушений '
    + report.violations.length + ', исключений ' + report.allowlisted.length,
  );
  console.log(report.violations.length === 0 ? 'ИТОГ: проверка пройдена' : 'ИТОГ: есть нарушения');
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error('ОШИБКА: ' + error.message);
    usage();
    process.exit(2);
    return;
  }
  if (args.help) {
    usage();
    process.exit(0);
    return;
  }
  const root = path.resolve(args.root === null ? process.cwd() : args.root);
  if (!isDirectory(root)) {
    console.error('ОШИБКА: каталог проекта не найден: ' + root);
    process.exit(2);
    return;
  }

  const report = inspect(root);
  const ok = report.violations.length === 0;

  if (args.json) {
    console.log(JSON.stringify({
      ok,
      root,
      limit: LIMIT,
      allowlist: {
        file: report.allowlist.relative,
        exists: report.allowlist.exists,
        entries: report.allowlist.entries.size,
        allowedFiles: report.allowlist.allowedFiles.size,
      },
      checked: report.files.length,
      violations: report.violations,
      allowlisted: report.allowlisted,
      summary: {
        checked: report.files.length,
        violations: report.violations.length,
        allowlisted: report.allowlisted.length,
      },
    }, null, 2));
  } else {
    printTable(report);
  }

  process.exit(ok ? 0 : 1);
}

main();
