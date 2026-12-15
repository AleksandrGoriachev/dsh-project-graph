#!/usr/bin/env node
/**
 * Задание 0450 — контракт ящика по факту, честный журнал и слияние веток.
 *
 * Набор доказывает поведением на временных ящиках (os.tmpdir, без сети):
 *   1. `contract.md` — штатное имя: `contractSource: "default"`, `hasContract: true`;
 *   2. `contract-folder-1.md` без `contract.md` — найден по маске: `legacy`, имя в журнале;
 *   3. объявленный `exchange.contract` важнее любого найденного по имени (`declared`);
 *   4. контракта нет — `hasContract: false`, `contractReason: "missing"`;
 *   5. папка без контракта и с одним участником — предупреждение `half-declared`
 *      (не ошибка, `state` не меняется, скан продолжается);
 *   6. ветки — объединение объявленных `exchange.threads` и каталогов `<box>/threads/*`:
 *      ветка на диске, но не объявленная, попадает в перечень как `disk` и в счётчики;
 *      объявленная и существующая — `both`.
 *
 * Живёт только на временных каталогах: репозиторий и настоящий обмен не читаются.
 *
 *   node test/exchange-contract-discovery.test.mjs
 *
 * Вывод: `EXCHANGE CONTRACT DISCOVERY TEST OK: N/N` и exit 0, либо `FAIL <name>` и exit 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readExchangeFolders } from '../lib/exchange-watch.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

function rmrf(target) {
  try { fs.rmSync(target, { recursive: true, force: true }); } catch { /* временный каталог */ }
}

/** Два воркспейса и общий ящик ярусом выше — как на хосте. */
function host(tag) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-contract-discovery-' + tag + '-'));
  const project = path.join(base, 'project');
  const structure = path.join(project, 'ws-structure');
  const workflow = path.join(project, 'ws-workflow');
  fs.mkdirSync(path.join(structure, 'structure'), { recursive: true });
  fs.mkdirSync(workflow, { recursive: true });
  const box = path.join(project, 'coordination');
  fs.mkdirSync(box, { recursive: true });
  return { base, project, structure, workflow, box };
}

/** Структура объявлена там, где её читают панель и сторож. */
function writeStructure(h, folders) {
  fs.writeFileSync(path.join(h.structure, 'structure', 'graph.json'), JSON.stringify({
    version: 1,
    nodes: [{ id: 'coordinator', role: 'координатор' }],
    folders,
    edges: [],
  }, null, 2) + '\n');
}

/** Тело папки обмена: по умолчанию два участника и одна объявленная ветка. */
function folder(overrides = {}) {
  return Object.assign({
    id: 'folder-1',
    box: { path: 'coordination', root: 'shared' },
    participants: ['structure', 'workflow'],
    orchestrator: 'coordinator',
    exchange: { threads: ['critic-report'] },
  }, overrides);
}

function runtimeOf(h) {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-contract-discovery-runs-'));
  return {
    allowedRoots: () => [h.structure, h.workflow],
    exchange: [],
    participants: { structure: h.structure, workflow: h.workflow },
    me: 'structure',
    runs: new Map(),
    runsDir,
    structureDir: 'structure',
  };
}

/** Письмо-заявка: шапка, тело не читается сторожем. */
function head(from, to, thread = 'critic-report') {
  return 'From: ' + from + '\nTo: ' + to + '\nDate: ' + new Date().toISOString()
    + '\nThread: ' + thread + '\nStatus: request\nSubject: x\n\nтекст\n';
}

/** Одна запись папки из скана. */
function recordOf(h, overrides = {}) {
  writeStructure(h, [folder(overrides)]);
  const rows = readExchangeFolders(runtimeOf(h), h.structure);
  assert.equal(rows.length, 1, 'скан вернул одну папку');
  return rows[0];
}

/* ==========================================================================
 * 1. Штатное имя: contract.md — найдено, источник default
 * ========================================================================== */
