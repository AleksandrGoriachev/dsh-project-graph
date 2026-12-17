import fs from 'node:fs';
import path from 'node:path';
import { storeDir } from './runs.js';


/**
 * Журнал решений по каждому письму (задание 0048).
 *
 * `exchange-delivered.json` остаётся памятью ВРУЧЕНИЙ, а причины «письмо
 * осталось в ящике» пишутся сюда: одна JSON-строка на письмо и решение, только
 * дописывание. Без этого журнала тишина неотличима от «письма не видел».
 */
export function decisionsPath(runtime) {
  return path.join(storeDir(runtime), 'exchange-decisions.jsonl');
}

/**
 * Ветки журнала, которые значат «письмо вручено» (задание 0153).
 *
 * `delivered` — вручение сейчас, `rescan:delivered` — то же содержимое было
 * вручено раньше (перенос ящика не делает доставленное потерянным, 0099). Только
 * эти две ветки дают право на отметку seen: всё остальное значит «ждёт в ящике».
 */
export const DELIVERED_BRANCHES = new Set(['delivered', 'rescan:delivered']);

/**
 * Ветки «письмо ждёт вручения», и каждая называет причину (задание 0153).
 *
 * Это не потеря и не «прочитано»: доставка выключена, живой сессии нет, папка не
 * принята, ветка в окне повтора. Письмо остаётся pending и будет доставлено при
 * первой возможности; `error:*` считается так же — вручения не было.
 */
export const WAITING_BRANCHES = new Set([
  'skip:delivery-off', 'no-session', 'skip:cooldown', 'gate:invited', 'gate:disconnected',
  /* Задание 0159: квитанция есть, но устарела — письмо ждёт новую. */
  'gate:stale-receipt',
]);

/**
 * Четыре состояния журнала (задание 0210): молчание перестаёт быть ответом.
 *
 * `scanned` — скан каталога с watermark (новых писем может и не быть, и тогда
 * это единственный след работы сторожа); `delivered` — письмо реально вручено;
 * `pending` — письмо осталось в ящике, точная причина в поле `branch`;
 * `error` — доставка завершилась ошибкой.
 *
 * Поле `state` пишется в каждую новую строку журнала рядом с `branch`, а старые
 * строки читаются той же функцией по ветке — журнал остаётся совместимым.
 */
export const JOURNAL_STATES = Object.freeze(['scanned', 'delivered', 'pending', 'error']);

/** Состояние строки журнала по её ветке: старые строки не переписываются. */
export function journalStateOf(branch) {
  const text = String(branch == null ? '' : branch).trim();
  if (text === 'scanned') return 'scanned';
  /*
   * 0341: повторная подача — доставка, а не ожидание. DELIVERED_BRANCHES не
   * расширяется осознанно (инвариант 3 задания): эскалация обязана быть
   * отличима от первого вручения, поэтому она названа отдельной веткой, а
   * состояние журнала остаётся delivered.
   */
  if (text === 'delivered:escalation' || DELIVERED_BRANCHES.has(text)) return 'delivered';
  if (text.startsWith('error:')) return 'error';
  return 'pending';
}

/**
 * Сводка журнала: сколько строк каждого состояния и когда был последний скан.
 *
 * `lastScanAt`/watermark отвечают на вопрос «сторож вообще сканировал?» даже
 * когда писем нет: ноль в `letters` при свежем `lastScanAt` — это «писем нет»,
 * а пустой `lastScanAt` — «скана не было». Две разные тишины.
 */
export function journalSummary(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const states = { scanned: 0, delivered: 0, pending: 0, error: 0 };
  const letters = new Set();
  let lastScanAt = '';
  let watermark = '';
  let scannedLetters = 0;
  for (const row of list) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    const state = String(row.state || journalStateOf(row.branch));
    if (!Object.hasOwn(states, state)) continue;
    states[state] += 1;
    if (state === 'scanned') {
      if (row.at) lastScanAt = String(row.at);
      if (row.watermark) watermark = String(row.watermark);
      const count = Number(row.scanned);
      if (Number.isFinite(count) && count >= 0) scannedLetters = Math.trunc(count);
    } else if (row.letter) {
      letters.add(String(row.letter));
    }
  }
  return { ...states, letters: letters.size, lastScanAt, watermark, scannedLetters, rows: list.length };
}

