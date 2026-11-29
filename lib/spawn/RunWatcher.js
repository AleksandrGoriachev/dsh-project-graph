/**
 * 0404: наблюдение прогона — свидетельства запуска и закрытие записи узла.
 *
 * Кластер переехал из lib/spawn.js целиком: свидетельства started/settled
 * (append-only журнал launches.jsonl, 0101), закрытие записи прогона done/error
 * и квитанция ревьюера (0198). Поведение, порядок записей и тексты прежние:
 * started несёт childId и пишется сразу после активации, settled — тем же
 * runId, запись прогона закрывается done/error, квитанцию пишет движок только
 * на успешном закрытии прогона объявленного ревьюера.
 *
 * Помощники, нужные только этому кластеру, переехали сюда же: resultText,
 * признаки узла-ревьюера и выбор узла-ревьюера задания. Признак узла совпадает
 * с ReviewGate (id «reviewer*» либо роль со словом «ревьюер»): узел с этими
 * признаками — обязательный шаг, и его квитанция пишется здесь.
 *
 * Один экспортируемый класс — один файл (инвариант 2 задания 0404). Модуль
 * спавна создаёт RunWatcher во время работы: createSpawnTool и createRunTool
 * держат прежние имена шагов (started/settled/watch), а не свободные функции.
 */
import path from 'node:path';
import { bareName, declaredReviewer } from '../contract.js';
import { appendLaunch, localIso, noteRun } from '../runs.js';
import { writeReviewReceipt } from '../review-receipts.js';
/*
 * captureChildError остаётся в модуле спавна: им пользуется и ожидающий запуск,
 * и тесты. Обратный импорт безопасен — он объявлен функцией, поэтому
 * инициализируется до первого вызова, а RunWatcher создаётся во время работы,
 * не на верхнем уровне (так же RunQueue берёт оттуда spawnError).
 */
import { captureChildError } from '../spawn.js';

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/** Роль узла-ревьюера: «ревьюер» и английские написания. */
const REVIEWER_ROLE = /ревьюер|reviewer|review/iu;

/** Узлы структуры называют ревьюеров reviewer-1, reviewer-2, … — id тоже признак. */
const REVIEWER_ID = /^reviewer/iu;

/**
 * Узел-ревьюер структуры; null — ревьюера нет.
 *
 * Признаки те же, что у ожидаемого приёмщика (lib/contract.js): id «reviewer*»
 * либо роль со словом «ревьюер». Другие узлы (приёмщик, аудитор) ревьюером не
 * считаются: у них свои артефакты и гейты.
 */
function graphReviewerNode(graph) {
  const nodes = graph && Array.isArray(graph.nodes) ? graph.nodes : [];
  return nodes.find((node) => {
    if (!node || typeof node !== 'object') return false;
    if (REVIEWER_ID.test(text(node.id))) return true;
    return REVIEWER_ROLE.test(String(node.role === undefined || node.role === null ? '' : node.role));
  }) || null;
}

/**
 * 0198: узел-ревьюер задания — тот, чей закрытый прогон рождает квитанцию.
 *
 * Контракт называет его полем reviewerNode (или reviewer роли), структура —
 * узлом reviewer* / ролью «ревьюер». Пусто — шага ревью нет, квитанции не будет.
 */
function reviewerNodeOf(meta, graph) {
  const declared = declaredReviewer(meta);
  const fromMeta = text(declared && declared.node);
  if (fromMeta) return fromMeta;
  const fromGraph = graphReviewerNode(graph);
  return text(fromGraph && fromGraph.id);
}

/**
 * Текст результата прогона: строкой, из частей output или из чего угодно ещё.
 *
 * Нужен и наблюдению прогона (запись error), и ожидающему запуску (ответ
 * вызывающему): результат ребёнка бывает строкой, массивом частей сообщения
 * или произвольным значением, а терять текст нельзя.
 */
export function resultText(result) {
  if (result === undefined || result === null) return '';
  if (typeof result === 'string') return result;
  const parts = Array.isArray(result.output) ? result.output : [];
  return parts.map((part) => {
    if (typeof part === 'string') return part;
    if (part && typeof part.text === 'string') return part.text;
    try { return JSON.stringify(part); } catch { return String(part); }
  }).join('\n');
}

/**
 * Наблюдение одного прогона: пара (runtime, root-записи) в вызовах.
 *
 * Состояние — только runtime: корень, узел и runId приходят аргументом, потому
 * что один watcher обслуживает и спавн, и ожидающий запуск в любом корне.
 */
export class RunWatcher {
  constructor(runtime) {
    this.runtime = runtime;
  }

  /**
   * started: свидетельство того, что узел запущен, а не объявлен (задание 0101).
   *
   * 0179: task — id задания из TASK-META, рядом object (название), report (путь
   * отчёта) и verdict приёмщика. Поля задания берутся из фактов, а не из аргумента:
   * запись обязана говорить, что именно запущено.
   */
  started({ root, runId, task, node, childId, provider, model, object, report, verdict }) {
    return appendLaunch(this.runtime, root, {
      v: 1,
      runId,
      at: localIso(),
      root,
      task: task ? String(task) : null,
      ...(object ? { object } : {}),
      ...(report ? { report } : {}),
      ...(verdict ? { verdict } : {}),
      node,
      childId: childId || '',
      provider,
      model,
      depth: 1,
      state: 'started',
    });
  }

