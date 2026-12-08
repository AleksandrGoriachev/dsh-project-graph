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
 */
import { enqueuePending, flushPending, removePending } from './timekeeper-pending.js';

/**
 * Состояние активации для записи о поздней доставке: восстанавливается по
 * моменту уведомления тем же расчётом, что и в активации (логу нужен период).
 */
function queuedState(node, coordinator, entry, noticeAt) {
  try {
    const moment = new Date(entry.at);
    const notice = Number.isFinite(moment.getTime()) ? noticeAt(node.monitor, coordinator, moment) : null;
    if (notice && notice.state && notice.text === entry.text) return notice.state;
  } catch {
    /* момент нечитаем: запись останется с фазой из очереди */
  }
  return { state: entry.phase, period: null };
}

export function createTimekeeperActivation(deps) {
  const {
    coordinatorNodeOf,
    coordinatorHandle,
    deliverToHandle,
    writeTimekeeperLog,
    recordTimekeeper,
    timekeeperNoticeAt,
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
   *
   * @returns запись о доставке в сессию или null (журнальный путь).
   */
  return async function activateTimekeeper(root, node, graph, at) {
    const coordinator = coordinatorNodeOf(graph);
    if (!coordinator) return null;
    /* 0562: догоняем начало внутри периода, одно письмо на период. */
    let phase = timekeeperNoticeAt(node.monitor, coordinator, at);
    let catchup = false;
    if (phase.phase === 'idle' && phase.state && phase.state.state === 'inside' && phase.entry) {
      const inside = { ...phase.state, state: 'start' };
      if (!sentNotices.has(noticeKey(root, node, phase.entry, inside))) {
        const text = timekeeperNotice(inside);
        if (text) { phase = { phase: 'start', state: inside, text, entry: phase.entry }; catchup = true; }
      }
    }
    const noticed = phase.phase === 'warn' || phase.phase === 'start' || phase.phase === 'end';
    const key = noticed
      ? (catchup
        ? [root, node.id, phase.state.activationAt.toISOString(), 'catchup'].join('\u0000')
        : noticeKey(root, node, phase.entry, phase.state))
      : null;
    /*
     * Ключи, которые этот вызов вручает сам: у догоняющего письма их два — его
     * собственный и ключ пропущенного start, который догоняется. Такие записи
     * из очереди убираются, а не досылаются: иначе одно письмо придёт дважды.
     */
    const coveredKeys = noticed ? [key] : [];
    if (catchup) coveredKeys.push(noticeKey(root, node, phase.entry, phase.state));

    /** 0579: поздняя доставка записи очереди тем же адресатом, что и обычная. */
    const deliverLate = async (queued) => {
      let pick = null;
      try { pick = coordinatorHandle(root, coordinator, at); } catch { pick = null; }
      const handle = pick && pick.agent ? pick.agent : null;
      if (!handle) {
        warn('таймкипер «' + node.id + '»: уведомление «' + queued.phase + '» ждёт в очереди — живой сессии координатора нет');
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
      const logged = writeTimekeeperLog(root, node, queuedState(node, coordinator, queued, timekeeperNoticeAt),
        queued.text, 'session', 'доставлено позже, в очереди с ' + queued.queuedAt, at);
      if (logged.ok) loggedNotices.add(queued.key + '\u0000late');
      sentNotices.add(queued.key);
      return true;
    };

    /*
     * 0579: сначала очередь — иначе тик с фазой idle не досылает пропущенное.
     * Уведомление этой же активации из очереди исключается: его пробует обычный
     * путь ниже, поэтому одна активация даёт одну журнальную запись (кейс 4).
     */
    for (const coveredKey of coveredKeys) await removePending({ root, key: coveredKey });
    await flushPending({ root, now: at, deliver: deliverLate });

    if (phase.phase === 'idle') return null;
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
    if (sentNotices.has(key)) return null;
    /* Причины отказов копятся: в логе и журнале должно быть видно, почему. */
    const reasons = [];
    let delivered = false;

    /* Канал 1: живая сессия координатора — адресат по правилу 0446. */
    let pick = null;
    try { pick = coordinatorHandle(root, coordinator, at); } catch { pick = null; }
    const handle = pick && pick.agent ? pick.agent : null;
    if (!handle) {
      reasons.push('нет живой сессии координатора');
      if (!loggedNotices.has(key)) warn('таймкипер «' + node.id + '»: живой сессии координатора нет — уведомление пишется в лог таймкипера');
    } else {
      /* deliverToHandle отказ возвращает, а не бросает; бросок тоже не отменяет лог. */
      let attempt;
      try {
        attempt = await deliverToHandle(handle, text, {
          wrap: (promise, what) => withTimeout(promise, WAKE_DELIVERY_TIMEOUT_MS, what),
          now: at.getTime(),
          activityAt: pick.activityAt,
        });
      } catch (error) {
        attempt = { ok: false, errors: [errorText(error)] };
      }
      if (attempt.ok) delivered = true;
      else {
        const reason = attempt.errors.join(' | ') || 'нет способа вручения';
        reasons.push(reason);
        if (!loggedNotices.has(key)) warn('таймкипер «' + node.id + '»: живая сессия координатора письмо не приняла: ' + reason);
      }
    }

    /* Канал 2 (обязательный): лог таймкипера; одна запись на момент активации. */
    const logged = loggedNotices.has(key)
      ? { ok: true }
      : writeTimekeeperLog(root, node, state, text, delivered ? 'session' : 'journal', reasons.join(' | '), at);
    if (logged.ok) loggedNotices.add(key);
    else reasons.push('лог таймкипера не записан: ' + logged.reason);
    /*
     * 0446: доставка не доказана — дедупликация не съедается, следующий тик
     * того же окна пробует снова. 0412: отказ лога не меняет state и канал.
     */
    if (delivered) sentNotices.add(key);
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
      activationAt: state.activationAt.toISOString(),
    };
  };
}
