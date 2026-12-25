/**
 * 0704: отчёт уборки показывает переносимых и защищённых раздельно.
 *
 * Старый скрипт кладёт защищённые субагентские сессии в archive.due
 * (subagentDue — их число, archivedDue — переносимые), и строка «к переносу по
 * сроку: 90» при «перенесено: 0» читалась как 90 ждущих уборки. Теперь
 * «к переносу» — archive.archivedDue (фолбэк archive.due), а защищённые — явной
 * строкой. Остальной формат отчёта не меняется; поле, которого нет в JSON, не
 * печатается.
 *
 * 0734: без archive.subagentDue (встроенный скрипт плагина) защищённые берутся
 * из sessions.subagent и печатаются общей строкой без «по сроку».
 */
import assert from 'node:assert/strict';
import { janitorReportText } from '../lib/janitor-run.js';

const PROTECTED = 'субагентских по сроку: 90 — не переносятся (защищены)';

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

/** Сводка старого формата: защищённые субагентские уже в archive.due. */
const OLD_SHAPE = {
  mode: 'dry-run',
  sessions: { total: 672, subagent: 554, top: 118, bytes: 416988980 },
  archive: { archived: 93, subagentDue: 90, archivedDue: 0, due: 90, moved: 0, movedBytes: 0, limitHit: false },
  trash: { purged: 0 },
};

test('0704: «к переносу» — archivedDue, защищённые — отдельной строкой', () => {
  const text = janitorReportText(OLD_SHAPE);
  assert.equal(text, [
    'режим: отчёт (ничего не пишется)',
    'сессий было: 672',
    'объём сессий: 417,0 МБ',
    'к переносу по сроку: 0',
    PROTECTED,
    'перенесено в карантин: 0 (0,0 МБ)',
    'удалено из карантина: 0',
    'сессий стало: 672',
  ].join('\n'), 'формат отчёта изменился или защищённые выданы за переносимых');
  assert.equal(text.includes('к переносу по сроку: 90'), false, '90 защищённых снова названы переносимыми');
});

test('0734: JSON без subagentDue — защищённые субагентские из sessions.subagent', () => {
  const text = janitorReportText({
    mode: 'dry-run',
    sessions: { total: 100, subagent: 20, top: 80, bytes: 1000000 },
    archive: { archived: 5, due: 12, moved: 0, movedBytes: 0 },
    trash: { purged: 0 },
  });
  assert.ok(text.includes('к переносу по сроку: 12'), 'строка переноса потеряна: ' + text);
  assert.ok(text.includes('субагентских: 20 — не переносятся (защищены)'),
    'общая строка защиты из sessions.subagent потеряна: ' + text);
  assert.equal(/субагентских по сроку/u.test(text), false, 'выдуманная строка «по сроку» без subagentDue: ' + text);
});

test('0704: archivedDue сильнее due, а subagentDue 0 не печатает защиту', () => {
  const text = janitorReportText({
    mode: 'dry-run',
    archive: { archivedDue: 7, subagentDue: 0, due: 90 },
  });
  assert.ok(text.includes('к переносу по сроку: 7'), 'взят не archivedDue: ' + text);
  assert.equal(text.includes('не переносятся'), false, 'нулевая защита всё-таки напечатана: ' + text);
});

test('0704: без archivedDue — фолбэк на due и честная оговорка о защищённых', () => {
  const text = janitorReportText({
    mode: 'dry-run',
    archive: { subagentDue: 90, due: 90 },
  });
  assert.ok(text.includes('к переносу по сроку: 90'), 'фолбэк на archive.due потерян: ' + text);
  assert.ok(text.includes(PROTECTED), 'без archivedDue защищённые не названы: ' + text);
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('JANITOR REPORT COUNTS ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
