/**
 * 0754: совместимость с DSH 0.3.0 (и откат на 0.2.2-rc.5).
 *
 * Тест читает только локальные файлы: манифест, лок, клиент, серверные модули
 * и модули политики/гейта. Сети, /tmp и записи на диск нет. Проверяются
 * смысловые строки, а не наличие файлов: engines.dsh, React 19 в devDeps и
 * локе, живые точки входа клиента и сервера, отсутствие удалённых API.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const pkgText = read('package.json');
const pkg = JSON.parse(pkgText);
const lock = read('pnpm-lock.yaml').replace(/\r\n/gu, '\n');
const client = read('lib/client.js');
const spawn = read('lib/spawn.js');
const index = read('lib/index.js');
const structurePolicy = read('lib/structure-policy.js');
const obligationsGate = read('lib/obligations-gate.js');

/** Версия semver: основные числа и prerelease-идентификаторы. */
function parseVersion(value) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u.exec(String(value).trim());
  assert.ok(match, 'не разобрана версия: ' + value);
  return {
    main: [Number(match[1]), Number(match[2]), Number(match[3])],
    pre: match[4] ? match[4].split('.') : null,
  };
}

function compareVersions(leftValue, rightValue) {
  const left = parseVersion(leftValue);
  const right = parseVersion(rightValue);
  for (let at = 0; at < 3; at += 1) {
    if (left.main[at] !== right.main[at]) return left.main[at] < right.main[at] ? -1 : 1;
  }
  if (!left.pre && !right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  const length = Math.max(left.pre.length, right.pre.length);
  for (let at = 0; at < length; at += 1) {
    const a = left.pre[at];
    const b = right.pre[at];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const aNumeric = /^\d+$/u.test(a);
    const bNumeric = /^\d+$/u.test(b);
    if (aNumeric && bNumeric) {
      const delta = Number(a) - Number(b);
      if (delta !== 0) return delta < 0 ? -1 : 1;
    } else if (aNumeric !== bNumeric) {
      return aNumeric ? -1 : 1;
    } else if (a !== b) {
      return a < b ? -1 : 1;
    }
  }
  return 0;
}

/** Проверка диапазона из сравнений `>=`, `<`, `<=`, `>`, `=`. */
function satisfies(version, range) {
  return range.trim().split(/\s+/u).every((part) => {
    const match = /^(>=|<=|>|<|=)(.+)$/u.exec(part);
    if (!match) return false;
    const order = compareVersions(version, match[2]);
    if (match[1] === '>=') return order >= 0;
    if (match[1] === '<=') return order <= 0;
    if (match[1] === '>') return order > 0;
    if (match[1] === '<') return order < 0;
    return order === 0;
  });
}

/** Корневой импортер pnpm-lock.yaml (блок `importers: .`). */
function rootImporter() {
  const start = lock.indexOf('importers:\n');
  const end = lock.indexOf('\npackages:\n', start);
  assert.ok(start >= 0 && end > start, 'в локе нет секции importers/packages');
  const importers = lock.slice(start, end);
  const rootAt = importers.indexOf('\n  .:\n');
  assert.ok(rootAt >= 0, 'в локе нет корневого импортера .');
  return importers.slice(rootAt);
}

/** Поля записи зависимости в корневом импортере. */
function importerEntry(root, name) {
  const lines = root.split('\n');
  const at = lines.indexOf('      ' + name + ':');
  if (at < 0) return null;
  const fields = {};
  for (let index = at + 1; index < lines.length; index += 1) {
    const match = /^ {8}([A-Za-z][A-Za-z0-9]*): (.+)$/u.exec(lines[index]);
    if (!match) break;
    fields[match[1]] = match[2];
  }
  return fields;
}

/** Все продуктовые файлы lib/** (рекурсивно). */
function productFiles(dir) {
  const rows = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) rows.push(...productFiles(full));
    else if (entry.isFile()) rows.push(full);
  }
  return rows;
}

const product = productFiles(path.join(ROOT, 'lib')).sort().map((file) => ({
  rel: path.relative(ROOT, file).split(path.sep).join('/'),
  text: fs.readFileSync(file, 'utf8'),
}));

