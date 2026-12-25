#!/usr/bin/env node
/**
 * 0767 — duplicate-box: один ящик — одна папка.
 *
 * Проверяет запрет дубликата box до записи: add/update/contract/accept/join
 * отвечают 409 duplicate-box со списком папок, занятым путём и свободным
 * кандидатом; структура, контракт и письма не меняются. Исправляющий update
 * и remove проходят, после них resolveBoxes/scanExchange дубликата не видят.
 * Отдельно — обычные уникальные сценарии, shared против workspace и кандидат,
 * не совпадающий с занятым ящиком.
 *
 * Только временные каталоги os.tmpdir() с префиксом pg-0767-, HOME не
 * подменяется, живое ~/.dsh и чужие воркспейсы не читаются.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0767-'));
const STORE = path.join(BASE, 'store');
fs.mkdirSync(STORE, { recursive: true });
const previousStore = process.env.DSH_PROJECT_GRAPH_STORE;
process.env.DSH_PROJECT_GRAPH_STORE = STORE;

let api;
let boxes;
let obligations;
try {
  api = await import('../lib/api.js');
  boxes = await import('../lib/boxes.js');
  obligations = await import('../lib/obligations.js');
} catch (error) {
  fs.rmSync(BASE, { recursive: true, force: true });
  if (previousStore === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
  else process.env.DSH_PROJECT_GRAPH_STORE = previousStore;
  throw error;
}

let passed = 0;
const failures = [];
function test(name, body) {
  try {
    body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

function newCase(tag) {
  const dir = fs.mkdtempSync(path.join(BASE, 'case-' + tag + '-'));
  const root = path.join(dir, 'ws-structure');
  const workflow = path.join(dir, 'ws-workflow');
  const school = path.join(dir, 'ws-school');
  for (const item of [path.join(root, 'structure'), workflow, school]) {
    fs.mkdirSync(item, { recursive: true });
  }
  return { dir, root, workflow, school };
}

function runtimeOf(c, over = {}) {
  return api.createGraphRuntime({
    roots: [c.root, c.workflow, c.school],
    participants: { structure: c.root, workflow: c.workflow, school: c.school },
    me: 'structure',
    runsDir: path.join(c.dir, 'runs'),
    ...over,
  });
}

function writeStructure(root, folders) {
  fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
  fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
    version: 1,
    nodes: [{ id: 'coordinator', role: 'координатор' }],
    edges: [],
    folders,
  }, null, 2) + '\n');
}

function graphFile(root) {
  return path.join(root, 'structure', 'graph.json');
}

function folder(id, box, over = {}) {
  return {
    id,
    box,
    exchange: { threads: ['critic-report'], contract: 'contract-' + id + '.md' },
    participants: ['structure', 'workflow'],
    orchestrator: 'coordinator',
    ...over,
  };
}

const workspaceBox = (boxPath = 'coordination') => ({ path: boxPath, root: 'workspace' });
const sharedBox = (boxPath = 'coordination') => ({ path: boxPath, root: 'shared' });

function contractText(dir, rev = 1, invited = ['workflow']) {
  return [
    'Format: dsh-exchange/1-contract',
    'Portal: ' + dir.split(path.sep).join('/'),
    'Rev: ' + rev,
    'Initiator: structure',
    'Invited: ' + invited.join(', '),
    'Created: 2026-12-22T10:00+03:00',
    '',
  ].join('\n');
}

function putBox(dir, files = {}) {
  fs.mkdirSync(dir, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), text);
  }
}

function snapshot(dir) {
  const out = {};
  const walk = (current, rel) => {
    if (!fs.existsSync(current)) return;
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const key = rel ? rel + '/' + entry.name : entry.name;
      if (entry.isDirectory()) walk(full, key);
      else out[key] = fs.readFileSync(full, 'utf8');
    }
  };
  walk(dir, '');
  return out;
}

function assertDuplicate(result, folderIds, occupiedPath) {
  assert.equal(result.status, 409, JSON.stringify(result));
  assert.equal(result.code, 'duplicate-box', JSON.stringify(result));
  assert.deepEqual([...result.folderIds].sort(), [...folderIds].sort(), 'названы обе папки: ' + JSON.stringify(result));
  assert.equal(path.resolve(result.path), path.resolve(occupiedPath), 'занятый ящик назван');
  assert.ok(Array.isArray(result.candidates) && result.candidates.length > 0, 'кандидаты названы');
  assert.ok(result.candidates.some((item) => path.resolve(item) === path.resolve(occupiedPath)), 'кандидат = занятый путь');
  assert.ok(result.freeBox && typeof result.freeBox.path === 'string' && result.freeBox.path, 'свободный box назван: ' + JSON.stringify(result));
  assert.ok(result.freeBox.root === 'workspace' || result.freeBox.root === 'shared', 'корень кандидата назван');
  assert.ok(result.freePath && path.resolve(result.freePath) !== path.resolve(occupiedPath), 'свободный путь не совпадает с занятым');
  assert.equal(typeof result.error, 'string');
  assert.ok(result.error.length > 0, 'ошибка объяснена');
  assert.equal(typeof result.fix, 'string');
  assert.ok(result.fix.length > 0, 'рецепт назван');
}

function noDuplicateProblem(root) {
  const resolved = boxes.resolveBoxes({ root });
  assert.equal(resolved.problems.some((item) => item.code === 'duplicate-box'), false,
    'resolveBoxes не даёт duplicate-box: ' + JSON.stringify(resolved.problems));
  for (const row of resolved.boxes) assert.notEqual(row.status, 'error', 'ящик без ошибки: ' + JSON.stringify(row));
  const scan = obligations.scanExchange({ root });
  assert.equal((scan.problems || []).some((item) => item.code === 'duplicate-box'), false,
    'сканер не даёт duplicate-box: ' + JSON.stringify(scan.problems));
}

try {
  test('add: занятый box → 409 duplicate-box, структура/контракт/письма не тронуты', () => {
    const c = newCase('add');
    try {
      const box = path.join(c.root, 'coordination');
      putBox(box, { 'contract-folder-1.md': contractText(box) });
      writeStructure(c.root, [folder('folder-1', workspaceBox())]);
      const runtime = runtimeOf(c);
      const beforeGraph = fs.readFileSync(graphFile(c.root));
      const beforeBox = snapshot(box);
      const result = api.saveFolder(runtime, c.root, 'add', {
        folder: {
          id: 'folder-2',
          box: workspaceBox(),
          exchange: { threads: ['critic-report'], contract: 'contract-folder-2.md' },
          participants: ['structure', 'workflow'],
          orchestrator: 'coordinator',
        },
      });
      assertDuplicate(result, ['folder-1', 'folder-2'], box);
      assert.equal(result.freeBox.path, 'coordination-folder-2');
      assert.equal(result.freeBox.root, 'workspace');
      assert.equal(path.resolve(result.freePath), path.resolve(c.root, 'coordination-folder-2'));
      assert.equal(result.freeBox.path, 'coordination-folder-2');
      assert.ok(fs.readFileSync(graphFile(c.root)).equals(beforeGraph), 'файл структуры байт-в-байт');
      assert.deepEqual(snapshot(box), beforeBox, 'контракт и письма не изменились');
      assert.equal(fs.existsSync(path.join(box, 'contract-folder-2.md')), false, 'нового контракта нет');
    } finally {
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
  });

  test('update: перенос папки на занятый box → 409 до записи', () => {
    const c = newCase('update');
    try {
      const occupied = path.join(c.root, 'coordination');
      const own = path.join(c.root, 'other-box');
      putBox(occupied, { 'contract-folder-1.md': contractText(occupied) });
      putBox(own, { 'contract-folder-2.md': contractText(own) });
      writeStructure(c.root, [folder('folder-1', workspaceBox()), folder('folder-2', workspaceBox('other-box'))]);
      const runtime = runtimeOf(c);
      const beforeGraph = fs.readFileSync(graphFile(c.root));
      const beforeOccupied = snapshot(occupied);
      const beforeOwn = snapshot(own);
      const result = api.saveFolder(runtime, c.root, 'update', {
        folder: {
          id: 'folder-2',
          box: workspaceBox(),
          exchange: { threads: ['critic-report'], contract: 'contract-folder-2.md' },
          participants: ['structure', 'workflow'],
          orchestrator: 'coordinator',
        },
      });
      assertDuplicate(result, ['folder-1', 'folder-2'], occupied);
      assert.equal(result.freeBox.path, 'coordination-folder-2');
      assert.ok(fs.readFileSync(graphFile(c.root)).equals(beforeGraph), 'структура не изменилась');
      assert.deepEqual(snapshot(occupied), beforeOccupied, 'занятый ящик не изменился');
      assert.deepEqual(snapshot(own), beforeOwn, 'свой ящик папки не изменился');
    } finally {
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
  });

  test('два разных имени контракта в одном ящике — отказ duplicate-box', () => {
    const c = newCase('contracts');
    try {
      const box = path.join(c.root, 'coordination');
      putBox(box, { 'contract-folder-1.md': contractText(box) });
      writeStructure(c.root, [folder('folder-1', workspaceBox())]);
      const runtime = runtimeOf(c);
      const beforeGraph = fs.readFileSync(graphFile(c.root));
      const result = api.saveFolder(runtime, c.root, 'add', {
        folder: {
          id: 'folder-2',
          box: workspaceBox(),
          exchange: { threads: ['critic-report'], contract: 'contract-other-name.md' },
          participants: ['structure', 'workflow'],
          orchestrator: 'coordinator',
        },
      });
      assertDuplicate(result, ['folder-1', 'folder-2'], box);
      assert.notEqual(result.code, 'contract-name-taken', 'разные имена контрактов не легализуют дубль');
      assert.ok(fs.readFileSync(graphFile(c.root)).equals(beforeGraph), 'структура не изменилась');
    } finally {
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
  });

  test('contract: существующий дубликат → 409 до переписывания контракта и приглашений', () => {
    const c = newCase('contract');
    try {
      const box = path.join(c.root, 'coordination');
      putBox(box, {
        'contract-folder-1.md': contractText(box, 1),
        'contract-folder-2.md': contractText(box, 1),
        'threads/critic-report/2026-12-22T10-00+03-00--structure--01.md': 'старое письмо\n',
      });
      writeStructure(c.root, [folder('folder-1', workspaceBox()), folder('folder-2', workspaceBox())]);
      const runtime = runtimeOf(c);
      const beforeGraph = fs.readFileSync(graphFile(c.root));
      const beforeBox = snapshot(box);
      for (const id of ['folder-1', 'folder-2']) {
        const result = api.saveFolder(runtime, c.root, 'contract', { id });
        assertDuplicate(result, ['folder-1', 'folder-2'], box);
      }
      assert.ok(fs.readFileSync(graphFile(c.root)).equals(beforeGraph), 'структура не изменилась');
      assert.deepEqual(snapshot(box), beforeBox, 'контракты и письма не изменились');
      assert.match(fs.readFileSync(path.join(box, 'contract-folder-1.md'), 'utf8'), /^Rev: 1$/mu);
      assert.match(fs.readFileSync(path.join(box, 'contract-folder-2.md'), 'utf8'), /^Rev: 1$/mu);
    } finally {
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
  });

  test('accept: существующий дубликат → 409 без квитанции', () => {
    const c = newCase('accept');
    try {
      const box = path.join(c.root, 'coordination');
      putBox(box, {
        'contract-folder-1.md': contractText(box, 1),
        'contract-folder-2.md': contractText(box, 1),
      });
      writeStructure(c.root, [folder('folder-1', workspaceBox()), folder('folder-2', workspaceBox())]);
      const runtime = runtimeOf(c);
      const beforeGraph = fs.readFileSync(graphFile(c.root));
      const beforeBox = snapshot(box);
      const result = api.saveFolder(runtime, c.root, 'accept', { id: 'folder-1' });
      assertDuplicate(result, ['folder-1', 'folder-2'], box);
      assert.ok(fs.readFileSync(graphFile(c.root)).equals(beforeGraph), 'структура не изменилась');
      assert.deepEqual(snapshot(box), beforeBox, 'квитанция не записана');
    } finally {
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
  });

  test('join: box занят (новая папка первая в resolveBoxes) → 409 без записи', () => {
    const c = newCase('join');
    try {
      const box = path.join(c.root, 'coordination');
      putBox(box, { 'contract-folder-1.md': contractText(box) });
      writeStructure(c.root, [folder('folder-1', workspaceBox())]);
      const runtime = runtimeOf(c);
      const beforeGraph = fs.readFileSync(graphFile(c.root));
      const beforeBox = snapshot(box);
      const result = api.saveFolder(runtime, c.root, 'join', {
        id: 'folder-2',
        box,
        participants: ['structure', 'workflow'],
        orchestrator: 'coordinator',
        contract: 'contract-folder-2.md',
      });
      assertDuplicate(result, ['folder-1', 'folder-2'], box);
      assert.equal(result.freeBox.path, 'coordination-folder-2');
      assert.equal(result.freeBox.root, 'workspace');
      assert.ok(fs.readFileSync(graphFile(c.root)).equals(beforeGraph), 'структура не изменилась');
      assert.deepEqual(snapshot(box), beforeBox, 'квитанция не записана');
      const backups = fs.readdirSync(path.join(c.root, 'structure')).filter((name) => /\.bak-/u.test(name));
      assert.deepEqual(backups, [], 'backup без записи не создан');
    } finally {
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
  });

  test('join: дубль среди существующих папок тоже 409, хотя новый box свободен', () => {
    const c = newCase('join-legacy');
    try {
      const occupied = path.join(c.root, 'coordination');
      const fresh = path.join(c.root, 'other-box');
      putBox(occupied, {
        'contract-folder-1.md': contractText(occupied, 1),
        'contract-folder-2.md': contractText(occupied, 1),
      });
      putBox(fresh, { 'contract-folder-3.md': contractText(fresh, 1) });
      writeStructure(c.root, [folder('folder-1', workspaceBox()), folder('folder-2', workspaceBox())]);
      const runtime = runtimeOf(c);
      const beforeGraph = fs.readFileSync(graphFile(c.root));
      const beforeFresh = snapshot(fresh);
      const result = api.saveFolder(runtime, c.root, 'join', {
        id: 'folder-3',
        box: fresh,
        participants: ['structure', 'workflow'],
        orchestrator: 'coordinator',
        contract: 'contract-folder-3.md',
      });
      assertDuplicate(result, ['folder-1', 'folder-2'], occupied);
      assert.equal(result.folderIds.includes('folder-3'), false, 'новый box в дубль не входит');
      assert.ok(fs.readFileSync(graphFile(c.root)).equals(beforeGraph), 'структура не изменилась');
      assert.deepEqual(snapshot(fresh), beforeFresh, 'квитанция не записана');
    } finally {
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
  });

  test('исправляющий update на свободный box проходит и снимает duplicate-box', () => {
    const c = newCase('repair');
    try {
      const occupied = path.join(c.root, 'coordination');
      const own = path.join(c.root, 'other-box');
      putBox(occupied, {
        'contract-folder-1.md': contractText(occupied, 1),
        'contract-folder-2.md': contractText(occupied, 1),
      });
      putBox(own, { 'contract-folder-2.md': contractText(own, 1) });
      writeStructure(c.root, [folder('folder-1', workspaceBox()), folder('folder-2', workspaceBox())]);
      assert.ok(boxes.resolveBoxes({ root: c.root }).problems.some((item) => item.code === 'duplicate-box'),
        'исходная структура диагностируется как duplicate-box');
      assert.ok((obligations.scanExchange({ root: c.root }).problems || [])
        .some((item) => item.code === 'duplicate-box'), 'checker видит duplicate-box до исправления');
      const runtime = runtimeOf(c);
      const result = api.saveFolder(runtime, c.root, 'update', {
        folder: {
          id: 'folder-2',
          box: workspaceBox('other-box'),
          exchange: { threads: ['critic-report'], contract: 'contract-folder-2.md' },
          participants: ['structure', 'workflow'],
          orchestrator: 'coordinator',
        },
      });
      assert.equal(result.status, 200, JSON.stringify(result));
      const document = JSON.parse(fs.readFileSync(graphFile(c.root), 'utf8'));
      assert.deepEqual(document.folders.find((item) => item.id === 'folder-2').box, workspaceBox('other-box'));
      noDuplicateProblem(c.root);
    } finally {
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
  });

  test('remove проходит на структуре с дубликатом и снимает диагностику', () => {
    const c = newCase('remove');
    try {
      const occupied = path.join(c.root, 'coordination');
      putBox(occupied, {
        'contract-folder-1.md': contractText(occupied, 1),
        'contract-folder-2.md': contractText(occupied, 1),
      });
      writeStructure(c.root, [folder('folder-1', workspaceBox()), folder('folder-2', workspaceBox())]);
      const runtime = runtimeOf(c);
      const result = api.saveFolder(runtime, c.root, 'remove', { id: 'folder-2' });
      assert.equal(result.status, 200, JSON.stringify(result));
      assert.equal(result.removed, 'folder-2');
      const document = JSON.parse(fs.readFileSync(graphFile(c.root), 'utf8'));
      assert.deepEqual(document.folders.map((item) => item.id), ['folder-1']);
      noDuplicateProblem(c.root);
    } finally {
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
  });

  test('обычные уникальные add/update/contract/join работают', () => {
    const c = newCase('unique');
    try {
      writeStructure(c.root, []);
      const runtime = runtimeOf(c);
      const added = api.saveFolder(runtime, c.root, 'add', {
        folder: {
          id: 'folder-1',
          box: workspaceBox(),
          exchange: { threads: ['critic-report'], contract: 'contract-folder-1.md' },
          participants: ['structure', 'workflow'],
          orchestrator: 'coordinator',
        },
      });
      assert.equal(added.status, 200, JSON.stringify(added));
      assert.equal(added.contract.rev, 1);
      const updated = api.saveFolder(runtime, c.root, 'update', {
        folder: {
          id: 'folder-1',
          box: workspaceBox(),
          exchange: { threads: ['critic-report'], contract: 'contract-folder-1.md' },
          participants: ['structure', 'workflow'],
          orchestrator: 'coordinator',
          brief: 'уникальный ящик',
        },
      });
      assert.equal(updated.status, 200, JSON.stringify(updated));
      const contracted = api.saveFolder(runtime, c.root, 'contract', { id: 'folder-1' });
      assert.equal(contracted.status, 200, JSON.stringify(contracted));
      assert.equal(contracted.contract.rev, 2, 'ревизия контракта выросла');
      noDuplicateProblem(c.root);

      const workflowRuntime = api.createGraphRuntime({
        roots: [c.workflow, c.root],
        participants: { structure: c.root, workflow: c.workflow },
        me: 'workflow',
        runsDir: path.join(c.dir, 'runs-workflow'),
      });
      writeStructure(c.workflow, []);
      const workflowBox = path.join(c.workflow, 'coordination');
      putBox(workflowBox, { 'contract-folder-1.md': contractText(workflowBox, 1) });
      const joined = api.saveFolder(workflowRuntime, c.workflow, 'join', {
        id: 'folder-1',
        box: workflowBox,
        participants: ['structure', 'workflow'],
        orchestrator: 'coordinator',
        contract: 'contract-folder-1.md',
      });
      assert.equal(joined.status, 200, JSON.stringify(joined));
      assert.ok(joined.receipt, 'квитанция join записана');
      const wfDocument = JSON.parse(fs.readFileSync(graphFile(c.workflow), 'utf8'));
      assert.deepEqual(wfDocument.folders.map((item) => item.id), ['folder-1']);
      noDuplicateProblem(c.workflow);
    } finally {
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
  });

  test('shared и workspace различаются; дубль shared → 409 с кандидатом root: shared', () => {
    const c = newCase('shared');
    try {
      const ownBox = path.join(c.root, 'coordination');
      putBox(ownBox, { 'contract-folder-1.md': contractText(ownBox) });
      writeStructure(c.root, [folder('folder-1', workspaceBox())]);
      const runtime = runtimeOf(c);
      const shared = api.saveFolder(runtime, c.root, 'add', {
        folder: {
          id: 'folder-2',
          box: sharedBox(),
          exchange: { threads: ['critic-report'], contract: 'contract-folder-2.md' },
          participants: ['structure', 'workflow'],
          orchestrator: 'coordinator',
        },
      });
      assert.equal(shared.status, 200, JSON.stringify(shared));
      const resolved = boxes.resolveBoxes({ root: c.root });
      assert.equal(resolved.problems.some((item) => item.code === 'duplicate-box'), false);
      const ownRow = resolved.boxes.find((item) => item.folderId === 'folder-1');
      const sharedRow = resolved.boxes.find((item) => item.folderId === 'folder-2');
      assert.equal(path.resolve(ownRow.path), path.resolve(ownBox), 'workspace-ящик внутри воркспейса');
      assert.equal(path.resolve(sharedRow.path), path.resolve(c.dir, 'coordination'), 'shared-ящик от общего корня');
      assert.notEqual(path.resolve(ownRow.path), path.resolve(sharedRow.path), 'shared и workspace не склеены');

      const sharedDir = path.join(c.dir, 'coordination');
      const beforeGraph = fs.readFileSync(graphFile(c.root));
      const beforeShared = snapshot(sharedDir);
      const duplicate = api.saveFolder(runtime, c.root, 'add', {
        folder: {
          id: 'folder-3',
          box: sharedBox(),
          exchange: { threads: ['critic-report'], contract: 'contract-folder-3.md' },
          participants: ['structure', 'workflow'],
          orchestrator: 'coordinator',
        },
      });
      assertDuplicate(duplicate, ['folder-2', 'folder-3'], sharedDir);
      assert.equal(duplicate.freeBox.root, 'shared');
      assert.equal(duplicate.freeBox.path, 'coordination-folder-3');
      assert.equal(path.resolve(duplicate.freePath), path.resolve(c.dir, 'coordination-folder-3'));
      assert.notEqual(path.resolve(duplicate.freePath), path.resolve(sharedDir));
      assert.notEqual(path.resolve(duplicate.freePath), path.resolve(ownBox));
      assert.ok(fs.readFileSync(graphFile(c.root)).equals(beforeGraph), 'структура не изменилась');
      assert.deepEqual(snapshot(sharedDir), beforeShared, 'shared-ящик не изменился');
    } finally {
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
  });

  test('свободный кандидат обходит занятый ящик и не совпадает с чужим путём', () => {
    const c = newCase('free');
    try {
      const box = path.join(c.root, 'coordination');
      const takenCandidate = path.join(c.root, 'coordination-folder-2');
      putBox(takenCandidate, { 'contract-folder-3.md': contractText(takenCandidate) });
      writeStructure(c.root, [
        folder('folder-1', workspaceBox()),
        folder('folder-3', workspaceBox('coordination-folder-2')),
      ]);
      const runtime = runtimeOf(c);
      const result = api.saveFolder(runtime, c.root, 'add', {
        folder: {
          id: 'folder-2',
          box: workspaceBox(),
          exchange: { threads: ['critic-report'], contract: 'contract-folder-2.md' },
          participants: ['structure', 'workflow'],
          orchestrator: 'coordinator',
        },
      });
      assertDuplicate(result, ['folder-1', 'folder-2'], box);
      assert.equal(result.freeBox.path, 'coordination-folder-2-2', 'занятый кандидат пропущен');
      assert.equal(path.resolve(result.freePath), path.resolve(c.root, 'coordination-folder-2-2'));
      const occupied = [
        path.resolve(box),
        path.resolve(takenCandidate),
      ];
      assert.equal(occupied.includes(path.resolve(result.freePath)), false, 'кандидат не занят другой папкой');
      assert.equal(fs.existsSync(result.freePath), false, 'свободный кандидат ещё не создан');
      const helper = boxes.freeBoxForFolder({
        root: c.root,
        folders: [
          folder('folder-1', workspaceBox()),
          folder('folder-3', workspaceBox('coordination-folder-2')),
          folder('folder-2', workspaceBox()),
        ],
        folderId: 'folder-2',
      });
      assert.equal(helper.path, 'coordination-folder-2-2', 'helper тоже обходит занятый путь');
      assert.equal(helper.root, 'workspace');
    } finally {
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
  });

  test('duplicateBoxProblem: уникальный набор — null, дубль — структурированная ошибка', () => {
    const c = newCase('helper');
    try {
      const unique = [
        folder('folder-1', workspaceBox()),
        folder('folder-2', workspaceBox('other-box')),
      ];
      assert.equal(boxes.duplicateBoxProblem({ root: c.root, folders: unique, folderId: 'folder-2' }), null);
      const duplicate = boxes.duplicateBoxProblem({
        root: c.root,
        folders: [folder('folder-1', workspaceBox()), folder('folder-2', workspaceBox())],
        folderId: 'folder-2',
      });
      assert.ok(duplicate, 'дубль найден');
      assert.equal(duplicate.code, 'duplicate-box');
      assert.deepEqual([...duplicate.folderIds].sort(), ['folder-1', 'folder-2']);
      assert.equal(path.resolve(duplicate.path), path.resolve(c.root, 'coordination'));
      assert.equal(duplicate.freeBox.path, 'coordination-folder-2');
      assert.equal(duplicate.freeBox.root, 'workspace');
    } finally {
      fs.rmSync(c.dir, { recursive: true, force: true });
    }
  });
} finally {
  fs.rmSync(BASE, { recursive: true, force: true });
  if (previousStore === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
  else process.env.DSH_PROJECT_GRAPH_STORE = previousStore;
}

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('FOLDER DUPLICATE BOX TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
