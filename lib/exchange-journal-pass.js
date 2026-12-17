import fs from 'node:fs';
import path from 'node:path';
import { journalStateOf } from './exchange-journal.js';
import {
  LEGACY_DELIVERED_NAME, MIGRATION_MARKER_NAME, readDeliveredMemory, writeMigrationMarker,
} from './exchange-seen-file.js';

  /**
   * Ветки, которые уже отвечают на вопрос «что с письмом»: повтор им не нужен.
   * `stale:backlog` оставлен только для чтения старых журналов: с 0153 сторож
   * эту ветку не пишет — невручённое письмо доставляется, а не списывается окном.
   */
  const ANSWERED_BRANCHES = new Set([
    'delivered', 'rescan:delivered', 'skip:no-wake', 'skip:delivery-off', 'no-session', 'stale:backlog',
  ]);
  export function decisionKey(ctx, row) {
    if (!row || typeof row !== 'object') return '';
    const letter = String(row.letter || '');
    const branch = String(row.branch || '');
    if (!letter || !branch) return '';
    /*
     * 0341: номер попытки входит в ключ только когда он назван. Иначе вторая
     * повторная подача того же письма той же сессии была бы отброшена как
     * дубль первой, и журнал скрыл бы половину эскалаций.
     */
    const attempt = row.attempt === undefined || row.attempt === null ? '' : String(row.attempt);
    return letter + '\u0000' + branch + '\u0000' + String(row.session || '')
      + (attempt === '' ? '' : '\u0000' + attempt);
  }
  /** Запомнить факт строки журнала: чем ответило письмо и какое содержимое доставлено. */
  export function rememberDecision(ctx, row) {
    if (!row || typeof row !== 'object') return;
    const letter = String(row.letter || '');
    const branch = String(row.branch || '');
    if (!letter || !branch) return;
    const branches = ctx.letterBranches.get(letter) || new Set();
    branches.add(branch);
    ctx.letterBranches.set(letter, branches);
    if (branch !== 'delivered' && branch !== 'rescan:delivered') return;
    const sha = typeof row.sha256 === 'string' ? row.sha256.trim() : '';
    if (!sha || ctx.deliveredSha.has(sha)) return;
    ctx.deliveredSha.set(sha, {
      session: String(row.session || ''),
      to: String(row.to || ''),
      at: String(row.at || ''),
      letter,
    });
  }
  /** Есть ли у письма уже ответ в журнале: доставлено, не будит, просрочено, ждёт в ящике. */
  export function answeredLetter(ctx, letter) {
    const branches = ctx.letterBranches.get(String(letter || ''));
    if (!branches) return false;
    for (const branch of branches) if (ANSWERED_BRANCHES.has(branch)) return true;
    return false;
  }
  /** Время проекта — МСК: журнал читают люди и приёмка, а не только машина. */
  export function journalStamp(ctx) {
    return new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString().replace(/Z$/u, '+03:00');
  }
  /** Дописать строку журнала; журнал — доказательство, но не повод уронить проход. */
  export function appendJournal(ctx, row) {
    try {
      const file = ctx.decisionsPathOf();
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, JSON.stringify({ at: journalStamp(), ...row }) + '\n', 'utf8');
      return true;
    } catch {
      return false;
    }
  }
  export function loadDecisions(ctx) {
    if (ctx.decisionsLoaded) return;
    ctx.decisionsLoaded = true;
    let text = '';
    try {
      text = fs.readFileSync(ctx.decisionsPathOf(), 'utf8');
    } catch {
      return;
    }
    for (const line of text.split(/\r?\n/u)) {
      if (!line.trim()) continue;
      try {
        const row = JSON.parse(line);
        const key = decisionKey(ctx, row);
        if (key) ctx.decisionSeen.add(key);
        rememberDecision(ctx, row);
        /* Строка скана переживает перезапуск: watermark и время последнего скана. */
        if (String(row.branch || '') === 'scanned') {
          const stamp = Date.parse(row.at);
          if (Number.isFinite(stamp) && stamp > ctx.lastScanJournalAt) ctx.lastScanJournalAt = stamp;
          const files = Number(row.scanned);
          const mark = row.watermark ? Date.parse(row.watermark) : 0;
          ctx.lastScanWatermark = (Number.isFinite(files) ? Math.trunc(files) : 0)
            + ':' + (Number.isFinite(mark) ? mark : 0);
        }
      } catch {
        /* torn line: the journal is append-only, one bad line must not hide the rest */
      }
    }
  }
  /** Решение по письму: state журнала (scanned/delivered/pending/error) пишется рядом с веткой. */
  export function noteDecision(ctx, row) {
    loadDecisions(ctx);
    const key = decisionKey(ctx, row);
    if (!key || ctx.decisionSeen.has(key)) return false;
    ctx.decisionSeen.add(key);
    const withState = row && typeof row === 'object' && !row.state
      ? { ...row, state: journalStateOf(row.branch) }
      : row;
    rememberDecision(ctx, withState);
    appendJournal(ctx, withState);
    return true;
  }
  /**
   * Строка скана: доказательство, что сторож обошёл ящик, даже когда писем нет.
   *
   * Повторный тик с тем же watermark в пределах минуты строку не пишет — журнал
   * остаётся доказательством, а не логом каждого вздоха.
   */
  export function noteScan(ctx, files, dirs, rootList, atDate) {
    const atMs = atDate instanceof Date && Number.isFinite(atDate.getTime()) ? atDate.getTime() : Date.now();
    let newest = 0;
    for (const item of files) {
      if (item && Number.isFinite(item.mtimeMs) && item.mtimeMs > newest) newest = item.mtimeMs;
    }
    const watermark = newest > 0 ? new Date(newest).toISOString() : '';
    const markKey = files.length + ':' + newest;
    if (ctx.lastScanJournalAt !== 0 && markKey === ctx.lastScanWatermark
      && atMs - ctx.lastScanJournalAt < ctx.SCAN_JOURNAL_MIN_MS) return false;
    ctx.lastScanJournalAt = atMs;
    ctx.lastScanWatermark = markKey;
    return appendJournal(ctx, {
      kind: 'scan',
      branch: 'scanned',
      state: 'scanned',
      watermark,
      scanned: files.length,
      roots: rootList.length,
      boxes: dirs.length,
    });
  }
  export function seenFingerprint(ctx) {
    try { const stats = fs.statSync(ctx.seenPathOf()); return stats.mtimeMs + ':' + stats.size; } catch { return ''; }
  }

  export function loadSeen(ctx, refresh = false) {
    if (ctx.seenLoaded && !refresh) return;
    const stamp = seenFingerprint(ctx);
    if (refresh && ctx.seenLoaded && stamp === ctx.seenStamp) return;
    if (!stamp && refresh && ctx.seenLoaded) {
      if (ctx.seenWarned !== 'absent') { ctx.seenWarned = 'absent'; ctx.warn('обмен: память вручений пропала — оставляю прежнюю'); }
      ctx.seenStamp = '';
      return;
    }
    const primary = ctx.seenPathOf();
    const dir = path.dirname(primary);
    const marker = path.join(dir, MIGRATION_MARKER_NAME);
    const useLegacy = !ctx.seenLoaded && !fs.existsSync(marker);
    const memory = readDeliveredMemory(primary, useLegacy ? path.join(dir, LEGACY_DELIVERED_NAME) : '');
    const seenBefore = ctx.seenLoaded;
    ctx.seenLoaded = true;
    ctx.seenStamp = stamp;
    if (!memory.rows) {
      if (refresh && ctx.seenWarned !== stamp) { ctx.seenWarned = stamp; ctx.warn('обмен: память вручений не прочиталась — оставляю прежнюю'); }
      return;
    }
    let rowsCount = 0;
    for (const [file, mtime] of Object.entries(memory.rows)) {
      if (typeof mtime !== 'number' || !Number.isFinite(mtime)) continue;
      rowsCount += 1;
      if (!(ctx.seen.get(file) >= mtime)) { ctx.seen.set(file, mtime); ctx.seenDirty = true; }
    }
    if (seenBefore && ctx.seen.size !== rowsCount) ctx.seenDirty = true;
    if (useLegacy && memory.hasLegacy) {
      /* Персист и маркер — одна миграция: дальше источник правды только новый файл. */
      saveSeen(ctx);
      writeMigrationMarker(marker);
    } else if (seenBefore && ctx.seenDirty) {
      saveSeen(ctx);
    }
  }

  /** Keep the memory for the next process; a failure must never break a pass. */
  export function saveSeen(ctx) {
    if (!ctx.seenDirty) return;
    ctx.seenDirty = false;
    const newest = [...ctx.seen.entries()].sort((left, right) => right[1] - left[1]).slice(0, ctx.SEEN_LIMIT);
    const file = ctx.seenPathOf();
    const temporary = file + '.' + String(process.pid) + '.tmp';
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(temporary, JSON.stringify(Object.fromEntries(newest)) + '\n', 'utf8');
      fs.renameSync(temporary, file);
      ctx.seenStamp = '*'; /* следующий проход перечитает: чужая запись после нашей не потеряется */
    } catch {
      try {
        fs.rmSync(temporary, { force: true });
      } catch {
        /* the memory is a convenience, not a contract */
      }
    }
  }
