import fs from 'node:fs';
import path from 'node:path';
import { chooseDeliveryTarget, deliveryVerdict } from './exchange-delivery-target.js';
import { presenceAsPick, presenceForLetterBox, presenceLiveCheck } from './exchange-presence.js';
import { shouldWatchBox } from './exchange-state.js';
import { exchangeDirs, parseHeader } from './exchange.js';
import { declaredExchangeBoxes, declaredExchangeWorkspaces, resolveBoxByUid } from './exchange-boxes.js';
import { autowatchExchangeBoxes, unwatchedExchangeBoxes } from './exchange-boxes-pass.js';
import { acceptanceByBox, messageFiles, readHeaderSlice } from './exchange-folders.js';
import { isWakeAnswer, normalizeWakeStatus, shouldWake, wakeDecision } from './exchange-wake.js';
import { deliverableSessions, spawnedSessionIds } from './exchange-targets.js';
import { addresseeLabels, labelRoots, participantLabel, readSessionCwd } from './exchange-labels.js';
import { wakeText } from './exchange-wake-text.js';
import { freshnessOf, letterSha256, parseMessage, sendViaHandle, withTimeout } from './exchange-io.js';
import { markAck } from './exchange-ack.js';
import { buildWakeDigest } from './exchange-wake-queue.js';
import { applyPendingReadTtl, escalatePendingReads } from './exchange-pending-pass.js';
import { loadSeen, loadDecisions, noteScan, noteDecision, saveSeen, answeredLetter } from './exchange-journal-pass.js';
import { liveAgents, presencePick, spawnAddressee } from './exchange-agents-pass.js';
import { normalizePath } from './live.js';
import { firstNonArchived, toArchivedSet } from './exchange-archive.js';
import { launchFilePath, noteRun } from './runs.js';

export function reportUnwatched(ctx, boxes) {
  const list = Array.isArray(boxes) ? boxes : [];
  const signature = list.map((box) => normalizePath(box)).join('\n');
  if (signature === ctx.lastUnwatchedSignature) return;
  ctx.lastUnwatchedSignature = signature;
  if (list.length === 0) return;
  ctx.warn('обмен: ящики вне сканирования (' + list.length + '): ' + list.join('; ')
    + ' — письма в них не доставляются; корни и папки в профиль не добавляются автоматически');
  ctx.writeTelemetry({ event: 'unwatched-boxes', count: list.length, unwatchedBoxes: list.slice() });
}

export function reportAdded(ctx, boxes) {
  const list = Array.isArray(boxes) ? boxes : [];
  const signature = list.map((box) => normalizePath(box)).join('\n');
  if (signature === ctx.lastAddedSignature) return;
  ctx.lastAddedSignature = signature;
  if (list.length === 0) return;
  ctx.warn('обмен: найденные ящики подключены к сканированию этого прохода (' + list.length + '): '
    + list.join('; ') + ' — только в памяти процесса, профиль и корни не меняются');
  ctx.writeTelemetry({ event: 'autowatch-boxes', count: list.length, addedBoxes: list.slice() });
}

