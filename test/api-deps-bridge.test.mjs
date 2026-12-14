#!/usr/bin/env node
/**
 * Задание 0618 (R1 ревью 0590): у моста apiDeps в lib/api-shared.js не было
 * прямого теста — никто не проверял отказ до регистрации и замену записи.
 *
 * Доказываем: (а) в свежем процессе apiDeps() бросает понятную ошибку;
 * (б) после setApiDeps({ readGraph }) мост отдаёт тот же объект (===);
 * (в) повторная регистрация заменяет запись; (г) setApiDeps(null) и
 * setApiDeps() не роняют процесс, но и не регистрируют помощников —
 * apiDeps() после них снова бросает.
 *
 * api-shared.js импортируется напрямую: регистрацию делает lib/api.js при
 * загрузке, поэтому в этом процессе он не загружается и запись пуста.
 */
import assert from 'node:assert/strict';

import { apiDeps, setApiDeps } from '../lib/api-shared.js';

const FAIL_FAST = 'api.js не зарегистрировал помощников';

let passed = 0;
const failures = [];
function test(name, body) {
  try {
    body();
    passed += 1;
  } catch (error) {
    failures.push(name);
    console.error('FAIL ' + name + ': ' + (error && error.message ? error.message : error));
  }
}

/* (а) до регистрации — отказ с понятным текстом, а не пустой помощник. */
test('apiDeps() без регистрации бросает', () => {
  assert.throws(() => apiDeps(),
    (error) => error instanceof Error && error.message.includes(FAIL_FAST));
});

/* (б) регистрация: apiDeps() отдаёт ровно зарегистрированный объект. */
const readGraph = () => 'graph';
const stale = () => 'stale';
const first = { readGraph, stale };
test('setApiDeps({ readGraph }) — apiDeps() отдаёт тот же объект', () => {
  setApiDeps(first);
  assert.equal(apiDeps(), first);
  assert.equal(typeof apiDeps().readGraph, 'function');
});

/* (в) повторная регистрация заменяет запись, а не дополняет прежнюю. */
test('повторный setApiDeps заменяет регистрацию', () => {
  const other = () => 'other';
  const second = { readGraph, other };
  setApiDeps(second);
  assert.equal(apiDeps(), second);
  assert.equal(apiDeps().other, other);
  assert.equal(apiDeps().stale, undefined);
  assert.notEqual(apiDeps(), first);
});

/*
 * (г) Фактическое поведение сброса: setApiDeps(null) и setApiDeps() стирают
 * запись, но помощников не регистрируют — apiDeps() снова бросает ту же
 * ошибку. Так и задумано кодом: проверка `!apiDepsRecord` считает null и
 * undefined пустой записью, поэтому молчаливого null из моста нет.
 */
test('setApiDeps(null) — регистрации нет, apiDeps() снова бросает', () => {
  setApiDeps(null);
  assert.throws(() => apiDeps(),
    (error) => error instanceof Error && error.message.includes(FAIL_FAST));
});

test('setApiDeps() без аргумента — apiDeps() бросает', () => {
  setApiDeps();
  assert.throws(() => apiDeps(),
    (error) => error instanceof Error && error.message.includes(FAIL_FAST));
});

const total = passed + failures.length;
console.log('API DEPS BRIDGE ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
if (failures.length > 0) process.exitCode = 1;
