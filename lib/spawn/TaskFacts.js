/**
 * 0392: факты задания — приёмка, отчёт, пути и поля записи прогона.
 *
 * Кластер фактов переехал из модуля спавна целиком: поведение, коды и тексты
 * прежние. Факт задания — наблюдение, а не условие запуска, поэтому класс
 * только читает контракт и артефакты (task.md, acceptance.json) и не решает,
 * можно ли запускать узел; это дело ворот запуска (lib/spawn/Gate*.js).
 *
 * Один экспортируемый класс — один файл (инвариант 3 задания 0392). Чистые
 * помощники без состояния (samePath, sameRealPath, relativeRecordPath,
 * taskLocation, readJsonObject) лежат здесь же экспортируемыми функциями: их
 * читают и те, кому класс не нужен.
 *
 * Состояние — в конструкторе: runtime (среда вызывающего, как у Gate) и root
 * (корень проекта, к которому относятся факты). Методы — taskRecordFacts,
 * taskRunFields, launchTaskFields, taskAcceptorNode, acceptanceVerdict; модуль
 * спавна держит их прежние имена и сигнатуры.
 */
import fs from 'node:fs';
import path from 'node:path';
import { bareName, expectedAcceptor, parseTaskMeta } from '../contract.js';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Сравнение путей: разрешённый путь, без хвостовых слэшей, регистр — по платформе. */
export function samePath(left, right) {
  const a = path.resolve(String(left)).replace(/[\\/]+$/u, '');
  const b = path.resolve(String(right)).replace(/[\\/]+$/u, '');
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

/**
 * Один и тот же каталог, даже если записан по-разному (0138).
 *
 * Каталог ребёнка приходит от хоста, а корень узла — из конфига: на Windows одна
 * и та же папка бывает длинной и короткой (8.3), на любой системе — через
 * ссылку. Сравнение строк объявило бы такой запуск чужим и отказало бы верному
 * запуску, поэтому расхождение строк проверяется ещё и по настоящим путям.
 */
export function sameRealPath(left, right) {
  if (samePath(left, right)) return true;
  try {
    return samePath(fs.realpathSync(String(left)), fs.realpathSync(String(right)));
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------------- *
 * 0179: запись запуска называет предмет — задачу, её название и отчёт.
 *
 * Факт координатора: judge 08.11 17:45:45 → 17:46:11 done, а в записи только
 * childId — по ней нельзя сказать, что принято и по какому отчёту. Поэтому
 * запись узла с заданием несёт task (id из TASK-META), object (название) и
 * report (путь отчёта), а у приёмщика ещё verdict ok|issues из acceptance.json.
 * Поля берутся из контракта и артефактов, а не из памяти агента.
 * ------------------------------------------------------------------------- */

/** Относительный путь с прямыми слэшами: записи читают и на Windows. */
export function relativeRecordPath(root, absolute) {
  const rel = path.relative(path.resolve(String(root)), path.resolve(String(absolute)));
  return rel.split(path.sep).join('/');
}

/**
 * Каталог задания и файл task.md по аргументу task (файл, каталог или id).
 *
 * Путь может не существовать: факты — наблюдение, а не условие запуска, поэтому
 * ненайденный путь читается как файл, а каталог берётся его родителем.
 */
export function taskLocation(root, taskRel) {
  const raw = text(taskRel);
  if (!raw) return null;
  const resolved = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(String(root), raw);
  try {
    if (fs.statSync(resolved).isDirectory()) {
      return { dir: resolved, file: path.join(resolved, 'task.md') };
    }
  } catch {
    /* файла нет — ниже он читается как файл, отказ уже состоялся бы раньше */
  }
  return { dir: path.dirname(resolved), file: resolved };
}

/** JSON-объект из файла; отсутствующий или битый файл — ничего. */
export function readJsonObject(file) {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Слова роли приёмщика: запасной признак, если структура не назвала приёмщика. */
const ACCEPTOR_ROLE = /приёмщик|приемщик|судья|judge|acceptor/iu;

/**
 * Факты задания: приёмка, отчёт, пути и поля записи прогона.
 *
 * Экземпляр дешёвый: состояние — среда вызывающего и корень проекта, к которому
 * относятся факты. Методы ничего не пишут, кроме возвращаемых значений.
 */
export class TaskFacts {
  /**
   * @param runtime - среда вызывающего (как у Gate); фактам нужна как факт.
   * @param options - { root }: корень проекта, относительно него считаются пути.
   */
  constructor(runtime, options = {}) {
    this.runtime = runtime;
    const settings = isPlainObject(options) ? options : {};
    this.root = settings.root;
  }

  /** Вердикт приёмки: accepted → ok, rejected/отклонено → issues, иначе нет. */
  acceptanceVerdict(acceptance) {
    const status = text(acceptance && acceptance.status).toLowerCase();
    if (!status) return undefined;
    if (status === 'accepted') return 'ok';
    if (status === 'rejected' || status === 'отклонено') return 'issues';
    return undefined;
  }

  /**
   * Факты задания для записи запуска (инвариант 1 задания 0179).
   *
   * task — id из TASK-META (каталог задания — запасной источник, если meta нет),
   * object — title оттуда же, report — путь отчёта. У приёмщика предмет записи —
   * сам акт приёмки: report указывает на acceptance.json, а verdict называет его
   * исход (ok|issues), когда файл уже есть. Путь отчёта исполнителя называется
   * всегда: запись обязана говорить, какой отчёт читать, даже если он ещё не
   * написан на момент старта.
   *
   * @param taskRel - контракт задания: путь к task.md, каталог задания или id.
   * @param options - { acceptor: true } у узла-приёмщика этого задания.
   * @returns {{ task: string, object: string, report: string, verdict?: 'ok'|'issues' }}
   */
  taskRecordFacts(taskRel, options = {}) {
    const rootPath = path.resolve(String(this.root));
    const located = taskLocation(rootPath, taskRel);
    if (!located) return { task: '', object: '', report: '' };
    let meta = null;
    try {
      meta = parseTaskMeta(fs.readFileSync(located.file, 'utf8'));
    } catch {
      meta = null;
    }
    const acceptanceFile = path.join(located.dir, 'acceptance.json');
    const acceptance = readJsonObject(acceptanceFile);
    const verdict = this.acceptanceVerdict(acceptance);
    const acceptor = Boolean(options && options.acceptor === true);
    const reportFile = acceptor ? acceptanceFile : path.join(located.dir, 'report.worker.json');
    return {
      task: text(meta && meta.id) || path.basename(located.dir),
      object: text(meta && meta.title) || text(meta && meta.object),
      report: relativeRecordPath(rootPath, reportFile),
      ...(verdict ? { verdict } : {}),
    };
  }

  /**
   * Узел — приёмщик этого задания?
   *
   * Структура решает первой: acceptorNode/acceptor из TASK-META, затем ожидаемый
   * приёмщик по связям графа (expectedAcceptor). Роль узла — только запасной
   * признак, когда структура не назначает приёмщика вовсе: иначе «судья» в схеме
   * выглядел бы приёмщиком чужой задачи.
   */
  taskAcceptorNode(graph, meta, node) {
    const id = text(node);
    if (!id) return false;
    if (text(meta && meta.acceptorNode) === id) return true;
    if (bareName(meta && meta.acceptor) === id) return true;
    const executor = bareName(meta && meta.executor);
    if (executor) {
      let expected = null;
      try {
        expected = expectedAcceptor(graph, executor);
      } catch {
        expected = null;
      }
      if (expected && expected.ok) return expected.acceptor === id;
      /* Структура не назначает приёмщика — роль узла её не подменяет. */
      if (expected && !expected.ok) return false;
    }
    const declared = (graph && Array.isArray(graph.nodes) ? graph.nodes : [])
      .find((item) => item && item.id === id);
    const role = declared && declared.role !== undefined && declared.role !== null ? String(declared.role) : '';
    return ACCEPTOR_ROLE.test(role);
  }

  /**
   * Поля записи запуска узла с заданием (0179): task/object/report, у приёмщика
   * ещё verdict. Пустые значения в запись не попадают. Без задания — пусто.
   */
  taskRunFields(graph, meta, taskFile, node) {
    if (!taskFile) return null;
    const acceptor = this.taskAcceptorNode(graph, meta, node);
    const facts = this.taskRecordFacts(taskFile, { acceptor });
    const fields = {};
    if (facts.task) fields.task = facts.task;
    if (facts.object) fields.object = facts.object;
    if (facts.report) fields.report = facts.report;
    if (facts.verdict) fields.verdict = facts.verdict;
    return fields;
  }

  /** Поля started-записи: task из фактов (id), иначе — прежнее значение-аргумент. */
  launchTaskFields(taskFields, taskArg) {
    return taskFields ? { ...taskFields } : { task: taskArg };
  }
}
