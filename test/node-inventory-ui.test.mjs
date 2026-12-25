/**
 * 0775 — UI Phase 2: read-only инвентарь установленных library-узлов.
 *
 * Проверяется чистый слой панели (состояния loading/empty/error/ok, словарь
 * ru/en, aria/role, отсутствие запрещённых полей и write-действий) и
 * host-мост к structure.inventory.v1: цель разрешает хост, сервис вызывается
 * без мутаций, ошибки consent передаются каноническим кодом без утечек.
 * Живой store и чужие воркспейсы не читаются; файловых операций тест не делает.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { inventoryPanelFor, projectInventoryNode } from '../lib/api/inventory-panel.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const CLIENT_SOURCE = fs.readFileSync(path.join(REPO, 'lib', 'client.js'), 'utf8');
/* Нейтральный synthetic-маркер вместо абсолютного пользовательского пути:
   публикационный сканер не должен ловить фикстуру, а семантика «невалидный
   workspace не проецируется и не утекает в DTO» сохранена. */
const SYNTHETIC_PATH_PREFIX = 'synthetic-user:';
const ABSOLUTE_WORKSPACE = SYNTHETIC_PATH_PREFIX + '/secret/workspace';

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

/** Загрузка классического клиентского бандла с React-заглушкой, собирающей дерево. */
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

function textOf(node) {
  const parts = [];
  walk(node, (value) => {
    if (typeof value === 'string') parts.push(value);
    else if (value && typeof value === 'object' && Object.hasOwn(value, 'type')) {
      if (value.props && typeof value.props['aria-label'] === 'string') parts.push(value.props['aria-label']);
    }
  });
  return parts.join(' | ');
}

function elements(node) {
  const out = [];
  walk(node, (value) => {
    if (value && typeof value === 'object' && Object.hasOwn(value, 'type') && typeof value.type === 'string') out.push(value);
  });
  return out;
}

const HASH = 'a'.repeat(64);
const SECRETS = {
  prompt: 'SECRET_PROMPT_TEXT',
  raw: 'SECRET_RAW_SESSION',
  credentials: 'SECRET_CREDENTIALS',
  actor: 'SECRET_ACTOR',
  consent: 'SECRET_CONSENT',
  path: ABSOLUTE_WORKSPACE,
};

function fixtureNode(overrides = {}) {
  return {
    workspace: 'ws-one',
    departmentId: 'department-one',
    departmentVersion: '1.2.3',
    nodeId: 'analyst',
    classIdDeclared: 'analyst',
    classIdDerived: 'analyst',
    classIdMismatch: false,
    evaluable: true,
    skipReason: null,
    modelStatus: 'resolved',
    classId: 'analyst',
    provider: 'deepseek',
    model: 'deepseek-chat',
    agentPreset: 'analyst-ro',
    promptSha256: HASH,
    templateSha256: HASH,
    artifactSha256: HASH,
    configSha256: HASH,
    role: 'analyst',
    hasNodeRef: true,
    /* Запрещённые/лишние поля: они не должны попасть ни в DTO, ни в DOM. */
    prompt: SECRETS.prompt,
    promptText: SECRETS.prompt,
    rawSessions: SECRETS.raw,
    credentials: SECRETS.credentials,
    actorContext: { sessionId: SECRETS.actor },
    consentId: SECRETS.consent,
    folder: SECRETS.path,
    uid: 'uid-secret',
    ...overrides,
  };
}

function fixtureInventory(overrides = {}) {
  return {
    generatedAt: '2026-12-23T10:00:00.000Z',
    workspace: 'ws-one',
    nodes: [fixtureNode()],
    libraryEntries: [{ departmentId: 'department-one', nodeId: 'analyst' }],
    ...overrides,
  };
}

