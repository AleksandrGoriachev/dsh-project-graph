/**
 * Daily schedules: when a node runs next, and what the panel calls it.
 *
 * A node may declare `schedule: { at: "HH:MM", timeZone: "Europe/Moscow" }`.
 * The one rule that matters: a missed window is never caught up. "Next run"
 * means the next wall-clock occurrence strictly after `now`; if today's time has
 * already come or is coming right now, the answer is tomorrow.
 *
 * Nothing here touches the filesystem: the graph validator and HTTP reader
 * share these functions, and tests can pin them to a fixed `now`.
 */

/** Strict HH:MM, 24-hour: "9:00" and "24:00" are not schedule times. */
export const TIME_OF_DAY = /^([01]\d|2[0-3]):([0-5]\d)$/u;

/** How often the host asks whether a scheduled node is due. */
export const SCHEDULE_TICK_MS = 30_000;

/**
 * A run may start this long after its time (one tick late, plus slack for a
 * busy event loop). Anything later was a missed window and is skipped, not
 * replayed.
 */
export const SCHEDULE_GRACE_MS = 60_000;

const DAY_MS = 24 * 60 * 60 * 1000;
const FORMATTERS = new Map();

function formatterFor(timeZone) {
  let formatter = FORMATTERS.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    FORMATTERS.set(timeZone, formatter);
  }
  return formatter;
}

/** Is this a time zone `Intl` knows? Empty and garbage are both refused. */
export function isValidTimeZone(timeZone) {
  const zone = typeof timeZone === 'string' ? timeZone.trim() : '';
  if (!zone) return false;
  try {
    formatterFor(zone);
    return true;
  } catch {
    return false;
  }
}

/** Parse "HH:MM" into hour/minute, or null when the field is malformed. */
export function parseTimeOfDay(at) {
  const match = TIME_OF_DAY.exec(typeof at === 'string' ? at.trim() : '');
  if (!match) return null;
  return { hour: Number(match[1]), minute: Number(match[2]) };
}

/** Wall-clock parts of one instant in a time zone. */
function partsAt(timeZone, instant) {
  const values = {};
  for (const part of formatterFor(timeZone).formatToParts(instant)) {
    if (part.type !== 'literal') values[part.type] = Number(part.value);
  }
  return values;
}

/** Offset of a zone at an instant, in milliseconds (wall clock minus UTC). */
function offsetAt(timeZone, instant) {
  const parts = partsAt(timeZone, instant);
  const wall = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
  return wall - Math.floor(instant.getTime() / 1000) * 1000;
}

/**
 * Convert a wall-clock time in a zone to an instant. Two passes settle the
 * offset across a DST change; a local time that does not exist (spring forward)
 * lands on the nearest representable instant instead of throwing.
 */
function zonedTimeToUtc(timeZone, year, month, day, hour, minute) {
  const wall = Date.UTC(year, month - 1, day, hour, minute, 0);
  let instant = wall;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = wall - offsetAt(timeZone, new Date(instant));
    if (next === instant) break;
    instant = next;
  }
  /*
   * A local time skipped by spring-forward does not exist. Instead of landing
   * before the gap (01:30 for a 02:30 schedule), walk to the first representable
   * wall clock at or after the declared time — the run happens after the jump.
   */
  const actual = partsAt(timeZone, new Date(instant));
  if (actual.hour * 60 + actual.minute !== hour * 60 + minute) {
    const target = hour * 60 + minute;
    for (let step = 1; step <= 180; step += 1) {
      const probe = instant + step * 60_000;
      const local = partsAt(timeZone, new Date(probe));
      if (local.hour * 60 + local.minute >= target) return new Date(probe);
    }
  }
  return new Date(instant);
}

/** One day later in the calendar, regardless of DST. */
function nextCalendarDay(year, month, day, offset) {
  const value = new Date(Date.UTC(year, month - 1, day) + offset * DAY_MS);
  return { year: value.getUTCFullYear(), month: value.getUTCMonth() + 1, day: value.getUTCDate() };
}

/**
 * The next time this schedule fires, strictly after `now`.
 *
 * @param schedule - `{ at: "HH:MM", timeZone }`.
 * @param now - reference instant, a Date (defaults to the current time).
 * @returns Date of the next run; today when it is still ahead, else tomorrow.
 *   A time that has already arrived counts as missed: no catch-up.
 */
