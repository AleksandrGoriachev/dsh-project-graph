/**
 * Единый словарь статусов обмена (задание 0432).
 *
 * Набор доказывает четыре вещи:
 *   1) состав перечней словаря (STATUSES, DEBT, REACTION, CLOSING, INCOMING);
 *   2) isDebt/isReaction/closesRequest на каждом объявленном статусе и на
 *      неизвестном/пустом значении (они — долг, но не закрытие);
 *   3) читатели не держат своих копий: lib/obligations.js отдаёт ровно те же
 *      перечни по ссылке;
 *   4) согласие трёх читателей: письмо с каждым статусом одинаково
 *      классифицируется счётчиком внимания (exchangeAttention), сторожем
 *      (shouldWake) и сканером обмена (tools/check-exchange.mjs, режим --box).
 *
 * Сторож проверяется предикатной функцией, без запуска сторожа целиком; сканер
 * запускается как настоящий CLI на временной доске — иначе согласие было бы
 * пересказом кода, а не проверкой.
 */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CLOSING_STATUSES, DEBT_STATUSES, INCOMING_STATUSES, REACTION_STATUSES, STATUSES,
  closesRequest, isDebt, isReaction,
} from '../lib/exchange/vocabulary.js';
import {
  ATTENTION_STATUSES, CLOSING_STATUSES as OBLIGATION_CLOSING_STATUSES, exchangeAttention,
} from '../lib/obligations.js';
import { shouldWake } from '../lib/exchange-watch.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CLOCK = new Date('2026-11-10T12:00:00+03:00');

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

/** Письмо протокола: шапка, которую читают и сканер, и счётчик внимания. */
function letter(status, from, to, date) {
  return 'Format: dsh-exchange/1\n'
    + 'From: ' + from + '\nTo: ' + to + '\nDate: ' + date + '\nThread: critic-report\n'
    + 'Status: ' + status + '\nSubject: ' + status + '\n\nтело\n';
}

/** Временный проект с одной объявленной папкой обмена; письма пишутся в coordination. */
function projectWithStatuses() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-vocabulary-root-'));
  const graph = {
    version: 1,
    nodes: [{ id: 'worker', role: 'исполнитель', provider: 'opencode', model: 'deepseek-v4.1-flash' }],
    edges: [],
    folders: [{
      id: 'folder-1',
      box: { path: 'coordination', root: 'workspace' },
      participants: ['structure', 'workflow'],
      orchestrator: 'coordinator',
    }],
  };
  fs.mkdirSync(path.join(dir, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'structure', 'graph.json'), JSON.stringify(graph, null, 2));
  for (const status of STATUSES) {
    const file = path.join(dir, 'coordination', 'threads', 'critic-report', status + '.md');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, letter(status, 'workflow', 'structure', '2026-11-06T10:00+03:00'));
  }
  return dir;
}

await test('словарь: состав STATUSES/REACTION/DEBT/CLOSING/INCOMING', () => {
  assert.deepEqual(STATUSES, [
    'request', 'question', 'report', 'proposal', 'invitation', 'info',
    'answer', 'ack', 'agreed', 'rejected', 'declined', 'unknown',
  ], 'объявлены все статусы протокола, и только они');
  assert.deepEqual(REACTION_STATUSES, ['answer', 'ack', 'agreed', 'rejected', 'declined', 'unknown'],
    'реакции — прежний перечень сторожа (0081 c1, 0285)');
  assert.deepEqual(DEBT_STATUSES, ['request', 'question', 'report', 'proposal', 'invitation', 'info'],
    'долг — всё объявленное, что не реакция');
  assert.deepEqual(CLOSING_STATUSES, ['answer', 'ack'], 'заявку закрывают ответ и квитанция (0130)');
  assert.deepEqual(INCOMING_STATUSES, ['request', 'question'], 'хода требуют заявка и вопрос (0113)');
  assert.equal(DEBT_STATUSES.length + REACTION_STATUSES.length, STATUSES.length, 'деление без потерь');
  for (const status of STATUSES) {
    assert.equal(REACTION_STATUSES.includes(status) && DEBT_STATUSES.includes(status), false,
      JSON.stringify(status) + ' не может быть и долгом, и реакцией');
  }
});

