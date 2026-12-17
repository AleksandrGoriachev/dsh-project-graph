/** 0747: щит обмена — сессия в родительском корне не чужая; кэш сессий в /tmp/pg-0747-*. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { filterSessionsByRoot, foreignSession } from '../lib/exchange-guard.js';

let passed = 0;
const failures = [];
async function test(name, body) {
  try { await body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0747-ancestor-'));
const created = [tempRoot];
function cleanup() {
  for (const dir of created.splice(0)) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* временный каталог */ }
  }
}
process.on('exit', cleanup);
const cacheDir = path.join(tempRoot, 'cache');
const options = { sessionCacheDir: cacheDir };
function putCache(sessionId, cwd) {
  fs.mkdirSync(cacheDir, { recursive: true });
  const rows = { workingDirectory: { val: { path: cwd } } };
  fs.writeFileSync(path.join(cacheDir, sessionId + '.json'), JSON.stringify({ record: { rows } }));
}

/* root R, его родитель P, подкаталог внутри R и соседний другой корень S. */
const R = path.join(tempRoot, 'work', 'project');
const P = path.dirname(R);
const inside = path.join(R, 'sub', 'leaf');
const S = path.join(tempRoot, 'sibling-root');
fs.mkdirSync(inside, { recursive: true });
fs.mkdirSync(S, { recursive: true });
putCache('session-parent', P);
putCache('session-inside', inside);
putCache('session-outside', S);

await test('0747-a: foreignSession — parent/inside свои, outside чужой, unknown прежний', () => {
  assert.deepEqual(foreignSession('session-parent', R, options),
    { foreign: false, known: true, cwd: P }, 'cwd-предок корня не чужая сессия');
  assert.deepEqual(foreignSession('session-inside', R, options),
    { foreign: false, known: true, cwd: inside }, 'подкаталог внутри корня свой');
  assert.deepEqual(foreignSession('session-outside', R, options),
    { foreign: true, known: true, cwd: S }, 'сессия соседнего корня чужая');
  assert.deepEqual(foreignSession('session-unknown', R, options),
    { foreign: false, known: false, cwd: '' }, 'неизвестный cwd — прежнее поведение');
  const emptyRoot = foreignSession('session-parent', '', options);
  assert.equal(emptyRoot.foreign, false, 'пустой корень — прежнее поведение');
  assert.equal(emptyRoot.known, true, 'пустой корень не отменяет известный cwd');
});

await test('0747-b: filterSessionsByRoot — parent/inside/unknown остаются, outside отброшен', () => {
  const filtered = filterSessionsByRoot(
    ['session-parent', 'session-inside', 'session-outside', 'session-unknown'], R, options);
  assert.deepEqual(filtered.kept, ['session-parent', 'session-inside', 'session-unknown']);
  assert.equal(filtered.dropped.length, 1);
  assert.deepEqual(filtered.dropped[0], { session: 'session-outside', cwd: S, root: R });
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  cleanup();
  console.log('EXCHANGE GUARD ANCESTOR FAILED: ' + passed + '/' + (passed + failures.length));
  process.exit(1);
}
cleanup();
console.log('EXCHANGE GUARD ANCESTOR OK: ' + passed + '/' + passed);
