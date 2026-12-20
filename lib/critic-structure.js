/**
 * Структура для промпта критика (0638): узлы и связи живого графа этого
 * прогона — только id, роль, расписание, класс и рёбра.
 *
 * Модуль чистый: ни файлов, ни обмена, ни путей. Тексты писем и чужие пути в
 * промпт не попадают по построению — вход только граф.
 */
import { nodeClassOf } from './node-classes.js';

/** Строка из значения: пустое и не-строку не печатаем. */
function textOf(value) {
  return typeof value === 'string' ? value.trim().replace(/\s+/gu, ' ') : '';
}

/**
 * Расписание узла одной строкой: «03:00 Europe/Moscow», «03:00» или пояс.
 * Части берутся как объявлены: догадок о поясе здесь нет.
 */
function scheduleOf(node) {
  const schedule = node && node.schedule;
  if (!schedule || typeof schedule !== 'object' || Array.isArray(schedule)) return '';
  const at = textOf(schedule.at);
  const timeZone = textOf(schedule.timeZone);
  if (at && timeZone) return at + ' ' + timeZone;
  return at || timeZone;
}

/**
 * Класс узла: объявленный (class/classId), иначе выведенный реестром ролей.
 * Нет класса — пустая строка, а не выдуманный класс.
 */
function classOf(node) {
  const declared = textOf(node.class) || textOf(node.classId);
  if (declared) return declared;
  const found = nodeClassOf(node);
  return found && found.ok ? textOf(found.classId) : '';
}

/**
 * Факты структуры для промпта: по строке на узел и по строке на ребро.
 *
 *   - узлы: critic — критик, расписание 03:00 Europe/Moscow, класс critic
 *   - связи: critic → coordinator (report)
 *
 * Пустой граф (нет узлов и рёбер) — одна строка «структура пуста». Никаких
 * текстов сообщений и путей за пределами графа: только объявленные поля.
 *
 * @param graph - граф { nodes, edges } или что угодно.
 * @returns {string[]} строки фактов (никогда не пустой массив).
 */
export function buildStructureFacts(graph) {
  const source = graph && typeof graph === 'object' ? graph : {};
  const nodes = Array.isArray(source.nodes) ? source.nodes : [];
  const edges = Array.isArray(source.edges) ? source.edges : [];
  const lines = [];
  for (const node of nodes) {
    if (!node || typeof node !== 'object') continue;
    const id = textOf(node.id) || '?';
    const parts = [id + ' — ' + (textOf(node.role) || 'роль не задана')];
    const schedule = scheduleOf(node);
    if (schedule) parts.push('расписание ' + schedule);
    const klass = classOf(node);
    if (klass) parts.push('класс ' + klass);
    lines.push('- узлы: ' + parts.join(', '));
  }
  for (const edge of edges) {
    if (!edge || typeof edge !== 'object') continue;
    const from = textOf(edge.from) || '?';
    const to = textOf(edge.to) || '?';
    const kind = textOf(edge.kind) || 'связь';
    lines.push('- связи: ' + from + ' → ' + to + ' (' + kind + ')');
  }
  if (lines.length === 0) return ['- структура пуста'];
  return lines;
}
