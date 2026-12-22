import fs from 'node:fs';
import path from 'node:path';
import {
  decisionsPath, letterStates, readDecisionRows, stateOfLetter,
} from './exchange-journal.js';
import { normalizeWakeStatus } from './exchange-wake.js';

/** Память вручений как объект: Map сторожа, уже прочитанный JSON или файл. */
function seenRowsOf(value, file) {
  if (value instanceof Map) {
    const rows = {};
    for (const [key, stamp] of value) rows[key] = stamp;
    return rows;
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) return { ...value };
  if (!file) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/** Переписать память вручений атомарно: снятая отметка не оставит половину файла. */
function writeSeenObject(rows, file) {
  const temporary = file + '.' + String(process.pid) + '.tmp';
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(temporary, JSON.stringify(rows, null, 1) + '\n', 'utf8');
    fs.renameSync(temporary, file);
    return true;
  } catch {
    try {
      fs.rmSync(temporary, { force: true });
    } catch {
      /* память вручений — удобство, а не контракт */
    }
    return false;
  }
}

/**
 * Снять исторические ложные отметки seen (задание 0153, D3).
 *
 * Ложная отметка — это seen без вручения: письмо пометили прочитанным в ветке
 * box-only (доставка выключена или живой сессии нет), и оно исчезло из
 * непрочитанных, хотя агенту его не вручали. Функция находит такие отметки и,
 * если `dryRun` не true, снимает их в файле памяти вручений.
 *
 *   recoverFalseSeen({ seen, decisions, dryRun })
 *   recoverFalseSeen({ seenPath, decisionsPath, dryRun })
 *
 * @returns {{ falseSeen: string[], kept: string[], applied: boolean,
 *   reasons: Record<string, string>, dryRun: boolean }}
 *   `falseSeen` — снимаемые (или снятые) пути; `kept` — у кого вручение есть;
 *   `applied` — файл действительно переписан (только при dryRun=false и непустом
 *   falseSeen); `reasons` — причина, по которой письмо ждало вручения.
 */
export function recoverFalseSeen(options = {}) {
  const settings = options && typeof options === 'object' ? options : {};
  /* По умолчанию — только чтение: запись требует явного dryRun=false. */
  const dryRun = settings.dryRun !== false;
  const seenFile = typeof settings.seenPath === 'string' && settings.seenPath.trim()
    ? settings.seenPath.trim()
    : '';
  const journalFile = typeof settings.decisionsPath === 'string' && settings.decisionsPath.trim()
    ? settings.decisionsPath.trim()
    : (settings.runtime ? decisionsPath(settings.runtime) : '');
  const rows = seenRowsOf(settings.seen, seenFile);
  const decisions = Array.isArray(settings.decisions)
    ? settings.decisions
    : readDecisionRows(journalFile);
  const states = letterStates(decisions);
  const falseSeen = [];
  const kept = [];
  const reasons = {};
  for (const file of Object.keys(rows)) {
    /*
     * Задание 0280: в памяти вручений лежат ЧИСЛОВЫЕ отметки (mtime). Строковое
     * значение — хеш «прочитал» из памяти прочтения, и снимать его как ложное
     * вручение нельзя: это разные записи о разных событиях. Такие ключи не
     * попадают ни в falseSeen, ни в kept — команда их не трогает.
     */
    const stamp = Number(rows[file]);
    if (!Number.isFinite(stamp)) continue;
    const state = stateOfLetter(states, file);
    if (state && state.delivered) {
      kept.push(file);
      continue;
    }
    falseSeen.push(file);
    reasons[file] = state ? (state.waiting || 'no-delivery-decision') : 'no-decisions';
  }
  falseSeen.sort();
  kept.sort();
  let applied = false;
  if (!dryRun && seenFile && falseSeen.length > 0) {
    const drop = new Set(falseSeen);
    const next = {};
    for (const [file, stamp] of Object.entries(rows)) {
      if (drop.has(file)) continue;
      next[file] = stamp;
    }
    applied = writeSeenObject(next, seenFile);
  }
  return { falseSeen, kept, applied, reasons, dryRun };
}




/**
 * Дайджест пробуждения: все письма тика — ОДНО сообщение (задание 0111).
 *
 * Батч вместо письма на письмо: после простоя в ящике копятся письма, и пять
 * отдельных пробуждений — шум, а не внимание (урок --65). В каждой строке путь, от,
 * тема и статус. 0314: answer назван ответом для ОБРАБОТКИ; обязанность отвечать
 * снимается — отвечать нужно только если в письме есть вопрос.
 */
