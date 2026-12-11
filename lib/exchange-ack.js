import fs from 'node:fs';
import path from 'node:path';
import { declaredExchangeBoxes } from './exchange-boxes.js';
import { messageFiles, readHeaderSlice } from './exchange-folders.js';
import { parseMessage } from './exchange-io.js';
import { normalizeSession } from './exchange-targets.js';
import { normalizePath } from './live.js';
import { noteRun, listRuns } from './runs.js';
import { resolveClosingPath } from './obligations.js';

/**
 * Чистый session-id обработчика агента (задание 0651).
 *
 * `scheduler.js` писал `String(handle.sessionId || handle.session || handle.id)`, и
 * объект в `handle.session` превращался в «[object Object]»: сверка ack не могла
 * совпасть ни с одним письмом. Здесь только строки: верхний sessionId, затем
 * id/sessionId объекта session, затем handle.id. Объекты и пустое не проходят.
 */
export function sessionIdOf(handle) {
  if (!handle || typeof handle !== 'object') return '';
  const usable = (value) => (typeof value === 'string'
    && value.trim() !== ''
    && value.trim() !== '[object Object]'
    ? value.trim()
    : '');
  const direct = usable(handle.sessionId);
  if (direct) return direct;
  const session = handle.session;
  if (typeof session === 'string') {
    const text = usable(session);
    if (text) return text;
  } else if (session && typeof session === 'object') {
    const nested = usable(session.id) || usable(session.sessionId);
    if (nested) return nested;
  }
  return usable(handle.id);
}

/**
 * Письмо написано адресатом прогона (задание 0651)?
 *
 * Адресат записи — узел (`wake.node`), а `wake.target` — session-id, в который
 * вручали. Письмо принимается по любому признаку: `From:` равен узлу или
 * `Session:` равен session-id (оба сравниваются в нормализованном виде). Старые
 * записи хранили в `target` метку адресата — этот вид совпадения сохранён.
 * «[object Object]» и пустые значения не совпадают ни с чем.
 */
function matchesAddressee(wake, message) {
  if (!wake || typeof wake !== 'object' || !message || typeof message !== 'object') return false;
  const target = typeof wake.target === 'string' ? wake.target.trim() : '';
  const targetKey = target && target !== '[object Object]' ? normalizeSession(target).toLowerCase() : '';
  const session = normalizeSession(typeof message.session === 'string' ? message.session : '').toLowerCase();
  if (targetKey && session && session === targetKey) return true;
  const from = typeof message.from === 'string' ? message.from.trim().toLowerCase() : '';
  if (!from) return false;
  const node = typeof wake.node === 'string' ? wake.node.trim().toLowerCase() : '';
  if (node && from === node) return true;
  /* Legacy: прежние записи хранили в target метку адресата, а не session-id. */
  return Boolean(targetKey) && from === targetKey;
}

/**
 * Fill the ack slot of the run that delivered the letter this ack refers to.
 *
 * The schema asks for "`ack`: the ack file or null"; without this the slot stayed null
 * even when the addressee had answered. A mismatch is not an error: an ack for a letter
 * delivered by another process is simply not ours to record.
 *
 * @returns the updated record, or null when nothing matched.
 */
