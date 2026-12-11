/**
 * Задание 0461. Пресеты советников соответствуют узлам структуры.
 *
 * Набор доказывает согласованность каталога presets/ и замка на самом
 * репозитории — детерминированно, без живого графа и без настоящего ~/.dsh:
 *
 * 1. каждый файл пресета (кроме замка) назван по своему узлу и несёт это же
 *    имя в поле node;
 * 2. набор ключей замка равен набору файлов пресетов: и лишний ключ в замке,
 *    и незапертый файл — ошибка (проверяются обе стороны);
 * 3. хеш каждого файла в замке — sha256 ровно его фактического содержимого;
 * 4. имён, начинающихся с worker-, в наборе нет: это исчезнувшие узлы, такая
 *    запись устарела.
 *
 * Негативные кейсы строятся на синтетическом каталоге во временном месте:
 * настоящие presets/ не правятся. Формат — как у прочих test/*.test.mjs:
 * свои assert-хелперы, строки ok/FAIL, итог OK/FAILED и exit-код.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hash, PRESETS_DIR, PRESETS_LOCK, readPresets } from '../lib/presets.js';

function moduleDirUrl(url) {
  let p = decodeURIComponent(url.pathname);
  if (process.platform === 'win32' && /^\/[A-Za-z]:/u.test(p)) p = p.slice(1);
  return p;
}

const TEST_DIR = path.dirname(moduleDirUrl(new URL(import.meta.url)));
const ROOT = path.resolve(TEST_DIR, '..');
const SHA256_HEX = /^[0-9a-f]{64}$/u;
const STALE_PREFIX = 'worker-';

let passed = 0;
const failures = [];
function test(name, body) {
  try {
    body();
    passed += 1;
    console.log('ok ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.error('FAIL ' + name);
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function messageOf(error) {
  return error && error.message ? error.message : String(error);
}

/**
 * Сверить каталог пресетов и замок. Только читает; настоящий гейт не
 * вызывается, граф не нужен. Пустой errors — набор согласован.
 *
 * @param root - корень проекта, в котором лежит presets/.
 * @returns {{errors: {code: string, message: string}[], files: string[], lockKeys: string[]}}
 */
function inspect(root) {
  const loaded = readPresets(root);
  const errors = [];
  const fail = (code, message) => errors.push({ code, message });

  if (loaded.dirError) fail('preset-dir', loaded.dirError);
  const lock = isPlainObject(loaded.lock) && isPlainObject(loaded.lock.presets)
    ? loaded.lock.presets
    : null;
  if (!loaded.lockPresent) {
    fail('preset-lock', 'нет ' + PRESETS_DIR + '/' + PRESETS_LOCK);
  } else if (loaded.lockError) {
    fail('preset-lock', PRESETS_LOCK + ' не читается: ' + loaded.lockError);
  } else if (!lock) {
    fail('preset-lock', 'у ' + PRESETS_LOCK + ' нет объекта presets');
  }

  const files = loaded.presets.map((entry) => entry.id);
  const fileSet = new Set(files);
  for (const entry of loaded.presets) {
    if (entry.readError) {
      fail('preset-broken', 'пресет «' + entry.id + '»: ' + entry.readError);
      continue;
    }
    const node = isPlainObject(entry.data) ? entry.data.node : undefined;
    if (node !== entry.id) {
      fail(
        'preset-node-mismatch',
        'файл ' + entry.id + '.json содержит node=' + JSON.stringify(node)
          + ': имя файла и поле узла обязаны совпадать',
      );
    }
    if (entry.id.startsWith(STALE_PREFIX)) {
      fail(
        'preset-stale-node',
        'пресет «' + entry.id + '» назван по исчезнувшему узлу (worker-*): '
          + 'запись устарела, нужен узел-советник',
      );
    }
    if (!lock) continue;
    if (!Object.hasOwn(lock, entry.id)) {
      fail(
        'preset-unpinned',
        'пресет «' + entry.id + '» не закреплён: в ' + PRESETS_LOCK + ' нет его ключа',
      );
      continue;
    }
    const pinned = lock[entry.id];
    if (typeof pinned !== 'string' || !SHA256_HEX.test(pinned)) {
      fail(
        'preset-lock-hash',
        'хеш пресета «' + entry.id + '» в замке не похож на sha256: ' + JSON.stringify(pinned),
      );
    } else if (pinned !== hash(entry.text)) {
      fail(
        'preset-hash-mismatch',
        'хеш пресета «' + entry.id + '» не совпадает с содержимым: '
          + hash(entry.text).slice(0, 12) + '… != ' + pinned.slice(0, 12) + '…',
      );
    }
  }

  if (lock) {
    for (const key of Object.keys(lock)) {
      if (!fileSet.has(key)) {
        fail(
          'preset-extra-lock',
          'замок закрепляет «' + key + '», но файла ' + PRESETS_DIR + '/' + key + '.json нет',
        );
      }
    }
  }

  return {
    errors,
    files: files.slice().sort((left, right) => left.localeCompare(right)),
    lockKeys: lock ? Object.keys(lock).slice().sort((left, right) => left.localeCompare(right)) : [],
  };
}

