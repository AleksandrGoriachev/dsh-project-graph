/**
 * Сохранения структуры: расписание узла, период ревизии якорей, привязка
 * сессии к узлу и участники папки обмена (задание 0606). Тела перенесены из
 * lib/api.js дословно: те же проверки, коды и тексты отказов. api.js остаётся
 * проводкой и сохраняет публичные экспорты теми же объектами функций.
 *
 * Помощники api.js (чтение графа, файл структуры, атомарная запись) модуль
 * получает регистрацией setSavesDeps при загрузке — как setNodeDeps у
 * api/nodes.js: импортов api.js нет, цикла импортов тоже.
 */
import fs from 'node:fs';
import path from 'node:path';

import { GRAPH_VERSION } from '../graph.js';
import { isPlainObject } from '../api-shared.js';
import { isCriticNode, isTesterNode } from '../critic-spec.js';
import { nodeClassOf } from '../node-classes.js';
import { exchangeDirs } from '../exchange.js';
import { readStructure } from '../load.js';
import { resolveStructure } from '../store.js';

/* 0606: регистрация вместо импорта: модуль не тянет api.js, цикла импортов нет. */
let savesDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setSavesDeps(deps) {
  savesDepsRecord = deps;
}

function savesDeps() {
  if (!savesDepsRecord) throw new Error('api/saves: api.js не зарегистрировал помощников');
  return savesDepsRecord;
}

function readGraph(runtime, root) { return savesDeps().readGraph(runtime, root); }

function resolveStructureFile(root, runtime, relative) { return savesDeps().resolveStructureFile(root, runtime, relative); }

function writeFileAtomic(absolute, text) { return savesDeps().writeFileAtomic(absolute, text); }

/**
 * Change a node's scheduled time (HH:MM) in the fragment that declares it.
 *
 * The schedule is part of the structure, so the panel edits the file instead of
 * keeping a private copy: the host scheduler reads the same file on every tick and
 * starts using the new time at once.
 */
export function saveSchedule(runtime, root, body) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  if (!input) {
    return { status: 400, error: 'тело расписания должно быть JSON-объектом', fix: 'Передайте { root, node, at: "HH:MM" }.' };
  }
  const nodeId = typeof input.node === 'string' ? input.node.trim() : '';
  const at = typeof input.at === 'string' ? input.at.trim() : '';
  const timeZone = typeof input.timeZone === 'string' && input.timeZone.trim() ? input.timeZone.trim() : null;
  if (!nodeId) return { status: 400, error: 'не указан узел', fix: 'Передайте node: "critic".' };
  if (!/^([01]\d|2[0-3]):[0-5]\d$/u.test(at)) {
    return { status: 400, error: 'время должно быть HH:MM в сутках 00:00–23:59', fix: 'Например: 09:00 или 21:30.' };
  }
  const payload = readGraph(runtime, root);
  if (!payload.exists) {
    return { status: 404, error: 'в проекте нет папки ' + runtime.structureDir + '/', fix: 'Создайте структуру, иначе менять расписание негде.' };
  }
  const node = payload.graph.nodes.find((item) => item.id === nodeId);
  if (!node) {
    return { status: 404, error: 'узла «' + nodeId + '» нет в структуре', fix: 'Обновите панель: узел мог быть переименован.' };
  }
  /*
   * A node created before this rule (or added by hand) may have no schedule yet. For
   * a critic the panel creates it on save: the card promises a run-time field, and a
   * node that cannot be scheduled is a dead end. A tester is the same since 0195; a
   * janitor since 0715 — its card has the same switch. The server creates the declaration.
   */
  if (!node.schedule && !isCriticNode(node) && !isTesterNode(node) && nodeClassOf(node).classId !== 'janitor') {
    return { status: 409, error: 'у узла «' + nodeId + '» нет расписания', fix: 'Расписание объявляется у критиков, тестировщика и уборщика; этому узлу добавьте schedule в ' + (node.file || 'structure/*.json') + '.' };
  }
  const absolute = resolveStructureFile(root, runtime, node.file);
  if (!absolute) return { status: 400, error: 'файл узла вне папки структуры', fix: 'Проверьте structure/*.json.' };
  let document;
  let original;
  try {
    original = fs.readFileSync(absolute, 'utf8');
    document = JSON.parse(original);
  } catch (error) {
    return { status: 409, error: 'файл ' + node.file + ' не разбирается как JSON', fix: 'Исправьте файл вручную — панель не пишет в битый файл.' };
  }
  const target = Array.isArray(document && document.nodes) ? document.nodes.find((item) => item && item.id === nodeId) : null;
  if (!target) {
    return { status: 409, error: 'узел изменился во время сохранения', fix: 'Обновите панель и повторите.' };
  }
  if (!target.schedule) target.schedule = { at, timeZone: timeZone || 'Europe/Moscow' };
  else {
    target.schedule.at = at;
    if (timeZone) target.schedule.timeZone = timeZone;
  }
  try {
    writeFileAtomic(absolute, JSON.stringify(document, null, 2) + '\n');
  } catch (error) {
    return {
      status: 500,
      error: 'не удалось записать время запуска: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на файлы structure/*.json и повторите.',
    };
  }
  return { status: 200, ok: true, root, node: nodeId, schedule: { at, timeZone: target.schedule.timeZone || null }, file: node.file };
}

