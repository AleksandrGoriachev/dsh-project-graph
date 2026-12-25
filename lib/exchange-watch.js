/**
 * The exchange box is a relation, not a file dump: a message written into
 * `coordination/threads` must reach a reader.
 *
 * Until now the panel only *read* the box (the client refreshes it on a timer), and
 * the host woke an addressee only inside a scheduled critic run. So an answer written
 * by a person or an agent sat in the folder and nobody in the other workspace learned
 * about it — the customer saw exactly that: "твой ответ не разбудил агента в workflow".
 *
 * This watcher closes that gap. Rules, taken from the customer's schema
 * (`coordination/SCHEMA-wake-last-active-session.md`):
 *   1. the addressee is the LAST ACTIVE session of the addressee workspace, by the
 *      time of the last journal write, not by `createdAt` and not by list order;
 *   2. no live session of that workspace means the node is started there with the
 *      message as its prompt (`wakeSpawn`). It is ON by default — a sleeping node must
 *      be woken, and only an explicit false in config, env or profile turns it off
 *      (the decision and its source are written to telemetry, задание 0150);
 *   3. nothing is invented about the message: the wake carries the path, the header
 *      fields and the demand to open the file and answer through `Reply-To`.
 *   4. доставка и прочтение — РАЗНЫЕ записи (задание 0280). The delivered-memory
 *      (`exchange-delivered.json`) is written only after a real hand-over —
 *      `followup`/`send`/`sendMessage`, `controller.prompt` or a spawned session — и
 *      НЕ означает «прочитано». «Разобрал» ставит только явная sha256-отметка в
 *      памяти прочтения (lib/obligations.js, `markExchangeSeen`); числовая
 *      отметка вручения прочтением не считается и ложной не снимается, пока
 *      вручение не доказано журналом. A letter left in
 *      the box (no live session, `wakeSpawn` off, an unaccepted folder, a branch
 *      inside its retry window) stays pending, names its reason in the decision
 *      journal, and is delivered at the first opportunity however old it is. Age is
 *      not a limit: `stale:backlog` is not written for an undelivered letter.
 *   5. долг будит (задания 0283/0285), а ответ — доставляется для обработки
 *      (задание 0314). Письмо, создающее непрочитанный долг чтения — request,
 *      question, proposal, report, invitation, info и любой необъявленный
 *      статус, — поднимает адресата. Письмо-реакция ack/agreed/rejected/declined/
 *      unknown/пустой статус заявку ЗАКРЫВАЕТ и долга чтения не создаёт: оно не
 *      будит (принятые 0081/0111 C5, причина skip:no-wake). Ответ (answer) тоже не
 *      создаёт долга чтения (shouldWake не меняется), но содержит информацию для
 *      адресата, поэтому сторож доставляет его для ОБРАБОТКИ (context.processAnswers)
 *      и ставит «прочитано» только после хода адресата. Не будят также письмо от
 *      самого адресата (skip:self) и уже вручённое содержимое. Сдерживают не
 *      отказы по статусу, а занятость
 *      адресата (skip:in-turn/skip:active — письмо ждёт освобождения, а не
 *      теряется) и два лимита: ветка — раз в 60 с (WAKE_BRANCH_COOLDOWN_MS), ящик —
 *      строго раз в 120 с по времени последнего пробуждения
 *      (WAKE_BOX_LIMIT/WAKE_BOX_WINDOW_MS): после любого mark() ящик закрыт на
 *      120 с независимо от ветки (0284).
 *
 * The watcher never parses message bodies and never comments on their content.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chooseDeliveryTarget, deliveryVerdict, mayAutoMarkRead } from './exchange-delivery-target.js';
import {
  presenceAsPick, presenceForLetterBox, presenceLiveCheck, presenceTarget,
  readSessionPresence, writeSessionPresence,
} from './exchange-presence.js';
import { makeExchangeWarn } from './exchange-log.js';
import {
  LEGACY_DELIVERED_NAME, MIGRATION_MARKER_NAME, readDeliveredMemory, seenPath, writeMigrationMarker,
} from './exchange-seen-file.js';
import {
  PENDING_READ_ESCALATION_MAX, PENDING_READ_ESCALATION_WINDOW_MS, PENDING_READ_TTL_MS,
  markPendingRead, pendingReadKey, readPendingRead, writePendingRead,
} from './exchange-pending.js';
import {
  decisionsPath, journalStateOf, letterStates, readDecisionRows, stateOfLetter,
} from './exchange-journal.js';
import {
  HEARTBEAT_INTERVAL_MS, heartbeatPath, writeHeartbeat, writeTelemetry,
} from './exchange-telemetry.js';
import { shouldWatchBox } from './exchange-state.js';
import { commonParent, resolveBox } from './boxes.js';
import { currentLabel, exchangeDirs, parseHeader } from './exchange.js';
import { readGraph } from './api.js';
import { identityOf } from './identity.js';
import { readArchivedSessions, toArchivedSet } from './exchange-archive.js';
import {
  declaredExchangeBoxes, declaredExchangeWorkspaces, resolveBoxByUid, resolveFolderBox,
} from './exchange-boxes.js';
import { autowatchExchangeBoxes, unwatchedExchangeBoxes } from './exchange-boxes-pass.js';
import { boxThreadUnion, findBoxContract, letterThreadOf } from './exchange-contracts.js';
import { acceptanceByBox, messageFiles, readHeaderSlice } from './exchange-folders.js';
import {
  isWakeAnswer, normalizeWakeStatus, shouldWake, wakeDecision,
} from './exchange-wake.js';
import {
  deliverableSessions, spawnedSessionIds,
} from './exchange-targets.js';
import {
  addresseeLabels, labelRoots, participantLabel, readSessionCwd,
} from './exchange-labels.js';
import { resolveWakeSpawn, wakeText } from './exchange-wake-text.js';
import {
  freshnessOf, letterSha256, parseMessage, sendViaHandle, withTimeout,
} from './exchange-io.js';
import { ACK_RECONCILE_WINDOW_MS, markAck, reconcileRunAck } from './exchange-ack.js';
import { buildWakeDigest, createWakeThrottle } from './exchange-wake-queue.js';
import { applyPendingReadTtl, escalatePendingReads } from './exchange-pending-pass.js';
import { answeredLetter, loadDecisions, loadSeen, noteDecision, noteScan, saveSeen } from './exchange-journal-pass.js';
import { liveAgents, presencePick, spawnAddressee } from './exchange-agents-pass.js';
import { closePendingReadEntries, escalationCandidate, letterMarkedSeen } from './exchange-read-marks.js';
import { start as lifecycleStart, startHeartbeat as lifecycleStartHeartbeat } from './exchange-lifecycle.js';
import { tick as passTick } from './exchange-pass.js';
import { resolveClosingPath } from './obligations.js';
import { isInsideRoot, normalizePath, readSessionActivity } from './live.js';
/* 0740: строгий id сессии вместо «[object Object]» из объекта session. */
import { addressIdOf } from './session-address.js';
import { readStructure } from './load.js';
import { launchFilePath, listRuns, noteRun, storeDir } from './runs.js';
/* 0764: служебные сессии спавна не адресат пробуждения. */
import { excludeServiceAgents, serviceIdsFor, withoutServicePresence } from './service-session.js';
export {
  PRESENCE_TTL_MS, PRESENCE_VERSION, presenceForLetterBox, presenceFresh, presenceLiveCheck, presenceTarget,
  readSessionPresence, sessionPresenceBoxPath, sessionPresencePath, writeSessionPresence,
} from './exchange-presence.js';
export {
  WATCH_SEEN_PATH, readDeliveredMemory, readSeenMemory, seenPath, writeMigrationMarker, writeSeenMemory,
} from './exchange-seen-file.js';
export {
  PENDING_READ_ESCALATION_MAX, PENDING_READ_ESCALATION_WINDOW_MS, PENDING_READ_TTL_MS, PENDING_READ_VERSION,
  markPendingRead, pendingReadPath, readPendingRead,
} from './exchange-pending.js';
export {
  DELIVERED_BRANCHES, JOURNAL_STATES, WAITING_BRANCHES, decisionsPath, isWaitingBranch, journalStateOf,
  journalSummary, letterKey, letterStates, readDecisionRows, sameLetter, stateOfLetter, waitingReasonText,
} from './exchange-journal.js';
export {
  EXCHANGE_HEARTBEAT_PATH, HEARTBEAT_INTERVAL_MS, HEARTBEAT_MAX_AGE_MS, WATCH_TELEMETRY_PATH,
  heartbeatPath, heartbeatState, readHeartbeat, writeHeartbeat, writeTelemetry,
} from './exchange-telemetry.js';
export {
  declaredExchangeBoxes, declaredExchangeScope, declaredExchangeWorkspaces, resolveBoxByUid, resolveFolderBox,
} from './exchange-boxes.js';
export { autowatchExchangeBoxes, unwatchedExchangeBoxes } from './exchange-boxes-pass.js';
export {
  messageFiles, readExchangeFolders, staleReceipt, staleReceiptReason,
} from './exchange-folders.js';
export { isWakeAnswer, shouldWake, wakeDecision } from './exchange-wake.js';
export {
  deliverableSessions, normalizeSession, preferPeerSession, spawnedSessionIds,
} from './exchange-targets.js';
export { readArchivedSessions } from './exchange-archive.js';
export {
  addresseeLabels, labelRoots, participantLabel, readSessionCwd,
} from './exchange-labels.js';
export { WAKE_SPAWN_ENV, resolveWakeSpawn, wakeText } from './exchange-wake-text.js';
export { letterSha256, parseMessage, sendViaHandle } from './exchange-io.js';
export { ACK_RECONCILE_WINDOW_MS, markAck, reconcileRunAck } from './exchange-ack.js';
export {
  WAKE_BOX_LIMIT, WAKE_BOX_WINDOW_MS, WAKE_BRANCH_COOLDOWN_MS,
  buildWakeDigest, createWakeThrottle, recoverFalseSeen,
} from './exchange-wake-queue.js';
/** How often the box is scanned; a person writing a file expects seconds, not a minute. */
export const EXCHANGE_WATCH_TICK_MS = 4000;
/**
 * The age that still counts as "news" in the decision journal.
 *
 * It does NOT limit delivery (задание 0153): an undelivered letter is delivered at the
 * first opportunity whatever its age, and `stale:backlog` is no longer written for it.
 * The number is kept because the journal still names it (`windowMs`) for decisions
 * that are not a hand-over: `rescan:delivered` (the same content was already delivered
 * earlier) and `skip:no-wake` для старого письма-реакции. `skip:no-wake` снова
 * пишется (0285): answer/ack и прочие статусы-реакции долга чтения не создают и
 * называют эту причину в журнале.
 */
