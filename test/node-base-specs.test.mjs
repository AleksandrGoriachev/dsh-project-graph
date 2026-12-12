/**
 * 0472: базовая спека класса в коде и её печать в спавне.
 *
 * Проверяем: у всех 14 видов семь разделов непустые (+ признак исполнения);
 * timekeeper прямо говорит о работе без модели; nodeBaseSpec выводит базу по
 * карточке; promptWithRunId печатает базу узлу без своей спеки и не печатает
 * пустых строк; своя спека узла главнее; валидатор карточек не ломает
 * исправный граф и умеет назвать base-spec-missing.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  BASE_SPEC_SECTIONS, BASE_SPECS, NODE_KINDS, SPECS,
  baseSpecOf, nodeBaseSpec, validateGraphCards, validateNodeCard,
} from '../lib/node-spec.js';
import { promptWithRunId } from '../lib/spawn.js';

function lines(spec) {
  return String(spec || '').split(/\r?\n/u).filter((line) => line.trim() !== '');
}

function assertSection(spec, label, kind) {
  const line = lines(spec).find((item) => item.startsWith(label + ':'));
  assert.ok(line, 'у вида ' + kind + ' нет раздела «' + label + '»');
  assert.ok(line.slice(label.length + 1).trim().length > 0, 'раздел «' + label + '» у ' + kind + ' пуст');
}

test('0472: у всех 14 видов семь непустых разделов и признак исполнения', () => {
  assert.equal(NODE_KINDS.length, 14, 'видов 14: 13 агентских видов и folder');
  assert.deepEqual(BASE_SPEC_SECTIONS.map(([, label]) => label),
    ['назначение', 'вход', 'что делает', 'что НЕ делает', 'выход', 'готовность', 'цена ошибки']);
  for (const kind of NODE_KINDS) {
    const spec = baseSpecOf(kind);
    assert.ok(spec.length > 0, 'у вида ' + kind + ' пустая база');
    for (const [, label] of BASE_SPEC_SECTIONS) assertSection(spec, label, kind);
    assertSection(spec, 'признак исполнения', kind);
    assert.equal(SPECS[kind].base, spec, 'база лежит в SPECS вида ' + kind);
    assert.equal(BASE_SPECS[kind], spec);
  }
  assert.equal(baseSpecOf('unknown-kind'), '', 'неизвестный вид базы не даёт');
  assert.equal(baseSpecOf(''), '');
});

test('0472: timekeeper — без модели, детерминированно из планировщика', () => {
  const spec = baseSpecOf('timekeeper');
  assert.match(spec, /без модели/u);
  assert.match(spec, /планировщик/u);
  assert.match(spec, /детерминированно/u);
  assert.doesNotMatch(spec, /lib\//u, 'в спеке нет внутренних путей кода');
});

test('0665: janitor — без модели, запускает готовый скрипт уборки', () => {
  const spec = baseSpecOf('janitor');
  assert.match(spec, /без модели/u);
  assert.match(spec, /скрипт/u);
  assert.match(spec, /deleteDays/u, 'главное правило удаления названо в базе');
  assert.doesNotMatch(spec, /lib\//u, 'в спеке нет внутренних путей кода');
});

test('0472: nodeBaseSpec выводит базу класса по карточке узла', () => {
  assert.equal(nodeBaseSpec({ id: 'worker-1', role: 'исполнитель' }), baseSpecOf('worker'));
  assert.equal(nodeBaseSpec({ id: 'judge', role: 'судья' }), baseSpecOf('acceptor'));
  assert.equal(nodeBaseSpec({ id: 'x', kind: 'auditor' }), baseSpecOf('auditor'));
  assert.equal(nodeBaseSpec({ id: 'keeper-1', role: 'таймкипер' }), baseSpecOf('timekeeper'));
  assert.equal(nodeBaseSpec({ id: 'gc-1', role: 'уборщик сессий' }), baseSpecOf('janitor'));
  assert.equal(nodeBaseSpec({ id: 'ghost', role: 'непонятно-кто' }), '');
  assert.equal(nodeBaseSpec(null), '');
});

test('0472: спавн печатает базу узлу без спеки, своя спека главнее', () => {
  const base = promptWithRunId('Задача: ping', 'run-1', { node: 'worker-1', role: 'исполнитель' })[0].text;
  assert.match(base, /Спека \(база класса\):/u, 'пометка базы класса отсутствует');
  assert.match(base, /назначение: сделать правку/u);
  assert.match(base, /признак исполнения:/u);
  assert.doesNotMatch(base, /\n\nСпека/u, 'между спеками пустая строка');

  const own = promptWithRunId('Задача: ping', 'run-2', {
    node: 'worker-1', role: 'исполнитель', spec: 'Своя спека: делай раз, делай два',
  })[0].text;
  assert.match(own, /Спека: Своя спека/u);
  assert.doesNotMatch(own, /база класса/u, 'своя спека не должна подменяться базой');
  assert.doesNotMatch(own, /назначение: сделать правку/u, 'в промпт попала база при своей спеке');

  const blank = promptWithRunId('Задача: ping', 'run-3', { node: 'worker-1', role: 'исполнитель', spec: '   ' })[0].text;
  assert.match(blank, /Спека \(база класса\):/u, 'пустая спека должна давать базу');

  const exotic = promptWithRunId('Задача: ping', 'run-4', {
    node: 'auditor-1', role: 'аудитор', kind: 'auditor',
  })[0].text;
  assert.match(exotic, /Спека \(база класса\):/u);
  assert.match(exotic, /проверить постановку/u);
});

test('0472: исправный граф проходит валидатор, base-spec-missing назван при пустой базе', () => {
  const graph = {
    nodes: [
      { id: 'coord', kind: 'coordinator', role: 'координатор' },
      { id: 'worker-1', kind: 'worker', role: 'исполнитель' },
      { id: 'reviewer-1', kind: 'reviewer', role: 'ревьюер', anchors: { consumes: ['A1'] } },
      { id: 'timekeeper', kind: 'timekeeper', role: 'таймкипер' },
    ],
  };
  const good = validateGraphCards(graph);
  assert.equal(good.valid, true, 'исправный граф с base-спеками отклонён: ' + JSON.stringify(good.problems));
  assert.ok(!good.problems.some((item) => item.code === 'base-spec-missing'));

  const node = validateNodeCard({ id: 'worker-x', kind: 'worker', role: 'исполнитель' });
  assert.equal(node.valid, true, 'узел без своей spec остаётся валидным');

  const missing = validateNodeCard({ id: 'worker-x', kind: 'worker', role: 'исполнитель' },
    { baseSpecOf: () => '' });
  assert.ok(missing.problems.some((item) => item.code === 'base-spec-missing'),
    'пустая база не названа находкой base-spec-missing');
});
