/**
 * 0476: детерминированное уведомление таймкипера — только monitor и время.
 *
 * Модуль не знает про provider/model узла-таймкипера и не вызывает модель:
 * решение о фазе (warn/start/end/idle) считается из поля monitor и момента.
 * Собирает уведомление тем же monitorStateAt/timekeeperNotice, что и раньше;
 * непокрытие модели координатора — отдельная фаза uncovered.
 *
 * 0750: модель координатора — живая (её передаёт активация из
 * agent.model.current()). Уведомляет ровно одна запись monitor — та, которую
 * выбрал monitorEntryForModel для этой модели; чужие записи, включая дубли с
 * тем же каноническим провайдером, молчат. Это отменяет часть 0588: прежний
 * перебор всех записей больше не даёт по письму на каждую. Общая запись без
 * provider/model, как и раньше, покрывает любую модель; если покрывающей записи
 * нет — ровно одно uncovered-уведомление. Пустой/битый монитор молчит.
 */
import { timekeeperNotice } from './agent-message.js';
import { monitorEntryForModel, monitorStateAt, monitorUncoveredNotice } from './schedule.js';

/** Запись монитора, которую можно считать: provider, model и непустые periods. */
function usableRecord(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const provider = String(entry.provider || '').trim();
  const model = String(entry.model || '').trim();
  if (!provider || !model) return null;
  if (!Array.isArray(entry.periods) || entry.periods.length === 0) return null;
  return { entry, provider, model };
}

/**
 * Уведомление одной записи в момент at или null: битая запись и фаза без письма
 * (inside/idle) пропускаются, не ломая соседние.
 *
 * 0750: текст получает «для provider/model» только когда usable-записей
 * несколько — для одной записи поведение и текст остаются прежними
 * (обратная совместимость).
 */
function recordNotice(found, at, multi) {
  let state;
  try {
    state = monitorStateAt(found.entry, at);
  } catch {
    /* битая запись не мешает назвать окно соседней */
    return null;
  }
  if (state.state !== 'warn' && state.state !== 'start' && state.state !== 'end') return null;
  const text = timekeeperNotice(state);
  if (!text) return null;
  return {
    phase: state.state,
    state,
    text: multi ? text + ' для ' + found.provider + '/' + found.model : text,
    /* 0750: модель в ключе уведомления — окна разных моделей не схлопываются. */
    key: [found.provider, found.model, state.activationAt.toISOString()].join('\u0000'),
    entry: found.entry,
  };
}

/**
 * Уведомления в момент at — ровно по выбранной записи monitor (0750).
 *
 * @param monitor - поле monitor узла-таймкипера: записи { provider?, model?, periods }.
 * @param coordinator - { provider, model } координатора (модель узла-таймкипера не нужна).
 * @param at - момент времени, Date.
 * @returns массив из одного уведомления { phase:'warn'|'start'|'end'|'uncovered',
 *   text, key, entry?, state? } или пустой массив.
 *   Пустой монитор или координатор без провайдера/модели — пустой массив.
 */
export function timekeeperNoticesAt(monitor, coordinator, at = new Date()) {
  const list = Array.isArray(monitor) ? monitor : [];
  if (list.length === 0) return [];
  const provider = typeof coordinator?.provider === 'string' ? coordinator.provider.trim() : '';
  const model = typeof coordinator?.model === 'string' ? coordinator.model.trim() : '';
  /* Координатор без модели молчит, как раньше: непокрытие не о ком. */
  if (!provider || !model) return [];
  const usable = list.map(usableRecord).filter(Boolean);
  const covered = monitorEntryForModel(list, provider, model);
  if (!covered) {
    /*
     * 0750: покрывающей записи нет — только одно uncovered-уведомление
     * координатору. Чужие записи monitor не уведомляют (0588 отменён здесь).
     */
    const uncovered = monitorUncoveredNotice(list, provider, model, at);
    return [{ phase: 'uncovered', text: uncovered.text, key: uncovered.key }];
  }
  /* Общая запись (без provider/model): прежний текст без имени модели. */
  if (!String(covered.provider || '').trim() && !String(covered.model || '').trim()) {
    const general = recordNotice({ entry: covered, provider, model }, at, false);
    return general
      ? [{ ...general, key: [provider, model, general.state.activationAt.toISOString()].join('\u0000') }]
      : [];
  }
  /*
   * 0750: конкретная запись — только она. Запись ищется среди usable: без
   * периодов (или битая) она не образует окна, и уведомлений нет.
   */
  const found = usable.find((item) => item.entry === covered);
  if (!found) return [];
  const notice = recordNotice(found, at, usable.length > 1);
  return notice ? [notice] : [];
}

/**
 * Фаза уведомления в момент at — обёртка обратной совместимости: первое
 * уведомление из списка или idle. Поведение для одной записи прежнее.
 *
 * @param monitor - поле monitor узла-таймкипера.
 * @param coordinator - { provider, model } координатора.
 * @param at - момент времени, Date.
 * @returns {{phase:'idle'|'warn'|'start'|'end'|'uncovered', text?:string, state?:object,
 *   entry?:object, key?:string}}.
 */
export function timekeeperNoticeAt(monitor, coordinator, at = new Date()) {
  const list = Array.isArray(monitor) ? monitor : [];
  const first = timekeeperNoticesAt(list, coordinator, at)[0];
  if (first) return first;
  /* Прежняя форма idle: состояние записи координатора, если она есть. */
  const provider = typeof coordinator?.provider === 'string' ? coordinator.provider.trim() : '';
  const model = typeof coordinator?.model === 'string' ? coordinator.model.trim() : '';
  const entry = provider && model ? monitorEntryForModel(list, provider, model) : null;
  if (!entry) return { phase: 'idle' };
  try {
    return { phase: 'idle', state: monitorStateAt(entry, at), entry };
  } catch {
    return { phase: 'idle' };
  }
}
