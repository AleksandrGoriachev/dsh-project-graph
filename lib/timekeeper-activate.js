/**
 * 0578: активация таймкипера вынесена из lib/scheduler.js один в один.
 *
 * Модуль не знает про планировщик: всё, что нужно функции из его замыкания,
 * приходит через deps фабрики createTimekeeperActivation(deps). Тело, порядок
 * веток, дедупликация и тексты лога не менялись.
 *
 * 0579: перед ветками активации проходится очередь недоставленных уведомлений
 * (lib/timekeeper-pending.js): пропущенное ранее письмо досылается, в том числе
 * когда текущая фаза уже idle. Уведомление, вручить которое не удалось, ставится
 * в очередь (журнальная запись остаётся фактом попытки), а не теряется.
 *
 * 0588: один узел обслуживает расписания нескольких моделей; каждое уведомление
 * проходит прежний путь (очередь → доставка → журнал) независимо.
 *
 * 0750: для живого координатора модель берётся из agent.model.current()
 * (тот же coordinatorHandle, что ищет адресата доставки), а не из статического
 * узла; перебор всех записей monitor отменён — уведомляет и догоняет только
 * выбранная monitorEntryForModel запись. Живой модели/сессии нет — прежний
 * node.provider/model (журнальные тики и общая запись не ломаются).
 *
 * 0594: устаревший start не отправляется. Перед warn/start (обычным, догоняющим
 * и из очереди) проверяется, что момент активации ещё внутри окна: `at` за
 * концом окна — письма нет. Уже отправленное помнит не только экземпляр, но и
 * устойчивый след lib/timekeeper-sent.js, поэтому дубль start после перезапуска
 * не рождается. end — один раз и не позже 10 минут после конца окна.
 *
 * 0661: окно опознаётся ЗАПИСЬЮ монитора, а не маршрутом. База окна — номер
 * записи в массиве monitor, момент активации и фаза; provider/model в неё не
 * входят. Записи остаются разными окнами, но 0750 уведомляет только запись,
 * выбранную для модели координатора; смена маршрута внутри одной записи и
 * повторные тики того же окна — ни одного лишнего.
 * Догоняющая (catchup) и поздняя (late) доставки сверяются с базой окна, а не со
 * своим суффиксом: доставленное окно не досылается. Журнальный след (0446)
 * остаётся за случаем «доставки не было» и состоявшуюся доставку не отменяет.
 */
import { enqueuePending, flushPending, removePending } from './timekeeper-pending.js';
import { timekeeperNoticesAt } from './timekeeper-notice.js';
import { monitorCoveredInStructure, monitorEntryForModel, monitorStateAt } from './schedule.js';
import { JOURNAL_SUFFIX, hasSent, markSent, pruneSent } from './timekeeper-sent.js';
import { storeDir } from './store.js';
/* 0740: адресат таймкипера — только валидный id своей сессии. */
import { addressIdOf, belongsToRoot, isValidAddressId, refuseReason } from './session-address.js';

/* 0594: end дальше этого допуска после конца окна считается устаревшим. */
const END_TOLERANCE_MS = 10 * 60 * 1000;

/** Каталог хранилища корня: сбой резолвера не роняет тик. */
function sentDirOf(root) {
  try { return storeDir(root); } catch { return ''; }
}

/**
 * 0594: окно уже не то, за которое отвечает уведомление. warn/start — момент
 * активации за концом окна; end — опоздал больше допуска. Неизвестный конец
 * окна (старая запись очереди) письмо не гасит: у неё прежние правила.
 */
function windowGone(phase, state, moment) {
  const endAt = state && state.endAt instanceof Date ? state.endAt.getTime() : NaN;
  if (!Number.isFinite(endAt)) return false;
  const nowMs = moment instanceof Date ? moment.getTime() : NaN;
  if (!Number.isFinite(nowMs)) return false;
  if (phase === 'warn' || phase === 'start') return nowMs >= endAt;
  if (phase === 'end') return nowMs - endAt > END_TOLERANCE_MS;
  return false;
}

/**
 * Состояние активации для записи о поздней доставке: восстанавливается по
 * моменту уведомления тем же расчётом, что и в активации (логу нужен период).
 */