export function nextRunAt(schedule, now = new Date()) {
  const zone = schedule && typeof schedule.timeZone === 'string' ? schedule.timeZone.trim() : '';
  const parsed = parseTimeOfDay(schedule && schedule.at);
  if (!parsed) {
    throw new TypeError('schedule.at должен быть временем HH:MM, например "09:00"');
  }
  if (!isValidTimeZone(zone)) {
    throw new TypeError('schedule.timeZone должен быть часовым поясом Intl, например "Europe/Moscow"');
  }
  const current = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(current.getTime())) throw new TypeError('nextRunAt: now должен быть корректной датой');

  const today = partsAt(zone, current);
  for (let offset = 0; offset <= 2; offset += 1) {
    const date = nextCalendarDay(today.year, today.month, today.day, offset);
    const candidate = zonedTimeToUtc(zone, date.year, date.month, date.day, parsed.hour, parsed.minute);
    if (candidate.getTime() > current.getTime()) return candidate;
  }
  /* Unreachable for a valid schedule; keep the return type honest. */
  const date = nextCalendarDay(today.year, today.month, today.day, 2);
  return zonedTimeToUtc(zone, date.year, date.month, date.day, parsed.hour, parsed.minute);
}

/* ------------------------------------------------------------------------- *
 * Монитор периодов останова таймкипера (задание 0344)
 * ------------------------------------------------------------------------- */

/**
 * Фазы активации таймкипера: предупреждение, начало останова, конец останова,
 * останов идёт и простой. Список заморожен: это словарь, на который смотрит
 * планировщик.
 */
export const MONITOR_PHASES = Object.freeze(['warn', 'start', 'end', 'inside', 'idle']);

/** Одна минута в миллисекундах: периоды заданы минутами суток. */
const MONITOR_MINUTE_MS = 60_000;

/**
 * Окно поиска фаз: вчера, сегодня, завтра. Период не длиннее суток (end позже
 * start), и расширять это окно ради дней недели нельзя — 0425 требует оставить
 * его прежним: следующий период ищется отдельным окном активаций.
 */
const MONITOR_MATCH_OFFSETS = Object.freeze([-1, 0, 1]);

/**
 * Окно поиска следующей активации (0425): дни от −1 до +8 суток от текущего.
 * Иначе понедельничный период не находится с пятницы или воскресенья.
 * Прошедшие моменты отсекаются как и раньше — кандидат строго позже now.
 */
const MONITOR_ACTIVATION_OFFSETS = Object.freeze([-1, 0, 1, 2, 3, 4, 5, 6, 7, 8]);

/**
 * Сколько секунд после start момент ещё считается началом останова.
 *
 * Тик планировщика — 30 с и может опоздать; окно допуска то же, что у
 * расписания (SCHEDULE_GRACE_MS), чтобы «ровно в 13:00» не терялось из-за
 * задержки будильника. Позже — это уже inside, и повторного письма нет.
 */
export const MONITOR_START_GRACE_MS = SCHEDULE_GRACE_MS;

/** День локальных часов, сдвинутый на offset суток (месяцы и годы — сам Date). */
function monitorDay(instant, offsetDays) {
  return new Date(instant.getFullYear(), instant.getMonth(), instant.getDate() + offsetDays);
}

/** Момент HH:MM на локальном дне day: ручные периоды живут в часах машины. */
function monitorInstant(day, hour, minute) {
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, 0, 0);
}

/** Моменты одного периода на одном дне: начало, конец, предупреждение и основа ответа. */
function monitorMoments(item, index, day) {
  const startAt = monitorInstant(day, item.startHour, item.startMinute);
  const endAt = monitorInstant(day, item.endHour, item.endMinute);
  return {
    startAt,
    endAt,
    leadAt: new Date(startAt.getTime() - item.leadMinutes * MONITOR_MINUTE_MS),
    base: { periodIndex: index, period: item.period, startAt, endAt, leadMinutes: item.leadMinutes },
  };
}

/**
 * Дни недели периода (0425): необязательный массив различных целых 1..7
 * (ISO 8601: 1 — понедельник, 7 — воскресенье). Поля нет — null: период
 * действует каждый день, как до задания. Нарушение — TypeError с адресом
 * поля: сюда приходит проверенный граф, и молчаливая подмена скрыла бы ошибку.
 */
function readMonitorDays(value, index) {
  if (value === undefined) return null;
  const shape = 'monitor.periods[' + index + '].days должен быть непустым массивом различных целых чисел 1..7';
  if (!Array.isArray(value) || value.length === 0) throw new TypeError(shape);
  const days = [];
  for (const day of value) {
    if (!Number.isInteger(day) || day < 1 || day > 7 || days.includes(day)) throw new TypeError(shape);
    days.push(day);
  }
  return days.sort((left, right) => left - right);
}

