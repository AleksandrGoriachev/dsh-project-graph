/**
 * 0484: граница защищённого воркспейса.
 *
 * Внутри корня — protected без предупреждения; вне — false, три отключённых
 * механизма и предупреждение. `..` не обходит границу, сосед с общим префиксом
 * снаружи, пустой список корней — всё вне. Спавн печатает предупреждение только
 * внешнему каталогу.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { DISABLED_OUTSIDE, OUTSIDE_WORKSPACE_WARNING, enforcementScope } from '../lib/enforcement-scope.js';
import { promptWithRunId } from '../lib/spawn.js';

test('0484: внутри корня — protected, без warning и disabled', () => {
  const scope = enforcementScope({ cwd: '/repo/sub/dir', protectedRoots: ['/repo'] });
  assert.equal(scope.protected, true);
  assert.equal(scope.root, '/repo');
  assert.deepEqual(scope.disabled, []);
  assert.equal(scope.warning, '');
  assert.equal(enforcementScope({ cwd: '/repo', protectedRoots: ['/repo'] }).protected, true);
});

test('0484: вне корня — false, три disabled, предупреждение', () => {
  const scope = enforcementScope({ cwd: '/elsewhere/repo', protectedRoots: ['/repo'] });
  assert.equal(scope.protected, false);
  assert.equal(scope.root, null);
  assert.deepEqual(scope.disabled, ['physical-write-ban', 'sandbox', 'task-root-guard']);
  assert.deepEqual(scope.disabled, [...DISABLED_OUTSIDE]);
  assert.match(scope.warning, /вне защищённого воркспейса/u);
  assert.match(scope.warning, /физический запрет записи и песочница отключены/u);
  assert.equal(scope.warning, OUTSIDE_WORKSPACE_WARNING);
});

test('0484: выход наверх и сосед с общим префиксом — вне', () => {
  assert.equal(enforcementScope({ cwd: '/repo/../outside', protectedRoots: ['/repo'] }).protected, false);
  assert.equal(enforcementScope({ cwd: '/repo/a/../../outside', protectedRoots: ['/repo'] }).protected, false);
  assert.equal(enforcementScope({ cwd: '/repo-other/file', protectedRoots: ['/repo'] }).protected, false);
  assert.equal(enforcementScope({ cwd: '/repo2', protectedRoots: ['/repo'] }).protected, false);
  /* Канонический путь внутри (без выхода) остаётся внутри. */
  assert.equal(enforcementScope({ cwd: '/repo/a/../b', protectedRoots: ['/repo'] }).protected, true);
});

test('0484: пустой список корней — всё вне и предупреждение', () => {
  const scope = enforcementScope({ cwd: '/repo', protectedRoots: [] });
  assert.equal(scope.protected, false);
  assert.equal(scope.root, null);
  assert.equal(scope.disabled.length, 3);
  assert.match(scope.warning, /Репозиторий вне защищённого воркспейса/u);
  assert.equal(enforcementScope({ cwd: '/repo' }).protected, false);
});

test('0484: спавн печатает предупреждение только для внешнего каталога', () => {
  const base = { node: 'worker-1', role: 'исполнитель' };
  const outside = promptWithRunId('Задача', 'run-1', { ...base, cwd: '/elsewhere', protectedRoots: ['/repo'] })[0].text;
  assert.match(outside, /Репозиторий вне защищённого воркспейса/u);
  assert.match(outside, /только текстовый гейт/u);

  const inside = promptWithRunId('Задача', 'run-2', { ...base, cwd: '/repo/lib', protectedRoots: ['/repo'] })[0].text;
  assert.doesNotMatch(inside, /вне защищённого воркспейса/u);

  const unknown = promptWithRunId('Задача', 'run-3', base)[0].text;
  assert.doesNotMatch(unknown, /вне защищённого воркспейса/u, 'без списка корней шума быть не должно');
});
