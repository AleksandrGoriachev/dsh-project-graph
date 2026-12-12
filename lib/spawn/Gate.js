/**
 * 0391: ворота запуска узла — базовый класс проверки.
 *
 * Ворота запуска задают один вопрос: можно ли начинать работу по этому
 * заданию. Ответ — либо «да» (с необязательной заметкой для записи прогона),
 * либо отказ с кодом и дословным текстом. Код и текст — часть контракта с
 * вызывающим: их читают тесты и человек, поэтому классы проверок переносят
 * прежние формулировки без правок (инвариант 3 задания 0391).
 *
 * Один класс проверки — один файл. Цепочка и порядок проверок — в GateChain.
 */

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Результат проверки: ok с заметкой либо отказ с кодом и текстом.
 *
 * Класс не экспортируется: снаружи результат читают по полям ok/code/message/
 * note/data, а создают его фабриками Gate.ok и Gate.refuse. Так файл остаётся
 * с одним экспортируемым классом (инвариант 4 задания 0391).
 */
class GateResult {
  constructor(ok, fields = {}) {
    this.ok = ok === true;
    this.note = typeof fields.note === 'string' ? fields.note : '';
    this.code = typeof fields.code === 'string' ? fields.code : '';
    this.message = typeof fields.message === 'string' ? fields.message : '';
    this.data = isPlainObject(fields.data) ? fields.data : {};
  }
}

/**
 * Базовая проверка запуска: состояние в конструкторе, имя, evaluate(context).
 *
 * Контекст проверки — объект { runtime, graph, root, node, taskFile, meta, args,
 * target }: runtime и root — среда, graph — собранная структура, node — узел,
 * который запускают, taskFile — абсолютный путь к task.md, meta — разобранная
 * TASK-META (её кладёт TaskContractGate), args — аргументы вызова, target —
 * 'spawn' или 'run'.
 *
 * Контекст — рабочая память цепочки: проверка вправе положить в него факт,
 * который нужен следующей (meta у контракта, consumes у якорей). Это видно
 * здесь и в GateChain, а не спрятано в модулях проверок.
 */
export class Gate {
  constructor(runtime, options = {}) {
    this.runtime = runtime;
    this.options = isPlainObject(options) ? options : {};
  }

  /** Имя проверки: попадает в заметки прогона и в отчёт о цепочке. */
  static get gateName() {
    return 'gate';
  }

  /** Идёт ли проверка в плане (dry-run): по умолчанию только активация. */
  static get planAllowed() {
    return false;
  }

  get name() {
    return this.constructor.gateName || this.constructor.name;
  }

  get planAllowed() {
    return this.constructor.planAllowed === true;
  }

  /**
   * Проверка: результат ok с заметкой либо отказ с кодом и текстом.
   * Наследник обязан переопределить метод.
   */
  evaluate(_context) {
    throw new Error('Gate.evaluate не реализован: ' + this.name);
  }

  /** Успех с необязательной заметкой для записи прогона. */
  static ok(note = '', data = {}) {
    return new GateResult(true, { note, data });
  }

  /** Отказ с кодом и дословным текстом. */
  static refuse(code, message) {
    return new GateResult(false, { code, message });
  }
}
