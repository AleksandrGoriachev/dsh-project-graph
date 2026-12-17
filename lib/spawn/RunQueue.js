/**
 * 0394: очередь запусков и конкурентность узлов.
 *
 * Кластер очереди переехал из модуля спавна целиком: поведение, формат файла
 * очереди, имя замка, тексты сообщения о занятости и коды отказа прежние.
 * Очередь — пара файлов на диске (<store>/runs/<hash>/queue.json и
 * queue.json.lock), поэтому пути и протокол замка не меняются: записи,
 * поставленные в очередь прошлой версией, читаются как прежде.
 *
 * Один экспортируемый класс — один файл (инвариант 3 задания 0394). Чистые
 * помощники без состояния (nextSince, busyMessage, runsStoreProblem,
 * queueFilePath) лежат здесь же экспортируемыми функциями: nextSince нужен
 * записям прогона и вне очереди, busyMessage — читаемому тексту отказа.
 *
 * Состояние — в конструкторе: runtime (среда вызывающего, как у Gate) и root
 * (корень проекта, чья очередь читается и пишется). Методы — activeRuns,
 * readQueue, enqueueRun, checkNodeConcurrency, acquireQueueLock,
 * releaseQueueLock, queueFilePath; модуль спавна держит их прежние имена и
 * сигнатуры.
 */
import fs from 'node:fs';
import path from 'node:path';
import { writeFileAtomic } from '../api.js';
import { launchDir, listRuns, localIso, noteRun, storeDir } from '../runs.js';
/*
 * Отказ строится там же, где все прочие отказы модуля спавна: код и текст
 * прежние. Обратный импорт безопасен — spawnError объявлен функцией, поэтому
 * инициализирован до первого вызова, а модуль спавна создаёт класс только во
 * время работы, не на верхнем уровне.
 */
import { spawnError } from '../spawn.js';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Момент запуска — у каждого прогона свой.
 *
 * noteRun опознаёт прогон по паре узел+since и перезаписывает запись с тем же
 * ключом. Два запуска в одну миллисекунду слились бы в один, и лимит parallel
 * посчитал бы их одним прогоном. Поэтому since строго возрастает в процессе.
 */
let lastSince = 0;
export function nextSince() {
  const now = Date.now();
  lastSince = now > lastSince ? now : lastSince + 1;
  return lastSince;
}

/**
 * 0198: доступен ли стор прогонов.
 *
 * listRuns молча отдаёт память, когда файл истории не читается: для панели это
 * приемлемо, для гейта — нет. Пустая история на недоступном сторе выглядит как
 * «прогонов не было», и незакрытый результат проходил бы. Поэтому недоступность
 * каталога проверяется отдельно и называется, а не толкуется в пользу запуска.
 *
 * @returns {Error|null} причина недоступности; null — стор читается или его ещё нет.
 */
export function runsStoreProblem(runtime) {
  try {
    const dir = storeDir(runtime);
    let stat;
    try {
      stat = fs.statSync(dir);
    } catch (error) {
      /* Каталога ещё нет — это пустая история, а не отказ. */
      if (error && error.code === 'ENOENT') return null;
      throw error;
    }
    if (!stat.isDirectory()) return new Error('каталог прогонов занят не каталогом: ' + dir);
    return null;
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error));
  }
}

/** Совет к отказу node-busy: очередь либо явная параллель (задание 0136). */
export function busyMessage(node, mode, active, limit, via) {
  const head = 'узел «' + node + '» занят: активных прогонов ' + active
    + (mode === 'parallel'
      ? ', предел parallel: ' + limit
      : ', одновременно допустим один');
  const raise = Math.min(4, limit + 1);
  const advice = limit >= 4
    ? 'предел параллели уже 4 — это максимум; дождитесь завершения'
    : 'разрешите параллель: { "mode": "parallel", "max": ' + raise + ' } (1..4)';
  if (mode === 'queue') {
    return head + '. У узла режим "queue": в очередь ставит project_graph_spawn, '
      + 'а ожидающий project_graph_run очередь не ждёт. Дождитесь освобождения узла '
      + 'или ' + advice + '.';
  }
  if (via === 'run') {
    return head + '. Дождитесь завершения, поставьте задачу в очередь через project_graph_spawn '
      + '({ "mode": "queue" }) или ' + advice + '.';
  }
  return head + '. Дождитесь завершения либо объявите в структуре concurrency: '
    + '{ "mode": "queue" } — задача встанет в очередь, или ' + advice + '.';
}