export function buildWakeDigest(letters) {
  const list = (Array.isArray(letters) ? letters : []).filter((letter) => letter && typeof letter === 'object');
  const lines = ['Новые сообщения в обмене: ' + list.length];
  let answers = 0;
  let escalations = 0;
  for (const letter of list) {
    const relative = String(letter.path == null ? (letter.file == null ? '' : letter.file) : letter.path)
      .split('\\').join('/');
    const status = normalizeWakeStatus(letter.status);
    const from = String(letter.from == null ? '' : letter.from).trim();
    const subject = String(letter.subject == null ? '' : letter.subject).trim();
    if (status === 'answer') answers += 1;
    /*
     * 0341: повторная подача названа по-русски прямо в строке письма — адресат
     * видит, что это уже вручалось и не было обработано, а не «новое письмо».
     */
    const escalation = letter.escalation && typeof letter.escalation === 'object' ? letter.escalation : null;
    const attempt = escalation ? Number(escalation.attempt) : 0;
    const limit = escalation ? Number(escalation.max) : 0;
    const repeat = Number.isFinite(attempt) && attempt > 0;
    if (repeat) escalations += 1;
    lines.push('- ' + relative + ' — From: ' + from
      + (status ? ', статус ' + status : '')
      + (status === 'answer' ? ', ответ для обработки' : '')
      + (repeat ? ', повторная подача ' + attempt + ' из '
        + (Number.isFinite(limit) && limit > 0 ? limit : '?')
        + ' — письмо уже вручалось и не было обработано' : '')
      + (subject ? ' — ' + subject : ''));
  }
  /* Абсолютный путь — факт вручения: относительный от корня ящика читателю не адрес. */
  for (const letter of list) {
    if (!letter.file) continue;
    lines.push('Файл: ' + String(letter.file).split('\\').join('/'));
  }
  lines.push('Откройте перечисленные файлы: тело письма в ящике, шапка — в строке выше.');
  if (answers > 0) {
    lines.push('ответы для обработки: прочитайте и учтите их; отвечать нужно только если в письме есть вопрос');
  }
  if (escalations > 0) {
    lines.push('повторная подача: письмо вручалось раньше и осталось необработанным — обработайте его;'
      + ' отметка «разобрал» закрывает письмо');
  }
  lines.push('В каждом ответе указывайте Session: <id своей сессии> — сторону определяют по нему, а не по From.');
  return lines.join('\n');
}

/** Лимит пробуждений одной ветки: одно в минуту (0283; было 15 минут — 0111). */
export const WAKE_BRANCH_COOLDOWN_MS = 60 * 1000;
/** Лимит пробуждений одного ящика: одно пробуждение в окне (0283/0284; было 5/час — 0111). */
export const WAKE_BOX_LIMIT = 1;
/** Окно лимита ящика: две минуты (0283; был час — 0111). */
export const WAKE_BOX_WINDOW_MS = 2 * 60 * 1000;

/**
 * Лимиты пробуждений в памяти процесса (0111, пересмотрено 0283, уточнено 0284).
 *
 * Диск не нужен: лимит защищает от шторма в текущем процессе, а перезапуск — уже
 * другое состояние, и запись лимитов на диск сделала бы старый шторм вечным.
 * Ключ ветки — ящик + ветка письма (Thread), ключ ящика — сам ящик.
 *
 * Два разных вопроса, и раньше они были смешаны:
 *   fits(box, branch, now) — «можно ли будить ПРЯМО СЕЙЧАС»; ничего не пишет.
 *     Сторож спрашивает так до вручения: вручение само отметит пробуждение
 *     через mark(), и недоставленное письмо не имеет права съесть окно.
 *   mark(box, branch, now) — «пробуждение состоялось»: ветка обновляет своё окно,
 *     ящик запоминает ВРЕМЯ пробуждения.
 *   allow(...) — fits + mark для одного вызова (прежний контракт 0111/0215,
 *     которым пользуются внешние проверки и старые вызовы).
 *
 * Ящик считается СТРОГО по времени, а не по «поводам» (0284). Прежняя версия
 * запоминала разные ветки-поводы и разрешала второй подъём той же ветки через
 * 60 с, хотя ящик только что будили, — это расходилось с правилом заказчика
 * «ящик раз в две минуты». Теперь mark() закрывает ящик ровно на boxMs,
 * независимо от ветки: с лимитом 1 (WAKE_BOX_LIMIT) любое следующее пробуждение
 * ящика возможно только через 120 с. Ветка остаётся внутренним окном 60 с и
 * проверяется первой, поэтому её отказ называется limit=branch, а отказ ящика —
 * limit=box.
 *
 * boxLimit оставлен настраиваемым (стенды сужают окна и потолок): это потолок
 * числа пробуждений в окне, и при значении 1 он и есть строгое правило выше.
 */