export function boxDirs(ctx, list) {
  const dirs = [];
  for (const root of list) {
    for (const dir of exchangeDirs(root, ctx.runtime.exchange)) {
      if (!dirs.includes(dir)) dirs.push(dir);
    }
  }
  return dirs;
}

  /**
   * One pass over the box: deliver every message that is new since the last pass.
   *
   * Called both by the watcher's own timer and by the scheduler's ctx.beat; the completion telemetry lives here so either caller leaves the same trace (the hook path used to log only "tick", which made a working pass look like a hung one).
   */
  export async function tick(ctx, atInput) {
    const result = await runPass(ctx, atInput);
    return result;
  }

  export async function runPass(ctx, atInput) {
    const telemetry = (row) => { try { ctx.writeTelemetry(row); } catch { /* телеметрия не роняет доставку */ } };
    loadSeen(ctx.journalPassCtx, true);
    loadDecisions(ctx.journalPassCtx);
    /*
     * 0314: fallback памяти «вручено, но не обработано». Запись старше PENDING_READ_TTL_MS отмечается прочитанной при ближайшем тике — хост мог не прислать turn/end, а письмо не должно остаться непрочитанным навсегда.
     */
    const escalationDue = applyPendingReadTtl(ctx.pendingPassCtx, atInput instanceof Date ? atInput : ctx.clockNow());
    telemetry({ event: 'tick', passes: ctx.passes, seen: ctx.seen.size, stopped: ctx.stopped });
    if (ctx.stopped) return [];
    /*
     * 0210: каждый тик оставляет heartbeat. Пишем ДО прохода и ещё раз после скана: если вручение ниже зависнет, «таймер жив и тик был» уже доказано, а scanned называет число файлов последнего состоявшегося обхода.
     */
    ctx.beat(ctx.clockNow(), ctx.lastScanned);
    if (ctx.ticking) {
      if (Date.now() - ctx.tickStartedAt < ctx.stuckAfterMs) return [];
      /* The previous pass is wedged: say so and carry on rather than dying quietly. */
      ctx.warn('обмен: предыдущий проход висит дольше ' + Math.round(ctx.stuckAfterMs / 1000)
        + ' с — начинаю новый, старый будет отброшен по завершении');
    }
    ctx.ticking = true;
    ctx.tickStartedAt = Date.now();
    const delivered = [];
    let deliveredCount = 0;
    /* Counted here, not in the finally block: `list` lives inside the try. */
    let rootCount = 0;
    /* Сколько файлов обошёл этот проход и записан ли уже heartbeat (0210). */
    let scannedCount = 0;
    let heartbeatWritten = false;
    try {
      const at = atInput instanceof Date ? atInput : ctx.now();
      const list = ctx.roots();
      rootCount = list.length;
      if (list.length === 0) {
        /*
         * Say what follows, not what it is called: the box is not scanned, so no letter is delivered. Counting the effective list (after the registry merge) is what makes this line true — `ctx.config.roots` alone said 7 while the pass scanned 0.
         */
        /*
         * 0339 R1: пустой проход не имеет права называть снимок прошлого прохода — корней нет, значит сканировать нечего. Снимок очищается каждый такой тик.
         */
        ctx.lastUnwatchedBoxes = [];
        ctx.lastUnwatched = [];
        ctx.lastAddedBoxes = [];
        ctx.lastWatchedBoxCount = 0;
        ctx.lastUnwatchedSignature = '';
        ctx.lastAddedSignature = '';
        if (!ctx.zeroRootsWarned) {
          ctx.zeroRootsWarned = true;
          ctx.warn('корней 0: coordination/threads не сканируется, входящие письма не доставляются; '
            + 'ctx.roots задаётся в cordis.patch.yml профиля desktop');
        }
        return [];
      }
      /* Roots are back: the next fall to zero is a new transition and deserves its line. */
      ctx.zeroRootsWarned = false;
      const dirs = boxDirs(ctx, list);
      /* The structure may declare its own box (portable path), independent of the ctx.roots. */
      const declaredBoxes = declaredExchangeBoxes(ctx.runtime, list);
      /* 0230: uid -> каталог; письмо с Box адресуется папке, а не месту файла. */
      const boxUidIndex = declaredBoxes.byUid instanceof Map ? declaredBoxes.byUid : new Map();
      for (const dir of declaredBoxes.dirs) {
        const allowed = list.some((root) => shouldWatchBox({ root, box: dir }));
        if (allowed && !dirs.includes(dir)) dirs.push(dir);
      }
      for (const problem of declaredBoxes.errors) ctx.warn('обмен: ' + problem);
      /* 0339/0340: инвентаризация и подключение найденного к этому проходу;
       * профиль/ctx.roots не меняются, следующий проход собирает список заново. */
      const inventory = unwatchedExchangeBoxes({ allowedRoots: list, boxDirs: dirs, candidateBoxes: declaredBoxes.dirs });
      const addedBoxes = autowatchExchangeBoxes({
        allowedRoots: list,
        unwatchedBoxes: inventory.unwatchedBoxes,
        watchedBoxes: dirs,
      });
      const addedKeys = new Set(addedBoxes.map((box) => normalizePath(box)));
      for (const box of addedBoxes) dirs.push(box);
      ctx.lastAddedBoxes = addedBoxes;
      ctx.lastUnwatchedBoxes = inventory.unwatchedBoxes.filter((box) => !addedKeys.has(normalizePath(box)));
      const skipped = Array.isArray(addedBoxes.skippedBoxes) ? addedBoxes.skippedBoxes : [];
      const skippedCode = new Map(skipped.map((row) => [normalizePath(row.box), row.code]));
      ctx.lastUnwatched = ctx.lastUnwatchedBoxes.map((box) => ({ box, code: skippedCode.get(normalizePath(box)) || 'unwatched' }));
      for (const row of skipped) {
        if (!ctx.lastUnwatched.some((item) => normalizePath(item.box) === normalizePath(row.box))) {
          ctx.lastUnwatched.push({ box: row.box, code: row.code });
        }
      }
      ctx.lastUnwatchedBoxes = ctx.lastUnwatched.map((row) => row.box);
      ctx.lastWatchedBoxCount = dirs.length;
      reportAdded(ctx, ctx.lastAddedBoxes);
      reportUnwatched(ctx, ctx.lastUnwatchedBoxes);
      /*
       * R2: «папка письма известна» — это ОБЪЯВЛЕННАЯ папка обмена (ящик из структуры или из конфига exchange), а не legacy-портал рядом с воркспейсами. Для объявленной папки presence читается строго по её ящику; legacy-портал сохраняет root-форму 0292, иначе письмо общего канала перестало бы находить сессию, объявленную в coordination адресата.
       */
      const declaredBoxKeys = new Set(declaredBoxes.dirs.map((dir) => normalizePath(dir)));
      for (const item of Array.isArray(ctx.runtime.exchange) ? ctx.runtime.exchange : []) {
        const raw = typeof item === 'string' ? item : (item && typeof item.path === 'string' ? item.path : '');
        if (raw && String(raw).trim()) declaredBoxKeys.add(normalizePath(path.resolve(String(raw).trim())));
      }
      if (dirs.length === 0) return [];
      /*
       * The graph decides who takes part: a node with `participants` lists the workspaces. Without such a node the whole allowed list is used (the old behaviour), so an undeclared project keeps reading its box.
       */
      const declared = declaredExchangeWorkspaces(ctx.runtime, list);
      const scope = declared.length > 0 ? declared : list;
      const participants = {};
      for (const root of scope) {
        const label = participantLabel(root, ctx.runtime.participants, ctx.runtime.exchange);
        if (label) participants[label] = root;
      }
      /*
       * 0225: область папки может не включать корень адресата (exchange объявлен на одной стороне), и тогда labels не знает метку второй стороны — письмо получает no-root или пустой план. Профильные participants добавляются как запасной источник: адресация по метке не должна зависеть от того, чья сторона объявила папку.
       */
      for (const [name, root] of Object.entries(ctx.runtime.participants && typeof ctx.runtime.participants === 'object' ? ctx.runtime.participants : {})) {
        if (!participants[name]) participants[name] = root;
      }
      const labels = labelRoots(scope, {
        participants,
        exchangeLabels: ctx.config.exchangeLabels,
        exchange: ctx.runtime.exchange,
      });
      /*
       * Приглашение адресуется воркспейсу, который ещё НЕ объявлен участником папки (он же не принял её): в области папки его метки нет, но профиль её знает. Для Status: invitation адресата ищем и по полному списку корней — иначе приглашение молча не дойдёт и подключиться будет некому (задание 0020).
       */
      let outsideLabels = null;
      const outsideTarget = (name) => {
        if (!outsideLabels) {
          outsideLabels = labelRoots(list, {
            participants: ctx.runtime.participants && typeof ctx.runtime.participants === 'object' ? ctx.runtime.participants : {},
            exchangeLabels: ctx.config.exchangeLabels,
            exchange: ctx.runtime.exchange,
          });
        }
        return outsideLabels.get(String(name).toLowerCase()) || outsideLabels.get(name);
      };
      /* Метка -> корень: по ней состояние участника связывается с адресатом. */
      const rootsByLabel = new Map();
      for (const [name, value] of labels) {
        const lower = String(name).toLowerCase();
        if (!rootsByLabel.has(lower)) rootsByLabel.set(lower, value);
      }
      /* Доставка только принявшим: состояние папок читается по шапкам писем. */
      const acceptance = acceptanceByBox(ctx.runtime, list);
      const files = messageFiles(dirs);
      /*
       * Скан состоялся — это отдельный факт журнала (задание 0210). Heartbeat пишется сразу после обхода каталога, ещё до вручения: зависшая отправка не имеет права выглядеть как мёртвый сторож.
       */
      scannedCount = files.length;
      ctx.lastScanned = scannedCount;
      heartbeatWritten = ctx.beat(ctx.clockNow(), scannedCount) !== null;
      noteScan(ctx.journalPassCtx, files, dirs, list, at);
      /* Один ответ на вопрос «где лежит письмо»: ящик и путь внутри него. */
      const boxOf = (file) => dirs.find((dir) => normalizePath(file).startsWith(normalizePath(dir)))
        || path.dirname(file);
      const relativeOf = (boxDir, file) => path.relative(boxDir, file).split(path.sep).join('/');
      const agents = liveAgents(ctx.agentsPassCtx);
      const archived = toArchivedSet(ctx.archivedSessions ? ctx.archivedSessions() : []);
      const activityCache = new Map();
      /** Messages with a resolved addressee: delivered after the scan, grouped by session. */
      const plan = [];
      /*
       * 0273: письма, которым в ЭТОМ проходе уже названа причина. plannedForMessage считает только поставленные в план вручения, поэтому отказ по ходу адресата или лимиту оставлял письмо «без плана», и журнал показывал две причины на одно письмо (skip:in-turn/skip:cooldown + skip:no-plan). Ключ — путь письма целиком (ящик + путь внутри него): одинаковые относительные имена в разных ящиках не путаются, а вторая причина по тому же письму не пишется.
       */
      const decidedLetters = new Set();
      const markDecided = (box, letter) => decidedLetters.add(normalizePath(path.join(box, letter)));
      for (const item of files) {
        /*
         * Delivered once is delivered forever (workflow --61 п.4): the key is the file, not its mtime, so an `EDIT <time>:` appended to a delivered letter is a correction, not a new letter, and never wakes anyone twice.
         */
        if (ctx.seen.has(item.file)) continue;
        /*
         * A message that found nobody to wake must not be forgotten: the addressee session may appear a minute later. It is retried while its backlog window is open, at most once a minute, and only then written off.
         */
        const tryKey = item.file + '\u0000' + item.mtimeMs;
        const lastTry = ctx.retried.get(tryKey);
        if (lastTry !== undefined && at.getTime() - lastTry < ctx.RETRY_AFTER_MS) {
          /*
           * Подавление окном повтора раньше было молчанием (задание 0099): по журналу нельзя было отличить «попытка ждёт окна» от «сторож не работает». Ветка skip:cooldown пишется только письму, которому ещё есть чего ждать: у доставленного, не-будящего или просроченного письма ответ уже есть.
           */
          const cooldownBox = boxOf(item.file);
          const cooldownLetter = relativeOf(cooldownBox, item.file);
          if (!answeredLetter(ctx.journalPassCtx, cooldownLetter)) {
            const head = readHeaderSlice(item.file);
            const parsed = head ? parseHeader(head) : null;
            const cooldownTo = parsed ? String(parsed.to || '').trim() : '';
            noteDecision(ctx.journalPassCtx, {
              box: cooldownBox,
              letter: cooldownLetter,
              to: cooldownTo,
              participant: cooldownTo,
              root: '',
              branch: 'skip:cooldown',
              retryAfterMs: ctx.RETRY_AFTER_MS,
              waitMs: Math.max(0, Math.round(ctx.RETRY_AFTER_MS - (at.getTime() - lastTry))),
            });
            /* 0273: причина названа — no-plan по этому письму писать нечего. */
            markDecided(cooldownBox, cooldownLetter);
          }
          continue;
        }
        ctx.retried.set(tryKey, at.getTime());
        /*
         * Задание 0153 (D2): возраст письма больше НЕ решает, доставлять ли.
         *
         * Невидимое письмо (нет отметки вручения) доставляется при первой возможности — независимо от возраста и окна догона. Две прежние ветки, отменявшие доставку по времени, убраны: «окно догона» первого прохода и `stale:backlog`. Письмо, пролежавшее в ящике сутки, — ровно тот случай, ради которого выпущено задание: «ждёт в ящике» ≠ «прочитано».
         *
         * Окно осталось только названием возраста в журнале для решений, которые вручением НЕ являются: «статус не будит» (дизайн 0099) и «содержимое уже вручено раньше» (rescan по sha256). Возраст таких писем по-прежнему называется (ageMs/windowMs) — иначе отказ снова стал бы молчанием.
         */
        let text;
        try {
          text = fs.readFileSync(item.file, 'utf8');
        } catch {
          continue;
        }
        const message = parseMessage(text, item.file);
        if (!message) continue;
        /* 0231: письмо несёт Session автора — это его собственная сессия для ответа. */
        if (message.session && message.from && /^session-[0-9a-f]{8}-/iu.test(message.session)) {
          const peerKey = String(message.from).trim().toLowerCase();
          const previous = ctx.peerSessions.get(peerKey);
          /* 0233: не перетирать валидную сессию старой записью session-unknown. */
          if (!previous || !/^session-[0-9a-f]{8}-/iu.test(previous)) ctx.peerSessions.set(peerKey, message.session);
        }
        /* Содержимое, а не путь: по нему узнаётся уже доставленное письмо (0099). */
        const sha256 = letterSha256(text);
        const status = String(message.status || '').toLowerCase();
        /* Один ответ на вопрос «где лежит письмо»: ящик и путь внутри него. */
        const defaultBox = boxOf(item.file);
        const routedBox = message.box ? resolveBoxByUid(message.box, boxUidIndex) : null;
        const boxDir = routedBox && normalizePath(routedBox) !== normalizePath(defaultBox) ? routedBox : defaultBox;
        const relative = relativeOf(boxDir, item.file);
        const ageMs = Math.max(0, Math.round(at.getTime() - item.mtimeMs));
        const beyondWindow = ageMs > ctx.backlogMs;
        /*
         * An acknowledgement is a fact, not a task: it starts nobody, but it MUST close the chain — the run record that delivered the letter gets its ack slot filled. Until this existed the schema's "ack: <файл> | null" stayed null forever.
         */
        if (status === 'ack' || status === 'answered') {
          markAck(list, ctx.runtime, message, relative);
          /*
           * The slot is filled, and that is all: с 2026-11-05 (задание 0081, контракт доставки §1.5) ack адресата не будит — закрытие договорённости видно по записи запуска, а само письмо остаётся в ящике непрочитанным. Раньше ack доставляли, и это возвращало цепочку «ответ → пробуждение → ответ».
           */
        }
        /*
         * 0285: статус решает, создаёт ли письмо долг чтения. Долг (request, question, proposal, report, invitation, info, необъявленный статус) будит; реакция (answer, ack, agreed, rejected, declined, unknown, пустой статус) заявку закрывает и получает ветку skip:no-wake. Занятость адресата и лимиты называются до этого решения (wakeDecision), и каждое решение пишется в журнал по адресату. Письмо, которое не будит, НЕ помечается прочитанным и не удаляется: «не будить сейчас» — не «забыть».
         */
        /*
         * Содержимое уже вручено раньше (тот же sha256) — это rescan, а не новое письмо: перенос ящика не превращает доставленное в невидимое (0099). Проверка идёт до планирования вручения, чтобы не разбудить адресата второй раз тем же текстом под другим путём.
         *
         * Только для письма вне окна: файлы, записанные в одну миллисекунду, могут совпасть содержимым, и это разные письма, а не перенос ящика.
         */
        if (beyondWindow) {
          const known = ctx.deliveredSha.get(sha256);
          if (known) {
            noteDecision(ctx.journalPassCtx, {
              box: boxDir,
              letter: relative,
              to: message.to || known.to,
              participant: message.to || known.to,
              root: '',
              ...(known.session ? { session: known.session } : {}),
              branch: 'rescan:delivered',
              sha256,
              deliveredAt: known.at,
              ageMs,
              windowMs: ctx.backlogMs,
            });
            /* 0273: у письма уже есть причина в этом проходе. */
            markDecided(boxDir, relative);
            continue;
          }
        }
        /*
         * 0285: статус-реакция (ack, agreed, …) долга чтения не создаёт — решение называется здесь одной строкой, до адресатов и лимитов (0099). 0314: answer проходит дальше даже без Ref — он доставляется адресату для ОБРАБОТКИ; ack остаётся квитанцией и в этот цикл не попадает. Принятый 0111 C1 (ответ на свой question/request) тоже идёт в общий цикл, где wakeDecision назовёт причину delivered:wake-answer.
         */
        const answerRef = status === 'answer' ? ctx.referencedLetter(message, item.file, boxDir) : null;
        const answerCandidate = isWakeAnswer(answerRef, message.to)
          && ['question', 'request'].includes(normalizeWakeStatus(answerRef && answerRef.replyToStatus));
        /* 0314: сторож обрабатывает ответ всегда, независимо от Ref. */
        const processAnswer = status === 'answer';
        if (!shouldWake(status) && !answerCandidate && !processAnswer) {
          noteDecision(ctx.journalPassCtx, {
            box: boxDir,
            letter: relative,
            to: message.to,
            participant: message.to,
            root: '',
            branch: 'skip:no-wake',
            cause: 'skip:no-wake',
            status,
            /* Возраст старого письма называется: иначе отказ выглядит как потеря окна. */
            ...(beyondWindow ? { ageMs, windowMs: ctx.backlogMs } : {}),
          });
          markDecided(boxDir, relative);
          continue;
        }
        const fromRoot = labels.get(message.from.toLowerCase()) || labels.get(message.from);
        /*
         * 0221: пустой план вручения раньше был тишиной. Письмо сканировалось, помечалось ctx.retried и навсегда уходило в skip:cooldown — без delivered, error и no-handover. Теперь каждый случай «никому не поставили в план» пишет причину в журнал.
         */
        const targets = addresseeLabels(message.to);
        let plannedForMessage = 0;
        const profileParticipants = (ctx.config && ctx.config.participants && typeof ctx.config.participants === 'object') ? ctx.config.participants : {};
        const runtimeParticipants = (ctx.runtime.participants && typeof ctx.runtime.participants === 'object') ? ctx.runtime.participants : {};
        for (const label of targets) {
          /*
           * 0226: метка адресата ищется в трёх источниках: labels области папки, participants профиля и ctx.runtime.participants. Инцидент 08:01: письмо workflow→structure получило no-plan, потому что область папки (со стороны другой стороны) не содержала корень structure — адресация не должна зависеть от того, чья сторона объявила папку.
           */
          const target = labels.get(label.toLowerCase()) || labels.get(label)
            || profileParticipants[label] || profileParticipants[label.toLowerCase()]
            || runtimeParticipants[label] || runtimeParticipants[label.toLowerCase()]
            || (status === 'invitation' ? outsideTarget(label) : undefined);
          /*
           * No own name in the channel: nowhere to deliver, and guessing a workspace is worse. Молчание — тоже ответ: решение no-root называет адресата и путь письма. 0552/0553: no-root остаётся честным отказом — никого не угадываем и не будим.
           */
          if (!target) {
            noteDecision(ctx.journalPassCtx, {
              box: boxDir,
              letter: relative,
              to: label,
              participant: label,
              root: '',
              branch: 'no-root', cause: 'метка "' + label + '" не объявлена: область папки ' + labels.size + ' меток; профиль ' + Object.keys(profileParticipants).length + '; runtime ' + Object.keys(runtimeParticipants).length + '; письмо остаётся в ящике',
            });
            markDecided(boxDir, relative);
            continue;
          }
          /* A note to yourself is not a wake: the sender's workspace already knows. */
          if (fromRoot && normalizePath(fromRoot) === normalizePath(target)) {
            /* 0221: письмо самому себе не будит — но это факт журнала, а не тишина. */
            noteDecision(ctx.journalPassCtx, {
              box: boxDir,
              letter: relative,
              to: label,
              participant: label,
              root: target,
              branch: 'skip:self',
              cause: 'from и to — один корень: ' + normalizePath(target),
            });
            markDecided(boxDir, relative);
            continue;
          }
          const activity = activityCache.get(target) || ctx.activityFor(target, { now: at.getTime() });
          activityCache.set(target, activity);
          /*
           * 0292/0295: fresh presence of the letter's OWN folder decides the addressee before the old scheme. The folder is a fact, not a declaration: the declared boxes no longer gate the read (0295), otherwise a letter went to the old session while the folder's live presence named another one. Another folder's presence is never read, and only the ADDRESSEE label is: an alias basename(target) is not a source (R1 of the 0295 review) — a foreign workspace of the same name in the letter's folder would take the letter. The 0292 root form stays the fallback when the letter's folder has no presence file.
           */
          const letterBox = boxDir || '';
          const letterPresence = letterBox
            ? presenceForLetterBox({
              boxDir: letterBox,
              workspace: label,
              now: at.getTime(),
              isLive: presenceLiveCheck(agents),
            })
            : null;
          const presence = firstNonArchived([
            presenceAsPick(agents, letterPresence),
            presencePick(ctx.agentsPassCtx, target, label, agents, at.getTime(), declaredBoxKeys.has(normalizePath(boxDir)) ? boxDir : ''),
          ], archived);
          const pick = presence || ctx.pickLastActive(agents, target, activity, { now: at.getTime(), archived });
          const presenceSession = presence ? String(presence.sessionId || '') : '';
          const since = Date.now();
          /*
           * Гейт папки — ДО решения о пробуждении (0283). Письмо, которое нельзя доставить без квитанции, не занимает окно ветки и не объясняется skip:cooldown: у него одна причина — gate:*, и она не двойная (0273).
           */
          const invitation = status === 'invitation';
          const addresseeGate = invitation ? '' : ctx.acceptanceGate(acceptance, boxDir, target, rootsByLabel);
          const senderGate = invitation ? '' : ctx.staleSenderGate(acceptance, boxDir, message.from);
          const gate = addresseeGate || senderGate;
          const gateSide = addresseeGate ? 'addressee' : (senderGate ? 'sender' : '');
          if (gate) {
            plan.push({
              label,
              target,
              handle: pick ? pick.agent : null,
              pick,
              presenceSession,
              boxDir,
              relative,
              message,
              gate,
              gateSide,
              mtime: item.mtimeMs,
              since: item.mtimeMs || since,
              sha256,
              cause: '',
            });
            plannedForMessage += 1;
            continue;
          }
          /*
           * 0283: занятость и отказ называются ДО лимитов и для ВСЕХ писем, а не только для answer. Раньше request шёл мимо этой проверки и вручался занятой сессии, а info до решения не доходил вовсе. Живая сессия в работе — это ход; спящий или простаивающий адресат — idle.
           */
          const busy = Boolean(pick && pick.agent && pick.agent.running === true);
          const decision = wakeDecision({
            status,
            replyToStatus: answerRef && answerRef.replyToStatus,
            replyToAuthor: answerRef && answerRef.replyToAuthor,
            path: relative,
            from: message.from,
            subject: message.subject,
          }, { self: label, idle: !busy, inTurn: busy, throttled: false, processAnswers: true });
          if (!decision.wake) {
            noteDecision(ctx.journalPassCtx, {
              box: boxDir,
              letter: relative,
              to: label,
              participant: label,
              root: '',
              branch: decision.cause,
              cause: decision.cause,
              status,
            });
            /* 0273: отказ (в т.ч. skip:in-turn/skip:active) уже назван этому письму. */
            markDecided(boxDir, relative);
            /*
             * 0210/0283: «сессия занята» — не отказ, а «сейчас нельзя». Письмо обязано уйти следующим тиком после освобождения, а не ждать ctx.RETRY_AFTER_MS (120 с): временная причина снимает отметку «попытка была», постоянные (skip:self, skip:cooldown) её сохраняют.
             */
            if (decision.cause === 'skip:in-turn' || decision.cause === 'skip:active') {
              ctx.retried.delete(item.file + '\u0000' + item.mtimeMs);
            }
            continue;
          }
          const threadKey = message.thread || path.dirname(relative);
          /*
           * 0283: лимиты применяются единообразно ко ВСЕМ письмам. Обход окна ветки для request/answer (0215/0218) убран: с «долг будит» любой статус считался бы действием, обход стал бы вечным и окно ветки исчезло бы. Лимит ящика не обходился никогда и не обходится.
           *
           * Вопрос лимита отделён от вручения: fits() ничего не пишет, а mark() ставится после реальной отправки (ниже) — неудачная доставка окно не съедает.
           */
          const limit = typeof ctx.wakeThrottle.fits === 'function'
            ? ctx.wakeThrottle.fits(boxDir, threadKey, at.getTime())
            : ctx.wakeThrottle.allow(boxDir, threadKey, at.getTime());
          if (!limit.allowed) {
            noteDecision(ctx.journalPassCtx, {
              box: boxDir,
              letter: relative,
              to: label,
              participant: label,
              root: '',
              branch: 'skip:cooldown',
              cause: 'skip:cooldown',
              status,
              /* 0284: отказ называет, чьё окно держит — ветки (60 с) или ящика (120 с). */
              limit: limit.limit,
              waitMs: limit.waitMs,
            });
            /* 0273: ожидание названо — no-plan по этому письму не пишется. */
            markDecided(boxDir, relative);
            continue;
          }
          const cause = decision.cause;
          /*
           * Доставка только принявшим уже проверена выше (gate): сюда доходят только письма, которым квитанция не мешает.
           */
          /*
           * The record is keyed by root+node+start, so the start must be unique per message: the file's own write time is both unique and honest.
           */
          plan.push({
            label,
            target,
            handle: pick ? pick.agent : null,
            pick,
            presenceSession,
            boxDir,
            relative,
            message,
            gate,
            gateSide,
            mtime: item.mtimeMs,
            since: item.mtimeMs || since,
            sha256,
            cause,
          });
          plannedForMessage += 1;
        }
        /*
         * 0273: «нет плана» — причина только для письма, которому в этом проходе не назвали НИ ОДНОЙ другой. Иначе skip:in-turn/skip:cooldown получали вторую строку skip:no-plan, и журнал врал о двух причинах на одно письмо.
         */
        if (plannedForMessage === 0 && !decidedLetters.has(normalizePath(path.join(boxDir, relative)))) {
          /*
           * 0221: ни один адресат не попал в план — письмо останется в ящике и будет повторяться в skip:cooldown. Причина пишется один раз на проход.
           */
          noteDecision(ctx.journalPassCtx, {
            box: boxDir,
            letter: relative,
            to: message.to,
            participant: message.to,
            root: '',
            branch: 'skip:no-plan',
            cause: 'labels=[' + targets.join(',') + '] from=' + String(message.from || '')
              + ' fromRoot=' + String(fromRoot || '') + ' status=' + status
              + ' labelsSize=' + labels.size
              + ' resolved=[' + targets.map((t) => {
                const hit = labels.get(t.toLowerCase()) || labels.get(t);
                return t + '=' + String(hit || 'NONE');
              }).join(',') + ']',
          });
        }
      }
      /*
       * One wake per session, not per file: the reader must see the whole batch at once. The run record stays one per message, because each message is a separate fact.
       */
      const groups = new Map();
      for (const item of plan) {
        const session = item.handle
          ? String(item.handle.sessionId || item.handle.session || item.handle.id || '')
          : '';
        /*
         * Приглашение — своя группа: гейт квитанции не должен его задержать, а ждущее в ящике обычное письмо того же адресата — не должно проехать вместе с исключением. Иначе одна группа либо теряет приглашение, либо доставляет то, чему ещё рано (задание 0020).
         */
        const invitationItem = String(item.message.status || '').toLowerCase() === 'invitation';
        const key = (session ? 'session:' + session : 'root:' + normalizePath(item.target))
          + (invitationItem ? '|invitation' : '');
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push(item);
      }
      for (const [key, allItems] of groups) {
        /*
         * A pass carries at most MAX_WAKE_ITEMS letters per addressee; the rest stays unseen and goes out on the next pass, so a long sleep cannot produce a wall of text.
         */
        const firstActivity = allItems[0].pick && allItems[0].pick.activityAt
          ? Number(allItems[0].pick.activityAt)
          : 0;
        const items = allItems.slice(0, ctx.MAX_WAKE_ITEMS).map((item) => ({
          ...item,
          /* Older than the addressee's last activity: it is backlog, not news. */
          backlog: firstActivity > 0 && Date.parse(item.message.at || '') < firstActivity,
        }));
        const handle = items[0].handle;
        /*
         * Батч — ОДНО сообщение (задание 0111): дайджест перечисляет все письма тика с путём, автором, темой и статусом. Он включается только когда в пачке есть answer: обычные request/report сохраняют прежний текст пробуждения (0081), и ответ получает строку «ход не обязателен, если вопрос закрыт».
         */
        const hasAnswer = items.some((item) => String(item.message.status || '').trim().toLowerCase() === 'answer');
        const text = hasAnswer
          ? buildWakeDigest(items.map((item) => ({
            path: item.relative,
            file: item.message.file,
            from: item.message.from,
            subject: item.message.subject,
            status: item.message.status,
          })))
          : wakeText(items.map((item) => ({ message: item.message, boxDir: item.boxDir, backlog: item.backlog })));
        let sent = false;
        let allArchived = false;
        /*
         * Задание 0153 (D1): `sent` — «проход обработал пачку без ошибки», а `handed` — «письмо реально вручено агенту» (sendMessage / controller.prompt / spawn). Отметку ctx.seen и запись в списке доставленного даёт только второе: box-only и выключенная доставка оставляют письмо pending, и оно ждёт в ящике.
         */
        let handed = false;
        /*
         * 0314: реальный id сессии адресата для памяти «вручено, но не обработано». Живая сессия/вручение в неё — её id; запуск — childId; продолжение без childId — freshest id возобновлённой сессии. Нет id — записи нет.
         */
        let deliverySession = '';
        let deliveryKind = 'bus';
        let target = key.replace(/^session:/u, '');
        let reason = items[0].pick ? items[0].pick.reason : 'spawn';
        let activityAt = items[0].pick && items[0].pick.activityAt
          ? new Date(items[0].pick.activityAt).toISOString()
          : null;
        let failure = null;
        /** Where the reader actually runs, and how we know it. */
        let readerCwd = handle && typeof handle.cwd === 'string' && handle.cwd.trim() ? handle.cwd.trim() : '';
        let cwdSource = readerCwd ? 'session' : '';
        /* Квитанции ещё нет: в сессию не доставляем — письмо остаётся в ящике. */
        const gate = items.map((item) => item.gate).find(Boolean) || '';
        /*
         * The addressee's own freshest session, by journal: the one sessionController will resume and hand the letter to. This is delivery INTO the session, not beside it.
         */
        const controller = ctx.getSessionController();
        const sidJournal = ctx.activityFor(items[0].target, { now: at.getTime() });
        /*
         * Freshest first, but not only one: a session owned by subagent routing refuses a direct prompt ("is owned by subagent routing", workflow --57), and the operator's own session is usually right behind it.
         */
        const spawned = ctx.spawnedCache.get(items[0].target)
          || spawnedSessionIds(launchFilePath(ctx.runtime, items[0].target));
        ctx.spawnedCache.set(items[0].target, spawned);
        const sidCandidates = deliverableSessions(
          [...sidJournal.entries()].sort((left, right) => right[1] - left[1]).map(([id]) => id),
          spawned,
          ctx.peerSessions,
          items[0].label,
          archived,
        );
        const presenceSession = items[0].presenceSession || '';
        if (presenceSession) {
          const rest = sidCandidates.filter((id) => id !== presenceSession);
          sidCandidates.splice(0, sidCandidates.length, presenceSession, ...rest.slice(0, 2));
        }
        const rawPeerBinding = ctx.peerSessions && typeof ctx.peerSessions.get === 'function'
          ? ctx.peerSessions.get(String(items[0].label || '').trim().toLowerCase())
          : (ctx.peerSessions ? ctx.peerSessions[String(items[0].label || '').trim().toLowerCase()] : '');
        const peerBinding = archived.has(String(rawPeerBinding || '').trim()) ? '' : rawPeerBinding;
        const targetChoice = chooseDeliveryTarget({
          presenceSession,
          nodeSessions: typeof peerBinding === 'string' && peerBinding.trim() ? [peerBinding.trim()] : [],
          fallbackSession: sidCandidates[0] || '',
        });
        if (gate) {
          /* Квитанции нет: письмо ждёт в ящике, ctx.seen не трогаем. */
          sent = true;
          reason = 'box-only';
          target = 'box-only';
          cwdSource = 'queued';
        } else if (handle || (controller && sidCandidates.length > 0 && typeof controller.prompt === 'function')) {
          /*
           * 0262: живой агент принимает send(message, target, wakeup), где message — объект DSH с id/content/source. Прежние формы ({text} одним аргументом) падали на state[target].length, поэтому вручение идёт общим модулем lib/agent-message.js: followup → send(next-turn) → sendMessage. Отказ всех способов — повод для ОБЩЕГО резерва controller.prompt, а не только failure.
           */
          if (handle) {
            /*
             * 0453: адресат выбран по журналу (pick/presence), его активность известна — передаём mtime сессии и часы тика как доказательство живости. Простаивающая сессия (running:false) с свежим журналом получает письмо; без данных о живости отказ 0446 остаётся.
             */
            const handleSession = String(handle.sessionId || handle.session || handle.id || '');
            const pickAt = items[0].pick ? Number(items[0].pick.activityAt) : NaN;
            const journalAt = Number(sidJournal.get(handleSession));
            const attempt = await sendViaHandle(handle, text, {
              timeoutMs: ctx.deliveryTimeoutMs,
              ...freshnessOf(
                Number.isFinite(journalAt) ? journalAt : pickAt,
                at.getTime(),
              ),
            });
            if (attempt.ok) {
              sent = true;
              handed = true;
              deliverySession = handleSession;
              deliveryKind = String(handleSession) === presenceSession ? 'presence' : 'node';
            } else {
              failure = 'служба агентов отвергла все формы: '
                + (attempt.errors.length > 0 ? attempt.errors.join(' | ') : 'нет подходящего способа');
            }
          }
          if (!handed && controller && sidCandidates.length > 0 && typeof controller.prompt === 'function') {
            const requestId = 'exchange:' + items[0].relative;
            const refused = [];
            for (const sessionId of sidCandidates) {
              try {
                /*
                 * ctx.get('sessionController') is the Remote facade: prompt(request, signal) takes a real AbortSignal as the second argument, builds the durable user-rpc source itself (rpcId = requestId) and resumes the session when it is cold.
                 */
                const bridge = typeof AbortController === 'function' ? new AbortController() : null;
                await withTimeout(
                  controller.prompt(
                    { sessionId, content: [{ type: 'text', text }], mode: 'queue', requestId },
                    bridge ? bridge.signal : undefined,
                  ),
                  ctx.deliveryTimeoutMs,
                  'доставка в сессию адресата',
                );
                sent = true;
                handed = true;
                /* Presence names the target: the delivery reason must say so. */
                reason = presenceSession && String(sessionId) === presenceSession ? 'presence' : 'session-bus';
                target = sessionId;
                deliverySession = String(sessionId);
                deliveryKind = String(sessionId) === targetChoice.session ? targetChoice.kind : 'bus';
                failure = '';
                if (!handle) {
                  /* The recipient is the addressee's own session; its working directory is the fact. */
                  const actual = readSessionCwd(sessionId, ctx.options);
                  readerCwd = actual || '';
                  cwdSource = actual ? 'session' : 'queued';
                }
                break;
              } catch (error) {
                const why = error && error.message ? error.message : String(error);
                refused.push(sessionId + ': ' + why);
                /*
                 * 0292 R8: presence — адрес, а не гарантия. Запись может быть свежей по TTL, а названная ею сессия уже мертва; её отказ не должен обрывать перебор до живой сессии того же воркспейса (старая схема), иначе письмо висит pending до конца TTL (24 ч). Для остальных кандидатов правило прежнее: перебор продолжает только отказ ownership, любой другой — настоящая ошибка.
                 */
                const fromPresence = presenceSession && String(sessionId) === presenceSession;
                if (!/owned by subagent/iu.test(why) && !fromPresence) break;
              }
            }
            if (!sent) {
              failure = handle
                ? failure + ' | controller: ' + refused.join('; ')
                : 'доставка в сессию адресата не удалась: ' + refused.join('; ');
            }
          }
        } else if (!ctx.spawnWhenAsleep) {
          /*
           * The letter is delivered in the only way that creates no twin: it lies in the box, and the addressee's own agent reads it on its next run.
           *
           * Это НЕ вручение (задание 0153): письмо остаётся pending — без отметки ctx.seen, с причиной skip:delivery-off в журнале — и уйдёт при первой возможности.
           */
          sent = true;
          reason = 'box-only';
          target = 'box-only';
          cwdSource = 'queued';
        } else if ((agents || []).some((agent) => {
          const label = String((agent && (agent.label || agent.name)) || '');
          return agent && agent.running !== false
            && label.startsWith('exchange:')
            && label.slice('exchange:'.length) === path.basename(items[0].target);
        })) {
          /*
           * One reader per workspace: a second agent for the same addressee reads the same letter twice, and fills the parent's child limit that a scheduled run needs.
           */
          failure = 'адресат «' + items[0].label + '» уже поднимается запуском exchange: — сообщение ждёт его';
        } else if (at.getTime() - (ctx.spawnedAt.get(normalizePath(items[0].target)) || 0) < ctx.SPAWN_COOLDOWN_MS) {
          failure = 'адресат «' + items[0].label + '» поднимался меньше '
            + Math.round(ctx.SPAWN_COOLDOWN_MS / 1000) + ' с назад — сообщение ждёт следующего прохода';
        } else if ((() => {
          const ids = [...ctx.activityFor(items[0].target, { now: at.getTime() }).keys()].map(String).filter(Boolean);
          return ids.length > 0 && ids.every((id) => archived.has(id));
        })()) {
          allArchived = true;
          sent = true;
          target = 'box-only';
          reason = 'skip:all-archived';
          cwdSource = 'queued';
        } else {
          ctx.spawnedAt.set(normalizePath(items[0].target), at.getTime());
          try {
            /*
             * The freshest session of the addressee workspace is the one to wake: it is the operator's own conversation there, not a new one we would invent.
             */
            const journal = ctx.activityFor(items[0].target, { now: at.getTime() });
            const freshest = [...journal.entries()].filter(([id]) => !archived.has(String(id)))
              .sort((left, right) => right[1] - left[1])[0];
            const started = await withTimeout(
              spawnAddressee(ctx.agentsPassCtx, items[0].target, text, freshest ? freshest[0] : undefined),
              ctx.deliveryTimeoutMs,
              'запуск адресата',
            );
            sent = true;
            handed = true;
            ctx.startErrors.delete(normalizePath(items[0].target));
            target = started.childId || (started.resumed ? 'resume' : 'spawn');
            /* 0314: id реальной сессии; «resume» без childId — не id, записи не будет. */
            deliverySession = started.childId
              ? String(started.childId)
              : (started.resumed && freshest ? String(freshest[0]) : '');
            /* Say which of the two happened: a resumed session is not a new agent. */
            reason = started.resumed ? 'resume' : 'spawn';
            deliveryKind = 'node';
            /*
             * The fact first: the host writes the session's real working directory into its cache. Only when it is not there yet do we fall back to what we asked for — and then the record says so instead of pretending.
             */
            /*
             * The host writes the session cache a moment after the start, so one immediate read usually finds nothing and would make every spawn "partial" (reported by a live run, 20:18). Wait briefly for the fact instead of giving up on it.
             */
            let actual = readSessionCwd(String(started.childId || ''), ctx.options);
            for (let attempt = 0; !actual && attempt < 8; attempt += 1) {
              await new Promise((resolve) => setTimeout(resolve, 150));
              actual = readSessionCwd(String(started.childId || ''), ctx.options);
            }
            readerCwd = actual || items[0].target;
            cwdSource = actual ? 'session' : 'requested';
          } catch (error) {
            /*
             * A failed start must not hold the cooldown: otherwise the next retry lands inside the window and waits again, and the record shows only "cooldown" while the real reason is lost. Clear the stamp, keep the reason.
             */
            ctx.spawnedAt.delete(normalizePath(items[0].target));
            failure = 'адресат «' + items[0].label + '» не поднят: '
              + (error && error.message ? error.message : error);
            ctx.startErrors.set(normalizePath(items[0].target), failure);
            ctx.warn('обмен: ' + failure);
          }
        }
        for (const item of items) {
          const wake = {
            target,
            reason,
            ...(activityAt ? { activityAt } : {}),
          };
          noteRun(ctx.runtime, {
            root: item.target,
            node: item.label,
            kind: 'exchange',
            since: item.since,
            /* Финальная запись называет момент закрытия: done/partial/error — все. */
            finishedAt: Date.now(),
            /*
             * Two different facts, and they must not be confused (found by workflow, --46): `addressee` is where the letter was MEANT to go; `cwd` is where the reader actually worked, and only when the host told us — for a live session from its handle, for a fresh start from the request we sent. A field that just repeats the addressee proves nothing, so `cwdSource` says which case it is and `cwdMismatch` is computed, not assumed.
             */
            addressee: item.target,
            state: sent
              ? (cwdSource === 'session' || cwdSource === 'queued' ? 'done' : 'partial')
              : 'error',
            delivered: item.relative,
            /* How the delivery happened, even when nothing was started (box-only). */
            ...(cwdSource ? { cwdSource } : {}),
            ...(readerCwd ? {
              /* `cwd` is what we asked for; `agentCwd` is where the agent really worked. */
              cwd: item.target,
              agentCwd: cwdSource === 'session' ? readerCwd : null,
              cwdSource,
              /*
               * A mismatch is computed from the fact. Without the fact the field stays null and the run is partial, so acceptance cannot mistake an intention for proof.
               */
              cwdMismatch: cwdSource === 'session' ? normalizePath(readerCwd) !== normalizePath(item.target) : null,
            } : {}),
            wake,
            ...(sent ? {} : {
              message: failure
                ? (failure.includes('не поднят') || !ctx.startErrors.has(normalizePath(item.target))
                  ? failure
                  : failure + '; последняя ошибка запуска: ' + ctx.startErrors.get(normalizePath(item.target)))
                : 'сообщение не доставлено',
            }),
          });
          /*
           * Решение по КАЖДОМУ письму (задание 0048): тишины быть не должно. Ветка gate называет метку стороны, delivered — сессию вручения; box-only значит, что живой сессии нет, и письмо ждёт в ящике.
           */
          if (gate) {
            /*
             * Задание 0159: устаревшая квитанция — не «нет квитанции». Отдельная ветка называет её в журнале, и check-exchange переводит её словами.
             */
            const why = item.gate === 'disconnected'
              ? 'disconnected'
              : (item.gate === 'stale' ? 'stale-receipt' : 'invited');
            noteDecision(ctx.journalPassCtx, {
              box: item.boxDir,
              letter: item.relative,
              to: item.message.to,
              participant: item.label,
              root: item.target,
              branch: 'gate:' + why,
              /* Чья квитанция держит письмо: адресата или отправителя (0159). */
              ...(item.gateSide ? { gateSide: item.gateSide } : {}),
            });
          }
          /* Гейт — не доставка: в списке доставленного письма нет, оно ждёт в ящике. */
          if (sent && !gate) {
            /*
             * boxOnly = письмо осталось в ящике, то есть НЕ вручено. Отметка ctx.seen ставится только за вручение (задание 0153, D1), поэтому такого письма нет и в списке доставленного: delivery-off/no-session — ожидание, не доставка.
             */
            const boxOnly = !handed;
            /*
             * box-only значит «в сессию не доставлено» по двум разным причинам (задание 0099): доставка выключена совсем (wakeSpawn=false и живой сессии нет) — это skip:delivery-off, а не потеря; во всех прочих случаях это прежнее no-session: письмо ждёт своего агента.
             */
            const deliveryOff = boxOnly && !ctx.spawnWhenAsleep;
            const sessionId = boxOnly || target === 'spawn' || target === 'resume' ? '' : String(target || '');
            noteDecision(ctx.journalPassCtx, {
              box: item.boxDir,
              letter: item.relative,
              to: item.message.to,
              participant: item.label,
              root: item.target,
              ...(sessionId ? { session: sessionId } : {}),
              branch: allArchived ? 'skip:all-archived' : (deliveryOff ? 'skip:delivery-off' : (boxOnly ? 'no-session' : 'delivered')),
              ...(allArchived ? { cause: 'все сессии адресата архивные' } : (item.cause ? { cause: item.cause } : {})),
              /* sha256 содержимого: по нему следующий скан узнает доставленное. */
              ...(boxOnly ? {} : { sha256: item.sha256 }),
            });
            if (handed) delivered.push({ label: item.label, file: item.relative, target, reason });
          } else if (!sent) {
            noteDecision(ctx.journalPassCtx, {
              box: item.boxDir,
              letter: item.relative,
              to: item.message.to,
              participant: item.label,
              root: item.target,
              branch: 'error:' + (failure || 'сообщение не доставлено'),
            });
          } else if (!handed) {
            /*
             * 0220: «проход прошёл, но вручения нет» раньше было молчанием — письма висели в retry, а в журнале не было ни delivered, ни error. Теперь это отдельная строка с причиной: по ней видно, какая ветка доставки отказала.
             */
            noteDecision(ctx.journalPassCtx, {
              box: item.boxDir,
              letter: item.relative,
              to: item.message.to,
              participant: item.label,
              root: item.target,
              branch: 'no-handover',
              cause: failure || ('target=' + String(target || '') + ', reason=' + String(reason || '')),
            });
          }
        }
        /*
         * Отметка «прочитано» ставится только за вручение (задание 0153, D1): одна пачка — одно вручение, поэтому ctx.seen получают все её письма. Пачка, оставшаяся в ящике, НЕ помечается: письмо pending, а следующий проход попробует снова.
         */
        if (sent && !gate && handed) {
          /*
           * 0283: лимитом считается КАЖДОЕ доставленное пробуждение, а не только ответ (0111): окно ветки 60 с и ящика 120 с держат любой статус. 0284: пачка писем одного тика — ОДНО пробуждение ящика: mark() зовётся с общим временем тика, и строгий ящик считает его одним подъёмом.
           */
          for (const item of items) {
            ctx.seen.set(item.message.file, item.mtime);
            ctx.seenDirty = true;
            ctx.wakeThrottle.mark(item.boxDir, item.message.thread || path.dirname(item.relative), at.getTime());
          }
          /* 0314: вручено — ещё не прочитано; запись ждёт turn/end адресата. */
          const verdict = deliveryVerdict({ delivered: handed, kind: deliveryKind });
          ctx.notePendingRead(items, deliverySession, at, verdict.autoRead ? deliveryKind : 'bus');
          /*
           * The letters beyond the cap were marked as "tried" during the scan; that stamp would hold them back for ctx.RETRY_AFTER_MS. They are not a failure - they simply did not fit into this wake - so the stamp is cleared and the next pass takes them.
           */
          for (const item of allItems.slice(items.length)) {
            ctx.retried.delete(item.message.file + '\u0000' + item.mtime);
          }
        } else if (sent) {
          /*
           * Письмо не доставлено, но и не забыто (гейт папки, box-only, выключенная доставка): пробу повторит следующий проход, иначе квитанция, пришедшая через минуту, или появившаяся живая сессия не включили бы доставку. Отметка «попытка была» снимается со всей пачки, включая остаток сверх лимита MAX_WAKE_ITEMS: ctx.MAX_WAKE_ITEMS это не ошибка, а ожидание.
           */
          for (const item of allItems) {
            ctx.retried.delete(item.message.file + '\u0000' + item.mtime);
          }
        }
      }
      /*
       * 0341: повторная подача answer. Идёт ПОСЛЕ первого вручения этого прохода: свежие письма занимают окно лимита раньше, а эскалация честно называет отказ skip:cooldown и повторяется следующим тиком.
       */
      if (escalationDue.length > 0) {
        const escalated = await escalatePendingReads(ctx.pendingPassCtx, escalationDue, at, { dirs, archived });
        for (const item of escalated) delivered.push(item);
      }
      deliveredCount = delivered.length;
      return delivered;
    } finally {
      ctx.ticking = false;
      ctx.passes += 1;
      ctx.lastPassAt = Date.now();
      /* Persist before the telemetry line: the size it reports is the one a restart will see. */
      saveSeen(ctx.journalPassCtx);
      /*
       * 0210: ранний выход (корней нет, ящиков нет, ошибка) тоже тик. Его heartbeat называет 0 осмотренных файлов, чтобы молчание не выдавалось за «писем нет».
       */
      if (!heartbeatWritten) heartbeatWritten = ctx.beat(ctx.clockNow(), scannedCount) !== null;
      telemetry({
        event: 'pass', passes: ctx.passes, seen: ctx.seen.size, delivered: deliveredCount, roots: rootCount,
        unwatchedBoxes: ctx.lastUnwatchedBoxes.slice(),
        unwatched: ctx.lastUnwatched.slice(),
        addedBoxes: ctx.lastAddedBoxes.slice(),
        addedCount: ctx.lastAddedBoxes.length,
        watchedCount: ctx.lastWatchedBoxCount,
        unwatchedCount: ctx.lastUnwatchedBoxes.length,
        /*
         * Прежнее имя `catchUp` обещало «догон по окну»: с 0153 окна доставки нет, первый проход отличается только тем, что он первый.
         */
        ...(ctx.passes === 1 ? { firstPass: deliveredCount } : {}),
      });
    }
  }