/** Файл очереди узлов одного корня: <store>/runs/<hash>/queue.json (решение D2). */
export function queueFilePath(runtime, root) {
  return path.join(launchDir(runtime, root), 'queue.json');
}

/* Лок очереди: стор пишут координатор, субагент и панель в разных процессах.
   Без лока два одновременных queue-спавна теряли бы одну запись (последний
   перезаписывал файл). Ожидание короткое: очередь — часть ответа, а не повод
   держать вызов. */
const QUEUE_LOCK_WAIT_MS = 2000;
const QUEUE_LOCK_STALE_MS = 5000;

function pauseSync(ms) {
  const pause = Math.max(1, Math.floor(ms));
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause);
  } catch {
    const until = Date.now() + pause;
    while (Date.now() < until) { /* короткий спин вместо ожидания */ }
  }
}

/**
 * Очередь запусков узлов одного корня проекта.
 *
 * Класс держит пару (runtime, root) и не кеширует ничего: очередь читается с
 * диска под локом, поэтому чужая запись, сделанная другим процессом, видна
 * сразу. Проверка занятости и постановка в очередь — одна операция: между
 * «узел занят» и «запись сделана» лок держится.
 */
export class RunQueue {
  constructor(runtime, root) {
    this.runtime = runtime;
    this.root = root;
  }

  /** Файл очереди этого корня. */
  queueFilePath() {
    return queueFilePath(this.runtime, this.root);
  }

  /** Живые прогоны узла: записи стора этого корня в состоянии running. */
  activeRuns(node) {
    let rows = [];
    try {
      rows = listRuns(this.runtime, this.root);
    } catch {
      /* Стор недоступен — доказать занятость нельзя, запуск не блокируем. */
      return [];
    }
    return rows.filter((row) => row && row.node === node
      && String(row.state || 'running').toLowerCase() === 'running');
  }

  /** Записи очереди; битый или отсутствующий файл — пустая очередь. */
  readQueue() {
    let rows;
    try {
      rows = JSON.parse(fs.readFileSync(this.queueFilePath(), 'utf8'));
    } catch {
      return [];
    }
    return Array.isArray(rows) ? rows.filter((row) => isPlainObject(row)) : [];
  }

  /**
   * Взять лок очереди; null — имя занято живым писателем дольше предела.
   *
   * Метод, а не свободная функция: лок — часть протокола очереди, и путь его
   * всегда рядом с файлом очереди.
   */
  acquireQueueLock(file) {
    const lockPath = file + '.lock';
    /* Токен: отпускаем только свой лок — перехваченный по старости нам не принадлежит. */
    const token = String(process.pid) + ':' + Date.now() + ':' + Math.random().toString(36).slice(2);
    const deadline = Date.now() + QUEUE_LOCK_WAIT_MS;
    for (;;) {
      try {
        const fd = fs.openSync(lockPath, 'wx');
        try {
          fs.writeFileSync(fd, token, 'utf8');
        } finally {
          fs.closeSync(fd);
        }
        return { path: lockPath, token };
      } catch (error) {
        if (!error || !['EEXIST', 'EPERM', 'EACCES'].includes(error.code)) throw error;
      }
      let abandoned = false;
      try {
        abandoned = Date.now() - fs.statSync(lockPath).mtimeMs > QUEUE_LOCK_STALE_MS;
      } catch {
        /* имя исчезло между попытками — повторяем */
      }
      if (abandoned) {
        try { fs.rmSync(lockPath, { force: true }); } catch { /* гонку выиграл другой */ }
      }
      const left = deadline - Date.now();
      if (left <= 0) return null;
      pauseSync(Math.min(20, left));
    }
  }

