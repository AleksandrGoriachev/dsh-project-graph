#!/usr/bin/env node
/**
 * 0666: один индикатор выноса карточки на состояние и DSH_SESSION_ID в env.
 *
 * Читает lib/client.js и lib/janitor-run.js: над канвой место сброса показывает
 * только пунктирный контур (призрак скрыт), вне канвы — только красный призрак
 * с текстом «сброс отменится». Контур считается той же формулой, что точка
 * постановки canvasPoint (центр будущей карточки под курсором), без клампа;
 * 0676: rect SVG уже учитывает прокрутку, слой обрезки — по размеру контента.
 * Плюс janitor передаёт session-gc id живой сессии. Тест исходный, без jsdom.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(HERE, '..', 'lib', 'client.js'), 'utf8');
const janitor = fs.readFileSync(path.join(HERE, '..', 'lib', 'janitor-run.js'), 'utf8');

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

/** Тело функции по имени: от `function name(` до парной закрывающей скобки. */
function bodyOf(signature) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, 'в lib/client.js нет ' + signature);
  let depth = 0;
  for (let index = source.indexOf('{', start); index < source.length; index += 1) {
    const char = source[index];
    if (char === '"' || char === "'" || char === '`') {
      while (source[++index] !== char && index < source.length) {
        if (source[index] === '\\') index += 1;
      }
      continue;
    }
    if (char === '/' && source[index + 1] === '/') {
      index = source.indexOf('\n', index);
      if (index === -1) break;
      continue;
    }
    if (char === '/' && source[index + 1] === '*') {
      const close = source.indexOf('*/', index + 2);
      assert.notEqual(close, -1, 'незакрытый комментарий в ' + signature);
      index = close + 1;
      continue;
    }
    if (char === '{') depth += 1;
    if (char !== '}') continue;
    depth -= 1;
    if (depth === 0) return source.slice(start, index + 1);
  }
  throw new Error('не найдено тело ' + signature);
}

const ghost = bodyOf('function renderLibraryGhost(');
const outline = bodyOf('function renderCarryOutline(');
const point = bodyOf('function canvasPoint(');

test('C1.1 призрак не рисуется над канвой', () => {
  assert.match(ghost, /if\s*\(\s*carry\.overCanvas\s*\)\s*\{?\s*return null;/u,
    'в renderLibraryGhost нет выхода при carry.overCanvas');
  assert.ok(ghost.indexOf('carry.overCanvas') < ghost.indexOf('h("div"'),
    'проверка carry.overCanvas стоит после разметки — призрак всё равно нарисуется');
});

test('C1.2 вне канвы призрак красный и говорит об отмене сброса', () => {
  assert.match(ghost, /border:\s*"1px dashed "\s*\+\s*T\.warn/u,
    'у призрака вне канвы нет красного пунктира T.warn');
  assert.ok(ghost.includes('сброс отменится'), 'призрак не объясняет, что сброс отменится');
});

test('C1.3 контур рисуется только над канвой', () => {
  assert.match(outline, /if\s*\(\s*!carry\.overCanvas\s*\)\s*\{?\s*return null;/u,
    'в renderCarryOutline нет выхода без carry.overCanvas');
});

test('C1.4 в контуре нет клампа, уводящего от курсора', () => {
  assert.ok(!outline.includes('height + 16 - 62'), 'остался кламп top по высоте канвы');
  assert.ok(!outline.includes('width + 16 - 176'), 'остался кламп left по ширине канвы');
  assert.ok(!/Math\.(?:max|min)\s*\(/u.test(outline), 'координаты контура подменяются клампом');
});

test('C1.5 контур считается в координатах содержимого канвы, слой — по контенту', () => {
  assert.match(outline, /left = carry\.clientX - rect\.left - 88;/u,
    'left контура — не canvasPoint-формула');
  assert.match(outline, /top = carry\.clientY - rect\.top - 31;/u,
    'top контура — не canvasPoint-формула');
  assert.ok(!outline.includes('scrollLeft'), 'в left контура вернулась поправка на прокрутку');
  assert.ok(!outline.includes('scrollTop'), 'в top контура вернулась поправка на прокрутку');
  assert.match(outline, /width: canvas\.scrollWidth \+ "px"/u,
    'слой обрезки не шириной контента канвы');
  assert.match(outline, /height: canvas\.scrollHeight \+ "px"/u,
    'слой обрезки не высотой контента канвы');
});

test('C1.6 у призрака, контура и точки постановки одни смещения', () => {
  for (const [who, body] of [['призрак', ghost], ['контур', outline]]) {
    assert.match(body, /clientX[^\n;]*- 88/u, who + ': нет смещения - 88');
    assert.match(body, /clientY[^\n;]*- 31/u, who + ': нет смещения - 31');
  }
  assert.match(point, /- 16 - 88/u, 'canvasPoint не центрирует карточку по X');
  assert.match(point, /- 16 - 31/u, 'canvasPoint не центрирует карточку по Y');
});

test('C1.7 сброс, Esc и отмена обнуляют carry — оба индикатора снимаются', () => {
  for (const signature of ['function cancelCarry(', 'function stop(upEvent)']) {
    const body = bodyOf(signature);
    assert.match(body, /carryRef\.current = null;[\s\S]*setCarry\(null\);/u,
      signature + ': carry не обнуляется');
  }
  const stop = bodyOf('function stop(upEvent)');
  assert.ok(stop.indexOf('setCarry(null)') < stop.indexOf('if (!moved)'),
    'простое нажатие не снимает индикаторы');
  const esc = source.indexOf('if (event.key === "Escape")');
  assert.notEqual(esc, -1, 'нет обработчика Esc');
  assert.match(source.slice(esc, esc + 240), /cancelCarry\(/u, 'Esc не отменяет вынос');
});

test('C1.8 janitor передаёт DSH_SESSION_ID и только заданные переменные', () => {
  assert.match(janitor,
    /const ENV_KEYS = Object\.freeze\(\['PATH', 'HOME', 'DSH_HOME', 'DSH_SESSION_ID'\]\);/u,
    'ENV_KEYS janitor — не PATH/HOME/DSH_HOME/DSH_SESSION_ID');
  assert.match(janitor, /if \(process\.env\[key\] !== undefined\) env\[key\] = process\.env\[key\];/u,
    'незаданные переменные не должны попадать в env');
});

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  console.error('  ' + (failure.error && failure.error.message ? failure.error.message.split('\n')[0] : String(failure.error)));
}
console.log('PALETTE CARRY INDICATOR ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
