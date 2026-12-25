/**
 * 0802 — пустые слоты Inventory/Install не рисуются в Structure.
 *
 * Проверяется чистая функция видимости слота (нет снимка или state='empty' →
 * скрыт; ok/error/loading → виден), что оба рендера используют одну проверку,
 * и что старые data-атрибуты и модели Inventory/Install живы. Живой store,
 * сеть и чужие воркспейсы не используются.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CLIENT_SOURCE = fs.readFileSync(path.join(REPO, 'lib', 'client.js'), 'utf8');

let passed = 0;
const failures = [];
async function test(name, body) {
  try {
    await body();
    passed += 1;
  } catch (error) {
    failures.push({ name, error });
  }
}

function loadBundle() {
  let registered = null;
  const window = { __ModuleLoader__: { load: (entry) => { registered = entry; } } };
  const React = {
    createElement: (type, props, ...children) => ({
      type,
      props: props && typeof props === 'object' ? props : {},
      children: children.flat(Infinity),
    }),
    Component: class Component {
      constructor(props) { this.props = props; this.state = {}; }
      setState() {}
    },
  };
  const sandboxRequire = (id) => {
    if (id === 'react') return React;
    throw new Error('unexpected require: ' + id);
  };
  new Function('window', CLIENT_SOURCE)(window);
  assert.ok(registered, 'bundle did not call window.__ModuleLoader__.load');
  return registered.factory(sandboxRequire);
}

function walk(node, visit) {
  if (node === null || node === undefined) return;
  if (Array.isArray(node)) { for (const item of node) walk(item, visit); return; }
  if (typeof node !== 'object') { visit(node); return; }
  if (Object.hasOwn(node, 'type')) {
    visit(node);
    if (node.props) for (const value of Object.values(node.props)) walk(value, visit);
    if (node.children) walk(node.children, visit);
    return;
  }
  for (const value of Object.values(node)) walk(value, visit);
}

function elements(node) {
  const out = [];
  walk(node, (value) => {
    if (value && typeof value === 'object' && Object.hasOwn(value, 'type') && typeof value.type === 'string') out.push(value);
  });
  return out;
}

function rendererBody(name) {
  const start = CLIENT_SOURCE.indexOf('function ' + name + '(');
  assert.ok(start >= 0, 'нет функции ' + name);
  return CLIENT_SOURCE.slice(start, start + 500);
}

const client = loadBundle();
const visible = client.__structurePanelVisible;
const HASH = 'a'.repeat(64);

await test('видимость: отсутствующий снимок и empty скрыты', () => {
  assert.equal(typeof visible, 'function', 'нет экспорта __structurePanelVisible');
  for (const hidden of [undefined, null, { state: 'empty' }, { state: 'empty', nodes: [], installed: [] }]) {
    assert.equal(visible(hidden), false, 'скрыт: ' + JSON.stringify(hidden));
  }
});

await test('видимость: ok/error/loading и состояния с данными видны', () => {
  for (const shown of [
    { state: 'ok' }, { state: 'error', code: 'consent-required' }, { state: 'loading' },
    { state: 'ok', nodes: [{ nodeId: 'n' }] }, { state: 'stale' },
  ]) {
    assert.equal(visible(shown), true, 'виден: ' + JSON.stringify(shown));
  }
});

await test('оба слота используют общую проверку и не рисуют слот принудительно', () => {
  assert.equal((CLIENT_SOURCE.match(/function structurePanelVisible\(/g) || []).length, 1, 'общая проверка должна быть одна');
  assert.ok(rendererBody('renderInventoryPanel').includes('if (!structurePanelVisible(inventory)) return null;'),
    'renderInventoryPanel не использует общую проверку');
  assert.ok(rendererBody('renderNodeInstallPanel').includes('if (!structurePanelVisible(snapshot)) return null;'),
    'renderNodeInstallPanel не использует общую проверку');
  assert.equal(CLIENT_SOURCE.includes('payload || busy ? renderInventoryPanel()'), false, 'слот Inventory всё ещё рисуется принудительно');
  assert.equal(CLIENT_SOURCE.includes('payload || busy ? renderNodeInstallPanel()'), false, 'слот Install всё ещё рисуется принудительно');
  assert.ok(CLIENT_SOURCE.includes('renderInventoryPanel(),'), 'Inventory-слот не вызывается из тела Structure');
  assert.ok(CLIENT_SOURCE.includes('renderNodeInstallPanel(),'), 'Install-слот не вызывается из тела Structure');
});

await test('модели и data-атрибуты Inventory живы; ok/error рисуются как прежде', () => {
  const inventory = {
    generatedAt: '2026-12-25T10:00:00.000Z',
    workspace: 'ws-one',
    nodes: [{
      workspace: 'ws-one', departmentId: 'department-one', departmentVersion: '1.2.3', nodeId: 'analyst',
      classIdDeclared: 'analyst', classIdDerived: 'analyst', classIdMismatch: false, evaluable: true,
      skipReason: null, modelStatus: 'resolved', classId: 'analyst', provider: 'deepseek',
      model: 'deepseek-chat', agentPreset: 'analyst-ro', promptSha256: HASH, templateSha256: HASH,
      artifactSha256: HASH, configSha256: HASH, role: 'analyst', hasNodeRef: true,
    }],
    libraryEntryCount: 0,
  };
  const okModel = client.__inventoryPanelModel({ inventory, lang: 'ru' });
  assert.equal(okModel.state, 'ok');
  const okNode = client.__inventoryPanelNode(okModel, { busy: false, onRefresh: () => {} });
  const okElements = elements(okNode);
  assert.equal(okElements.find((item) => item.type === 'section').props['data-inventory-panel'], '1');
  assert.ok(okElements.some((item) => item.props['data-inventory-state'] === 'ok'));
  assert.ok(okElements.some((item) => item.props['data-inventory-node'] === 'analyst'));

  const errorModel = client.__inventoryPanelModel({ inventory: { state: 'error', code: 'consent-required' }, lang: 'ru' });
  assert.equal(errorModel.state, 'error');
  const errorNode = client.__inventoryPanelNode(errorModel, { busy: false, onRefresh: () => {} });
  const alert = elements(errorNode).find((item) => item.props.role === 'alert');
  assert.ok(alert);
  assert.equal(alert.props['data-inventory-state'], 'error');
  assert.equal(alert.props['data-inventory-code'], 'consent-required');
});

await test('модели и data-атрибуты Install живы; ok/error рисуются как прежде', () => {
  const snapshot = {
    state: 'ok', workspace: 'ws-one',
    installed: [{
      workspace: 'ws-one', departmentId: 'department-one', nodeId: 'analyst', departmentVersion: '1.2.3',
      classId: 'analyst', role: 'analyst', configSha256: HASH, status: 'installed', needsPeer: false,
    }],
    library: [], notices: [], restartRequired: false,
  };
  const okModel = client.__nodeInstallModel({ snapshot, lang: 'ru' });
  assert.equal(okModel.state, 'ok');
  const okNode = client.__nodeInstallPanelNode(okModel, { busy: false, onRefresh: () => {}, onAction: () => {} });
  const okElements = elements(okNode);
  assert.equal(okElements.find((item) => item.type === 'section').props['data-node-install-panel'], '1');
  assert.ok(okElements.some((item) => item.props['data-node-install-installed'] === '1'));
  assert.ok(okElements.some((item) => item.props['data-node-install-target'] === 'ws-one/department-one/analyst'));

  const errorModel = client.__nodeInstallModel({ snapshot: { state: 'error', code: 'consent-required' }, lang: 'ru' });
  assert.equal(errorModel.state, 'error');
  const errorNode = client.__nodeInstallPanelNode(errorModel, { busy: false, onRefresh: () => {}, onAction: () => {} });
  const alert = elements(errorNode).find((item) => item.props.role === 'alert');
  assert.ok(alert);
  assert.equal(alert.props['data-node-install-state'], 'error');
  assert.equal(alert.props['data-node-install-code'], 'consent-required');
});

await test('сборка 0802 и старые маркеры на месте', () => {
  assert.ok(CLIENT_SOURCE.includes('const CLIENT_BUILD = "0802";'));
  for (const marker of ['data-inventory-panel', 'data-inventory-state', 'data-node-install-panel', 'data-node-install-state']) {
    assert.ok(CLIENT_SOURCE.includes(marker), 'нет маркера ' + marker);
  }
});

const total = passed + failures.length;
if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(String(failure.error && failure.error.stack ? failure.error.stack : failure.error));
  }
  console.error('STRUCTURE PANELS VISIBILITY TEST FAILED: ' + failures.length + ' из ' + total);
  process.exit(1);
}
console.log('STRUCTURE PANELS VISIBILITY TEST OK: ' + passed + '/' + total);
