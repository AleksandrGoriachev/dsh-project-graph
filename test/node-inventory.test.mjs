/**
 * Задание 0772: read-only inventory библиотечных узлов Structure 1.1.0,
 * канонический класс analyst, effective model/provider, class mapping и
 * fail-closed сервис structure.inventory.v1.
 *
 * Тест не пишет в репозиторий и не читает чужие воркспейсы/живой store:
 * только фикстуры в памяти и schema-файл контракта.
 */
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { validateSchemaValue } from '../tools/contract-gate.mjs';
import {
  NODE_CAPABILITIES, NODE_CLASSES, nodeClassOf,
} from '../lib/node-classes.js';
import {
  MODEL_STATUSES,
  artifactSha256,
  baselineSha256,
  buildNodeInventory,
  canonicalJson,
  configSha256,
  nodeRefFromNode,
  normalizeCatalog,
  promptSha256,
  resolveProvider,
  sha256Hex,
  templateSha256,
} from '../lib/node-inventory.js';
import {
  CONSENT_REQUIRED,
  INVENTORY_METHODS,
  STRUCTURE_INVENTORY_SERVICE,
  createInventoryService,
  denyConsent,
  registerInventoryService,
} from '../lib/structure-inventory-service.js';

const ROOT = path.resolve(import.meta.dirname, '..');
const SCHEMA = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'contracts', 'structure-integration', 'schemas', 'node-inventory.schema.json'),
  'utf8',
));
const GENERATED_AT = '2026-12-23T12:00:00.000Z';
const WORKSPACE = 'example-workspace';
const DEPARTMENT = 'example-department';
const VERSION = ['1', '2', '0'].join('.');
const PROMPT = 'Аналитик: проверь факты.';
const TEMPLATE = { nodes: [{ id: 'analyst', classId: 'analyst' }], edges: [] };
const ARTIFACT = Buffer.from('artifact-bytes', 'utf8');
const CATALOG = [
  { id: 'deepseek', models: ['deepseek-v4.1-flash'] },
  { id: 'opencode', models: ['glm-5.3-flash'] },
  { id: 'offline-provider', models: ['offline-model'], available: false },
];
const AMBIGUOUS_CATALOG = [
  { id: 'deepseek', models: ['deepseek-v4.1-flash'] },
  { id: 'opencode', models: ['deepseek-v4.1-flash', 'glm-5.3-flash'] },
];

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

function directSha(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function libraryEntry(overrides = {}) {
  return {
    departmentId: DEPARTMENT,
    departmentVersion: VERSION,
    nodeId: 'analyst',
    classId: 'analyst',
    role: 'analyst',
    prompt: PROMPT,
    model: 'deepseek-v4.1-flash',
    agentPreset: 'readOnly',
    template: TEMPLATE,
    artifact: ARTIFACT,
    ...overrides,
  };
}

function installedRecord(overrides = {}) {
  const {
    workspace = WORKSPACE,
    version = VERSION,
    baseline = {},
    overrides: nodeOverrides = {},
    ...rest
  } = overrides;
  return {
    workspace,
    version,
    baseline: { departmentId: DEPARTMENT, departmentVersion: version, ...baseline },
    overrides: nodeOverrides,
    templateSha256: templateSha256(TEMPLATE),
    artifactSha256: artifactSha256(ARTIFACT),
    folder: 'departments/example-department',
    uid: 'example-node-1',
    ...rest,
  };
}

function build(overrides = {}) {
  return buildNodeInventory({
    workspace: WORKSPACE,
    generatedAt: GENERATED_AT,
    library: [libraryEntry()],
    installedRecords: [installedRecord()],
    catalog: CATALOG,
    ...overrides,
  });
}

function schemaErrors(inventory, label) {
  const errors = validateSchemaValue(SCHEMA, inventory);
  assert.deepEqual(
    errors,
    [],
    label + ': ' + errors.map((error) => error.keyword + '@' + error.path).join(', '),
  );
}

function nodeOf(inventory, nodeId = 'analyst') {
  const node = inventory.nodes.find((row) => row.nodeId === nodeId);
  assert.ok(node, 'узел ' + nodeId + ' есть в inventory');
  return node;
}

function libraryRowOf(inventory, nodeId = 'analyst') {
  const row = inventory.libraryEntries.find((entry) => entry.nodeId === nodeId);
  assert.ok(row, 'library entry ' + nodeId + ' есть в inventory');
  return row;
}

function collectKeys(value, keys = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, keys);
  } else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) {
      keys.add(key);
      collectKeys(item, keys);
    }
  }
  return keys;
}

function assertInventoryShape(inventory, label) {
  schemaErrors(inventory, label);
  const keys = collectKeys(inventory);
  for (const forbidden of ['prompt', 'sessions', 'rawSessions', 'credentials', 'consentId', 'runId', 'actorContext']) {
    assert.equal(keys.has(forbidden), false, label + ': запрещённый ключ ' + forbidden);
  }
  const text = JSON.stringify(inventory);
  assert.equal(text.includes(PROMPT), false, label + ': prompt-содержимое не утекает');
  for (const node of inventory.nodes) {
    if (node.folder !== undefined) {
      assert.equal(path.isAbsolute(node.folder), false, label + ': folder относительный');
      assert.equal(/^[A-Za-z]:/u.test(node.folder), false, label + ': folder не Windows-путь');
    }
  }
}

