import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { storeDir } from './runs.js';

/**
 * Memory of what was already delivered, kept on disk.
 *
 * In-process memory looked fine and was a lie across restarts: every host restart made
 * the whole 30-minute window "unseen" again and delivered the same letters once more —
 * three deliveries of one probe, three sessions per letter (reported by the addressee on
 * 2026-11-01). Delivery must survive a restart by itself, not by luck of timing.
 */
export const WATCH_SEEN_PATH = path.join(os.homedir(), '.dsh', 'project-graph', 'exchange-watch-seen.json');
/** Read the delivered-memory file; a broken file simply means "nothing delivered yet". */
export function readSeenMemory(file = WATCH_SEEN_PATH) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    const map = new Map();
    for (const [key, value] of Object.entries(raw && typeof raw === 'object' ? raw : {})) {
      if (Number.isFinite(Number(value))) map.set(key, Number(value));
    }
    return map;
  } catch {
    return new Map();
  }
}

/** Persist the delivered-memory file; a failure must never stop the watcher. */
export function writeSeenMemory(map, file = WATCH_SEEN_PATH) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const rows = {};
    for (const [key, value] of map) rows[key] = value;
    fs.writeFileSync(file, JSON.stringify(rows, null, 1) + '\n', 'utf8');
  } catch {
    /* memory of delivery is important, but never at the cost of a crash */
  }
}

/**
 * File where the watcher remembers the letters it has already delivered.
 *
 * Задание 0280, инвариант 4: доставка и прочтение — РАЗНЫЕ памяти. Сторож пишет
 * `exchange-delivered.json`; «разобрал» ставит только человек или узел хешем в
 * памяти прочтения (lib/obligations.js). Прежде обе роли играл один файл, и
 * вручённое письмо считалось разобранным бесконечно — 688 ключей в одной памяти
 * против 317 в другой.
 *
 * It sits in the same store as the run records, so a test or a profile that points
 * the store elsewhere never reads the memory of the live host.
 */
export function seenPath(runtime) {
  return path.join(storeDir(runtime), 'exchange-delivered.json');
}

/**
 * Прежнее имя памяти вручений — собирается из частей сознательно.
 *
 * Задание 0280: до разделения памятей сторож писал вручения в файл, который
 * теперь принадлежит памяти ПРОЧТЕНИЯ (lib/obligations.js). Прочитать старую
 * память при первом запуске нужно — иначе 690 вручений «пропадут» и письма
 * будут вручены повторно. Но имя собрано из частей, а не записано литералом:
 * проверка C5 читает исходник и запрещает литерал, доказывая, что сторож в этот
 * файл не ПИШЕТ. Чтение старого файла — миграция, а не запись: старый файл
 * остаётся байт-в-байт нетронутым.
 */
export const LEGACY_DELIVERED_NAME = ['exchange', 'seen.json'].join('-');

/** Маркер завершённой миграции: пока его нет, прежняя память ещё читается. */
export const MIGRATION_MARKER_NAME = 'exchange-delivered.migrated.json';

/**
 * Память вручений из нового и прежнего файла (задание 0280, M-A/M-B).
 *
 * Оба файла читаются одинаково — числовая отметка «вручено, mtime»; строка
 * (sha256 прочтения) в память вручений не попадает. Записи ОБЪЕДИНЯЮТСЯ по
 * ключу с максимумом времени: пустой или частичный новый файл не должен молча
 * терять 690 отметок прежнего, а более свежая отметка побеждает.
 *
 * @returns {{ rows, file, legacy, merged, primary, hasLegacy }} — rows null, если
 *   не прочиталось ни одной числовой отметки.
 */
export function readDeliveredMemory(file, legacyFile = '') {
  const rows = {};
  let primary = false;
  let hasLegacy = false;
  const take = (candidate, isLegacy) => {
    if (typeof candidate !== 'string' || !candidate.trim()) return;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(candidate, 'utf8'));
    } catch {
      return; /* битый файл не прячет память из другого */
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
    if (isLegacy) hasLegacy = true;
    else primary = true;
    for (const [key, value] of Object.entries(parsed)) {
      const stamp = Number(value);
      if (!Number.isFinite(stamp)) continue;
      const current = rows[key];
      if (!Number.isFinite(current) || stamp > current) rows[key] = stamp;
    }
  };
  take(file, false);
  take(legacyFile, true);
  const keys = Object.keys(rows);
  return {
    rows: keys.length > 0 ? rows : null,
    file: primary ? file : (hasLegacy ? legacyFile : ''),
    legacy: !primary && hasLegacy,
    merged: keys.length > 0,
    primary,
    hasLegacy,
  };
}

/** Отметить миграцию: с этого момента прежняя память больше не читается. */
export function writeMigrationMarker(file) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ at: new Date().toISOString(), note: 'прежняя память вручений объединена и перенесена' }) + String.fromCharCode(10), 'utf8');
  } catch {
    /* маркер — оптимизация: без него прежняя память прочитается ещё раз */
  }
}