export function markAck(roots, runtime, message, ackRelative) {
  /*
   * Задание 0164: квитанция закрывает запись по ЛЮБОМУ из двух полей — Ref или
   * Reply-To. Прежде бралось первое непустое, и письмо с Ref на контракт (таково
   * штатное поле квитанции приёма) теряло настоящий адрес в Reply-To.
   */
  const wantedList = [];
  for (const value of [message && message.ref, message && message.replyTo]) {
    const text = String(value == null ? '' : value).trim();
    if (!text) continue;
    const normalized = text.split('\\').join('/').replace(/^\.\//u, '');
    if (normalized && !wantedList.includes(normalized)) wantedList.push(normalized);
  }
  if (wantedList.length === 0) return null;
  for (const root of Array.isArray(roots) ? roots : []) {
    let rows = [];
    try {
      rows = listRuns(runtime, root);
    } catch {
      continue;
    }
    for (const row of rows) {
      if (!row || !row.delivered) continue;
      const delivered = String(row.delivered).split('\\').join('/').replace(/^\.\//u, '');
      if (!wantedList.includes(delivered)) continue;
      if (row.ack) return row;
      /*
       * Who answered, and whether that is the addressee of the delivery: the
       * session it was woken for (`Session:` = session-id) or the node itself
       * (`From:` = wake.node, задание 0651).
       * Until this existed the slot said "answered" for a file written by anyone
       * replying to the letter: the delivery of --24 was acked 63 seconds after the
       * spawn by a different wake session of the same side (workflow, --46). The box
       * names the author only when the letter carries a `Session:` header, so an absent
       * `ackBy` means "unknown", not "the addressee".
       */
      const bySession = typeof message.session === 'string' ? message.session.trim() : '';
      const addressee = matchesAddressee(row.wake, message);
      const from = typeof message.from === 'string' ? message.from.trim() : '';
      const updated = {
        ...row,
        ack: ackRelative,
        ackAt: new Date().toISOString(),
        ...(bySession ? { ackBy: bySession } : {}),
        ...(bySession || from ? { ackByAddressee: addressee } : {}),
      };
      try {
        noteRun(runtime, updated);
      } catch {
        return null;
      }
      return updated;
    }
  }
  return null;
}

/**
 * Окно сверки ack (задание 0132): ответ пишут и после закрытия прогона.
 *
 * 30 минут — это ручная запись квитанции сразу после прогона, а не вчерашняя
 * переписка: письмо за окном не доказывает, что закрыта ИМЕННО эта заявка.
 */
export const ACK_RECONCILE_WINDOW_MS = 30 * 60 * 1000;

/** Относительный путь письма от папки обмена — в том же виде, что пишет markAck. */
function letterRelativePath(boxDir, file) {
  return path.relative(boxDir, file).split(path.sep).join('/');
}

/**
 * Файлы писем одного ящика (задание 0132).
 *
 * messageFiles читает threads/ и только его, если папка есть; квитанцию workflow
 * кладёт в КОРЕНЬ ящика (урок 0131), поэтому корень проверяется отдельно. Ящик
 * без threads/ по-прежнему читается целиком.
 */
function boxLetterFiles(boxDir) {
  const files = [];
  for (const item of messageFiles([boxDir])) {
    if (item && item.file) files.push(item.file);
  }
  try {
    for (const entry of fs.readdirSync(boxDir, { withFileTypes: true })) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      if (!/\.md$/iu.test(entry.name)) continue;
      files.push(path.join(boxDir, entry.name));
    }
  } catch {
    /* корень ящика не читается — threads/ уже собран */
  }
  return [...new Set(files)];
}

/** Ключи сравнения для delivered записи прогона: от папки обмена и от корня проекта. */
function deliveredKeys(row, boxDir, root) {
  const value = String(row && row.delivered ? row.delivered : '').trim();
  if (!value) return [];
  if (path.isAbsolute(value)) return [normalizePath(value)];
  return [normalizePath(path.resolve(boxDir, value)), normalizePath(path.resolve(root, value))];
}

/**
 * Сверить ack записи прогона с фактическим файлом-ответом (задание 0132).
 *
 * Заказчик (coordinator --01 п.1): ack заполнялся только ответом из того же прогона,
 * а письма, написанные вручную, запись не видела — 15 из 152. Сверка при закрытии
 * прогона отвечает на вопрос «заявка закрыта файлом?» без догадок:
 *
 *   1. рассматриваются записи listRuns с `delivered` и БЕЗ `ack` — уже
 *      проставленный markAck ack не перезаписывается и не обнуляется;
 *   2. письмо ищется в объявленных ящиках: From равен адресату-узлу (wake.node)
 *      или Session письма равен записанному session-id (wake.target, задание 0651);
 *      дата — от since до (finishedAt || now) + окно;
 *   3. Ref И Reply-To письма разрешаются в delivered общим resolveClosingPath
 *      (абсолют; от папки обмена; голое имя в папке письма); достаточно любого
 *      поля (задание 0164) — статус письма не важен: answer, ack и report
 *      одинаково доказывают, что заявка закрыта;
 *   4. найдено — ack: путь от папки обмена, ackSource: 'file'; не найдено и окно
 *      истекло — ack остаётся null, ставится ackCheckedAt (ложный ack запрещён);
 *      не найдено, но окно открыто — запись не трогается, сверка повторится.
 *
 * @returns `{ checked, acked, rows }`: сколько записей сверено, сколько закрыто
 *   файлом и сами записи после сверки.
 */
export function reconcileRunAck(options = {}) {
  const runtime = options.runtime;
  const root = options.root;
  const report = { checked: 0, acked: 0, rows: [] };
  if (!runtime || !root) return report;
  const nowValue = options.now instanceof Date
    ? options.now.getTime()
    : (Number.isFinite(options.now) ? Number(options.now) : Date.now());
  const requestedWindow = Number(options.windowMs);
  const windowMs = Number.isFinite(requestedWindow) && requestedWindow >= 0
    ? requestedWindow
    : ACK_RECONCILE_WINDOW_MS;
  let rows = [];
  try {
    rows = listRuns(runtime, root);
  } catch {
    return report;
  }
  /* Только то, что обещал инвариант: доставлено и ещё не подтверждено. */
  const pending = rows.filter((row) => row && row.delivered && !row.ack);
  if (pending.length === 0) return report;
  let allowed;
  try {
    allowed = typeof runtime.allowedRoots === 'function' ? runtime.allowedRoots() : [root];
  } catch {
    allowed = [root];
  }
  const scope = Array.isArray(allowed) && allowed.length > 0 ? allowed : [root];
  let boxes = [];
  try {
    const declared = declaredExchangeBoxes(runtime, scope);
    boxes = Array.isArray(declared && declared.dirs) ? declared.dirs : [];
  } catch {
    boxes = [];
  }
  const letters = [];
  for (const boxDir of boxes) {
    let stat = null;
    try {
      stat = fs.statSync(boxDir);
    } catch {
      stat = null;
    }
    if (!stat || !stat.isDirectory()) continue;
    for (const file of boxLetterFiles(boxDir)) letters.push({ file, boxDir });
  }
  for (const row of pending) {
    report.checked += 1;
    const wake = row.wake && typeof row.wake === 'object' ? row.wake : {};
    const target = typeof wake.target === 'string' ? wake.target.trim() : '';
    const node = typeof wake.node === 'string' ? wake.node.trim() : '';
    const since = Number(row.since);
    const finishedAt = Number(row.finishedAt);
    const start = Number.isFinite(since) ? since : 0;
    const end = (Number.isFinite(finishedAt) ? finishedAt : nowValue) + windowMs;
    let found = null;
    if (target || node) {
      for (const letter of letters) {
        const text = readHeaderSlice(letter.file);
        if (text === null) continue;
        const message = parseMessage(text, letter.file);
        if (!message) continue;
        /*
         * Задание 0651: адресат — узел или сессия, а не «From равен target».
         * Письмо принимается, если From совпал с wake.node или Session письма
         * совпал с wake.target; прежнее совпадение From с меткой target сохранено
         * для старых записей.
         */
        if (!matchesAddressee(wake, message)) continue;
        /*
         * Окно — по Date письма, а не по mtime: ручная правка файла не должна
         * превращать вчерашнюю переписку в доказательство сегодняшнего прогона.
         */
        if (!Number.isFinite(message.at) || message.at < start || message.at > end) continue;
        const delivered = deliveredKeys(row, letter.boxDir, root);
        if (delivered.length === 0) continue;
        /*
         * Задание 0164: письмо закрывает прогон, если ЕГО Ref ИЛИ ЕГО Reply-To
         * разрешается в delivered. Проверяются оба поля, а не первое непустое:
         * квитанция с Ref на контракт и Reply-To на письмо иначе доказывала бы
         * только контракт.
         */
        let closing = null;
        for (const value of [message.ref, message.replyTo]) {
          const byField = resolveClosingPath(value, {
            boxPath: letter.boxDir,
            letterPath: letter.file,
            root,
          });
          if (byField && delivered.includes(normalizePath(byField))) {
            closing = byField;
            break;
          }
        }
        if (!closing) continue;
        found = { file: letter.file, boxDir: letter.boxDir, session: message.session };
        break;
      }
    }
    if (found) {
      const bySession = typeof found.session === 'string' ? found.session.trim() : '';
      const updated = {
        ...row,
        ack: letterRelativePath(found.boxDir, found.file),
        ackAt: new Date(nowValue).toISOString(),
        ackSource: 'file',
        ...(bySession ? { ackBy: bySession } : {}),
        /* Письмо найдено по адресату (узел или сессия) — значит, оно от него. */
        ackByAddressee: true,
        /*
         * Сверка — это новая запись, и она обязана быть свежее файла: merge в
         * хранилище иначе оставит версию без ack (она «не старше») и перенесёт
         * только ack, потеряв ackSource/ackCheckedAt.
         */
        updatedAt: nowValue,
      };
      try {
        noteRun(runtime, updated);
      } catch {
        report.rows.push(row);
        continue;
      }
      report.acked += 1;
      report.rows.push(updated);
      continue;
    }
    /*
     * Окно ещё открыто — ответ может появиться: запись не трогается, иначе
     * ackCheckedAt соврал бы «проверено, ответа нет» о незакрытом окне.
     */
    if (nowValue <= end) {
      report.rows.push(row);
      continue;
    }
    const checked = {
      ...row,
      ack: null,
      ackCheckedAt: new Date(nowValue).toISOString(),
      updatedAt: nowValue,
    };
    try {
      noteRun(runtime, checked);
    } catch {
      report.rows.push(row);
      continue;
    }
    report.rows.push(checked);
  }
  return report;
}
