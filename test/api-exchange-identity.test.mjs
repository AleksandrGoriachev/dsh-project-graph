/**
 * 0612: опознание участников обмена вынесено из lib/api.js в
 * lib/api/exchange-identity.js. Тест держит: (а) импорт, функции, тот же объект
 * cascadeFolderRemoval и регистрацию deps; (б) api.js ≤ 3450, модуль ≤ 1000;
 * (в) в api.js нет тел перенесённых функций; (г) localStamp с поясом,
 * contractNameOf и readContractFields на образце контракта папки.
 * Провал даёт exit 1; работает и под node --test.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as api from '../lib/api.js';
import * as identity from '../lib/api/exchange-identity.js';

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
const IDENTITY_FILE = fileURLToPath(new URL('../lib/api/exchange-identity.js', import.meta.url));
const lineCount = (file) => fs.readFileSync(file, 'utf8').trimEnd().split('\n').length;
/* Имена, тела которых перенесены. В api.js их объявлений быть не должно. */
const MOVED = (
  'localStamp contractText readContractFields contractNameOf registryRowFor storedFolderPaths '
  + 'canonicalDeclaredFolderPaths folderParticipantPaths exchangeMemberRows warningParticipantMap '
  + 'exchangeUnresolvedWarnings sameExchangePath declaredExchangePaths exchangeSelfRow '
  + 'similarParticipantLabels prepareMailBranch folderContractBox freeContractName contractNameClash '
  + 'folderBoxDir cascadeFolderRemoval folderContractTarget sideIdentity workspaceLabel identityWarnings '
  + 'declaredThreadOf firstThreadOf exchangeThreadsOf letterThreadOf boxLabelsFor letterAddressesFor '
  + 'invitationThreadOf writeReceipt receiptSession readLetterHead ownReceipts normalizeLetterRef'
).split(' ');

test('а: модуль импортируется и отдаёт функции', () => {
  for (const name of ['localStamp', 'contractNameOf', 'readContractFields', 'setExchangeIdentityDeps']) {
    assert.equal(typeof identity[name], 'function', 'экспорт ' + name);
  }
});

test('а: api.js экспортирует тот же cascadeFolderRemoval', () => {
  assert.equal(typeof api.cascadeFolderRemoval, 'function', 'публичный экспорт api.js');
  assert.equal(api.cascadeFolderRemoval, identity.cascadeFolderRemoval, 'тот же объект функции');
});

test('а: регистрация помощников исполнена при загрузке api.js', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0612-deps-'));
  try {
    /* declaredExchangePaths идёт в resolveStructureFile: без deps — понятная ошибка. */
    const declared = identity.declaredExchangePaths({ participants: {} }, root, { id: 'folder-1' });
    assert.deepEqual(declared, new Map(), 'пустой профиль — пустая карта путей');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('б: lib/api.js ≤ 3450 строк, модуль ≤ 1000', () => {
  const apiLines = lineCount(API_FILE);
  const identityLines = lineCount(IDENTITY_FILE);
  assert.ok(apiLines <= 3450, 'lib/api.js: ' + apiLines + ' строк (потолок 3450)');
  assert.ok(identityLines <= 1000, 'опознание: ' + identityLines + ' строк (потолок 1000)');
});

test('в: в lib/api.js нет тел перенесённых функций', () => {
  const source = fs.readFileSync(API_FILE, 'utf8');
  for (const name of MOVED) {
    const declaration = new RegExp('function\\s+' + name + '\\s*\\(', 'u');
    assert.doesNotMatch(source, declaration, 'api.js не содержит тела ' + name);
  }
  assert.match(source, /from '\.\/api\/exchange-identity\.js'/u, 'модуль импортируется в api.js');
  assert.match(source, /export \{ cascadeFolderRemoval \};/u, 'публичный экспорт сохранён');
});

test('г: localStamp — местная отметка с поясом, как в формате', () => {
  const date = new Date(2026, 11, 9, 20, 22, 0);
  const stamp = identity.localStamp(date);
  assert.match(stamp, /^2026-12-09T20:22[+-]\d{2}:\d{2}$/u, 'формат «год-месяц-деньTЧЧ:ММ±ЧЧ:ММ»');
  const offset = -date.getTimezoneOffset();
  const expected = (offset >= 0 ? '+' : '-')
    + String(Math.trunc(Math.abs(offset) / 60)).padStart(2, '0') + ':'
    + String(Math.abs(offset) % 60).padStart(2, '0');
  assert.ok(stamp.endsWith(expected), 'пояс этой машины: ' + expected);
  if (offset === 180) assert.ok(stamp.endsWith('+03:00'), 'Europe/Moscow — «+03:00»');
});

test('г: contractNameOf — имя контракта папки', () => {
  assert.equal(identity.contractNameOf({ id: 'folder-1', exchange: { contract: 'portal.md' } }), 'portal.md',
    'объявленное имя сильнее');
  assert.equal(identity.contractNameOf({ id: 'folder-2' }), 'contract-folder-2.md', 'умолчание по id');
  assert.equal(identity.contractNameOf({}), 'contract.md', 'без id — contract.md');
});

test('г: readContractFields читает образец контракта папки', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0612-contract-'));
  try {
    const file = path.join(root, 'contract.md');
    fs.writeFileSync(file, [
      'Format: dsh-exchange/1-contract',
      'Portal: coordination',
      'Rev: 2',
      'Initiator: alpha',
      'Invited: beta, gamma',
      'Created: 2026-12-09T20:22+03:00',
      '',
    ].join('\n'), 'utf8');
    const fields = identity.readContractFields(file);
    assert.equal(fields.rev, 2, 'Rev');
    assert.equal(fields.initiator, 'alpha', 'Initiator');
    assert.deepEqual(fields.invited, ['beta', 'gamma'], 'Invited — список');
    assert.equal(fields.created, '2026-12-09T20:22+03:00', 'Created');
    assert.equal(identity.readContractFields(path.join(root, 'absent.md')), null, 'нет файла — null');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const message = failure.error && failure.error.message ? failure.error.message.split('\n') : [String(failure.error)];
  console.error('  ' + message.join('\n  '));
}
console.log('API EXCHANGE IDENTITY ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exitCode = failures.length === 0 ? 0 : 1;
