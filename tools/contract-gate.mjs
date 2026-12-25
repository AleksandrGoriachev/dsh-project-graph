#!/usr/bin/env node
/**
 * contract-gate — проверка контрактного пакета (manifest/sha256/schemas/
 * examples/mustPass/mustFail/compat) без внешних зависимостей и сети.
 *
 * Режимы: verify, mustpass, mustfail, compat. Коды: 0 — ожидание выполнено,
 * 1 — нет, 2 — ошибка аргументов. --out пишет JSON-отчёт атомарно.
 * Валидатор поддерживает подмножество JSON Schema, перечисленное в README
 * пакета; ошибки имеют вид {path, keyword, message}.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const TOOL = 'contract-gate/1.0.0';
const MODES = ['verify', 'mustpass', 'mustfail', 'compat'];
const STRUCT_CAPABILITIES = ['template', 'analysis', 'notice', 'automation'];
const REQUIRED_SCHEMAS = ['install-card', 'install-note', 'department', 'installed-record', 'consent', 'notice', 'actor-context', 'guard', 'release-rule', 'contract-gate-report'];
const SEMVER_RE = /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const SHA_RE = /^[a-f0-9]{64}$/;
const API_RE = /^v[0-9]+$/;
const USAGE = `Использование: node tools/contract-gate.mjs --package <dir> --mode <verify|mustpass|mustfail|compat> [опции]
Опции:
  --package <dir>       каталог контрактного пакета (обязательно)
  --mode <mode>         verify | mustpass | mustfail | compat (обязательно)
  --previous <dir>      предыдущий пакет для compat (обязательно для compat)
  --expect <pass|fail>  ожидаемый итог (по умолчанию pass)
  --out <file>          атомарно записать JSON-отчёт contract-gate-report
  --json                печатать только JSON-отчёт
  --help                показать справку
Коды выхода: 0 — ожидание выполнено, 1 — не выполнено, 2 — ошибка аргументов.
`;
class UsageError extends Error {}
function parseArgs(argv) {
  const args = { package: null, mode: null, previous: null, expect: 'pass', out: null, json: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') {
      args.help = true;
    } else if (arg === '--json') {
      args.json = true;
    } else if (['--package', '--mode', '--previous', '--expect', '--out'].includes(arg)) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith('--')) throw new UsageError(arg + ' требует значение');
      index += 1;
      if (arg === '--package') args.package = value;
      else if (arg === '--mode') args.mode = value;
      else if (arg === '--previous') args.previous = value;
      else if (arg === '--expect') args.expect = value;
      else args.out = value;
    } else {
      throw new UsageError('неизвестный аргумент: ' + arg);
    }
  }
  if (args.help) return args;
  if (!args.package) throw new UsageError('--package обязателен');
  if (!args.mode) throw new UsageError('--mode обязателен');
  if (!MODES.includes(args.mode)) throw new UsageError('--mode должен быть одним из: ' + MODES.join(', '));
  if (args.expect !== 'pass' && args.expect !== 'fail') throw new UsageError('--expect должен быть pass или fail');
  if (args.mode === 'compat' && !args.previous) throw new UsageError('--previous обязателен для compat');
  return args;
}
function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function childPath(parent, key) {
  return /^[A-Za-z_$][A-Za-z0-9_$-]*$/.test(key)
    ? parent + '.' + key
    : parent + '[' + JSON.stringify(key) + ']';
}
export function sha256Hex(data) {
  return crypto.createHash('sha256').update(data).digest('hex');
}
function typeName(value) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
  return typeof value;
}
function matchesType(type, value) {
  if (type === 'object') return isPlainObject(value);
  if (type === 'array') return Array.isArray(value);
  if (type === 'string') return typeof value === 'string';
  if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value);
  if (type === 'boolean') return typeof value === 'boolean';
  if (type === 'null') return value === null;
  return false;
}
function deepEqual(left, right) {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => deepEqual(item, right[index]));
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    return leftKeys.length === rightKeys.length
      && leftKeys.every((key) => Object.prototype.hasOwnProperty.call(right, key)
        && deepEqual(left[key], right[key]));
  }
  return false;
}
function resolveRef(root, ref) {
  if (typeof ref !== 'string' || !ref.startsWith('#/')) {
    throw new Error('поддерживаются только локальные $ref вида #/$defs/...');
  }
  let node = root;
  for (const raw of ref.slice(2).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (node === null || typeof node !== 'object' || !(key in node)) {
      throw new Error('неразрешённый $ref: ' + ref);
    }
    node = node[key];
  }
  return node;
}
export function validateSchemaValue(schema, value) {
  const errors = [];
  validateInto(schema, value, schema, '$', errors, 0);
  return errors;
}
function validateIntoCollect(schema, value, root, pointer, depth) {
  const errors = [];
  validateInto(schema, value, root, pointer, errors, depth);
  return errors.length === 0;
}
function validateInto(schema, value, root, pointer, errors, depth) {
  if (schema === true) return;
  if (schema === false) {
    errors.push({ path: pointer, keyword: 'false', message: 'значение запрещено схемой false' });
    return;
  }
  if (!isPlainObject(schema)) return;
  if (depth > 96) {
    errors.push({ path: pointer, keyword: '$ref', message: 'превышена глубина схемы' });
    return;
  }
  const fail = (keyword, message) => errors.push({ path: pointer, keyword, message });
  if (typeof schema.$ref === 'string') {
    try {
      validateInto(resolveRef(root, schema.$ref), value, root, pointer, errors, depth + 1);
    } catch (error) {
      fail('$ref', error.message);
    }
  }
  if (schema.type !== undefined) {
    const types = Array.isArray(schema.type) ? schema.type : [schema.type];
    if (!types.some((type) => matchesType(type, value))) {
      fail('type', 'ожидался тип ' + types.join('|') + ', получен ' + typeName(value));
    }
  }
  if (Object.prototype.hasOwnProperty.call(schema, 'const') && !deepEqual(value, schema.const)) {
    fail('const', 'ожидалась константа ' + JSON.stringify(schema.const));
  }
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => deepEqual(item, value))) {
    fail('enum', 'значение не входит в ' + JSON.stringify(schema.enum));
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      fail('minLength', 'строка короче ' + schema.minLength);
    }
    if (typeof schema.pattern === 'string') {
      try {
        if (!new RegExp(schema.pattern).test(value)) fail('pattern', 'строка не соответствует ' + schema.pattern);
      } catch (error) {
        fail('pattern', 'некорректный pattern: ' + error.message);
      }
    }
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      fail('minimum', 'значение меньше ' + schema.minimum);
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      fail('maximum', 'значение больше ' + schema.maximum);
    }
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) {
      fail('minItems', 'массив короче ' + schema.minItems);
    }
    if (schema.uniqueItems === true
      && value.some((item, index) => value.some((other, at) => at < index && deepEqual(item, other)))) {
      fail('uniqueItems', 'массив содержит повторяющиеся элементы');
    }
    if (isPlainObject(schema.items)) {
      value.forEach((item, index) => validateInto(
        schema.items, item, root, pointer + '[' + index + ']', errors, depth + 1,
      ));
    }
    if (isPlainObject(schema.contains)
      && !value.some((item) => validateIntoCollect(schema.contains, item, root, pointer, depth + 1))) {
      fail('contains', 'ни один элемент массива не соответствует contains');
    }
  }
  if (isPlainObject(value)) {
    if (Array.isArray(schema.required)) {
      for (const key of schema.required) {
        if (!Object.prototype.hasOwnProperty.call(value, key)) {
          errors.push({
            path: childPath(pointer, key),
            keyword: 'required',
            message: 'обязательное поле ' + key + ' отсутствует',
          });
        }
      }
    }
    const properties = isPlainObject(schema.properties) ? schema.properties : {};
    for (const [key, childSchema] of Object.entries(properties)) {
      if (Object.prototype.hasOwnProperty.call(value, key)) {
        validateInto(childSchema, value[key], root, childPath(pointer, key), errors, depth + 1);
      }
    }
    if (schema.additionalProperties !== undefined && schema.additionalProperties !== true) {
      for (const key of Object.keys(value)) {
        if (Object.prototype.hasOwnProperty.call(properties, key)) continue;
        if (schema.additionalProperties === false) {
          errors.push({
            path: childPath(pointer, key),
            keyword: 'additionalProperties',
            message: 'дополнительное поле ' + key + ' запрещено',
          });
        } else {
          validateInto(schema.additionalProperties, value[key], root, childPath(pointer, key), errors, depth + 1);
        }
      }
    }
  }
  if (Array.isArray(schema.allOf)) {
    const before = errors.length;
    for (const sub of schema.allOf) validateInto(sub, value, root, pointer, errors, depth + 1);
    if (errors.length > before) {
      errors.push({ path: pointer, keyword: 'allOf', message: 'значение не удовлетворяет всем ветвям allOf' });
    }
  }
  if (Array.isArray(schema.anyOf)
    && !schema.anyOf.some((sub) => validateIntoCollect(sub, value, root, pointer, depth + 1))) {
    fail('anyOf', 'значение не соответствует ни одной ветви anyOf');
  }
  if (Array.isArray(schema.oneOf)) {
    const matches = schema.oneOf.filter((sub) => validateIntoCollect(sub, value, root, pointer, depth + 1)).length;
    if (matches !== 1) fail('oneOf', 'ожидалось ровно одно совпадение oneOf, найдено ' + matches);
  }
  if (schema.if !== undefined) {
    if (validateIntoCollect(schema.if, value, root, pointer, depth + 1)) {
      if (schema.then !== undefined) validateInto(schema.then, value, root, pointer, errors, depth + 1);
    } else if (schema.else !== undefined) {
      validateInto(schema.else, value, root, pointer, errors, depth + 1);
    }
  }
}
function listPackageFiles(root) {
  const files = [];
  const walk = (directory, prefix) => {
    const entries = fs.readdirSync(directory, { withFileTypes: true })
      .sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
    for (const entry of entries) {
      const relative = prefix ? prefix + '/' + entry.name : entry.name;
      const full = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) walk(full, relative);
      else if (entry.isFile() && relative !== 'manifest.json') files.push({ relative, full });
    }
  };
  walk(root, '');
  return files.sort((left, right) => (left.relative < right.relative ? -1 : left.relative > right.relative ? 1 : 0));
}
export function packageContentSha256(directory) {
  const lines = listPackageFiles(directory)
    .map((file) => file.relative + '\t' + sha256Hex(fs.readFileSync(file.full)) + '\n')
    .join('');
  return sha256Hex(Buffer.from(lines, 'utf8'));
}
function readJsonFile(file, label) {
  let raw;
  try {
    raw = fs.readFileSync(file, 'utf8');
  } catch (error) {
    throw new Error('не читается ' + label + ': ' + (error.code || 'ошибка'));
  }
  try {
    return JSON.parse(raw);
  } catch (error) {
    throw new Error('некорректный JSON в ' + label + ': ' + error.message);
  }
}
function readManifest(directory) {
  const file = path.join(directory, 'manifest.json');
  let raw;
  try {
    raw = fs.readFileSync(file);
  } catch (error) {
    return { ok: false, manifestSha256: null, error: 'не читается manifest.json: ' + (error.code || 'ошибка') };
  }
  const manifestSha256 = sha256Hex(raw);
  let manifest;
  try {
    manifest = JSON.parse(raw.toString('utf8'));
  } catch (error) {
    return { ok: false, manifestSha256, error: 'некорректный JSON в manifest.json: ' + error.message };
  }
  if (!isPlainObject(manifest)) {
    return { ok: false, manifestSha256, error: 'manifest.json должен содержать объект' };
  }
  return { ok: true, manifest, manifestSha256 };
}
function resolveInside(root, relative) {
  if (typeof relative !== 'string' || relative.length === 0 || path.isAbsolute(relative)) return null;
  const absolute = path.resolve(root, relative);
  const back = path.relative(root, absolute);
  if (!back || back.startsWith('..') || path.isAbsolute(back)) return null;
  return absolute;
}
function baseOfSchema(relative) {
  const name = path.basename(relative);
  return name.endsWith('.schema.json') ? name.slice(0, -'.schema.json'.length) : null;
}
function baseOfExample(relative) {
  const name = path.basename(relative);
  return name.endsWith('.json') ? name.slice(0, -'.json'.length) : null;
}
function isDirectory(target) {
  try {
    return fs.statSync(target).isDirectory();
  } catch {
    return false;
  }
}
function validateManifest(manifest) {
  const errors = [];
  const add = (pointer, keyword, message) => errors.push({ path: pointer, keyword, message });
  const requireString = (key, pattern) => {
    const value = manifest[key];
    if (typeof value !== 'string' || value.length === 0) {
      add('$.' + key, 'required', key + ' должно быть непустой строкой');
      return;
    }
    if (pattern && !pattern.test(value)) add('$.' + key, 'pattern', key + ' не соответствует формату');
  };
  requireString('contract');
  requireString('version', SEMVER_RE);
  requireString('apiVersion', API_RE);
  requireString('owner');
  requireString('title');
  requireString('sha256', SHA_RE);
  if (!Number.isInteger(manifest.structureContract)) {
    add('$.structureContract', 'type', 'structureContract должен быть целым числом');
  } else if (manifest.contract === 'structure-integration' && manifest.structureContract !== 1) {
    add('$.structureContract', 'const', 'structureContract должен быть равен 1');
  }
  if (!isPlainObject(manifest.requires)) {
    add('$.requires', 'type', 'requires должен быть объектом');
  } else {
    if (typeof manifest.requires['dsh-project-graph'] !== 'string') {
      add('$.requires.dsh-project-graph', 'required', 'requires.dsh-project-graph обязателен');
    } else if (manifest.contract === 'structure-integration'
      && manifest.requires['dsh-project-graph'] !== '>=1.1.0 <2.0.0') {
      add('$.requires.dsh-project-graph', 'pattern', 'requires.dsh-project-graph должен быть >=1.1.0 <2.0.0');
    }
    if (manifest.contract === 'structure-integration' && typeof manifest.requires.dsh !== 'string') {
      add('$.requires.dsh', 'required', 'requires.dsh обязателен');
    }
  }
  if (!Array.isArray(manifest.capabilities) || manifest.capabilities.length === 0) {
    add('$.capabilities', 'type', 'capabilities должен быть непустым массивом');
  } else {
    const seen = new Set();
    manifest.capabilities.forEach((capability, index) => {
      if (typeof capability !== 'string') {
        add('$.capabilities[' + index + ']', 'type', 'capability должен быть строкой');
        return;
      }
      if (seen.has(capability)) add('$.capabilities[' + index + ']', 'uniqueItems', 'повтор capability ' + capability);
      seen.add(capability);
      if (manifest.contract === 'structure-integration' && !STRUCT_CAPABILITIES.includes(capability)) {
        add('$.capabilities[' + index + ']', 'enum', 'capability вне ' + STRUCT_CAPABILITIES.join('|'));
      }
    });
  }
  const arrayField = (key) => {
    const value = manifest[key];
    if (!Array.isArray(value) || value.length === 0) {
      add('$.' + key, 'type', key + ' должен быть непустым массивом');
      return;
    }
    const seen = new Set();
    value.forEach((entry, index) => {
      if (typeof entry !== 'string' || entry.length === 0) {
        add('$.' + key + '[' + index + ']', 'type', key + ' должен содержать непустые строки');
        return;
      }
      if (seen.has(entry)) add('$.' + key + '[' + index + ']', 'uniqueItems', 'повтор ' + entry);
      seen.add(entry);
    });
  };
  arrayField('schemas');
  arrayField('examples');
  arrayField('surface');
  if (!isPlainObject(manifest.fixtures)) {
    add('$.fixtures', 'type', 'fixtures должен быть объектом mustPass/mustFail');
  } else {
    for (const key of ['mustPass', 'mustFail']) {
      const value = manifest.fixtures[key];
      if (!Array.isArray(value) || value.length === 0) {
        add('$.fixtures.' + key, 'type', 'fixtures.' + key + ' должен быть непустым массивом');
        continue;
      }
      const seen = new Set();
      value.forEach((entry, index) => {
        if (typeof entry !== 'string' || entry.length === 0) {
          add('$.fixtures.' + key + '[' + index + ']', 'type', 'путь фикстуры должен быть непустой строкой');
          return;
        }
        if (seen.has(entry)) add('$.fixtures.' + key + '[' + index + ']', 'uniqueItems', 'повтор фикстуры ' + entry);
        seen.add(entry);
      });
    }
  }
  if (!isPlainObject(manifest.compatibility)) {
    add('$.compatibility', 'type', 'compatibility должен быть объектом');
  } else {
    if (typeof manifest.compatibility.minReader !== 'string'
      || !SEMVER_RE.test(manifest.compatibility.minReader)) {
      add('$.compatibility.minReader', 'pattern', 'compatibility.minReader должен быть SemVer');
    }
    if (manifest.compatibility.previousApiVersion !== undefined
      && (typeof manifest.compatibility.previousApiVersion !== 'string'
        || !API_RE.test(manifest.compatibility.previousApiVersion))) {
      add('$.compatibility.previousApiVersion', 'pattern', 'compatibility.previousApiVersion должен быть вида v1');
    }
  }
  return errors;
}
function createSchemaStore(root, manifest) {
  const declared = new Set(
    Array.isArray(manifest.schemas) ? manifest.schemas.filter((entry) => typeof entry === 'string') : [],
  );
  const cache = new Map();
  const load = (relative) => {
    if (!declared.has(relative)) {
      return { ok: false, error: 'схема не объявлена в manifest.schemas: ' + relative };
    }
    if (cache.has(relative)) return cache.get(relative);
    const absolute = resolveInside(root, relative);
    if (!absolute) {
      const result = { ok: false, error: 'путь схемы выходит за пакет: ' + relative };
      cache.set(relative, result);
      return result;
    }
    let result;
    try {
      result = { ok: true, schema: readJsonFile(absolute, relative) };
    } catch (error) {
      result = { ok: false, error: error.message };
    }
    cache.set(relative, result);
    return result;
  };
  return { declared, load };
}
function collectSchemas(manifest, store) {
  const errors = [];
  const byBase = new Map();
  const raw = Array.isArray(manifest.schemas) ? manifest.schemas : [];
  if (raw.length === 0) {
    errors.push({ path: '$.schemas', keyword: 'type', message: 'manifest.schemas должен быть непустым массивом' });
  }
  for (const relative of raw) {
    if (typeof relative !== 'string' || relative.length === 0) {
      errors.push({ path: '$.schemas', keyword: 'type', message: 'путь схемы должен быть непустой строкой' });
      continue;
    }
    const loaded = store.load(relative);
    if (!loaded.ok) {
      errors.push({ path: relative, keyword: 'schema', message: loaded.error });
      continue;
    }
    if (!isPlainObject(loaded.schema) && typeof loaded.schema !== 'boolean') {
      errors.push({ path: relative, keyword: 'schema', message: 'схема должна быть JSON-объектом или boolean' });
      continue;
    }
    const base = baseOfSchema(relative);
    if (!base) {
      errors.push({ path: relative, keyword: 'schema', message: 'имя схемы должно оканчиваться на .schema.json' });
      continue;
    }
    if (byBase.has(base)) {
      errors.push({ path: relative, keyword: 'schema', message: 'повтор базового имени схемы ' + base });
      continue;
    }
    byBase.set(base, relative);
  }
  if (manifest.contract === 'structure-integration') {
    for (const base of REQUIRED_SCHEMAS) {
      if (!byBase.has(base)) {
        errors.push({ path: '$.schemas', keyword: 'schema', message: 'нет обязательной схемы ' + base + '.schema.json' });
      }
    }
  }
  return { errors, byBase };
}
function validateExamples(root, manifest, store, byBase) {
  const errors = [];
  const raw = Array.isArray(manifest.examples) ? manifest.examples : [];
  if (raw.length === 0) {
    errors.push({ path: '$.examples', keyword: 'type', message: 'manifest.examples должен быть непустым массивом' });
  }
  const covered = new Set();
  for (const relative of raw) {
    if (typeof relative !== 'string' || relative.length === 0) {
      errors.push({ path: '$.examples', keyword: 'type', message: 'путь примера должен быть непустой строкой' });
      continue;
    }
    const absolute = resolveInside(root, relative);
    if (!absolute) {
      errors.push({ path: relative, keyword: 'example', message: 'путь примера выходит за пакет' });
      continue;
    }
    let value;
    try {
      value = readJsonFile(absolute, relative);
    } catch (error) {
      errors.push({ path: relative, keyword: 'example', message: error.message });
      continue;
    }
    const base = baseOfExample(relative);
    if (!base) {
      errors.push({ path: relative, keyword: 'example', message: 'имя примера должно оканчиваться на .json' });
      continue;
    }
    const schemaRelative = byBase.get(base);
    if (!schemaRelative) {
      errors.push({ path: relative, keyword: 'example', message: 'нет схемы с базовым именем ' + base });
      continue;
    }
    const loaded = store.load(schemaRelative);
    if (!loaded.ok) {
      errors.push({ path: relative, keyword: 'example', message: 'схема ' + schemaRelative + ' не загружена' });
      continue;
    }
    const validation = validateSchemaValue(loaded.schema, value);
    if (validation.length === 0) covered.add(base);
    for (const item of validation) {
      errors.push({
        path: item.path,
        keyword: item.keyword,
        message: 'пример ' + relative + ': ' + item.message,
      });
    }
  }
  for (const [base, schemaRelative] of byBase) {
    if (!covered.has(base)) {
      errors.push({
        path: schemaRelative,
        keyword: 'example',
        message: 'нет валидного примера для схемы ' + schemaRelative,
      });
    }
  }
  return errors;
}
function runFixtureSet(root, manifest, store, kind) {
  const errors = [];
  const list = isPlainObject(manifest.fixtures) ? manifest.fixtures[kind] : undefined;
  if (!Array.isArray(list) || list.length === 0) {
    errors.push({
      path: '$.fixtures.' + kind,
      keyword: 'fixture',
      message: 'manifest.fixtures.' + kind + ' должен быть непустым массивом',
    });
    return { total: 0, okCount: 0, errors };
  }
  const wantValid = kind === 'mustPass';
  let okCount = 0;
  for (const relative of list) {
    if (typeof relative !== 'string' || relative.length === 0) {
      errors.push({ path: '$.fixtures.' + kind, keyword: 'fixture', message: 'путь фикстуры должен быть непустой строкой' });
      continue;
    }
    const absolute = resolveInside(root, relative);
    if (!absolute) {
      errors.push({ path: relative, keyword: 'fixture', message: 'путь фикстуры выходит за пакет' });
      continue;
    }
    let fixture;
    try {
      fixture = readJsonFile(absolute, relative);
    } catch (error) {
      errors.push({ path: relative, keyword: 'fixture', message: error.message });
      continue;
    }
    if (!isPlainObject(fixture) || typeof fixture.schema !== 'string'
      || !Object.prototype.hasOwnProperty.call(fixture, 'value') || !isPlainObject(fixture.expect)) {
      errors.push({ path: relative, keyword: 'fixture', message: 'фикстура должна иметь {schema, value, expect}' });
      continue;
    }
    const loaded = store.load(fixture.schema);
    if (!loaded.ok) {
      errors.push({ path: relative, keyword: 'fixture', message: loaded.error });
      continue;
    }
    const validation = validateSchemaValue(loaded.schema, fixture.value);
    const valid = validation.length === 0;
    const expected = fixture.expect;
    if (wantValid) {
      if (expected.valid !== true) {
        errors.push({ path: relative, keyword: 'expect', message: 'mustPass должен объявлять expect.valid=true' });
        continue;
      }
      if (!valid) {
        for (const item of validation) {
          errors.push({
            path: item.path,
            keyword: item.keyword,
            message: 'фикстура ' + relative + ': ' + item.message,
          });
        }
        continue;
      }
      okCount += 1;
    } else {
      if (expected.valid !== false) {
        errors.push({ path: relative, keyword: 'expect', message: 'mustFail должен объявлять expect.valid=false' });
        continue;
      }
      if (typeof expected.keyword !== 'string' || typeof expected.path !== 'string') {
        errors.push({ path: relative, keyword: 'expect', message: 'mustFail должен объявлять expect.keyword и expect.path' });
        continue;
      }
      if (valid) {
        errors.push({ path: relative, keyword: 'expect', message: 'mustFail-фикстура принята схемой, а должна быть отклонена' });
        continue;
      }
      const match = validation.find((item) => item.keyword === expected.keyword && item.path === expected.path);
      if (!match) {
        const got = validation.map((item) => item.keyword + '@' + item.path).join(', ');
        errors.push({
          path: expected.path,
          keyword: expected.keyword,
          message: 'фикстура ' + relative + ': ожидалось ' + expected.keyword + ' в ' + expected.path + ', получено ' + got,
        });
        continue;
      }
      okCount += 1;
    }
  }
  return { total: list.length, okCount, errors };
}
function parseSemver(value) {
  if (typeof value !== 'string') return null;
  const match = SEMVER_RE.exec(value);
  if (!match) return null;
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] || '',
  };
}
function compareSemver(left, right) {
  for (const key of ['major', 'minor', 'patch']) {
    if (left[key] !== right[key]) return left[key] < right[key] ? -1 : 1;
  }
  if (left.pre === right.pre) return 0;
  if (!left.pre) return 1;
  if (!right.pre) return -1;
  const leftParts = left.pre.split('.');
  const rightParts = right.pre.split('.');
  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const a = leftParts[index];
    const b = rightParts[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const aNumeric = /^[0-9]+$/.test(a);
    const bNumeric = /^[0-9]+$/.test(b);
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
function makeReport(mode) {
  return {
    ok: false,
    contract: null,
    version: null,
    apiVersion: null,
    structureContract: null,
    mode,
    modes: [mode],
    manifestSha256: null,
    packageSha256: null,
    checks: [],
    mustPass: { total: 0, passed: 0 },
    mustFail: { total: 0, rejected: 0 },
    compat: { ok: true, previousVersion: null, apiVersion: null, breaking: false },
    errors: [],
    checkedAt: new Date().toISOString(),
    tool: TOOL,
  };
}
function applyManifestSummary(report, manifest) {
  report.contract = typeof manifest.contract === 'string' ? manifest.contract : null;
  report.version = typeof manifest.version === 'string' ? manifest.version : null;
  report.apiVersion = typeof manifest.apiVersion === 'string' ? manifest.apiVersion : null;
  report.structureContract = Number.isInteger(manifest.structureContract) ? manifest.structureContract : null;
}
function addCheck(report, name, errors) {
  report.checks.push({ name, ok: errors.length === 0, errors });
}
function syncReport(report) {
  report.errors = [];
  for (const check of report.checks) {
    for (const error of check.errors) {
      report.errors.push({
        check: check.name,
        ...(error.path === undefined ? {} : { path: error.path }),
        ...(error.keyword === undefined ? {} : { keyword: error.keyword }),
        message: error.message,
      });
    }
  }
  report.ok = report.checks.length > 0 && report.checks.every((check) => check.ok);
}
function runVerify(root, report) {
  const info = readManifest(root);
  if (!info.ok) {
    addCheck(report, 'manifest', [{ path: '$.manifest', keyword: 'manifest', message: info.error }]);
    syncReport(report);
    return;
  }
  const manifest = info.manifest;
  report.manifestSha256 = info.manifestSha256;
  applyManifestSummary(report, manifest);
  report.compat = { ok: true, previousVersion: null, apiVersion: report.apiVersion, breaking: false };
  addCheck(report, 'manifest', validateManifest(manifest));
  let packageSha256 = null;
  try {
    packageSha256 = packageContentSha256(root);
    report.packageSha256 = packageSha256;
  } catch {
    addCheck(report, 'sha256', [{
      path: '$',
      keyword: 'sha256',
      message: 'не удалось вычислить sha256 содержимого пакета',
    }]);
  }
  if (packageSha256 !== null) {
    const shaErrors = [];
    if (manifest.sha256 !== packageSha256) {
      shaErrors.push({
        path: '$.sha256',
        keyword: 'sha256',
        message: 'manifest.sha256 не совпадает с sha256 содержимого пакета',
      });
    }
    addCheck(report, 'sha256', shaErrors);
  }
  const store = createSchemaStore(root, manifest);
  const collected = collectSchemas(manifest, store);
  addCheck(report, 'schemas', collected.errors);
  addCheck(report, 'examples', validateExamples(root, manifest, store, collected.byBase));
  const passRun = runFixtureSet(root, manifest, store, 'mustPass');
  report.mustPass = { total: passRun.total, passed: passRun.okCount };
  addCheck(report, 'mustPass', passRun.errors);
  const failRun = runFixtureSet(root, manifest, store, 'mustFail');
  report.mustFail = { total: failRun.total, rejected: failRun.okCount };
  addCheck(report, 'mustFail', failRun.errors);
  syncReport(report);
  const reportSchemaRelative = collected.byBase.get('contract-gate-report');
  let reportErrors = [];
  if (!reportSchemaRelative) {
    reportErrors = [{
      path: '$.schemas',
      keyword: 'schema',
      message: 'схема contract-gate-report нужна для самопроверки отчёта',
    }];
  } else {
    const loaded = store.load(reportSchemaRelative);
    if (!loaded.ok) {
      reportErrors = [{ path: reportSchemaRelative, keyword: 'schema', message: loaded.error }];
    } else {
      reportErrors = validateSchemaValue(loaded.schema, JSON.parse(JSON.stringify(report)));
    }
  }
  addCheck(report, 'report', reportErrors);
  syncReport(report);
}
function runFixtureMode(root, report, mode) {
  const kind = mode === 'mustpass' ? 'mustPass' : 'mustFail';
  const info = readManifest(root);
  if (!info.ok) {
    addCheck(report, 'manifest', [{ path: '$.manifest', keyword: 'manifest', message: info.error }]);
    syncReport(report);
    return;
  }
  const manifest = info.manifest;
  report.manifestSha256 = info.manifestSha256;
  applyManifestSummary(report, manifest);
  report.compat = { ok: true, previousVersion: null, apiVersion: report.apiVersion, breaking: false };
  try {
    report.packageSha256 = packageContentSha256(root);
  } catch {
    /* sha256 проверяется в verify; режимы фикстур его только сообщают */
  }
  const store = createSchemaStore(root, manifest);
  const run = runFixtureSet(root, manifest, store, kind);
  if (kind === 'mustPass') report.mustPass = { total: run.total, passed: run.okCount };
  else report.mustFail = { total: run.total, rejected: run.okCount };
  addCheck(report, kind, run.errors);
  syncReport(report);
}
function runCompatMode(root, previousRoot, report) {
  const current = readManifest(root);
  const previous = readManifest(previousRoot);
  const errors = [];
  const add = (pointer, keyword, message) => errors.push({ path: pointer, keyword, message });
  if (current.ok) {
    report.manifestSha256 = current.manifestSha256;
    applyManifestSummary(report, current.manifest);
    report.compat.apiVersion = report.apiVersion;
  } else {
    add('$.manifest', 'compat', current.error);
  }
  if (previous.ok) {
    report.compat.previousVersion = typeof previous.manifest.version === 'string'
      ? previous.manifest.version
      : null;
  } else {
    add('$.previous.manifest', 'compat', 'previous: ' + previous.error);
  }
  let currentHash = null;
  let previousHash = null;
  try {
    currentHash = packageContentSha256(root);
    report.packageSha256 = currentHash;
  } catch {
    add('$.sha256', 'sha256', 'не удалось вычислить sha256 текущего пакета');
  }
  try {
    previousHash = packageContentSha256(previousRoot);
  } catch {
    add('$.previous.sha256', 'sha256', 'не удалось вычислить sha256 предыдущего пакета');
  }
  if (current.ok && previous.ok) {
    const cur = current.manifest;
    const prev = previous.manifest;
    if (typeof cur.sha256 === 'string' && currentHash !== null && cur.sha256 !== currentHash) {
      add('$.sha256', 'sha256', 'manifest.sha256 текущего пакета не совпадает с содержимым');
    }
    if (typeof prev.sha256 === 'string' && previousHash !== null && prev.sha256 !== previousHash) {
      add('$.previous.sha256', 'sha256', 'manifest.sha256 предыдущего пакета не совпадает с содержимым');
    }
    const curVersion = parseSemver(cur.version);
    const prevVersion = parseSemver(prev.version);
    if (!curVersion) add('$.version', 'pattern', 'текущая версия не SemVer');
    if (!prevVersion) add('$.previous.version', 'pattern', 'предыдущая версия не SemVer');
    if (curVersion && prevVersion) {
      const order = compareSemver(curVersion, prevVersion);
      if (order < 0) add('$.version', 'version', 'текущая версия ниже предыдущей');
      const apiChanged = cur.apiVersion !== prev.apiVersion;
      const majorIncreased = curVersion.major > prevVersion.major;
      const contentChanged = currentHash !== null && previousHash !== null && currentHash !== previousHash;
      if (contentChanged && order === 0) {
        add('$.version', 'version', 'содержимое пакета изменено без роста версии');
      }
      if (apiChanged) {
        if (!majorIncreased) {
          add('$.apiVersion', 'apiVersion', 'apiVersion изменён без major-версии');
        } else if (!isPlainObject(cur.compatibility)
          || cur.compatibility.previousApiVersion !== prev.apiVersion) {
          add(
            '$.compatibility.previousApiVersion',
            'compatibility',
            'для нового apiVersion нужен compatibility.previousApiVersion с прежним apiVersion',
          );
        }
        report.compat.breaking = true;
      } else {
        if (majorIncreased) add('$.apiVersion', 'apiVersion', 'major-версия требует нового apiVersion');
        const curSchemas = Array.isArray(cur.schemas) ? cur.schemas : [];
        const prevSchemas = Array.isArray(prev.schemas) ? prev.schemas : [];
        const removedSchemas = prevSchemas.filter((schema) => typeof schema === 'string'
          && !curSchemas.includes(schema));
        if (removedSchemas.length > 0) {
          add('$.schemas', 'schemas', 'в том же apiVersion удалены схемы: ' + removedSchemas.join(', '));
        }
        const curSurface = Array.isArray(cur.surface) ? cur.surface : [];
        const prevSurface = Array.isArray(prev.surface) ? prev.surface : [];
        const removedSurface = prevSurface.filter((entry) => typeof entry === 'string'
          && !curSurface.includes(entry));
        if (removedSurface.length > 0) {
          add('$.surface', 'surface', 'в том же apiVersion удалены записи surface: ' + removedSurface.join(', '));
        }
        if (cur.structureContract !== prev.structureContract) {
          add('$.structureContract', 'compat', 'structureContract изменён в том же apiVersion');
        }
      }
      if (majorIncreased) report.compat.breaking = true;
    }
  }
  report.compat.ok = errors.length === 0;
  addCheck(report, 'compat', errors);
  syncReport(report);
}
function writeReportAtomic(file, report) {
  const absolute = path.resolve(file);
  const directory = path.dirname(absolute);
  fs.mkdirSync(directory, { recursive: true });
  const temporary = path.join(
    directory,
    '.' + path.basename(absolute) + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex'),
  );
  try {
    fs.writeFileSync(temporary, JSON.stringify(report, null, 2) + '\n', 'utf8');
    fs.renameSync(temporary, absolute);
  } catch (error) {
    try {
      fs.unlinkSync(temporary);
    } catch {
      /* временный файл уже удалён */
    }
    throw error;
  }
}
function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    if (error instanceof UsageError) {
      process.stderr.write('contract-gate: ' + error.message + '\n\n' + USAGE);
      process.exitCode = 2;
      return;
    }
    throw error;
  }
  if (args.help) {
    process.stdout.write(USAGE);
    return;
  }
  const root = path.resolve(args.package);
  if (!isDirectory(root)) {
    process.stderr.write('contract-gate: каталог пакета не найден\n\n' + USAGE);
    process.exitCode = 2;
    return;
  }
  let previousRoot = null;
  if (args.mode === 'compat') {
    previousRoot = path.resolve(args.previous);
    if (!isDirectory(previousRoot)) {
      process.stderr.write('contract-gate: каталог предыдущего пакета не найден\n\n' + USAGE);
      process.exitCode = 2;
      return;
    }
  }
  const report = makeReport(args.mode);
  try {
    if (args.mode === 'verify') runVerify(root, report);
    else if (args.mode === 'mustpass' || args.mode === 'mustfail') runFixtureMode(root, report, args.mode);
    else runCompatMode(root, previousRoot, report);
  } catch (error) {
    addCheck(report, 'internal', [{
      path: '$',
      keyword: 'internal',
      message: 'внутренняя ошибка contract-gate: ' + (error && error.message ? error.message : String(error)),
    }]);
    syncReport(report);
  }
  if (args.out) {
    try {
      writeReportAtomic(args.out, report);
    } catch (error) {
      process.stderr.write('contract-gate: не удалось записать отчёт: ' + (error && error.code ? error.code : 'ошибка') + '\n');
      process.exitCode = 1;
      return;
    }
  }
  const expected = args.expect === 'pass' ? report.ok : !report.ok;
  if (args.json) {
    process.stdout.write(JSON.stringify(report) + '\n');
  } else {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
    process.stdout.write((expected ? 'CONTRACT-GATE PASS' : 'CONTRACT-GATE FAIL') + '\n');
  }
  process.exitCode = expected ? 0 : 1;
}
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) main();
