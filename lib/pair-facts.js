/**
 * 0729: факт пары «<previous> + 2.8.<n>» привязан к блоку своего тега.
 * 0727: семантика пары вынесена из notes в чистый модуль: claim «проверка
 * проведена» обязан иметь числа, «не ожидается» не является маркером ожидания,
 * многострочный факт (числа на разных строках) распознаётся.
 *
 * Блок — пункт списка (строка-маркер и её продолжения) или абзац: подряд
 * идущие непустые строки до пустой строки, следующего пункта или заголовка.
 * Факт засчитывается только блоком, в котором вместе стоят `pair-smoke` и
 * `gate` со счётом вида «N из M» и подстрока `v<previous>`. Числа чужой пары
 * или тег из другого пункта claim не закрывают. Модуль только читает текст,
 * ничего не пишет и не ходит в сеть.
 */

/** Счёт «N из M»: и `8/8`, и `8 из 8` — числа факта пары. */
const RATIO = /\d+\s*(?:\/|из)\s*\d+/u;

/** Начало пункта списка или заголовка: с них начинается новый блок. */
const ITEM_START = /^(?:[-*+]|\d+[.)])\s+/u;
const HEADING_START = /^#{1,6}\s/u;

/** Пара «X.Y.Z + 2.8.N» с заданной предыдущей версией и глаголом маркера. */
function pairMarker(previous, verb) {
  const escaped = String(previous).replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  return new RegExp('Пара\\s+' + escaped + '\\s*\\+\\s*2\\.8\\.\\d+\\s*[—–-]\\s*проверка\\s+' + verb, 'u');
}

/** Блоки раздела: пункт списка или абзац подряд идущих непустых строк. */
function blocksOf(section) {
  const blocks = [];
  let current = [];
  const flush = () => {
    if (current.length > 0) blocks.push(current.join('\n'));
    current = [];
  };
  for (const line of section.split(/\r?\n/u)) {
    if (!line.trim()) {
      flush();
      continue;
    }
    if (ITEM_START.test(line) || HEADING_START.test(line)) flush();
    current.push(line);
  }
  flush();
  return blocks;
}

/** Факт пары в одном блоке: pair-smoke и gate со счётом и тег v<previous>. */
function blockHasFacts(block, previous) {
  return RATIO.test(block)
    && /\bpair-smoke\b/iu.test(block)
    && /\bgate\b/iu.test(block)
    && block.includes('v' + previous);
}

/** Факт пары: существует блок, где числа и тег этой пары стоят вместе. */
function hasFacts(section, previous) {
  return blocksOf(section).some((block) => blockHasFacts(block, previous));
}

/** Пункт списка: строка с маркером и её продолжения с отступом. */
function itemAt(section, offset) {
  const start = section.lastIndexOf('\n', offset) + 1;
  const lines = section.slice(start).split(/\r?\n/u);
  let item = lines[0] || '';
  for (let index = 1; index < lines.length && /^\s+\S/u.test(lines[index]); index += 1) {
    item += '\n' + lines[index];
  }
  return item;
}

/** Числа, которых в ожидании быть не должно: версии, даты и номера заданий. */
function withoutKnownNumbers(text) {
  return text.replace(/\d+\.\d+\.\d+/gu, '')
    .replace(/\d{2}\.\d{2}\.\d{4}/gu, '')
    .replace(/--\d+/gu, '');
}

/**
 * Состояние пары в разделе notes.
 * @param {{section?: string, previous?: string}} input раздел и предыдущая версия
 * @returns {{ok: boolean, kind: ('fact'|'waiting'|null), problem: (string|null)}}
 */
export function pairFactState({ section, previous } = {}) {
  const text = typeof section === 'string' ? section : '';
  const prev = typeof previous === 'string' ? previous.trim() : '';
  if (!prev) {
    return { ok: false, kind: null, problem: 'нет ни факта пары с числами, ни маркера ожидания' };
  }
  const claim = pairMarker(prev, 'проведена');
  const expectsMarker = pairMarker(prev, 'ожидается');
  const claimed = claim.test(text);
  const expects = expectsMarker.test(text);
  const facts = hasFacts(text, prev);
  if (expects && facts) {
    return { ok: false, kind: null, problem: 'ожидание пары с числами' };
  }
  if (claimed && !facts) {
    return { ok: false, kind: null, problem: 'проверка проведена без чисел своего тега' };
  }
  if (claimed && facts) {
    return { ok: true, kind: 'fact', problem: null };
  }
  if (expects) {
    const item = itemAt(text, text.search(expectsMarker));
    if (!/\d{2}\.\d{2}\.\d{4}/u.test(item)) {
      return { ok: false, kind: null, problem: 'в ожидании нет даты запроса' };
    }
    if (/\d/u.test(withoutKnownNumbers(item))) {
      return { ok: false, kind: null, problem: 'маркер ожидания не должен содержать чисел: ' + item };
    }
    return { ok: true, kind: 'waiting', problem: null };
  }
  return { ok: false, kind: null, problem: 'нет ни факта пары с числами, ни маркера ожидания' };
}
