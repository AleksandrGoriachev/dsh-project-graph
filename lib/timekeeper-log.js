/**
 * Собственный лог уведомлений таймкипера (задание 0407).
 *
 * Требование заказчика от 27.11 (09:18, 09:22): обмен — для внешних
 * воркспейсов, внутри воркспейса уведомление не должно зависеть от очереди
 * писем. Поэтому у таймкипера свой лог в каталоге хранилища (`storeDir` — тот
 * же, где лежат прогоны и структура), а не письмо в ящик обмена.
 *
 * Лог живёт 5 суток: запись обрезает файл по сроку и по 500 последним записям,
 * переписывая его атомарно (временный файл + переименование, как в
 * lib/runs.js). Формат — JSONL: одна запись на строку, поэтому обрезанная или
 * дописанная строка не портит остальные, а битые строки при чтении
 * отбрасываются.
 *
 * Сеть не используется. Сбой записи — предупреждение, а не исключение: тик
 * планировщика важнее истории уведомлений и не должен падать из-за файла лога.
 * Настоящий `~/.dsh` тесты не трогают: каталог хранилища подменяется
 * переменной DSH_PROJECT_GRAPH_STORE (lib/store.js).
 */
import fs from 'node:fs';
import path from 'node:path';
import { isoWithOffset } from './exchange.js';
import { storeDir } from './store.js';

/** Имя файла лога в каталоге хранилища. */
export const TIMEKEEPER_LOG_FILE = 'timekeeper-log.jsonl';

/** Сколько суток лог живёт на диске. */
export const TIMEKEEPER_LOG_DAYS = 5;

/** Сколько записей лог держит сверх срока. */
export const TIMEKEEPER_LOG_MAX_RECORDS = 500;

/**
 * Фазы, о которых уведомляет таймкипер: предупреждение, начало останова, его
 * конец и непокрытие модели координатора (0447). Внутри останова (inside) и в
 * простое (idle) записи нет.
 */
export const TIMEKEEPER_LOG_PHASES = Object.freeze(['warn', 'start', 'end', 'uncovered']);

const LOG_PHASES = new Set(TIMEKEEPER_LOG_PHASES);
const DAY_MS = 24 * 60 * 60 * 1000;

/** Текст ошибки для предупреждения: сообщение важнее её типа. */
function errorText(error) {
  if (error && typeof error.message === 'string' && error.message) return error.message;
  return String(error);
}

/** Часовой пояс машины: им же пишется смещение в поле `at`. */
function machineTimeZone() {
  try {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return typeof zone === 'string' && zone.trim() ? zone.trim() : 'UTC';
  } catch {
    return 'UTC';
  }
}

/**
 * Файл лога одного корня: каталог хранилища общий с прогонами и структурой.
 * Отдельный файл на корень не нужен: хранилище и так своё у каждого проекта.
 */
export function timekeeperLogFile(root) {
  return path.join(storeDir(root), TIMEKEEPER_LOG_FILE);
}

/**
 * Записи файла как JSONL: битые строки и посторонние значения отбрасываются.
 * Отсутствующий файл — пустая история, а не ошибка.
 */
function loadRows(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (error && error.code === 'ENOENT') return [];
    throw error;
  }
  const rows = [];
  for (const line of text.split(/\r?\n/u)) {
    if (!line.trim()) continue;
    let row;
    try {
      row = JSON.parse(line);
    } catch {
      continue;
    }
    if (row && typeof row === 'object' && !Array.isArray(row)) rows.push(row);
  }
  return rows;
}

/**
 * Обрезка истории: старше TIMEKEEPER_LOG_DAYS суток и сверх
 * TIMEKEEPER_LOG_MAX_RECORDS записей — удаляются. Новейшие остаются.
 */
function keepRows(rows, now) {
  const cutoff = now.getTime() - TIMEKEEPER_LOG_DAYS * DAY_MS;
  const fresh = rows.filter((row) => {
    const at = Date.parse(row && row.at);
    return Number.isFinite(at) && at >= cutoff;
  });
  fresh.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
  if (fresh.length <= TIMEKEEPER_LOG_MAX_RECORDS) return fresh;
  return fresh.slice(fresh.length - TIMEKEEPER_LOG_MAX_RECORDS);
}

/**
 * Перезапись файла атомарно: временный файл рядом с целью, затем переименование.
 * Windows может отказать в замене, пока цель занята: тогда остаётся прямая
 * запись — она не атомарна, но другого писателя у файла нет.
 */
function writeRows(file, rows) {
  const body = rows.map((row) => JSON.stringify(row)).join('\n') + '\n';
  const temporary = file + '.' + String(process.pid) + '.tmp';
  try {
    fs.writeFileSync(temporary, body, 'utf8');
    fs.renameSync(temporary, file);
    return;
  } catch {
    /* см. комментарий выше: прямая запись вместо переименования */
  }
  try {
    fs.writeFileSync(file, body, 'utf8');
    fs.rmSync(temporary, { force: true });
  } catch (error) {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      /* временный файл — мусор, но не повод потерять исходную ошибку */
    }
    throw error;
  }
}

/**
 * Лог уведомлений таймкипера: дописать запись и прочитать историю.
 *
 * Один экземпляр на планировщик: `logger` (объект с warn) получает
 * предупреждения о сбоях, по умолчанию — console.warn.
 */
