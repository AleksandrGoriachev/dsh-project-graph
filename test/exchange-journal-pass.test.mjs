/**
 * 0537: журнал решений и память прочтения через явный ctx.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  answeredLetter, appendJournal, decisionKey, loadDecisions, loadSeen, noteDecision, saveSeen, seenFingerprint,
} from '../lib/exchange-journal-pass.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
function journalCtx(decisionsPath, seenPath) {
  return {
    decisionsPathOf: () => decisionsPath,
    seenPathOf: () => seenPath,
    decisionSeen: new Set(),
    letterBranches: new Map(),
    deliveredSha: new Map(),
    seen: new Map(),
    decisionsLoaded: false,
    lastScanJournalAt: 0,
    lastScanWatermark: '',
    SCAN_JOURNAL_MIN_MS: 60_000,
    SEEN_LIMIT: 1000,
    seenLoaded: false,
    seenDirty: false,
    seenStamp: '',
    seenWarned: '',
    warn: () => {},
  };
}

test('0537: decisionKey одинаковый/разный', () => {
  const row = { letter: 'a.md', branch: 'delivered', session: 's1' };
  assert.equal(decisionKey({}, row), decisionKey({}, { ...row }));
  assert.notEqual(decisionKey({}, row), decisionKey({}, { ...row, branch: 'no-session' }));
  assert.notEqual(decisionKey({}, row), decisionKey({}, { ...row, attempt: 2 }));
});

test('0537: noteDecision дописывает и перечитывается', () => {
  const dir = temp('pg-0537-journal-');
  const file = path.join(dir, 'decisions.jsonl');
  const ctx = journalCtx(file, path.join(dir, 'seen.json'));
  assert.equal(noteDecision(ctx, { letter: 'a.md', branch: 'delivered', session: 's1' }), true);
  assert.equal(noteDecision(ctx, { letter: 'a.md', branch: 'delivered', session: 's1' }), false);
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 1);
  const fresh = journalCtx(file, path.join(dir, 'seen.json'));
  loadDecisions(fresh);
  assert.equal(fresh.decisionSeen.size, 1);
  assert.equal(appendJournal(fresh, { letter: 'b.md', branch: 'delivered' }), true);
});

test('0537: loadSeen/saveSeen сохраняют круг, битый файл не бросает', () => {
  const dir = temp('pg-0537-seen-');
  const file = path.join(dir, 'seen.json');
  const ctx = journalCtx(path.join(dir, 'decisions.jsonl'), file);
  ctx.seen.set('/box/a.md', 10);
  ctx.seenDirty = true;
  saveSeen(ctx);
  const fresh = journalCtx(path.join(dir, 'decisions.jsonl'), file);
  loadSeen(fresh);
  assert.equal(fresh.seen.get('/box/a.md'), 10);
  assert.ok(seenFingerprint(fresh));
  fs.writeFileSync(file, '{битый');
  assert.doesNotThrow(() => loadSeen(fresh, true));
});

test('0537: answeredLetter на пустом журнале не бросает', () => {
  const dir = temp('pg-0537-empty-');
  const ctx = journalCtx(path.join(dir, 'decisions.jsonl'), path.join(dir, 'seen.json'));
  assert.equal(answeredLetter(ctx, '/box/none.md'), false);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE JOURNAL PASS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE JOURNAL PASS TEST OK: ' + passed + '/' + passed);
