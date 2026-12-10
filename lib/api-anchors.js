/**
 * 0586: якорный домен lib/api.js — разбор якорей, привязка, назначение
 * координатора, resync, вкладка узла, аудит и маршруты якорей. Тела и тексты
 * перенесены один в один; общие помощники — lib/api-shared.js, цикла нет.
 */
import fs from 'node:fs';
import path from 'node:path';

import {
  anchorsApprovalState, readAnchorsDoc, saveAnchorsDoc, validateConsumes,
} from './anchors-editor.js';
import {
  anchorIds, anchorTabRows, anchorsBindingFeasible, assignAnchorsForNode, nodeAnchorRefs,
  readAnchorsRevision, resyncAnchorRefs, startAnchorsRevision,
} from './anchors.js';
import { handleAnchorsGet } from './api/anchors-routes.js';
import { isPlainObject, readGraph, resolveStructureFile, writeFileAtomic } from './api-shared.js';
import { buildGraph } from './graph.js';
import { readStructure } from './load.js';
import { storeDir } from './store.js';

/** Якоря узла из тела /api/node (0192): canonical { consumes, produces } или null. */
export function parseNodeAnchors(value) {
  if (value === null) return { ok: true, anchors: null, errors: [] };
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return { ok: false, anchors: null, errors: ['anchors: нужен объект { consumes: [...], produces: [...] } или null'] };
  }
  const errors = [];
  const anchors = {};
  for (const kind of ['consumes', 'produces']) {
    const declared = kind === 'consumes' && value.consumes === undefined && value.consumers !== undefined
      ? value.consumers
      : value[kind];
    if (declared === undefined) continue;
    if (!Array.isArray(declared)) {
      errors.push('anchors.' + kind + ' — не список ссылок на якоря');
      continue;
    }
    const list = [];
    for (const item of declared) {
      if (typeof item === 'string') {
        const id = item.trim();
        if (!id) {
          errors.push('anchors.' + kind + ': пустой id якоря — на такой нельзя сослаться');
          continue;
        }
        list.push(id);
        continue;
      }
      if (!item || typeof item !== 'object' || Array.isArray(item)
        || typeof item.id !== 'string' || !item.id.trim()) {
        errors.push('anchors.' + kind + ': ссылка — непустой id строкой или { id, stage }');
        continue;
      }
      const entry = { id: item.id.trim() };
      if (typeof item.stage === 'string' && item.stage.trim()) entry.stage = item.stage.trim();
      if (typeof item.scope === 'string' && item.scope.trim()) entry.scope = item.scope.trim();
      list.push(entry);
    }
    anchors[kind] = list;
  }
  if (errors.length > 0) return { ok: false, anchors: null, errors };
  return { ok: true, anchors, errors: [] };
}

/**
 * Привязка записанного узла к якорям (0192), только этот узел; 0346:
 * невыполнимый «нужен непустой вход» — предупреждение, а не отказ.
 */
export function nodeAnchorsProblem(root, node) {
  const read = readAnchorsDoc(root);
  if (!read.exists || read.doc === null) return null;
  const checked = validateConsumes(node, read.doc);
  if (checked.ok) return null;
  const errors = Array.isArray(checked.errors) ? checked.errors : [];
  const problem = {
    error: errors[0] || 'привязка якорей не прошла проверку',
    fix: 'Исправьте anchors узла: каждый id обязан быть объявлен в docs/anchors.json, '
      + 'а ревьюер и аудитор — объявить непустой вход (consumes).',
  };
  /*
   * 0346: смягчается только отказ «проверяющей роли нужен непустой вход» при
   * здоровом документе. Неизвестный id и прочие находки validateBinding
   * остаются отказом: их есть чем исправить. Нездоровый документ якорей
   * (повтор id, пустые claim/status и т. п.) тоже отказ, а не предупреждение:
   * validateAnchorsDoc уже назвал нарушение в read.findings, и пока документ
   * не починен, «невыполнимость» не доказана. Если же вход объявить нечем —
   * в здоровом документе нет ни применимого к роли якоря, ни auto-якоря, —
   * требование невыполнимо: узел сохраняется, а ответ несёт предупреждение.
   */
  const findings = Array.isArray(read.findings) ? read.findings.filter(Boolean) : [];
  if (findings.length > 0) {
    const first = findings[0];
    return {
      error: (first && first.message) || problem.error,
      fix: (first && first.fix) || problem.fix,
    };
  }
  const onlyMissingConsumes = errors.length > 0
    && errors.every((message) => /обязан объявить непустой anchors\.consumes/u.test(String(message)));
  if (!onlyMissingConsumes || anchorsBindingFeasible(read.doc, node)) return problem;
  return { warning: anchorsInfeasibleWarning(node) };
}

