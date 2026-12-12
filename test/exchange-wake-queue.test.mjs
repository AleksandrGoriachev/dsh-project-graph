/**
 * 0534: дайджест, троттлинг и восстановление после выноса.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  WAKE_BOX_LIMIT, buildWakeDigest, createWakeThrottle, recoverFalseSeen,
} from '../lib/exchange-wake-queue.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('0534: buildWakeDigest — пусто и несколько писем', () => {
  assert.match(buildWakeDigest([]), /Новые сообщения в обмене: 0/u);
  const text = buildWakeDigest([
    { file: '/box/threads/a/one.md', from: 'structure', status: 'request', subject: 'первое' },
    { file: '/box/threads/b/two.md', from: 'workflow', status: 'answer' },
  ]);
  assert.match(text, /threads\/a\/one\.md/u);
  assert.match(text, /threads\/b\/two\.md/u);
  assert.match(text, / — первое/u);
});

test('0534: троттлинг — лимит окна и allow учитывает попытку', () => {
  let now = 0;
  const throttle = createWakeThrottle({ now: () => now, branchMs: 1, boxWindowMs: 1000, boxLimit: 2 });
  assert.equal(throttle.allow('box', 'branch', now).allowed, true);
  now = 10;
  assert.equal(throttle.allow('box', 'branch', now).allowed, true);
  now = 20;
  const blocked = throttle.allow('box', 'branch', now);
  assert.equal(blocked.allowed, false);
  assert.equal(blocked.cause, 'skip:cooldown');
  now = 1020;
  assert.equal(throttle.allow('box', 'branch', now).allowed, true);
  assert.equal(WAKE_BOX_LIMIT, 1);
});

test('0534: recoverFalseSeen — только ложные и dryRun не пишет', () => {
  const dir = temp('pg-0534-recover-');
  const seen = path.join(dir, 'seen.json');
  const decisions = path.join(dir, 'decisions.jsonl');
  const falseKey = path.join(dir, 'false.md');
  const trueKey = path.join(dir, 'true.md');
  fs.writeFileSync(seen, JSON.stringify({ [falseKey]: 1, [trueKey]: 2, stringKey: 'sha' }));
  fs.writeFileSync(decisions, JSON.stringify({ letter: trueKey, branch: 'delivered' }) + '\n');
  const before = fs.readFileSync(seen, 'utf8');
  const dry = recoverFalseSeen({ seenPath: seen, decisionsPath: decisions, dryRun: true });
  assert.deepEqual(dry.falseSeen, [falseKey]);
  assert.deepEqual(dry.kept, [trueKey]);
  assert.equal(fs.readFileSync(seen, 'utf8'), before);
  const applied = recoverFalseSeen({ seenPath: seen, decisionsPath: decisions, dryRun: false });
  assert.equal(applied.applied, true);
  const rows = JSON.parse(fs.readFileSync(seen, 'utf8'));
  assert.equal(rows[falseKey], undefined);
  assert.ok(rows[trueKey]);
  assert.ok(rows.stringKey);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE WAKE QUEUE TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE WAKE QUEUE TEST OK: ' + passed + '/' + passed);
