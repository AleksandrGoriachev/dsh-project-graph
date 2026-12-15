/**
 * 0404: ожидание узла по childId — состояние, хвост и три различаемых исхода.
 *
 * project_graph_spawn возвращает childId и больше ничего: узнать, чем кончился
 * прогон, можно было только по панели или по записи прогона руками. Этот модуль
 * даёт вызывающему ожидание по childId с ответом, согласованным с workflow:
 *
 *   { childId, state: 'running' | 'finished' | 'unknown', waitedMs, exitCode?, tail? }
 *
 * state обязателен, running и unknown не смешиваются: unknown — записи прогона с
 * таким childId нет вовсе (ожидания не было), running — запись есть и она не в
 * конечном состоянии (ждали waitMs и не дождались), finished — прогон закрыт:
 * done даёт exitCode 0, error — exitCode 1, tail несёт последние до 800 символов
 * текста записи (message или error).
 *
 * Ждём только чтением: записи прогонов читаются через listRuns (lib/runs.js),
 * параметр list — подмена для теста, как sleep и clock. Ожидание 30–60 с на
 * вызов: waitMs по умолчанию 30000, допустимо 0..60000, большее обрезается,
 * нечисловое значение даёт умолчание. Жёсткий потолок — 60000 мс.
 *
 * Один экспортируемый класс — один файл (инвариант 2 задания 0404). Фабрика
 * инструмента createWaitTool — здесь же: определение project_graph_wait живёт
 * рядом с ожиданием, а регистрирует пару инструментов registerRunTool в
 * lib/spawn.js (lib/index.js не трогаем).
 */
import { listRuns } from '../runs.js';
/*
 * Обратный импорт безопасен: resolveRoot и spawnError объявлены функциями,
 * поэтому инициализируются до первого вызова, а определение инструмента
 * создаётся во время работы, не на верхнем уровне (так же RunQueue берёт
 * оттуда spawnError).
 */
import { resolveRoot, spawnError } from '../spawn.js';

/** Имя инструмента ожидания: пара к project_graph_spawn / project_graph_run. */
export const WAIT_TOOL_NAME = 'project_graph_wait';

/** Норма ожидания одного вызова и жёсткий потолок (мс). */
const DEFAULT_WAIT_MS = 30000;
const MAX_WAIT_MS = 60000;
/** Шаг опроса: прогон читается часто, но не в занятом цикле. */
const DEFAULT_POLL_MS = 250;
/** Хвост записи: последние символы текста, а не весь результат ребёнка. */
const TAIL_LIMIT = 800;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Пауза между опросами: таймер, а не занятое ожидание. */
function pause(ms) {
  return new Promise((resolve) => { setTimeout(resolve, ms); });
}

/**
 * Ожидание узла по childId.
 *
 * Класс без состояния: runtime, корень и childId приходят аргументом вызова, а
 * list/sleep/clock — точки подмены для теста. Ничего не пишет и в сеть не ходит:
 * только читает список записей прогонов.
 */
export class ChildWait {
  /**
   * Сколько ждать на самом деле: 0..60000, большее обрезается, мусор — умолчание.
   *
   * Ноль — законное значение: «проверь и ответь сейчас». Отрицательное и
   * нечисловое значение не ожидание, поэтому дают умолчание, а не отказ.
   */
  static waitMsOf(value) {
    const number = typeof value === 'number'
      ? value
      : (typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN);
    if (!Number.isFinite(number) || number < 0) return DEFAULT_WAIT_MS;
    return Math.min(Math.round(number), MAX_WAIT_MS);
  }

  /** Шаг опроса: положительное число, иначе умолчание. */
  static pollMsOf(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return DEFAULT_POLL_MS;
    return Math.min(Math.round(number), DEFAULT_WAIT_MS);
  }

  /**
   * Фаза записи: done/error — конечные, всё остальное (running, queued) — идёт.
   *
   * Записи без состояния стор читает как running (так же stateRank в runs.js),
   * поэтому неизвестное состояние не выдумывает finished.
   */
  static stateOf(record) {
    const value = String((record && record.state) || 'running').toLowerCase();
    if (value === 'done') return 'done';
    if (value === 'error') return 'error';
    return 'running';
  }

  /** Хвост записи: последние до 800 символов message или error; пусто — ''. */
  static tailOf(record) {
    const message = record && typeof record.message === 'string' ? record.message : '';
    const error = record && typeof record.error === 'string' ? record.error : '';
    const value = (message.trim() ? message : error).trim();
    if (!value) return '';
    return value.length > TAIL_LIMIT ? value.slice(value.length - TAIL_LIMIT) : value;
  }

