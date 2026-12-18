/**
 * Задание 0646 — длинная команда проверки в дайджесте.
 *
 * Инвариант `digestText`: строка не длиннее DIGEST_MAX_LENGTH, а команда
 * проверки печатается целиком или не печатается вовсе — обрезанной команды
 * пользователь не должен получить никогда. Набор проверяет:
 *   а) команда 400+ символов — опускается целиком, потолок соблюдён;
 *   б) умеренная команда — строка кончается ею целиком;
 *   в) глубокий корень — команда либо целиком (endsWith), либо отсутствует;
 *   г) счёт «требуют хода» и «просрочено» сохраняются при опущенной команде.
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-digest-long-'));
  if (withScanner) {
    fs.mkdirSync(path.join(root, 'tools'), { recursive: true });
    fs.writeFileSync(path.join(root, 'tools', 'check-exchange.mjs'), '// сканер обмена\n');
  }
  return root;
}

/** Достаточно папок, чтобы строка упиралась в потолок и усечение было видно. */
function folders(count = 40) {
  return Array.from({ length: count }, (unused, index) => ({ id: 'folder-' + index, attention: index + 1 }));
}

test('C1a: команда на 400+ символов опускается целиком', () => {
  const env = { DSH_PROJECT_GRAPH_CHECK_COMMAND: 'node check-exchange.mjs --root "/tmp/' + 'x'.repeat(400) + '"' };
  const text = digestText({ total: 1830, stale: 0, folders: folders(), root: project(false), env });
  assert.ok(text.length <= DIGEST_MAX_LENGTH, 'длина ' + text.length);
  assert.doesNotMatch(text, /проверка:/u, 'команда не влезает — её нет: ' + text);
  assert.doesNotMatch(text, /check-exchange/u, 'от команды не осталось фрагмента: ' + text);
});

test('C1b: умеренная команда печатается целиком', () => {
  const command = 'node tools/check-exchange.mjs --root "/tmp/pg-digest-moderate"';
  const env = { DSH_PROJECT_GRAPH_CHECK_COMMAND: command };
  const text = digestText({ total: 3, stale: 1, folders: folders(3), root: project(false), env });
  assert.ok(text.length <= DIGEST_MAX_LENGTH, 'длина ' + text.length);
  assert.ok(text.endsWith('; проверка: ' + command), 'хвост с командой не режется: ' + text);
});

test('C1c: глубокий корень — команда целиком или её нет, но не обрезана', () => {
  const root = project(false) + '/' + 'x'.repeat(160);
  const command = digestCheckCommand(root, {});
  const text = digestText({ total: 1830, stale: 0, folders: folders(), root, env: {} });
  assert.ok(text.length <= DIGEST_MAX_LENGTH, 'длина ' + text.length);
  const tailStart = text.indexOf('; проверка: ');
  if (command && tailStart >= 0) {
    assert.equal(text.slice(tailStart + '; проверка: '.length), command, 'команда не обрезана: ' + text);
  } else {
    assert.doesNotMatch(text, /проверка:/u, 'команда отсутствует целиком: ' + text);
  }
});

test('C1d: счёт требуют хода и просрочено сохраняются', () => {
  const env = { DSH_PROJECT_GRAPH_CHECK_COMMAND: 'node long.mjs --root "/tmp/' + 'y'.repeat(420) + '"' };
  const text = digestText({ total: 7, stale: 3, folders: folders(4), root: project(false), env });
  assert.ok(text.length <= DIGEST_MAX_LENGTH, 'длина ' + text.length);
  assert.match(text, /^требуют хода 7/u, 'счёт на месте: ' + text);
  assert.match(text, /; просрочено 3/u, 'просроченные на месте: ' + text);
  assert.doesNotMatch(text, /проверка:/u);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(String(failure.error && failure.error.stack ? failure.error.stack : failure.error));
  }
  console.error('DIGEST LONG COMMAND FAILED: ' + failures.length + '/' + (passed + failures.length));
  process.exit(1);
}
console.log('DIGEST LONG COMMAND OK: ' + passed + '/' + passed);
