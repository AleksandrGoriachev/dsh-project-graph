/**
 * 0391: квитанция и вердикт ревьюера на воротах запуска — отдельный класс.
 *
 * Претензия к review.json задания; null-эквивалент — ok. Ревьюер берётся из
 * TASK-META (0168) и из графа (0187): контракт может не объявлять поле, но
 * узел-ревьюер в структуре — обязательный шаг. Гейт применяется только к
 * узлу-приёмщику этого задания: воркер с task не блокируется (C5 задания 0187).
 *
 * Проверяются ровно три вещи (D1 задания 0168): файл существует, разбирается
 * как JSON-объект и reviewer в нём — объявленный узел. Качество ревью не
 * оценивается: это дело приёмщика, а не гейта запуска.
 *
 * 0198: правильные поля — ещё не ревью. Квитанцию пишет движок, закрывая
 * прогон объявленного ревьюера, и её artifactSha256 связывает подпись с
 * дословными байтами файла. review.json без квитанции (или с разошедшимся
 * хешем) отклоняется: файл, созданный координатором, приёмкой не считается.
 */
import fs from 'node:fs';
import path from 'node:path';
import { bareName, declaredReviewer, expectedAcceptor } from '../contract.js';
import { validateReviewReceipt } from '../review-receipts.js';
import { Gate } from './Gate.js';

/** Признаки узла-ревьюера: id «reviewer*» либо роль со словом «ревьюер». */
const REVIEWER_ROLE = /ревьюер|reviewer|review/iu;
const REVIEWER_ID = /^reviewer/iu;

/** Роль приёмщика: «приёмщик», «судья», judge и написания со словом acceptor. */
const ACCEPTOR_ROLE = /приёмщик|приемщик|судья|judge|acceptor/iu;

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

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
 * Узел, который запускают, — приёмщик этого задания (0177/0168).
 *
 * Структура решает первой: acceptorNode/acceptor из TASK-META, затем ожидаемый
 * приёмщик по связям графа (expectedAcceptor). Роль узла — только запасной
 * признак, когда структура не назначает приёмщика вовсе.
 *
 * Копия признаки узла из модуля спавна: гейт живёт своим файлом, а модуль
 * спавна те же признаки читает для фактов записи прогона. Менять вместе.
 */
function taskAcceptorNode(graph, meta, node) {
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
 * Отказ ревью-гейта с кодом, который прежний модуль спавна выводил из текста:
 * отсутствие квитанции — свой код review-receipt-required (0198), прочее —
 * review-required. Вывод тот же, чтобы код не поехал.
 */
function reviewRefusal(message) {
  const receiptRefusal = message.includes('review-receipt:');
  return Gate.refuse(receiptRefusal ? 'review-receipt-required' : 'review-required', message);
}

/** Ворота ревью: ok — файла хватает или шаг не про приёмщика. */
export class ReviewGate extends Gate {
  static get gateName() {
    return 'review';
  }

  evaluate(context) {
    const declared = declaredReviewer(context.meta);
    const fromGraph = graphReviewerNode(context.graph);
    const reviewer = text(declared && declared.node) || text(fromGraph && fromGraph.id);
    if (!reviewer) return Gate.ok();
    /* Гейт — только приёмка: воркер и другие узлы при объявленном ревьюере проходят. */
    if (!taskAcceptorNode(context.graph, context.meta, context.node)) return Gate.ok();
    const reviewPath = path.join(path.dirname(context.taskFile), 'review.json');
    const relPath = path.relative(path.resolve(String(context.root)), reviewPath).split(path.sep).join('/');
    const source = declared
      ? 'Задание объявляет ревьюера ' + reviewer
      : 'В структуре объявлен узел-ревьюер ' + reviewer;
    const head = 'нужен review.json от ' + reviewer + ' — ' + relPath + '. '
      + source + ': приёмка не начинается, пока его файла нет. '
      + 'В файле должен быть JSON-объект с полем "reviewer": "' + reviewer + '" (допустим и "reviewerNode") '
      + 'и вердикт "verdict" (например "ok")';
    let raw;
    try {
      raw = fs.readFileSync(reviewPath, 'utf8');
    } catch {
      return reviewRefusal(head + '. Файл не найден.');
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return reviewRefusal(head + '. Файл не разбирается как JSON: '
        + (error && error.message ? error.message : String(error)) + '.');
    }
    if (!isPlainObject(parsed)) return reviewRefusal(head + '. Корень файла — не JSON-объект.');
    const named = text(parsed.reviewer) || text(parsed.reviewerNode);
    if (!named) return reviewRefusal(head + '. В файле нет поля reviewer.');
    if (bareName(named) !== bareName(reviewer)) {
      return reviewRefusal(head + '. В файле reviewer «' + named + '» — это не объявленный узел.');
    }
    const receipt = validateReviewReceipt({ taskDir: path.dirname(context.taskFile), reviewer });
    if (!receipt.ok) {
      return reviewRefusal(head + '. ' + receipt.errors.join('; ')
        + ' — квитанция пишется движком при завершении прогона ревьюера; файл, созданный координатором, не принимается.');
    }
    return Gate.ok();
  }
}
