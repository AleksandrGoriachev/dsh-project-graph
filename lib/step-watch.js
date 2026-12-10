/**
 * 0478: детектор записи по факту — теневой снимок дерева.
 *
 * Модуль не меняет решений: он снимает `git status --porcelain` и
 * `git diff --stat` (два вызова), сравнивает снимки и пишет в
 * `docs/.tmp/step-watch.jsonl` пути, которые изменились, но не были
 * разобраны предыдущей командой. Отказов и исключений нет; сбой git —
 * строка в журнале.
 */
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseShellWrites } from './shell-write.js';

export const STEP_WATCH_JOURNAL = 'docs/.tmp/step-watch.jsonl';
export const STEP_WATCH_MAX_ROWS = 500;
const PRODUCT_PREFIXES = ['lib/', 'test/', 'tools/', 'checks/', 'spec/', 'presets/'];
const SERVICE_PREFIXES = ['docs/tasks/', 'docs/.tmp/', 'docs/workflow/', 'node_modules/', '.git/'];

const state = new Map();

/** Сброс памяти снимков между проверками (тесты не наследуют чужие корни). */
export function resetStepWatchState() {
  state.clear();
}

function normalize(value) {
  return String(value || '').replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
}

/** Класс пути в терминах детектора: product, structure, service, outside, other. */
export function classifyTreePath(relative, root = '') {
  const display = normalize(relative);
  if (!display) return 'other';
  if (path.isAbsolute(display) && root) {
    const rel = path.relative(path.resolve(root), path.resolve(display));
    if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return 'outside';
    return classifyTreePath(rel.split(path.sep).join('/'));
  }
  if (display === 'structure' || display.startsWith('structure/')) return 'structure';
  if (PRODUCT_PREFIXES.some((prefix) => display.startsWith(prefix))) return 'product';
  if (SERVICE_PREFIXES.some((prefix) => display === prefix.slice(0, -1) || display.startsWith(prefix))) return 'service';
  return 'other';
}

function git(root, args) {
  const result = spawnSync('git', ['-C', root, ...args], { encoding: 'utf8', timeout: 15000 });
  if (result.error) throw new Error(String(result.error.message || result.error));
  if (result.status !== 0) throw new Error(String(result.stderr || 'git ' + args[0] + ' завершился с кодом ' + result.status).trim());
  return String(result.stdout || '');
}

function statusEntries(porcelain) {
  const entries = [];
  for (const line of String(porcelain || '').split(/\r?\n/u)) {
    if (!line.trim()) continue;
    const status = line.slice(0, 2).trim() || '??';
    const raw = line.slice(3).trim();
    const parts = raw.includes(' -> ') ? raw.split(' -> ') : [raw];
    for (const part of parts) {
      const value = part.trim().replace(/^"(.*)"$/u, '$1');
      if (value) entries.push({ path: normalize(value), status });
    }
  }
  return entries.sort((left, right) => left.path.localeCompare(right.path));
}

/** 0478: содержимое пути снимка — правка внутри нового каталога видна и для `??`. */
function contentHash(base, relative) {
  try {
    const file = path.join(base, relative);
    const stat = fs.statSync(file);
    if (!stat.isFile()) return 'dir';
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return '';
  }
}

/** Снимок дерева: два git-вызова, детерминированный хеш. */
export function snapshotTree(root) {
  const base = path.resolve(String(root || '.'));
  const status = git(base, ['status', '--porcelain', '-uall']);
  const diff = git(base, ['diff', '--stat']);
  const entries = statusEntries(status).map((entry) => ({ ...entry, contentHash: contentHash(base, entry.path) }));
  const hash = crypto.createHash('sha256')
    .update(entries.map((entry) => entry.status + ' ' + entry.path + ' ' + entry.contentHash).join('\n'))
    .update('\n' + diff.trim())
    .digest('hex');
  return { root: base, hash, entries, diffStat: diff.trim() };
}

