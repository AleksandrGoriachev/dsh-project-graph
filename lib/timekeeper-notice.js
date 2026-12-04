/**
 * 0476: детерминированное уведомление таймкипера — только monitor и время.
 *
 * Модуль не знает про provider/model узла-таймкипера и не вызывает модель:
 * решение о фазе (warn/start/end/idle) считается из поля monitor и момента.
 * Собирает уведомление тем же monitorStateAt/timekeeperNotice, что и раньше;
 * непокрытие модели координатора — отдельная фаза uncovered.
 */
import { timekeeperNotice } from './agent-message.js';
import { monitorEntryForModel, monitorStateAt, monitorUncoveredNotice } from './schedule.js';

/**
 * Фаза уведомления в момент at.
 *
 * @param monitor - поле monitor узла-таймкипера: записи { provider?, model?, periods }.
 * @param coordinator - { provider, model } координатора (модель узла-таймкипера не нужна).
 * @param at - момент времени, Date.
 * @returns {{phase:'idle'|'warn'|'start'|'end'|'uncovered', text?:string, state?:object,
 *   entry?:object, key?:string, reason?:string}}.
 */
export function timekeeperNoticeAt(monitor, coordinator, at = new Date()) {
  const list = Array.isArray(monitor) ? monitor : [];
  if (list.length === 0) return { phase: 'idle' };
  const provider = typeof coordinator?.provider === 'string' ? coordinator.provider.trim() : '';
  const model = typeof coordinator?.model === 'string' ? coordinator.model.trim() : '';
  const entry = monitorEntryForModel(list, provider, model);
  if (!entry) {
    /* Пустой монитор молчит; непустой без модели координатора — тоже тишина. */
    if (!provider || !model) return { phase: 'idle' };
    const uncovered = monitorUncoveredNotice(list, provider, model, at);
    return { phase: 'uncovered', text: uncovered.text, key: uncovered.key };
  }
  const state = monitorStateAt(entry, at);
  if (state.state !== 'warn' && state.state !== 'start' && state.state !== 'end') {
    return { phase: 'idle', state, entry };
  }
  const text = timekeeperNotice(state);
  if (!text) return { phase: 'idle', state, entry };
  return { phase: state.state, state, text, entry };
}
