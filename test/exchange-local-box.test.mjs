#!/usr/bin/env node
/**
 * Локальный ящик обмена (задание 0440): Message-ID, атомарная запись, чтение,
 * курсор и отметки применения — на временных каталогах.
 *
 * Набор доказывает:
 *   1) boxPaths даёт ящик ВНУТРИ корня: coordination/outbox, inbox, state;
 *   2) Message-ID имеет вид <ISO-UTC>-<8 hex>@<workspace> и уникален при
 *      одинаковом at (сто вызовов с одним временем — сто разных id);
 *   3) письмо пишется атомарно: в outbox нет «.tmp», шапка несёт Message-ID и
 *      прежние поля, имя файла безопасно для Windows;
 *   4) подменённый сбой rename (цель — каталог) даёт write-failed, временный
 *      файл убран, полуписьма не осталось;
 *   5) listLetters сортирует по Date убыванием, уважает limit, битую шапку
 *      относит в skipped с причиной;
 *   6) курсор переживает перезапуск: свежий экземпляр модуля читает то же
 *      значение из state/cursor.json;
 *   7) markApplied идемпотентен: повтор не меняет байтов state/applied.json;
 *   8) путь с «..» и абсолютный путь отвергаются кодом box-error — и при
 *      записи, и при чтении, — а рядом с корнем ничего не появляется;
 *   9) отказы называют код и fix: bad-message, read-failed, box-error.
 *
 * Временные каталоги удаляются в конце: живой репозиторий и ~/.dsh не трогаются.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  boxPaths, isApplied, listLetters, makeMessageId,
  markApplied, readCursor, writeCursor, writeLetter,
} from '../lib/exchange/local-box.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const MODULE_FILE = path.join(here, '..', 'lib', 'exchange', 'local-box.js');

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
    console.error('FAIL ' + name + ': ' + (error && error.message ? error.message : error));
  }
}

/** Созданные корни: в конце набора временные каталоги убираются. */
const created = [];
/** Новый временный корень воркспейса. */
function newRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0440-'));
  created.push(root);
  return root;
}
/** Имена в каталоге или пустой список, когда каталога нет. */
function names(dir) {
  try { return fs.readdirSync(dir); } catch { return []; }
}
/** Временных файлов после операции быть не должно. */
function noTemp(dir) {
  const leftovers = names(dir).filter((name) => name.includes('.tmp'));
  assert.deepEqual(leftovers, [], 'временные файлы убраны из ' + dir + ': ' + leftovers.join(', '));
}
/** Письмо по умолчанию: полная шапка, тело без разбора. */
function letter(extra = {}) {
  return { from: 'critic', to: 'coordinator', date: '2026-11-30T09:00:00Z', body: 'текст письма', ...extra };
}
/** Свежий экземпляр модуля: перезапуск процесса без повторного import-кэша. */
function freshModule() {
  return import(pathToFileURL(MODULE_FILE).href + '?restart=' + Date.now() + '-' + Math.random().toString(16).slice(2));
}

/* ------------------------------------------------------------ пути ящика --- */

await test('boxPaths: ящик внутри корня — coordination с outbox, inbox и state', async () => {
  const root = newRoot();
  const paths = boxPaths(root);
  assert.equal(paths.dir, path.join(root, 'coordination'));
  assert.equal(paths.outbox, path.join(root, 'coordination', 'outbox'));
  assert.equal(paths.inbox, path.join(root, 'coordination', 'inbox'));
  assert.equal(paths.state, path.join(root, 'coordination', 'state'));
  for (const key of ['outbox', 'inbox', 'state']) {
    assert.ok(paths[key].startsWith(paths.dir + path.sep), key + ' лежит внутри ящика');
  }
  assert.equal(boxPaths(''), null, 'без корня путей нет');
});

/* ----------------------------------------------------------- Message-ID --- */

