/**
 * 0530: подписи участников после выноса из exchange-watch.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  addresseeLabels, labelRoots, participantLabel, readSessionCwd,
} from '../lib/exchange-labels.js';

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const temp = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('0530: addresseeLabels разбирает To', () => {
  assert.deepEqual(addresseeLabels('workflow, structure; critic'), ['workflow', 'structure', 'critic']);
  assert.deepEqual(addresseeLabels(''), []);
  assert.deepEqual(addresseeLabels(null), []);
});

test('0530: participantLabel — объявленный, иначе имя каталога', () => {
  const root = temp('pg-0530-label-');
  fs.mkdirSync(path.join(root, 'docs'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'exchange.md'), '- structure: `' + root.toUpperCase() + '`\n');
  assert.equal(participantLabel(root, {}, []), 'structure');
  const other = temp('pg-0530-other-');
  assert.equal(participantLabel(other, {}, []), path.basename(other));
  const configRoot = temp('pg-0530-config-');
  assert.equal(participantLabel(configRoot, { fromConfig: configRoot.replace(/\//gu, '\\') }, []), 'fromConfig');
});

test('0530: labelRoots — стабильный порядок и без дублей', () => {
  const a = temp('pg-0530-a-');
  const b = temp('pg-0530-b-');
  const map = labelRoots([a, b], { participants: { Alpha: a, Beta: b } });
  assert.equal(map.get('Alpha'), a);
  assert.equal(map.get('Beta'), b);
  assert.equal(map.get('alpha'), a);
  assert.equal(map.get('beta'), b);
});

test('0530: readSessionCwd — нет/битый файл без исключения', () => {
  const dir = temp('pg-0530-cache-');
  assert.equal(readSessionCwd('session-1', { sessionCacheDir: dir }), null);
  fs.writeFileSync(path.join(dir, 'session-1.json'), '{битый');
  assert.equal(readSessionCwd('session-1', { sessionCacheDir: dir }), null);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('EXCHANGE LABELS TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('EXCHANGE LABELS TEST OK: ' + passed + '/' + passed);