/** Ключ письма для сравнения: слэши одинаковы, регистр важен только на Windows. */
export function letterKey(value) {
  const text = String(value == null ? '' : value).trim().replace(/\\/gu, '/');
  if (!text) return '';
  return process.platform === 'win32' ? text.toLowerCase() : text;
}

/**
 * Одно ли это письмо: путь в памяти вручений полный, путь в журнале — от ящика.
 * Сравнение идёт по границе сегмента, а не по подстроке: `a/b.md` не равно `xb.md`.
 */
export function sameLetter(left, right) {
  const a = letterKey(left);
  const b = letterKey(right);
  if (!a || !b) return false;
  return a === b || a.endsWith('/' + b) || b.endsWith('/' + a);
}

/** Ждёт ли письмо вручения: известная ветка ожидания или честная ошибка доставки. */
export function isWaitingBranch(branch) {
  const text = String(branch || '').trim();
  return WAITING_BRANCHES.has(text) || text.startsWith('error:');
}

/** Строки журнала решений: одна JSON-строка — одно решение; порванная не прячет целые. */
export function readDecisionRows(file) {
  let text = '';
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return [];
  }
  const rows = [];
  for (const line of String(text).split(/\r?\n/u)) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line);
      if (row && typeof row === 'object' && !Array.isArray(row)) rows.push(row);
    } catch {
      /* порванная строка дописываемого журнала — не повод терять остальные */
    }
  }
  return rows;
}

/**
 * Состояние каждого письма по журналу решений: вручено или ждёт (и почему).
 *
 * Ключ — нормализованный путь письма. Ветки одного письма объединяются: журнал
 * только дописывается, и состоявшееся вручение сильнее более позднего ожидания.
 *
 * @returns {Map<string, { letter: string, delivered: boolean, waiting: string, branches: string[] }>}
 */
export function letterStates(rows) {
  const states = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object') continue;
    const letter = String(row.letter || '').trim();
    const branch = String(row.branch || '').trim();
    if (!letter || !branch) continue;
    const key = letterKey(letter);
    const state = states.get(key) || { letter, delivered: false, waiting: '', branches: [] };
    state.branches.push(branch);
    if (DELIVERED_BRANCHES.has(branch)) {
      state.delivered = true;
      state.waiting = '';
    } else if (!state.delivered && isWaitingBranch(branch)) {
      state.waiting = branch;
    }
    states.set(key, state);
  }
  return states;
}

/** Состояние письма по пути из памяти вручений: полный путь против относительного. */
export function stateOfLetter(states, file) {
  const direct = states.get(letterKey(file));
  if (direct) return direct;
  for (const state of states.values()) {
    if (sameLetter(state.letter, file)) return state;
  }
  return null;
}

/**
 * Причина ожидания человеческим языком: код ветки остаётся рядом, но
 * «ждёт вручения: skip:delivery-off» без перевода читается только автором кода.
 */
export function waitingReasonText(branch) {
  const code = String(branch || '').trim();
  if (code === 'skip:delivery-off') return 'доставка выключена';
  if (code === 'no-session') return 'живой сессии адресата не было';
  if (code === 'skip:cooldown') return 'ветка была в окне повтора';
  if (code === 'gate:invited') return 'папка не принята адресатом';
  if (code === 'gate:stale-receipt') return 'квитанция устарела — нужна новая квитанция от адресата';
  if (code === 'gate:disconnected') return 'адресат отключился от папки';
  if (code.startsWith('error:')) return 'доставка завершилась ошибкой';
  /* 0285: статус-реакция (answer/ack/…) долга чтения не создаёт и не будит. */
  if (code === 'skip:no-wake') return 'статус-реакция: письмо не создаёт долга чтения';
  if (code === 'no-delivery-decision') return 'решения о вручении нет, только отметка';
  if (code === 'no-decisions') return 'записей журнала по письму нет';
  return code || 'причина не записана';
}