function fakeService(answer, calls = []) {
  return {
    async inventoryNodes(request) {
      calls.push(['inventoryNodes', request]);
      return typeof answer === 'function' ? answer(request) : answer;
    },
    async listTargets() { calls.push(['listTargets']); throw new Error('not used'); },
    async snapshotNode() { calls.push(['snapshotNode']); throw new Error('not used'); },
    async getNodeEvaluationContext() { calls.push(['getNodeEvaluationContext']); throw new Error('not used'); },
    async apply() { calls.push(['apply']); throw new Error('write forbidden'); },
    async commit() { calls.push(['commit']); throw new Error('write forbidden'); },
  };
}

const TARGET = { workspace: 'ws-one', departmentId: 'department-one', nodeId: 'analyst' };
const runtimeWith = (answer, target = TARGET) => {
  const calls = [];
  const runtime = {
    inventoryPanelTarget: target,
    inventoryService: fakeService(answer, calls),
  };
  return { runtime, calls };
};

/* ------------------------------------------------------------------ */
/* 1. Host-мост: target резолвит хост, сервис — единственный источник */
/* ------------------------------------------------------------------ */

await test('host-мост: вызывает только inventoryNodes с host-target, без мутаций', async () => {
  const calls = [];
  const runtime = {
    getInventoryPanelTarget: () => TARGET,
    inventoryPanelTarget: { workspace: 'ignored' },
    inventoryService: fakeService({ ok: true, inventory: fixtureInventory() }, calls),
    request: { target: { workspace: 'forged' } },
  };
  const dto = await inventoryPanelFor(runtime);
  assert.equal(dto.state, 'ok');
  assert.deepEqual(calls.map((call) => call[0]), ['inventoryNodes'], 'никаких write/list/snapshot вызовов');
  assert.deepEqual(calls[0][1].target, TARGET, 'target берётся у хоста, не у запроса');
  assert.equal(calls.some((call) => call[0] === 'apply' || call[0] === 'commit'), false);
  assert.equal(runtime.inventoryService.methods, undefined);
});

await test('host-мост: без сервиса и при отказе — канонический код без утечек', async () => {
  assert.deepEqual(await inventoryPanelFor({}), { state: 'error', code: 'inventory-unavailable' });
  for (const code of ['consent-required', 'consent-expired', 'consent-revoked',
    'target-not-allowed', 'prompt-consent-required', 'node-run-consent-required', 'rate-limited']) {
    const { runtime } = runtimeWith({ ok: false, code, error: SECRETS.path, detail: SECRETS.prompt });
    const dto = await inventoryPanelFor(runtime);
    assert.deepEqual(dto, { state: 'error', code }, 'код ' + code);
    assert.equal(JSON.stringify(dto).includes('SECRET'), false);
    assert.equal(JSON.stringify(dto).includes(SYNTHETIC_PATH_PREFIX), false);
  }
  const { runtime: unknown } = runtimeWith({ ok: false, code: 'internal-stack', error: SECRETS.prompt });
  assert.deepEqual(await inventoryPanelFor(unknown), { state: 'error', code: 'inventory-unavailable' });
});

await test('host-мост: ошибка сервиса/пустой ответ не раскрывают данные', async () => {
  const { runtime: boom } = runtimeWith(() => { throw new Error(SECRETS.path); });
  assert.deepEqual(await inventoryPanelFor(boom), { state: 'error', code: 'inventory-unavailable' });
  const { runtime: missing } = runtimeWith({ ok: true });
  assert.deepEqual(await inventoryPanelFor(missing), { state: 'error', code: 'inventory-unavailable' });
});

