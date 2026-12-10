/**
 * Задание 0643 — команда проверки в дайджесте указывает на существующий файл.
 *
 * Набор доказывает ветки `digestCheckCommand` и форму строки `digestText`:
 *   а) сканер обмена в корне проекта — прежняя короткая команда;
 *   б) корень без сканера — полный путь установленного инструмента и `--root`;
 *   в) `DSH_PROJECT_GRAPH_CHECK_COMMAND` сильнее всего;
 *   г) инструмента нет — команды нет, и «проверка: …» не печатается вовсе;
 *   д) строка не длиннее потолка, а команда (0646) либо целиком, либо отсутствует:
 *      C1e задаёт её окружением и не зависит от длины пути установки.
 *
 * Тесты работают на временных каталогах: живой ~/.dsh и репозиторий не трогаются.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DIGEST_MAX_LENGTH, digestCheckCommand, digestText } from '../lib/digest.js';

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

/** Временный корень проекта; сканер обмена кладётся только по просьбе. */
function project(withScanner) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-digest-check-'));
  if (withScanner) {
    fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tools', 'check-exchange.mjs'), '// сканер обмена\n');
  }
  return root;
}

test('C1a: сканер в корне проекта — короткая команда', () => {
  assert.equal(digestCheckCommand(project(true), {}), 'node tools/check-exchange.mjs');
});

test('C1b: корень без сканера — полный путь существует и назван --root', () => {
  const root = project(false);
  const command = digestCheckCommand(root, {});
  const match = /^node "([^"]+)"(?: --root "([^"]+)")?$/u.exec(command);
  assert.ok(match, 'команда: ' + command);
  assert.equal(fs.existsSync(match[1]), true, 'путь из команды существует: ' + match[1]);
  assert.match(match[1], /tools[\\/]check-exchange\.mjs$/u, 'путь ведёт на сканер обмена');
  assert.equal(match[2], root, '--root называет корень');
  assert.doesNotMatch(digestCheckCommand('', {}), /--root/u, 'пустой корень — без --root');
});

test('C1c: переопределение окружения сильнее корня', () => {
  const env = { DSH_PROJECT_GRAPH_CHECK_COMMAND: 'node x.mjs' };
  assert.equal(digestCheckCommand(project(true), env), 'node x.mjs', 'окружение выше короткой формы');
  assert.equal(digestCheckCommand(project(false), env), 'node x.mjs', 'окружение выше установленного пути');
});

test('C1d: инструмента нет — команды нет, в строке нет «проверка:»', () => {
  const root = project(false);
  assert.equal(digestCheckCommand(root, {}, () => false), '', 'нет инструмента — нет команды');
  const text = digestText({
    total: 1, stale: 2, folders: [{ id: 'folder-1', attention: 1 }], root, env: {}, exists: () => false,
  });
  assert.doesNotMatch(text, /проверка:/u, 'пустая ссылка не печатается: ' + text);
  assert.match(text, /требуют хода 1/u, 'счёт остаётся');
  assert.match(text, /просрочено 2/u, 'просроченные остаются');
});

test('C1e: строка не длиннее потолка, хвост с командой не режется', () => {
  const root = project(false);
  /* 0646: команда задаётся окружением — тест не зависит от длины пути установки. */
  const command = 'node tools/check-exchange.mjs --root "/tmp/pg-digest-c1e"';
  const env = { DSH_PROJECT_GRAPH_CHECK_COMMAND: command };
  const folders = Array.from({ length: 60 }, (unused, index) => ({ id: 'folder-' + index, attention: index + 1 }));
  const text = digestText({ total: 1830, stale: 0, folders, root, env });
  assert.ok(text.length <= DIGEST_MAX_LENGTH, 'длина ' + text.length);
  assert.ok(text.endsWith('; проверка: ' + command), 'хвост с командой не режется: ' + text);
  assert.match(text, /…/u, 'усечение названо, а не спрятано');
  /* 0646: усечения команды не бывает ни при каком пути — только целиком или никак. */
  const deepRoot = project(false) + '/' + 'x'.repeat(160);
  const deepCommand = digestCheckCommand(deepRoot, {});
  const deepText = digestText({ total: 1830, stale: 0, folders, root: deepRoot, env: {} });
  assert.ok(deepText.length <= DIGEST_MAX_LENGTH, 'длина ' + deepText.length);
  if (deepCommand && deepText.includes('; проверка: ')) {
    assert.ok(deepText.endsWith('; проверка: ' + deepCommand), 'команда не обрезана: ' + deepText);
  } else {
    assert.doesNotMatch(deepText, /проверка:/u, 'длинная команда отсутствует целиком: ' + deepText);
  }
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(String(failure.error && failure.error.stack ? failure.error.stack : failure.error));
  }
  console.error('DIGEST CHECK COMMAND FAILED: ' + failures.length + ' из ' + (passed + failures.length));
  process.exit(1);
}
console.log('DIGEST CHECK COMMAND OK: ' + passed + '/' + passed);