export class TimekeeperLog {
  constructor(options = {}) {
    const settings = options && typeof options === 'object' ? options : {};
    const logger = settings.logger && typeof settings.logger.warn === 'function' ? settings.logger : null;
    this.logger = logger;
  }

  /** Предупреждение о сбое: оно не имеет права бросить и уронить тик. */
  warn(message) {
    try {
      const text = String(message);
      if (this.logger) this.logger.warn(text);
      else console.warn('[dsh-project-graph] ' + text);
    } catch {
      /* предупреждение не должно ронять запись */
    }
  }

  /**
   * Дописать уведомление в лог и обрезать историю.
   *
   * @param input.root - корень проекта (каталог хранилища выводится из него).
   * @param input.node - id узла-таймкипера.
   * @param input.phase - 'warn' | 'start' | 'end'.
   * @param input.period - { start, end } — окно периода, HH:MM.
   * @param input.text - текст уведомления.
   * @param input.deliveredVia - 'session' (ушло в живую сессию) | 'journal' (только лог).
   * @param input.reason - причина отказа живой сессии (для 'journal').
   * @param input.now - момент вручения/записи, Date (по умолчанию текущий).
   * @returns {{ok: boolean, record?: object, file?: string, rows?: number, reason?: string}}
   */
  append(input = {}) {
    const settings = input && typeof input === 'object' ? input : {};
    const root = typeof settings.root === 'string' && settings.root.trim() ? settings.root.trim() : '';
    if (!root) return { ok: false, reason: 'не указан корень проекта: запись лога невозможна' };
    const now = settings.now instanceof Date ? settings.now : new Date();
    if (!Number.isFinite(now.getTime())) {
      return { ok: false, reason: 'момент записи не читается: нужна корректная дата' };
    }
    const phase = typeof settings.phase === 'string' ? settings.phase.trim() : '';
    if (!LOG_PHASES.has(phase)) {
      return { ok: false, reason: 'фаза «' + phase + '» не уведомление таймкипера (warn|start|end|uncovered)' };
    }
    const deliveredVia = settings.deliveredVia === 'session'
      ? 'session'
      : (settings.deliveredVia === 'journal' ? 'journal' : '');
    if (!deliveredVia) {
      return { ok: false, reason: 'канал доставки должен быть session или journal' };
    }
    const period = settings.period && typeof settings.period === 'object' ? settings.period : {};
    const reason = typeof settings.reason === 'string' ? settings.reason.trim() : '';
    /*
     * 0635: канал транспорта (deliveredVia) не равен факту прочтения. Запись
     * «в сессию» — это вручение в очередь сессии, а не доставка; честное
     * состояние называется отдельным полем deliveryState, а момент вручения —
     * queuedAt (у записи только в журнал его нет). Прежние поля не меняются:
     * deliveredVia остаётся каналом, восемь наборов таймкипера не ломаются.
     */
    const zone = machineTimeZone();
    const at = isoWithOffset(now, zone);
    const deliveryState = deliveredVia === 'session' ? 'queued' : 'logged';
    const record = {
      at,
      node: String(settings.node === undefined || settings.node === null ? '' : settings.node).trim(),
      phase,
      start: typeof period.start === 'string' ? period.start : '',
      end: typeof period.end === 'string' ? period.end : '',
      text: String(settings.text === undefined || settings.text === null ? '' : settings.text),
      deliveredVia,
      deliveryState,
      /*
       * `now` — момент вручения, который передал вызывающий (в планировщике это
       * момент активации `at`), поэтому queuedAt не подменяется моментом записи
       * строки в файл.
       */
      ...(deliveryState === 'queued' ? { queuedAt: isoWithOffset(now, zone) } : {}),
      ...(deliveredVia === 'journal' ? { reason: reason || 'живой сессии нет' } : {}),
    };
    const file = timekeeperLogFile(root);
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const rows = keepRows([...loadRows(file), record], now);
      writeRows(file, rows);
      return { ok: true, record, file, rows: rows.length };
    } catch (error) {
      const text = errorText(error);
      this.warn('лог таймкипера: запись в «' + file + '» не удалась: ' + text);
      return { ok: false, reason: text };
    }
  }

  /**
   * История за последние дни, новейшие последними.
   *
   * @param input.root - корень проекта.
   * @param input.now - момент отсчёта, Date (по умолчанию текущий).
   * @param input.days - глубина, по умолчанию 5 суток.
   * @returns массив записей (пустой массив на отсутствующий или битый файл).
   */
  read(input = {}) {
    const settings = input && typeof input === 'object' ? input : {};
    const root = typeof settings.root === 'string' && settings.root.trim() ? settings.root.trim() : '';
    if (!root) return [];
    const now = settings.now instanceof Date ? settings.now : new Date();
    if (!Number.isFinite(now.getTime())) return [];
    const days = Number.isFinite(settings.days) && settings.days > 0 ? settings.days : TIMEKEEPER_LOG_DAYS;
    const cutoff = now.getTime() - days * DAY_MS;
    const file = timekeeperLogFile(root);
    try {
      const rows = loadRows(file).filter((row) => {
        const at = Date.parse(row && row.at);
        return Number.isFinite(at) && at >= cutoff;
      });
      rows.sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
      return rows;
    } catch (error) {
      this.warn('лог таймкипера: чтение «' + file + '» не удалось: ' + errorText(error));
      return [];
    }
  }
}
