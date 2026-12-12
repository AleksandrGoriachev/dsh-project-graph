#!/usr/bin/env node
/**
 * Сборщик клиента (задание 0683, шаг 0 плана 0674).
 *
 * Порядок склейки задаёт только docs/client-manifest.json:
 *   { "version": 1, "artifact": "lib/client.js", "fragments": [] }
 * artifact — файл, куда пишется результат; fragments — упорядоченный список
 * путей относительно корня проекта. Пока список пуст, сборки нет: это режим
 * passthrough, артефакт отдаётся браузеру как есть.
 *
 * Режимы:
 *   --check (по умолчанию) — ничего не пишет. fragments пуст: проверяет, что
 *       артефакт существует и непуст. Иначе склеивает фрагменты в порядке
 *       манифеста и сравнивает с артефактом побайтово; при расхождении
 *       печатает первое смещение и ожидаемый/фактический байты.
 *   --write — пишет склейку в артефакт; при пустом fragments отказывает.
 *   --root DIR — корень проекта (по умолчанию текущий каталог).
 *
 * Коды: 0 — совпало или записано; 1 — ошибка манифеста, фрагментов, артефакта
 * или расхождение; 2 — неверные аргументы. Без зависимостей и без сети.
 */
import fs from 'node:fs';
import path from 'node:path';

const MANIFEST = 'docs/client-manifest.json';
const VERSION = 1;

class ArgError extends Error {}
class BuildError extends Error {}

function usage() {
  console.error('Использование: node tools/build-client.mjs [--check | --write] [--root DIR]');
  console.error('  --check     проверить артефакт (режим по умолчанию)');
  console.error('  --write     записать склейку фрагментов в артефакт');
  console.error('  --root DIR  корень проекта (по умолчанию текущий каталог)');
  console.error('  --help      эта справка');
}

function parseArgs(argv) {
  const args = { check: false, write: false, root: null, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--check') args.check = true;
    else if (arg === '--write') args.write = true;
    else if (arg === '--help' || arg === '-h') args.help = true;
    else if (arg === '--root') {
      const value = argv[index + 1];
      if (!value || value.startsWith('-')) throw new ArgError('--root требует каталог');
      args.root = value;
      index += 1;
    } else if (arg.startsWith('--root=')) {
      const value = arg.slice('--root='.length);
      if (!value) throw new ArgError('--root требует каталог');
      args.root = value;
    } else {
      throw new ArgError('неизвестный аргумент: ' + arg);
    }
  }
  if (args.check && args.write) throw new ArgError('--check и --write несовместимы');
  return args;
}

/** Путь из манифеста: относительный, нормализованный, строго внутри корня. */
function resolveInside(root, value, label) {
  const relative = String(value).replace(/\\/gu, '/').trim();
  if (!relative) throw new BuildError(label + ': пустой путь');
  if (relative.startsWith('/') || /^[A-Za-z]:/u.test(relative)) {
    throw new BuildError(label + ': абсолютный путь запрещён: ' + value);
  }
  const resolved = path.resolve(root, relative);
  const prefix = root.endsWith(path.sep) ? root : root + path.sep;
  if (resolved !== root && !resolved.startsWith(prefix)) {
    throw new BuildError(label + ': путь вне корня проекта: ' + value);
  }
  return { relative, absolute: resolved };
}

/** Манифест: обязательные поля, версия, безопасные пути фрагментов. */
function loadManifest(root) {
  const file = path.join(root, MANIFEST);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    throw new BuildError('манифест не найден: ' + MANIFEST + ' (корень ' + root + ')');
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (error) {
    throw new BuildError('битый JSON в ' + MANIFEST + ': ' + error.message);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new BuildError(MANIFEST + ': ожидается объект');
  }
  if (data.version !== VERSION) {
    throw new BuildError(MANIFEST + ': version должна быть ' + VERSION + ', а не ' + JSON.stringify(data.version));
  }
  if (typeof data.artifact !== 'string' || data.artifact.trim() === '') {
    throw new BuildError(MANIFEST + ': нет обязательного поля artifact (непустой путь)');
  }
  if (!Array.isArray(data.fragments)) {
    throw new BuildError(MANIFEST + ': нет обязательного поля fragments (массив путей)');
  }
  const artifact = resolveInside(root, data.artifact, MANIFEST + ': artifact');
  const seen = new Set();
  const fragments = data.fragments.map((raw, index) => {
    if (typeof raw !== 'string' || raw.trim() === '') {
      throw new BuildError(MANIFEST + ': fragments[' + index + '] должен быть непустым путём');
    }
    const fragment = resolveInside(root, raw, MANIFEST + ': fragments[' + index + ']');
    if (seen.has(fragment.relative)) {
      throw new BuildError(MANIFEST + ': фрагмент повторяется: ' + fragment.relative);
    }
    seen.add(fragment.relative);
    return fragment;
  });
  return { artifact, fragments };
}