/* ------------------------------------------------------------------ */
/* 1. Канонический класс analyst                                      */
/* ------------------------------------------------------------------ */

await test('analyst: канонический read-only класс с явной возможностью analyze', () => {
  const klass = NODE_CLASSES.analyst;
  assert.ok(klass, 'класс analyst есть в реестре');
  assert.equal(klass.id, 'analyst');
  assert.equal(klass.kind, 'analyst');
  assert.equal(klass.title, 'Аналитик');
  for (const capability of NODE_CAPABILITIES) {
    assert.equal(typeof klass.capabilities[capability], 'boolean');
  }
  assert.equal(klass.capabilities.analyze, true, 'resolve: явная возможность анализа');
  for (const forbidden of [
    'writeProductCode', 'writeTests', 'editStructure', 'spawn', 'issueTasks', 'release',
    'design', 'review', 'accept', 'audit', 'critique', 'test', 'advise',
  ]) {
    assert.equal(klass.capabilities[forbidden], false, 'analyst не получает ' + forbidden);
  }
});

await test('реестр: прежние 13 классов, их порядок и возможности не тронуты', () => {
  const expected = {
    coordinator: ['issueTasks', 'spawn', 'editStructure'],
    worker: ['writeProductCode', 'writeTests'],
    designer: ['design'],
    reviewer: ['review'],
    judge: ['accept'],
    critic: ['critique'],
    tester: ['test', 'writeTests'],
    release: ['release'],
    auditor: ['audit'],
    adviser: ['advise'],
    security: ['audit'],
    timekeeper: [],
    janitor: [],
    analyst: ['analyze'],
  };
  assert.deepEqual(Object.keys(NODE_CLASSES), Object.keys(expected), 'порядок классов: analyst в конце');
  assert.deepEqual(
    [...NODE_CAPABILITIES],
    [
      'writeProductCode', 'writeTests', 'design', 'review', 'accept', 'audit', 'critique',
      'test', 'release', 'advise', 'issueTasks', 'spawn', 'editStructure', 'analyze',
    ],
    'возможности: прежние 13 и новая analyze в конце',
  );
  for (const [id, allowed] of Object.entries(expected)) {
    const klass = NODE_CLASSES[id];
    assert.ok(klass, 'класс ' + id);
    for (const capability of NODE_CAPABILITIES) {
      assert.equal(
        klass.capabilities[capability],
        allowed.includes(capability),
        id + '.' + capability,
      );
    }
    assert.equal(klass.id, id);
    assert.equal(klass.kind, id);
  }
});

await test('analyst: алиасы роли и явное объявление; нет маппинга в worker/adviser', () => {
  for (const role of ['analyst', 'Аналитик', 'аналитик']) {
    const result = nodeClassOf({ role });
    assert.equal(result.ok, true, 'роль ' + role + ' распознана');
    assert.equal(result.classId, 'analyst', 'роль ' + role + ' -> analyst');
  }
  assert.equal(nodeClassOf({ role: 'analyst' }).classId, 'analyst');
  assert.notEqual(nodeClassOf({ role: 'analyst' }).classId, 'worker');
  assert.notEqual(nodeClassOf({ role: 'analyst' }).classId, 'adviser');
  assert.equal(nodeClassOf({ role: 'worker' }).classId, 'worker', 'worker не подменяется аналитиком');
  assert.equal(nodeClassOf({ type: 'analyst' }).classId, 'analyst', 'явное объявление type сохраняется');
  assert.equal(nodeClassOf({ kind: 'analyst' }).classId, 'analyst', 'явное объявление kind сохраняется');
  assert.equal(nodeClassOf({ role: 'погромист' }).ok, false, 'неизвестная роль не становится analyst');
  assert.equal(nodeClassOf({ role: '' }).ok, false);
});

/* ------------------------------------------------------------------ */
/* 2. Канонизация, хэши и golden vectors                             */
/* ------------------------------------------------------------------ */

await test('canonicalJson: порядок ключей, вложенность, без пробелов, unicode', () => {
  const value = { z: 1, a: { d: 4, c: [3, { b: 2, a: 1 }] }, s: 'Аналитик' };
  assert.equal(
    canonicalJson(value),
    '{"a":{"c":[3,{"a":1,"b":2}],"d":4},"s":"Аналитик","z":1}',
  );
  assert.equal(canonicalJson({ b: 1, a: 2 }), canonicalJson({ a: 2, b: 1 }));
  assert.equal(canonicalJson({ a: undefined, b: 1 }), '{"b":1}');
  assert.equal(canonicalJson([undefined, 1]), '[null,1]');
  assert.throws(() => canonicalJson(Number.NaN), /нечисловое/u);
});

await test('promptSha256: golden vector и отсутствие нормализации', () => {
  const golden = 'edffd0ea0e425f04edc5fd75f0f0acc07c1e7d354e1765457b39be71d47f004f';
  assert.equal(promptSha256(PROMPT), golden);
  assert.equal(promptSha256(PROMPT), directSha(Buffer.from(PROMPT, 'utf8')));
  assert.notEqual(promptSha256(' ' + PROMPT), golden, 'пробелы не нормализуются');
  assert.notEqual(promptSha256(PROMPT + '\n'), golden);
  assert.throws(() => promptSha256(42), /строкой/u);
});

