/**
 * 0503: документ о том, что «чистота» проверяется для публикуемого набора.
 *
 * Тест падает, если исчез любой обязательный раздел, исключение или команда.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const FILE = path.join(import.meta.dirname, '..', 'docs', 'PUBLISHING.md');
const text = fs.readFileSync(FILE, 'utf8');

const HEADINGS = [
  '## Что публикуется',
  '## Что исключается',
  '## Что значит «чистота»',
  '## Чем проверить',
  '## Чего нельзя',
];
const EXCLUSIONS = [
  '`docs/tasks/**`',
  '`docs/subagent-workflow/**`',
  '`docs/workflow/**`',
  '`docs/critic/**`',
  '`docs/.tmp/**`',
  '`docs/analysis/**`',
  '`artifacts/**`',
  '`docs/**/*.log`',
  '`docs/**/*.jsonl`',
  '`checks/**`',
  '`HANDOVER*.md`',
  '`.wf-keys`',
  '`tools/commit.ps1`',
  '`tools/restart-dsh.ps1`',
  '`docs/self-control.baseline.json`',
  '`docs/workflow-install-*.md`',
];
const COMMANDS = [
  'node test/publish-clean-repo.test.mjs',
  'node tools/publish-public.mjs --dry-run --ref <ref>',
  'node tools/publish-public.mjs --build --ref <ref>',
];

function assertScope(document) {
  for (const heading of HEADINGS) assert.ok(document.includes(heading), 'нет раздела: ' + heading);
  for (const item of EXCLUSIONS) assert.ok(document.includes(item), 'нет исключения: ' + item);
  for (const command of COMMANDS) assert.ok(document.includes(command), 'нет команды: ' + command);
  assert.match(document, /staging/iu, 'не сказано, что проверяется staging');
  assert.match(document, /два стража/iu, 'не названы два стража');
  assert.match(document, /абсолютные пути пользователя/iu, 'не назван страж путей');
  assert.match(document, /секреты/iu, 'не назван страж секретов');
  assert.match(document, /не\s+дефект\s+публикации/iu, 'исторические пути не объяснены');
  assert.match(document, /Собирать релиз из `HEAD`/u, 'нет запрета собирать релиз из HEAD');
  assert.match(document, /Добавлять исключение/iu, 'нет запрета добавлять исключения');
  assert.match(document, /--ref v<версия>/u, 'не назван релизный ref');
  assert.match(document, /Версия в `package\.json`/u, 'не сказано о совпадении версии');
}

assert.ok(text.trimEnd().split('\n').length <= 70, 'документ длиннее 70 строк');

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0503: документ на месте и все обязательные записи', () => {
  assertScope(text);
});

test('0503: пропажа любого раздела ловится', () => {
  assertScope(text);
  for (const heading of HEADINGS) {
    assert.throws(() => assertScope(text.replace(heading, '')), /нет раздела/u, 'не поймана пропажа: ' + heading);
  }
});

test('0503: пропажа исключения и команды ловится', () => {
  assertScope(text);
  assert.throws(() => assertScope(text.replaceAll('`checks/**`', '')), /нет исключения/u);
  assert.throws(() => assertScope(text.replaceAll(COMMANDS[0], '')), /нет команды/u);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('PUBLISH SCOPE DOC TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('PUBLISH SCOPE DOC TEST OK: ' + passed + '/' + passed);