/**
 * 0303: период ревизии якорей — поле anchorsPolicy.maxAgeDays в структуре.
 *
 * Период — объявление воркспейса, а не настройка панели: его читает будущий
 * движок срока (0305), поэтому панель пишет его в structure/<файл>.json тем же
 * атомарным путём, что и остальные правки структуры.
 *
 * Куда писать: в фрагмент, который УЖЕ объявляет anchorsPolicy; объявлений
 * несколько — 409 (молча выбрать один значило бы стереть чужое решение); нет
 * объявлений — в structure/graph.json, создавая его при необходимости. Все
 * прочие поля файла, узла, nodes/edges/folders и самого anchorsPolicy
 * сохраняются.
 *
 * @param runtime - рантайм панели: нужен structureDir.
 * @param root - корень проекта.
 * @param value - новое значение maxAgeDays: только целое 1..3650.
 * @returns {{ status: number, ok?: boolean, code?: string, error?: string,
 *   fix?: string, maxAgeDays?: number, policy?: {maxAgeDays: number},
 *   file?: string }}
 */
export function setAnchorsMaxAgeDays(runtime, root, value) {
  if (!Number.isInteger(value) || value < 1 || value > 3650) {
    return {
      status: 400,
      ok: false,
      code: 'invalid-max-age-days',
      error: 'maxAgeDays — целое число дней в диапазоне 1..3650, получено ' + JSON.stringify(value),
      fix: 'Передайте { maxAgeDays: 30 } — число от 1 до 3650; строка, дробь и 0 не принимаются.',
    };
  }
  const target = resolveStructure(root, runtime.structureDir);
  const read = readStructure(root, runtime.structureDir);
  /*
   * «Структуры нет вовсе» — нет ни папки проекта, ни фрагментов в хранилище.
   * В store-режиме каталог хранилища может существовать как общий контейнер
   * (DSH_PROJECT_GRAPH_STORE), поэтому его наличие само по себе структурой не
   * считается: пустое хранилище — это ещё не структура.
   */
  const hasStructure = read.exists === true && (read.mode === 'repo' || read.files.length > 0);
  if (!hasStructure) {
    return {
      status: 404,
      ok: false,
      code: 'no-structure',
      error: 'в проекте нет папки ' + runtime.structureDir + '/: период ревизии писать некуда',
      fix: 'Создайте структуру проекта, затем сохраните период снова.',
    };
  }
  const declaring = [];
  for (const file of read.files) {
    let document;
    try {
      document = JSON.parse(file.text);
    } catch (error) {
      return {
        status: 409,
        ok: false,
        code: 'invalid-json',
        error: 'файл ' + file.name + ' не разбирается как JSON: '
          + (error && error.message ? error.message : 'ошибка'),
        fix: 'Исправьте файл вручную — период не пишется в битую структуру.',
      };
    }
    if (isPlainObject(document) && Object.hasOwn(document, 'anchorsPolicy')) {
      declaring.push(file);
    }
  }
  if (declaring.length > 1) {
    return {
      status: 409,
      ok: false,
      code: 'anchors-policy-conflict',
      error: 'anchorsPolicy объявлена в нескольких фрагментах структуры ('
        + declaring.map((file) => file.name).join(', ') + ') — куда писать период, не выбрать',
      fix: 'Оставьте anchorsPolicy.maxAgeDays в одном фрагменте и повторите.',
    };
  }
  let absolute;
  let relative;
  let original = null;
  if (declaring.length === 1) {
    relative = declaring[0].name;
    absolute = resolveStructureFile(root, runtime, relative);
  } else {
    relative = target.structureDir + '/graph.json';
    absolute = target.graphFile;
  }
  if (!absolute) {
    return {
      status: 400,
      ok: false,
      code: 'invalid-structure-file',
      error: 'файл ' + relative + ' вне папки ' + runtime.structureDir + '/',
      fix: 'Проверьте структуру проекта: период пишется только в structure/*.json.',
    };
  }
  let document = {};
  if (fs.existsSync(absolute)) {
    try {
      original = fs.readFileSync(absolute, 'utf8');
      document = JSON.parse(original);
    } catch (error) {
      return {
        status: 409,
        ok: false,
        code: 'invalid-json',
        error: 'файл ' + relative + ' не разбирается как JSON: '
          + (error && error.message ? error.message : 'ошибка'),
        fix: 'Исправьте файл вручную — период не пишется в битый файл.',
      };
    }
  }
  if (!isPlainObject(document)) {
    return {
      status: 409,
      ok: false,
      code: 'invalid-json',
      error: 'файл ' + relative + ' — не JSON-объект структуры',
      fix: 'Сделайте содержимым файла объект { … } и повторите.',
    };
  }
  if (document.version === undefined) document.version = GRAPH_VERSION;
  document.anchorsPolicy = {
    ...(isPlainObject(document.anchorsPolicy) ? document.anchorsPolicy : {}),
    maxAgeDays: value,
  };
  try {
    writeFileAtomic(absolute, JSON.stringify(document, null, 2) + '\n');
  } catch (error) {
    if (original !== null) {
      try { writeFileAtomic(absolute, original); } catch { /* best effort: исходный текст уже потерян не был */ }
    } else {
      /* Файл создавался этим запросом: после сбоя его не должно остаться. */
      try { fs.rmSync(absolute, { force: true }); } catch { /* best effort */ }
    }
    return {
      status: 500,
      ok: false,
      code: 'write-failed',
      error: 'не удалось записать период ревизии: '
        + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на файлы ' + runtime.structureDir + '/*.json и повторите.',
    };
  }
  return {
    status: 200,
    ok: true,
    maxAgeDays: value,
    policy: { maxAgeDays: value },
    file: relative,
  };
}

/**
 * Bind a node to the session that owns it, or clear the binding.
 *
 * The binding is optional: delivery works without it by starting the addressee from a
 * live session. With it, the report reaches exactly that session — and the card shows
 * whether the session is still alive.
 */
export function saveSessionBinding(runtime, root, body) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  if (!input) return { status: 400, error: 'тело привязки должно быть JSON-объектом', fix: 'Передайте { root, node, session }.' };
  const nodeId = typeof input.node === 'string' ? input.node.trim() : '';
  const session = input.session === null || input.session === undefined ? null : String(input.session).trim();
  if (!nodeId) return { status: 400, error: 'не указан узел', fix: 'Передайте node: "coordinator".' };
  if (session !== null && session === '') return { status: 400, error: 'пустой идентификатор сессии', fix: 'Передайте session: "<id>" или session: null, чтобы отвязать.' };
  const payload = readGraph(runtime, root);
  if (!payload.exists) return { status: 404, error: 'в проекте нет структуры', fix: 'Создайте структуру, иначе привязывать нечего.' };
  const node = payload.graph.nodes.find((item) => item.id === nodeId);
  if (!node) return { status: 404, error: 'узла «' + nodeId + '» нет в структуре', fix: 'Обновите панель: узел мог быть переименован.' };
  const absolute = resolveStructureFile(root, runtime, node.file);
  if (!absolute) return { status: 400, error: 'файл узла вне папки структуры', fix: 'Проверьте structure/*.json.' };
  let document;
  let original;
  try {
    original = fs.readFileSync(absolute, 'utf8');
    document = JSON.parse(original);
  } catch {
    return { status: 409, error: 'файл ' + node.file + ' не разбирается как JSON', fix: 'Исправьте файл вручную.' };
  }
  const target = Array.isArray(document && document.nodes) ? document.nodes.find((item) => item && item.id === nodeId) : null;
  if (!target) return { status: 409, error: 'узел изменился во время сохранения', fix: 'Обновите панель и повторите.' };
  if (session === null) delete target.session;
  else target.session = session;
  try {
    writeFileAtomic(absolute, JSON.stringify(document, null, 2) + '\n');
  } catch (error) {
    return { status: 500, error: 'не удалось записать привязку: ' + (error && error.message ? error.message : 'ошибка'), fix: 'Проверьте права на structure/*.json.' };
  }
  return { status: 200, ok: true, root, node: nodeId, session, file: node.file };
}

/**
 * Участники папки общего обмена и их императив проверки.
 *
 * Обмен идёт не между двумя узлами, а между несколькими воркспейсами. Поэтому у узла
 * папки хранится список участников, а каждому участнику пишется спека с императивом
 * «проверяй папку на новые сообщения для тебя»: без этого добавленный воркспейс не
 * знает, что его ждут в обмене.
 */
export function saveExchangeParticipants(runtime, root, body) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  if (!input) return { status: 400, error: 'тело участников должно быть JSON-объектом', fix: 'Передайте { root, node, participants: [пути воркспейсов] }.' };
  const nodeId = typeof input.node === 'string' ? input.node.trim() : '';
  if (!nodeId) return { status: 400, error: 'не указан узел папки обмена', fix: 'Передайте node: "exchange-1".' };
  if (!Array.isArray(input.participants) || input.participants.length === 0) {
    return { status: 400, error: 'нужен хотя бы один участник обмена', fix: 'Передайте participants: ["C:/путь/воркспейса", …].' };
  }
  const payload = readGraph(runtime, root);
  if (!payload.exists) return { status: 404, error: 'в проекте нет структуры', fix: 'Создайте структуру.' };
  const node = payload.graph.nodes.find((item) => item.id === nodeId);
  if (!node) return { status: 404, error: 'узла «' + nodeId + '» нет в структуре', fix: 'Обновите панель.' };
  if (!/обмен/iu.test(String(node.role || ''))) {
    return { status: 409, error: 'узел «' + nodeId + '» — не папка обмена', fix: 'Участники есть только у узла с ролью «обмен».' };
  }
  const known = typeof runtime.allowedRoots === 'function' ? runtime.allowedRoots() : [];
  const participants = [];
  for (const item of input.participants) {
    const value = String(item || '').trim();
    if (!value) continue;
    const match = known.find((candidate) => path.resolve(candidate).toLowerCase() === path.resolve(value).toLowerCase());
    if (!match) {
      return { status: 400, error: 'воркспейс «' + value + '» не открыт в панели', fix: 'Участник выбирается из списка воркспейсов панели: ' + known.join(', ') };
    }
    if (!participants.includes(match)) participants.push(match);
  }
  if (participants.length === 0) return { status: 400, error: 'после проверки не осталось участников', fix: 'Выберите хотя бы один воркспейс.' };
  const absolute = resolveStructureFile(root, runtime, node.file);
  if (!absolute) return { status: 400, error: 'файл узла вне папки структуры', fix: 'Проверьте structure/*.json.' };
  let document;
  try {
    document = JSON.parse(fs.readFileSync(absolute, 'utf8'));
  } catch {
    return { status: 409, error: 'файл ' + node.file + ' не разбирается как JSON', fix: 'Исправьте файл вручную.' };
  }
  const target = Array.isArray(document && document.nodes) ? document.nodes.find((item) => item && item.id === nodeId) : null;
  if (!target) return { status: 409, error: 'узел изменился во время сохранения', fix: 'Обновите панель.' };
  target.participants = participants;
  try {
    writeFileAtomic(absolute, JSON.stringify(document, null, 2) + '\n');
  } catch (error) {
    return { status: 500, error: 'не удалось записать участников: ' + (error && error.message ? error.message : 'ошибка'), fix: 'Проверьте права на structure/*.json.' };
  }
  /* Спека каждому участнику: императив проверять папку обмена. */
  const folder = exchangeDirs(root, runtime.exchange)[0] || path.join(path.dirname(root), 'coordination');
  const labels = participants.map((item) => {
    const configured = runtime.participants && typeof runtime.participants === 'object'
      ? Object.entries(runtime.participants).find(([, value]) => path.resolve(String(value)).toLowerCase() === path.resolve(item).toLowerCase())
      : null;
    return configured ? configured[0] : path.basename(item);
  });
  const written = [];
  const failures = [];
  participants.forEach((item, index) => {
    const line = 'Папка обмена: `' + folder.split(path.sep).join('/') + '`';
    const list = participants.map((other, position) => '- ' + labels[position] + ': `' + other.split(path.sep).join('/') + '`').join('\n');
    const spec = [
      '# Обмен между воркспейсами',
      '',
      '<!-- dsh-exchange:begin (блок обновляется панелью Structure) -->',
      line,
      '',
      'Участники:',
      list,
      '',
      '## Императив',
      '1. Перед началом работы и после каждого запуска проверяй папку обмена на новые сообщения для этого воркспейса: файлы, где From или To — его имя участника (' + labels[index] + ').',
      '2. Читай только шапки (From, To, Date, Thread, Status, Reply-To); тексты чужих сообщений не читай.',
      '3. На новое сообщение со Status: request отвечай в ту же ветку (Reply-To) сообщением со статусом по смыслу.',
      '4. Переписку между другими участниками не читай: она не твоя.',
      '<!-- dsh-exchange:end -->',
      '',
    ].join('\n');
    try {
      const file = path.join(item, 'docs', 'exchange.md');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, spec, 'utf8');
      written.push(file);
    } catch (error) {
      failures.push(item + ': ' + (error && error.message ? error.message : 'ошибка'));
    }
  });
  return { status: 200, ok: true, root, node: nodeId, participants, folder, written, failures };
}

/** Метка участника: объявленная метка остаётся, абсолютный путь сводится к метке профиля. */
export function participantLabel(value, map) {
  const item = String(value || '').trim();
  if (!item) return '';
  if (!path.isAbsolute(item)) return item;
  const mapped = Object.entries(map || {}).find(([, target]) =>
    typeof target === 'string' && target.trim() && path.resolve(target) === path.resolve(item));
  return mapped ? mapped[0] : path.basename(item);
}

/** Метки участников папки без повторов: контракт и панель называют стороны одинаково. */
export function folderParticipantLabels(runtime, participants) {
  const map = runtime && runtime.participants && typeof runtime.participants === 'object' ? runtime.participants : {};
  const labels = [];
  for (const item of Array.isArray(participants) ? participants : []) {
    const label = participantLabel(item, map);
    if (label && !labels.includes(label)) labels.push(label);
  }
  return labels;
}

/** 0323: состав участников папки — множество: порядок меток изменением не считается. */
export function folderParticipantSetEqual(left, right) {
  const first = Array.isArray(left) ? left : [];
  const second = Array.isArray(right) ? right : [];
  return first.length === second.length && first.every((label) => second.includes(label));
}
