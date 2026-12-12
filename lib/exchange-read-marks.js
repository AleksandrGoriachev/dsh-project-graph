import fs from 'node:fs';
import path from 'node:path';
import { parseMessage, letterSha256 } from './exchange-io.js';
import { PENDING_READ_ESCALATION_MAX, PENDING_READ_ESCALATION_WINDOW_MS, pendingReadKey, readPendingRead, writePendingRead } from './exchange-pending.js';
import { markExchangeSeen, SEEN_FILE } from './obligations.js';
import { storeDir as projectStoreDir } from './store.js';
import { normalizeWakeStatus } from './exchange-wake.js';

  /** Строки памяти ПРОЧТЕНИЯ (sha256) из склада проекта; битый файл — пустая карта. */
  export function readReadMarkRows(ctx, root) {
    try {
      const file = path.join(projectStoreDir(String(root == null ? '' : root)), SEEN_FILE);
      const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  /**
   * 0341: письмо уже отмечено seen (память прочтения), то есть разобрано раньше.
   *
   * Отметка адресует содержимое (0322), поэтому сравнивается и прямой путь, и
   * sha256 любой отмеченной копии. Числовая отметка вручения прочтением не
   * считается — памяти прочтения принадлежат только sha256.
   */
  export function letterMarkedSeen(ctx, entry, sha256) {
    const rows = readReadMarkRows(ctx, entry && entry.root);
    const direct = rows[path.resolve(String(entry && entry.letter ? entry.letter : ''))];
    if (typeof direct === 'string' && /^[0-9a-f]{64}$/iu.test(direct)) return true;
    const wanted = String(sha256 || '').toLowerCase();
    if (!wanted) return false;
    for (const value of Object.values(rows)) {
      if (typeof value === 'string' && value.toLowerCase() === wanted) return true;
    }
    return false;
  }

  /**
   * 0341: письмо пора подать повторно?
   *
   * Право на эскалацию узкое и проверяется по фактам:
   *   1. запись pending-read простояла окно PENDING_READ_ESCALATION_WINDOW_MS;
   *   2. это ответ (Status: answer) — request/question идут прежним путём;
   *   3. вручение доказано журналом решений (delivered с тем же sha256): запись
   *      без вручения закрывается прежним TTL, а не поднимает адресата;
   *   4. письмо не отмечено seen и не разобрано (markPendingRead снял запись);
   *   5. попыток меньше предела PENDING_READ_ESCALATION_MAX.
   *
   * @returns кандидат или null.
   */
  export function escalationCandidate(ctx, entry, nowMs) {
    const attempts = Number.isFinite(Number(entry.attempts)) ? Math.trunc(Number(entry.attempts)) : 0;
    if (attempts >= PENDING_READ_ESCALATION_MAX) return null;
    /*
     * 0343: неудачная отправка назначает окно повтора (retryAt) — следующая
     * попытка не раньше RETRY_AFTER_MS, как у первого вручения. Успешная
     * подача retryAt не оставляет, и окно считается прежним — от времени
     * последней попытки (at).
     */
    const retryStamp = Date.parse(String(entry.retryAt || ''));
    const stamp = Date.parse(entry.at);
    if (Number.isFinite(retryStamp)) {
      if (nowMs < retryStamp) return null;
    } else if (!Number.isFinite(stamp) || nowMs - stamp <= PENDING_READ_ESCALATION_WINDOW_MS) {
      return null;
    }
    const letter = path.resolve(entry.letter);
    let text;
    try {
      text = fs.readFileSync(letter, 'utf8');
    } catch {
      return null;
    }
    const message = parseMessage(text, letter);
    if (!message || normalizeWakeStatus(message.status) !== 'answer') return null;
    const sha256 = String(entry.sha256 || letterSha256(text)).toLowerCase();
    /* Вручение — факт журнала, а не догадка по записи памяти. */
    if (!ctx.deliveredSha.has(sha256)) return null;
    if (letterMarkedSeen(ctx, entry, sha256)) return null;
    return { entry, letter, text, message, sha256, attempts };
  }

  /**
   * 0343: закрыть по TTL отдельные записи сессии, у которой есть письмо в эскалации.
   *
   * markPendingRead снимает ВСЕ записи сессии и вместе с ними унёс бы письмо,
   * которое как раз подаётся повторно. Поэтому такие записи закрываются
   * посегментно — тем же путём отметки прочтения (sha256), что и markPendingRead.
   * Перед записью память перечитывается: закрываем только то, что ещё есть.
   */
  export function closePendingReadEntries(ctx, targets) {
    const closing = new Set();
    for (const entry of targets) {
      try {
        const result = markExchangeSeen({ root: entry.root, paths: [path.resolve(entry.letter)] });
        if (result && Number(result.marked) > 0) closing.add(pendingReadKey(entry));
      } catch {
        /* the next tick tries again */
      }
    }
    if (closing.size === 0) return 0;
    const fresh = readPendingRead(ctx.runtime);
    writePendingRead(ctx.runtime, fresh.filter((entry) => !closing.has(pendingReadKey(entry))));
    return closing.size;
  }
