#!/usr/bin/env node
/**
 * 0676: контур места сброса — без двойного учёта прокрутки.
 *
 * Статическая проверка lib/client.js (без jsdom): rect SVG уже в координатах
 * содержимого канвы, поэтому в renderCarryOutline нет canvas.scrollLeft и
 * canvas.scrollTop, а слой обрезки имеет размер всего контента канвы
 * (canvas.scrollWidth × canvas.scrollHeight, overflow hidden, pointerEvents
 * none). Контур остался в слое, data-library-target сохранён, кламп не вернулся.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'lib', 'client.js'), 'utf8');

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

/** Тело функции по имени: до следующей функции того же отступа в компоненте. */
function bodyOf(signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, 'в lib/client.js нет ' + signature);
  const end = source.indexOf('\n        function ', start + signature.length);
  return source.slice(start, end === -1 ? source.length : end);
}

const outline = bodyOf('function renderCarryOutline(');

test('C1.1 в формуле контура нет слагаемых прокрутки', () => {
  assert.ok(!outline.includes('scrollLeft'), 'в renderCarryOutline вернулся canvas.scrollLeft');
  assert.ok(!outline.includes('scrollTop'), 'в renderCarryOutline вернулся canvas.scrollTop');
});

test('C1.2 координаты контура — rect SVG без поправки на прокрутку', () => {
  assert.match(outline, /const svg = svgRef\.current;/u, 'контур не берёт svgRef');
  assert.match(outline, /const rect = svg\.getBoundingClientRect\(\);/u,
    'rect контура — не прямоугольник SVG');
  assert.ok(outline.includes('left = carry.clientX - rect.left - 88;'),
    'left контура — не carry.clientX - rect.left - 88');
  assert.ok(outline.includes('top = carry.clientY - rect.top - 31;'),
    'top контура — не carry.clientY - rect.top - 31');
  assert.match(outline, /left = carry\.x \+ 16;/u, 'клавиатурный сдвиг по X изменился');
  assert.match(outline, /top = carry\.y \+ 16;/u, 'клавиатурный сдвиг по Y изменился');
});

test('C1.3 слой обрезки — размер всего контента канвы', () => {
  assert.match(outline, /"data-carry-outline-clip": "1"/u, 'нет обёртки слоя обрезки');
  assert.match(outline, /position: "absolute", left: 0, top: 0/u, 'слой не по началу контента');
  assert.match(outline, /width: canvas\.scrollWidth \+ "px"/u, 'слой не шириной контента канвы');
  assert.match(outline, /height: canvas\.scrollHeight \+ "px"/u, 'слой не высотой контента канвы');
  assert.match(outline, /overflow: "hidden"/u, 'слой не обрезает контур у края контента');
  assert.match(outline, /pointerEvents: "none"/u, 'слой перехватывает мышь');
  assert.ok(!outline.includes('inset: 0'), 'слой снова растянут по видимой области');
});

test('C1.4 контур вложен в слой и сохранил data-library-target', () => {
  const clip = outline.indexOf('"data-carry-outline-clip"');
  const target = outline.indexOf('"data-library-target"');
  assert.notEqual(clip, -1, 'нет обёртки слоя обрезки');
  assert.notEqual(target, -1, 'контур потерял data-library-target');
  assert.ok(clip < target, 'контур больше не вложен в слой обрезки');
  assert.match(outline, /"data-library-target": carry\.item\.type/u,
    'data-library-target потерял тип карточки');
});

test('C1.5 кламп координат не вернулся', () => {
  assert.ok(!outline.includes('height + 16 - 62'), 'вернулся кламп top по высоте канвы');
  assert.ok(!outline.includes('width + 16 - 176'), 'вернулся кламп left по ширине канвы');
  assert.ok(!/Math\.(?:max|min)\s*\(/u.test(outline), 'координаты контура подменяются клампом');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message
    ? failure.error.message.split('\n')[0]
    : String(failure.error)));
}
console.log('CARRY OUTLINE SCROLL ' + (failures.length === 0 ? 'OK' : 'FAILED')
  + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