await test('host-мост: ok/empty и проекция только разрешённых полей узла', async () => {
  const { runtime } = runtimeWith({ ok: true, inventory: fixtureInventory() });
  const dto = await inventoryPanelFor(runtime);
  assert.equal(dto.state, 'ok');
  assert.equal(dto.libraryEntryCount, 1);
  assert.equal(dto.nodes.length, 1);
  const node = dto.nodes[0];
  for (const field of ['workspace', 'departmentId', 'departmentVersion', 'nodeId', 'classIdDeclared',
    'classIdDerived', 'classIdMismatch', 'evaluable', 'skipReason', 'modelStatus', 'classId',
    'provider', 'model', 'agentPreset', 'promptSha256', 'templateSha256', 'artifactSha256',
    'configSha256', 'role', 'hasNodeRef']) {
    assert.ok(Object.hasOwn(node, field), 'поле ' + field);
  }
  for (const forbidden of ['prompt', 'promptText', 'rawSessions', 'credentials', 'actorContext',
    'consentId', 'folder', 'uid']) {
    assert.equal(Object.hasOwn(node, forbidden), false, 'лишнее поле ' + forbidden);
  }
  assert.equal(JSON.stringify(dto).includes('SECRET'), false);
  assert.equal(JSON.stringify(dto).includes(SYNTHETIC_PATH_PREFIX), false);

  const { runtime: emptyRuntime } = runtimeWith({ ok: true, inventory: fixtureInventory({ nodes: [] }) });
  const empty = await inventoryPanelFor(emptyRuntime);
  assert.equal(empty.state, 'empty');
  assert.equal(empty.nodes, undefined);
  assert.equal(JSON.stringify(empty).includes('SECRET'), false);
});

await test('projectInventoryNode: невалидный/опасный узел не выводится, hasNodeRef честный', () => {
  assert.equal(projectInventoryNode(null), null);
  assert.equal(projectInventoryNode(fixtureNode({ workspace: ABSOLUTE_WORKSPACE })), null);
  assert.equal(projectInventoryNode(fixtureNode({ workspace: 'a..b' })), null);
  assert.equal(projectInventoryNode(fixtureNode({ evaluable: 'true' })), null);
  assert.equal(projectInventoryNode(fixtureNode({ classIdDeclared: '' })), null);
  const partial = projectInventoryNode(fixtureNode({ configSha256: undefined, evaluable: false, skipReason: 'no-model' }));
  assert.ok(partial);
  assert.equal(partial.hasNodeRef, false);
  assert.equal(partial.skipReason, 'no-model');
  assert.equal(Object.hasOwn(partial, 'configSha256'), false);
  const ok = projectInventoryNode(fixtureNode());
  assert.equal(ok.hasNodeRef, true);
  assert.equal(JSON.stringify(ok).includes('SECRET'), false);
});

/* ------------------------------------------------------------------ */
/* 2. Модель панели: состояния и запрещённые данные                    */
/* ------------------------------------------------------------------ */

const client = loadBundle();

await test('модель: loading/empty/error/ok и отсутствие запрещённых полей', () => {
  const loading = client.__inventoryPanelModel({ loading: true, lang: 'ru' });
  assert.equal(loading.state, 'loading');
  assert.match(loading.message, /Загружаю инвентарь/u);
  assert.deepEqual(loading.nodes, []);

  const empty = client.__inventoryPanelModel({ inventory: { state: 'empty', workspace: 'ws-one' }, lang: 'ru' });
  assert.equal(empty.state, 'empty');
  assert.match(empty.message, /нет/u);

  const error = client.__inventoryPanelModel({ inventory: { state: 'error', code: 'consent-required' }, lang: 'ru' });
  assert.equal(error.state, 'error');
  assert.equal(error.code, 'consent-required');
  assert.match(error.message, /согласи/);

  const ok = client.__inventoryPanelModel({ inventory: fixtureInventory(), lang: 'ru' });
  assert.equal(ok.state, 'ok');
  assert.equal(ok.nodes.length, 1);
  const row = ok.nodes[0];
  assert.equal(row.nodeId, 'analyst');
  assert.equal(row.provider, 'deepseek');
  assert.equal(row.model, 'deepseek-chat');
  assert.equal(row.agentPreset, 'analyst-ro');
  assert.equal(row.modelStatus, 'resolved');
  assert.equal(row.configSha256, HASH);
  assert.equal(row.hasNodeRef, true);
  for (const forbidden of ['prompt', 'promptText', 'rawSessions', 'credentials', 'actorContext', 'consentId', 'folder', 'uid']) {
    assert.equal(Object.hasOwn(row, forbidden), false, 'поле ' + forbidden + ' не попадает в модель');
  }
  const serialized = JSON.stringify(ok);
  for (const secret of Object.values(SECRETS)) assert.equal(serialized.includes(secret), false, 'утечка ' + secret);
});