function queuedState(node, coordinator, entry) {
  try {
    const moment = new Date(entry.at);
    if (!Number.isFinite(moment.getTime())) return { state: entry.phase, period: null };
    /* 0588: уведомление ищется по тексту — в нём названа модель записи. */
    const notice = timekeeperNoticesAt(node.monitor, coordinator, moment)
      .find((item) => item.text === entry.text);
    if (notice && notice.state) return notice.state;
  } catch {
    /* момент нечитаем: запись останется с фазой из очереди */
  }
  return { state: entry.phase, period: null };
}

/**
 * 0661: база окна из ключа активации — первые пять полей [root, узел, номер
 * записи монитора, момент, фаза] без суффикса пути доставки (catchup, late).
 * Ключ прежнего формата (с provider/model) базой не считается: номера записи в
 * нём нет, а маршрут — не признак окна.
 */
function baseKeyFromKey(key) {
  if (typeof key !== 'string' || !key) return '';
  const parts = key.split('\u0000');
  if (parts.length < 5 || !/^\d+$/u.test(parts[2]) || !Number.isFinite(Date.parse(parts[3]))) return '';
  return parts.slice(0, 5).join('\u0000');
}

export function createTimekeeperActivation(deps) {
  const {
    coordinatorNodeOf,
    coordinatorHandle,
    deliverToHandle,
    readActivity,
    writeTimekeeperLog,
    recordTimekeeper,
    timekeeperNotice,
    noticeKey,
    warn,
    sentNotices,
    loggedNotices,
    uncoveredNotices,
    withTimeout,
    WAKE_DELIVERY_TIMEOUT_MS,
    errorText,
  } = deps;

  /**
   * Активация таймкипера по монитору (0344). Каналов два: живая сессия
   * координатора (адресат — резолвер 0446) и обязательный собственный лог.
   * Модели нет или вне окна — молчание. Отказ любого канала не роняет тик.
   * 0446: неудача — deliveredVia 'journal' с причиной в логе; дедупликация не
   * съедается (следующий тик пробует снова), но запись лога одна на момент.
   * 0579: очередь недоставленных — перед расчётом веток, до раннего выхода.
   * 0750: уведомление одно — по записи, покрывающей живую модель координатора;
   * чужие окна монитора молчат.
   *
   * @returns первая запись о доставке в сессию или null (журнальный путь).
   */
  return async function activateTimekeeper(root, node, graph, at) {
    /** 0740: причина отказа адресату или ''; журнал активности — из deps. */
    const refusalOf = (handle, pick) => {
      const id = addressIdOf(handle);
      if (!isValidAddressId(id)) return refuseReason(handle, root);
      let activity = new Map();
      try {
        if (typeof readActivity === 'function') {
          activity = readActivity(root, at instanceof Date && Number.isFinite(at.getTime()) ? at.getTime() : Date.now());
        }
      } catch { activity = new Map(); }
      /* presence и валидная память доставки — доказательство принадлежности; чужой cwd всё равно отвергнут. */
      const options = { activity, presenceOk: Boolean(pick && (pick.reason === 'presence' || pick.reason === 'remembered')) };
      return belongsToRoot(handle, root, options) ? '' : refuseReason(handle, root, options);
    };
    const staticCoordinator = coordinatorNodeOf(graph);
    if (!staticCoordinator) return null;
    /*
     * 0750: модель координатора — живая. Тот же резолвер coordinatorHandle, что
     * ищет адресата доставки, отдаёт handle; его agent.model.current() называет
     * текущую выборку модели. Нет живой сессии, выборки или провайдера/модели —
     * прежний статический маршрут узла (fallback журнальных тиков).
     */
    let coordinator = staticCoordinator;
    let livePick;
    let livePickReady = false;
    try {
      livePick = coordinatorHandle(root, staticCoordinator, at);
      livePickReady = true;
      const liveAgent = livePick && livePick.agent ? livePick.agent : null;
      const selection = liveAgent && liveAgent.model && typeof liveAgent.model.current === 'function'
        ? liveAgent.model.current()
        : null;
      const liveProvider = selection && typeof selection.provider === 'string' ? selection.provider.trim() : '';
      const liveModel = selection && typeof selection.model === 'string' ? selection.model.trim() : '';
      if (liveProvider && liveModel) coordinator = { ...staticCoordinator, provider: liveProvider, model: liveModel };
    } catch {
      /* сбой живого резолвера не важнее тика: остаётся статический маршрут */
    }
    /*
     * 0750: модель и доставка используют один и тот же резолвер и один handle:
     * повторный вызов менял бы причину адресации (память уже запомнена первым).
     */
    const pickCoordinator = () => {
      if (livePickReady) return livePick;
      try {
        livePick = coordinatorHandle(root, coordinator, at);
      } catch {
        livePick = null;
      }
      livePickReady = true;
      return livePick;
    };
    /*
     * 0594: устойчивый след отправленного — в хранилище корня. Тик начинается с
     * уборки просроченного следа; сбой файла только называется, письма идут.
     */
    const sentDir = sentDirOf(root);
    try { if (sentDir) pruneSent(sentDir, { now: at }); } catch { /* уборка не важнее тика */ }
    const remembered = (key) => Boolean(key) && Boolean(sentDir) && hasSent(sentDir, key);
    const remember = (key, when) => {
      if (!key || !sentDir) return;
      try { markSent(sentDir, key, when); } catch { /* след не важнее тика */ }
    };
    const monitorList = Array.isArray(node.monitor) ? node.monitor : [];
    /*
     * 0661: окно различает номер записи монитора, а не маршрут: provider/model
     * остаются в тексте уведомления и записи прогона, но не в ключе.
     */
    const indexOfEntry = (entry) => (entry && typeof entry === 'object' ? monitorList.indexOf(entry) : -1);
    const keyOfEntry = (entry, state) => noticeKey(root, node, entry, state, indexOfEntry(entry));
    let notices = timekeeperNoticesAt(node.monitor, coordinator, at);
    /*
     * 0562: догоняем начало внутри периода, одно письмо на период.
     * 0750: догоняется только запись, выбранная monitorEntryForModel для модели
     * координатора; чужие записи monitor (включая дубли того же канонического
     * провайдера) не догоняются и не уведомляют. Текст берётся тем же расчётом,
     * что и обычное start-письмо (включая имя модели).
     */
    const provider = String(coordinator.provider || '').trim();
    const model = String(coordinator.model || '').trim();
    const covered = provider && model ? monitorEntryForModel(monitorList, provider, model) : null;
    /*
     * 0609: непокрытие — свойство структуры. Если модель координатора покрывает
     * монитор другого узла, фаза uncovered этого узла не отправляется и не
     * пишется в журнал; warn/start/end собственных записей не меняются.
     */
    const graphNodes = Array.isArray(graph && graph.nodes) ? graph.nodes : [];
    if (monitorCoveredInStructure(graphNodes, provider, model)) {
      for (let index = notices.length - 1; index >= 0; index -= 1) {
        if (notices[index] && notices[index].phase === 'uncovered') notices.splice(index, 1);
      }
    }
    /*
     * 0661: база окна записи — [root, узел, номер записи монитора, момент, фаза].
     * Маршрут provider/model в неё не входит. Уже отправленное окно не строится
     * ни одним маршрутом; из нескольких уведомлений одного окна в тике остаётся
     * одно — второго письма тому же координатору не будет.
     */
    const baseKeyOfNotice = (phase) => {
      if (!phase || typeof phase.phase !== 'string') return null;
      if (phase.phase !== 'warn' && phase.phase !== 'start' && phase.phase !== 'end') return null;
      const state = phase.state;
      /* 0594: без момента активации ключ бессмыслен — запись очереди не строится. */
      if (!state || !(state.activationAt instanceof Date) || !Number.isFinite(state.activationAt.getTime())) return null;
      return keyOfEntry(phase.entry, state);
    };
    const windowSent = (base) => Boolean(base) && (sentNotices.has(base) || remembered(base));
    const tickWindows = new Set();
    notices = notices.filter((phase) => {
      const base = baseKeyOfNotice(phase);
      if (!base) return true;
      if (windowSent(base) || tickWindows.has(base)) return false;
      tickWindows.add(base);
      return true;
    });
    /*
     * 0750: догоняющая доставка — только по выбранной записи. Раньше перебор
     * шёл по всем записям monitor (0588); теперь чужая модель не догоняется.
     * Общая запись (covered без provider/model) остаётся покрытием и догоняется.
     */
    if (provider && model && covered) {
      const entry = covered;
      if (entry && typeof entry === 'object'
        && Array.isArray(entry.periods) && entry.periods.length > 0) {
        let state;
        try {
          state = monitorStateAt(entry, at);
        } catch {
          state = null;
        }
        if (state && state.state === 'inside' && state.startAt instanceof Date) {
          /*
           * 0757: догоняющее письмо в живую сессию — только при живом handle
           * координатора (то же условие, что у обычной доставки). Без сессии
           * догон имеет смысл, лишь пока start этой записи ещё нигде не записан:
           * так первый тик внутри периода (0750) получает одну журнальную запись
           * start, а следующие тики, когда start уже в журнале, её не повторяют.
           */
          const catchupPick = pickCoordinator();
          const catchupHandle = catchupPick && catchupPick.agent ? catchupPick.agent : null;
          const inside = { ...state, state: 'start' };
          /*
           * 0594: start этого окна уже отправлен (в этом экземпляре или прошлом) —
           * догоняющее письмо не повторяет его и не пишет вторую запись журнала.
           * 0661: сверка — по базе окна записи, а не по маршруту.
           */
          const startKey = keyOfEntry(entry, inside);
          const journaled = (key) => loggedNotices.has(key) || remembered(key + JOURNAL_SUFFIX);
          /* 0757: журнальный догон помнится своим ключом с суффиксом catchup. */
          const startJournaled = journaled(startKey) || journaled(startKey + '\u0000catchup');
          if (!windowSent(startKey) && !tickWindows.has(startKey) && (catchupHandle || !startJournaled)) {
            let text = '';
            try {
              const startNotice = timekeeperNoticesAt(node.monitor, coordinator, state.startAt)
                .find((item) => item.entry === entry && item.phase === 'start');
              if (startNotice) text = startNotice.text;
            } catch {
              /* начало не читается: ниже останется прежний текст */
            }
            if (!text) text = timekeeperNotice(inside);
            if (text) {
              tickWindows.add(startKey);
              notices.push({ phase: 'start', state: inside, text, entry, catchup: true });
            }
          }
        }
      }
    }

    /** Ключ активации уведомления: база окна; у догоняющего — суффикс catchup. */
    const keyOfNotice = (phase) => {
      const base = baseKeyOfNotice(phase);
      if (!base) return null;
      /* 0594: у догоняющего свой суффикс — фаза теперь уже в самом ключе. */
      return phase.catchup === true ? base + '\u0000catchup' : base;
    };

    /**
     * 0661: база окна записи очереди для ключа прежнего формата (без номера
     * записи): запись монитора ищется по тексту уведомления в том же моменте.
     */
    const baseKeyOfQueued = (queued) => {
      const moment = new Date(Date.parse(String(queued.at)));
      if (!Number.isFinite(moment.getTime())) return '';
      const phase = typeof queued.phase === 'string' && queued.phase ? queued.phase : 'unknown';
      let entry = null;
      try {
        const notice = timekeeperNoticesAt(node.monitor, coordinator, moment)
          .find((item) => item.text === queued.text);
        if (notice) entry = notice.entry;
      } catch {
        /* битый монитор: остаётся база без записи */
      }
      return keyOfEntry(entry, { activationAt: moment, state: phase });
    };

    /** 0579: поздняя доставка записи очереди тем же адресатом, что и обычная. */
    const deliverLate = async (queued) => {
      const queuedKey = typeof queued.key === 'string' ? queued.key : '';
      const queuedPhase = typeof queued.phase === 'string' ? queued.phase : '';
      const lateState = queuedState(node, coordinator, queued);
      /*
       * 0594: запись очереди с моментом закрытого окна не досылается — именно она
       * давала start после end (09.12, 07:00:56). Устаревшее просто забывается.
       */
      if (windowGone(queuedPhase, lateState, at)) {
        warn('таймкипер «' + node.id + '»: устаревшее уведомление «' + (queuedPhase || 'неизвестная фаза')
          + '» не отправлено — окно уже закрыто');
        return true;
      }
      /*
       * 0661: окно опознаётся базой (запись монитора, момент, фаза), а не
       * суффиксом своего ключа: доставленное окно не досылается, под каким бы
       * суффиксом запись ни лежала в очереди.
       */
      const lateBase = baseKeyFromKey(queuedKey) || baseKeyOfQueued(queued);
      if (lateBase && windowSent(lateBase)) return true;
      /* 0594: отправленное прошлым экземпляром не повторяется. */
      if (remembered(queuedKey)) return true;
      const pick = pickCoordinator();
      const handle = pick && pick.agent ? pick.agent : null;
      if (!handle) {
        warn('таймкипер «' + node.id + '»: уведомление «' + queued.phase + '» ждёт в очереди — живой сессии координатора нет');
        return false;
      }
      const refusal = refusalOf(handle, pick);
      if (refusal) {
        warn('таймкипер «' + node.id + '»: отложенное уведомление не отправлено: ' + refusal);
        return false;
      }
      let attempt;
      try {
        attempt = await deliverToHandle(handle, queued.text, {
          wrap: (promise, what) => withTimeout(promise, WAKE_DELIVERY_TIMEOUT_MS, what),
          now: at.getTime(),
          activityAt: pick.activityAt,
        });
      } catch (error) {
        attempt = { ok: false, errors: [errorText(error)] };
      }
      if (!attempt.ok) {
        warn('таймкипер «' + node.id + '»: отложенное уведомление не принято: '
          + (attempt.errors.join(' | ') || 'нет способа вручения'));
        return false;
      }
      /*
       * 0579: журнальная попытка уже заняла ключ активации в loggedNotices —
       * без своего суффикса запись session о поздней доставке не появилась бы.
       */
      const logged = writeTimekeeperLog(root, node, queuedState(node, coordinator, queued),
        queued.text, 'session', 'доставлено позже, в очереди с ' + queued.queuedAt, at);
      if (logged.ok) loggedNotices.add(queued.key + '\u0000late');
      /* 0594: поздняя доставка — тоже факт «отправлено», его помнит след. */
      if (queuedKey) remember(queuedKey, at);
      if (logged.ok) remember(queuedKey + JOURNAL_SUFFIX, at);
      if (queuedKey) sentNotices.add(queuedKey);
      /* 0661: доставленное окно помнится базой — поздний путь больше не повторится. */
      if (lateBase && lateBase !== queuedKey) remember(lateBase, at);
      if (lateBase) sentNotices.add(lateBase);
      return true;
    };

    /*
     * 0579: сначала очередь — иначе тик без уведомлений не досылает пропущенное.
     * 0588: из очереди исключаются ключи ВСЕХ уведомлений этого тика: их пробует
     * обычный путь ниже, поэтому одна активация даёт одну журнальную запись.
     */
    for (const phase of notices) {
      const coveredKey = keyOfNotice(phase);
      if (coveredKey) await removePending({ root, key: coveredKey });
      if (phase.catchup === true) await removePending({ root, key: baseKeyOfNotice(phase) });
    }
    await flushPending({ root, now: at, deliver: deliverLate });

    /**
     * Прежний путь одного уведомления: очередь уже пройдена, дальше доставка и
     * журнал. Возвращается запись о доставке в сессию или null (журнальный путь).
     */
    async function runNotice(phase) {
      const key = keyOfNotice(phase);
      const base = baseKeyOfNotice(phase);

      /*
       * 0447: монитор непустой, но модели координатора в нём нет — это видимое
       * непокрытие, а не тишина. Письма нет; одна запись в лог на окно.
       */
      if (phase.phase === 'uncovered') {
        const uncoveredKey = [root, node.id, phase.key].join('\u0000');
        if (uncoveredNotices.has(uncoveredKey)) return null;
        const logged = writeTimekeeperLog(root, node, { state: 'uncovered', period: null }, phase.text,
          'journal', 'монитор не покрывает модель координатора', at);
        if (logged.ok) uncoveredNotices.add(uncoveredKey);
        return null;
      }
      const { state, text } = phase;
      /*
       * 0661: уже отправленное окно-фаза не повторяется ни одним маршрутом.
       * Сверка идёт по базе окна (запись монитора + момент + фаза): суффикс
       * catchup и provider/model на решение не влияют. Журнальный след доставку
       * не съедает — 0446 живёт под отдельным журнальным ключом.
       */
      if (windowSent(base)) return null;
      if (key && key !== base && sentNotices.has(key)) return null;
      /*
       * 0594: уже отправленное (в этом экземпляре или прошлом) не повторяется, а
       * warn/start закрытого окна вообще не отправляется: start после end — тот
       * самый живой дефект 09.12.
       */
      if (remembered(key)) return null;
      if (windowGone(phase.phase, state, at)) {
        warn('таймкипер «' + node.id + '»: устаревшее уведомление «' + phase.phase
          + '» не отправлено — окно уже закрыто');
        return null;
      }
      /* Причины отказов копятся: в логе и журнале должно быть видно, почему. */
      const reasons = [];
      let delivered = false;

      /* Канал 1: живая сессия координатора — адресат по правилу 0446. */
      const pick = pickCoordinator();
      const handle = pick && pick.agent ? pick.agent : null;
      if (!handle) {
        reasons.push('нет живой сессии координатора');
        if (!loggedNotices.has(key)) warn('таймкипер «' + node.id + '»: живой сессии координатора нет — уведомление пишется в лог таймкипера');
      } else {
        const refusal = refusalOf(handle, pick);
        /* deliverToHandle отказ возвращает, а не бросает; бросок тоже не отменяет лог. */
        let attempt;
        if (refusal) {
          attempt = { ok: false, errors: [refusal] };
        } else {
          try {
            attempt = await deliverToHandle(handle, text, {
              wrap: (promise, what) => withTimeout(promise, WAKE_DELIVERY_TIMEOUT_MS, what),
              now: at.getTime(),
              activityAt: pick.activityAt,
            });
          } catch (error) {
            attempt = { ok: false, errors: [errorText(error)] };
          }
        }
        if (attempt.ok) delivered = true;
        else {
          const reason = attempt.errors.join(' | ') || 'нет способа вручения';
          reasons.push(reason);
          if (!loggedNotices.has(key)) warn('таймкипер «' + node.id + '»: живая сессия координатора письмо не приняла: ' + reason);
        }
      }

      /*
       * Канал 2 (обязательный): лог таймкипера; одна запись на момент активации.
       * 0635: `at` — момент вручения, его и получает лог полем now, поэтому
       * queuedAt у session-записи — момент вручения, а не момент записи строки.
       * 0594: повтор журнальной попытки в новом экземпляре не плодит строку, но
       * доставку в живую сессию журнальный след не съедает (0446).
       */
      const logged = loggedNotices.has(key) || (!delivered && remembered(key + JOURNAL_SUFFIX))
        ? { ok: true }
        : writeTimekeeperLog(root, node, state, text, delivered ? 'session' : 'journal', reasons.join(' | '), at);
      if (logged.ok) {
        loggedNotices.add(key);
        /* 0594: факт записи в журнал — тоже след, но под журнальным ключом. */
        remember(key + JOURNAL_SUFFIX, at);
      } else reasons.push('лог таймкипера не записан: ' + logged.reason);
      /*
       * 0446: доставка не доказана — дедупликация не съедается, следующий тик
       * того же окна пробует снова. 0412: отказ лога не меняет state и канал.
       */
      if (delivered) {
        if (key) sentNotices.add(key);
        /*
         * 0594: доставленное в сессию помнит устойчивый след — новый экземпляр
         * молчит. 0661: помнится БАЗА окна, поэтому догоняющая и поздняя
         * доставки того же окна тоже молчат, под каким бы суффиксом ни пришли.
         */
        if (base) {
          sentNotices.add(base);
          remember(base, at);
        } else if (key) remember(key, at);
      }
      const failed = !delivered && !logged.ok;
      recordTimekeeper(root, node, state, text, {
        state: failed ? 'error' : 'done',
        via: delivered ? 'session' : 'journal',
        ...(pick ? { addressing: pick.reason } : {}),
        ...(logged.ok ? {} : { reason: reasons.join(' | ') }),
      });
      if (!delivered) {
        /* 0579: письмо не ушло — запись очереди, чтобы следующий тик дослал. */
        await enqueuePending({
          root,
          entry: {
            key,
            phase: state.state,
            text,
            at: state.activationAt.toISOString(),
            queuedAt: at.toISOString(),
            attempts: 0,
          },
        });
        return null;
      }
      return {
        node: node.id,
        kind: 'timekeeper',
        phase: state.state,
        text,
        deliveredVia: 'session',
        /* 0635: вручено в очередь сессии, а не «доставлено и прочитано». */
        deliveryState: 'queued',
        queuedAt: at.toISOString(),
        activationAt: state.activationAt.toISOString(),
      };
    }

    let first = null;
    for (const phase of notices) {
      const record = await runNotice(phase);
      if (!first && record) first = record;
    }
    return first;
  };
}
