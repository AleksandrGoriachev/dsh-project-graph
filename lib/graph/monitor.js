/**
 * Чтение поля узла monitor (задание 0344) — вынесено из lib/graph.js
 * механически (задание 0424). Поведение, коды и тексты ошибок прежние;
 * модуль чистый: только значения на входе и находки на выходе.
 */
import { parseTimeOfDay } from '../schedule.js';
import { isPlainObject, note, text } from './common.js';

/** Допустимые дни недели периода (0425): ISO 8601, 1 — понедельник, 7 — воскресенье. */
const MONITOR_DAYS_RANGE = '1..7 (1 — понедельник, 7 — воскресенье)';

/**
 * Дни недели периода (0425): необязательный массив различных целых 1..7 по
 * возрастанию. Поля нет — период действует каждый день, и ключа в записи нет:
 * обратная совместимость важнее единообразия формы. Пустой массив, повтор,
 * нецелое и значение вне 1..7 — null: читатель задания сам называет ошибку.
 *
 * @param value - значение поля days как оно пришло из JSON.
 * @returns массив дней по возрастанию или null, если поле не принято.
 */
function readMonitorDays(value) {
  if (!Array.isArray(value) || value.length === 0) return null;
  const days = [];
  for (const day of value) {
    if (!Number.isInteger(day) || day < 1 || day > 7 || days.includes(day)) return null;
    days.push(day);
  }
  return days.sort((left, right) => left - right);
}

/**
 * Поле узла monitor (задание 0344): модели координатора и периоды их останова.
 *
 * Запись — пара provider+model и произвольное число периодов start..end с
 * предупреждением leadMinutes и необязательными днями недели days (0425).
 * Ошибки называются словами и с адресом поля:
 * человек правит JSON руками, и «битый монитор» без места правки — тупик.
 * Дубликат пары и пересечение периодов — ошибка: один и тот же останов,
 * заданный дважды, дал бы два письма координатору.
 *
 * @returns { monitor, errors }: monitor === null — поле не принято целиком;
 *   ошибки уже в форме note() с file/node.
 */