await test('Message-ID: вид <ISO-UTC>-<8 hex>@<workspace> и уникальность при одинаковом at', async () => {
  const at = '2026-11-30T09:00:00Z';
  const ids = new Set();
  for (let index = 0; index < 100; index += 1) {
    const id = makeMessageId({ workspace: 'critic', at });
    assert.match(id, /^2026-11-30T09:00:00Z-[0-9a-f]{8}@critic$/u, 'вид Message-ID: ' + id);
    ids.add(id);
  }
  assert.equal(ids.size, 100, 'при одинаковом at каждый id свой');
  const other = makeMessageId({ workspace: 'critic', at: '2026-11-30T09:00:01Z' });
  assert.notEqual(other, makeMessageId({ workspace: 'critic', at }), 'другое время — другой id');
});

/* ---------------------------------------------------------- атомарность --- */

await test('письмо пишется атомарно: .tmp не остаётся, шапка полная, имя безопасно', async () => {
  const root = newRoot();
  const id = '2026-11-30T09:00:00Z-0a1b2c3d@critic';
  const written = writeLetter({
    root,
    message: letter({
      messageId: id, thread: 'обмен', status: 'request', replyTo: 'inbox/исходное.md', ref: 'inbox/исходное.md',
    }),
  });
  assert.equal(written.ok, true, JSON.stringify(written));
  assert.equal(written.messageId, id);
  assert.equal(written.name, id.replace(/:/gu, '-') + '.md', 'имя файла — id без запрещённых символов');
  const outbox = path.join(root, 'coordination', 'outbox');
  const safeName = id.replace(/:/gu, '-') + '.md';
  assert.equal(path.dirname(written.path), outbox, 'письмо в outbox');
  assert.deepEqual(names(outbox).filter((name) => name.endsWith('.md')), [safeName]);
  noTemp(outbox);
  const source = fs.readFileSync(written.path, 'utf8');
  assert.ok(source.startsWith('Message-ID: <' + id + '>\n'), 'первое поле шапки — Message-ID в угловых скобках');
  for (const field of ['From: critic', 'To: coordinator', 'Date: 2026-11-30T09:00:00Z',
    'Thread: обмен', 'Status: request', 'Reply-To: inbox/исходное.md', 'Ref: inbox/исходное.md']) {
    assert.ok(source.includes(field + '\n'), 'поле шапки на месте: ' + field);
  }
  assert.ok(source.includes('текст письма'), 'тело записано');
  const listed = listLetters({ root, dir: 'outbox' });
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.equal(listed.letters.length, 1);
  assert.deepEqual(
    {
      messageId: listed.letters[0].messageId, from: listed.letters[0].from, to: listed.letters[0].to,
      date: listed.letters[0].date, thread: listed.letters[0].thread, status: listed.letters[0].status,
      replyTo: listed.letters[0].replyTo, ref: listed.letters[0].ref,
    },
    { messageId: id, from: 'critic', to: 'coordinator', date: '2026-11-30T09:00:00Z',
      thread: 'обмен', status: 'request', replyTo: 'inbox/исходное.md', ref: 'inbox/исходное.md' },
    'шапка разобрана обратно',
  );
  assert.equal(Object.prototype.hasOwnProperty.call(listed.letters[0], 'body'), false, 'тела в letters нет');
  assert.doesNotMatch(written.name, /[:*?"<>|]/u, 'в имени файла нет запрещённых Windows символов');
});

await test('перевод строки в поле шапки не подделывает соседнее поле', async () => {
  const root = newRoot();
  const written = writeLetter({ root, message: letter({ messageId: 'inject-1@ws', thread: 'обмен\nBcc: чужой', status: 'report\nX-Fake: да' }) });
  assert.equal(written.ok, true, JSON.stringify(written));
  const source = fs.readFileSync(written.path, 'utf8');
  assert.equal(/\n(Bcc|X-Fake):/u.test(source), false, 'новых полей шапки не появилось');
  const parsed = listLetters({ root, dir: 'outbox' }).letters.find((row) => row.messageId === 'inject-1@ws');
  assert.equal(parsed.thread, 'обмен Bcc: чужой', 'значение осталось в своём поле одной строкой');
  assert.equal(parsed.status, 'report X-Fake: да');
});

await test('сбой rename: write-failed, временный файл убран, цель не тронута', async () => {
  const root = newRoot();
  const id = 'fixed-id-0001@ws';
  const outbox = path.join(root, 'coordination', 'outbox');
  /* Цель rename — каталог: rename файла поверх каталога падает и в Windows, и в POSIX. */
  fs.mkdirSync(path.join(outbox, id + '.md'), { recursive: true });
  const refused = writeLetter({ root, message: letter({ messageId: id }) });
  assert.equal(refused.ok, false, 'сбой rename — не успех');
  assert.equal(refused.code, 'write-failed');
  assert.ok(refused.fix && refused.fix.length > 0, 'у отказа есть fix');
  assert.deepEqual(
    names(outbox).filter((name) => name.endsWith('.md')),
    [id + '.md'],
    'новых писем-файлов не появилось',
  );
  assert.equal(fs.statSync(path.join(outbox, id + '.md')).isDirectory(), true, 'цель осталась каталогом');
  noTemp(outbox);
});

/* --------------------------------------------------------------- чтение --- */

await test('listLetters: порядок по Date убыванием, limit и skipped с причиной', async () => {
  const root = newRoot();
  for (const [hour, subject] of [['09', 'первое'], ['11', 'третье'], ['10', 'второе']]) {
    const written = writeLetter({
      root, dir: 'inbox',
      message: letter({ date: '2026-11-30T' + hour + ':00:00Z', body: subject }),
    });
    assert.equal(written.ok, true, JSON.stringify(written));
  }
  const inbox = path.join(root, 'coordination', 'inbox');
  fs.writeFileSync(path.join(inbox, 'broken-no-id.md'), 'From: critic\nTo: coordinator\nDate: 2026-11-30T09:00:00Z\n\nтело\n');
  fs.writeFileSync(path.join(inbox, 'broken-date.md'), 'Message-ID: <x@ws>\nFrom: critic\nTo: coordinator\nDate: не дата\n\nтело\n');
  fs.writeFileSync(path.join(inbox, 'notes.txt'), 'не письмо и не читается как письмо\n');
  const listed = listLetters({ root });
  assert.equal(listed.ok, true, JSON.stringify(listed));
  assert.equal(listed.total, 3, 'txt в letters не считается');
  assert.deepEqual(listed.letters.map((row) => row.date),
    ['2026-11-30T11:00:00Z', '2026-11-30T10:00:00Z', '2026-11-30T09:00:00Z'], 'новые сверху');
  assert.equal(listed.skipped.length, 2, 'две битые шапки — skipped, а не letters');
  const reasons = listed.skipped.map((row) => row.name + ': ' + row.reason).join(' | ');
  assert.match(reasons, /broken-no-id\.md: .*Message-ID/u, 'причина названа: нет Message-ID');
  assert.match(reasons, /broken-date\.md: .*Date/u, 'причина названа: Date не разбирается');
  assert.equal(listLetters({ root, limit: 2 }).letters.length, 2, 'limit уважается');
  assert.equal(listLetters({ root, limit: 0 }).letters.length, 0, 'явный 0 — ноль');
  for (const row of listed.letters) {
    assert.ok(row.path.startsWith(inbox + path.sep), 'путь письма внутри ящика: ' + row.path);
  }
});

await test('пустой ящик — пустой список, а не ошибка', async () => {
  const root = newRoot();
  const empty = listLetters({ root });
  assert.equal(empty.ok, true, JSON.stringify(empty));
  assert.deepEqual(empty.letters, []);
  assert.deepEqual(empty.skipped, []);
  const missingRoot = listLetters({});
  assert.equal(missingRoot.ok, false);
  assert.equal(missingRoot.code, 'box-error', 'корень не назван — box-error');
});

/* --------------------------------------------------------------- курсор --- */

await test('курсор переживает перезапуск: свежий модуль читает то же значение', async () => {
  const root = newRoot();
  const written = writeCursor({ root, messageId: 'cursor-1@ws', now: '2026-11-30T09:00:00Z' });
  assert.equal(written.ok, true, JSON.stringify(written));
  const stateDir = path.join(root, 'coordination', 'state');
  assert.equal(path.basename(written.path), 'cursor.json');
  noTemp(stateDir);
  const stored = JSON.parse(fs.readFileSync(written.path, 'utf8'));
  assert.equal(stored.messageId, 'cursor-1@ws');
  const restarted = await freshModule();
  const read = restarted.readCursor({ root });
  assert.equal(read.ok, true, JSON.stringify(read));
  assert.equal(read.messageId, 'cursor-1@ws', 'новый экземпляр модуля видит тот же курсор');
  const second = restarted.writeCursor({ root, messageId: 'cursor-2@ws', now: '2026-11-30T10:00:00Z' });
  assert.equal(second.ok, true, JSON.stringify(second));
  assert.equal(readCursor({ root }).messageId, 'cursor-2@ws', 'файл общий: старый экземпляр видит запись нового');
  noTemp(stateDir);
});

await test('нет курсора — messageId: null; битый JSON — read-failed с fix', async () => {
  const root = newRoot();
  assert.deepEqual(
    { ok: readCursor({ root }).ok, messageId: readCursor({ root }).messageId },
    { ok: true, messageId: null },
    'пустой курсор — null, а не отказ',
  );
  const stateDir = path.join(root, 'coordination', 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'cursor.json'), '{ это не json');
  const broken = readCursor({ root });
  assert.equal(broken.ok, false);
  assert.equal(broken.code, 'read-failed');
  assert.ok(broken.fix && broken.fix.length > 0, 'у read-failed есть fix');
});

/* ---------------------------------------------------- отметки применения --- */

await test('markApplied идемпотентен: повтор не меняет байтов, isApplied знает id', async () => {
  const root = newRoot();
  const first = markApplied({ root, messageId: 'm-1@ws', by: 'coordinator', now: '2026-11-30T09:00:00Z' });
  assert.equal(first.ok, true, JSON.stringify(first));
  assert.equal(first.applied, true);
  assert.equal(first.changed, true, 'первая отметка меняет файл');
  const file = path.join(root, 'coordination', 'state', 'applied.json');
  const before = fs.readFileSync(file);
  const again = markApplied({ root, messageId: 'm-1@ws', by: 'coordinator', now: '2026-11-30T11:11:11Z' });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.changed, false, 'повтор ничего не меняет');
  const after = fs.readFileSync(file);
  assert.deepEqual(after, before, 'байты state/applied.json не изменились');
  assert.equal(isApplied({ root, messageId: 'm-1@ws' }), true);
  assert.equal(isApplied({ root, messageId: 'm-2@ws' }), false);
  const stored = JSON.parse(after.toString('utf8'));
  assert.equal(stored.applied.length, 1, 'одна запись, без дубля');
  assert.equal(stored.applied[0].messageId, 'm-1@ws');
  assert.equal(stored.applied[0].by, 'coordinator');
  noTemp(path.dirname(file));
});