/** 0346: предупреждение о невыполнимой привязке: причина и рецепт, не отказ. */
function anchorsInfeasibleWarning(node) {
  const role = typeof node.role === 'string' && node.role.trim() ? node.role.trim() : 'не задана';
  return 'вход не задан: в проекте нет якорей, применимых к роли «' + role + '», и нет auto-якорей; '
    + 'назначьте якоря или создайте применимый';
}

/**
 * 0346 B2: неизвестный id в присланных якорях — отказ до назначения
 * координатора; «нужен непустой вход» здесь не проверяется.
 */
export function requestedAnchorsProblem(root, node) {
  const read = readAnchorsDoc(root);
  if (!read.exists || read.doc === null) return null;
  const checked = validateConsumes(node, read.doc);
  if (checked.ok) return null;
  const errors = Array.isArray(checked.errors) ? checked.errors : [];
  const unknown = errors.find((message) => /якорь «[^»]+» в anchors\.(?:consumes|produces) не объявлен/u.test(String(message)));
  if (!unknown) return null;
  return {
    error: unknown,
    fix: 'Исправьте anchors узла: каждый id обязан быть объявлен в docs/anchors.json, '
      + 'а ревьюер и аудитор — объявить непустой вход (consumes).',
  };
}

/**
 * 0300: anchors, которое координатор назначает узлу при записи. Выбор
 * пользователя (source: 'user') побеждает; 0346 B1: пустое назначение не
 * затирает явный непустой consumes; нечитаемый документ привязку не трогает.
 */
export function coordinatorAnchorsFor(root, node, options = {}) {
  const read = readAnchorsDoc(root);
  const assignment = assignAnchorsForNode(read.doc, node);
  if (assignment.skipped) return null;
  if (read.exists && !assignment.assignable) return null;
  const previous = node && node.anchors && typeof node.anchors === 'object' && !Array.isArray(node.anchors)
    ? node.anchors
    : {};
  /*
   * 0346 B1: если по роли назначать нечего, а в запросе пришёл явный непустой
   * вход, это выбор человека (0302) — он не должен молча исчезнуть. Прочие
   * поля привязки сохраняются, source помечается 'user', чтобы следующий
   * проход координатора его не перетёр. Неизвестные id до этого уже отсеял
   * requestedAnchorsProblem (0346 B2). Документа якорей нет — прежнее
   * поведение 0300 (инвариант 4): назначать не по чему, вход пуст.
   */
  if (read.exists
    && options && options.keepExplicitConsumes === true
    && assignment.consumes.length === 0
    && nodeAnchorRefs(node, 'consumes').length > 0) {
    return { ...previous, source: 'user' };
  }
  return { ...previous, consumes: assignment.consumes, source: assignment.source };
}

/**
 * 0301: пересинхронизация якорей по структуре после записи документа.
 * resyncAnchorRefs решает применимость; здесь чтение фрагментов, запись
 * изменившихся узлов атомарным путём и честный ответ.
 */