function codesOf(result) {
  return result.errors.map((item) => item.code);
}

function assertCode(result, code, label) {
  assert.ok(
    codesOf(result).includes(code),
    label + ': ожидался код ' + code + ', получено ' + JSON.stringify(result.errors),
  );
}

function assertClean(result, label) {
  assert.deepEqual(result.errors, [], label + ': ' + JSON.stringify(result.errors));
}

/** Минимальный пресет для синтетики: набор проверяет имена, не схему. */
function preset(node) {
  return {
    node,
    version: 1,
    immutable: true,
    pipeline: 'project_graph_spawn',
    requires: {},
    deny: ['git push'],
    secrets: 'не печатать',
  };
}

function presetText(data) {
  return JSON.stringify(data, null, 2) + '\n';
}

/**
 * Построить временный корень с каталогом presets/ и замком.
 *
 * files — {id: data}; хеши замка по умолчанию считаются по фактически
 * записанным байтам, поэтому базовый набор согласован. entries — ручной
 * замок для негативных кейсов.
 */
function fixture(files, entries) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-0461-presets-'));
  const dir = path.join(root, PRESETS_DIR);
  fs.mkdirSync(dir, { recursive: true });
  const lockEntries = {};
  for (const [id, data] of Object.entries(files)) {
    const text = presetText(data);
    fs.writeFileSync(path.join(dir, id + '.json'), text);
    lockEntries[id] = hash(text);
  }
  const lock = entries === undefined ? lockEntries : entries;
  fs.writeFileSync(
    path.join(dir, PRESETS_LOCK),
    JSON.stringify({ version: 1, presets: lock }, null, 2) + '\n',
  );
  return {
    root,
    cleanup: () => fs.rmSync(root, { recursive: true, force: true }),
  };
}

function withFixture(files, entries, body) {
  const item = fixture(files, entries);
  try {
    return body(item.root);
  } finally {
    item.cleanup();
  }
}

/* ---------------------- репозиторий: положительные ----------------------- */

test('0461: каждый пресет назван по своему узлу, и node совпадает с именем файла', () => {
  const result = inspect(ROOT);
  const broken = result.errors.filter((item) => item.code === 'preset-node-mismatch' || item.code === 'preset-broken');
  assert.deepEqual(broken, [], 'рассинхронизация имени файла и узла: ' + JSON.stringify(broken));
  assert.ok(result.files.length > 0, 'в ' + PRESETS_DIR + '/ нет ни одного пресета');
});

test('0461: набор ключей замка равен набору файлов пресетов', () => {
  const result = inspect(ROOT);
  const lockProblems = result.errors.filter((item) => (
    item.code === 'preset-lock'
      || item.code === 'preset-extra-lock'
      || item.code === 'preset-unpinned'
      || item.code === 'preset-lock-hash'
  ));
  assert.deepEqual(lockProblems, [], 'замок расходится с файлами: ' + JSON.stringify(lockProblems));
  assert.deepEqual(result.lockKeys, result.files, 'ключи замка и файлы пресетов не совпадают');
});