await test('битые отметки — read-failed с fix, а не «не применено»', async () => {
  const root = newRoot();
  const stateDir = path.join(root, 'coordination', 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.writeFileSync(path.join(stateDir, 'applied.json'), '{ не json');
  let caught = null;
  try {
    isApplied({ root, messageId: 'm-1@ws' });
  } catch (error) {
    caught = error;
  }
  assert.ok(caught, 'битое хранилище — исключение');
  assert.equal(caught.code, 'read-failed');
  assert.ok(caught.fix && caught.fix.length > 0, 'у исключения есть fix');
  const refused = markApplied({ root, messageId: 'm-1@ws' });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'read-failed', 'отметка не затирает битый файл молча');
});

/* --------------------------------------------------------- границы корня --- */

await test('путь с .. и абсолютный путь — отказ box-error, рядом ничего не пишется', async () => {
  const root = newRoot();
  const outsideWrite = writeLetter({ root, dir: '../outside', message: letter() });
  assert.equal(outsideWrite.ok, false, 'запись за ящик отвергнута');
  assert.equal(outsideWrite.code, 'box-error');
  assert.ok(outsideWrite.fix && outsideWrite.fix.length > 0, 'у box-error есть fix');
  const outsideRead = listLetters({ root, dir: '../../outside' });
  assert.equal(outsideRead.ok, false);
  assert.equal(outsideRead.code, 'box-error');
  const absoluteRead = listLetters({ root, dir: path.join(os.tmpdir(), 'pg-0440-elsewhere') });
  assert.equal(absoluteRead.ok, false, 'абсолютный путь — не имя каталога ящика');
  assert.equal(absoluteRead.code, 'box-error');
  assert.equal(fs.existsSync(path.join(root, 'outside')), false, 'за корнем ящика ничего не создано');
  const insideAllowed = writeLetter({ root, dir: 'inbox', message: letter() });
  assert.equal(insideAllowed.ok, true, 'относительное имя внутри ящика разрешено');
  assert.ok(insideAllowed.path.startsWith(path.join(root, 'coordination', 'inbox')));
});

