/**
 * 0407: собственный лог уведомлений таймкипера.
 *
 * Проверяется инвариант задания: уведомление пишется в
 * `<каталог хранилища>/timekeeper-log.jsonl` (storeDir — та же функция, что у
 * прогонов и структуры), живёт 5 суток и не длиннее 500 записей, обрезка
 * переписывает файл атомарно, а сбой записи — предупреждение, а не исключение:
 * тик планировщика не падает. Сеть и DSH не нужны.
 *
 * Каталог хранилища подменяется DSH_PROJECT_GRAPH_STORE (lib/store.js),
 * поэтому настоящий ~/.dsh тест не читает и не меняет.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  TIMEKEEPER_LOG_DAYS,
  TIMEKEEPER_LOG_MAX_RECORDS,
  TimekeeperLog,
  timekeeperLogFile,
} from '../lib/timekeeper-log.js';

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

/** Момент отсчёта теста: локальные часы машины, как у периодов монитора. */
const NOW = new Date(2026, 10, 20, 12, 0, 0);
const DAY_MS = 24 * 60 * 60 * 1000;

const PERIOD = Object.freeze({ start: '09:00', end: '13:00', leadMinutes: 30 });

/** Корень проекта во временном каталоге: структура ему не нужна — только имя. */
function makeRoot() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-log-0407-'));
}