await test('словарь: функции на каждом объявленном статусе', () => {
  for (const status of STATUSES) {
    assert.equal(isDebt(status), DEBT_STATUSES.includes(status), 'isDebt(' + status + ')');
    assert.equal(isReaction(status), REACTION_STATUSES.includes(status), 'isReaction(' + status + ')');
    assert.equal(closesRequest(status), CLOSING_STATUSES.includes(status), 'closesRequest(' + status + ')');
  }
  /* Регистр и пробелы нормализуются, как у прежних читателей. */
  assert.equal(isDebt('  REQUEST '), true);
  assert.equal(isReaction(' Answer '), true);
  assert.equal(closesRequest(' ACK '), true);
});

await test('словарь: неизвестный и пустой статус — долг, но не реакция и не закрытие', () => {
  for (const value of ['неизвестный', 'something-new', '', '   ', undefined, null]) {
    const label = JSON.stringify(value);
    assert.equal(isDebt(value), true, label + ' — долг: молчание о письме неотличимо от потери');
    assert.equal(isReaction(value), false, label + ' — не реакция');
    assert.equal(closesRequest(value), false, label + ' — не закрывает заявку');
  }
});

await test('читатели: obligations.js отдаёт перечни словаря, а не свои копии', () => {
  assert.equal(ATTENTION_STATUSES, INCOMING_STATUSES, 'ATTENTION_STATUSES — тот же массив словаря');
  assert.equal(OBLIGATION_CLOSING_STATUSES, CLOSING_STATUSES, 'CLOSING_STATUSES — тот же массив словаря');
});

await test('согласие трёх читателей: письмо с каждым статусом классифицируется одинаково', () => {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  const store = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pg-vocabulary-store-')), 'store');
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    /* 1. Счётчик внимания: какие письма он называет заявками. */
    const root = projectWithStatuses();
    const attention = exchangeAttention({ root, now: CLOCK });
    const byAttention = attention.items.map((item) => item.status).sort();
    assert.equal(attention.total, INCOMING_STATUSES.length, 'счётчик считает ровно заявки');
    assert.deepEqual(byAttention, INCOMING_STATUSES.slice().sort(), 'счётчик: заявка — только INCOMING_STATUSES');
    assert.equal(attention.stale, 0, 'часы заданы явно, просроченных нет');

    /* 2. Сканер обмена (CLI --box): какие письма он называет входящими. */
    const board = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-vocabulary-board-'));
    const threads = path.join(board, 'threads');
    fs.mkdirSync(threads, { recursive: true });
    for (const status of STATUSES) {
      fs.writeFileSync(path.join(threads, status + '.md'),
        letter(status, 'workflow', 'structure', '2026-11-06T10:00+03:00'));
    }
    const scanner = spawnSync(process.execPath, [path.join(ROOT, 'tools', 'check-exchange.mjs'),
      '--box', board, '--me', 'structure'], { encoding: 'utf8' });
    assert.equal(scanner.status, INCOMING_STATUSES.length > 0 ? 1 : 0, 'сканер: код 1 при найденных входящих');
    const byScanner = String(scanner.stdout || '').split(/\r?\n/u)
      .filter((line) => line.startsWith('  '))
      .map((line) => path.basename(line.trim()).replace(/\.md$/u, ''))
      .sort();
    assert.equal(scanner.stdout.includes('непрочитано: ' + INCOMING_STATUSES.length), true,
      'сканер: строк прочитано ровно столько, сколько заявок: ' + scanner.stdout);
    assert.deepEqual(byScanner, INCOMING_STATUSES.slice().sort(), 'сканер: входящее — только INCOMING_STATUSES');

    /* 3. Сторож: счётчик внимания и сканер согласны друг с другом слово в слово. */
    assert.deepEqual(byAttention, byScanner, 'счётчик внимания и сканер называют одни и те же письма');

    /* 4. Сторож: долг — это ровно isDebt словаря, без собственного перечня. */
    for (const status of STATUSES) {
      assert.equal(shouldWake(status), isDebt(status), 'сторож и словарь согласны на ' + status);
      assert.equal(shouldWake(status), DEBT_STATUSES.includes(status), 'сторож будит ровно статусы-долг');
    }
    assert.equal(shouldWake(''), false, 'письмо без статуса не будит — контракт 0081 c1');
    assert.equal(isDebt(''), true, 'при этом словарь называет пустое значение долгом');
    assert.equal(shouldWake('неизвестный'), true, 'необъявленный статус будит, как и раньше');
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error((failure.error && failure.error.stack) || failure.error);
}
console.log('VOCABULARY TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