  /** Отпустить только свой лок: чужой по возрасту уже мог быть перехвачен. */
  releaseQueueLock(lock) {
    if (!lock) return;
    try {
      if (fs.readFileSync(lock.path, 'utf8') !== lock.token) return;
    } catch {
      return;
    }
    try { fs.rmSync(lock.path, { force: true }); } catch { /* already gone */ }
  }

  /**
   * Положить задачу в очередь узла и вернуть её позицию.
   *
   * Позиция — 1-основанная от текущей длины очереди по этому узлу. Запись
   * { node, prompt, task?, root, at, position }. Сбой записи — отказ
   * queue-unavailable: задача, вставшая в очередь только в памяти, потерялась бы
   * при первом же перезапуске, а вызывающий считал бы её принятой.
   */
  enqueueRun(node, entry) {
    const file = this.queueFilePath();
    let lock = null;
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      lock = this.acquireQueueLock(file);
      if (!lock) throw new Error('лок очереди занят дольше ' + QUEUE_LOCK_WAIT_MS + ' мс');
      /* Очередь читается под локом: иначе два процесса запишут одну позицию. */
      const rows = this.readQueue();
      const position = rows.filter((row) => row.node === node).length + 1;
      const record = {
        node,
        prompt: entry.prompt,
        ...(entry.task ? { task: entry.task } : {}),
        root: path.resolve(String(this.root)),
        at: localIso(),
        position,
      };
      rows.push(record);
      /*
       * writeFileAtomic — не только «всё или ничего»: на Windows rename нового
       * файла упирается в EPERM/EBUSY сканера и повторяется там же. Прямой rename
       * один раз уже падал в полном прогоне (0136), хотя отдельный тест проходил.
       */
      writeFileAtomic(file, JSON.stringify(rows, null, 2) + '\n');
      return { position, record };
    } catch (error) {
      throw spawnError('queue-unavailable',
        'очередь узла «' + node + '» не записалась: ' + (error && error.message ? error.message : String(error))
          + '. Проверьте каталог стора запусков или запустите узел позже.');
    } finally {
      this.releaseQueueLock(lock);
    }
  }

  /**
   * Проверить занятость узла перед активацией (0136).
   *
   * @returns null — узел свободен, можно стартовать; { kind: 'queued', … } — узел
   *   занят и режим queue, задача записана в очередь; бросает node-busy — узел
   *   занят при refuse или исчерпанном parallel.
   * @param options.queue - true только у project_graph_spawn: ожидающий run
   *   очередь не умеет (у queued задачи ещё нет сессии, а run обязан ждать результат).
   * @param options.prompt - текст задачи для записи очереди.
   * @param options.task - необязательный контракт задания.
   * @param options.taskFields - факты задания для записи (0179): task/object/report,
   *   у приёмщика ещё verdict. Очередь их не выдумывает — берёт готовые.
   * @param options.via - 'spawn' | 'run': каким инструментом пришла задача, для совета.
   */
  checkNodeConcurrency(plan, options = {}) {
    const concurrency = plan.concurrency || { mode: 'refuse' };
    const active = this.activeRuns(plan.node);
    const limit = concurrency.mode === 'parallel' ? concurrency.max : 1;
    if (active.length < limit) return null;
    if (concurrency.mode === 'queue' && options.queue === true) {
      const placed = this.enqueueRun(plan.node, {
        prompt: String(options.prompt === undefined ? '' : options.prompt),
        task: options.task,
      });
      noteRun(this.runtime, {
        root: this.root,
        node: plan.node,
        state: 'queued',
        since: nextSince(),
        prompt: String(options.prompt === undefined ? '' : options.prompt),
        ...(options.taskFields || (options.task ? { task: String(options.task) } : {})),
      });
      return {
        kind: 'queued',
        node: plan.node,
        position: placed.position,
        provider: plan.provider,
        model: plan.model,
        ...(plan.preset ? { preset: plan.preset } : {}),
      };
    }
    throw spawnError('node-busy',
      busyMessage(plan.node, concurrency.mode, active.length, limit, options.via));
  }
}