export function resyncStructureAnchors(runtime, root, anchorsDoc) {
  const empty = { ok: true, changes: [], skipped: [], saved: false, files: [] };
  const read = readStructure(root, runtime.structureDir);
  if (!read.exists || read.files.length === 0) return empty;
  const built = buildGraph(read.files, { dirName: runtime.structureDir });
  /*
   * Фрагменты разбираются ещё раз, чтобы прочитать anchors.source (решение
   * человека) и записать изменённые узлы ровно туда, где они объявлены.
   */
  const declared = new Map();
  const fragments = [];
  for (const file of read.files) {
    let document;
    try {
      document = JSON.parse(file.text);
    } catch {
      continue;
    }
    const absolute = resolveStructureFile(root, runtime, file.name);
    if (!absolute) continue;
    fragments.push({ name: file.name, absolute, document });
    for (const raw of Array.isArray(document && document.nodes) ? document.nodes : []) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const id = typeof raw.id === 'string' ? raw.id.trim() : '';
      if (!id || declared.has(id)) continue;
      const anchors = raw.anchors && typeof raw.anchors === 'object' && !Array.isArray(raw.anchors) ? raw.anchors : null;
      const source = anchors && typeof anchors.source === 'string' ? anchors.source.trim() : '';
      declared.set(id, source);
    }
  }
  /*
   * Только узлы, объявленные в файлах: неявный координатор (0176) файла не имеет,
   * и его «изменение» было бы отчётом о записи, которой нет.
   */
  /*
   * Узел с битым объявлением anchors (не объект, кривая ссылка) сборщик графа
   * уже назвал ошибкой: переписывать его «по-своему» значило бы молча починить
   * то, что человек должен увидеть. Такой узел в пересинхронизацию не идёт.
   */
  const brokenAnchors = new Set();
  for (const problem of Array.isArray(built.errors) ? built.errors : []) {
    if (problem && problem.code === 'invalid-anchors' && problem.node) brokenAnchors.add(String(problem.node));
  }
  const nodes = built.graph.nodes
    .filter((node) => node && declared.has(node.id) && !brokenAnchors.has(node.id))
    .map((node) => {
      const source = declared.get(node.id);
      if (!source) return node;
      return {
        ...node,
        anchors: { ...(node.anchors && typeof node.anchors === 'object' ? node.anchors : {}), source },
      };
    });
  const synced = resyncAnchorRefs({ ...built.graph, nodes }, anchorsDoc);
  const summary = {
    ok: synced.ok === true,
    changes: Array.isArray(synced.changes) ? synced.changes : [],
    skipped: Array.isArray(synced.skipped) ? synced.skipped : [],
    saved: false,
    files: [],
    ...(synced.errors ? { errors: synced.errors } : {}),
  };
  if (!summary.ok || summary.changes.length === 0) return summary;

  /* Новый consumes берётся у пересинхронизированного узла; прочие поля — из файла. */
  const changed = new Map();
  for (const change of summary.changes) {
    const node = synced.graph.nodes.find((item) => item && item.id === change.nodeId);
    if (node && node.anchors) changed.set(change.nodeId, node.anchors);
  }
  const written = [];
  const problems = [];
  for (const fragment of fragments) {
    let dirty = false;
    for (const raw of Array.isArray(fragment.document && fragment.document.nodes) ? fragment.document.nodes : []) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const id = typeof raw.id === 'string' ? raw.id.trim() : '';
      const anchors = id ? changed.get(id) : null;
      if (!anchors) continue;
      const previous = raw.anchors && typeof raw.anchors === 'object' && !Array.isArray(raw.anchors) ? raw.anchors : {};
      raw.anchors = { ...previous, consumes: anchors.consumes };
      if (anchors.source) raw.anchors.source = anchors.source;
      /* Дубль id в другом фрагменте — битая структура: пишем его один раз. */
      changed.delete(id);
      dirty = true;
    }
    if (!dirty) continue;
    try {
      writeFileAtomic(fragment.absolute, JSON.stringify(fragment.document, null, 2) + '\n');
      written.push(fragment.name);
    } catch (error) {
      problems.push(fragment.name + ': ' + (error && error.message ? error.message : 'ошибка записи'));
    }
  }
  return {
    ...summary,
    saved: problems.length === 0 && written.length > 0,
    files: written,
    ...(problems.length > 0
      ? { ok: false, error: 'структура не сохранена: ' + problems.join('; ') }
      : {}),
  };
}

/*
 * 0302: вкладка «Якоря» — чтение строк и запись ручного выбора; запись меняет
 * только anchors.consumes и source: 'user', прочие поля привязки сохраняются.
 */
/** Объявленные anchors узла из фрагментов структуры, а не из собранного графа. */
function declaredNodeAnchors(runtime, root, id) {
  const read = readStructure(root, runtime.structureDir);
  for (const file of Array.isArray(read.files) ? read.files : []) {
    let document;
    try {
      document = JSON.parse(file && file.text);
    } catch {
      continue;
    }
    for (const raw of Array.isArray(document && document.nodes) ? document.nodes : []) {
      if (!isPlainObject(raw)) continue;
      const rawId = typeof raw.id === 'string' ? raw.id.trim() : '';
      if (rawId !== id) continue;
      return isPlainObject(raw.anchors) ? raw.anchors : {};
    }
  }
  return null;
}