export function readNodeMonitor(raw, nodeId, file) {
  const errors = [];
  const fail = (code, message) => errors.push(note(code, message, { file, node: nodeId }));
  if (!Array.isArray(raw)) {
    fail('invalid-monitor',
      'у узла «' + nodeId + '» monitor должен быть массивом записей '
        + '{ provider, model, periods: [{ start, end, leadMinutes }] }');
    return { monitor: null, errors };
  }
  const monitor = [];
  const seen = new Map();
  raw.forEach((entry, index) => {
    const at = 'monitor[' + index + ']';
    if (!isPlainObject(entry)) {
      fail('invalid-monitor', 'у узла «' + nodeId + '» ' + at
        + ' должен быть объектом { provider, model, periods }');
      return;
    }
    /*
     * 0447: запись без provider и model — «общая», для любой модели координатора.
     * Отсутствие полей допустимо; явно пустая строка остаётся ошибкой, чтобы
     * опечатка в поле не превращала запись в общую незаметно.
     */
    const hasProvider = entry.provider !== undefined && entry.provider !== null;
    const hasModel = entry.model !== undefined && entry.model !== null;
    const general = !hasProvider && !hasModel;
    const provider = text(entry.provider);
    const model = text(entry.model);
    let accepted = true;
    if (!general && !provider) {
      fail('invalid-monitor-provider', 'у узла «' + nodeId + '» ' + at
        + '.provider должен быть непустой строкой — провайдер модели координатора');
      accepted = false;
    }
    if (!general && !model) {
      fail('invalid-monitor-model', 'у узла «' + nodeId + '» ' + at
        + '.model должен быть непустой строкой — модель координатора, например "deepseek-v4.1-flash"');
      accepted = false;
    }
    if (provider && model) {
      const key = provider + '\u0000' + model;
      if (seen.has(key)) {
        fail('duplicate-monitor-model', 'у узла «' + nodeId + '» monitor: пара provider «' + provider
          + '» + model «' + model + '» объявлена дважды (monitor[' + seen.get(key) + '] и ' + at
          + ') — у одной модели один монитор');
        accepted = false;
      } else {
        seen.set(key, index);
      }
    }
    const periods = [];
    if (entry.periods === undefined) {
      fail('invalid-monitor-periods', 'у узла «' + nodeId + '» ' + at
        + '.periods должен быть массивом периодов { start, end, leadMinutes }');
      accepted = false;
    } else if (!Array.isArray(entry.periods)) {
      fail('invalid-monitor-periods', 'у узла «' + nodeId + '» ' + at
        + '.periods должен быть массивом периодов { start, end, leadMinutes }');
      accepted = false;
    } else {
      entry.periods.forEach((period, periodIndex) => {
        const periodAt = at + '.periods[' + periodIndex + ']';
        if (!isPlainObject(period)) {
          fail('invalid-monitor-period', 'у узла «' + nodeId + '» ' + periodAt
            + ' должен быть объектом { start, end, leadMinutes }');
          accepted = false;
          return;
        }
        const start = text(period.start);
        const end = text(period.end);
        const startParts = parseTimeOfDay(start);
        const endParts = parseTimeOfDay(end);
        if (!startParts) {
          fail('invalid-monitor-start', 'у узла «' + nodeId + '» ' + periodAt
            + '.start должен быть временем строго HH:MM, например "09:00"');
          accepted = false;
          return;
        }
        if (!endParts) {
          fail('invalid-monitor-end', 'у узла «' + nodeId + '» ' + periodAt
            + '.end должен быть временем строго HH:MM, например "13:00"');
          accepted = false;
          return;
        }
        if (endParts.hour * 60 + endParts.minute <= startParts.hour * 60 + startParts.minute) {
          fail('invalid-monitor-end', 'у узла «' + nodeId + '» ' + periodAt
            + '.end должен быть позже start: «' + start + '» -> «' + end + '»');
          accepted = false;
          return;
        }
        const leadMinutes = period.leadMinutes;
        if (!Number.isInteger(leadMinutes) || leadMinutes < 0 || leadMinutes > 720) {
          fail('invalid-monitor-lead', 'у узла «' + nodeId + '» ' + periodAt
            + '.leadMinutes должен быть целым числом 0..720 (минут до останова), получено '
            + JSON.stringify(leadMinutes));
          accepted = false;
          return;
        }
        /*
         * 0425: дни недели проверяются после leadMinutes и до пересечения
         * периодов — порядок проверок из задания. Поля нет — период действует
         * каждый день, и ключа days в принятой записи нет.
         */
        const acceptedPeriod = { start, end, leadMinutes };
        if (period.days !== undefined) {
          const days = readMonitorDays(period.days);
          if (!days) {
            fail('invalid-monitor-days', 'у узла «' + nodeId + '» ' + periodAt
              + '.days должен быть непустым массивом различных целых чисел ' + MONITOR_DAYS_RANGE
              + ', например [1, 2, 3], получено ' + JSON.stringify(period.days));
            accepted = false;
            return;
          }
          acceptedPeriod.days = days;
        }
        periods.push(acceptedPeriod);
      });
    }
    /*
     * Пересечение проверяется по уже принятым периодам: у половины битых
     * границ нет, и сравнивать нечего. Касание end == start пересечением не
     * считается — это два соседних окна.
     */
    for (let left = 0; left < periods.length; left += 1) {
      for (let right = left + 1; right < periods.length; right += 1) {
        const first = periods[left];
        const second = periods[right];
        const firstStart = parseTimeOfDay(first.start).hour * 60 + parseTimeOfDay(first.start).minute;
        const firstEnd = parseTimeOfDay(first.end).hour * 60 + parseTimeOfDay(first.end).minute;
        const secondStart = parseTimeOfDay(second.start).hour * 60 + parseTimeOfDay(second.start).minute;
        const secondEnd = parseTimeOfDay(second.end).hour * 60 + parseTimeOfDay(second.end).minute;
        if (firstStart < secondEnd && secondStart < firstEnd) {
          fail('overlapping-monitor-periods', 'у узла «' + nodeId + '» ' + at
            + ': периоды «' + first.start + '–' + first.end + '» и «' + second.start + '–' + second.end
            + '» пересекаются — один и тот же останов не задают дважды');
          accepted = false;
        }
      }
    }
    /* 0447: у общей записи полей provider/model нет — их не подменяют догадкой. */
    if (accepted) monitor.push(general ? { periods } : { provider, model, periods });
  });
  return { monitor, errors };
}