/**
 * Действует ли период в этот день: дней нет — каждый день, иначе день начала
 * периода должен быть среди дней недели. День периода — день начала, а не день
 * предупреждения: понедельничный период предупреждает в воскресенье 23:30.
 */
function periodAppliesOn(item, day) {
  if (!item.days) return true;
  const weekday = day.getDay() === 0 ? 7 : day.getDay();
  return item.days.includes(weekday);
}

/**
 * Один период записи в проверенной форме: часы/минуты, смещение
 * предупреждения и дни недели. Битое значение — TypeError с названием поля:
 * сюда приходит уже проверенный граф, и молчаливая подмена скрыла бы ошибку.
 */
function readMonitorPeriod(period, index) {
  const start = parseTimeOfDay(period && period.start);
  if (!start) {
    throw new TypeError('monitor.periods[' + index + '].start должен быть временем HH:MM, например "09:00"');
  }
  const end = parseTimeOfDay(period && period.end);
  if (!end) {
    throw new TypeError('monitor.periods[' + index + '].end должен быть временем HH:MM, например "13:00"');
  }
  const lead = period && period.leadMinutes;
  if (!Number.isInteger(lead) || lead < 0 || lead > 720) {
    throw new TypeError('monitor.periods[' + index + '].leadMinutes должен быть целым числом 0..720');
  }
  const days = readMonitorDays(period && period.days, index);
  const accepted = { start: period.start, end: period.end, leadMinutes: lead };
  if (days) accepted.days = days;
  return {
    period: accepted,
    days,
    startHour: start.hour,
    startMinute: start.minute,
    endHour: end.hour,
    endMinute: end.minute,
    leadMinutes: lead,
  };
}

/**
 * Состояние монитора в момент now — чистая функция без файлов и часов.
 *
 * Периоды читаются как локальное время машины: человек вводит их руками для
 * себя, а не для часового пояса сервера.
 *
 * Фазы: warn — до start не больше leadMinutes и останов ещё не начался;
 * start — момент start наступил (окно допуска — MONITOR_START_GRACE_MS);
 * end — момент endAt наступил и ещё не вышел из того же окна допуска;
 * inside — останов идёт; idle — до ближайшего окна далеко.
 *
 * activationAt — момент, за который отвечает текущая фаза (его и дедуплицирует
 * планировщик), nextActivation — ближайшая активация строго после now:
 * именно её называют, когда узел «отключается до следующего периода».
 *
 * @param entry - запись монитора { provider, model, periods }.
 * @param now - момент времени, Date (по умолчанию текущий).
 * @returns { state, period, periodIndex, startAt, endAt, leadMinutes,
 *   minutesLeft, activationAt, nextActivation }.
 */