function readBytes(absolute, label) {
  let stats;
  try {
    stats = fs.statSync(absolute);
  } catch {
    throw new BuildError(label + ' не найден: ' + absolute);
  }
  if (!stats.isFile()) throw new BuildError(label + ' не файл: ' + absolute);
  return fs.readFileSync(absolute);
}

/** Байты склейки: фрагменты строго в порядке манифеста. */
function buildBytes(fragments) {
  const parts = fragments.map((fragment) => readBytes(fragment.absolute, 'фрагмент ' + fragment.relative));
  return Buffer.concat(parts);
}

/** Первое различие built/actual: null — совпали побайтово. */
function firstDifference(built, actual) {
  const limit = Math.min(built.length, actual.length);
  let offset = 0;
  while (offset < limit && built[offset] === actual[offset]) offset += 1;
  if (offset === built.length && offset === actual.length) return null;
  return {
    offset,
    expected: offset < built.length ? built[offset] : null,
    actual: offset < actual.length ? actual[offset] : null,
  };
}

function formatByte(value) {
  if (value === null) return 'конец файла';
  const hex = '0x' + value.toString(16).padStart(2, '0');
  return value >= 0x20 && value <= 0x7e ? hex + " ('" + String.fromCharCode(value) + "')" : hex;
}

function runCheck(root) {
  const { artifact, fragments } = loadManifest(root);
  if (fragments.length === 0) {
    const bytes = readBytes(artifact.absolute, 'артефакт');
    if (bytes.length === 0) throw new BuildError('артефакт пуст: ' + artifact.relative);
    console.log('BUILD CLIENT: passthrough (фрагментов нет)');
    return 0;
  }
  const built = buildBytes(fragments);
  const actual = readBytes(artifact.absolute, 'артефакт');
  const difference = firstDifference(built, actual);
  if (difference) {
    console.log('BUILD CLIENT: РАСХОЖДЕНИЕ на смещении ' + difference.offset + ': ожидалось '
      + formatByte(difference.expected) + ', фактически ' + formatByte(difference.actual)
      + ' (собрано ' + built.length + ' байт, в артефакте ' + actual.length + ' байт)');
    return 1;
  }
  console.log('BUILD CLIENT: OK (' + fragments.length + ' фрагментов, ' + built.length + ' байт)');
  return 0;
}

function runWrite(root) {
  const { artifact, fragments } = loadManifest(root);
  if (fragments.length === 0) {
    throw new BuildError('нечего собирать: fragments пуст, артефакт не перезаписан (passthrough)');
  }
  const built = buildBytes(fragments);
  fs.mkdirSync(path.dirname(artifact.absolute), { recursive: true });
  fs.writeFileSync(artifact.absolute, built);
  console.log('BUILD CLIENT: записано ' + built.length + ' байт в ' + artifact.relative
    + ' (' + fragments.length + ' фрагментов)');
  return 0;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error('ОШИБКА: ' + error.message);
    usage();
    return 2;
  }
  if (args.help) {
    usage();
    return 0;
  }
  const root = path.resolve(args.root ?? process.cwd());
  let stats;
  try {
    stats = fs.statSync(root);
  } catch {
    stats = null;
  }
  if (!stats || !stats.isDirectory()) {
    console.error('BUILD CLIENT: корень проекта не найден: ' + root);
    return 2;
  }
  try {
    return args.write ? runWrite(root) : runCheck(root);
  } catch (error) {
    if (error instanceof BuildError) {
      console.error('BUILD CLIENT: ' + error.message);
      return 1;
    }
    console.error('BUILD CLIENT: внутренняя ошибка: ' + (error && error.message ? error.message : String(error)));
    return 1;
  }
}

process.exitCode = main();
