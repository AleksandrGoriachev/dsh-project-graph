#!/usr/bin/env node
/**
 * Задание 0402. Невидимое письмо: назвать файл и отсутствующее поле шапки.
 *
 * Набор доказывает три обещания контракта:
 *   1. headerGap() называет первое поле, мешающее шапке, по тем же правилам,
 *      что parseHeader: нет From/To/Date — имя поля, неразбираемая дата — Date,
 *      лишние поля и тело не мешают;
 *   2. scanExchange() кладёт это поле в строку skipped рядом с reason
 *      'no-header', путь остаётся абсолютным, счётчики и другие причины прежние;
 *   3. CLI печатает строку «нет шапки: <путь> (нет поля Date); …», сворачивает
 *      хвост в «и ещё N» после трёх путей и молчит, когда пропусков по шапке нет.
 *
 * Временный корень и временное хранилище — как в test/exchange-scan.test.mjs:
 * следы набора не должны попадать в живой ~/.dsh и в репозиторий.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { headerGap, parseHeader } from '../lib/exchange.js';
import { scanExchange } from '../lib/obligations.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..');
const CLI = path.join(ROOT, 'tools', 'check-exchange.mjs');

async function withStore(body) {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  /* Каталог хранилища не создаётся заранее: проект без отметок — обычный случай. */
  const store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-header-gap-store-')), 'store');
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    return await body(store);
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
}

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

/** Временный проект: объявленная папка обмена и существующий пустой ящик. */
function project() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-header-gap-root-'));
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  fs.mkdirSync(path.join(dir, 'coordination'), { recursive: true });
  const folder = {
    id: 'folder-1',
    box: { path: 'coordination', root: 'workspace' },
    exchange: { threads: ['critic-report'] },
    participants: ['structure', 'workflow'],
    orchestrator: 'coordinator',
  };
  const graph = {
    version: 1,
    nodes: [{ id: 'coordinator', role: 'координатор', provider: 'probe', model: 'probe-1' }],
    edges: [],
    folders: [folder],
    obligations: [{ id: 'exchange-read', title: 'разобрать входящие', check: { kind: 'exchange-unread', max: 0 }, enforce: 'warn' }],
  };
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify(graph, null, 2) + '\n');
  return dir;
}

const DATE = '2026-11-05T01:00:00+03:00';

/** Письмо с шапкой; null вместо значения означает «поля нет». */
function letter({ from = 'workflow', to = 'structure', date = DATE, subject = 'тема', body = 'тело письма, которое сканер не читает' } = {}) {
  return 'Format: dsh-exchange/1\n'
    + (from === null ? '' : 'From: ' + from + '\n')
    + (to === null ? '' : 'To: ' + to + '\n')
    + (date === null ? '' : 'Date: ' + date + '\n')
    + 'Thread: critic-report\nStatus: report\nSubject: ' + subject + '\n\n' + body + '\n';
}

/** Положить письмо в ящик папки; возвращает абсолютный путь файла. */
function writeLetter(root, name, text) {
  const file = path.join(root, 'coordination', 'threads', 'critic-report', name);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  return file;
}

/** Прогон CLI тем же способом, что человек: node tools/check-exchange.mjs --root <корень>. */
function runCli(root, store) {
  const run = spawnSync(process.execPath, [CLI, '--root', root], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, DSH_PROJECT_GRAPH_STORE: store },
  });
  const out = String(run.stdout || '') + String(run.stderr || '');
  return { status: run.status, out, lines: out.split(/\r?\n/u) };
}

/* ------------------------------------------------------------------ headerGap */

await test('headerGap: полная шапка — null, как у parseHeader', () => {
  const text = letter();
  assert.ok(parseHeader(text), 'parseHeader принимает ту же шапку');
  assert.equal(headerGap(text), null, 'полная шапка не мешает письму');
  assert.equal(headerGap(text), null, 'функция чистая: повтор даёт тот же ответ');
});

await test('headerGap: нет From / To / Date — имя поля', () => {
  assert.equal(headerGap(letter({ from: null })), 'From', 'нет From');
  assert.equal(headerGap(letter({ to: null })), 'To', 'нет To');
  assert.equal(headerGap(letter({ date: null })), 'Date', 'нет Date');
  assert.equal(headerGap(''), 'From', 'пустой текст — нет From');
  assert.equal(headerGap('просто текст без шапки\n'), 'From', 'текст без шапки — нет From');
});

await test('headerGap: неразбираемая дата — Date', () => {
  assert.equal(headerGap(letter({ date: 'вчера' })), 'Date', 'Date.parse не читает «вчера»');
  assert.equal(headerGap(letter({ date: '2026-13-45T99:99:99Z' })), 'Date', 'невозможная дата');
  assert.equal(headerGap(letter({ date: '' })), 'Date', 'пустое поле Date — тот же отказ');
});

await test('headerGap: лишние поля и тело не мешают', () => {
  const extra = 'Format: dsh-exchange/1\nX-Extra: 1\nFull-Name: со-двоеточием: внутри\n'
    + 'From: workflow\nTo: structure\nDate: ' + DATE + '\nThread: critic-report\n'
    + 'Status: report\nWorkspace: ws\nNode: node-1\nReply-To: ref.md\nRef: ref.md\n'
    + 'Subject: тема с двоеточием: внутри\n\nFrom: тело-не-шапка\nTo: тело-не-шапка\nDate: не-дата\n';
  assert.equal(headerGap(extra), null, 'лишние поля шапки и тело с «полями» не мешают');
  const lateDate = 'From: workflow\nTo: structure\n\nDate: ' + DATE + '\n';
  assert.equal(headerGap(lateDate), 'Date', 'поле из тела не читается: шапка кончилась на пустой строке');
});