await test('configSha256: golden vector, канонизация и семантически эквивалентные конфиги', () => {
  const promptSha = promptSha256(PROMPT);
  const config = {
    agentPreset: 'readOnly',
    classId: 'analyst',
    model: 'deepseek-v4.1-flash',
    provider: 'deepseek',
    promptSha256: promptSha,
    role: 'analyst',
  };
  const golden = 'fffaa035537de1bb3afae7ee95b1f2c394a7cc7702d3ea7df40b83717ab65b3a';
  assert.equal(configSha256(config), golden);
  assert.equal(configSha256({
    role: 'analyst',
    promptSha256: promptSha,
    provider: 'deepseek',
    model: 'deepseek-v4.1-flash',
    classId: 'analyst',
    agentPreset: 'readOnly',
    extra: 'ignored',
  }), golden, 'порядок ключей и лишние поля не влияют');
  assert.equal(
    configSha256({ ...config, role: undefined }),
    configSha256({ ...config, role: null }),
    'role отсутствует = role null',
  );
  assert.equal(
    configSha256({ ...config, role: '' }),
    configSha256({ ...config, role: null }),
    'пустая роль не объявлена',
  );
  assert.equal(
    configSha256({ ...config, role: null }),
    '8f786da8f5fc88decb7cb42c06f6063b11b120a71e274585f819939f7414c4fb',
  );
  for (const change of [
    { provider: 'opencode' },
    { model: 'glm-5.3-flash' },
    { classId: 'worker' },
    { agentPreset: 'standard' },
    { role: 'worker' },
    { promptSha256: promptSha256('другой prompt') },
  ]) {
    assert.notEqual(configSha256({ ...config, ...change }), golden, 'изменение ' + Object.keys(change)[0]);
  }
  assert.throws(() => configSha256({ ...config, model: '' }), /model/u);
  assert.throws(() => configSha256({ ...config, promptSha256: 'zzz' }), /promptSha256/u);
  assert.throws(() => configSha256({ ...config, classId: 'Bad Class' }), /classId/u);
});

await test('templateSha256: golden vector, {nodes,edges}, порядок ключей и extra', () => {
  const template = { nodes: [{ id: 'a', classId: 'analyst' }], edges: [] };
  const golden = '36649295d6ca1c4df9cf11f3f49acf24169982ddce693267273548fde83741c7';
  assert.equal(templateSha256(template), golden);
  assert.equal(
    templateSha256({ edges: [], nodes: [{ classId: 'analyst', id: 'a' }], extra: 1 }),
    golden,
    'порядок ключей и лишние корневые поля не влияют',
  );
  assert.notEqual(
    templateSha256({ nodes: [], edges: [{ from: 'a', to: 'b' }] }),
    golden,
  );
  assert.throws(() => templateSha256(null), /объектом/u);
});

await test('artifactSha256: golden vector сырых байтов', () => {
  const golden = '6521df166eb07efaf36eba5b6bedefd9d6a252e9c80bab1c99653700ec71473c';
  assert.equal(artifactSha256(ARTIFACT), golden);
  assert.equal(artifactSha256(new Uint8Array(ARTIFACT)), golden);
  assert.equal(artifactSha256('artifact-bytes'), golden, 'строка трактуется как UTF-8 байты');
  assert.notEqual(artifactSha256(Buffer.from('artifact-bites', 'utf8')), golden);
  assert.throws(() => artifactSha256({}), /сырые байты/u);
});

await test('baselineSha256: отдельный снимок baseline, не configSha256', () => {
  const baseline = {
    departmentId: DEPARTMENT,
    departmentVersion: VERSION,
    consentId: 'consent-1',
  };
  const golden = '79242d5a8d42f0c015e8ea1cac18471a6b7cf085b7cc91322ce6024194ca651d';
  assert.equal(baselineSha256(baseline), golden);
  assert.notEqual(baselineSha256(baseline), directSha(''));
  assert.notEqual(baselineSha256(baseline), baselineSha256({ ...baseline, consentId: 'consent-2' }));
  assert.notEqual(baselineSha256(baseline), configSha256({
    agentPreset: 'readOnly',
    classId: 'analyst',
    model: 'deepseek-v4.1-flash',
    provider: 'deepseek',
    promptSha256: promptSha256(PROMPT),
    role: 'analyst',
  }), 'равенство configSha256 и baseline.sha256 не требуется и не подменяется');
});

/* ------------------------------------------------------------------ */
/* 3. Provider resolution: tri-state без fallback                     */
/* ------------------------------------------------------------------ */

