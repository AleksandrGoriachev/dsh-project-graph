/**
 * 0476: детерминированное уведомление таймкипера — только monitor и время.
 *
 * Модуль не знает про provider/model узла-таймкипера и не вызывает модель:
 * решение о фазе (warn/start/end/idle) считается из поля monitor и момента.
 * Собирает уведомление тем же monitorStateAt/timekeeperNotice, что и раньше;
 * непокрытие модели координатора — отдельная фаза uncovered.
 *
 * 0588: один узел обслуживает расписания НЕСКОЛЬКИХ моделей. Записи monitor
 * живут своими окнами независимо: каждое активное окно даёт своё уведомление,
 * а модель названа в тексте. Ровно один uncovered — если модель координатора не
 * покрыта ни одной записью. Пустой/битый монитор молчит.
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
 * 0588: текст получает «для provider/model» только когда записей несколько —
 * для одной записи поведение и текст остаются прежними (обратная совместимость).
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
    /* 0588: модель в ключе — окна разных моделей в одном тике не схлопываются. */
    key: [found.provider, found.model, state.activationAt.toISOString()].join('\u0000'),
    entry: found.entry,
  };
}

/**
 * Уведомления в момент at — по одному на каждое активное окно записи monitor.
 *
 * @param monitor - поле monitor узла-таймкипера: записи { provider?, model?, periods }.
 * @param coordinator - { provider, model } координатора (модель узла-таймкипера не нужна).
 * @param at - момент времени, Date.
 * @returns массив { phase:'warn'|'start'|'end'|'uncovered', text, key, entry?, state? }.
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
  const notices = [];
  for (const found of usable) {
    const notice = recordNotice(found, at, usable.length > 1);
    if (notice) notices.push(notice);
  }
  if (!covered) {
    /* 0447: непустой монитор без модели координатора — видимое непокрытие. */
    const uncovered = monitorUncoveredNotice(list, provider, model, at);
    /* 0588: у одной записи поведение прежнее — непокрытие без письма соседней модели. */
    if (usable.length === 1) return [{ phase: 'uncovered', text: uncovered.text, key: uncovered.key }];
    notices.push({ phase: 'uncovered', text: uncovered.text, key: uncovered.key });
    return notices;
  }
  /* Общая запись (без provider/model): прежний текст без имени модели. */
  if (!String(covered.provider || '').trim() && !String(covered.model || '').trim()) {
    const general = recordNotice({ entry: covered, provider, model }, at, false);
    if (general) {
      notices.push({ ...general, key: [provider, model, general.state.activationAt.toISOString()].join('\u0000') });
    }
  }
  return notices;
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
