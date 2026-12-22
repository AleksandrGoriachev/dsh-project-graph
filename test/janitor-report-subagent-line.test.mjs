/**
 * 0734: строка о защищённых субагентских видна и на встроенном скрипте.
 *
 * Встроенный скрипт плагина не отдаёт archive.subagentDue, но отдаёт общее
 * число субагентских сессий sessions.subagent. При subagentDue > 0 печатается
 * прежняя строка «по сроку», иначе при sessions.subagent > 0 — честная общая
 * строка «субагентских: N — не переносятся (защищены)»; при обоих полях —
 * только строка «по сроку», без полей — строки нет.
 */
import assert from 'node:assert/strict';
import { janitorReportText } from '../lib/janitor-run.js';

const TAIL = ' — не переносятся (защищены)';
const GENERAL = 'субагентских: ';
const DUE = 'субагентских по сроку: ';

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

const linesWith = (text, prefix) => text.split('\n').filter((line) => line.startsWith(prefix));

test('0734: sessions.subagent без subagentDue — общая строка без «по сроку»', () => {
  const text = janitorReportText({ sessions: { subagent: 656 }, archive: { due: 0 } });
  const lines = linesWith(text, GENERAL);
  assert.deepEqual(lines, ['субагентских: 656' + TAIL], 'нет общей строки защиты: ' + text);
  assert.equal(lines[0].includes('по сроку'), false, 'общая строка выдана за «по сроку»: ' + lines[0]);
  assert.equal(linesWith(text, DUE).length, 0, '«по сроку» без subagentDue: ' + text);
});

test('0734: archive.subagentDue — прежняя строка «по сроку»', () => {
  const text = janitorReportText({ archive: { subagentDue: 94, archivedDue: 0 } });
  assert.ok(text.includes('субагентских по сроку: 94' + TAIL), 'нет строки «по сроку»: ' + text);
  assert.equal(linesWith(text, GENERAL).length, 0, 'лишняя общая строка при subagentDue: ' + text);
});

test('0734: оба поля — только строка «по сроку»', () => {
  const text = janitorReportText({ sessions: { subagent: 656 }, archive: { subagentDue: 94, archivedDue: 0 } });
  assert.ok(text.includes('субагентских по сроку: 94' + TAIL), 'нет строки «по сроку»: ' + text);
  assert.equal(text.includes('субагентских: 656'), false, 'напечатаны обе строки: ' + text);
  assert.equal(linesWith(text, GENERAL).length, 0, 'общая строка при subagentDue: ' + text);
});

test('0734: без полей — строки о субагентских нет', () => {
  const text = janitorReportText({ sessions: { total: 10 }, archive: { archivedDue: 0 } });
  assert.equal(text.includes('субагентских'), false, 'выдуманная строка: ' + text);
  assert.equal(text.includes('не переносятся'), false, 'выдуманная защита: ' + text);
});

test('0734: sessions.subagent: 0 — строки нет', () => {
  const text = janitorReportText({ sessions: { subagent: 0 }, archive: { due: 0 } });
  assert.equal(text.includes('субагентских'), false, 'строка при нуле субагентских: ' + text);
  assert.equal(text.includes('не переносятся'), false, 'нулевая защита напечатана: ' + text);
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('JANITOR SUBAGENT LINE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