test('1: contract.md найден как default, журнал называет имя и причину', () => {
  const h = host('default');
  try {
    fs.writeFileSync(path.join(h.box, 'contract.md'), 'Format: dsh-exchange/1-contract\nRev: 3\nInitiator: structure\n');
    const record = recordOf(h);
    assert.equal(record.hasContract, true, 'контракт найден');
    assert.equal(record.contract, true, 'прежний признак тоже выставлен');
    assert.equal(record.contractName, 'contract.md', 'имя контракта названо');
    assert.equal(record.contractSource, 'default', 'штатное имя — default');
    assert.equal(record.contractReason, 'found: contract.md', 'причина называет имя');
    assert.equal(record.contractRev, 3, 'ревизия читается из найденного файла');
    assert.equal(record.state, 'portal', 'контракт и два участника — портал');
    assert.equal(record.error, undefined, 'ошибки нет');
  } finally { rmrf(h.base); }
});

/* ==========================================================================
 * 2. Контракт назван по-своему: по маске, источник legacy
 * ========================================================================== */
test('2: contract-folder-1.md без contract.md найден по маске как legacy', () => {
  const h = host('legacy');
  try {
    fs.writeFileSync(path.join(h.box, 'contract-folder-1.md'), 'Format: dsh-exchange/1-contract\nRev: 5\nInitiator: structure\n');
    const record = recordOf(h);
    assert.equal(record.hasContract, true, 'контракт найден по факту');
    assert.equal(record.contractName, 'contract-folder-1.md', 'названо найденное имя');
    assert.equal(record.contractSource, 'legacy', 'найденное по маске — legacy, не объявлено');
    assert.match(String(record.contractReason), /^found: contract-folder-1\.md$/u, 'причина называет имя');
    assert.equal(record.contractRev, 5, 'ревизия из legacy-контракта');
    assert.equal(record.state, 'portal', 'живой контракт не даёт draft');
  } finally { rmrf(h.base); }
});

test('2b: имя в другом регистре (CONTRACT-exchange-delivery.md) тоже находится', () => {
  const h = host('legacy-case');
  try {
    fs.writeFileSync(path.join(h.box, 'CONTRACT-exchange-delivery.md'), 'Format: dsh-exchange/1-contract\nInitiator: structure\n');
    const record = recordOf(h);
    assert.equal(record.hasContract, true, 'регистр имени не важен');
    assert.equal(record.contractName, 'CONTRACT-exchange-delivery.md', 'имя сохранено как на диске');
    assert.equal(record.contractSource, 'legacy', 'источник — маска, а не объявление');
  } finally { rmrf(h.base); }
});

/* ==========================================================================
 * 3. Объявленное имя важнее найденного по имени
 * ========================================================================== */
test('3: объявленный exchange.contract важнее contract.md и маски — declared', () => {
  const h = host('declared');
  try {
    fs.writeFileSync(path.join(h.box, 'exchange.contract'), 'Format: dsh-exchange/1-contract\nRev: 7\nInitiator: structure\n');
    fs.writeFileSync(path.join(h.box, 'contract.md'), 'Format: dsh-exchange/1-contract\nRev: 1\nInitiator: structure\n');
    fs.writeFileSync(path.join(h.box, 'contract-other.md'), 'Format: dsh-exchange/1-contract\nRev: 2\nInitiator: structure\n');
    const record = recordOf(h, { exchange: { threads: ['critic-report'], contract: 'exchange.contract' } });
    assert.equal(record.contractName, 'exchange.contract', 'объявленное имя победило');
    assert.equal(record.contractSource, 'declared', 'источник — объявление папки');
    assert.equal(record.contractRev, 7, 'содержимое взято из объявленного файла');
    assert.equal(record.state, 'portal', 'портал как при любом живом контракте');
  } finally { rmrf(h.base); }
});

/* ==========================================================================
 * 4. Контракта нет: false объяснено причиной
 * ========================================================================== */
test('4: нет контракта — hasContract false и contractReason missing, state draft', () => {
  const h = host('missing');
  try {
    const record = recordOf(h);
    assert.equal(record.hasContract, false, 'контракта нет');
    assert.equal(record.contractName, '', 'имени нет');
    assert.equal(record.contractSource, '', 'источника нет');
    assert.equal(record.contractReason, 'missing', 'причина названа словом');
    assert.equal(record.state, 'draft', 'без контракта обмена ещё не было');
    assert.equal(record.warnings, undefined, 'при двух участниках предупреждения нет');
  } finally { rmrf(h.base); }
});

