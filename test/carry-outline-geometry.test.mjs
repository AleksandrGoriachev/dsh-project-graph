#!/usr/bin/env node
/**
 * 0673 + 0676: контур места сброса — один источник координат с точкой
 * постановки и слой обрезки по размеру контента канвы.
 *
 * Статическая проверка lib/client.js (без jsdom): в renderCarryOutline left/top
 * pointer-переноса считаются от rect SVG, как в canvasPoint, без слагаемых
 * canvas.scrollLeft / canvas.scrollTop; контур вложен в обёртку
 * position:absolute; left:0; top:0; width:scrollWidth; height:scrollHeight;
 * overflow:hidden; pointerEvents:none. Кламп не вернулся.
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

/** Вызов h(…), содержащий маркер: баланс скобок (в строковых литералах их нет). */
function callOf(body, marker) {
  const at = body.indexOf(marker);
  assert.notEqual(at, -1, 'нет ' + marker);
  const start = body.lastIndexOf('h(', at);
  assert.ok(start > 0, 'нет вызова h для ' + marker);
  let depth = 0;
  for (let i = body.indexOf('(', start); i < body.length; i += 1) {
    if (body[i] === '(') depth += 1;
    else if (body[i] === ')' && --depth === 0) return body.slice(start, i + 1);
  }
  throw new Error('вызов h для ' + marker + ' не закрыт');
}

const outline = bodyOf('function renderCarryOutline(');
const ghost = bodyOf('function renderLibraryGhost(');
const point = bodyOf('function canvasPoint(');

test('C1.1 координаты контура — от rect SVG, а не от прямоугольника канвы', () => {
  assert.match(outline, /const rect = svg\.getBoundingClientRect\(\);/u,
    'rect контура — не прямоугольник SVG');
  assert.match(outline, /const svg = svgRef\.current;/u, 'контур не берёт svgRef');
  const measured = outline.match(/[A-Za-z_$][\w$]*\.getBoundingClientRect\(\)/gu) || [];
  assert.deepEqual(measured, ['svg.getBoundingClientRect()'],
    'контур меряет не SVG: ' + measured.join(', '));
});

test('C1.2 формулы смещений совпадают с canvasPoint и призраком', () => {
  assert.match(outline, /left = carry\.clientX - rect\.left - 88;/u,
    'left контура — не svg-формула точки постановки');
  assert.match(outline, /top = carry\.clientY - rect\.top - 31;/u,
    'top контура — не svg-формула точки постановки');
  assert.ok(!outline.includes('scrollLeft'), 'в left контура вернулась поправка на прокрутку');
  assert.ok(!outline.includes('scrollTop'), 'в top контура вернулась поправка на прокрутку');
  assert.match(ghost, /left: \(carry\.clientX - 88\) \+ "px"/u, 'призрак смещён иначе по X');
  assert.match(ghost, /top: \(carry\.clientY - 31\) \+ "px"/u, 'призрак смещён иначе по Y');
  assert.match(point, /- 16 - 88/u, 'canvasPoint не центрирует карточку по X');
  assert.match(point, /- 16 - 31/u, 'canvasPoint не центрирует карточку по Y');
});

test('C1.3 клавиатурный перенос — прежние carry.x + 16 / carry.y + 16', () => {
  assert.match(outline, /left = carry\.x \+ 16;/u, 'сдвиг с клавиатуры по X изменился');
  assert.match(outline, /top = carry\.y \+ 16;/u, 'сдвиг с клавиатуры по Y изменился');
});

test('C1.4 слой обрезки: размер контента, hidden и pointerEvents none', () => {
  const wrapper = callOf(outline, '"data-carry-outline-clip"');
  assert.match(wrapper, /position: "absolute"/u, 'обёртка не absolute');
  assert.match(wrapper, /left: 0/u, 'обёртка не прижата к началу контента по X');
  assert.match(wrapper, /top: 0/u, 'обёртка не прижата к началу контента по Y');
  assert.match(wrapper, /width: canvas\.scrollWidth \+ "px"/u,
    'обёртка не шириной контента канвы');
  assert.match(wrapper, /height: canvas\.scrollHeight \+ "px"/u,
    'обёртка не высотой контента канвы');
  assert.match(wrapper, /overflow: "hidden"/u, 'обёртка не обрезает контур у края');
  assert.match(wrapper, /pointerEvents: "none"/u, 'обёртка перехватывает мышь');
  assert.ok(!wrapper.includes('inset: 0'), 'обёртка снова растянута по видимой области');
  const head = wrapper.slice(0, wrapper.indexOf('h("div",', 1));
  assert.ok(head.length > 0, 'контур не найден внутри обёртки');
});

test('C1.5 контур вложен в обёртку, остался absolute и сохранил data-library-target', () => {
  const wrapper = callOf(outline, '"data-carry-outline-clip"');
  const inner = callOf(outline, '"data-library-target"');
  assert.ok(wrapper.includes('"data-library-target"'), 'контур не вложен в слой обрезки');
  assert.ok(!inner.includes('"data-carry-outline-clip"'), 'слой обрезки вложен в контур');
  assert.match(inner, /position: "absolute"/u, 'контур перестал быть absolute');
  assert.match(inner, /"data-library-target": carry\.item\.type/u,
    'контур потерял data-library-target');
});

test('C1.6 кламп координат не вернулся', () => {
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
console.log('CARRY OUTLINE GEOMETRY ' + (failures.length === 0 ? 'OK' : 'FAILED')
  + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