/* --------------------------------------------------------------- отказы --- */

await test('отказы называют код и fix: bad-message и box-error без корня', async () => {
  const root = newRoot();
  const noMessage = writeLetter({ root });
  assert.equal(noMessage.ok, false);
  assert.equal(noMessage.code, 'bad-message');
  assert.ok(noMessage.fix.length > 0);
  const noTo = writeLetter({ root, message: { from: 'critic', date: '2026-11-30T09:00:00Z' } });
  assert.equal(noTo.code, 'bad-message', 'письмо без To не пишется');
  const noFrom = writeLetter({ root, message: { to: 'coordinator', date: '2026-11-30T09:00:00Z' } });
  assert.equal(noFrom.code, 'bad-message', 'письмо без From не пишется');
  const badDate = writeLetter({ root, message: letter({ date: 'не дата' }) });
  assert.equal(badDate.code, 'bad-message', 'неразбираемая Date не подменяется «сейчас»');
  const badId = writeLetter({ root, message: letter({ messageId: 'плохой id' }) });
  assert.equal(badId.code, 'bad-message', 'Message-ID с пробелом не годится');
  const badCursor = writeCursor({ root, messageId: '' });
  assert.equal(badCursor.code, 'bad-message');
  assert.equal(fs.existsSync(path.join(root, 'coordination')), false, 'отказы не создали ящик');
});

