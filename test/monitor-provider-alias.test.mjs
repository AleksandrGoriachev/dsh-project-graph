/**
 * 0632: алиасы провайдера не дают ложного uncovered.
 *
 * Координатор называет сервис `opencode`, монитор — `opencode-go`: строковое
 * сравнение давало null и запись «монитор не покрывает модель координатора».
 * Набор проверяет канонический id (trim/lower-case, таблица opencode-go →
 * opencode), точное сравнение модели, неизвестные id — строго, покрытие по
 * структуре и текст uncovered, где названы обе стороны. Живой ~/.dsh и сеть
 * не нужны.
 */
import assert from 'node:assert/strict';
import {
  canonicalProviderId,
  monitorCoveredInStructure,
  monitorEntryForModel,
  monitorUncoveredNotice,
} from '../lib/schedule.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

const PERIOD = Object.freeze({ start: '09:00', end: '13:00', leadMinutes: 30 });
const ALIAS = Object.freeze([{ provider: 'opencode-go', model: 'deepseek-v4.1-flash', periods: [PERIOD] }]);
const DIRECT = Object.freeze([{ provider: 'opencode', model: 'deepseek-v4.1-flash', periods: [PERIOD] }]);

await test('канонический id: trim, lower-case, таблица алиасов, неизвестные как есть', () => {
  assert.equal(canonicalProviderId('opencode-go'), 'opencode');
  assert.equal(canonicalProviderId('  OpenCode-Go '), 'opencode');
  assert.equal(canonicalProviderId('opencode'), 'opencode');
  assert.equal(canonicalProviderId('foo'), 'foo');
  assert.equal(canonicalProviderId(''), '');
  assert.equal(canonicalProviderId(null), '');
});

await test('(а) монитор opencode-go покрывает координатора opencode и наоборот', () => {
  assert.equal(monitorEntryForModel(ALIAS, 'opencode', 'deepseek-v4.1-flash'), ALIAS[0], 'алиас покрывает');
  assert.equal(monitorEntryForModel(DIRECT, 'opencode-go', 'deepseek-v4.1-flash'), DIRECT[0], 'обратно тоже');
  assert.equal(monitorEntryForModel(ALIAS, ' OPENCODE ', 'deepseek-v4.1-flash'), ALIAS[0], 'регистр не важен');
});

await test('(б) неизвестный провайдер не покрывает чужой и совпадает только точно', () => {
  const unknown = [{ provider: 'foo', model: 'bar', periods: [PERIOD] }];
  assert.equal(monitorEntryForModel(unknown, 'opencode', 'bar'), null, 'foo/bar не покрывает opencode/bar');
  assert.equal(monitorEntryForModel(unknown, 'foo', 'bar'), unknown[0], 'неизвестный id сравнивается точно');
  assert.equal(monitorEntryForModel(unknown, 'foo-bar', 'bar'), null, 'никакой «похожести»: foo не покрывает foo-bar');
  assert.equal(monitorEntryForModel([{ provider: 'opencode-go', model: 'bar', periods: [PERIOD] }],
    'opencode-go-extra', 'bar'), null, 'длиннее канонического — уже другой id');
  assert.equal(monitorEntryForModel([{ provider: 'opencode-go-extra', model: 'deepseek-v4.1-flash', periods: [PERIOD] }], 'opencode', 'deepseek-v4.1-flash'), null, 'похожий id на стороне записи не покрывает');
  assert.equal(monitorEntryForModel(DIRECT, 'opencode-go-extra', 'deepseek-v4.1-flash'), null, 'opencode не покрывает opencode-go-extra');
});

await test('(е) id-префикс записи не покрывает ни в одну сторону', () => {
  const extra = [{ provider: 'opencode-go-extra', model: 'deepseek-v4.1-flash', periods: [PERIOD] }];
  assert.equal(monitorEntryForModel(extra, 'opencode-go', 'deepseek-v4.1-flash'), null, 'extra не покрывает alias');
  assert.equal(monitorEntryForModel(ALIAS, 'opencode-go-extra', 'deepseek-v4.1-flash'), null, 'alias не покрывает extra');
  assert.equal(monitorEntryForModel(extra, 'opencode', 'deepseek-v4.1-flash'), null, 'extra не покрывает канон');
});

await test('(в) модель сравнивается строго, алиас её не спасает', () => {
  const other = [{ provider: 'opencode', model: 'x', periods: [PERIOD] }];
  assert.equal(monitorEntryForModel(other, 'opencode', 'y'), null, 'opencode/x не покрывает opencode/y');
  assert.equal(monitorEntryForModel([{ provider: 'opencode-go', model: 'x', periods: [PERIOD] }],
    'opencode', 'y'), null, 'алиас провайдера не трогает модель');
});

await test('(г) monitorCoveredInStructure: алиас в мониторе покрывает', () => {
  const nodes = [{ id: 'coordinator' }, { id: 'keeper', monitor: ALIAS }];
  assert.equal(monitorCoveredInStructure(nodes, 'opencode', 'deepseek-v4.1-flash'), true, 'алиас');
  assert.equal(monitorCoveredInStructure(nodes, 'opencode', 'other-model'), false, 'чужая модель');
  assert.equal(monitorCoveredInStructure([{ id: 'k', monitor: [{ periods: [PERIOD] }] }],
    'opencode', 'deepseek-v4.1-flash'), true, 'общая запись — покрытие, как раньше');
});

await test('(д) uncovered: alias-конфликт называет обе стороны, иначе текст прежний', () => {
  /* Реальный alias-конфликт: та же модель, провайдер назван иначе, канон тот же. */
  const alias = monitorUncoveredNotice(ALIAS, 'opencode', 'deepseek-v4.1-flash');
  assert.equal(alias.text, 'монитор не покрывает модель координатора: opencode/deepseek-v4.1-flash'
    + '; в мониторе: opencode-go/deepseek-v4.1-flash');
  assert.match(alias.key, /^uncovered\u0000opencode\u0000deepseek-v4\.1-flash\u0000/u, 'ключ окна не изменился');
  /* Другая модель при том же провайдере, общая запись и чужой провайдер с другой
   * моделью — не alias-конфликт: прежний текст байт-в-байт, без суффикса. */
  const sameProvider = monitorUncoveredNotice(DIRECT, 'opencode', 'other-model');
  assert.equal(sameProvider.text, 'монитор не покрывает модель координатора: opencode/other-model');
  const wildcard = monitorUncoveredNotice([{ periods: [PERIOD] }], 'opencode', 'other-model');
  assert.equal(wildcard.text, 'монитор не покрывает модель координатора: opencode/other-model');
  const foreign = monitorUncoveredNotice([{ provider: 'deepseek-official', model: 'deepseek-flash', periods: [PERIOD] }],
    'opencode', 'deepseek-v4.1-flash');
  assert.equal(foreign.text, 'монитор не покрывает модель координатора: opencode/deepseek-v4.1-flash');
  const at = new Date('2026-12-10T08:30:00+03:00');
  assert.equal(monitorUncoveredNotice(ALIAS, 'opencode', 'deepseek-v4.1-flash', at).key,
    monitorUncoveredNotice(ALIAS, 'opencode', 'deepseek-v4.1-flash', at).key, 'дедуп по окну сохранён');
});

for (const failure of failures) {
  console.error('  ✗ ' + failure.name);
  console.error('    ' + String(failure.error && failure.error.message ? failure.error.message : failure.error).split('\n').join('\n    '));
}
if (failures.length > 0) process.exitCode = 1;
else console.log('MONITOR PROVIDER ALIAS OK: ' + passed + '/' + passed);
