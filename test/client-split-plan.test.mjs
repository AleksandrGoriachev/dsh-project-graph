#!/usr/bin/env node
/**
 * 0674: страж плана нарезки клиента. Документ docs/analysis/client-split.md
 * обязан существовать и содержать все восемь разделов, ≥3 пронумерованных
 * шага с бюджетами строк, упоминание lib/client.js и CLIENT_BUILD, не меньше
 * трёх существующих клиентских тестов и ровно один рекомендованный вариант.
 * Печатает CLIENT SPLIT PLAN OK: N/N либо CLIENT SPLIT PLAN FAILED: N/N, exit 1.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const DOC_PATH = path.join(ROOT, 'docs', 'analysis', 'client-split.md');
const HEADINGS = [
  'Как клиент попадает в браузер',
  'Что мешает нарезке',
  'Вариант А: один файл + сборка',
  'Вариант Б: несколько файлов по требованию',
  'Вариант В: оставить как есть',
  'Рекомендация',
  'Шаги нарезки',
  'Как проверять',
];
/* Тесты, которые обязаны быть названы: C2 и C3 задания плюс рендер панели. */
const MUST_MENTION_TESTS = ['test/client.test.mjs', 'test/confirm-ask.test.mjs', 'test/panel-render.test.mjs'];
const VARIANTS = ['А', 'Б', 'В'];

const doc = fs.existsSync(DOC_PATH) ? fs.readFileSync(DOC_PATH, 'utf8') : '';
const lines = doc.split('\n');

function section(title) {
  const start = lines.findIndex((line) => line.trim() === '## ' + title);
  if (start < 0) return '';
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  return (end < 0 ? rest : rest.slice(0, end)).join('\n');
}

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

test('документ плана существует и непуст', () => {
  assert.ok(fs.existsSync(DOC_PATH), 'нет docs/analysis/client-split.md');
  assert.ok(doc.length > 2000, 'документ подозрительно короткий: ' + doc.length);
});

test('все восемь разделов на месте', () => {
  for (const heading of HEADINGS) {
    const count = lines.filter((line) => line.trim() === '## ' + heading).length;
    assert.equal(count, 1, 'раздел «## ' + heading + '» встречается ' + count + ' раз');
  }
});

test('факты: путь клиента, метка сборки и номера строк', () => {
  assert.ok(doc.includes('lib/client.js'), 'документ не называет lib/client.js');
  assert.ok(doc.includes('CLIENT_BUILD'), 'документ не называет CLIENT_BUILD');
  assert.match(doc, /lib\/client\.js:\d+/u, 'нет ссылок с номерами строк lib/client.js');
  assert.match(doc, /package\.json:\d+/u, 'нет ссылок с номерами строк package.json');
  assert.ok(doc.includes('__ModuleLoader__'), 'документ не описывает загрузчик __ModuleLoader__');
});

test('названы не меньше трёх существующих клиентских тестов', () => {
  const named = new Set(doc.match(/test\/[A-Za-z0-9._-]+\.test\.mjs/gu) || []);
  const existing = [...named].filter((file) => fs.existsSync(path.join(ROOT, file)));
  assert.ok(existing.length >= 3, 'существующих тестов в документе: ' + existing.length);
  for (const file of MUST_MENTION_TESTS) {
    assert.ok(named.has(file), 'документ не называет ' + file);
  }
});

test('шаги: не меньше трёх, с бюджетами строк', () => {
  const steps = section('Шаги нарезки');
  const numbered = steps.split('\n').filter((line) => /^\d+\.\s+/u.test(line));
  assert.ok(numbered.length >= 3, 'пронумерованных шагов: ' + numbered.length);
  assert.match(steps, /300[–-]600/u, 'в шагах нет бюджета 300–600 строк');
  assert.match(steps, /строк/u, 'в шагах нет слова «строк»');
});

test('рекомендация: ровно один вариант и обоснование', () => {
  const recommendation = section('Рекомендация');
  const chosen = VARIANTS.filter((variant) => recommendation.includes('Вариант ' + variant));
  assert.equal(chosen.length, 1, 'в «Рекомендации» вариантов: ' + (chosen.join(', ') || 'ни одного'));
  assert.ok(recommendation.length >= 400, 'рекомендация без обоснования: ' + recommendation.length);
});

test('раздел «Как проверять» называет команды и сборку', () => {
  const checks = section('Как проверять');
  assert.ok(checks.length >= 200, 'раздел «Как проверять» пуст');
  assert.match(checks, /node /u, 'в «Как проверять» нет команд node');
  assert.ok(checks.includes('tools/build-client.mjs'), 'в «Как проверять» нет проверки сборки');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message : String(failure.error)));
}
console.log('CLIENT SPLIT PLAN ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