  /** settled: переход запуска в конечное состояние, тот же runId. */
  settled({ root, runId, ok, errorCode, stopReason, message }) {
    return appendLaunch(this.runtime, root, {
      v: 1,
      runId,
      at: localIso(),
      state: 'settled',
      ok: ok === true,
      endedAt: localIso(),
      ...(errorCode ? { errorCode: String(errorCode) } : {}),
      ...(stopReason ? { stopReason: String(stopReason) } : {}),
      ...(message ? { message: String(message) } : {}),
    });
  }

  /**
   * Record the end of a run the caller did not wait for.
   *
   * project_graph_spawn returns as soon as the child is accepted, so without this
   * the panel would show the catalog child while it lives and then nothing: the
   * card falls back to "no active agent" and the finished work leaves no trace in
   * /api/activity. The activation carries the same result promise
   * project_graph_run awaits; attach to it and write done/error when it settles.
   * A rejection is recorded, never rethrown: the caller is long gone, and an
   * unhandled rejection here would fail the process that hosted the spawn.
   *
   * @param record.root - project root the node belongs to.
   * @param record.node - node id that was started.
   * @param record.runId - launch id shared by started, settled and the child prompt.
   * @param record.since - start timestamp, kept so the panel shows the real run.
   * @param record.activation - accepted activation; a missing result is tolerated.
   * @param record.facts - cwd facts of the child (0138): what was asked and where it
   *   actually works. Carried into the final record, so the fact is not lost on the
   *   running → done/error transition.
   * @param record.taskFields - facts of the task (0179): task/object/report and the
   *   acceptor's verdict. Carried into the final record too.
   * @param record.taskFile - absolute task.md path; the receipt lives next to review.json.
   * @param record.taskMeta - parsed TASK-META: it names the reviewer whose run signs the review.
   * @param record.graph - the structure: when the contract is silent, the graph names the reviewer.
   * @param record.refreshTask - recounts the task facts at settlement: the verdict
   *   may appear while the run works (acceptance.json is written by the judge).
   */
  watch({
    root,
    node,
    runId,
    since,
    activation,
    facts,
    taskFields,
    taskFile,
    taskMeta,
    graph,
    refreshTask,
  }) {
    const runtime = this.runtime;
    /*
     * 0198: прогон объявленного ревьюера закрывает ревью — квитанцию пишет
     * движок, а не агент. Иначе координатор мог бы изготовить и review.json, и
     * «квитанцию» сам; здесь квитанция появляется только вместе с закрытым прогоном.
     */
    const writeReceipt = () => {
      if (!taskFile) return;
      const reviewer = reviewerNodeOf(taskMeta, graph);
      if (!reviewer || bareName(node) !== bareName(reviewer)) return;
      try {
        writeReviewReceipt({
          taskDir: path.dirname(taskFile),
          task: taskMeta && taskMeta.id,
          reviewer,
          node,
          runId,
          childId: activation && activation.childId,
          sessionId: activation && activation.childId,
        });
      } catch (error) {
        /* Сбой записи — предупреждение: прогон уже закрыт, квитанцию возьмут следующей. */
        console.warn('[dsh-project-graph] review receipt is unavailable: '
          + (error && error.message ? error.message : String(error)));
      }
    };
    const result = activation && activation.result;
    if (!result || typeof result.then !== 'function') return;
    const childErrorOf = captureChildError(activation, runtime);
    const finalTaskFields = () => {
      if (typeof refreshTask !== 'function') return taskFields || {};
      try {
        return refreshTask() || {};
      } catch {
        return taskFields || {};
      }
    };
    result.then(
      (settled) => {
        const output = resultText(settled);
        const failed = Boolean(settled && settled.stopReason === 'error');
        /* 0288: причина смерти ребёнка видна — stopReason и текст ошибки хоста, а не безликое agent-error. */
        const stopReason = settled && settled.stopReason ? String(settled.stopReason) : '';
        const hostError = childErrorOf()
          || (settled && (settled.error || settled.message) ? String(settled.error || settled.message) : '');
        const failureText = failed
          ? (output
            || ['агент завершился с ошибкой',
              stopReason ? 'stopReason=' + stopReason : '',
              hostError ? 'причина: ' + hostError : 'причина не передана хостом'].filter(Boolean).join('; '))
          : '';
        /* 0101: свидетельство завершения — до записи в историю панели. */
        this.settled({
          root,
          runId,
          ok: !failed,
          errorCode: failed ? 'agent-error' : '',
          ...(failed ? { stopReason: stopReason || 'error', message: failureText } : {}),
        });
        noteRun(runtime, {
          root,
          node,
          state: failed ? 'error' : 'done',
          since,
          finishedAt: Date.now(),
          childId: activation && activation.childId,
          ...finalTaskFields(),
          ...(facts || {}),
          ...(failed ? { message: failureText, stopReason: stopReason || 'error' } : {}),
        });
        /* Прогон закрылся успешно — провалившийся ревьюер квитанцию не выписывает. */
        if (!failed) writeReceipt();
      },
      (error) => {
        this.settled({ root, runId, ok: false, errorCode: (error && error.code) || 'activation-error' });
        noteRun(runtime, {
          root,
          node,
          state: 'error',
          since,
          finishedAt: Date.now(),
          childId: activation && activation.childId,
          ...finalTaskFields(),
          ...(facts || {}),
          message: error && error.message ? error.message : String(error),
        });
      },
    );
  }
}