function assertAbsentInProduct(patterns, label) {
  for (const { rel, text } of product) {
    for (const pattern of patterns) {
      assert.equal(text.includes(pattern), false, rel + ': найден запрещённый ' + label + ': ' + pattern);
    }
  }
}

/** Каждая подписка startActivation в spawn обязана нести явный agentPreset. */
function assertStartActivationCarriesPreset(text) {
  const starts = [...text.matchAll(/subagents\.startActivation\(\{/gu)];
  assert.ok(starts.length >= 2, 'в spawn меньше двух вызовов startActivation');
  for (const start of starts) {
    const tail = text.slice(start.index, start.index + 1200);
    assert.match(tail, /request\.agentPreset \? \{ agentPreset: request\.agentPreset \}/u,
      'startActivation без явного agentPreset (смещение ' + start.index + ')');
  }
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('package.json: engines.dsh и engines.node', () => {
  assert.equal(pkg.engines && pkg.engines.node, '>=20', 'engines.node должен остаться >=20');
  assert.equal(pkg.engines && pkg.engines.dsh, '>=0.2.2-rc.5 <0.4.0',
    'engines.dsh должен быть >=0.2.2-rc.5 <0.4.0');
});

test('package.json: engines.dsh допускает линию 0.2.2-rc.5…0.3 и отсекает 0.4.0', () => {
  const range = pkg.engines && pkg.engines.dsh;
  assert.equal(typeof range, 'string', 'нет строки engines.dsh');
  for (const version of ['0.2.2-rc.5', '0.3.0-rc.3', '0.3.0-rc.4']) {
    assert.equal(satisfies(version, range), true, version + ' должно удовлетворять ' + range);
  }
  for (const version of ['0.2.2-rc.4', '0.4.0']) {
    assert.equal(satisfies(version, range), false, version + ' не должно удовлетворять ' + range);
  }
});

test('package.json: React 19 в devDependencies', () => {
  assert.equal(pkg.devDependencies && pkg.devDependencies.react, '^19.3.1',
    'devDependencies.react должен быть ^19.3.1');
  assert.equal(pkg.devDependencies && pkg.devDependencies['react-dom'], '^19.3.1',
    'devDependencies.react-dom должен быть ^19.3.1');
});

test('package.json: клиент web и экспорт ./client', () => {
  assert.equal(pkg.dsh && pkg.dsh.client && pkg.dsh.client.platform, 'web',
    'dsh.client.platform должен быть web');
  const exportEntry = pkg.exports && pkg.exports['./client'];
  assert.equal(typeof exportEntry, 'string', 'в exports нет строки ./client');
  assert.match(exportEntry, /client\.js$/u, 'exports["./client"] должен вести на клиентский файл');
});

test('pnpm-lock.yaml: импортер . — React/React-DOM 19.3.1 и нет 18.3.1', () => {
  const root = rootImporter();
  const react = importerEntry(root, 'react');
  const reactDom = importerEntry(root, 'react-dom');
  assert.ok(react, 'в импортере . нет react');
  assert.ok(reactDom, 'в импортере . нет react-dom');
  assert.equal(react.specifier, '^19.3.1', 'specifier react не ^19.3.1');
  assert.equal(react.version, '19.3.1', 'разрешённая версия react не 19.3.1');
  assert.equal(reactDom.specifier, '^19.3.1', 'specifier react-dom не ^19.3.1');
  assert.equal(reactDom.version, '19.3.1(react@19.3.1)', 'разрешённая версия react-dom не 19.3.1');
  assert.equal(root.includes('18.3.1'), false, 'в импортере . остался React 18.3.1');
});

test('pnpm-lock.yaml: разрешения React 19 и отсутствие пакетов React 18', () => {
  assert.match(lock, /^ {2}react@19\.3\.1:/mu, 'в packages нет react@19.3.1');
  assert.match(lock, /^ {2}react-dom@19\.3\.1:/mu, 'в packages нет react-dom@19.3.1');
  assert.equal(/^ {2}react(?:-dom)?@18\.3\.1:/mu.test(lock), false,
    'в packages/снапшотах остался React 18.3.1');
});

test('client: загрузка через ModuleLoader и слот conversation.view', () => {
  assert.ok(client.includes('window.__ModuleLoader__.load({'),
    'клиент не загружается через window.__ModuleLoader__.load({');
  assert.ok(client.includes('ctx.slots.inject("conversation.view"'),
    'клиент не инжектит слот conversation.view');
  assert.ok(client.includes('ctx.slots.register('),
    'клиент не регистрирует View через ctx.slots.register(');
});

test('client: используются React.createElement и хуки React 19', () => {
  assert.ok(client.includes('React.createElement'), 'клиент не использует React.createElement');
  assert.ok(client.includes('React.useState'), 'клиент не использует React.useState');
  assert.ok(client.includes('React.useEffect'), 'клиент не использует React.useEffect');
});

test('client: нет удалённых React API', () => {
  for (const marker of ['ReactDOM', 'findDOMNode', 'unmountComponentAtNode', 'defaultProps',
    'propTypes', 'createFactory', 'componentWillMount', 'componentWillReceiveProps',
    'componentWillUpdate', 'react-dom/test-utils']) {
    assert.equal(client.includes(marker), false, 'в клиенте остался удалённый React API: ' + marker);
  }
});

test('spawn: явный explicitPreset и provider.capabilities.agentPreset === true', () => {
  const explicit = spawn.match(/explicitPreset/gu) || [];
  assert.ok(explicit.length >= 2, 'в spawn меньше двух упоминаний explicitPreset');
  const capabilities = spawn.match(/provider\.capabilities\.agentPreset === true/gu) || [];
  assert.ok(capabilities.length >= 2, 'в spawn меньше двух проверок provider.capabilities.agentPreset === true');
  const assigned = spawn.match(/agentPreset: explicitPreset/gu) || [];
  assert.ok(assigned.length >= 2, 'explicitPreset не передаётся в request как agentPreset');
  assertStartActivationCarriesPreset(spawn);
});

test('spawn: нет удалённых API сессий', () => {
  for (const marker of ['prepareContinuable(', 'childSessionMeta(', 'inspectSession(']) {
    assert.equal(spawn.includes(marker), false, 'в spawn остался удалённый API: ' + marker);
  }
});

test('spawn: ctx.tools.register и хук createAgent (сессию создаёт index через agents.create)', () => {
  assert.ok(spawn.includes('ctx.tools.register('), 'в spawn нет ctx.tools.register(');
  assert.ok(spawn.includes("const createAgent = typeof options.createAgent === 'function' ? options.createAgent : null;"),
    'в spawn нет хука createAgent для создания служебной сессии');
  assert.ok(spawn.includes('createAgent: hooks.createAgent'),
    'в spawn createAgent не передаётся инструменту');
});

test('index: подписка session/event с обработчиком (session, event)', () => {
  assert.ok(index.includes('const onSessionEvent = (session, event) =>'),
    'в индексном модуле нет обработчика onSessionEvent = (session, event) =>');
  assert.ok(index.includes("ctx.on('session/event', onSessionEvent)"),
    'в индексном модуле нет подписки ctx.on(\'session/event\', onSessionEvent)');
});

test('index: ctx.agents, agents.create и передача createAgent в spawn', () => {
  assert.ok(index.includes('ctx.agents'), 'в индексном модуле нет доступа ctx.agents');
  assert.ok(index.includes('agents.create('), 'в индексном модуле нет вызова agents.create(');
  assert.ok(index.includes('createAgent: createSpawnAgent'),
    'индексный модуль не передаёт createSpawnAgent в registerSpawnTool');
});

test('index: инструменты подключаются через register*Tool из серверных модулей', () => {
  assert.ok(index.includes("ctx.inject(['tools', 'subagents'], (toolCtx) => {"),
    'в индексном модуле нет ctx.inject([\'tools\', \'subagents\'], ...)');
  for (const call of [
    'registerSpawnTool(toolCtx, runtime, config,',
    'registerRunTool(toolCtx, runtime, config)',
    'registerBranchTool(toolCtx, runtime, config)',
    'registerFinalizeTool(toolCtx, runtime, config)',
  ]) {
    assert.ok(index.includes(call), 'в индексном модуле нет вызова ' + call);
  }
});

test('server: spawn/branch/finalize регистрируют инструменты через ctx.tools.register', () => {
  for (const rel of ['lib/spawn.js', 'lib/branch.js', 'lib/finalize.js']) {
    assert.ok(read(rel).includes('ctx.tools.register('), rel + ': нет ctx.tools.register(');
  }
});

test('structure-policy: слушатели tools/pre-execute и tools/post-execute с (exec,next) и (exec,result,next)', () => {
  assert.ok(structurePolicy.includes("export const PRE_EXECUTE_EVENT = 'tools/pre-execute';"),
    'structure-policy: нет константы PRE_EXECUTE_EVENT');
  assert.ok(structurePolicy.includes("export const POST_EXECUTE_EVENT = 'tools/post-execute';"),
    'structure-policy: нет константы POST_EXECUTE_EVENT');
  assert.match(structurePolicy, /ctx\.on\(PRE_EXECUTE_EVENT, function \(exec, next\)/u,
    'structure-policy: pre-execute не с сигнатурой function (exec, next)');
  assert.match(structurePolicy, /ctx\.on\(POST_EXECUTE_EVENT, \(exec, result, next\) =>/u,
    'structure-policy: post-execute не с сигнатурой (exec, result, next)');
});

test('obligations-gate: слушатели tools/pre-execute и tools/post-execute с (exec,next) и (exec,result,next)', () => {
  assert.ok(obligationsGate.includes("export const PRE_EXECUTE_EVENT = 'tools/pre-execute';"),
    'obligations-gate: нет константы PRE_EXECUTE_EVENT');
  assert.ok(obligationsGate.includes("export const POST_EXECUTE_EVENT = 'tools/post-execute';"),
    'obligations-gate: нет константы POST_EXECUTE_EVENT');
  assert.match(obligationsGate, /ctx\.on\(PRE_EXECUTE_EVENT, \(exec, next\) =>/u,
    'obligations-gate: pre-execute не с сигнатурой (exec, next)');
  assert.match(obligationsGate, /ctx\.on\(POST_EXECUTE_EVENT, \(exec, result, next\) =>/u,
    'obligations-gate: post-execute не с сигнатурой (exec, result, next)');
});

test('policy/gate: нет обращений exec.parent', () => {
  for (const [rel, text] of [['lib/structure-policy.js', structurePolicy],
    ['lib/obligations-gate.js', obligationsGate]]) {
    assert.equal(text.includes('exec.parent'), false, rel + ': осталось обращение exec.parent');
  }
});

test('lib/**: нет inspectSession(, prepareContinuable(, childSessionMeta(', () => {
  assert.ok(product.length >= 100, 'найдено слишком мало продуктовых модулей: ' + product.length);
  for (const rel of ['lib/index.js', 'lib/client.js', 'lib/spawn.js', 'lib/structure-policy.js',
    'lib/obligations-gate.js']) {
    assert.ok(product.some((file) => file.rel === rel), 'в обходе lib/** нет ' + rel);
  }
  assertAbsentInProduct(['inspectSession(', 'prepareContinuable(', 'childSessionMeta('], 'API сессий');
});

test('lib/**: нет setExecutor( и ToolExecutor', () => {
  assertAbsentInProduct(['setExecutor(', 'ToolExecutor'], 'API реестра инструментов');
});

test('lib/**: нет tools.resolve(, tools.executable(, tools.definitions(, tools.schemas(', () => {
  assertAbsentInProduct(['tools.resolve(', 'tools.executable(', 'tools.definitions(', 'tools.schemas('],
    'API реестра инструментов');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('DSH 0.3.0 COMPAT TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('DSH 0.3.0 COMPAT TEST OK: ' + passed + '/' + passed);
