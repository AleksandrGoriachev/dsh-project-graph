/**
 * 0586: общие помощники lib/api.js и lib/api-anchors.js — одна функция в одном месте.
 *
 * Здесь только то, что нужно обоим модулям: атомарная запись файла, предикат
 * «объект, а не массив», разрешение файла структуры и единственный читатель
 * графа. Сам читатель живёт в api.js (маршруты моделей, раскладка, планировщик);
 * api.js регистрирует его при загрузке, а api-anchors берёт readGraph отсюда —
 * поэтому модуль якорей не импортирует api.js и цикла импортов нет.
 */
import fs from 'node:fs';
import path from 'node:path';

import { resolveStructure } from './store.js';

/**
 * Monotonic part of a temporary file name: two writes in one process must not
 * even theoretically pick the same temp file, whatever Math.random returns.
 */
let atomicWriteCounter = 0;

/** Synchronous pause for a rename retry: the write path is synchronous by design. */
function sleepSync(ms) {
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    const end = Date.now() + ms;
    while (Date.now() < end) { /* busy wait where Atomics is unavailable */ }
  }
}

/**
 * Write a file through a unique temporary sibling and a rename.
 *
 * Parallel writes to one structure file used to collide on a temp name built
 * from pid + random only, and the loser surfaced as EEXIST/EPERM (500 on
 * /api/layout and /api/session). The name now carries pid, a process-local
 * counter and randomness, and a rename that loses a race is retried instead of
 * failing the request. On any failure the temp file is removed, so a refusal
 * never leaves litter in the structure folder.
 *
 * @param target - absolute or relative file to replace.
 * @param text - complete new contents.
 * @returns the resolved absolute path written.
 */
export function writeFileAtomic(target, text) {
  const absolute = path.resolve(String(target));
  fs.mkdirSync(path.dirname(absolute), { recursive: true });
  atomicWriteCounter += 1;
  const temp = path.join(
    path.dirname(absolute),
    '.' + path.basename(absolute) + '.tmp-' + process.pid + '-' + atomicWriteCounter + '-'
      + Math.random().toString(36).slice(2, 10),
  );
  try {
    fs.writeFileSync(temp, text, 'utf8');
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* the write error is what matters */ }
    throw error;
  }
  for (let attempt = 0; ; attempt += 1) {
    try {
      fs.renameSync(temp, absolute);
      return absolute;
    } catch (error) {
      const code = error && error.code;
      const retryable = code === 'EEXIST' || code === 'EPERM' || code === 'EACCES' || code === 'EBUSY';
      if (!retryable || attempt >= 40) {
        try { fs.rmSync(temp, { force: true }); } catch { /* best effort */ }
        throw error;
      }
      sleepSync(Math.min(2 + attempt * 2, 25));
    }
  }
}

/** Объект, а не массив и не null: одна проверка формы на оба модуля. */
function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}
export { isPlainObject };

/**
 * Map a logical fragment name to the real file of this project's structure.
 *
 * Fragments are named `<structureDir>/<rel>` in both modes; the store resolver
 * says where that logical name really lies. A name that escapes the folder, or
 * that does not start with the logical prefix, is refused.
 */
export function resolveStructureFile(root, runtime, relative) {
  const target = resolveStructure(root, runtime.structureDir);
  const prefix = target.structureDir + '/';
  const text = String(relative === undefined || relative === null ? '' : relative).replace(/\\/gu, '/');
  if (!text.startsWith(prefix)) return null;
  const dir = target.dir;
  const absolute = path.resolve(dir, text.slice(prefix.length));
  if (absolute !== dir && !absolute.startsWith(dir + path.sep)) return null;
  return absolute;
}

/*
 * 0586: единственный readGraph — здесь. api.js регистрирует свою проводку
 * (маршруты моделей) при загрузке модуля; до регистрации вызов невозможен:
 * внешние потребители получают api.js уже исполненным.
 */
let graphReader = null;

/** Подключить проводку читателя графа: api.js делает это один раз при загрузке. */
export function setGraphReader(reader) {
  graphReader = reader;
}

/** Прочитать структуру: тот же результат, что у api.js до распила (0586). */
export function readGraph(runtime, root) {
  return graphReader(runtime, root);
}

/*
 * 0590: помощники api.js для домена обновлений — движок, службы рантайма, имя и
 * версия плагина. Регистрация вместо импорта: lib/api-release.js не импортирует
 * api.js, цикла нет — тот же приём, что у читателя графа выше. До регистрации
 * вызов невозможен: внешние потребители получают api.js уже исполненным.
 */
let apiDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setApiDeps(deps) {
  apiDepsRecord = deps;
}

/** Помощники api.js для домена обновлений. */
export function apiDeps() {
  if (!apiDepsRecord) throw new Error('api-release: api.js не зарегистрировал помощников');
  return apiDepsRecord;
}
