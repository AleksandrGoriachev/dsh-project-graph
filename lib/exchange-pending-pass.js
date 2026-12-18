import fs from 'node:fs';
import path from 'node:path';
import { parseMessage } from './exchange-io.js';
import { freshnessOf, letterSha256, sendViaHandle, withTimeout } from './exchange-io.js';
import { PENDING_READ_ESCALATION_MAX, PENDING_READ_TTL_MS, markPendingRead, pendingReadKey, readPendingRead, writePendingRead } from './exchange-pending.js';
import { normalizePath } from './live.js';
import { toArchivedSet } from './exchange-archive.js';
import { normalizeWakeStatus, wakeDecision } from './exchange-wake.js';
import { buildWakeDigest } from './exchange-wake-queue.js';
import { foreignSession } from './exchange-guard.js';
/* 0740: строгий id сессии вместо «[object Object]» из объекта session. */
import { addressIdOf, isValidAddressId } from './session-address.js';

  /**
   * 0314/0341/0343: разбор памяти «вручено, но не обработано».
   *
   * Запись старше PENDING_READ_TTL_MS закрывается прежним TTL-fallback (письмо
   * отмечается прочитанным), ЕСЛИ по ней не положена повторная подача: право на
   * эскалацию проверяет escalationCandidate. Сессия, у которой есть письмо к
   * повторной подаче, не закрывается этим тиком целиком: markPendingRead снимает
   * ВСЕ её записи, и эскалация иначе потеряла бы своё письмо. Записи этой же
   * сессии без кандидата (0343) закрываются посегментно — они TTL не пересидели.
   *
   * @returns Массив кандидатов на повторную подачу (решение принимает runPass).
   */
  export function applyPendingReadTtl(ctx, atDate) {
    const entries = readPendingRead(ctx.runtime);
    if (entries.length === 0) return [];
    const moment = atDate instanceof Date && Number.isFinite(atDate.getTime()) ? atDate : ctx.clockNow();
    const nowMs = moment.getTime();
    const due = [];
    const candidateKeys = new Set();
    for (const entry of entries) {
      const candidate = ctx.escalationCandidate(entry, nowMs);
      if (!candidate) continue;
      due.push(candidate);
      candidateKeys.add(pendingReadKey(entry));
    }
    const escalating = new Set(due.map((candidate) => candidate.entry.session));
    const stale = new Set();
    const staleOwn = [];
    for (const entry of entries) {
      const stamp = Date.parse(entry.at);
      if (!(Number.isFinite(stamp) && nowMs - stamp > PENDING_READ_TTL_MS)) continue;
      if (!escalating.has(entry.session)) {
        stale.add(entry.session);
        continue;
      }
      /*
       * 0343: запись без кандидата закрывается сама — чужое письмо в эскалации
       * её больше не держит.
       */
      if (!candidateKeys.has(pendingReadKey(entry))) staleOwn.push(entry);
    }
    for (const session of stale) {
      try {
        markPendingRead({ runtime: ctx.runtime, sessionId: session, now: nowMs });
      } catch {
        /* the next tick tries again */
      }
    }
    if (staleOwn.length > 0) ctx.closePendingReadEntries(staleOwn);
    return due;
  }
  /**
   * 0341: повторная подача answer адресату.
   *
   * Те же лимиты, что у первого вручения (createWakeThrottle, задания 0283/0284):
   * отказ — строка skip:cooldown, попытка НЕ расходуется и повторяется следующим
   * тиком. Доставка идёт в ту же сессию, которой письмо было вручено (запись
   * pending-read её называет): повтор не изобретает адресата.
   *
   * Видимость: delivered:escalation с номером попытки в журнале решений, запись
   * pending-read обновляется (at и attempts), чтобы следующее окно отсчитывалось
   * от последней попытки, а дайджест называет повторную подачу по-русски.
   *
   * 0343: отказ отправки (нет живой сессии/транспорта) — тоже попытка: attempts
   * растёт, at обновляется, retryAt держит повтор не чаще RETRY_AFTER_MS. Отказ
   * лимита (skip:cooldown) попытку не тратит. Запись пишется только после
   * перечитывания: обработанное во время отправки не воскрешается.
   *
   * @returns Список вручённых повторно (для счётчика прохода).
   */
  export async function escalatePendingReads(ctx, due, at, context = {}) {
    const deliveredRows = [];
    if (!Array.isArray(due) || due.length === 0) return deliveredRows;
    const archived = toArchivedSet(context.archived);
    const dirs = Array.isArray(context.dirs) ? context.dirs : [];
    const list = ctx.liveAgents();
    const nowMs = at.getTime();
    const entries = readPendingRead(ctx.runtime);
    /*
     * 0453: активность журнала по корню адресата — один раз на тик. Повторная
     * подача идёт в ту же сессию из записи pending-read; если она простаивает,
     * живость доказывает mtime её журнала, а не флаг running.
     */
    const activityByRoot = new Map();
    const activityOfRoot = (root) => {
      const key = String(root || '');
      if (!key) return new Map();
      if (!activityByRoot.has(key)) {
        let journal = new Map();
        try { journal = ctx.activityFor(key, { now: nowMs }); } catch { journal = new Map(); }
        activityByRoot.set(key, journal);
      }
      return activityByRoot.get(key);
    };
    /*
     * 0343 (R1): не снимок «что было до await». Пока идёт отправка, письмо могут
     * обработать; пишется только то, что перечитано после отправки и ещё не seen.
     * Ключ — сессия и письмо; значение — учтённая попытка.
     */
    const updates = new Map();
    for (const candidate of due) {
      const key = normalizePath(candidate.entry.letter);
      const entry = entries.find((item) => item.session === candidate.entry.session
        && normalizePath(item.letter) === key);
      /* Обработано между чтением памяти и эскалацией — повторной подачи нет. */
      if (!entry) continue;
      const attempts = Number.isFinite(Number(entry.attempts)) ? Math.trunc(Number(entry.attempts)) : 0;
      if (attempts >= PENDING_READ_ESCALATION_MAX) continue;
      const letter = path.resolve(entry.letter);
      let text;
      try {
        text = fs.readFileSync(letter, 'utf8');
      } catch {
        continue;
      }
      const message = parseMessage(text, letter);
      if (!message || normalizeWakeStatus(message.status) !== 'answer') continue;
      const boxDir = dirs.find((dir) => normalizePath(letter).startsWith(normalizePath(dir)))
        || path.dirname(letter);
      const relative = path.relative(boxDir, letter).split(path.sep).join('/');
      const sessionId = String(entry.session || '');
      /*
       * 0738: повторная подача проверяет, что сессия принадлежит корню адресата.
       * Чужая — не отправляем и снимаем запись pending (иначе повтор вечен);
       * cwd неизвестен или root пуст — прежнее поведение.
       */
      const guard = foreignSession(sessionId, entry.root, ctx.options);
      if (guard.foreign) {
        updates.set(pendingReadKey(entry), { remove: true });
        ctx.noteDecision({
          box: boxDir,
          letter: relative,
          to: message.to,
          participant: message.to,
          root: entry.root,
          ...(sessionId ? { session: sessionId } : {}),
          branch: 'skip:foreign-session',
          cause: 'чужая сессия: cwd ' + guard.cwd + ' вне корня ' + entry.root,
          status: 'answer',
        });
        continue;
      }
      const handle = isValidAddressId(sessionId)
        ? list.find((agent) => agent && addressIdOf(agent) === sessionId) || null
        : null;
      const busy = Boolean(handle && handle.running === true);
      const decision = wakeDecision({
        status: message.status,
        path: relative,
        from: message.from,
        subject: message.subject,
      }, { self: message.to, idle: !busy, inTurn: busy, throttled: false, processAnswers: true });
      if (!decision.wake) {
        ctx.noteDecision({
          box: boxDir,
          letter: relative,
          to: message.to,
          participant: message.to,
          root: entry.root,
          ...(sessionId ? { session: sessionId } : {}),
          branch: decision.cause,
          cause: decision.cause,
          status: 'answer',
          attempt: attempts + 1,
        });
        continue;
      }
      const threadKey = message.thread || path.dirname(relative);
      const limit = typeof ctx.wakeThrottle.fits === 'function'
        ? ctx.wakeThrottle.fits(boxDir, threadKey, nowMs)
        : ctx.wakeThrottle.allow(boxDir, threadKey, nowMs);
      if (!limit.allowed) {
        ctx.noteDecision({
          box: boxDir,
          letter: relative,
          to: message.to,
          participant: message.to,
          root: entry.root,
          ...(sessionId ? { session: sessionId } : {}),
          branch: 'skip:cooldown',
          cause: 'skip:cooldown',
          status: 'answer',
          attempt: attempts + 1,
          limit: limit.limit,
          waitMs: limit.waitMs,
        });
        continue;
      }
      const attemptNo = attempts + 1;
      if (archived.has(sessionId)) {
        updates.set(pendingReadKey(entry), {
          attempts: attemptNo,
          at: new Date(nowMs).toISOString(),
          retryAt: new Date(nowMs + ctx.retryAfterMs).toISOString(),
        });
        ctx.noteDecision({
          box: boxDir,
          letter: relative,
          to: message.to,
          participant: message.to,
          root: entry.root,
          session: sessionId,
          branch: 'skip:archived',
          cause: 'сессия адресата в архиве — повторная подача её не поднимает',
          status: 'answer',
          attempt: attemptNo,
        });
        continue;
      }
      const digest = buildWakeDigest([{
        path: relative,
        file: letter,
        from: message.from,
        subject: message.subject,
        status: message.status,
        escalation: { attempt: attemptNo, max: PENDING_READ_ESCALATION_MAX },
      }]);
      let handed = false;
      let failure = '';
      if (handle) {
        /* Активность спрашиваем только когда она нужна: занятой сессии флаг не мешает. */
        const journal = handle.running === false ? activityOfRoot(entry.root) : null;
        const attempt = await sendViaHandle(handle, digest, {
          timeoutMs: ctx.deliveryTimeoutMs,
          ...freshnessOf(journal ? journal.get(sessionId) : null, nowMs),
        });
        if (attempt.ok) {
          handed = true;
        } else {
          failure = 'служба агентов отвергла все формы: '
            + (attempt.errors.length > 0 ? attempt.errors.join(' | ') : 'нет подходящего способа');
        }
      }
      if (!handed) {
        const controller = ctx.getSessionController();
        if (controller && sessionId && typeof controller.prompt === 'function') {
          try {
            const bridge = typeof AbortController === 'function' ? new AbortController() : null;
            await withTimeout(
              controller.prompt(
                {
                  sessionId,
                  content: [{ type: 'text', text: digest }],
                  mode: 'queue',
                  requestId: 'exchange-escalation:' + relative,
                },
                bridge ? bridge.signal : undefined,
              ),
              ctx.deliveryTimeoutMs,
              'повторная доставка в сессию адресата',
            );
            handed = true;
          } catch (error) {
            failure = 'повторная доставка в сессию адресата не удалась: '
              + (error && error.message ? error.message : error);
          }
        }
      }
      if (!handed) {
        /*
         * 0343 (R6): отказ отправки — это ПОПЫТКА, а не «ждать следующего тика».
         * Счётчик растёт, время попытки обновляется (TTL не закрывает письмо,
         * пока ждём окно повтора), а retryAt держит повтор RETRY_AFTER_MS, как у
         * первого вручения. Иначе отказ повторялся каждый тик (4 с) без backoff.
         */
        updates.set(pendingReadKey(entry), {
          attempts: attemptNo,
          at: new Date(nowMs).toISOString(),
          retryAt: new Date(nowMs + ctx.retryAfterMs).toISOString(),
        });
        ctx.noteDecision({
          box: boxDir,
          letter: relative,
          to: message.to,
          participant: message.to,
          root: entry.root,
          ...(sessionId ? { session: sessionId } : {}),
          branch: 'no-session',
          cause: failure || 'живой сессии адресата нет — повторная подача ждёт',
          status: 'answer',
          attempt: attemptNo,
        });
        continue;
      }
      updates.set(pendingReadKey(entry), {
        attempts: attemptNo,
        at: new Date(nowMs).toISOString(),
        retryAt: '',
      });
      ctx.noteDecision({
        box: boxDir,
        letter: relative,
        to: message.to,
        participant: message.to,
        root: entry.root,
        ...(sessionId ? { session: sessionId } : {}),
        branch: 'delivered:escalation',
        cause: 'delivered:escalation',
        status: 'answer',
        attempt: attemptNo,
        maxAttempts: PENDING_READ_ESCALATION_MAX,
        sha256: String(entry.sha256 || letterSha256(text)).toLowerCase(),
      });
      ctx.wakeThrottle.mark(boxDir, threadKey, nowMs);
      deliveredRows.push({ label: message.to, file: relative, target: sessionId, reason: 'escalation' });
    }
    /*
     * 0343 (R1): память перечитывается ПОСЛЕ отправки. Пишутся только записи,
     * которые ещё существуют и не отмечены прочитанными: снимок до await
     * воскрешал письмо, обработанное в момент отправки (markProcessed), и оно
     * подавалось повторно. Записи, появившиеся за время отправки, сохраняются.
     */
    if (updates.size > 0) {
      const fresh = readPendingRead(ctx.runtime);
      const kept = [];
      let changed = false;
      for (const item of fresh) {
        if (ctx.letterMarkedSeen(item, item.sha256)) {
          /* Обработано, пока шла отправка: не воскрешаем и не пишем. */
          changed = true;
          continue;
        }
        const update = updates.get(pendingReadKey(item));
        if (update) {
          if (update.remove) {
            /* 0738: чужая сессия — запись снимается, а не обновляется. */
            changed = true;
            continue;
          }
          item.attempts = update.attempts;
          item.at = update.at;
          if (update.retryAt) item.retryAt = update.retryAt;
          else delete item.retryAt;
          changed = true;
        }
        kept.push(item);
      }
      if (changed) writePendingRead(ctx.runtime, kept);
    }
    return deliveredRows;
  }
