/**
 * 0391: вердикт аудитора на воротах запуска — отдельный класс.
 *
 * 0177: аудитор — узел схемы, его вердикт — артефакт, без которого работа не
 * идёт дальше. Значит, если структура объявила аудитора, запуск с заданием
 * требует docs/tasks/<id>/audit.json: нет файла, файл битый или verdict rework —
 * отказ audit-required с путём и полями. Без аудитора в графе поведение прежнее.
 * Гейт относится к активации: plan (dry-run) файла не требует.
 */
import fs from 'node:fs';
import path from 'node:path';
import { validateAnchorClaims, validateAudit } from '../audit.js';
import { auditRubricProblem } from '../audit-rubric.js';
import { Gate } from './Gate.js';

/** Роль узла-аудитора: «Аудитор задач» и любые написания со словом «аудитор». */
const AUDITOR_ROLE = /аудитор|auditor/iu;

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Узел-аудитор структуры; null — аудитора нет.
 *
 * Признаки задания: id "auditor" либо роль со словом «аудитор». Другие роли
 * (ревьюер, приёмщик) аудитором не считаются: у них свои артефакты и гейты.
 *
 * Копия признака из модуля спавна: там он нужен якорям входа аудитора (0186).
 * Менять вместе.
 */
function auditorNode(graph) {
  const nodes = graph && Array.isArray(graph.nodes) ? graph.nodes : [];
  return nodes.find((node) => {
    if (!node || typeof node !== 'object') return false;
    if (text(node.id).toLowerCase() === 'auditor') return true;
    return AUDITOR_ROLE.test(String(node.role === undefined || node.role === null ? '' : node.role));
  }) || null;
}

/**
 * Ворота аудита: ok — вердикт позволяет запуск, иначе отказ audit-required.
 *
 * Проверяется ровно то, что делает запуск законным (D1 задания 0177): файл
 * существует, разбирается как JSON-объект, проходит validateAudit (conform с
 * непустыми anchors и reason; version/task/at на месте) и относится к этому
 * заданию. Качество аудита не оценивается: это дело приёмщика, а не гейта.
 */
export class AuditGate extends Gate {
  static get gateName() {
    return 'audit';
  }

  evaluate(context) {
    const auditor = auditorNode(context.graph);
    if (!auditor) return Gate.ok();
    const auditPath = path.join(path.dirname(context.taskFile), 'audit.json');
    const relPath = path.relative(path.resolve(String(context.root)), auditPath).split(path.sep).join('/');
    const taskId = text(context.meta && context.meta.id);
    const head = 'нужен audit.json от узла «' + (text(auditor.id) || 'auditor') + '» — ' + relPath + '. '
      + 'В структуре объявлен аудитор задач: запуск с заданием не начинается без его вердикта. '
      + 'В файле должен быть JSON-объект с полями version (1), task (id задания'
      + (taskId ? ' — "' + taskId + '"' : '') + '), auditor, verdict ("conform" или "rework"), '
      + 'anchors (непустой список якорей проверки), reason (почему вердикт такой) и at (ISO-время); '
      + 'вердикт "rework" — отказ.';
    let raw;
    try {
      raw = fs.readFileSync(auditPath, 'utf8');
    } catch {
      return Gate.refuse('audit-required', head + ' Файл не найден.');
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch (error) {
      return Gate.refuse('audit-required', head + ' Файл не разбирается как JSON: '
        + (error && error.message ? error.message : String(error)) + '.');
    }
    const verdict = validateAudit(parsed);
    if (!verdict.ok) {
      return Gate.refuse('audit-required', head + ' Файл не прошёл проверку: ' + verdict.errors.join('; ') + '.');
    }
    if (taskId && text(parsed.task) !== taskId) {
      return Gate.refuse('audit-required', head + ' audit.json относится к заданию «' + text(parsed.task)
        + '», а запускается «' + taskId + '»: вердикт по чужому заданию не годится.');
    }
    /*
     * 0186: вердикт судит только вход аудитора. Узел объявил consumes — каждый
     * из них обязан быть подтверждён в anchors либо назван в notJudged; якорь
     * чужого id — не его работа. Узел без anchors (0177) вопроса не ставит.
     * Вход считает якорный гейт модуля спавна и кладёт в context.consumes.
     */
    const consumes = Array.isArray(context.consumes) ? context.consumes : [];
    const claims = validateAnchorClaims(parsed, consumes);
    if (!claims.ok) {
      return Gate.refuse('audit-required', head + ' Вердикт не покрывает вход аудитора: ' + claims.errors.join('; ') + '.');
    }
    /*
     * 0368: вердикт аудитора пересчитывается рубрикой, а не принимается на слово.
     * Задание риска medium и выше обязано нести audit-evidence.json; рубрика в
     * нём должна быть полной, а вердикт по каждому пункту — совпасть с
     * вычисленным. Задание без criteria.json — не контракт: пересчитывать нечего,
     * гейт 0177 остаётся прежним (инвариант 1 задания 0368).
     */
    const rubricProblem = auditRubricProblem(path.dirname(context.taskFile), { root: context.root });
    if (rubricProblem) return Gate.refuse('audit-required', rubricProblem);
    return Gate.ok();
  }
}