/** Якоря одного узла для вкладки (0302): строки, источник и выбранные входы. */
export function nodeAnchorsView(runtime, root, nodeId) {
  const id = typeof nodeId === 'string' ? nodeId.trim() : '';
  if (!id) {
    return {
      ok: false,
      status: 400,
      code: 'no-node',
      error: 'не назван узел: вкладке «Якоря» нужен id',
      fix: 'Передайте node=<id узла> — вкладка показывает якоря одного узла.',
    };
  }
  const read = readGraph(runtime, root);
  const node = (read.graph.nodes || []).find((item) => item && item.id === id) || null;
  if (!node) {
    return {
      ok: false,
      status: 404,
      code: 'no-node',
      error: 'узла «' + id + '» нет в структуре',
      fix: 'Обновите панель: возможно, узел уже удалён или переименован.',
    };
  }
  const declared = declaredNodeAnchors(runtime, root, id) || (isPlainObject(node.anchors) ? node.anchors : {});
  const source = typeof declared.source === 'string' ? declared.source.trim() : '';
  const consumes = nodeAnchorRefs(node, 'consumes');
  const anchorsRead = readAnchorsDoc(root);
  /*
   * Файла якорей нет — rows: [] и ok: true (инвариант 2): это пустое состояние
   * проекта, а не сломанный маршрут. Битый документ даёт rows: [] + errors.
   */
  const tab = anchorTabRows(anchorsRead.exists ? anchorsRead.doc : null, node, consumes, source);
  return {
    ok: true,
    node: { id: node.id, role: typeof node.role === 'string' ? node.role.trim() : '' },
    source: tab.source,
    consumes,
    rows: tab.rows,
    exists: anchorsRead.exists === true,
    ...(anchorsRead.exists && tab.errors ? { errors: tab.errors } : {}),
  };
}

/**
 * Записать ручной выбор якорей узла (0302): source: 'user' — выбор липкий;
 * невалидный id — 400, неизвестный узел — 404, запись не выполняется.
 */
