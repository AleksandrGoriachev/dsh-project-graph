/**
 * 0391: контракт задания на воротах запуска — отдельный класс.
 *
 * Прежняя проверка контракта (validateTaskFile) плюс сверка приёмщика
 * (AcceptorGate, 0384). В режиме warn расхождение приёмщика не блокирует,
 * поэтому строгая проверка контракта (она отказала бы на том же расхождении) не
 * повторяется: сверка уже назвала причину, оба значения и рецепт. Согласие и
 * режим fail идут прежним путём validateTaskFile.
 *
 * plan:true (dry-run) проверяет контракт как раньше: сверка приёмщика — ворота
 * активации, а план ничего не запускает (ловушка 2 задания 0391).
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseTaskMeta, validateTaskFile } from '../contract.js';
import { AcceptorGate } from './AcceptorGate.js';
import { Gate } from './Gate.js';

/** Хвост отказа контракта: прежний текст целиком, без правок (инвариант 3). */
const CONTRACT_HINT = ' Исправьте acceptor в задании или связь в structure/*.json'
  + ' — обходить структуру нельзя.';

/** Путь файла в отказе — от корня проекта, с прямыми слэшами (читают и на Windows). */
function projectFileRel(root, file) {
  return path.relative(path.resolve(String(root)), file).split(path.sep).join('/');
}

/**
 * Контракт задания против структуры.
 *
 * Мета задания кладётся в контекст (context.meta): её читают ревью, аудит и
 * запись прогона — как и раньше, разбор один на запуск.
 */
export class TaskContractGate extends Gate {
  constructor(runtime, options = {}) {
    super(runtime, options);
    this.acceptor = new AcceptorGate(runtime, options);
  }

  static get gateName() {
    return 'contract';
  }

  /** План проверяет контракт — это прежнее поведение plan:true. */
  static get planAllowed() {
    return true;
  }

  evaluate(context) {
    if (context.plan === true) {
      const problems = validateTaskFile(context.graph, context.taskFile);
      if (problems.length > 0) {
        return Gate.refuse('task-contradicts-structure',
          'контракт задания противоречит структуре: ' + problems.join('; ') + '.' + CONTRACT_HINT);
      }
      return Gate.ok();
    }
    let taskText;
    try {
      taskText = fs.readFileSync(context.taskFile, 'utf8');
    } catch {
      const rel = projectFileRel(context.root, context.taskFile);
      return Gate.refuse('task-contradicts-structure',
        'контракт задания противоречит структуре: не удалось прочитать ' + rel + '.' + CONTRACT_HINT);
    }
    const meta = parseTaskMeta(taskText);
    context.meta = meta;
    const gate = this.acceptor.evaluate(context);
    if (!gate.ok) return Gate.refuse(gate.code, gate.message);
    if (gate.data.skipContract !== true) {
      const problems = validateTaskFile(context.graph, context.taskFile);
      if (problems.length > 0) {
        return Gate.refuse('task-contradicts-structure',
          'контракт задания противоречит структуре: ' + problems.join('; ') + '.' + CONTRACT_HINT);
      }
    }
    return Gate.ok(gate.note);
  }
}