export function createWakeThrottle(options = {}) {
  const branchMs = Number.isFinite(options.branchMs) && options.branchMs > 0
    ? options.branchMs
    : WAKE_BRANCH_COOLDOWN_MS;
  const boxMs = Number.isFinite(options.boxWindowMs) && options.boxWindowMs > 0
    ? options.boxWindowMs
    : WAKE_BOX_WINDOW_MS;
  const boxLimit = Number.isFinite(options.boxLimit) && options.boxLimit > 0
    ? Math.floor(options.boxLimit)
    : WAKE_BOX_LIMIT;
  const defaultNow = typeof options.now === 'function' ? options.now : () => Date.now();
  const branches = new Map();
  const boxes = new Map();
  const keyOf = (value) => String(value == null ? '' : value).trim().toLowerCase().split('\\').join('/');
  const clock = (now) => (Number.isFinite(now) ? Number(now) : Number(defaultNow()));
  const branchKey = (box, branch) => keyOf(box) + '\u0000' + keyOf(branch);

  /** Времена пробуждений ящика в окне: старое забывается, порядок — по возрастанию. */
  function pruneBox(boxKey, at) {
    const stamps = boxes.get(boxKey);
    if (!stamps) return [];
    while (stamps.length > 0 && !(at - stamps[0] < boxMs)) stamps.shift();
    return stamps;
  }

  /** Можно ли будить эту ветку в этом ящике; причина отказа названа, а не скрыта. */
  function fits(box, branch, now, settings = {}) {
    const at = clock(now);
    const key = branchKey(box, branch);
    const last = branches.get(key);
    /*
     * 0215: обход окна ВЕТКИ остаётся доступным ключом skipBranch — им пользуются
     * прежние вызовы и проверка 0215. Сторож 0283/0284 его больше не передаёт:
     * лимиты применяются ко всем письмам единообразно.
     */
    if (settings.skipBranch !== true && Number.isFinite(last) && at - last < branchMs) {
      return { allowed: false, cause: 'skip:cooldown', limit: 'branch', waitMs: branchMs - (at - last) };
    }
    const boxKey = keyOf(box);
    const stamps = pruneBox(boxKey, at);
    /*
     * 0284: ящик считается по временам пробуждений. Лимит 1 — строгий ящик:
     * после mark() следующий подъём не раньше чем через boxMs, любая ветка.
     * Больший лимит — потолок числа подъёмов в окне (стенды), и ждать нужно до
     * истечения самого старого из них.
     */
    if (stamps.length >= boxLimit) {
      const oldest = stamps[stamps.length - boxLimit];
      return { allowed: false, cause: 'skip:cooldown', limit: 'box', waitMs: Math.max(0, boxMs - (at - oldest)) };
    }
    return { allowed: true, cause: '', limit: '', waitMs: 0 };
  }

  /** Запомнить состоявшееся пробуждение: только оно считается лимитом. */
  function mark(box, branch, now) {
    const at = clock(now);
    branches.set(branchKey(box, branch), at);
    const boxKey = keyOf(box);
    const stamps = pruneBox(boxKey, at);
    /* Пачка писем одного тика — ОДНО пробуждение: mark с тем же временем не плодит запись. */
    if (stamps[stamps.length - 1] !== at) stamps.push(at);
    boxes.set(boxKey, stamps);
    return at;
  }

  /** Проверить И учесть попытку одним вызовом (прежний контракт allow). */
  function allow(box, branch, now, settings = {}) {
    const verdict = fits(box, branch, now, settings);
    if (verdict.allowed) mark(box, branch, now);
    return verdict;
  }

  return {
    allow,
    fits,
    mark,
    get branchMs() { return branchMs; },
    get boxLimit() { return boxLimit; },
    get boxWindowMs() { return boxMs; },
    reset() { branches.clear(); boxes.clear(); },
  };
}