/* --------------------------------------------------------------- scanExchange */

await test('scanExchange: пропуск по шапке называет поле и абсолютный путь', async () => {
  await withStore(async () => {
    const root = project();
    const healthy = writeLetter(root, 'threads/critic-report/01.md', letter({ subject: 'наше письмо' }));
    const noDate = writeLetter(root, 'threads/critic-report/02.md', letter({ date: null }));
    const badDate = writeLetter(root, 'threads/critic-report/03.md', letter({ date: 'вчера' }));
    const noTo = writeLetter(root, 'threads/critic-report/04.md', letter({ to: null }));
    const foreign = writeLetter(root, 'threads/critic-report/05.md', letter({ to: 'workflow' }));

    const scan = scanExchange({ root });
    assert.equal(scan.unread.length, 1, 'исправное письмо по-прежнему в unread');
    assert.equal(scan.unread[0].path, healthy);
    assert.equal(scan.reasons['no-header'], 3, 'счётчик причины прежний');

    const gaps = scan.skipped.filter((row) => row.reason === 'no-header');
    assert.equal(gaps.length, 3, 'три письма без полной шапки');
    const byPath = new Map(gaps.map((row) => [row.path, row]));
    assert.equal(byPath.get(noDate).missing, 'Date', 'письмо без Date называет Date');
    assert.equal(byPath.get(badDate).missing, 'Date', 'неразбираемая дата называет Date');
    assert.equal(byPath.get(noTo).missing, 'To', 'письмо без To называет To');
    for (const row of gaps) {
      assert.ok(path.isAbsolute(row.path), 'путь пропуска абсолютный: ' + row.path);
      assert.equal(typeof row.reason, 'string');
    }
    assert.deepEqual(scan.skipped.map((row) => row.reason).sort(), ['no-header', 'no-header', 'no-header', 'not-addressee']);
    assert.equal(scan.skipped.find((row) => row.reason === 'not-addressee').path, foreign);
    assert.equal(scan.skipped.find((row) => row.reason === 'not-addressee').missing, undefined,
      'другие причины не расширены полем missing');
    assert.deepEqual(scan.reasons, { 'not-addressee': 1, 'no-header': 3, service: 0, unreadable: 0 },
      'счётчики причин не изменились');
    assert.equal(scan.boxes[0].skipped, 4, 'счётчик пропусков ящика прежний');
  });
});

/* ---------------------------------------------------------------------- CLI */

await test('CLI: строка «нет шапки» называет абсолютный путь и поле', async () => {
  await withStore(async (store) => {
    const root = project();
    const noDate = writeLetter(root, 'threads/critic-report/02.md', letter({ date: null }));
    const run = runCli(root, store);
    assert.equal(run.status, 0, 'пропуск по шапке не делает письмо непрочитанным: ' + run.out);
    assert.match(run.out, /пропущено: 1 \(no-header 1\)/u, 'прежняя строка счётчиков дословна: ' + run.out);
    const gapLine = run.lines.find((line) => line.startsWith('нет шапки: '));
    assert.ok(gapLine, 'строка «нет шапки» напечатана: ' + run.out);
    assert.equal(gapLine, 'нет шапки: ' + noDate + ' (нет поля Date)', 'путь и поле названы');
  });
});

await test('CLI: четыре пропуска — три пути и «и ещё 1»', async () => {
  await withStore(async (store) => {
    const root = project();
    const first = writeLetter(root, 'threads/critic-report/01.md', letter({ date: null }));
    const second = writeLetter(root, 'threads/critic-report/02.md', letter({ to: null }));
    const third = writeLetter(root, 'threads/critic-report/03.md', letter({ from: null }));
    writeLetter(root, 'threads/critic-report/04.md', letter({ date: 'вчера' }));
    const run = runCli(root, store);
    assert.equal(run.status, 0, 'ни одного непрочитанного: ' + run.out);
    assert.match(run.out, /пропущено: 4 \(no-header 4\)/u, 'прежняя строка счётчиков дословна: ' + run.out);
    const gapLine = run.lines.find((line) => line.startsWith('нет шапки: '));
    assert.ok(gapLine, 'строка «нет шапки» напечатана: ' + run.out);
    assert.equal(gapLine, 'нет шапки: ' + first + ' (нет поля Date); ' + second + ' (нет поля To); '
      + third + ' (нет поля From) и ещё 1', 'не больше трёх путей, хвост — числом');
  });
});

await test('CLI: нет пропусков по шапке — строки нет', async () => {
  await withStore(async (store) => {
    const root = project();
    writeLetter(root, 'threads/critic-report/01.md', letter({ subject: 'наше письмо' }));
    const run = runCli(root, store);
    assert.equal(run.status, 1, 'непрочитанное письмо — код 1: ' + run.out);
    assert.match(run.out, /пропущено: 0/u, 'счётчик пропусков на месте: ' + run.out);
    assert.equal(run.lines.filter((line) => line.startsWith('нет шапки:')).length, 0,
      'без пропусков по шапке строки нет: ' + run.out);
  });
});

console.log(failures.length === 0
  ? 'EXCHANGE HEADER GAP OK: ' + passed + ' проверок — поле шапки в headerGap, skipped и выводе CLI'
  : 'EXCHANGE HEADER GAP FAILED: ' + failures.length + ' из ' + (passed + failures.length));
process.exit(failures.length === 0 ? 0 : 1);
