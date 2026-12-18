/**
 * 0391: префлайт контракта на воротах запуска — отдельный класс.
 *
 * 0383: эксплуатант узнавал «нет активного задания» после половины работы.
 * Движок отдаёт префлайт контракта (--contract --audit --task … --repo … --json)
 * и делит причины на «для запуска» и «для приёмки»: первые запрещают старт,
 * вторые остаются делом приёмки. Своего мнения о контракте здесь нет — решение
 * движка пересказывается по файлу и полю.
 *
 * Недоступный префлайт (нет скрипта, код 2 на флаги, ответ не в той форме) не
 * блокирует: у нас развёрнут движок 2.6.112, новых флагов он не знает
 * (инвариант 1). Факт «недоступен» идёт в журнал прогонов один раз за прогон —
 * полем preflight записи этого запуска; отказ префлайта — отдельный код
 * task-preflight до активации.
 */
import path from 'node:path';
import { checkTaskPreflight, PREFLIGHT } from '../preflight.js';
import { Gate } from './Gate.js';

/** Путь файла в отказе — от корня проекта, с прямыми слэшами (читают и на Windows). */
function projectFileRel(root, file) {
  return path.relative(path.resolve(String(root)), file).split(path.sep).join('/');
}

/**
 * Вердикт префлайта для гейта запуска: отказ или факт «недоступен».
 *
 * @param root - корень проекта: движок ищется от него.
 * @param taskFile - абсолютный путь к task.md задания.
 * @returns {{ refusal: string|null, note: string }} refusal — текст отказа до
 *   старта (null — запуск не префлайт блокирует), note — факт для журнала.
 */
function preflightGateCheck(root, taskFile) {
  const taskDir = path.dirname(taskFile);
  const relDir = projectFileRel(root, taskDir);
  let result;
  try {
    result = checkTaskPreflight(root, taskDir);
  } catch (error) {
    return {
      refusal: null,
      note: 'префлайт контракта недоступен: '
        + (error && error.message ? error.message : String(error)),
    };
  }
  if (!result || result.available !== true) {
    const reason = result && Array.isArray(result.errors) && result.errors.length > 0
      ? result.errors[0]
      : 'причина не названа';
    return { refusal: null, note: 'префлайт контракта недоступен: ' + reason };
  }
  if (!result.run || result.run.ok === true) return { refusal: null, note: '' };
  /*
   * Причины называются по файлу и полю — так их отдаёт движок. Список пустым не
   * печатается: отказ всё равно состоялся, и он обязан сказать, что движок
   * сказал «нет», не назвав пунктов.
   */
  const missing = Array.isArray(result.run.missing) ? result.run.missing.filter(Boolean) : [];
  const lines = [
    'контракт задания не готов к запуску: ' + relDir + '. '
      + 'Движковый префлайт (' + PREFLIGHT.script + ' ' + PREFLIGHT.flags.join(' ') + ') '
      + 'назвал нехватки для запуска:',
    ...(missing.length > 0 ? missing.map((item) => '  - ' + item) : ['  - движок не назвал ни одного пункта']),
    'Правьте контракт задания (' + relDir + '/task.md, ' + relDir + '/criteria.json), '
      + 'а не обходите его. Причины приёмки (accept) на запуск не влияют: их разбирает приёмщик.',
  ];
  return { refusal: lines.join('\n'), note: '' };
}

/** Ворота префлайта: ok с необязательным фактом «недоступен» либо отказ task-preflight. */
export class PreflightGate extends Gate {
  static get gateName() {
    return 'preflight';
  }

  evaluate(context) {
    const check = preflightGateCheck(context.root, context.taskFile);
    if (check.refusal) return Gate.refuse('task-preflight', check.refusal);
    return Gate.ok(check.note);
  }
}