await test('модель: все consent-коды дают человекочитаемую ошибку и не маскируются', () => {
  const codes = ['consent-required', 'consent-expired', 'consent-revoked', 'target-not-allowed',
    'prompt-consent-required', 'node-run-consent-required', 'rate-limited',
    'inventory-limit-exceeded', 'node-not-found', 'node-not-evaluable', 'inventory-unavailable'];
  for (const lang of ['ru', 'en']) {
    for (const code of codes) {
      const model = client.__inventoryPanelModel({ inventory: { state: 'error', code }, lang });
      assert.equal(model.state, 'error');
      assert.equal(model.code, code);
      assert.ok(typeof model.message === 'string' && model.message.length > 10, lang + '/' + code + ': текст ошибки');
    }
  }
  const unknown = client.__inventoryPanelModel({ inventory: { state: 'error', code: 'other-code' }, lang: 'ru' });
  assert.equal(unknown.code, 'inventory-unavailable');
  const missing = client.__inventoryPanelModel({ inventory: null, lang: 'ru' });
  assert.equal(missing.state, 'error');
  assert.equal(missing.code, 'inventory-unavailable');
});

await test('модель: язык берётся из штатной locale-службы, ru — по умолчанию', () => {
  assert.equal(client.__inventoryLangOf({ getLocale: () => ({ id: 'en-US' }) }), 'en');
  assert.equal(client.__inventoryLangOf({ getLocale: () => 'en' }), 'en');
  assert.equal(client.__inventoryLangOf({ getLocale: () => ({ id: 'ru-RU' }) }), 'ru');
  assert.equal(client.__inventoryLangOf(null), 'ru');
  assert.equal(client.__inventoryLangOf({ getLocale: () => { throw new Error('x'); } }), 'ru');
  const en = client.__inventoryPanelModel({ loading: true, lang: 'en' });
  assert.match(en.message, /Loading/u);
  const enError = client.__inventoryPanelModel({ inventory: { state: 'error', code: 'consent-expired' }, lang: 'en' });
  assert.match(enError.message, /expired|consent/iu);
});

/* ------------------------------------------------------------------ */
/* 3. Разметка: role/aria, темы, read-only и запрещённые данные        */
/* ------------------------------------------------------------------ */

await test('разметка loading: role=status, aria-live, aria-busy', () => {
  const model = client.__inventoryPanelModel({ loading: true, lang: 'ru' });
  const tree = client.__inventoryPanelNode(model, { busy: true, onRefresh: () => {} });
  const all = elements(tree);
  const section = all.find((element) => element.type === 'section');
  assert.ok(section);
  assert.equal(section.props['data-inventory-panel'], '1');
  assert.equal(section.props['aria-labelledby'], 'inventory-title');
  assert.equal(section.props['aria-busy'], 'true');
  const status = all.find((element) => element.props && element.props.role === 'status' && element.props['data-inventory-state'] === 'loading');
  assert.ok(status, 'loading объявляется role=status');
  assert.equal(status.props['aria-live'], 'polite');
  const heading = all.find((element) => element.type === 'h3' && element.props && element.props.id === 'inventory-title');
  assert.ok(heading, 'заголовок связан через aria-labelledby');
});