/** Хранилище — временный каталог на время одного теста. */
async function withStore(body, storeInput) {
  const previous = process.env.DSH_PROJECT_GRAPH_STORE;
  const store = storeInput || fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-log-store-0407-'));
  process.env.DSH_PROJECT_GRAPH_STORE = store;
  try {
    return await body(store);
  } finally {
    if (previous === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previous;
  }
}

/** Строки файла лога как JSONL — прямой взгляд на то, что лежит на диске. */
function fileRows(root) {
  const text = fs.readFileSync(timekeeperLogFile(root), 'utf8');
  return text.split(/\r?\n/u).filter(Boolean).map((line) => JSON.parse(line));
}

/** Ручная запись истории: так проверяются срок и предел, не завися от append. */
function writeRaw(root, rows) {
  const file = timekeeperLogFile(root);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n', 'utf8');
}

/** Запись вида append, но с явным моментом `at` (для ручной истории). */
function row(at, text, extra = {}) {
  return {
    at,
    node: 'keeper',
    phase: 'warn',
    start: '09:00',
    end: '13:00',
    text,
    deliveredVia: 'journal',
    reason: 'нет живой сессии координатора',
    ...extra,
  };
}

/* ------------------------------------------------------------------------- *
 * 1. append пишет запись в хранилище, read её отдаёт
 * ------------------------------------------------------------------------- */

await test('append и read: запись в <хранилище>/timekeeper-log.jsonl со всеми полями', async () => {
  await withStore(async (store) => {
    const root = makeRoot();
    const log = new TimekeeperLog();
    const written = log.append({
      root,
      node: 'keeper',
      phase: 'warn',
      period: PERIOD,
      text: 'останов с 09:00 до 13:00, осталось 30 минут',
      deliveredVia: 'journal',
      reason: 'нет живой сессии координатора',
      now: NOW,
    });
    assert.equal(written.ok, true, JSON.stringify(written));
    assert.equal(written.file, timekeeperLogFile(root), 'файл — в каталоге хранилища');
    assert.equal(path.dirname(written.file), store, 'каталог хранилища — подменённый тестом');
    assert.equal(fs.existsSync(written.file), true, 'файл создан');

    const rows = log.read({ root, now: NOW });
    assert.equal(rows.length, 1);
    const entry = rows[0];
    assert.match(entry.at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/u, 'at — ISO со смещением машины');
    assert.equal(Math.abs(Date.parse(entry.at) - NOW.getTime()) < 1000, true, 'at — тот же момент, что now');
    assert.equal(entry.node, 'keeper');
    assert.equal(entry.phase, 'warn');
    assert.equal(entry.start, '09:00');
    assert.equal(entry.end, '13:00');
    assert.equal(entry.text, 'останов с 09:00 до 13:00, осталось 30 минут');
    assert.equal(entry.deliveredVia, 'journal');
    assert.equal(entry.reason, 'нет живой сессии координатора');

    /* Файл — JSONL: одна запись на строку, чтение памяти файла совпадает. */
    const fromFile = fileRows(root);
    assert.equal(fromFile.length, 1);
    assert.deepEqual(fromFile[0], entry, 'на диске та же запись');
  });
});

/* ------------------------------------------------------------------------- *
 * 2. Канал: session без причины, journal с причиной; отказы не бросают
 * ------------------------------------------------------------------------- */

await test('канал доставки: session без reason, journal с причиной, кривой ввод — отказ без исключения', async () => {
  await withStore(async () => {
    const root = makeRoot();
    const log = new TimekeeperLog();
    const good = log.append({
      root,
      node: 'keeper',
      phase: 'start',
      period: PERIOD,
      text: 'останов включён с 09:00 до 13:00',
      deliveredVia: 'session',
      now: NOW,
    });
    assert.equal(good.ok, true);
    assert.equal(Object.hasOwn(good.record, 'reason'), false, 'при успехе причины нет');

    const journal = log.append({
      root,
      node: 'keeper',
      phase: 'end',
      period: PERIOD,
      text: 'останов снят с 13:00, можно продолжать',
      deliveredVia: 'journal',
      now: new Date(NOW.getTime() + 1000),
    });
    assert.equal(journal.ok, true);
    assert.equal(journal.record.deliveredVia, 'journal');
    assert.equal(journal.record.reason, 'живой сессии нет', 'без причины подставляется честная');

    const refusedPhase = log.append({ root, node: 'k', phase: 'inside', deliveredVia: 'session', now: NOW });
    assert.equal(refusedPhase.ok, false);
    assert.match(refusedPhase.reason, /warn\|start\|end/u);
    const refusedVia = log.append({ root, node: 'k', phase: 'warn', deliveredVia: 'letter', now: NOW });
    assert.equal(refusedVia.ok, false);
    assert.match(refusedVia.reason, /session или journal/u);
    const refusedRoot = log.append({ phase: 'warn', deliveredVia: 'session', now: NOW });
    assert.equal(refusedRoot.ok, false);
    const badNow = log.append({ root, phase: 'warn', deliveredVia: 'session', now: new Date('нет') });
    assert.equal(badNow.ok, false);

    assert.equal(log.read({ root, now: NOW }).length, 2, 'отказы не записали лишних строк');
  });
});

/* ------------------------------------------------------------------------- *
 * 3. Срок: read отдаёт только последние 5 суток, append вычищает старое
 * ------------------------------------------------------------------------- */

await test('срок 5 суток: read фильтрует по at, append обрезает файл', async () => {
  await withStore(async () => {
    const root = makeRoot();
    const fresh = new Date(NOW.getTime() - 1 * DAY_MS);
    const old = new Date(NOW.getTime() - (TIMEKEEPER_LOG_DAYS + 1) * DAY_MS);
    writeRaw(root, [
      row(old.toISOString(), 'старое уведомление'),
      row(fresh.toISOString(), 'свежее уведомление'),
    ]);

    const log = new TimekeeperLog();
    const rows = log.read({ root, now: NOW });
    assert.deepEqual(rows.map((entry) => entry.text), ['свежее уведомление'], 'старше 5 суток в ответ не попало');
    assert.equal(TIMEKEEPER_LOG_DAYS, 5, 'глубина по умолчанию — 5 суток');
    assert.equal(log.read({ root, now: NOW, days: 3 }).length, 1, 'глубину можно задать');
    assert.equal(log.read({ root, now: NOW, days: 0.5 }).length, 0, 'и сузить до полутора суток');

    /* append переписывает файл: запись старше срока исчезает с диска. */
    const written = log.append({
      root,
      node: 'keeper',
      phase: 'start',
      period: PERIOD,
      text: 'останов включён с 09:00 до 13:00',
      deliveredVia: 'session',
      now: NOW,
    });
    assert.equal(written.ok, true);
    const kept = fileRows(root);
    assert.deepEqual(kept.map((entry) => entry.text), ['свежее уведомление', 'останов включён с 09:00 до 13:00'],
      'старое вычищено, свежее и новое остались; новейшее последним');
  });
});

/* ------------------------------------------------------------------------- *
 * 4. Предел: не больше 500 записей, вытесняются самые старые
 * ------------------------------------------------------------------------- */

await test('предел 500 записей: старые вытесняются, новейшая остаётся последней', async () => {
  await withStore(async () => {
    const root = makeRoot();
    const start = new Date(NOW.getTime() - 500 * 60_000);
    const rows = [];
    for (let index = 0; index < TIMEKEEPER_LOG_MAX_RECORDS + 5; index += 1) {
      rows.push(row(new Date(start.getTime() + index * 1_000).toISOString(), 'запись ' + index));
    }
    writeRaw(root, rows);

    const log = new TimekeeperLog();
    const written = log.append({
      root,
      node: 'keeper',
      phase: 'end',
      period: PERIOD,
      text: 'останов снят с 13:00, можно продолжать',
      deliveredVia: 'journal',
      reason: 'нет живой сессии координатора',
      now: NOW,
    });
    assert.equal(written.ok, true);
    assert.equal(written.rows, TIMEKEEPER_LOG_MAX_RECORDS, 'в файле ровно предел');

    const kept = fileRows(root);
    assert.equal(kept.length, TIMEKEEPER_LOG_MAX_RECORDS);
    assert.equal(kept[0].text, 'запись 6', 'вытеснены самые старые шесть');
    assert.equal(kept[kept.length - 1].text, 'останов снят с 13:00, можно продолжать', 'новейшая — последняя');
    assert.equal(log.read({ root, now: NOW }).length, TIMEKEEPER_LOG_MAX_RECORDS, 'read видит то же окно');
  });
});

/* ------------------------------------------------------------------------- *
 * 5. Сбой записи: предупреждение и возврат причины, вызывающий жив
 * ------------------------------------------------------------------------- */

await test('сбой записи: предупреждение, ok false с причиной, исключения нет', async () => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-log-broken-0407-'));
  const blocked = path.join(parent, 'store-is-a-file');
  fs.writeFileSync(blocked, 'не каталог', 'utf8');
  await withStore(async () => {
    const root = makeRoot();
    const warnings = [];
    const log = new TimekeeperLog({ logger: { warn: (message) => warnings.push(String(message)) } });
    let result;
    assert.doesNotThrow(() => {
      result = log.append({
        root,
        node: 'keeper',
        phase: 'warn',
        period: PERIOD,
        text: 'останов с 09:00 до 13:00, осталось 30 минут',
        deliveredVia: 'journal',
        reason: 'нет живой сессии координатора',
        now: NOW,
      });
    }, 'сбой записи не бросает');
    assert.equal(result.ok, false, 'отказ назван результатом, а не исключением');
    assert.ok(result.reason, 'причина отказа возвращена');
    assert.equal(warnings.length, 1, 'сбой назван предупреждением');
    assert.match(warnings[0], /лог таймкипера: запись .* не удалась/u);
    assert.deepEqual(log.read({ root, now: NOW }), [], 'читать нечего — пустой список, а не исключение');
  }, blocked);
});

