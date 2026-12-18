import crypto from 'node:crypto';
import { deliverToHandle } from './agent-message.js';
import { parseHeader } from './exchange.js';
import { normalizeSession } from './exchange-targets.js';

/**
 * sha256 of a letter's content in UTF-8 (задание 0099).
 *
 * Identity of a letter is its CONTENT, not its path: an audit that compared paths
 * called a delivered letter lost after the box was moved (reach-proxy --19 п.2).
 * The record `delivered` carries this hash, and a rescanned letter with the same
 * hash is reported as `rescan:delivered` instead of `stale:backlog`.
 */
export function letterSha256(text) {
  return crypto.createHash('sha256').update(String(text == null ? '' : text), 'utf8').digest('hex');
}
/**
 * 0262: вручение в живую сессию идёт общим модулем lib/agent-message.js.
 *
 * Инцидент: служба агентов падала с `Cannot read properties of undefined (reading
 * 'length')` на вызове с одной формой `{ text }` — письма не доходили, а в журнале
 * была строка без формы. Формы перебирать не нужно: хост принимает один объект
 * DSH-сообщения (id, role, content[], source), а способы — followup, send(next-turn)
 * и sendMessage.
 *
 * @returns {Promise<{ok: boolean, via: string, shape: string|null, errors: string[]}>}
 */
export async function sendViaHandle(handle, text, options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : 15000;
  const delivered = await deliverToHandle(handle, text, {
    wrap: (promise, what) => withTimeout(promise, timeoutMs, what),
    ...freshnessOf(options.activityAt, options.now, options.ttlMs),
  });
  /* shape сохранён для прежних читателей результата: это имя сработавшего способа. */
  return { ...delivered, shape: delivered.via || null };
}
export function withTimeout(promise, ms, what) {
  let timer = null;
  /*
   * The timer must NOT be unref'd: with only an unref'd timer left the process may end
   * instead of firing it, and the wait would never settle (found by the hang test).
   */
  const guard = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(what + ': нет ответа за ' + Math.round(ms / 1000) + ' с')), ms);
  });
  return Promise.race([Promise.resolve(promise).finally(() => { if (timer) clearTimeout(timer); }), guard]);
}
/**
 * 0453: доказательство живости для deliverToHandle.
 *
 * Общий модуль доставки (lib/agent-message.js) отказывает `agent-not-live`
 * простаивающей сессии (`running === false`), если не передан свежий mtime её
 * журнала: после 0446 «открыт» перестало значить «жив». Живость доказывает
 * активность журнала, а не флаг running, — но только когда она ИЗВЕСТНА.
 * Поэтому null/0/NaN не превращаются в «ноль миллисекунд»: пустой объект
 * значит «данных о живости нет», и отказ 0446 остаётся в полной силе.
 *
 * @param {number|null} activityAt mtime журнала сессии, мс.
 * @param {number} [now] часы тика (иначе часы модуля доставки).
 * @param {number} [ttlMs] срок свежести активности.
 * @returns {{activityAt?: number, now?: number, ttlMs?: number}}
 */
export function freshnessOf(activityAt, now, ttlMs) {
  const at = Number(activityAt);
  if (activityAt == null || !Number.isFinite(at) || at <= 0) return {};
  const options = { activityAt: at };
  const moment = Number(now);
  if (Number.isFinite(moment)) options.now = moment;
  const ttl = Number(ttlMs);
  if (Number.isFinite(ttl) && ttl > 0) options.ttlMs = ttl;
  return options;
}
/** Fields of a message this module needs; everything else stays in the file. */
function headerFields(text) {
  const header = {};
  for (const line of String(text || '').split(/\r?\n/u)) {
    if (!line.trim()) break;
    const match = /^([A-Za-z][A-Za-z-]*):\s*(.+?)\s*$/u.exec(line);
    if (match) header[match[1]] = match[2];
  }
  return header;
}
/**
 * One message of the box: header plus where it lies.
 *
 * @returns null when the file is not a message (README, schema, a torn write).
 */
export function parseMessage(text, file) {
  const parsed = parseHeader(text);
  if (!parsed) return null;
  const extra = headerFields(text);
  return {
    from: parsed.from,
    to: parsed.to,
    at: parsed.at,
    date: parsed.date,
    thread: parsed.thread,
    box: (extra.Box || extra.box || '').trim(),
    status: parsed.status,
    subject: (extra.Subject || '').trim(),
    /*
     * The ack chain lives in these two fields: what this letter answers (задание
     * 0164). `ref` keeps the historical "primary address" for the wake decision
     * (Ref first, then Reply-To), while `replyTo` keeps the field itself: closing
     * by an ack must try BOTH, because a receipt that names a contract in Ref and
     * a letter in Reply-To is otherwise closed by the wrong one — or by nothing.
     */
    ref: (extra.Ref || extra['Reply-To'] || '').trim(),
    replyTo: (extra['Reply-To'] || '').trim(),
    /*
     * Who wrote it, when the letter says so. The box has no other way to tell the
     * addressee from a stranger answering in its name (workflow, --46).
     */
    /*
     * One shape for the author identity (workflow --61 п.5): a bare uuid is the same
     * session as session-<uuid>, and both spellings appeared in the channel.
     */
    session: normalizeSession((extra.Session || '').trim()),
    file,
  };
}
