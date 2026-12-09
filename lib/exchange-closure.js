/**
 * Закрытие входящего ответом (0576): одно правило для сканера обмена
 * (lib/obligations.js) и режима --turn (tools/check-exchange.mjs).
 *
 * Входящее закрыто, если в том же ящике есть НАШ answer/ack (From == me), чей
 * Reply-To или Ref разрешается в это письмо. До 0576 правило было скопировано в
 * turn-режим, а сканер знал только отметку seen. Модуль только читает ящик:
 * окружение не читает, на диск не пишет, класс не объявляет.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseHeader } from './exchange.js';
import { CLOSING_STATUSES as VOCABULARY_CLOSING_STATUSES } from './exchange/vocabulary.js';

/** Статусы, которые закрывают входящее: тот же словарь, что 0130/0164/0432. */
export const CLOSING_STATUSES = VOCABULARY_CLOSING_STATUSES;

/** Ключ сравнения путей: платформа решает, важен ли регистр (как в obligations.js). */
function pathKey(value) {
  const resolved = path.resolve(String(value));
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

/** Элементы списка: ';' и ',', trim, пустые и повторы прочь, порядок сохранён. */
export function replyAddressElements(value) {
  const list = [];
  const seen = new Set();
  for (const part of String(value == null ? '' : value).split(/[;,]/u)) {
    const element = part.trim();
    if (!element || seen.has(element)) continue;
    seen.add(element);
    list.push(element);
  }
  return list;
}

/** Существующий файл по кандидату: «разрешено в файл» и «файла нет» — разные ответы. */
function candidateFile(candidate) {
  try {
    if (fs.statSync(candidate).isFile()) return path.resolve(candidate);
  } catch {
    /* кандидата нет — пробуется следующий */
  }
  return '';
}

/**
 * Адрес Reply-To/Ref -> существующий файл или пустая строка. Абсолютный путь — как
 * есть; голое имя без '/' и '\\' — только каталог САМОГО письма-ответа (иначе чужое
 * имя закрыло бы заявку); путь с разделителями — от корня ящика, затем от письма.
 */
export function resolveReplyAddress({ value, boxPath, letterPath } = {}) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  const dir = path.dirname(path.resolve(String(letterPath || boxPath || '.')));
  const candidates = [];
  if (path.isAbsolute(text)) {
    candidates.push(text);
  } else if (!text.includes('/') && !text.includes('\\')) {
    candidates.push(path.join(dir, text));
  } else {
    const fromBox = path.resolve(String(boxPath || '.'), text);
    candidates.push(fromBox);
    const fromLetter = path.resolve(dir, text);
    if (pathKey(fromLetter) !== pathKey(fromBox)) candidates.push(fromLetter);
  }
  for (const candidate of candidates) {
    const found = candidateFile(candidate);
    if (found) return found;
  }
  return '';
}

/** *.md письма каталога рекурсивно; глубина 4 — как у сканера обмена (scanExchange). */
function messageFiles(dir) {
  const found = [];
  const walk = (current, depth) => {
    let entries;
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (depth < 4) walk(full, depth + 1);
        continue;
      }
      if (entry.isFile() && /\.md$/iu.test(entry.name)) found.push(full);
    }
  };
  walk(dir, 0);
  return found.sort((left, right) => left.localeCompare(right));
}

/** Каталог писем ящика: <boxPath>/threads, если он есть; иначе сам ящик. */
function scanDirOf(boxPath) {
  const dir = path.resolve(String(boxPath || '.'));
  const threads = path.join(dir, 'threads');
  try {
    if (fs.statSync(threads).isDirectory()) return threads;
  } catch {
    /* threads нет — ящик плоский */
  }
  return dir;
}

/**
 * Закрытые письма ящика по нашим answer/ack: `closed` — ключи путей (pathKey)
 * разрешённых Reply-To/Ref, `answers` — сколько наших закрывающих писем назвали
 * хотя бы один существующий адрес. Битое письмо — пропуск: скан не падает.
 *
 * @returns {{ closed: Set<string>, answers: number }}
 */
export function answerClosureSet({ boxPath, me } = {}) {
  const dir = path.resolve(String(boxPath || '.'));
  const self = String(me == null ? '' : me).trim().toLowerCase();
  const closed = new Set();
  let answers = 0;
  if (!self) return { closed, answers };
  for (const file of messageFiles(scanDirOf(dir))) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    const parsed = parseHeader(text);
    if (!parsed) continue;
    if (String(parsed.from).trim().toLowerCase() !== self) continue;
    if (!CLOSING_STATUSES.includes(String(parsed.status).trim().toLowerCase())) continue;
    const letterPath = path.resolve(file);
    const addressed = [];
    const byReplyTo = resolveReplyAddress({ value: parsed.replyTo, boxPath: dir, letterPath });
    if (byReplyTo) addressed.push(byReplyTo);
    for (const element of replyAddressElements(parsed.ref)) {
      const byRef = resolveReplyAddress({ value: element, boxPath: dir, letterPath });
      if (byRef) addressed.push(byRef);
    }
    if (addressed.length === 0) continue;
    answers += 1;
    for (const value of addressed) closed.add(pathKey(value));
  }
  return { closed, answers };
}