export const EXCHANGE_BACKLOG_MS = 30 * 60 * 1000;
/**
 * A failed wake is retried at most this often while its backlog window is open.
 *
 * It MUST exceed SPAWN_COOLDOWN_MS (90 s). The retry used to be 60 s, so after one
 * failed start every retry landed inside the 90 s window, said "поднимался меньше
 * 90 с назад", and the letter never left the box — the livelock of 2026-11-01 that
 * hid the real start error behind a cooldown message.
 */
const RETRY_AFTER_MS = 120 * 1000;
/** How many delivered letters the on-disk memory keeps; older ones are forgotten first. */
const SEEN_LIMIT = 1000;

/**
 * Wake the live session of one workspace on behalf of the panel (задание 0292).
 *
 * The contour is the watcher's own, not a second one: `sessionController.prompt`
 * with mode 'queue' (a busy session takes the prompt into its queue), the live
 * agent handle as the fallback, and an activation in the addressee's root when no
 * session exists. Presence is consulted FIRST; a foreign or outdated record
 * falls through to the old scheme.
 *
 * @returns `{ woken: true, reason, target }` or `{ woken: false, reason }`.
 */
export async function wakeWorkspaceSession(input = {}) {
  const root = typeof input.root === 'string' && input.root.trim() ? path.resolve(input.root.trim()) : '';
  if (!root) return { woken: false, reason: 'no-root' };
  const workspace = typeof input.workspace === 'string' && input.workspace.trim()
    ? input.workspace.trim()
    : path.basename(root);
  const nowMs = Number.isFinite(input.now) ? Number(input.now) : Date.now();
  const timeoutMs = Number.isFinite(input.timeoutMs) && input.timeoutMs > 0
    ? Number(input.timeoutMs)
    : DELIVERY_TIMEOUT_MS;
  const text = typeof input.text === 'string' && input.text.trim()
    ? input.text.trim()
    : 'Пробуждение сессии воркспейса «' + workspace + '»: в ящике обмена есть письма, требующие разбора.';
  const logger = input.logger && typeof input.logger.warn === 'function' ? input.logger : { warn() {} };
  const warn = makeExchangeWarn(logger);
  const serviceIds = (() => {
    try {
      if (Array.isArray(input.runs) || input.runtime) {
        return serviceIdsFor(input.runtime || null, root, { runs: input.runs, sessionsDir: input.sessionsDir });
      }
    } catch {
      /* выбор адресата не должен падать из-за стора */
    }
    return new Set();
  })();
  const agents = excludeServiceAgents((() => {
    let service;
    try { service = typeof input.getAgents === 'function' ? input.getAgents() : null; } catch { return []; }
    if (!service) return [];
    try {
      const rows = typeof service.roots === 'function'
        ? service.roots()
        : (typeof service.list === 'function' ? service.list() : []);
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  })(), serviceIds);
  const sessionOf = (agent) => addressIdOf(agent);
  const archived = toArchivedSet((() => {
    try { return typeof input.getArchivedSessions === 'function' ? input.getArchivedSessions() : []; } catch { return []; }
  })());
  const isLive = (record) => agents.some(
    (agent) => agent && sessionOf(agent) === record.sessionId && agent.running !== false,
  );
  /*
   * 0293: папка письма сужает presence (своя сессия в каждой папке). Если папка
   * НАЗВАНА, читается только её presence: root-форма 0292 в этом случае не
   * подставляется, иначе ящик другой папки, физически совпавший с coordination
   * адресата, подхватывал бы чужой presence (R2). Root-форма решает только когда
   * папка не названа (legacy-портал 0292).
   */
  const box = typeof input.box === 'string' && input.box.trim() ? path.resolve(input.box.trim()) : '';
  const aliases = [path.basename(root)];
  const presenceRaw = box
    ? presenceTarget({ box, workspace, aliases, now: nowMs, isLive })
    : presenceTarget({ root, workspace, aliases, now: nowMs, isLive });
  const presenceFiltered = withoutServicePresence(serviceIds, presenceRaw);
  const presenceArchived = Boolean(presenceFiltered && presenceFiltered.sessionId && archived.has(String(presenceFiltered.sessionId)));
  const presence = presenceArchived ? null : presenceFiltered;
  const activity = new Map([...activityOf(root, { now: nowMs })]
    .filter(([id]) => !serviceIds.has(String(id))));
  let target = '';
  let chosen = '';
  if (presence && presence.sessionId) {
    target = presence.sessionId;
    chosen = 'presence';
  } else {
    const pick = pickLastActive(agents, root, activity, { now: nowMs, archived, excludeSessionIds: serviceIds });
    if (pick && pick.agent) {
      target = sessionOf(pick.agent);
      chosen = pick.reason || 'last-active';
    } else {
      const freshest = [...activity.entries()].filter(([id]) => !archived.has(String(id))
        && !serviceIds.has(String(id))).sort((left, right) => right[1] - left[1])[0];
      if (freshest && freshest[0]) {
        target = String(freshest[0]);
        chosen = 'last-active';
      }
    }
  }
  if (target) {
    const handle = agents.find((agent) => sessionOf(agent) === target) || null;
    /* A busy session is not a refusal: mode 'queue' is exactly its queue. */
    const busy = Boolean(handle && handle.running === true);
    const reason = busy ? 'queue' : chosen;
    const controller = (() => {
      try { return typeof input.getSessionController === 'function' ? input.getSessionController() : null; } catch { return null; }
    })();
    const refused = [];
    if (controller && typeof controller.prompt === 'function') {
      try {
        const bridge = typeof AbortController === 'function' ? new AbortController() : null;
        await withTimeout(
          controller.prompt({
            sessionId: target,
            content: [{ type: 'text', text }],
            mode: 'queue',
            requestId: 'exchange-wake:' + target + ':' + nowMs,
          }, bridge ? bridge.signal : undefined),
          timeoutMs,
          'пробуждение сессии адресата',
        );
        return { woken: true, reason, target, ...(busy ? { queued: true } : {}) };
      } catch (error) {
        refused.push('controller: ' + (error && error.message ? error.message : String(error)));
      }
    }
    if (handle) {
      /*
       * 0453: адрес выбран по журналу/presence, значит его активность ИЗВЕСТНА —
       * передаём её как доказательство живости. Простаивающая (running:false), но
       * открытая сессия получает пробуждение; мёртвая привязка без активности — нет.
       */
      const journalAt = Number(activity.get(target));
      const presenceAt = presence && presence.at ? Date.parse(presence.at) : NaN;
      const attempt = await sendViaHandle(handle, text, {
        timeoutMs,
        ...freshnessOf(Number.isFinite(journalAt) ? journalAt : presenceAt, nowMs),
      });
      if (attempt.ok) return { woken: true, reason, target, ...(busy ? { queued: true } : {}) };
      refused.push('handle: ' + (attempt.errors.length > 0 ? attempt.errors.join(' | ') : 'нет подходящего способа'));
    }
    const detail = refused.join('; ') || 'сессия не приняла пробуждение';
    warn('обмен: сессия ' + target + ' не приняла пробуждение: ' + detail);
    return { woken: false, reason: 'refused', target, detail };
  }
  const activityIds = [...activity.keys()].map(String).filter(Boolean);
  if (presenceArchived || (activityIds.length > 0 && activityIds.every((id) => archived.has(id)))) {
    return { woken: false, reason: 'skip:all-archived' };
  }
  /*
   * No session of the workspace: the node is started in the addressee's OWN root.
   * Without a subagent service or an own parent the answer is honest, not a twin.
   */
  const subagents = (() => {
    try { return typeof input.getSubagents === 'function' ? input.getSubagents() : null; } catch { return null; }
  })();
  if (!subagents || typeof subagents.startActivation !== 'function') {
    return { woken: false, reason: 'no-session' };
  }
  const parent = (() => {
    try { return typeof input.getParent === 'function' ? input.getParent(root) : null; } catch { return null; }
  })();
  if (!parent || !parent.id) return { woken: false, reason: 'no-parent' };
  let maxDepth;
  if (typeof subagents.resolveMaxDepth === 'function') {
    try { maxDepth = subagents.resolveMaxDepth(undefined); } catch { maxDepth = undefined; }
  }
  const bridge = typeof AbortController === 'function' ? new AbortController() : null;
  const signal = bridge ? bridge.signal : undefined;
  const provider = typeof input.provider === 'string' && input.provider.trim() ? input.provider.trim() : 'spawn';
  try {
    const activation = await withTimeout(subagents.startActivation({
      provider,
      label: 'exchange:' + path.basename(root),
      request: {
        cwd: root,
        prompt: [{ type: 'text', text }],
        parent,
        ...(maxDepth !== undefined ? { maxDepth } : {}),
        ...(signal ? { signal } : {}),
      },
      ...(signal ? { signal } : {}),
      delivery: 'caller',
    }), timeoutMs, 'запуск адресата');
    return {
      woken: true,
      reason: 'spawn',
      target: activation && activation.childId ? String(activation.childId) : 'spawn',
    };
  } catch (error) {
    const detail = error && error.message ? error.message : String(error);
    warn('обмен: адресат не поднят: ' + detail);
    return { woken: false, reason: 'spawn-failed', error: detail };
  }
}

/** One spawned wake per addressee in this window; a burst must not become a storm. */
const SPAWN_COOLDOWN_MS = 90 * 1000;

/**
 * How long one pass may take before the next pass is allowed to start anyway.
 *
 * A pass that awaits a stuck delivery (a send that never settles, a host call that
 * hangs) must not stop the box: the live host showed exactly that — the last delivery
 * record was 14:11:55 while letters kept arriving until 14:35.
 */
const STUCK_AFTER_MS = 60 * 1000;

/** A single delivery may not block the pass longer than this. */
const DELIVERY_TIMEOUT_MS = 20 * 1000;

/**
 * How many letters one wake may carry.
 *
 * workflow's --65: a catch-up after a long sleep delivered 52 letters in one message, a
 * wall of old probes instead of a signal. The rest waits for the next pass.
 */
const MAX_WAKE_ITEMS = 5;

/**
 * Письмо, на которое отвечает это письмо (задание 0111, сохранено 0285).
 *
 * Пробуждение answer опирается на факты ящика, а не на догадку: что за статус был
 * у письма в Ref/Reply-To и кто его написал. Путь в шапке бывает и от корня ящика, и
 * от папки ветки, поэтому ищутся оба; неоднозначность решается первым найденным
 * файлом, а отсутствие — null (тогда работает правило 0081: answer не будит).
 */
function referencedLetter(message, file, boxDir) {
  const ref = String(message && message.ref ? message.ref : '').trim();
  if (!ref) return null;
  const candidates = path.isAbsolute(ref)
    ? [ref]
    : [path.join(boxDir, ref), path.join(path.dirname(file), ref)];
  for (const candidate of candidates) {
    let text = '';
    try {
      text = fs.readFileSync(candidate, 'utf8');
    } catch {
      continue;
    }
    const parsed = parseMessage(text, candidate);
    if (!parsed) continue;
    return {
      replyToStatus: normalizeWakeStatus(parsed.status),
      replyToAuthor: String(parsed.from || '').trim(),
    };
  }
  return null;
}

/*
 * Резолвер ящика живёт в lib/boxes.js (задание 0078). Эта обёртка сохраняет
 * прежнюю форму ответа для панели и сторожа; собственного правила здесь нет.
 */
export { commonParent };

/**
 * Ревизия квитанции из текста причины: «квитанция устарела: Rev 2 < 4 — …».
 *
 * Приёмка папки отдаёт причину словами, а не отдельным полем ревизии. Если в
 * тексте названы обе ревизии, они и есть квитанция, по которой вынесен отказ;
 * иначе поля `receipt` в записи нет — пустоту не выдумываем.
 */
function gateReceiptOf(reason) {
  const match = String(reason || '').match(/Rev\s+\d+\s*<\s*\d+/iu);
  return match ? match[0] : '';
}

/**
 * Запись гейта: сторона, метка, состояние и (если есть) причина/квитанция.
 *
 * Строка `invited`/`stale`/`disconnected` осталась внешним кодом решения; запись
 * нужна журналу, чтобы разбор называл КОНКРЕТНУЮ сторону и её состояние, а не
 * только «invited» (задание 0600).
 */
function gateRecord(kind, side, label, reason) {
  const name = String(label || '').trim();
  const text = String(reason || '').trim();
  const receipt = gateReceiptOf(text);
  return {
    kind,
    side,
    label: name,
    state: kind,
    ...(text ? { reason: text } : {}),
    ...(receipt ? { receipt } : {}),
  };
}

/** Поля журнала из записи гейта: сторона, метка, состояние, причина и квитанция. */
function gateJournalFields(record) {
  const row = record || {};
  return {
    ...(row.side ? { gateSide: row.side } : {}),
    ...(row.label ? { gateSideLabel: row.label } : {}),
    ...(row.state ? { gateState: row.state } : {}),
    ...(row.reason ? { gateReason: row.reason } : {}),
    ...(row.receipt ? { gateReceipt: row.receipt } : {}),
  };
}

/**
 * Препятствие доставке в сессию: пустая строка — адресат не участник этого ящика
 * или уже принял папку; иначе запись invited/stale/disconnected — письмо остаётся
 * в ящике.
 *
 * Сторону узнаём по объявленной метке (карта метка -> корень) и по имени каталога
 * воркспейса: без этого квитанция не включает доставку.
 */
function acceptanceGate(statesByBox, boxDir, target, rootsByLabel) {
  if (!(statesByBox instanceof Map) || !boxDir || !target) return '';
  const entry = statesByBox.get(normalizePath(boxDir));
  if (!entry) return '';
  /* Совместимость: раньше карта хранила только состояния сторон. */
  const states = entry.states instanceof Map ? entry.states : entry;
  const initiators = entry.initiators instanceof Set ? entry.initiators : new Set();
  /* Причины устаревших квитанций: по ним гейт называет отказ точнее (0159). */
  const reasons = entry.reasons instanceof Map ? entry.reasons : new Map();
  const key = normalizePath(target);
  const base = path.basename(key).toLowerCase();
  /*
   * Инициатор папки — accepted по определению (задание 0048): он приглашает, а не
   * принимает. Его метка не может держать письмо в ящике, даже если контракт
   * прочитан из ящика приглашённой стороны.
   */
  for (const initiator of initiators) {
    const mapped = rootsByLabel instanceof Map ? rootsByLabel.get(initiator) : null;
    if ((mapped && normalizePath(mapped) === key) || initiator === base) return '';
  }
  for (const [label, state] of states) {
    const mapped = rootsByLabel instanceof Map ? rootsByLabel.get(label) : null;
    const belongs = Boolean((mapped && normalizePath(mapped) === key) || label === base);
    if (!belongs) continue;
    /* Принял — доставка разрешена; ищем дальше, вдруг эта же сторона объявлена ещё раз. */
    if (state === 'accepted') continue;
    const reason = reasons.get(label.toLowerCase()) || reasons.get(label) || '';
    /* Квитанции нет или сторона отключилась: письмо ждёт в ящике. */
    if (state === 'disconnected') return gateRecord('disconnected', 'addressee', label, reason);
    /*
     * Квитанция есть, но устарела: это отдельный код (`gate:stale-receipt`),
     * чтобы check-exchange назвал причину словами, а не общим «папка не принята».
     */
    return gateRecord(reasons.has(label.toLowerCase()) ? 'stale' : 'invited', 'addressee', label, reason);
  }
  return '';
}

/**
 * Устаревшая квитанция ОТПРАВИТЕЛЯ держит его письмо в ящике (задание 0159).
 *
 * Сторона, принявшая старую ревизию контракта, не считается принявшей текущую:
 * пока не пришла новая квитанция, её письма не доставляются. Приглашённый, который
 * квитанции ещё НЕ давал, этим правилом не задерживается — его письма и есть
 * первый обмен, и квитанция без Rev остаётся легаси-принятием.
 *
 * @returns запись `{ kind: 'stale', side: 'sender', label, state, reason?, receipt? }`
 *          или пустую строку.
 */
function staleSenderGate(statesByBox, boxDir, fromLabel) {
  if (!(statesByBox instanceof Map) || !boxDir) return '';
  const entry = statesByBox.get(normalizePath(boxDir));
  if (!entry) return '';
  const reasons = entry.reasons instanceof Map ? entry.reasons : new Map();
  const label = String(fromLabel || '').trim().toLowerCase();
  if (!label || !reasons.has(label)) return '';
  const reason = reasons.get(label) || '';
  return gateRecord('stale', 'sender', label, reason);
}

/**
 * The next free letter number of one author inside a thread (workflow --61 п.3).
 *
 * A duplicate number must be an error, never an overwrite: the box has repeated numbers
 * already, so the writer asks for max+1 instead of guessing.
 *
 * @returns two-digit number, at least "01".
 */
export function nextLetterNumber(threadDir, from) {
  const author = typeof from === 'string' ? from.trim() : '';
  let highest = 0;
  let entries = [];
  try {
    entries = fs.readdirSync(threadDir);
  } catch {
    return '01';
  }
  for (const name of entries) {
    if (!/\.md$/iu.test(name)) continue;
    const match = name.match(/--([A-Za-z0-9_-]+)--(\d{2,})\.md$/u);
    if (!match || match[1] !== author) continue;
    highest = Math.max(highest, Number(match[2]));
  }
  return String(highest + 1).padStart(2, '0');
}

/**
 * The last active session among the live agents inside one root.
 *
 * Freshness is the journal mtime of the session (the customer's rule), so a session
 * created earlier but written to a second ago wins over a newer, idle one.
 *
 * @returns `{ agent, activityAt }` or null when no live agent is inside the root.
 */
export function pickLastActive(agents, root, activity, options = {}) {
  const list = Array.isArray(agents) ? agents : [];
  const byId = activity instanceof Map ? activity : new Map(Object.entries(activity || {}));
  const excluded = options.excludeSessionIds instanceof Set
    ? options.excludeSessionIds
    : new Set(Array.isArray(options.excludeSessionIds) ? options.excludeSessionIds.map(String) : []);
  const binding = typeof options.binding === 'string' && options.binding.trim() ? options.binding.trim() : '';
  const now = typeof options.now === 'number' ? options.now : Date.now();
  const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs > 0 ? options.ttlMs : 24 * 60 * 60 * 1000;
  const sessionOf = (agent) => addressIdOf(agent);
  const archived = toArchivedSet(options.archived);
  /*
   * Two ways to belong to a workspace: the agent's cwd is inside it, or its session is
   * one of that workspace's sessions in the journal. The second one matters: the host
   * often reports a live agent without a cwd, and matching only by cwd made every such
   * agent invisible — the wake then spawned a second agent instead of reaching the one
   * that is already open. Archived sessions are never an addressee (0547).
   */
  const inside = list.filter((agent) => agent && !archived.has(sessionOf(agent))
    && !excluded.has(sessionOf(agent))
    && (isInsideRoot(agent.cwd, root) || byId.has(sessionOf(agent))));
  if (inside.length === 0) return null;
  const atOf = (agent) => {
    const id = sessionOf(agent);
    const value = byId.get(id);
    return Number.isFinite(value) ? value : 0;
  };
  if (binding) {
    const bound = inside.find((agent) => sessionOf(agent) === binding);
    /* A stale binding must not swallow the message: the customer's rule says so. */
    if (bound && now - atOf(bound) <= ttlMs) return { agent: bound, activityAt: atOf(bound) || null, reason: 'binding' };
  }
  const sorted = [...inside].sort((left, right) => atOf(right) - atOf(left));
  const agent = sorted[0];
  return { agent, activityAt: atOf(agent) || null, reason: 'last-active' };
}

/** Journal freshness of every session of one root: session id -> mtime. */
export function activityOf(root, options = {}) {
  const result = new Map();
  let report;
  try {
    report = readSessionActivity(root, options);
  } catch {
    return result;
  }
  for (const item of Array.isArray(report && report.items) ? report.items : []) {
    if (item && item.id) result.set(String(item.id), item.at);
  }
  return result;
}

/**
 * Build the watcher. Everything with a side effect is injectable, so the delivery
 * decision is tested without DSH: the clock, the agent service and the timers.
 */
export function createExchangeWatcher(options = {}) {
  const runtime = options.runtime;
  if (!runtime) throw new Error('createExchangeWatcher: нужен runtime панели');
  const getAgents = typeof options.getAgents === 'function' ? options.getAgents : () => null;
  const now = typeof options.now === 'function' ? options.now : () => new Date();
  const config = options.config && typeof options.config === 'object' ? options.config : {};
  const tickMs = Number.isFinite(options.tickMs) && options.tickMs > 0 ? options.tickMs : EXCHANGE_WATCH_TICK_MS;
  /*
   * Период heartbeat-таймера. У живого хоста — 60 с («не реже раза в минуту»);
   * options/config heartbeatMs существует только для стенда, чтобы поведение
   * таймера проверялось за миллисекунды, а не за минуту ожидания.
   */
  const heartbeatMs = Number.isFinite(options.heartbeatMs) && options.heartbeatMs > 0
    ? options.heartbeatMs
    : (Number.isFinite(Number(config.heartbeatMs)) && Number(config.heartbeatMs) > 0
      ? Number(config.heartbeatMs)
      : HEARTBEAT_INTERVAL_MS);
  /* The profile may set the window in YAML; an argument wins over the config. */
  const backlogMs = Number.isFinite(options.backlogMs) && options.backlogMs >= 0
    ? options.backlogMs
    : (Number.isFinite(Number(config.exchangeBacklogMs)) && Number(config.exchangeBacklogMs) >= 0
      ? Number(config.exchangeBacklogMs)
      : EXCHANGE_BACKLOG_MS);
  /*
   * The third step of the customer's schema: when the addressee workspace has no live
   * session, the node is STARTED with the message as its prompt and `cwd: root`.
   * Whether it happens is ONE decision with a source (0150): config wins over env,
   * env over the profile text, and the default is ON — a sleeping addressee must be
   * woken, otherwise the letter waits for a human. The decision and its source go to
   * the start telemetry, so a silently disabled watcher is told apart from a dead one.
   */
  const wakeConfig = typeof options.wakeSpawn === 'boolean'
    ? { ...config, wakeSpawn: options.wakeSpawn }
    : config;
  const wake = resolveWakeSpawn({
    config: wakeConfig,
    env: typeof process !== 'undefined' && process.env ? process.env : {},
    profileText: typeof options.profileText === 'string' ? options.profileText : '',
  });
  const spawnWhenAsleep = wake.enabled;
  const wakeSource = wake.source;
  const stuckAfterMs = Number.isFinite(options.stuckAfterMs) && options.stuckAfterMs > 0 ? options.stuckAfterMs : STUCK_AFTER_MS;
  const deliveryTimeoutMs = Number.isFinite(options.deliveryTimeoutMs) && options.deliveryTimeoutMs > 0
    ? options.deliveryTimeoutMs
    : DELIVERY_TIMEOUT_MS;
  const getSubagents = typeof options.getSubagents === 'function' ? options.getSubagents : () => null;
  /* DSH's own sessionController: resolves a session (resuming it when cold) and admits a prompt. */
  const getSessionController = typeof options.getSessionController === 'function'
    ? options.getSessionController
    : () => null;
  const getParent = typeof options.getParent === 'function' ? options.getParent : () => null;
  const providerName = typeof config.provider === 'string' && config.provider.trim() ? config.provider.trim() : 'spawn';
  const logger = options.logger || { warn() {} };
  /* Injected in tests so freshness is deterministic instead of depending on ~/.dsh. */
  const activityFor = typeof options.activityOf === 'function'
    ? options.activityOf
    : (root, opts) => activityOf(root, opts);

  const seen = new Map();
  /*
   * Лимиты пробуждений (задание 0111, D2): одно на ветку за 15 минут и пять на ящик
   * в час. Память процесса, потому что лимит защищает от шторма здесь и сейчас, а не
   * от вчерашнего; стенд может подставить своё, чтобы проверить отказ.
   */
  const wakeThrottle = options.wakeThrottle && typeof options.wakeThrottle.allow === 'function'
    ? options.wakeThrottle
    : createWakeThrottle({ now: () => (typeof options.now === 'function' ? options.now().getTime() : Date.now()) });
  /*
   * seen used to live only in this process, so every host restart forgot what had
   * already been delivered; the 30-minute backlog window then made the whole batch
   * fresh again. Live 2026-11-01: one letter was delivered three times (18:14,
   * 18:19, 18:24), each delivery a new session. The map is now backed by a file —
   * file path to its write time — and a restart resumes the same memory.
   */
  const seenFile = typeof options.seenPath === 'string' && options.seenPath.trim()
    ? options.seenPath.trim()
    : null;
  const seenPathOf = () => seenFile || seenPath(runtime);
  let seenLoaded = false;
  let seenDirty = false;
  /*
   * Журнал решений (задание 0048). Идемпотентность держится на ключе
   * (письмо, ветка, сессия): повторный проход не дописывает уже принятое решение,
   * иначе журнал рос бы на каждом тике и перестал быть доказательством.
   */
  const decisionsFile = typeof options.decisionsPath === 'string' && options.decisionsPath.trim()
    ? options.decisionsPath.trim()
    : null;
  const decisionsPathOf = () => decisionsFile || decisionsPath(runtime);
  const decisionSeen = new Set();
  /*
   * Heartbeat (задание 0210): один маленький JSON-файл на тик. Путь по умолчанию —
   * хранилище прогонов (<store>/exchange-watch.json); у живого хоста это
   * ~/.dsh/project-graph/runs/exchange-watch.json. Опции heartbeatPath и
   * heartbeat:false существуют для стендов: прогон не имеет права писать в живой файл.
   */
  const heartbeatFile = options.heartbeat === false
    ? ''
    : (typeof options.heartbeatPath === 'string' && options.heartbeatPath.trim()
      ? options.heartbeatPath.trim()
      : heartbeatPath(runtime));
  /** Счётчик файлов последнего состоявшегося скана: его называет heartbeat. */
  let lastScanned = 0;
  let lastUnwatchedBoxes = [];
  let lastUnwatched = [];
  let lastAddedBoxes = [];
  let lastWatchedBoxCount = 0;
  let lastUnwatchedSignature = '';
  let lastAddedSignature = '';
  /** Таймер heartbeat: живость видна даже тогда, когда сам проход длится долго. */
  let heartbeatTimer = null;
  /**
   * Строка скана в журнале (задание 0210): watermark каталога, а не письмо.
   *
   * Пишется при смене watermark и не реже раза в минуту; повторный тик в ту же
   * секунду журнал не растит. Это и есть ответ «писем нет»: скан был, писем нет.
   */
  const SCAN_JOURNAL_MIN_MS = 60 * 1000;
  let lastScanJournalAt = 0;
  let lastScanWatermark = '';

  /** Часы сторожа: подменяемые в тестах, но всегда дата. */
  function clockNow() {
    try {
      const value = now();
      if (value instanceof Date && Number.isFinite(value.getTime())) return value;
    } catch {
      /* the injected clock must not break a tick */
    }
    return new Date();
  }

  /** Записать heartbeat; неудачная запись возвращает null и проход не роняет. */
  function beat(at, scanned = lastScanned) {
    if (!heartbeatFile) return null;
    const moment = at instanceof Date && Number.isFinite(at.getTime()) ? at : clockNow();
    const count = Number.isFinite(scanned) && scanned >= 0 ? Math.trunc(scanned) : 0;
    return writeHeartbeat(heartbeatFile, {
      lastTickAt: moment.toISOString(),
      scanned: count,
      unwatchedBoxes: lastUnwatchedBoxes,
      addedBoxes: lastAddedBoxes,
      watchedCount: lastWatchedBoxCount,
    });
  }
  /*

   * Журнал помнит не только ключи решений, но и два факта, нужных следующему проходу:
   * какое содержимое уже доставлено (sha256 -> запись delivered) и какие письма уже
   * получили ответ. Без первого перенос ящика превращал доставленное в «потеряно окном»,
   * без второго письмо, которому нечего ждать, тонуло бы в «пропущено окном повтора».
   */
  const deliveredSha = new Map();
  const letterBranches = new Map();
  let decisionsLoaded = false;
  /* 0537: явный контекст журнала и памяти прочтения; поля — те же замыкания. */
  const journalPassCtx = {
    decisionsPathOf, seenPathOf, decisionSeen, letterBranches, deliveredSha, seen,
    SCAN_JOURNAL_MIN_MS, SEEN_LIMIT,
    get decisionsLoaded() { return decisionsLoaded; }, set decisionsLoaded(value) { decisionsLoaded = value; },
    get lastScanJournalAt() { return lastScanJournalAt; }, set lastScanJournalAt(value) { lastScanJournalAt = value; },
    get lastScanWatermark() { return lastScanWatermark; }, set lastScanWatermark(value) { lastScanWatermark = value; },
    get seenLoaded() { return seenLoaded; }, set seenLoaded(value) { seenLoaded = value; },
    get seenDirty() { return seenDirty; }, set seenDirty(value) { seenDirty = value; },
    get seenStamp() { return seenStamp; }, set seenStamp(value) { seenStamp = value; },
    get seenWarned() { return seenWarned; }, set seenWarned(value) { seenWarned = value; },
    get warn() { return warn; },
  };
  /** file+mtime -> time of the last failed attempt; a wake is retried, not dropped. */
  const retried = new Map();
  /* 0231: метка участника -> его собственная сессия из писем (Session header). */
  const peerSessions = new Map();
  /* 0232: корень -> Set childId субагентов (кэш на процесс). */
  const spawnedCache = new Map();
  /*
   * The watcher's own record. A silent watcher was indistinguishable from a working one:
   * the live host showed no deliveries for half an hour and nothing was written anywhere.
   * One record per run of the watcher, in the same store the panel reads, is the answer.
   */
  let watchSince = 0;
  let passes = 0;
  let lastPassAt = 0;
  let lastError = '';
  /**
   * Zero roots is announced on the transition, not on every pass.
   *
   * `roots: []` in the profile does not always mean zero: allowedRoots() merges the
   * config with the workspace registry, and the count varied between loads (2026-11-01:
   * 7 at 15:44, 0 at 15:58 and 16:01, 7 at 16:05 UTC). At zero the box is not even
   * scanned, so every incoming letter waits in silence and the only trace was a missing
   * delivery. A warning every 30 s would be noise, a warning once per transition is news.
   */
  let zeroRootsWarned = false;
  /** addressee root -> time of the last spawned wake (cooldown). */
  const spawnedAt = new Map();
  /** addressee root -> the last real start error, kept so a cooldown pass cannot hide it. */
  const startErrors = new Map();
  let timer = null;
  let ticking = false;
  let tickStartedAt = 0;
  let stopped = false;

  const warn = makeExchangeWarn(logger);

  /**
   * Read the delivered letters of earlier runs (0280 migration unchanged), and
   * keep the FILE as the source of truth (0458): a pass compares mtime+size and
   * rereads an external edit without a restart; a broken file keeps the previous
   * memory and warns once instead of silently forgetting it.
   */
  let seenStamp = '';
  let seenWarned = '';

  /** 0314: запомнить вручённые письма пачки до завершения хода адресата. */
  function notePendingRead(items, sessionId, atDate, kind = 'bus') {
    const id = String(sessionId == null ? '' : sessionId).trim();
    if (!id || id === 'box-only' || id === 'spawn' || id === 'resume') return;
    const moment = atDate instanceof Date && Number.isFinite(atDate.getTime()) ? atDate : clockNow();
    const entries = readPendingRead(runtime);
    const known = new Set(entries.map((entry) => entry.session + '\u0000' + path.resolve(entry.letter)));
    let changed = false;
    for (const item of items) {
      const letter = item && item.message && typeof item.message.file === 'string' ? item.message.file : '';
      if (!letter) continue;
      const absolute = path.resolve(letter);
      const key = id + '\u0000' + absolute;
      if (known.has(key)) continue;
      known.add(key);
      entries.push({
        session: id,
        root: String(item.target || ''),
        letter: absolute,
        sha256: String(item.sha256 || ''),
        at: moment.toISOString(),
        attempts: 0,
        auto: mayAutoMarkRead({ kind }),
      });
      changed = true;
    }
    if (changed) writePendingRead(runtime, entries);
  }

  /* 0538: явный контекст выбора адресата и запуска. */
  const agentsPassCtx = { getAgents, getSubagents, getParent, providerName };
  const readMarksCtx = { runtime, deliveredSha };
  /*
   * 0535: явный контекст пробного выноса TTL и повторной подачи. Ровно те
   * замыкания, которые брали обе функции; поведение не меняется.
   */
  const pendingPassCtx = {
    runtime,
    clockNow,
    liveAgents: () => liveAgents(agentsPassCtx),
    noteDecision: (row) => noteDecision(journalPassCtx, row),
    wakeThrottle,
    activityFor,
    deliveryTimeoutMs,
    getSessionController,
    retryAfterMs: RETRY_AFTER_MS,
    escalationCandidate: (entry, nowMs) => escalationCandidate(readMarksCtx, entry, nowMs),
    closePendingReadEntries: (targets) => closePendingReadEntries(readMarksCtx, targets),
    letterMarkedSeen: (entry, sha256) => letterMarkedSeen(readMarksCtx, entry, sha256),
  };

  const roots = () => {
    try {
      const list = typeof runtime.allowedRoots === 'function' ? runtime.allowedRoots() : [];
      return Array.isArray(list) ? list.filter((root) => typeof root === 'string' && root.trim()) : [];
    } catch {
      return [];
    }
  };

  /* 0541: явный контекст главного прохода; изменяемые поля — через get/set. */
  const passCtx = {
    config, runtime, now, clockNow, roots, beat, warn,
    stuckAfterMs, deliveryTimeoutMs, backlogMs, spawnWhenAsleep, wakeThrottle, seen, retried,
    peerSessions, spawnedCache, spawnedAt, startErrors, deliveredSha, journalPassCtx, pendingPassCtx,
    agentsPassCtx, options, RETRY_AFTER_MS, MAX_WAKE_ITEMS, SPAWN_COOLDOWN_MS, notePendingRead, activityFor, writeTelemetry,
    archivedSessions: () => toArchivedSet(typeof options.getArchivedSessions === 'function' ? options.getArchivedSessions() : []),
    acceptanceGate, staleSenderGate, gateJournalFields, referencedLetter, pickLastActive, getSessionController,
    serviceIdsFor: (root) => serviceIdsFor(runtime, root), withoutServicePresence,
    get passes() { return passes; }, set passes(value) { passes = value; },
    get lastPassAt() { return lastPassAt; }, set lastPassAt(value) { lastPassAt = value; },
    get stopped() { return stopped; }, set stopped(value) { stopped = value; },
    get ticking() { return ticking; }, set ticking(value) { ticking = value; },
    get tickStartedAt() { return tickStartedAt; }, set tickStartedAt(value) { tickStartedAt = value; },
    get lastScanned() { return lastScanned; }, set lastScanned(value) { lastScanned = value; },
    get lastUnwatchedBoxes() { return lastUnwatchedBoxes; }, set lastUnwatchedBoxes(value) { lastUnwatchedBoxes = value; },
    get lastUnwatched() { return lastUnwatched; }, set lastUnwatched(value) { lastUnwatched = value; },
    get lastAddedBoxes() { return lastAddedBoxes; }, set lastAddedBoxes(value) { lastAddedBoxes = value; },
    get lastWatchedBoxCount() { return lastWatchedBoxCount; }, set lastWatchedBoxCount(value) { lastWatchedBoxCount = value; },
    get lastUnwatchedSignature() { return lastUnwatchedSignature; }, set lastUnwatchedSignature(value) { lastUnwatchedSignature = value; },
    get lastAddedSignature() { return lastAddedSignature; }, set lastAddedSignature(value) { lastAddedSignature = value; },
    get zeroRootsWarned() { return zeroRootsWarned; }, set zeroRootsWarned(value) { zeroRootsWarned = value; },
    get seenDirty() { return seenDirty; }, set seenDirty(value) { seenDirty = value; },
  };
  const tick = (atInput) => passTick(passCtx, atInput);

  const lifecycleCtx = {
    runtime, roots, seen, heartbeatFile, heartbeatMs, beat, clockNow, setInterval, clearInterval,
    loadSeen: () => loadSeen(journalPassCtx), writeTelemetry, tick, tickMs, backlogMs, spawnWhenAsleep, wakeSource, warn,
    get watchSince() { return watchSince; }, set watchSince(value) { watchSince = value; },
    get passes() { return passes; }, set passes(value) { passes = value; },
    get lastPassAt() { return lastPassAt; }, set lastPassAt(value) { lastPassAt = value; },
    get lastUnwatchedBoxes() { return lastUnwatchedBoxes; }, set lastUnwatchedBoxes(value) { lastUnwatchedBoxes = value; },
    get lastAddedBoxes() { return lastAddedBoxes; }, set lastAddedBoxes(value) { lastAddedBoxes = value; },
    get lastWatchedBoxCount() { return lastWatchedBoxCount; }, set lastWatchedBoxCount(value) { lastWatchedBoxCount = value; },
    get heartbeatTimer() { return heartbeatTimer; }, set heartbeatTimer(value) { heartbeatTimer = value; },
    get lastScanned() { return lastScanned; }, set lastScanned(value) { lastScanned = value; },
    get timer() { return timer; }, set timer(value) { timer = value; },
    get stopped() { return stopped; }, set stopped(value) { stopped = value; },
    get lastError() { return lastError; }, set lastError(value) { lastError = value; },
  };

  return {
    start: () => lifecycleStart(lifecycleCtx),
    startHeartbeat: () => lifecycleStartHeartbeat(lifecycleCtx),
    tick,
    /*
     * 0314: ход адресата завершён (session/event turn/end) — письма, вручённые
     * этой сессии, отмечаются прочитанными (sha256 в exchange-seen.json).
     * Возвращает результат markPendingRead; ошибка не бросает.
     */
    markProcessed(sessionId) {
      try {
        return markPendingRead({ runtime, sessionId, now: clockNow().getTime() });
      } catch (error) {
        return { ok: false, error: error && error.message ? error.message : String(error) };
      }
    },
    seen,
    /** 0339/0340: снимок последнего прохода, только чтение. */
    status() {
      return {
        addedBoxes: lastAddedBoxes.slice(),
        addedCount: lastAddedBoxes.length,
        watchedCount: lastWatchedBoxCount,
        unwatchedBoxes: lastUnwatchedBoxes.slice(),
        unwatched: lastUnwatched.slice(),
        unwatchedCount: lastUnwatchedBoxes.length,
        passes,
        lastPassAt: lastPassAt ? new Date(lastPassAt).toISOString() : null,
      };
    },
    /* Чтение памяти вручений без прохода по ящику: миграция проверяется тестом. */
    loadSeen: (refresh) => loadSeen(journalPassCtx, refresh),
    stop: () => {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      if (heartbeatTimer) clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    },
  };
}