/** Дельта двух снимков: добавленные, изменённые и исчезнувшие пути. */
export function diffSnapshots(before, after) {
  const left = new Map((before && before.entries ? before.entries : [])
    .map((entry) => [entry.path, entry.status + '\u0000' + (entry.contentHash || '')]));
  const right = new Map((after && after.entries ? after.entries : [])
    .map((entry) => [entry.path, entry.status + '\u0000' + (entry.contentHash || '')]));
  const changes = [];
  for (const [item, signature] of right) {
    if (!left.has(item) || left.get(item) !== signature) {
      changes.push({ path: item, status: signature.split('\u0000')[0], class: classifyTreePath(item) });
    }
  }
  for (const item of left.keys()) {
    if (!right.has(item)) changes.push({ path: item, status: 'deleted', class: classifyTreePath(item) });
  }
  return changes.sort((a, b) => a.path.localeCompare(b.path));
}

/** Разобранные пути предыдущей команды: её операции — ожидаемые изменения. */
function expectedPathsOf(command, cwd, root) {
  if (!command) return [];
  try {
    const parsed = parseShellWrites(command, { cwd, root });
    return (parsed.operations || []).map((operation) => normalize(path.relative(root, operation.target)))
      .filter((item) => item && item !== '..' && !item.startsWith('../'));
  } catch {
    return [];
  }
}

function matchesExpected(item, expected) {
  return expected.some((value) => value === item || item.startsWith(value + '/'));
}

export function journalPath(root) {
  return path.join(path.resolve(String(root || '.')), STEP_WATCH_JOURNAL);
}

/** Чтение журнала: битые строки пропускаются, файла нет — пустой список. */
export function readJournal(root) {
  try {
    const text = fs.readFileSync(journalPath(root), 'utf8');
    return text.split(/\r?\n/u).filter((line) => line.trim()).flatMap((line) => {
      try {
        const row = JSON.parse(line);
        return row && typeof row === 'object' && !Array.isArray(row) ? [row] : [];
      } catch {
        return [];
      }
    });
  } catch {
    return [];
  }
}

/** Атомарная запись с ротацией до STEP_WATCH_MAX_ROWS строк. */
export function appendJournal(root, row) {
  const file = journalPath(root);
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const rows = readJournal(root);
    rows.push(row);
    const kept = rows.slice(Math.max(0, rows.length - STEP_WATCH_MAX_ROWS));
    const body = kept.map((item) => JSON.stringify(item)).join('\n') + '\n';
    const temporary = file + '.' + String(process.pid) + '.tmp';
    try {
      fs.writeFileSync(temporary, body, 'utf8');
      fs.renameSync(temporary, file);
    } catch {
      fs.writeFileSync(file, body, 'utf8');
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Шаг теневого контроля: снимок сейчас, дельта с прошлого раза, журнал.
 * Никогда не бросает; результат — факт, а не решение.
 */
export function stepWatchPre({ root, command, cwd, now = new Date() } = {}) {
  const base = path.resolve(String(root || cwd || '.'));
  const at = now instanceof Date && Number.isFinite(now.getTime()) ? now.toISOString() : new Date().toISOString();
  try {
    const snapshot = snapshotTree(base);
    const result = { snapshot, unexpected: [], logged: false, error: null };
    const previous = state.get(base);
    if (previous) {
      const delta = diffSnapshots(previous.snapshot, snapshot);
      const expected = expectedPathsOf(previous.command, previous.cwd || base, base);
      const unexpected = delta.filter((item) => (item.class === 'product' || item.class === 'structure')
        && !matchesExpected(item.path, expected));
      if (unexpected.length > 0) {
        const classes = {};
        for (const item of unexpected) classes[item.path] = item.class;
        result.logged = appendJournal(base, {
          at,
          command: previous.command || '',
          attribution: 'previous-command',
          unexpectedPaths: unexpected.map((item) => item.path),
          classes,
          /*
           * R2: авторство не угадываем. Путь не покрыт разобранными операциями
           * предыдущей команды — это подозрение, а не обвинение.
           */
          suspected: true,
        });
      }
      result.unexpected = unexpected;
    }
    state.set(base, { snapshot, command: String(command || ''), cwd: path.resolve(String(cwd || base)) });
    return result;
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    appendJournal(base, { at, command: String(command || ''), error: message });
    return { snapshot: null, unexpected: [], logged: false, error: message };
  }
}
