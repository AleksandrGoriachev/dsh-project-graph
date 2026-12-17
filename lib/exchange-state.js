/**
 * 0487: единый факт прочтения обмена.
 *
 * Хранилища одного корня лежат рядом (`<store>/exchange-seen.json`). Прочтение
 * письма — это sha256-отметка хотя бы в одном хранилище, которое смотрит тот же
 * ящик. Числовые отметки доставки остаются доставкой и прочтением не являются.
 * Временное хранилище не должно смотреть чужой (внешний) ящик.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const SEEN_FILE = 'exchange-seen.json';

/** Канонизация пути ящика/письма для сравнения (лексическая, без симлинков). */
export function normalizeBox(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  return text ? path.resolve(text) : '';
}

function inside(parent, child) {
  const relative = path.relative(parent, child);
  return relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative));
}

function hasSeenFile(dir) {
  try {
    return fs.statSync(path.join(dir, SEEN_FILE)).isFile();
  } catch {
    return false;
  }
}

function listDirs(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isDirectory())
      .map((entry) => path.join(dir, entry.name));
  } catch {
    return [];
  }
}

/**
 * Каталоги-хранилища рядом с текущим. Если сам аргумент — хранилище, берётся оно
 * и его соседи; если это каталог-контейнер, берутся его дочерние хранилища.
 */
export function siblingStores(storeRoot, box) {
  const base = normalizeBox(storeRoot);
  if (!base) return [];
  const target = box ? normalizeBox(box) : '';
  const keep = (dir) => hasSeenFile(dir) && path.basename(dir) !== 'runs'
    && (!target || Object.keys(markerRows(dir, target)).length > 0);
  if (hasSeenFile(base)) {
    const parent = path.dirname(base);
    return [base, ...listDirs(parent).filter((dir) => path.resolve(dir) !== base && keep(dir))]
      .filter((dir) => !target || dir === base || Object.keys(markerRows(dir, target)).length > 0);
  }
  return listDirs(base).filter(keep);
}

/** Полные строки СВОЕГО файла (numeric/legacy сохраняются); union — только чтение. */
export function readOwnSeenRows(storeRoot) {
  const dir = normalizeBox(storeRoot);
  return dir ? readSeenFile(dir) : {};
}

/** Прочитать один seen-файл; битый/чужой файл — пустая карта, без исключения. */
function readSeenFile(dir) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(dir, SEEN_FILE), 'utf8'));
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
  } catch {
    return {};
  }
}

export function isReadMarker(value) {
  return typeof value === 'string' && /^[0-9a-f]{64}$/iu.test(value);
}

function markerRows(dir, box) {
  const target = box ? normalizeBox(box) : '';
  const rows = {};
  for (const [key, value] of Object.entries(readSeenFile(dir))) {
    if (!isReadMarker(value)) continue;
    const letter = normalizeBox(key);
    if (!letter) continue;
    if (target && !inside(target, letter)) continue;
    rows[letter] = String(value).toLowerCase();
  }
  return rows;
}

/**
 * Объединённые sha256-отметки: путь письма → маркер. Без box — все отметки
 * соседних хранилищ (для чтения общим сканером), с box — только письма ящика.
 */
export function readSeenRows({ storeRoot, box } = {}) {
  const rows = {};
  for (const dir of siblingStores(storeRoot, box)) {
    Object.assign(rows, markerRows(dir, box));
  }
  return rows;
}

/** Set путей писем этого ящика, прочитанных хотя бы в одном хранилище. */
export function readSeenUnion({ storeRoot, box } = {}) {
  return new Set(Object.keys(readSeenRows({ storeRoot, box })));
}

/** Диагностика: какие хранилища действительно смотрят ящик и сколько у них отметок. */
export function storesWatchingBox({ storeRoot, box } = {}) {
  const target = normalizeBox(box);
  if (!target) return [];
  const rows = [];
  for (const dir of siblingStores(storeRoot, target)) {
    const markers = Object.keys(markerRows(dir, target)).length;
    if (markers > 0) rows.push({ dir, markers });
  }
  return rows;
}

function tempRoots() {
  const values = [os.tmpdir(), '/tmp', '/var/tmp'];
  return [...new Set(values.map((value) => normalizeBox(value)).filter(Boolean))];
}

/**
 * Временное хранилище не смотрит ящик вне своего корня. Обычный корень — смотрит.
 */
export function shouldWatchBox({ root, box } = {}) {
  const rootPath = normalizeBox(root);
  const boxPath = normalizeBox(box);
  if (!rootPath || !boxPath) return false;
  const temp = tempRoots().find((candidate) => inside(candidate, rootPath));
  if (!temp) return true;
  /* Временный корень: разрешён свой корень и штатные соседи в его родителе. */
  if (rootPath === temp) return inside(rootPath, boxPath);
  return inside(rootPath, boxPath) || inside(path.dirname(rootPath), boxPath);
}
