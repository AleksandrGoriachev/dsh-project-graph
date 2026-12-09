/**
 * 0569: переадресация report к приёмщику — только классам, которым он нужен.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const source = fs.readFileSync(path.join(here, '..', 'lib', 'client.js'), 'utf8');
function loadBundle() {
  let registered = null;
  const window = { __ModuleLoader__: { load: (entry) => { registered = entry; } } };
  const require = (id) => {
    if (id === 'react') {
      return { createElement: () => null, Component: class Component { constructor(props) { this.props = props; this.state = {}; } setState() {} } };
    }
    throw new Error('unexpected require: ' + id);
  };
  new Function('window', source)(window);
  return registered.factory(require);
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}
const module = loadBundle();
const reportTarget = (type, acceptor = '') => {
  const edge = module.__libraryEdges(type, type + '-1', true, acceptor)
    .find((item) => item.kind === 'report');
  return edge ? edge.to : '';
};
const NEED = ['worker', 'designer', 'tester', 'release', 'auditor', 'reviewer', 'security', 'judge'];
const DIRECT = ['critic', 'timekeeper'];

test('0569: таймкипер и критик пишут координатору даже с приёмщиком', () => {
  for (const type of DIRECT) assert.equal(reportTarget(type, 'judge'), 'coordinator', type);
});

test('0569: классам с приёмщиком report идёт на приёмщика', () => {
  for (const type of NEED) assert.equal(reportTarget(type, 'judge'), 'judge', type);
});

test('0569: без приёмщика все пишут координатору', () => {
  for (const type of [...NEED, ...DIRECT]) assert.equal(reportTarget(type), 'coordinator', type);
});

test('0569: объявления без дублей', () => {
  const releaseStart = source.indexOf('type: "release"');
  const releaseEnd = source.indexOf('type: "auditor"', releaseStart);
  const releaseBlock = source.slice(releaseStart, releaseEnd);
  assert.equal((releaseBlock.match(/legacyLink:/gu) || []).length, 1, 'release legacyLink');
  assert.equal((source.match(/exports\.__libraryEdges = /gu) || []).length, 1);
  assert.equal((source.match(/exports\.__libraryLinks = /gu) || []).length, 1);
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('PALETTE REPORT TARGET ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('PALETTE REPORT TARGET OK: ' + passed + '/' + passed);