  /**
   * Дождаться записи прогона с этим childId.
   *
   * @param options.runtime - среда вызывающего: стор прогонов живёт в ней.
   * @param options.root - корень проекта, чьи записи читаются.
   * @param options.childId - идентификатор ребёнка из ответа project_graph_spawn.
   * @param options.waitMs - сколько ждать, 0..60000 (умолчание 30000).
   * @param options.pollMs - шаг опроса (умолчание 250 мс).
   * @param options.list - чтение записей, по умолчанию listRuns(runtime, root).
   * @param options.sleep - пауза между опросами, по умолчанию setTimeout.
   * @param options.clock - часы, по умолчанию Date.now: waitedMs — фактическое.
   * @returns {Promise<{childId: string, state: string, waitedMs: number,
   *   exitCode?: number, tail?: string}>} ответ с обязательным state.
   */
  static async wait(options = {}) {
    const opts = isPlainObject(options) ? options : {};
    const list = typeof opts.list === 'function' ? opts.list : listRuns;
    const sleep = typeof opts.sleep === 'function' ? opts.sleep : pause;
    const clock = typeof opts.clock === 'function' ? opts.clock : Date.now;
    const childId = text(opts.childId);
    const waitMs = ChildWait.waitMsOf(opts.waitMs);
    const pollMs = ChildWait.pollMsOf(opts.pollMs);
    const started = clock();
    /* Опрос ограничен и числом шагов: сломанные часы не должны держать вызов. */
    const maxPolls = Math.max(1, Math.ceil(waitMs / pollMs) + 2);
    const lookup = () => {
      let rows;
      try {
        rows = list(opts.runtime, opts.root);
      } catch {
        rows = [];
      }
      if (!Array.isArray(rows)) return null;
      /* listRuns отдаёт новейшие первыми: первый найденный — самая свежая запись. */
      return rows.find((row) => row
        && String(row.childId === undefined || row.childId === null ? '' : row.childId) === childId) || null;
    };
    /* Нет записи — unknown сразу: ждать нечего, и это не running. */
    let record = childId ? lookup() : null;
    if (!record) return { childId, state: 'unknown', waitedMs: 0 };
    for (let polls = 0; ; polls += 1) {
      const phase = ChildWait.stateOf(record);
      const elapsed = Math.max(0, clock() - started);
      if (phase !== 'running') {
        const tail = ChildWait.tailOf(record);
        return {
          childId,
          state: 'finished',
          waitedMs: elapsed,
          exitCode: phase === 'error' ? 1 : 0,
          ...(tail ? { tail } : {}),
        };
      }
      const left = waitMs - elapsed;
      if (left <= 0 || polls >= maxPolls) return { childId, state: 'running', waitedMs: elapsed };
      await sleep(Math.min(pollMs, left));
      const next = lookup();
      /* Запись исчезла из стора — держим последнее известное состояние. */
      if (next) record = next;
    }
  }

  /** Фабрика определения инструмента — та же, что createWaitTool ниже. */
  static createTool(options) {
    return createWaitTool(options);
  }
}

/**
 * Определение инструмента project_graph_wait: ожидание по childId.
 *
 * Инструмент ничего не запускает и не пишет: параметры root (необязателен),
 * childId (обязателен) и waitMs (необязателен) дают ответ с state из трёх
 * значений. Подсказка говорит, где взять запуск без ожидания и что повторять
 * ожидание после running стоит не больше двух раз.
 */
export function createWaitTool(options = {}) {
  const opts = isPlainObject(options) ? options : {};
  const runtime = opts.runtime;
  const config = isPlainObject(opts.config) ? opts.config : {};
  return {
    name: WAIT_TOOL_NAME,
    description:
      'Дождаться узла, запущенного через project_graph_spawn, по его childId. '
      + 'Отвечает state: running | finished | unknown, waitedMs, exitCode (0 для done, 1 для error) '
      + 'и tail — последние до 800 символов текста прогона. unknown — записи с таким childId нет, '
      + 'ожидания не было. Для запуска без ожидания есть project_graph_spawn; после state running '
      + 'повторять ожидание следует не больше двух раз.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        root: { type: 'string', description: 'Абсолютный корень проекта; необязателен, когда корень один.' },
        childId: { type: 'string', description: 'childId узла из ответа project_graph_spawn.' },
        waitMs: { type: 'number', description: 'Сколько ждать, мс: 0..60000, по умолчанию 30000; большее обрезается до 60000.' },
      },
      required: ['childId'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          childId: { type: 'string' },
          state: { type: 'string', enum: ['running', 'finished', 'unknown'] },
          waitedMs: { type: 'number' },
          exitCode: { type: 'number' },
          tail: { type: 'string' },
        },
        required: ['childId', 'state', 'waitedMs'],
      },
      render: (_args, value) => {
        const tail = value && value.tail ? ': ' + value.tail : '';
        const head = 'прогон «' + (value && value.childId ? value.childId : '') + '»';
        if (value && value.state === 'finished') {
          return [{ type: 'text', text: head + ' завершён, exitCode ' + value.exitCode + ' (ждали ' + value.waitedMs + ' мс)' + tail }];
        }
        if (value && value.state === 'running') {
          return [{ type: 'text', text: head + ' ещё идёт: ждали ' + value.waitedMs + ' мс, состояние running' + tail }];
        }
        return [{ type: 'text', text: head + ' нет в истории прогонов: состояние unknown, ожидания не было' }];
      },
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const rootSelection = resolveRoot(runtime, args && args.root);
      if (!rootSelection.ok) throw spawnError(rootSelection.code, rootSelection.message);
      const childId = text(args && args.childId);
      if (!childId) throw spawnError('child-id-required', 'нужен childId узла: его возвращает project_graph_spawn');
      /* config.waitMs — умолчание профиля, аргумент вызова важнее. */
      const waitMs = args && args.waitMs !== undefined ? args.waitMs : config.waitMs;
      return ChildWait.wait({ runtime, root: rootSelection.root, childId, waitMs });
    },
  };
}