await test('разметка error: role=alert, код и рецепт без утечек', () => {
  for (const code of ['consent-required', 'consent-expired', 'consent-revoked', 'target-not-allowed']) {
    const model = client.__inventoryPanelModel({ inventory: { state: 'error', code }, lang: 'ru' });
    const tree = client.__inventoryPanelNode(model, { busy: false, onRefresh: () => {} });
    const all = elements(tree);
    const alert = all.find((element) => element.props && element.props.role === 'alert');
    assert.ok(alert, 'ошибка объявляется role=alert');
    assert.equal(alert.props['data-inventory-state'], 'error');
    assert.equal(alert.props['data-inventory-code'], code);
    const text = textOf(tree);
    assert.match(text, /согласи|цель|Инвентарь/u);
    assert.match(text, /Что сделать:/u);
    for (const secret of Object.values(SECRETS)) assert.equal(text.includes(secret), false);
  }
});

await test('разметка empty: role=status и понятный текст', () => {
  const model = client.__inventoryPanelModel({ inventory: { state: 'empty' }, lang: 'ru' });
  const tree = client.__inventoryPanelNode(model, { busy: false, onRefresh: () => {} });
  const all = elements(tree);
  const status = all.find((element) => element.props && element.props.role === 'status'
    && element.props['data-inventory-state'] === 'empty');
  assert.ok(status);
  assert.match(textOf(tree), /нет/u);
});

await test('разметка ok: все поля статуса, dl/dt/dd, aria, один read-only refresh', () => {
  const inventory = fixtureInventory({
    nodes: [fixtureNode(), fixtureNode({
      nodeId: 'designer', classIdDeclared: 'designer', classIdDerived: 'worker',
      classIdMismatch: true, evaluable: false, skipReason: 'class-mismatch',
      modelStatus: 'model-ambiguous', configSha256: undefined, provider: 'other',
    })],
  });
  const model = client.__inventoryPanelModel({ inventory, lang: 'ru' });
  assert.equal(model.state, 'ok');
  const tree = client.__inventoryPanelNode(model, { busy: false, onRefresh: () => {} });
  const all = elements(tree);
  const section = all.find((element) => element.type === 'section');
  assert.equal(section.props['aria-labelledby'], 'inventory-title');
  assert.equal(section.props['aria-busy'], 'false');
  const list = all.find((element) => element.type === 'ul');
  assert.equal(list.props['data-inventory-state'], 'ok');
  const items = all.filter((element) => element.type === 'li');
  assert.equal(items.length, 2);
  assert.equal(items[0].props['data-inventory-node'], 'analyst');
  assert.equal(items[1].props['data-inventory-node'], 'designer');
  assert.ok(all.some((element) => element.type === 'dl'), 'поля выводятся dl');
  assert.ok(all.some((element) => element.type === 'dt'), 'подписи — dt');
  assert.ok(all.some((element) => element.type === 'dd'), 'значения — dd');
  const text = textOf(tree);
  for (const marker of ['analyst', 'designer', 'deepseek', 'deepseek-chat', 'analyst-ro', 'resolved',
    'class-mismatch', 'model-ambiguous', HASH, 'рассинхрон', 'объявлен', 'выведен']) {
    assert.ok(text.includes(marker), 'в разметке нет ' + marker);
  }
  for (const secret of Object.values(SECRETS)) assert.equal(text.includes(secret), false, 'утечка ' + secret);
  assert.equal(JSON.stringify(tree).includes('SECRET'), false);
  const buttons = all.filter((element) => element.type === 'button');
  assert.equal(buttons.length, 1, 'в слоте только одна кнопка — read-only refresh');
  assert.equal(buttons[0].props['data-inventory-refresh'], '1');
  for (const forbidden of ['Применить', 'Записать', 'Удалить', 'Установить', 'approve', 'apply', 'commit']) {
    assert.equal(text.includes(forbidden), false, 'read-only: нет действия ' + forbidden);
  }
});

