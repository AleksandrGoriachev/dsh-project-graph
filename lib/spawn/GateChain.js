/**
 * 0391: упорядоченный список проверок запуска — ворота как явный список.
 *
 * Добавление проверки — новый файл класса и одна строка в этом списке
 * (см. taskGateChain в lib/spawn.js). Порядок — данные, а не порядок
 * определений функций в модуле спавна.
 */

/**
 * Цепочка проверок: первый отказ останавливает прогон, успех собирает заметки.
 *
 * Проверки получают один и тот же контекст (см. Gate): факты предыдущей
 * проверки доступны следующей. Заметки успеха возвращаются по имени проверки —
 * из них складываются поля записи прогона (acceptorConsistency, preflight).
 */
export class GateChain {
  constructor(gates) {
    this.gates = Array.isArray(gates)
      ? gates.filter((gate) => gate && typeof gate.evaluate === 'function' && typeof gate.name === 'string')
      : [];
  }

  /** Имена проверок по порядку — для отчёта и проверок. */
  get names() {
    return this.gates.map((gate) => gate.name);
  }

  /**
   * Прогон цепочки.
   *
   * plan:true (dry-run) оставляет только проверки, которые в плане идут
   * (planAllowed): план ничего не запускает и квитанций/вердиктов не требует,
   * но контракт проверяет как раньше.
   *
   * @param context - контекст проверок (см. Gate); один объект на весь прогон.
   * @returns {{ ok: boolean, code: string, message: string, notes: object }}
   *   notes — заметки по имени проверки, например notes.contract (факт сверки
   *   приёмщика) и notes.preflight (факт префлайта).
   */
  run(context) {
    const notes = {};
    const plan = Boolean(context && context.plan === true);
    for (const gate of this.gates) {
      if (plan && gate.planAllowed !== true) continue;
      const result = gate.evaluate(context);
      if (!result || typeof result !== 'object') {
        throw new Error('GateChain: проверка «' + gate.name + '» не вернула результат');
      }
      if (result.ok !== true) {
        return {
          ok: false,
          code: typeof result.code === 'string' ? result.code : '',
          message: typeof result.message === 'string' ? result.message : '',
          notes,
        };
      }
      if (result.note) notes[gate.name] = result.note;
    }
    return { ok: true, code: '', message: '', notes };
  }
}
