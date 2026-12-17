/**
 * 0518: журнал решений и состояния писем после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  isWaitingBranch, journalStateOf, letterKey, letterStates, readDecisionRows, sameLetter,
  stateOfLetter, waitingReasonText,
} from '../lib/exchange-journal.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0518: journalStateOf называет вручение, ожидание, ошибку и неизвестную', () => {
  assert.equal(journalStateOf('delivered'), 'delivered');
  assert.equal(journalStateOf('rescan:delivered'), 'delivered');
  assert.equal(journalStateOf('skip:cooldown'), 'pending');
  assert.equal(journalStateOf('error:timeout'), 'error');
  assert.equal(journalStateOf('совсем-неизвестно'), 'pending');
  assert.equal(journalStateOf('scanned'), 'scanned');
});

test('0518: letterKey и sameLetter различают и отождествляют письма', () => {
  assert.equal(letterKey('a\\b\\c.md'), 'a/b/c.md');
  assert.equal(sameLetter('/box/a.md', 'a.md'), true);
  assert.equal(sameLetter('/box/xa.md', 'a.md'), false);
  assert.equal(sameLetter('a.md', 'b.md'), false);
});

test('0518: isWaitingBranch — ожидание и ошибка, не вручение', () => {
  for (const branch of ['no-session', 'skip:cooldown', 'gate:invited', 'error:x']) {
    assert.equal(isWaitingBranch(branch), true, branch);
  }
  assert.equal(isWaitingBranch('delivered'), false);
});

test('0518: waitingReasonText переводит причины и не падает на неизвестной', () => {
  assert.match(waitingReasonText('skip:cooldown'), /окне повтора/u);
  assert.match(waitingReasonText('gate:stale-receipt'), /квитанция устарела/u);
  assert.match(waitingReasonText('error:net'), /ошибкой/u);
  assert.equal(waitingReasonText('unknown-branch'), 'unknown-branch');
});

test('0518: readDecisionRows читает JSONL, битая строка не ломает', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0518-'));
  const file = path.join(dir, 'exchange-decisions.jsonl');
  fs.writeFileSync(file, '{"letter":"a.md","branch":"delivered"}\n{битая\n{"letter":"b.md","branch":"skip:cooldown"}\n');
  const rows = readDecisionRows(file);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].branch, 'delivered');
  assert.equal(rows[1].branch, 'skip:cooldown');
});

test('0518: letterStates/stateOfLetter собирают состояние письма', () => {
  const rows = [
    { letter: 'a.md', branch: 'skip:cooldown' },
    { letter: 'a.md', branch: 'delivered' },
    { letter: 'b.md', branch: 'error:x' },
  ];
  const states = letterStates(rows);
  assert.equal(stateOfLetter(states, 'a.md').delivered, true);
  assert.equal(stateOfLetter(states, 'a.md').waiting, '');
  assert.equal(stateOfLetter(states, 'b.md').waiting, 'error:x');
  assert.equal(stateOfLetter(states, 'c.md'), null);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE JOURNAL TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE JOURNAL TEST OK: ' + passed + '/' + passed);