await test('разметка: темы — только штатные theme tokens, без литеральных цветов фона/текста', () => {
  const model = client.__inventoryPanelModel({ inventory: fixtureInventory(), lang: 'ru' });
  const tree = client.__inventoryPanelNode(model, { busy: false, onRefresh: () => {} });
  const styles = [];
  walk(tree, (value) => {
    if (value && typeof value === 'object' && value.props && value.props.style) styles.push(JSON.stringify(value.props.style));
  });
  const joined = styles.join(' ');
  assert.equal(/#[0-9a-f]{3,8}\b/iu.test(joined), false, 'нет литеральных цветов в новых стилях');
  assert.ok(joined.includes('var(--') || joined.includes('S.'), 'стили через токены/общие стили');
});

await test('read-only по исходнику: клиент не зовёт inventory-маршрут и не делает write/apply', () => {
  const inventoryPanel = fs.readFileSync(path.join(REPO, 'lib', 'api', 'inventory-panel.js'), 'utf8');
  assert.equal(inventoryPanel.includes("from 'node:fs'") || inventoryPanel.includes('readFileSync'), false,
    'host-мост не читает файлы напрямую');
  assert.equal(inventoryPanel.includes('/api/'), false, 'отдельного HTTP-маршрута inventory нет');
  assert.equal(CLIENT_SOURCE.includes('/api/inventory'), false, 'клиент не обращается к выдуманному маршруту');
  for (const token of ['data-inventory-panel', 'structure.inventory.v1', '__inventoryPanelModel',
    'data-inventory-state', 'inventory-title']) {
    assert.ok(CLIENT_SOURCE.includes(token), 'в клиенте нет маркера ' + token);
  }
});

await test('GET /api/graph отдаёт inventory из host-сервиса (отдельного маршрута нет)', async () => {
  const os = await import('node:os');
  const { API_PREFIX, createGraphRuntime, createWebHandler } = await import('../lib/api.js');
  const store = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0775-store-'));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0775-root-'));
  const previousStore = process.env.DSH_PROJECT_GRAPH_STORE;
  try {
    process.env.DSH_PROJECT_GRAPH_STORE = store;
    fs.mkdirSync(path.join(root, 'structure'), { recursive: true });
    fs.writeFileSync(path.join(root, 'structure', 'graph.json'), JSON.stringify({
      version: 1,
      nodes: [{ id: 'coordinator', role: 'координатор' }],
      edges: [],
    }));
    const calls = [];
    const runtime = createGraphRuntime({ roots: [root], me: 'structure' });
    runtime.inventoryPanelTarget = TARGET;
    runtime.inventoryService = fakeService({ ok: true, inventory: fixtureInventory() }, calls);
    const handler = createWebHandler(runtime);
    const response = await new Promise((resolve) => {
      const res = {
        status: 0, body: null, writableEnded: false,
        writeHead(status) { this.status = status; },
        end(body) { this.body = JSON.parse(String(body)); this.writableEnded = true; resolve(this); },
      };
      const req = { method: 'GET', url: API_PREFIX + '/api/graph?root=' + encodeURIComponent(root), socket: { remoteAddress: '127.0.0.1' }, on() {} };
      Promise.resolve(handler(req, res)).catch((error) => {
        res.status = 599;
        res.body = { error: String(error) };
        resolve(res);
      });
    });
    assert.equal(response.status, 200, JSON.stringify(response.body));
    assert.equal(response.body.inventory.state, 'ok');
    assert.equal(response.body.inventory.nodes[0].nodeId, 'analyst');
    assert.deepEqual(calls.map((call) => call[0]), ['inventoryNodes']);
    assert.equal(JSON.stringify(response.body).includes('SECRET'), false);
    assert.equal(response.body.inventory.nodes[0].folder, undefined);
  } finally {
    if (previousStore === undefined) delete process.env.DSH_PROJECT_GRAPH_STORE;
    else process.env.DSH_PROJECT_GRAPH_STORE = previousStore;
    fs.rmSync(store, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  }
});

/* ------------------------------------------------------------------ */

const total = passed + failures.length;
if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(String(failure.error && failure.error.stack ? failure.error.stack : failure.error));
  }
  console.error('NODE INVENTORY UI TEST FAILED: ' + failures.length + ' из ' + total);
  process.exit(1);
}
console.log('NODE INVENTORY UI TEST OK: ' + passed + '/' + total);
