/**
 * 0566: выпуск либо заявляет проверенную пару, либо честно ждёт без чисел.
 * 0727: проверка пары делегирована lib/pair-facts.js — многострочный факт
 * собирается по разделу, «не ожидается» не закрывает ожидание. Здесь остаются
 * общие проверки выпуска: раздел существует, версия пары названа.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pairFactState } from '../lib/pair-facts.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const VERSION = String(pkg.version || '').trim();
const headings = [...notes.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)].map((m) => ({ version: m[1], at: m.index }));
const PREVIOUS = headings[1] ? headings[1].version : '';
const section = (() => {
  const at = headings.findIndex((row) => row.version === VERSION);
  if (at < 0) return '';
  return notes.slice(headings[at].at, headings[at + 1] ? headings[at + 1].at : notes.length);
})();

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('0566: раздел текущего выпуска существует', () => {
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.ok(PREVIOUS, 'нет предыдущего раздела');
});

test('0566: факт с числами или ожидание без чисел', () => {
  const result = pairFactState({ section, previous: PREVIOUS });
  assert.equal(result.ok, true, result.problem || 'пара не подтверждена');
  assert.ok(result.kind === 'fact' || result.kind === 'waiting', 'неизвестный вид пары: ' + result.kind);
});

test('0566: версия пары названа', () => {
  assert.ok(section.includes('2.8.18'));
  assert.ok(section.includes(PREVIOUS));
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE PAIR VERIFIED TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE PAIR VERIFIED TEST OK: ' + passed + '/' + passed);
