#!/usr/bin/env node
/**
 * Задание 0416 — страж литералов версии в тесте стадии публикации.
 *
 * Правило проекта: тест не закрепляет версию пакета литералом — версия
 * берётся из package.json, единственного источника истины, иначе тест
 * устаревает при каждом выпуске.
 *
 * Проверка только читает test/publish-staging.test.mjs: находит литералы
 * вида X.Y.Z и падает; на чистом файле печатает OK и возвращает 0.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const TARGET = path.join(ROOT, 'test', 'publish-staging.test.mjs');
const RELATIVE = 'test/publish-staging.test.mjs';

/* Литерал версии: три числовых компонента через точку на границах слова. */
const VERSION_LITERAL = /\b\d+\.\d+\.\d+\b/gu;

function misplacedLiterals(text) {
  const lines = text.split(/\r?\n/u);
  const hits = [];
  for (let index = 0; index < lines.length; index += 1) {
    const found = lines[index].match(VERSION_LITERAL);
    if (found) hits.push({ line: index + 1, versions: [...new Set(found)] });
  }
  return hits;
}

function main() {
  let text;
  try {
    text = fs.readFileSync(TARGET, 'utf8');
  } catch (error) {
    console.error('FAIL: не читается ' + RELATIVE + ': ' + (error && error.message ? error.message : String(error)));
    return 1;
  }
  const hits = misplacedLiterals(text);
  if (hits.length === 0) {
    console.log('OK: в ' + RELATIVE + ' нет литералов версии');
    return 0;
  }
  console.error('FAIL: в ' + RELATIVE + ' закреплена версия литералом:');
  for (const hit of hits) console.error('  строка ' + hit.line + ': ' + hit.versions.join(', '));
  console.error('Версия берётся из package.json; вторая вычисляется из неё.');
  return 1;
}

process.exit(main());