export function monitorStateAt(entry, now = new Date()) {
  const record = entry && typeof entry === 'object' ? entry : {};
  const periods = Array.isArray(record.periods) ? record.periods : [];
  const current = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(current.getTime())) throw new TypeError('monitorStateAt: now должен быть корректной датой');
  const parsed = periods.map(readMonitorPeriod);
  const matches = [];
  const activations = [];
  for (let index = 0; index < parsed.length; index += 1) {
    const item = parsed[index];
    /*
     * Смещение -1 нужно предупреждению через полночь (start 00:10, lead 30 —
     * предупреждение в 23:40 прошлого дня), +1 — завтрашнему дню. Период
     * действует только в свои дни недели, и день периода — день начала:
     * понедельничный период предупреждает в воскресенье 23:30 (offset +1).
     */
    for (const offset of MONITOR_MATCH_OFFSETS) {
      const day = monitorDay(current, offset);
      if (!periodAppliesOn(item, day)) continue;
      const { startAt, endAt, leadAt, base } = monitorMoments(item, index, day);
      const finished = current.getTime();
      if (finished >= startAt.getTime() && finished < endAt.getTime()) {
        const beginning = finished - startAt.getTime() <= MONITOR_START_GRACE_MS;
        matches.push({ ...base, state: beginning ? 'start' : 'inside', priority: beginning ? 2 : 0, at: startAt });
      }
      if (item.leadMinutes > 0 && finished >= leadAt.getTime() && finished < startAt.getTime()) {
        matches.push({ ...base, state: 'warn', priority: 1, at: leadAt });
      }
      /*
       * Конец останова (0407): момент сразу после endAt, окно допуска то же,
       * что у начала. Приоритет — как у warn, поэтому вплотную стоящий start
       * следующего периода не заглушается, а прошедший end в nextActivation не
       * попадает: кандидаты строго позже now отсекаются ниже.
       */
      if (finished >= endAt.getTime() && finished - endAt.getTime() <= MONITOR_START_GRACE_MS) {
        matches.push({ ...base, state: 'end', priority: 1, at: endAt });
      }
    }
    /*
     * 0425: следующая активация ищется на неделю вперёд (дни −1..+8), иначе
     * понедельничный период не найти с пятницы или воскресенья. Окно фаз
     * (matches) остаётся прежним — расширено только это.
     */
    for (const offset of MONITOR_ACTIVATION_OFFSETS) {
      const day = monitorDay(current, offset);
      if (!periodAppliesOn(item, day)) continue;
      const { startAt, endAt, leadAt, base } = monitorMoments(item, index, day);
      if (item.leadMinutes > 0) activations.push({ ...base, at: leadAt, state: 'warn' });
      activations.push({ ...base, at: startAt, state: 'start' });
      activations.push({ ...base, at: endAt, state: 'end' });
    }
  }
  /*
   * Начало важнее предупреждения и конца останова, они — важнее «останов идёт»:
   * вплотную стоящие периоды не должны заглушить предупреждение о следующем.
   */
  matches.sort((left, right) => (right.priority - left.priority) || (left.startAt - right.startAt));
  let next = null;
  for (const candidate of activations) {
    if (candidate.at.getTime() <= current.getTime()) continue;
    if (!next || candidate.at.getTime() < next.getTime()) next = candidate.at;
  }
  const hit = matches.length > 0 ? matches[0] : null;
  /*
   * 0363: остаток округляется вверх. Предупреждение за минуту до останова
   * печатало «осталось 0 минут» (40 секунд округлялись до нуля): человек читал
   * приглашение к останову как «уже началось». Math.ceil даёт «1 минуту», а
   * ровно 30 минут в момент предупреждения остаются 30.
   */
  const minutesLeft = hit && hit.state === 'warn'
    ? Math.max(0, Math.ceil((hit.startAt.getTime() - current.getTime()) / MONITOR_MINUTE_MS))
    : null;
  return {
    state: hit ? hit.state : 'idle',
    period: hit ? hit.period : null,
    periodIndex: hit ? hit.periodIndex : null,
    startAt: hit ? hit.startAt : null,
    endAt: hit ? hit.endAt : null,
    leadMinutes: hit ? hit.leadMinutes : null,
    minutesLeft,
    activationAt: hit ? hit.at : null,
    nextActivation: next,
  };
}

/** 0632: известные id одного сервиса — алиасы к каноническому id провайдера. */
const PROVIDER_ALIASES = Object.freeze({ 'opencode-go': 'opencode' });

/**
 * 0632: канонический id провайдера — trim, lower-case и таблица известных
 * алиасов. Неизвестный id возвращается как есть: «похожесть» не угадывается,
 * иначе чужой сервис смахивал бы на своего.
 *
 * @param value - id провайдера из графа или монитора.
 * @returns канонический id (пустая строка для не-строки).
 */
export function canonicalProviderId(value) {
  const id = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return Object.hasOwn(PROVIDER_ALIASES, id) ? PROVIDER_ALIASES[id] : id;
}

/**
 * Запись монитора для модели координатора: точная пара provider+model важнее
 * общей записи «для любой модели» (без provider/model или с пустыми строками).
 * Порядок записей в массиве на приоритет не влияет. Нет ни точной, ни общей —
 * null, и это молчание, а не повод гадать.
 *
 * @param monitor - поле узла monitor (массив записей).
 * @param provider - провайдер координатора.
 * @param model - модель координатора.
 * @returns запись { provider, model, periods } | общая { periods } | null.
 */
export function monitorEntryForModel(monitor, provider, model) {
  const list = Array.isArray(monitor) ? monitor : [];
  const wantedProvider = typeof provider === 'string' ? provider.trim() : '';
  const wantedModel = typeof model === 'string' ? model.trim() : '';
  if (!wantedProvider || !wantedModel) return null;
  let general = null;
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const entryProvider = String(entry.provider || '').trim();
    const entryModel = String(entry.model || '').trim();
    if (!entryProvider && !entryModel) {
      if (!general) general = entry;
      continue;
    }
    /* 0632: провайдер сравнивается по каноническому id, модель — строго. */
    if (canonicalProviderId(entryProvider) === canonicalProviderId(wantedProvider) && entryModel === wantedModel) return entry;
  }
  return general;
}