test('0461: хеш каждого файла в замке совпадает с фактическим содержимым', () => {
  const result = inspect(ROOT);
  const hashProblems = result.errors.filter((item) => item.code === 'preset-hash-mismatch');
  assert.deepEqual(hashProblems, [], 'хеши пресетов не совпадают с замком: ' + JSON.stringify(hashProblems));
});

test('0461: в наборе пресетов нет имён worker-* (устаревшие узлы)', () => {
  const result = inspect(ROOT);
  const stale = result.errors.filter((item) => item.code === 'preset-stale-node');
  assert.deepEqual(stale, [], 'есть устаревшие worker-пресеты: ' + JSON.stringify(stale));
  const staleFiles = result.files.filter((id) => id.startsWith(STALE_PREFIX));
  assert.deepEqual(staleFiles, [], 'файлы worker-* остались в ' + PRESETS_DIR + '/');
});

/* ------------------ синтетика: контроль и негативные -------------------- */

test('0461: синтетика — согласованный набор без ошибок (worker без дефиса допустим)', () => {
  const files = {
    'adviser-1': preset('adviser-1'),
    'adviser-2': preset('adviser-2'),
    coordinator: preset('coordinator'),
    worker: preset('worker'),
  };
  withFixture(files, undefined, (root) => {
    const result = inspect(root);
    assertClean(result, 'согласованный синтетический набор');
  });
});

test('0461: синтетика — имя файла не совпало с полем node, ошибка', () => {
  const files = {
    'adviser-1': preset('adviser-2'),
    'adviser-2': preset('adviser-2'),
  };
  withFixture(files, undefined, (root) => {
    const result = inspect(root);
    assertCode(result, 'preset-node-mismatch', 'подмена node в adviser-1.json');
  });
});

test('0461: синтетика — лишний ключ замка, ошибка', () => {
  const files = { 'adviser-1': preset('adviser-1') };
  const entries = {
    'adviser-1': hash(presetText(files['adviser-1'])),
    ghost: '0'.repeat(64),
  };
  withFixture(files, entries, (root) => {
    const result = inspect(root);
    assertCode(result, 'preset-extra-lock', 'ключ ghost без файла');
  });
});

test('0461: синтетика — незапертый файл, ошибка', () => {
  const files = {
    'adviser-1': preset('adviser-1'),
    'adviser-2': preset('adviser-2'),
  };
  const entries = { 'adviser-1': hash(presetText(files['adviser-1'])) };
  withFixture(files, entries, (root) => {
    const result = inspect(root);
    assertCode(result, 'preset-unpinned', 'adviser-2 без ключа в замке');
  });
});

test('0461: синтетика — хеш в замке не совпал с содержимым, ошибка', () => {
  const files = { 'adviser-1': preset('adviser-1') };
  const entries = { 'adviser-1': '0'.repeat(64) };
  withFixture(files, entries, (root) => {
    const result = inspect(root);
    assertCode(result, 'preset-hash-mismatch', 'нулевой хеш в замке');
  });
});

test('0461: синтетика — worker-1 в наборе считается устаревшим, ошибка', () => {
  const files = {
    'worker-1': preset('worker-1'),
    'adviser-1': preset('adviser-1'),
  };
  withFixture(files, undefined, (root) => {
    const result = inspect(root);
    assertCode(result, 'preset-stale-node', 'worker-1.json');
  });
});

/* --------------------------------- итог ---------------------------------- */

const total = passed + failures.length;
for (const failure of failures) {
  console.error('FAIL ' + failure.name);
  const detail = messageOf(failure.error);
  console.error('  ' + detail.split('\n').join('\n  '));
}
console.log('PRESETS CONSISTENCY TEST ' + (failures.length === 0 ? 'OK' : 'FAILED') + ': ' + passed + '/' + total);
process.exit(failures.length === 0 ? 0 : 1);
