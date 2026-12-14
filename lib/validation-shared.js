/**
 * Общие помощники валидатора структуры и проверок моделей (задание 0581).
 *
 * Вынесены из lib/structure-validator.js без изменения поведения: каждая
 * функция объявлена ровно в одном месте, оба модуля её импортируют — копий
 * нет. Находка: { code, severity, message, node?, edge?, fix? }; автопочинки
 * по-прежнему нет.
 */

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Список разрешённых узлов из allowUnknownModel: только непустые строки.
 * Порядок объявления сохраняется, повторы убираются.
 */
function allowUnknownList(value) {
  if (!Array.isArray(value)) return [];
  const ids = [];
  for (const item of value) {
    const id = text(item);
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/** Находка в форме контракта: обязательные поля плюс адрес узла/связи. */
function finding(code, severity, message, extra = {}) {
  const item = { code, severity, message };
  if (extra.node !== undefined && extra.node !== null && extra.node !== '') item.node = extra.node;
  if (extra.edge) item.edge = extra.edge;
  if (extra.fix) item.fix = extra.fix;
  return item;
}

/** Исправление-решение человека: валидатор называет выбор, а не делает его. */
function choice(description) {
  return { kind: 'choice', description };
}

export { allowUnknownList, choice, finding, isPlainObject, text };