await test('resolveProvider: явный provider, уникальный, ambiguous, unresolved, unavailable, no-model', () => {
  assert.deepEqual(
    resolveProvider({ provider: 'deepseek', model: 'deepseek-v4.1-flash', catalog: CATALOG }),
    { status: 'resolved', provider: 'deepseek', model: 'deepseek-v4.1-flash' },
  );
  assert.deepEqual(
    resolveProvider({ model: 'deepseek-v4.1-flash', catalog: CATALOG }),
    { status: 'resolved', provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    'без явного provider единственный доступный выбран',
  );
  assert.deepEqual(
    resolveProvider({ model: 'deepseek-v4.1-flash', catalog: AMBIGUOUS_CATALOG }),
    { status: 'model-ambiguous', provider: null, model: 'deepseek-v4.1-flash' },
  );
  assert.deepEqual(
    resolveProvider({ provider: 'deepseek', model: 'deepseek-v4.1-flash', catalog: AMBIGUOUS_CATALOG }),
    { status: 'resolved', provider: 'deepseek', model: 'deepseek-v4.1-flash' },
    'явный provider приоритетен над неоднозначностью',
  );
  assert.deepEqual(
    resolveProvider({ provider: 'ghost', model: 'deepseek-v4.1-flash', catalog: CATALOG }),
    { status: 'model-unresolved', provider: null, model: 'deepseek-v4.1-flash' },
  );
  assert.deepEqual(
    resolveProvider({ model: 'ghost-model', catalog: CATALOG }),
    { status: 'model-unresolved', provider: null, model: 'ghost-model' },
  );
  assert.deepEqual(
    resolveProvider({ provider: 'offline-provider', model: 'offline-model', catalog: CATALOG }),
    { status: 'model-unavailable', provider: null, model: 'offline-model' },
  );
  assert.deepEqual(
    resolveProvider({ model: 'offline-model', catalog: CATALOG }),
    { status: 'model-unavailable', provider: null, model: 'offline-model' },
  );
  assert.deepEqual(
    resolveProvider({ provider: 'deepseek', model: '', catalog: CATALOG }),
    { status: 'no-model', provider: null, model: null },
    'нет модели — no-model даже при явном provider',
  );
  assert.deepEqual(
    resolveProvider({ provider: 'deepseek', model: 'ghost-model', catalog: CATALOG }),
    { status: 'model-unresolved', provider: null, model: 'ghost-model' },
  );
});

await test('resolveProvider: недоступный провайдер не выбирается при живом альтернативном', () => {
  const catalog = [
    { id: 'deepseek', models: ['deepseek-v4.1-flash'], available: false },
    { id: 'opencode', models: ['deepseek-v4.1-flash'] },
  ];
  assert.deepEqual(
    resolveProvider({ model: 'deepseek-v4.1-flash', catalog }),
    { status: 'resolved', provider: 'opencode', model: 'deepseek-v4.1-flash' },
    'доступен ровно один провайдер модели',
  );
});

await test('resolveProvider: нет fallback на другую модель и на другого провайдера', () => {
  const unknown = resolveProvider({ provider: 'ghost', model: 'deepseek-v4.1-flash', catalog: CATALOG });
  assert.equal(unknown.status, 'model-unresolved');
  assert.equal(unknown.provider, null, 'никакой запасной провайдер не выбран');
  assert.equal(unknown.model, 'deepseek-v4.1-flash', 'модель не подменена');
  const ambiguous = resolveProvider({ model: 'deepseek-v4.1-flash', catalog: AMBIGUOUS_CATALOG });
  assert.equal(ambiguous.provider, null, 'при неоднозначности провайдер не угадан');
  const noModel = resolveProvider({ provider: 'deepseek', model: undefined, catalog: CATALOG });
  assert.equal(noModel.status, 'no-model');
  assert.equal(noModel.model, null, 'модель не придумана');
  assert.ok(!MODEL_STATUSES.includes('resolved-with-fallback'));
});

await test('normalizeCatalog: массив провайдеров, маршруты, объект и модели объектами', () => {
  assert.equal(resolveProvider({
    model: 'm1',
    catalog: [{ provider: 'p1', model: 'm1' }],
  }).provider, 'p1', 'маршрут provider/model');
  assert.equal(resolveProvider({
    model: 'm1',
    catalog: { p1: ['m1'] },
  }).provider, 'p1', 'объект provider -> models');
  assert.equal(resolveProvider({
    model: 'm1',
    catalog: [{ id: 'p1', models: [{ id: 'm1', name: 'M1' }, { id: 'm2' }] }],
  }).provider, 'p1', 'модели объектами');
  assert.equal(normalizeCatalog({ providers: [{ id: 'p1', models: ['m1'] }] }).has('p1'), true);
});

/* ------------------------------------------------------------------ */
/* 4. Inventory, class mapping, effective config и хэши              */
/* ------------------------------------------------------------------ */

await test('inventory: evaluable-узел, effective provider/model и контрактные хэши', () => {
  const inventory = build();
  assertInventoryShape(inventory, 'base');
  assert.equal(inventory.generatedAt, GENERATED_AT);
  assert.equal(inventory.workspace, WORKSPACE);
  const node = nodeOf(inventory);
  assert.equal(node.classIdDeclared, 'analyst');
  assert.equal(node.classIdDerived, 'analyst');
  assert.equal(node.classIdMismatch, false);
  assert.equal(node.evaluable, true);
  assert.equal(node.skipReason, null);
  assert.equal(node.modelStatus, 'resolved');
  assert.equal(node.provider, 'deepseek');
  assert.equal(node.model, 'deepseek-v4.1-flash');
  assert.equal(node.agentPreset, 'readOnly');
  assert.equal(node.folder, 'departments/example-department');
  assert.equal(node.uid, 'example-node-1');
  assert.equal(node.role, 'analyst');
  assert.equal(node.promptSha256, promptSha256(PROMPT));
  assert.equal(node.templateSha256, templateSha256(TEMPLATE));
  assert.equal(node.artifactSha256, artifactSha256(ARTIFACT));
  assert.equal(node.configSha256, configSha256({
    agentPreset: 'readOnly',
    classId: 'analyst',
    model: 'deepseek-v4.1-flash',
    provider: 'deepseek',
    promptSha256: promptSha256(PROMPT),
    role: 'analyst',
  }));
  const ref = nodeRefFromNode(node);
  assert.ok(ref, 'nodeRef у evaluable-узла');
  assert.equal(ref.workspace, WORKSPACE);
  assert.equal(ref.departmentId, DEPARTMENT);
  assert.equal(ref.departmentVersion, VERSION);
  assert.equal(ref.nodeId, 'analyst');
  assert.equal(ref.classId, 'analyst');
  assert.equal(ref.configSha256, node.configSha256);
  assert.equal(Object.hasOwn(ref, 'prompt'), false);
  const entry = libraryRowOf(inventory);
  assert.equal(entry.evaluable, true);
  assert.equal(entry.skipReason, null);
  assert.equal(entry.provider, undefined, 'libraryEntries не выдают effective provider');
  assert.equal(entry.model, 'deepseek-v4.1-flash');
  assert.equal(entry.promptSha256, node.promptSha256);
});

await test('effective config: baseline + overrides, приоритет overrides и новый digest', () => {
  const record = installedRecord({
    baseline: {
      nodes: {
        analyst: { model: 'glm-5.3-flash', prompt: 'baseline prompt' },
      },
    },
    overrides: {
      nodes: {
        analyst: { prompt: 'override prompt' },
      },
    },
  });
  const inventory = build({ installedRecords: [record] });
  const node = nodeOf(inventory);
  assert.equal(node.evaluable, true);
  assert.equal(node.model, 'glm-5.3-flash', 'baseline model сохранён');
  assert.equal(node.provider, 'opencode', 'провайдер выведен для модели baseline');
  assert.equal(node.promptSha256, promptSha256('override prompt'), 'overrides сильнее baseline');
  assert.notEqual(node.promptSha256, promptSha256('baseline prompt'));
  assert.equal(node.configSha256, configSha256({
    agentPreset: 'readOnly',
    classId: 'analyst',
    model: 'glm-5.3-flash',
    provider: 'opencode',
    promptSha256: promptSha256('override prompt'),
    role: 'analyst',
  }));
  assertInventoryShape(inventory, 'overrides');

  const changed = build({
    installedRecords: [installedRecord({
      overrides: { nodes: { analyst: { model: 'deepseek-v4.1-flash' } } },
    })],
  });
  const changedNode = nodeOf(changed);
  assert.equal(changedNode.provider, 'deepseek');
  assert.notEqual(changedNode.configSha256, node.configSha256, 'drift effective config меняет configSha256');
});

await test('effective model/provider: ambiguous, unresolved, unavailable, no-model', () => {
  const ambiguous = build({ catalog: AMBIGUOUS_CATALOG });
  const ambiguousNode = nodeOf(ambiguous);
  assert.equal(ambiguousNode.evaluable, false);
  assert.equal(ambiguousNode.skipReason, 'model-ambiguous');
  assert.equal(ambiguousNode.modelStatus, 'model-ambiguous');
  assert.equal(ambiguousNode.provider, undefined);
  assert.equal(ambiguousNode.model, undefined);
  assert.equal(ambiguousNode.configSha256, undefined);
  assertInventoryShape(ambiguous, 'ambiguous');

  const unresolved = build({
    installedRecords: [installedRecord({ overrides: { nodes: { analyst: { model: 'ghost-model' } } } })],
  });
  assert.equal(nodeOf(unresolved).evaluable, false);
  assert.equal(nodeOf(unresolved).skipReason, 'model-unresolved');
  assert.equal(nodeOf(unresolved).modelStatus, 'model-unresolved');

  const unavailable = build({
    catalog: [
      { id: 'deepseek', models: ['deepseek-v4.1-flash'], available: false },
    ],
    installedRecords: [installedRecord({
      overrides: { nodes: { analyst: { provider: 'deepseek' } } },
    })],
  });
  assert.equal(nodeOf(unavailable).evaluable, false);
  assert.equal(nodeOf(unavailable).skipReason, 'model-unavailable');
  assert.equal(nodeOf(unavailable).modelStatus, 'model-unavailable');

  const noModel = build({
    installedRecords: [installedRecord({ overrides: { nodes: { analyst: { model: '' } } } })],
  });
  assert.equal(nodeOf(noModel).evaluable, false);
  assert.equal(nodeOf(noModel).skipReason, 'no-model');
  assert.equal(nodeOf(noModel).modelStatus, 'no-model');
  for (const inventory of [unresolved, unavailable, noModel]) {
    const node = nodeOf(inventory);
    for (const field of [
      'classId', 'provider', 'model', 'agentPreset', 'promptSha256',
      'templateSha256', 'artifactSha256', 'configSha256',
    ]) {
      assert.equal(node[field], undefined, 'evaluable:false не выдаёт ' + field);
    }
  }
});

await test('class mapping: unknown и mismatch дают evaluable:false без nodeRef', () => {
  const unknown = build({
    installedRecords: [installedRecord({
      overrides: { nodes: { analyst: { classId: 'planner', role: 'planner' } } },
    })],
  });
  const unknownNode = nodeOf(unknown);
  assert.equal(unknownNode.classIdDeclared, 'planner');
  assert.equal(unknownNode.classIdDerived, null);
  assert.equal(unknownNode.classIdMismatch, true);
  assert.equal(unknownNode.evaluable, false);
  assert.equal(unknownNode.skipReason, 'class-unknown');
  assert.equal(unknownNode.modelStatus, 'resolved');
  assert.equal(nodeRefFromNode(unknownNode), null);

  const mismatch = build({
    installedRecords: [installedRecord({
      overrides: { nodes: { analyst: { role: 'worker' } } },
    })],
  });
  const mismatchNode = nodeOf(mismatch);
  assert.equal(mismatchNode.classIdDeclared, 'analyst', 'declared авторитетен');
  assert.equal(mismatchNode.classIdDerived, 'worker');
  assert.equal(mismatchNode.classIdMismatch, true);
  assert.equal(mismatchNode.evaluable, false);
  assert.equal(mismatchNode.skipReason, 'class-mismatch');
  assert.equal(mismatchNode.classId, undefined);
  assertInventoryShape(unknown, 'class-unknown');
  assertInventoryShape(mismatch, 'class-mismatch');
});

await test('class mapping: declared без роли и роль-алиас analyst', () => {
  const noRole = build({
    installedRecords: [installedRecord({
      baseline: { nodes: { analyst: { role: 'analyst' } } },
      overrides: { nodes: { analyst: { role: '' } } },
    })],
  });
  const node = nodeOf(noRole);
  assert.equal(node.classIdDerived, 'analyst', 'явное объявление класса сохраняется без роли');
  assert.equal(node.classIdMismatch, false);
  assert.equal(node.evaluable, true);
  assert.equal(node.role, undefined, 'необъявленная роль не выдаётся');
  assert.equal(node.configSha256, configSha256({
    agentPreset: 'readOnly',
    classId: 'analyst',
    model: 'deepseek-v4.1-flash',
    provider: 'deepseek',
    promptSha256: promptSha256(PROMPT),
    role: null,
  }));

  const alias = build({
    installedRecords: [installedRecord({
      overrides: { nodes: { analyst: { role: 'аналитик' } } },
    })],
  });
  assert.equal(nodeOf(alias).classIdDerived, 'analyst');
  assert.equal(nodeOf(alias).classIdMismatch, false);
  assert.equal(nodeOf(alias).role, undefined, 'кириллический алиас не объявленный slug');
});

await test('missing/invalid/drift: prompt, preset, hashes и template', () => {
  const noPrompt = build({
    installedRecords: [installedRecord({ overrides: { nodes: { analyst: { prompt: '' } } } })],
  });
  assert.equal(nodeOf(noPrompt).skipReason, 'missing-prompt');
  assert.equal(nodeOf(noPrompt).modelStatus, 'resolved');

  const noPreset = build({
    installedRecords: [installedRecord({ overrides: { nodes: { analyst: { agentPreset: '' } } } })],
  });
  assert.equal(nodeOf(noPreset).skipReason, 'missing-agent-preset');

  const badArtifact = build({
    installedRecords: [installedRecord({ artifactSha256: 'not-a-sha' })],
  });
  assert.equal(nodeOf(badArtifact).evaluable, false);
  assert.equal(nodeOf(badArtifact).skipReason, 'invalid-artifact-sha');

  const drifted = build({
    installedRecords: [installedRecord({
      templateSha256: templateSha256({ nodes: [], edges: [] }),
    })],
  });
  assert.equal(nodeOf(drifted).evaluable, false);
  assert.equal(nodeOf(drifted).skipReason, 'template-drift');
  assert.equal(nodeOf(drifted).modelStatus, 'resolved');

  const noLibrary = installedRecord({
    templateSha256: null,
    artifactSha256: null,
    baseline: {
      nodes: {
        analyst: {
          classId: 'analyst', role: 'analyst', prompt: PROMPT,
          model: 'deepseek-v4.1-flash', agentPreset: 'readOnly',
        },
      },
    },
  });
  const missing = build({ library: [], installedRecords: [noLibrary] });
  assert.equal(nodeOf(missing).skipReason, 'missing-template-sha');
  assert.equal(nodeOf(missing).evaluable, false);

  const noArtifact = installedRecord({
    artifactSha256: null,
    baseline: {
      nodes: {
        analyst: {
          classId: 'analyst', role: 'analyst', prompt: PROMPT,
          model: 'deepseek-v4.1-flash', agentPreset: 'readOnly',
        },
      },
    },
  });
  const missingArtifact = build({ library: [], installedRecords: [noArtifact] });
  assert.equal(nodeOf(missingArtifact).skipReason, 'missing-artifact-sha');
  assert.equal(nodeOf(missingArtifact).evaluable, false);
  for (const inventory of [noPrompt, noPreset, badArtifact, drifted, missing, missingArtifact]) {
    assertInventoryShape(inventory, 'missing/invalid/drift');
  }
});

await test('libraryEntries: class-unknown, provider только явный и валидная схема', () => {
  const onlyLibrary = buildNodeInventory({
    workspace: WORKSPACE,
    generatedAt: GENERATED_AT,
    library: [
      libraryEntry({ nodeId: 'planner', classId: 'planner', role: 'planner' }),
      libraryEntry({ nodeId: 'explicit', provider: 'deepseek' }),
    ],
    installedRecords: [],
    catalog: CATALOG,
  });
  assertInventoryShape(onlyLibrary, 'library-only');
  assert.deepEqual(onlyLibrary.nodes, []);
  const planner = libraryRowOf(onlyLibrary, 'planner');
  assert.equal(planner.evaluable, false);
  assert.equal(planner.skipReason, 'class-unknown');
  const explicit = libraryRowOf(onlyLibrary, 'explicit');
  assert.equal(explicit.provider, 'deepseek', 'явный provider шаблона сохранён');
  assert.equal(explicit.evaluable, true);

  const minimal = buildNodeInventory({
    workspace: WORKSPACE,
    generatedAt: GENERATED_AT,
    library: [],
    installedRecords: [],
    catalog: [],
  });
  schemaErrors(minimal, 'minimal');
  assert.deepEqual(minimal, {
    generatedAt: GENERATED_AT,
    workspace: WORKSPACE,
    nodes: [],
    libraryEntries: [],
  });
  assert.throws(() => buildNodeInventory({ library: [], installedRecords: [] }), /workspace/u);
});

await test('version namespace: configSha256 не зависит от версии, identity nodeRef — зависит', () => {
  const base = build();
  const next = buildNodeInventory({
    workspace: WORKSPACE,
    generatedAt: GENERATED_AT,
    library: [libraryEntry({ departmentVersion: '1.3.0' })],
    installedRecords: [installedRecord({
      version: '1.3.0',
      baseline: { departmentVersion: '1.3.0' },
    })],
    catalog: CATALOG,
  });
  const baseNode = nodeOf(base);
  const nextNode = nodeOf(next);
  assert.equal(nextNode.departmentVersion, '1.3.0');
  assert.equal(baseNode.departmentVersion, VERSION);
  assert.equal(baseNode.configSha256, nextNode.configSha256, 'configSha256 — namespace конфигурации, не версии');
  assert.equal(nodeRefFromNode(baseNode).departmentVersion, VERSION);
  assert.equal(nodeRefFromNode(nextNode).departmentVersion, '1.3.0');
  assert.notDeepEqual(nodeRefFromNode(baseNode), nodeRefFromNode(nextNode));
});

await test('baseline metadata: меняет baselineSha256, но не configSha256 effective-конфига', () => {
  const firstBaseline = { departmentId: DEPARTMENT, departmentVersion: VERSION, consentId: 'consent-1' };
  const secondBaseline = { departmentId: DEPARTMENT, departmentVersion: VERSION, consentId: 'consent-2' };
  const first = build({ installedRecords: [installedRecord({ baseline: firstBaseline })] });
  const second = build({ installedRecords: [installedRecord({ baseline: secondBaseline })] });
  assert.notEqual(baselineSha256(firstBaseline), baselineSha256(secondBaseline));
  assert.equal(nodeOf(first).configSha256, nodeOf(second).configSha256,
    'метаданные baseline не входят в canonical effective config');
});

await test('детерминизм: порядок library/installedRecords не меняет снимок', () => {
  const first = buildNodeInventory({
    workspace: WORKSPACE,
    generatedAt: GENERATED_AT,
    library: [
      libraryEntry({ nodeId: 'analyst' }),
      libraryEntry({ nodeId: 'designer', classId: 'designer', role: 'designer' }),
    ],
    installedRecords: [installedRecord()],
    catalog: CATALOG,
  });
  const second = buildNodeInventory({
    workspace: WORKSPACE,
    generatedAt: GENERATED_AT,
    library: [
      libraryEntry({ nodeId: 'designer', classId: 'designer', role: 'designer' }),
      libraryEntry({ nodeId: 'analyst' }),
    ],
    installedRecords: [installedRecord()],
    catalog: CATALOG,
  });
  assert.deepEqual(first, second);
  assert.deepEqual(first.nodes.map((node) => node.nodeId), ['analyst', 'designer']);
});

/* ------------------------------------------------------------------ */
/* 5. Сервис structure.inventory.v1: fail-closed и проводка           */
/* ------------------------------------------------------------------ */

function serviceSource() {
  return {
    workspace: WORKSPACE,
    generatedAt: GENERATED_AT,
    library: [libraryEntry()],
    installedRecords: [installedRecord()],
    catalog: CATALOG,
  };
}

await test('сервис: регистрация имени/методов и fail-closed consent-required', async () => {
  let reads = 0;
  let llmReads = 0;
  const runtime = {
    getInventorySource() {
      reads += 1;
      return serviceSource();
    },
    getLlm() {
      llmReads += 1;
      return { listProviders: async () => [{ id: 'deepseek' }], listModels: async () => [] };
    },
  };
  let registeredName = null;
  let registeredService = null;
  const ctx = {
    provide(name, value) {
      registeredName = name;
      registeredService = value;
      return () => {};
    },
    logger: { warn() {} },
  };
  const result = registerInventoryService(ctx, runtime, {});
  assert.ok(result, 'сервис зарегистрирован');
  assert.equal(registeredName, STRUCTURE_INVENTORY_SERVICE);
  assert.equal(registeredName, 'structure.inventory.v1');
  assert.deepEqual(registeredService.methods, [...INVENTORY_METHODS]);
  for (const method of INVENTORY_METHODS) {
    assert.equal(typeof registeredService[method], 'function', 'метод ' + method);
  }
  const requests = [
    undefined,
    null,
    {},
    {
      actorContext: {
        sessionId: 'forged', runId: 'forged', nodeId: 'analyst',
        classId: 'analyst', department: DEPARTMENT, scope: 'read',
        resolvedBy: 'host',
      },
      consentId: 'forged-consent',
      target: { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' },
    },
  ];
  for (const method of INVENTORY_METHODS) {
    for (const request of requests) {
      const answer = await registeredService[method](request);
      assert.deepEqual(answer, {
        ok: false, code: CONSENT_REQUIRED, error: CONSENT_REQUIRED,
      }, method + ' fail-closed');
      assert.equal(Object.hasOwn(answer, 'inventory'), false);
      assert.equal(Object.hasOwn(answer, 'targets'), false);
      assert.equal(Object.hasOwn(answer, 'node'), false);
      assert.equal(Object.hasOwn(answer, 'context'), false);
      assert.equal(JSON.stringify(answer).includes(PROMPT), false);
      assert.equal(JSON.stringify(answer).includes(WORKSPACE), false);
    }
  }
  assert.equal(reads, 0, 'до consent источник не читается');
  assert.equal(llmReads, 0, 'до consent каталог llm не читается');
  assert.deepEqual(denyConsent(), { ok: false, code: 'consent-required', error: 'consent-required' });
});

await test('сервис: 0773-хук authorize — отказ без чтения источника и канонический код', async () => {
  let reads = 0;
  const service = createInventoryService({
    authorize: () => ({ ok: false, code: 'target-not-allowed' }),
    readSource: () => {
      reads += 1;
      return serviceSource();
    },
  });
  const answer = await service.inventoryNodes({ target: { workspace: WORKSPACE } });
  assert.deepEqual(answer, { ok: false, code: 'target-not-allowed', error: 'target-not-allowed' });
  assert.equal(reads, 0);
});

await test('сервис: с host-разрешённым доступом отдаёт read-only inventory без prompt', async () => {
  const service = createInventoryService({
    authorize: ({ operation }) => ({ ok: true, operation }),
    readSource: () => serviceSource(),
    now: () => new Date(GENERATED_AT),
  });
  const inventoryAnswer = await service.inventoryNodes({ target: { workspace: WORKSPACE } });
  assert.equal(inventoryAnswer.ok, true);
  assertInventoryShape(inventoryAnswer.inventory, 'service-inventory');
  assert.equal(nodeOf(inventoryAnswer.inventory).evaluable, true);

  const targets = await service.listTargets({ target: { workspace: WORKSPACE } });
  assert.equal(targets.ok, true);
  assert.deepEqual(targets.targets, [{
    workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst',
  }]);

  const snapshot = await service.snapshotNode({
    target: { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' },
  });
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.node.nodeId, 'analyst');
  assert.equal(Object.hasOwn(snapshot.node, 'prompt'), false);

  const context = await service.getNodeEvaluationContext({
    target: { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'analyst' },
  });
  assert.equal(context.ok, true);
  assert.equal(context.context.evaluable, true);
  assert.equal(context.context.classIdMismatch, false);
  assert.equal(context.context.modelStatus, 'resolved');
  assert.equal(context.context.nodeRef.configSha256, snapshot.node.configSha256);
  assert.equal(JSON.stringify(context).includes(PROMPT), false);
  assert.equal(Object.hasOwn(context.context, 'prompt'), false);

  const missing = await service.snapshotNode({
    target: { workspace: WORKSPACE, departmentId: DEPARTMENT, nodeId: 'ghost' },
  });
  assert.deepEqual(missing, { ok: false, code: 'node-not-found', error: 'node-not-found' });
});

await test('сервис: источник и каталог читаются из host-состояния (runtime + llm)', async () => {
  const runtime = {
    inventorySource: {
      workspace: WORKSPACE,
      generatedAt: GENERATED_AT,
      library: [libraryEntry()],
      installedRecords: [installedRecord()],
    },
    getLlm: () => ({
      async listProviders() {
        return [{ id: 'deepseek', name: 'DeepSeek' }, { id: 'opencode', name: 'OpenCode' }];
      },
      async listModels(provider) {
        if (provider === 'deepseek') return [{ id: 'deepseek-v4.1-flash', name: 'Flash' }];
        return [{ id: 'glm-5.3-flash', name: 'GLM' }];
      },
    }),
  };
  let registered = null;
  const ctx = { provide(name, value) { registered = value; return () => {}; } };
  const result = registerInventoryService(ctx, runtime, {}, {
    authorize: () => ({ ok: true }),
  });
  assert.ok(result);
  const answer = await registered.inventoryNodes({ target: { workspace: WORKSPACE } });
  assert.equal(answer.ok, true);
  const node = nodeOf(answer.inventory);
  assert.equal(node.evaluable, true);
  assert.equal(node.provider, 'deepseek', 'провайдер взят из каталога host llm');
  assert.equal(node.modelStatus, 'resolved');
});

await test('сервис: без ctx.provide регистрация не падает и не выдумывает сервис', () => {
  assert.equal(registerInventoryService({}, {}), null);
  assert.equal(registerInventoryService(null, {}), null);
  let warned = false;
  const ctx = {
    provide() { throw new Error('service exists'); },
    logger: { warn() { warned = true; } },
  };
  const result = registerInventoryService(ctx, {});
  assert.equal(result, null);
  assert.equal(warned, true);
});

/* ------------------------------------------------------------------ */

const total = passed + failures.length;
if (failures.length > 0) {
  for (const failure of failures) {
    console.error('FAIL: ' + failure.name);
    console.error(String(failure.error && failure.error.stack ? failure.error.stack : failure.error));
  }
  console.error('NODE INVENTORY TEST FAILED: ' + failures.length + ' из ' + total);
  process.exit(1);
}
console.log('NODE INVENTORY TEST OK: ' + passed + '/' + total);