export function setNodeAnchors(runtime, root, nodeId, consumes) {
  const id = typeof nodeId === 'string' ? nodeId.trim() : '';
  if (!id) {
    return {
      ok: false,
      status: 400,
      code: 'no-node',
      error: 'не назван узел: ручной выбор якорей пишется одному узлу',
      fix: 'Передайте { node: "<id узла>", consumes: ["<id якоря>", ...] }.',
    };
  }
  if (!Array.isArray(consumes)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid-consumes',
      error: 'anchors.consumes не список: выбор якорей нечего записывать',
      fix: 'Передайте consumes: ["<id>", ...] — пустой список снимает вход.',
    };
  }
  const read = readGraph(runtime, root);
  if (Array.isArray(read.errors) && read.errors.length > 0) {
    const first = read.errors[0];
    return {
      ok: false,
      status: 409,
      code: 'structure-invalid',
      error: 'структура недействительна: ' + (first && first.message ? first.message : 'ошибка'),
      fix: (first && first.fix) || 'Сначала исправьте структуру: якоря пишутся только в целую структуру.',
    };
  }
  const node = (read.graph.nodes || []).find((item) => item && item.id === id) || null;
  if (!node) {
    return {
      ok: false,
      status: 404,
      code: 'no-node',
      error: 'узла «' + id + '» нет в структуре',
      fix: 'Обновите панель: возможно, узел уже удалён или переименован.',
    };
  }
  const anchorsRead = readAnchorsDoc(root);
  const known = anchorsRead.exists && anchorsRead.doc ? anchorIds(anchorsRead.doc) : null;
  const wanted = [];
  for (const [index, item] of consumes.entries()) {
    const ref = typeof item === 'string' ? item.trim() : (isPlainObject(item) && typeof item.id === 'string' ? item.id.trim() : '');
    if (!ref) {
      return {
        ok: false,
        status: 400,
        code: 'invalid-consumes',
        error: 'consumes[' + index + ']: пустой id якоря — на такой нельзя сослаться',
        fix: 'Каждый элемент consumes — непустой id якоря из docs/anchors.json.',
      };
    }
    if (wanted.some((knownId) => knownId.toLowerCase() === ref.toLowerCase())) continue;
    if (known && !known.some((knownId) => knownId.toLowerCase() === ref.toLowerCase())) {
      return {
        ok: false,
        status: 400,
        code: 'unknown-anchor',
        error: 'якоря «' + ref + '» нет в docs/anchors.json: невалидный id',
        fix: 'Выберите якоря из строк вкладки: id берётся из документа якорей, а не вводится вручную.',
      };
    }
    wanted.push(ref);
  }
  const relative = node.file || runtime.structureDir + '/graph.json';
  const absolute = resolveStructureFile(root, runtime, relative);
  if (!absolute) {
    return {
      ok: false,
      status: 400,
      code: 'structure-file',
      error: 'файл структуры вне папки ' + runtime.structureDir + ': ' + relative,
      fix: 'Проверьте объявление узла: anchors пишутся в файл structure/*.json.',
    };
  }
  let original = null;
  try {
    original = fs.readFileSync(absolute, 'utf8');
    const document = JSON.parse(original);
    if (!isPlainObject(document) || !Array.isArray(document.nodes)) {
      return {
        ok: false,
        status: 409,
        code: 'structure-file',
        error: 'файл ' + relative + ' не содержит массива nodes',
        fix: 'Исправьте файл вручную: якоря узла пишутся в объявленный узел.',
      };
    }
    const at = document.nodes.findIndex((item) => item && item.id === id);
    if (at === -1) {
      return {
        ok: false,
        status: 404,
        code: 'no-node',
        error: 'узла «' + id + '» нет в файле ' + relative,
        fix: 'Обновите панель: структура изменилась.',
      };
    }
    const declared = isPlainObject(document.nodes[at].anchors) ? document.nodes[at].anchors : {};
    const updated = {
      ...document.nodes[at],
      anchors: { ...declared, consumes: wanted, source: 'user' },
    };
    document.nodes = document.nodes.map((item, index) => (index === at ? updated : item));
    writeFileAtomic(absolute, JSON.stringify(document, null, 2) + '\n');
  } catch (error) {
    if (original !== null) {
      try { fs.writeFileSync(absolute, original, 'utf8'); } catch { /* the message below is enough */ }
    }
    return {
      ok: false,
      status: 500,
      code: 'write-failed',
      error: 'не удалось записать якоря узла: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на файл структуры и повторите.',
    };
  }
  const after = readGraph(runtime, root);
  if (Array.isArray(after.errors) && after.errors.length > 0) {
    try { fs.writeFileSync(absolute, original, 'utf8'); } catch { /* ignore rollback failure */ }
    const first = after.errors[0];
    return {
      ok: false,
      status: 409,
      code: 'structure-invalid',
      error: first && first.message ? first.message : 'запись нарушила структуру',
      fix: (first && first.fix) || 'Выбор не записан: структура осталась прежней.',
    };
  }
  const saved = (after.graph.nodes || []).find((item) => item && item.id === id) || null;
  return {
    ok: true,
    status: 200,
    node: {
      id: saved ? saved.id : id,
      role: saved && typeof saved.role === 'string' ? saved.role.trim() : '',
    },
    consumes: wanted,
    source: 'user',
    file: relative,
  };
}

/** Аудит записи якорей (0192): hash, previousHash и число якорей, без содержимого. */
function appendAnchorsAudit(root, record) {
  const file = path.join(storeDir(root), 'anchors-audit.jsonl');
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(record) + '\n', 'utf8');
    return { logged: true, path: file };
  } catch (error) {
    return { logged: false, error: error && error.message ? error.message : 'журнал аудита не записан' };
  }
}

/* 0307: состояние ревизии для ответов, где старт/закрытие не выполнялись. */
function anchorsRevisionState(root) {
  const read = readAnchorsRevision(root);
  if (!read.revision) return { status: 'none', pending: false };
  const status = String(read.revision.status || 'none').trim() || 'none';
  return {
    status,
    pending: status === 'awaiting-signature',
    revision: read.revision,
    changed: Array.isArray(read.revision.changed) ? read.revision.changed : [],
  };
}

/*
 * 0586: корень POST-маршрута якорей — те же проверки, что стояли в api.js до
 * записи: пустой корень — 400, несуществующий или не папка — 404.
 */
function postRouteSelection({ runtime, url, res, sendJson, selectRoot }) {
  const selection = selectRoot(runtime, url.searchParams.get('root'));
  if (!selection.root) {
    sendJson(res, 400, {
      error: selection.error,
      fix: 'Добавьте абсолютный путь проекта в roots (cordis.patch.yml) и перезагрузите плагин.',
    });
    return null;
  }
  let stat = null;
  try {
    stat = fs.statSync(selection.root);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isDirectory()) {
    sendJson(res, 404, {
      error: 'корень не найден: ' + selection.root,
      fix: 'Проверьте путь в roots: папка проекта должна существовать.',
      /* 0307: поле revision присутствует в ответе всегда. */
      revision: { status: 'none', pending: false },
    });
    return null;
  }
  return selection;
}

