#!/usr/bin/env node
/**
 * 0670: счётчик палитры один и тот же в исходнике и в panel-render.
 *
 * Panel-render требует jsdom и React, которых в этой среде нет, поэтому
 * согласованность счётчика проверяется по тексту без исполнения панели:
 * сколько элементов объявлено в NODE_LIBRARY (lib/client.js), столько же
 * должно ждать ожидание test/panel-render.test.mjs, и оба числа равны 14
 * (карточка janitor из 0664). Дополнительно проверяется, что безмодельные
 * виды экспортированы: имена нужны timekeeper-no-model (0561) и разметке
 * уборщика (0664/0665).
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const client = fs.readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8');
const panel = fs.readFileSync(path.join(here, 'panel-render.test.mjs'), 'utf8');

const failures = [];
function check(name, body) {
  try {
    body();
  } catch (error) {
    failures.push({ name, error });
  }
}

const start = client.indexOf('const NODE_LIBRARY = [');
const end = start < 0 ? -1 : client.indexOf('\n    ];', start);
const block = start >= 0 && end > start ? client.slice(start, end) : '';
const cards = [...block.matchAll(/type: "([^"]+)"/gu)].map((match) => match[1]);
const expectedMatch = panel.match(/\/(\d+) элементов\/u\.test/u);
const expected = expectedMatch ? Number(expectedMatch[1]) : null;

check('NODE_LIBRARY объявлена', () => {
  assert.ok(block, 'в lib/client.js нет объявления NODE_LIBRARY');
});
check('panel-render ждёт число карточек', () => {
  assert.ok(expectedMatch, 'в panel-render нет проверки «N элементов»');
});
check('счётчик палитры совпадает с ожиданием panel-render', () => {
  assert.equal(cards.length, expected, 'в NODE_LIBRARY ' + cards.length + ', panel-render ждёт ' + expected);
});
check('счётчик палитры равен 14', () => {
  assert.equal(cards.length, 14, 'карточек в палитре: ' + cards.length);
});
check('экспорт __isTimekeeperNode на месте', () => {
  assert.ok(client.includes('exports.__isTimekeeperNode'), '0561: timekeeper-no-model не проверит «узел без модели»');
});
check('экспорт __isJanitorNode на месте', () => {
  assert.ok(client.includes('exports.__isJanitorNode'), '0664: панель уборщика без экспорта');
});

const total = cards.length + '/' + (expected === null ? '?' : expected);
if (failures.length === 0) {
  console.log('PALETTE COUNT SOURCE OK: ' + total);
  process.exit(0);
}
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('PALETTE COUNT SOURCE FAILED: ' + total);
process.exit(1);