/* ------------------------------------------------------------------------- *
 * 6. Битый и отсутствующий файл: пустая история, без исключений
 * ------------------------------------------------------------------------- */

await test('битый и отсутствующий файл: пустая история без исключений', async () => {
  await withStore(async () => {
    const root = makeRoot();
    const log = new TimekeeperLog();
    assert.deepEqual(log.read({ root, now: NOW }), [], 'файла нет — пустая история');

    const file = timekeeperLogFile(root);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, 'не json\n{"at":"2026-11-20T11:00:00+03:00","text":"живая"}\nnull\n[]\n42\n', 'utf8');
    const rows = log.read({ root, now: NOW });
    assert.equal(rows.length, 1, 'битые и посторонние строки отброшены');
    assert.equal(rows[0].text, 'живая');
  });
});

/* ------------------------------------------------------------------------- *
 * 7. Хранилище — часть пути: чужая подмена не видит чужих записей
 * ------------------------------------------------------------------------- */

await test('каталог хранилища учитывается: другая подмена — другая история', async () => {
  const firstStore = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-timekeeper-log-store-a-0407-'));
  const root = makeRoot();
  await withStore(async () => {
    const log = new TimekeeperLog();
    const written = log.append({
      root,
      node: 'keeper',
      phase: 'start',
      period: PERIOD,
      text: 'останов включён с 09:00 до 13:00',
      deliveredVia: 'session',
      now: NOW,
    });
    assert.equal(written.ok, true);
    assert.equal(log.read({ root, now: NOW }).length, 1);
  }, firstStore);

  await withStore(async () => {
    const log = new TimekeeperLog();
    assert.deepEqual(log.read({ root, now: NOW }), [], 'в другом хранилище записей этого корня нет');
  });

  /* Возврат к первому хранилищу: запись на месте, временных файлов не осталось. */
  await withStore(async () => {
    const log = new TimekeeperLog();
    assert.equal(log.read({ root, now: NOW }).length, 1);
    const leftovers = fs.readdirSync(firstStore).filter((name) => name.endsWith('.tmp'));
    assert.deepEqual(leftovers, [], 'атомарная перезапись не оставляет временных файлов');
  }, firstStore);
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('TIMEKEEPER-LOG TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
