/**
 * 0613: вступление в папку вынесено из lib/api.js в lib/api/exchange-folders.js.
 * Тест держит: (а) импорт, функции, отсутствие api.joinFolder и регистрацию
 * deps; (б) api.js ≤ 2800, модуль ≤ 800; (в) в api.js нет тел перенесённых
 * функций; (г) нормализацию путей и свободные id. Провал даёт exit 1;
 * работает и под node --test.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as api from '../lib/api.js';
import * as folders from '../lib/api/exchange-folders.js';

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
const API_FILE = fileURLToPath(new URL('../lib/api.js', import.meta.url));
const MODULE_FILE = fileURLToPath(new URL('../lib/api/exchange-folders.js', import.meta.url));
const lineCount = (file) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').length;
/* Имена, тела которых перенесены. В api.js их объявлений быть не должно. */
const MOVED = (
  'ownFolderAnswer hasAnyReceipt invitationLetters boxDeclarationFor normalizeDeclaredBoxPath '
  + 'normalizeDeclaredBoxRoot sameParticipantSet folderIdConflict freeFolderIds backupStamp joinFolder'
).split(' ');

test('а: модуль импортируется и отдаёт функции', () => {
  for (const name of ['joinFolder', 'ownFolderAnswer', 'invitationLetters', 'freeFolderIds',
    'normalizeDeclaredBoxPath', 'normalizeDeclaredBoxRoot', 'setExchangeFoldersDeps']) {
    assert.equal(typeof folders[name], 'function', 'экспорт ' + name);
  }
  assert.equal(api.joinFolder, undefined, 'api.js не публикует joinFolder');
});

test('а: регистрация помощников исполнена при загрузке api.js', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0613-deps-'));
  try {
    /* ownFolderAnswer идёт в messageFiles: без deps — понятная ошибка. */
    assert.equal(folders.ownFolderAnswer(dir, 'alpha', 'contract.md'), null, 'пустой ящик — нет ответа');
    assert.equal(folders.hasAnyReceipt(dir, 'alpha'), false, 'пустой ящик — нет квитанции');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('б: lib/api.js ≤ 2800 строк, модуль ≤ 800', () => {
  const apiLines = lineCount(API_FILE);
  const moduleLines = lineCount(MODULE_FILE);
  assert.ok(apiLines <= 2800, 'lib/api.js: ' + apiLines + ' строк (потолок 2800)');
  assert.ok(moduleLines <= 800, 'вступление: ' + moduleLines + ' строк (потолок 800)');
});

test('в: в lib/api.js нет тел перенесённых функций', () => {
  const source = fs.readFileSync(API_FILE, 'utf8');
  for (const name of MOVED) {
    const declaration = new RegExp('function\\s+' + name + '\\s*\\(', 'u');
    assert.doesNotMatch(source, declaration, 'api.js не содержит тела ' + name);
  }
  assert.match(source, /from '\.\/api\/exchange-folders\.js'/u, 'модуль импортируется в api.js');
  assert.match(source, /setExchangeFoldersDeps\(\{/u, 'регистрация исполнена');
});

test('г: normalizeDeclaredBoxPath нормализует образцы путей', () => {
  assert.equal(folders.normalizeDeclaredBoxPath(' ./coordination\\mail/ '), 'coordination/mail',
    'обратные слэши, ведущий «./» и хвостовой «/» сняты');
  assert.equal(folders.normalizeDeclaredBoxPath('coordination/mail'), 'coordination/mail', 'ровный путь');
  assert.equal(folders.normalizeDeclaredBoxPath(''), '', 'пусто — пусто');
  assert.equal(folders.normalizeDeclaredBoxPath(null), '', 'не строка — пусто');
});

test('г: normalizeDeclaredBoxRoot по умолчанию shared', () => {
  assert.equal(folders.normalizeDeclaredBoxRoot('workspace'), 'workspace');
  assert.equal(folders.normalizeDeclaredBoxRoot(' Workspace '), 'workspace', 'регистр и пробелы');
  assert.equal(folders.normalizeDeclaredBoxRoot('shared'), 'shared');
  assert.equal(folders.normalizeDeclaredBoxRoot('other'), 'shared', 'неизвестное — shared');
  assert.equal(folders.normalizeDeclaredBoxRoot(undefined), 'shared');
});

test('г: freeFolderIds на занятых идентификаторах отдаёт свободный', () => {
  const taken = [{ id: 'folder-1' }, { id: 'folder-2' }];
  const free = folders.freeFolderIds(taken, 'folder-1');
  assert.ok(free.length > 0, 'есть свободный id');
  assert.equal(free[0], 'folder-3', 'следующий за занятым');
  for (const id of free) {
    assert.ok(!taken.some((item) => item.id === id), 'свободный не занят: ' + id);
  }
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('API EXCHANGE FOLDERS ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