/* ==========================================================================
 * 5. Полуобъявленная папка: предупреждение, не ошибка
 * ========================================================================== */
test('5: папка без контракта с одним участником — предупреждение half-declared', () => {
  const h = host('half');
  try {
    fs.mkdirSync(path.join(h.structure, 'coordination'), { recursive: true });
    const record = recordOf(h, {
      participants: ['structure'],
      box: { path: 'coordination', root: 'workspace' },
    });
    assert.equal(record.error, undefined, 'скан не упал и ошибки не выдал');
    assert.equal(record.state, 'draft', 'state не изменился');
    assert.equal(record.hasContract, false, 'контракта действительно нет');
    assert.ok(Array.isArray(record.warnings) && record.warnings.length === 1, 'ровно одно предупреждение');
    const warning = record.warnings[0];
    assert.equal(warning.code, 'half-declared', 'код предупреждения назван');
    assert.equal(warning.id, 'folder-1', 'идентификатор папки назван');
    assert.match(String(warning.hint), /contract\.md/u, 'подсказка называет, какой файл положить');
    assert.match(String(warning.hint), /участник/u, 'подсказка называет, кого объявить');
  } finally { rmrf(h.base); }
});

/* ==========================================================================
 * 6. Ветки: объединение объявленных и фактических, счётчики по объединению
 * ========================================================================== */
test('6: ветка на диске не объявлена — disk и в счётчиках; объявленная и существующая — both', () => {
  const h = host('threads');
  try {
    fs.writeFileSync(path.join(h.box, 'contract.md'), 'Format: dsh-exchange/1-contract\nRev: 1\nInitiator: structure\n');
    /* Объявлены две ветки: одна только в объявлении, вторая есть и на диске (регистр разный). */
    for (const name of ['both-thread', 'disk-only']) fs.mkdirSync(path.join(h.box, 'threads', name), { recursive: true });
    fs.writeFileSync(path.join(h.box, 'threads', 'disk-only', '01--structure.md'), head('structure', 'workflow', 'disk-only'));
    fs.writeFileSync(path.join(h.box, 'threads', 'both-thread', '01--structure.md'), head('structure', 'workflow', 'both-thread'));

    const record = recordOf(h, { exchange: { threads: ['declared-only', 'Both-Thread'] } });
    assert.equal(record.threadCount, 3, 'счётчик веток — по объединению');
    assert.deepEqual(record.threads.map((row) => row.name), ['declared-only', 'Both-Thread', 'disk-only'],
      'перечень — объявленные, затем найденные на диске');
    assert.deepEqual(record.threads.map((row) => row.source), ['declared', 'both', 'disk'],
      'источник каждой ветки назван');

    const diskThread = record.threads.find((row) => row.name === 'disk-only');
    assert.equal(diskThread.letters, 1, 'письмо из необъявленной ветки посчитано');
    assert.equal(diskThread.outgoing, 1, 'исходящее в необъявленной ветке посчитано');
    assert.equal(diskThread.incoming, 0, 'входящих в ней нет');

    const bothThread = record.threads.find((row) => row.name === 'Both-Thread');
    assert.equal(bothThread.letters, 1, 'письмо в объявленной и существующей ветке посчитано');
    assert.equal(bothThread.source, 'both', 'на диске и в объявлении — both');

    const declaredThread = record.threads.find((row) => row.name === 'declared-only');
    assert.equal(declaredThread.source, 'declared', 'только объявлена');
    assert.equal(declaredThread.letters, 0, 'писем в ней нет');

    assert.equal(record.outgoing, 2, 'общие счётчики папки включают необъявленную ветку');
    assert.equal(record.incoming, 0, 'входящих нет');
  } finally { rmrf(h.base); }
});

/* ------------------------------------------------------------------ итог */
if (failures.length > 0) {
  for (const failure of failures) {
    console.log('FAIL ' + failure.name);
    console.log(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  process.exit(1);
}
console.log('EXCHANGE CONTRACT DISCOVERY TEST OK: ' + passed + '/' + passed);