/* ------------------------------------------------------------- границы --- */

await test('модуль: ≤ 400 строк, восемь функций контракта, только node:fs/path/crypto', async () => {
  const moduleSource = fs.readFileSync(MODULE_FILE, 'utf8');
  const moduleLines = moduleSource.split(/\r?\n/u).length;
  const testLines = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8').split(/\r?\n/u).length;
  assert.ok(moduleLines <= 400, 'модуль ≤ 400 строк, сейчас ' + moduleLines);
  assert.ok(testLines <= 500, 'набор ≤ 500 строк, сейчас ' + testLines);
  const imports = [...new Set([...moduleSource.matchAll(/from '([^']+)'/gu)].map((match) => match[1]))].sort();
  assert.deepEqual(imports, ['node:crypto', 'node:fs', 'node:path'], 'только три системных модуля');
  const exported = [...moduleSource.matchAll(/^export function (\w+)/gmu)].map((match) => match[1]).sort();
  assert.deepEqual(exported,
    ['boxPaths', 'isApplied', 'listLetters', 'makeMessageId', 'markApplied', 'readCursor', 'writeCursor', 'writeLetter'],
    'восемь функций контракта');
});

for (const root of created) fs.rmSync(root, { recursive: true, force: true });

const total = passed + failures.length;
console.log('LOCAL BOX TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
if (failures.length > 0) {
  for (const failure of failures) {
    console.error('- ' + failure.name);
  }
  process.exitCode = 1;
}