/* 0586: якорные маршруты: /api/anchors, /api/node-anchors, /api/anchors-policy. */
export async function handleAnchorsRoutes(context) {
  const { runtime, req, res, url } = context;
  const method = String((context && context.method) || 'GET').toUpperCase();
  const rel = context && context.rel;
  const {
    sendJson, readJsonBody, selectRoot, rootMismatch, rootMismatchAnswer, setAnchorsMaxAgeDays,
  } = context;

  /* 0302: якоря одного узла для вкладки — строки, источник и входы. */
  if (rel === '/api/node-anchors' && method !== 'POST') {
    const selection = selectRoot(runtime, url.searchParams.get('root'));
    if (!selection.root) {
      sendJson(res, 400, {
        ok: false,
        code: 'no-root',
        error: selection.error,
        fix: 'Добавьте абсолютный путь проекта в roots (cordis.patch.yml) и перезагрузите плагин.',
      });
      return true;
    }
    if (!fs.existsSync(selection.root)) {
      sendJson(res, 404, {
        ok: false,
        code: 'no-root',
        error: 'корень не найден: ' + selection.root,
        fix: 'Проверьте путь в roots: папка проекта должна существовать.',
        /* 0307: поле revision присутствует в ответе всегда. */
        revision: { status: 'none', pending: false },
      });
      return true;
    }
    const view = nodeAnchorsView(runtime, selection.root, url.searchParams.get('node') || '');
    sendJson(res, view.ok ? 200 : (view.status || 400), view);
    return true;
  }
  /* Сохранение проектных якорей (0192) — единственный PUT панели. */
  if (rel === '/api/anchors' && method === 'PUT') {
    let textBody;
    try {
      textBody = await readJsonBody(req);
    } catch (error) {
      sendJson(res, error && error.status ? error.status : 400, {
        ok: false,
        code: 'bad-request',
        error: error && error.message ? error.message : 'не удалось прочитать тело запроса',
        fix: 'Передайте { root, doc: { version: 2, anchors: [...] } } одним JSON-объектом.',
        /* 0307: поле revision присутствует в ответе всегда. */
        revision: { status: 'none', pending: false },
      });
      return true;
    }
    let draft;
    try {
      draft = JSON.parse(textBody || '{}');
    } catch (error) {
      sendJson(res, 400, {
        ok: false,
        code: 'bad-request',
        error: 'тело сохранения якорей не разбирается как JSON: ' + (error && error.message ? error.message : 'ошибка'),
        fix: 'Передайте { root, doc: { version: 2, anchors: [...] } }.',
        /* 0307: поле revision присутствует в ответе всегда. */
        revision: { status: 'none', pending: false },
      });
      return true;
    }
    const requested = url.searchParams.get('root')
      || (draft && typeof draft === 'object' && typeof draft.root === 'string' ? draft.root : '');
    const selection = selectRoot(runtime, requested);
    if (!selection.root) {
      sendJson(res, 400, {
        ok: false,
        code: 'no-root',
        error: selection.error,
        fix: 'Передайте корень проекта из списка панели: якоря пишутся только в свой проект.',
        /* 0307: поле revision присутствует в ответе всегда. */
        revision: { status: 'none', pending: false },
      });
      return true;
    }
    if (!fs.existsSync(selection.root)) {
      sendJson(res, 404, {
        ok: false,
        code: 'no-root',
        error: 'корень не найден: ' + selection.root,
        fix: 'Проверьте путь в roots: папка проекта должна существовать.',
        /* 0307: поле revision присутствует в ответе всегда. */
        revision: { status: 'none', pending: false },
      });
      return true;
    }
    /*
     * 0308: запись принадлежит одному воркспейсу. Тело, называющее другой
     * корень, — отказ до чтения документа, подписи и ревизии: файлы не
     * трогаются вовсе. Тело без root сохраняет прежнее поведение (0304–0307).
     */
    const mismatch = rootMismatch(url.searchParams.get('root'),
      draft && typeof draft === 'object' && typeof draft.root === 'string' ? draft.root : '');
    if (mismatch) {
      sendJson(res, 400, {
        ...rootMismatchAnswer(mismatch),
        /* 0307: поле revision присутствует в ответе всегда. */
        revision: { status: 'none', pending: false },
      });
      return true;
    }
    const doc = draft && typeof draft === 'object' && !Array.isArray(draft) && Object.hasOwn(draft, 'doc')
      ? draft.doc
      : draft;
    /*
     * 0307: прежний документ и состояние подписи читаются ДО записи — по ним
     * старт ожидания отличает «изменено после подписи» от сохранения без
     * изменений и от отката к утверждённому тексту.
     */
    const previousRead = readAnchorsDoc(selection.root);
    const approvalBefore = anchorsApprovalState(selection.root);
    const saved = saveAnchorsDoc(selection.root, doc);
    /*
     * Аудит пишется и при отказе: попытка записи — факт, но только hash и
     * число якорей, без содержимого claim/check (в журнал не уходят тайны).
     */
    const audit = appendAnchorsAudit(selection.root, {
      at: new Date().toISOString(),
      action: 'anchors-save',
      actor: 'panel',
      ok: saved.ok === true,
      ...(saved.code ? { code: saved.code } : {}),
      ...(saved.hash ? { hash: saved.hash } : {}),
      ...(saved.previousHash ? { previousHash: saved.previousHash } : {}),
      ...(doc && Array.isArray(doc.anchors) ? { anchors: doc.anchors.length } : {}),
      ...(saved.ok ? {} : { errors: Array.isArray(saved.errors) ? saved.errors.length : 0 }),
    });
    if (!saved.ok) {
      sendJson(res, saved.code === 'anchors-invalid' ? 409 : 500, {
        ok: false,
        code: saved.code || 'anchors-refused',
        errors: Array.isArray(saved.errors) ? saved.errors : ['якоря не сохранены'],
        error: (Array.isArray(saved.errors) && saved.errors[0]) || 'якоря не сохранены',
        fix: saved.code === 'anchors-invalid'
          ? 'Исправьте якоря по errors и повторите: файл docs/anchors.json не переписан.'
          : 'Проверьте права на docs/ и повторите; файл якорей не переписан.',
        /* 0307: отказ записи не начинает ревизию — состояние ожидания прежнее. */
        revision: anchorsRevisionState(selection.root),
        audit,
      });
      return true;
    }
    const read = readAnchorsDoc(selection.root);
    /*
     * 0307: сохранение переводит проект в явное ожидание повторной подписи
     * владельца. Ревизия начинается только после успешной записи и только
     * при прежней подписи; ответ получает revision — результат старта, а не
     * выдуманное панелью состояние. Сбой самого состояния не отменяет
     * сохранение якорей: ok:false и причина, маршрут отвечает 200.
     */
    let revision;
    try {
      revision = startAnchorsRevision(selection.root, {
        previousDoc: previousRead.doc,
        previousHash: previousRead.hash || saved.previousHash || '',
        nextDoc: read.doc,
        nextHash: saved.hash,
        previousApprovalPresent: approvalBefore.present === true,
        now: new Date(),
      });
    } catch (error) {
      revision = {
        ok: false,
        status: 'none',
        pending: false,
        error: 'ревизия якорей не начата: '
          + (error && error.message ? error.message : 'ошибка'),
      };
    }
    /*
     * 0301: документ уже записан — и только теперь структура приводится к
     * нему: добавленный якорь доходит до узлов, удалённый уходит. Отказ
     * пересинхронизации не отменяет запись якорей (файл сохранён), поэтому
     * он возвращается в ответе, а не превращается в 500. Структура
     * переписывается только при непустых changes — внутри резолвера.
     */
    let resync;
    try {
      resync = resyncStructureAnchors(runtime, selection.root, read.doc);
    } catch (error) {
      resync = {
        ok: false,
        changes: [],
        skipped: [],
        saved: false,
        files: [],
        error: 'пересинхронизация якорей не выполнена: '
          + (error && error.message ? error.message : 'ошибка'),
      };
    }
    sendJson(res, 200, {
      ok: true,
      root: selection.root,
      path: saved.path,
      rel: saved.rel,
      hash: saved.hash,
      previousHash: saved.previousHash,
      exists: read.exists,
      doc: read.doc,
      findings: read.findings,
      approval: anchorsApprovalState(selection.root),
      /* 0307: ожидание повторной подписи — состояние, а не подпись. */
      revision,
      /* 0301: что изменилось в структуре — списком, а не пересказом. */
      changes: resync.changes,
      skipped: resync.skipped,
      resync: {
        ok: resync.ok === true,
        applied: resync.saved === true,
        ...(Array.isArray(resync.files) && resync.files.length > 0 ? { files: resync.files } : {}),
        ...(Array.isArray(resync.errors) ? { errors: resync.errors } : {}),
        ...(resync.error
          ? { error: resync.error }
          : (Array.isArray(resync.errors) && resync.errors.length > 0 ? { error: String(resync.errors[0]) } : {})),
      },
      audit,
    });
    return true;
  }
  /* 0192: чтение якорей для раздела «Якоря» — проводка в anchors-routes.js. */
  if (rel === '/api/anchors' && method !== 'POST') {
    /*
     * 0413: чтение якорей вынесено в lib/api/anchors-routes.js — здесь остаётся
     * вызов с помощниками api.js; порядок проверок и поля ответа не меняются.
     */
    handleAnchorsGet({
      runtime,
      url,
      res,
      deps: { selectRoot, sendJson, readGraph },
    });
    return true;
  }
  if (method === 'POST' && rel === '/api/anchors-policy') {
    const selection = postRouteSelection({ runtime, url, res, sendJson, selectRoot });
    if (!selection) return true;

    let textBody;
    try {
      textBody = await readJsonBody(req);
    } catch (error) {
      sendJson(res, error && error.status ? error.status : 400, {
        ok: false,
        code: 'bad-request',
        error: error && error.message ? error.message : 'не удалось прочитать тело запроса',
        fix: 'Передайте { maxAgeDays: 30 } одним JSON-объектом.',
      });
      return true;
    }
    let draft;
    try {
      draft = JSON.parse(textBody || '{}');
    } catch (error) {
      sendJson(res, 400, {
        ok: false,
        code: 'bad-request',
        error: 'тело сохранения периода не разбирается как JSON: '
          + (error && error.message ? error.message : 'ошибка'),
        fix: 'Передайте { maxAgeDays: 30 }.',
      });
      return true;
    }
    /*
     * 0308: период пишется только в свой воркспейс — чужой root в теле
     * отклоняется до записи структуры и до проверки самого периода.
     */
    const mismatch = rootMismatch(url.searchParams.get('root'),
      draft && typeof draft === 'object' && typeof draft.root === 'string' ? draft.root : '');
    if (mismatch) {
      sendJson(res, 400, rootMismatchAnswer(mismatch));
      return true;
    }
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
      sendJson(res, 400, {
        ok: false,
        code: 'bad-request',
        error: 'тело сохранения периода должно быть JSON-объектом { maxAgeDays }',
        fix: 'Передайте { maxAgeDays: 30 }.',
      });
      return true;
    }
    const saved = setAnchorsMaxAgeDays(runtime, selection.root, draft.maxAgeDays);
    sendJson(res, saved.status, saved);
    return true;
  }
  /* 0302: ручной выбор якорей узла — приоритет пользователя. */
  if (method === 'POST' && rel === '/api/node-anchors') {
    const selection = postRouteSelection({ runtime, url, res, sendJson, selectRoot });
    if (!selection) return true;

    let text;
    try {
      text = await readJsonBody(req);
    } catch (error) {
      sendJson(res, error && error.status ? error.status : 400, {
        ok: false,
        code: 'bad-request',
        error: error && error.message ? error.message : 'не удалось прочитать тело запроса',
        fix: 'Передайте { node: "<id>", consumes: ["<id якоря>", ...] } одним JSON-объектом.',
      });
      return true;
    }
    let draft;
    try {
      draft = JSON.parse(text || '{}');
    } catch (error) {
      sendJson(res, 400, {
        ok: false,
        code: 'bad-request',
        error: 'выбор якорей не разбирается как JSON: ' + (error && error.message ? error.message : 'ошибка'),
        fix: 'Проверьте кавычки и запятые в JSON.',
      });
      return true;
    }
    /*
     * 0308: узел правится только в своём воркспейсе — чужой root в теле
     * отклоняется до чтения и записи структуры.
     */
    const mismatch = rootMismatch(url.searchParams.get('root'),
      draft && typeof draft === 'object' && typeof draft.root === 'string' ? draft.root : '');
    if (mismatch) {
      sendJson(res, 400, rootMismatchAnswer(mismatch));
      return true;
    }
    const requested = draft && typeof draft === 'object' && !Array.isArray(draft) ? draft : {};
    const saved = setNodeAnchors(runtime, selection.root, requested.node, requested.consumes);
    sendJson(res, saved.status, saved);
    return true;
  }
  return false;
}