/**
 * 0609: покрытие монитора — свойство структуры, а не отдельного узла.
 *
 * При нескольких таймкиперах каждый следит за своей моделью: если хотя бы один
 * узел с непустым monitor покрывает пару координатора, непокрытия нет. Запись
 * ищется тем же monitorEntryForModel — второго определения покрытия нет;
 * «общая» запись без provider/model считается покрытием, как и раньше.
 *
 * @param nodes - узлы структуры (graph.nodes).
 * @param provider - провайдер координатора.
 * @param model - модель координатора.
 * @returns истина, если у любого узла с монитором есть покрывающая запись.
 */
export function monitorCoveredInStructure(nodes, provider, model) {
  const list = Array.isArray(nodes) ? nodes : [];
  for (const node of list) {
    if (!node || typeof node !== 'object') continue;
    if (!Array.isArray(node.monitor) || node.monitor.length === 0) continue;
    if (monitorEntryForModel(node.monitor, provider, model)) return true;
  }
  return false;
}

/**
 * 0447: видимое непокрытие — монитор не знает модель координатора.
 *
 * Ключ окна — ближайшая активация монитора (по всем записям), иначе «static»:
 * одна запись в лог таймкипера на окно, а не на каждый тик. Провайдер и модель
 * в ключе — смена модели в том же окне остаётся видимой отдельной записью.
 *
 * @param monitor - поле узла monitor (массив записей).
 * @param provider - провайдер координатора.
 * @param model - модель координатора.
 * @param at - момент проверки, Date (по умолчанию текущий).
 * @returns { text, key } — текст уведомления и ключ окна.
 */
export function monitorUncoveredNotice(monitor, provider, model, at = new Date()) {
  const list = Array.isArray(monitor) ? monitor : [];
  const wantedProvider = typeof provider === 'string' ? provider.trim() : '';
  const wantedModel = typeof model === 'string' ? model.trim() : '';
  const current = at instanceof Date ? at : new Date(at);
  const wantedCanonical = canonicalProviderId(wantedProvider);
  let next = null;
  let aliasConflict = false;
  const monitored = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const pairProvider = String(entry.provider || '').trim();
    const pairModel = String(entry.model || '').trim();
    if (pairProvider || pairModel) monitored.push(pairProvider + '/' + pairModel);
    /*
     * 0632: суффикс — только при реальном alias-конфликте: в мониторе есть
     * запись с той же моделью, чей провайдер назван иначе, но канонически это
     * тот же сервис (opencode-go vs opencode). В остальных случаях текст
     * прежний байт-в-байт: его держат журнал таймкипера и прежние тесты.
     */
    if (pairProvider && pairModel === wantedModel && pairProvider !== wantedProvider
      && canonicalProviderId(pairProvider) === wantedCanonical) aliasConflict = true;
    let state;
    try {
      state = monitorStateAt(entry, current);
    } catch {
      /* битая запись не мешает назвать окно соседней */
      continue;
    }
    const moment = state && state.nextActivation instanceof Date ? state.nextActivation : null;
    if (moment && (!next || moment.getTime() < next.getTime())) next = moment;
  }
  return {
    text: 'монитор не покрывает модель координатора: ' + wantedProvider + '/' + wantedModel
      + (aliasConflict ? '; в мониторе: ' + monitored.join(', ') : ''),
    key: ['uncovered', wantedProvider, wantedModel, next ? next.toISOString() : 'static'].join('\u0000'),
  };
}

/** "ежедневно 09:00" — the cadence as a person reads it. */
export function dailyLabel(schedule) {
  const parsed = parseTimeOfDay(schedule && schedule.at);
  if (!parsed) return 'расписание не задано';
  return 'ежедневно ' + String(parsed.hour).padStart(2, '0') + ':' + String(parsed.minute).padStart(2, '0');
}

/**
 * The schedule payload of one graph: node id -> declared time plus the computed
 * next run. Nodes without a schedule are absent, so the client can tell
 * "расписание: выкл" without guessing.
 */
export function scheduleForGraph(graph, now = new Date()) {
  const result = {};
  const nodes = Array.isArray(graph && graph.nodes) ? graph.nodes : [];
  for (const node of nodes) {
    if (!node || !node.schedule) continue;
    try {
      const next = nextRunAt(node.schedule, now);
      result[node.id] = {
        at: node.schedule.at,
        timeZone: node.schedule.timeZone,
        daily: dailyLabel(node.schedule),
        nextRun: next.toISOString(),
      };
    } catch {
      /* The validator reports the malformed schedule; the payload stays readable. */
    }
  }
  return result;
}
