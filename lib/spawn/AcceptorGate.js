/**
 * 0391: сверка приёмщика в воротах запуска (0384) — отдельный класс.
 *
 * Сверка 0381 (acceptorConsistency) сравнивает поле acceptor в TASK-META с
 * ребром приёмки графа. Режим — новый ключ блока enforcement того же конфига,
 * что у structurePolicy: `acceptorConsistency` ∈ `warn|fail`, по умолчанию
 * `warn`. Предупреждение не блокирует: факт и текст сверки пишутся полем
 * записи прогона один раз. Отказ — только при `fail`; неверное значение —
 * отказ чтения конфига с именем поля и перечнем значений.
 *
 * Своей формулировки у расхождения нет: отказ и предупреждение несут текст
 * сверки дословно. В режиме `warn` прежняя строгая проверка контракта по
 * acceptor не повторяется — иначе расхождение блокировало бы запуск.
 */
import fs from 'node:fs';
import path from 'node:path';
import { acceptorConsistency } from '../contract.js';
import { Gate } from './Gate.js';

/** Допустимые режимы `enforcement.acceptorConsistency` и режим по умолчанию. */
const ACCEPTOR_CONSISTENCY_MODES = Object.freeze(['warn', 'fail']);
const DEFAULT_ACCEPTOR_CONSISTENCY = 'warn';

/** Общий конфиг движка workflow: тот же файл, что читает structure-policy. */
const WORKFLOW_CONFIG_RELATIVE = path.join('docs', 'subagent-workflow', 'workflow.config.json');

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Режим сверки приёмщика из блока `enforcement`.
 *
 * Нет файла, нет блока или нет ключа — режим по умолчанию `warn` (инвариант 1:
 * в живых структурах расхождения есть, запуск не блокируется). Неверное
 * значение — ошибка с именем поля: читателю видно, что именно поправить.
 *
 * @param root - корень проекта.
 * @returns {{ mode: 'warn'|'fail', source: 'config'|'default', error?: string }}
 */
function readAcceptorConsistencyMode(root) {
  let base;
  try {
    base = root ? path.resolve(String(root)) : process.cwd();
  } catch {
    base = process.cwd();
  }
  let raw;
  try {
    raw = fs.readFileSync(path.join(base, WORKFLOW_CONFIG_RELATIVE), 'utf8');
  } catch {
    return { mode: DEFAULT_ACCEPTOR_CONSISTENCY, source: 'default' };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/u, ''));
  } catch {
    return { mode: DEFAULT_ACCEPTOR_CONSISTENCY, source: 'default' };
  }
  if (!isPlainObject(parsed)) return { mode: DEFAULT_ACCEPTOR_CONSISTENCY, source: 'default' };
  const enforcement = parsed.enforcement;
  if (!isPlainObject(enforcement)) return { mode: DEFAULT_ACCEPTOR_CONSISTENCY, source: 'default' };
  const value = enforcement.acceptorConsistency;
  if (value === undefined || value === null) {
    return { mode: DEFAULT_ACCEPTOR_CONSISTENCY, source: 'default' };
  }
  if (typeof value !== 'string' || !ACCEPTOR_CONSISTENCY_MODES.includes(value)) {
    return {
      mode: DEFAULT_ACCEPTOR_CONSISTENCY,
      source: 'default',
      error: 'неверное значение enforcement.acceptorConsistency: ' + JSON.stringify(value)
        + ' (допустимо ' + ACCEPTOR_CONSISTENCY_MODES.join('|') + ')',
    };
  }
  return { mode: value, source: 'config' };
}

/**
 * Ворота сверки приёмщика для запуска с заданием.
 *
 * Режим читается из конфигурации один раз — при первой проверке этого класса,
 * а не на каждый вызов: цепочка ворот собирается на один запуск. Чтение стоит
 * там же, где решение, а не в модуле спавна (ловушка 1 задания 0391).
 */
export class AcceptorGate extends Gate {
  constructor(runtime, options = {}) {
    super(runtime, options);
    this.cachedPolicy = null;
  }

  static get gateName() {
    return 'acceptor';
  }

  /** Режим из конфигурации: читается при первой проверке, дальше — из кэша. */
  policy() {
    if (this.cachedPolicy === null) {
      this.cachedPolicy = readAcceptorConsistencyMode(this.options.root);
    }
    return this.cachedPolicy;
  }

  /**
   * Сверка приёмщика.
   *
   * @returns {object} ok с заметкой (режим warn) или отказ:
   *   structure-invalid — конфиг называет недопустимый режим;
   *   task-contradicts-structure — режим fail и расхождение.
   */
  evaluate(context) {
    const policy = this.policy();
    if (policy.error) return Gate.refuse('structure-invalid', policy.error);
    const consistency = acceptorConsistency(context.graph, context.meta);
    if (consistency.ok) return Gate.ok();
    if (policy.mode === 'fail') {
      return Gate.refuse('task-contradicts-structure', consistency.message);
    }
    return Gate.ok(
      'сверка приёмщика (enforcement.acceptorConsistency=warn): ' + consistency.message,
      { skipContract: true },
    );
  }
}
