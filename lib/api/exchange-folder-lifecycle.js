/**
 * Отключение и подготовка папки обмена (0614): declineFolder, normalizeFolderInput,
 * inheritFolderExchange, folderWriteProblem и materializeFolderOrchestrator; тела
 * перенесены из lib/api.js дословно.
 *
 * api.js остаётся проводкой: помощники api.js (чтение структуры, сборка графа,
 * рецепт проблемы, метки участников) модуль получает регистрацией
 * setFolderLifecycleDeps — тот же приём, что setNodeDeps. Контракты и квитанции
 * читает lib/api/exchange-identity.js, константы домена графа NODE_ID и
 * COORDINATOR_SEED — импортом из lib/graph.js: они неизменяемы.
 */
import fs from 'node:fs';
import path from 'node:path';
import { COORDINATOR_SEED, NODE_ID } from '../graph.js';
import { duplicateBoxProblem } from '../boxes.js';
import {
  CONTRACT_DEFAULT, canonicalDeclaredFolderPaths, firstThreadOf, folderContractTarget,
  identityWarnings, readContractFields, receiptSession, registryRowFor, sideIdentity,
  similarParticipantLabels, writeReceipt,
} from './exchange-identity.js';

/* 0614: помощники api.js — регистрацией, а не импортом: цикла импортов нет. */
let folderLifecycleDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setFolderLifecycleDeps(deps) {
  folderLifecycleDepsRecord = deps;
}

function folderLifecycleDeps() {
  if (!folderLifecycleDepsRecord) {
    throw new Error('api/exchange-folder-lifecycle: api.js не зарегистрировал помощников (setFolderLifecycleDeps)');
  }
  return folderLifecycleDepsRecord;
}

function buildGraph(files, options) { return folderLifecycleDeps().buildGraph(files, options); }
function folderParticipantLabels(runtime, participants) { return folderLifecycleDeps().folderParticipantLabels(runtime, participants); }
function isCoordinatorNode(node) { return folderLifecycleDeps().isCoordinatorNode(node); }
function participantLabel(value, map) { return folderLifecycleDeps().participantLabel(value, map); }
function readStructure(root, dirName) { return folderLifecycleDeps().readStructure(root, dirName); }
function withRemedy(problem) { return folderLifecycleDeps().withRemedy(problem); }

/**
 * Отказ от приглашения (задание 0020): письмо Status: declined с Ref на контракт.
 * Папка при этом в структуру не пишется — отказ и есть отсутствие подключения.
 */
function declineFolder(runtime, root, folderInput, input, folders) {
  const body = input && typeof input === 'object' ? input : {};
  const id = typeof folderInput.id === 'string' ? folderInput.id.trim() : '';
  if (!id) {
    return { status: 400, error: 'не указана папка', fix: 'Передайте id папки из письма-приглашения, например folder-1.' };
  }
  const existing = (Array.isArray(folders) ? folders : []).find((item) => item && item.id === id) || null;
  const rawBox = typeof folderInput.box === 'string' ? folderInput.box.trim()
    : (folderInput.box && typeof folderInput.box === 'object' && typeof folderInput.box.path === 'string'
      ? folderInput.box.path.trim()
      : (typeof body.box === 'string' ? body.box.trim() : ''));
  let boxDir = '';
  if (rawBox && path.isAbsolute(rawBox)) {
    boxDir = path.resolve(rawBox);
  } else if (existing) {
    const target = folderContractTarget(runtime, root, existing);
    if (target.status) return target;
    boxDir = target.dir;
  }
  if (!boxDir) {
    return {
      status: 400,
      error: 'для decline нужен box — абсолютный путь ящика из письма-приглашения',
      fix: 'Передайте box: "C:/…/coordination" — значение поля Box в шапке письма Status: invitation.',
    };
  }
  let stat = null;
  try {
    stat = fs.statSync(boxDir);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isDirectory()) {
    return { status: 400, error: 'ящика нет по пути ' + boxDir, fix: 'Проверьте поле Box в письме-приглашении.' };
  }
  const contractName = existing && existing.exchange && typeof existing.exchange === 'object'
    && typeof existing.exchange.contract === 'string' && existing.exchange.contract.trim()
    ? existing.exchange.contract.trim()
    : (typeof body.contract === 'string' && body.contract.trim() ? body.contract.trim() : CONTRACT_DEFAULT);
  const contract = readContractFields(path.join(boxDir, contractName)) || { rev: 0, initiator: '', invited: [], created: '' };
  /*
   * Тот же резолвер, что у join. Отличие одно и названо: отказ адресован
   * приглашённой метке контракта, поэтому при ПОЛНОМ отсутствии карты в
   * контракте берётся единственная приглашённая метка (задание 0085, D-extension
   * согласовано с координатором). Несколько приглашённых — basename: угадывать
   * сторону нельзя.
   */
  const identity = sideIdentity(runtime, root, { invitation: contract });
  const me = identity.label;
  const warnings = identityWarnings(identity);
  const labels = existing ? folderParticipantLabels(runtime, existing.participants) : [];
  const initiator = contract.initiator || labels.find((label) => label !== me) || labels[0] || '';
  const thread = firstThreadOf(existing, boxDir);
  const sessionInfo = receiptSession(body);
  const session = sessionInfo.session;
  let receipt;
  try {
    receipt = writeReceipt(boxDir, thread, {
      from: me,
      to: initiator,
      status: 'declined',
      session,
      sessionSource: sessionInfo.source,
      ref: contractName,
      subject: 'приглашение в папку отклонено',
      body: 'Приглашение в папку «' + id + '» отклонено. Подключение не выполнено.\n— ' + me,
    });
  } catch (error) {
    return {
      status: 500,
      error: 'не удалось записать отказ: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на ящик обмена ' + boxDir + ' и повторите.',
    };
  }
  return {
    status: 200,
    ok: true,
    folder: id,
    letter: receipt,
    receipt,
    ref: contractName,
    session,
    ...(sessionInfo.source === 'absent' ? { sessionSource: 'absent' } : {}),
    box: boxDir,
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}

/**
 * Прочитать одну папку из тела запроса и проверить её поля.
 *
 * Папка — не узел: у неё нет роли и модели, зато есть ящик, участники и
 * оркестратор. Проверки повторяют модель (lib/graph.js), но отвечают рецептом
 * сразу, до записи: панель не должна оставлять в файле заведомо битую запись.
 *
 * @returns `{ folder }` or `{ status, error, fix }`.
 */
function normalizeFolderInput(runtime, root, payload, raw, existing = null) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { status: 400, error: 'папка должна быть JSON-объектом', fix: 'Передайте { id, box: { path, root }, exchange: { threads, contract }, participants, orchestrator }.' };
  }
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) {
    return { status: 400, error: 'у папки нет id', fix: 'Назовите папку латиницей, например folder-2.' };
  }
  if (!NODE_ID.test(id)) {
    return { status: 400, error: 'id папки «' + id + '» не подходит', fix: 'Латинские буквы, цифры, точка, дефис или подчёркивание, без пробелов: folder-2.' };
  }
  const box = typeof raw.box === 'string' ? { path: raw.box } : raw.box;
  const boxPath = box && typeof box === 'object' && typeof box.path === 'string' ? box.path.trim() : '';
  if (!boxPath) {
    return { status: 400, error: 'у папки «' + id + '» нет ящика (box.path)', fix: 'Передайте box: { "path": "coordination", "root": "shared" } — путь к папке обмена.' };
  }
  if (path.isAbsolute(boxPath) || boxPath.split(/[\\/]/u).includes('..')) {
    return { status: 400, error: 'box.path должен быть относительным и без «..»: ' + boxPath, fix: 'Ящик задаётся относительным путём внутри корня участников, например "coordination"; абсолютный путь и «..» запрещены.' };
  }
  const boxRoot = box && box.root !== undefined ? String(box.root).trim() : 'shared';
  if (boxRoot !== 'shared' && boxRoot !== 'workspace') {
    return { status: 400, error: 'box.root должен быть "shared" или "workspace": ' + boxRoot, fix: 'shared — общий корень участников, workspace — внутри своего воркспейса.' };
  }
  if (!Array.isArray(raw.participants) || raw.participants.length === 0
    || raw.participants.some((item) => typeof item !== 'string' || !item.trim())) {
    return { status: 400, error: 'у папки «' + id + '» нет участников', fix: 'Перечислите хотя бы один воркспейс канала: participants: ["structure", "workflow"]. Без участников у папки нет выхода во вне.' };
  }
  /*
   * Участник — МЕТКА реестра воркспейсов, а не свободный текст и не путь:
   * абсолютный путь, если он объявлен в карте участников, сводится к метке.
   * Путь воркспейса рядом с меткой пишется отдельно (paths), из реестра.
   */
  const participantMap = runtime && runtime.participants && typeof runtime.participants === 'object'
    ? runtime.participants
    : {};
  const participants = [];
  for (const item of raw.participants) {
    const label = participantLabel(item.trim(), participantMap);
    if (label && !participants.includes(label)) participants.push(label);
  }
  /*
   * 0375: тело может нести объявленные пути (метка -> абсолютный путь). Кривая
   * пара — отказ с названной меткой, а не тихая подмена путём реестра.
   */
  const declaredPaths = canonicalDeclaredFolderPaths(raw.paths);
  if (declaredPaths.problem) {
    const problem = declaredPaths.problem;
    return {
      status: 400,
      code: 'path-invalid',
      error: 'у папки «' + id + '» в paths '
        + (problem.shape
          ? 'должен быть объект метка → абсолютный путь'
          : 'метки «' + (problem.label || '?') + '» путь не абсолютный: ' + (problem.value || '(пусто)')),
      fix: 'Передайте paths: { "structure": "<абсолютный путь воркспейса>" } — путь берётся как есть, без выдумывания.',
    };
  }
  const orchestrator = typeof raw.orchestrator === 'string' ? raw.orchestrator.trim() : '';
  if (!orchestrator) {
    return { status: 400, error: 'у папки «' + id + '» не задан orchestrator', fix: 'Укажите id объявленного узла-оркестратора, например coordinator: связь папки с агентом задаётся полем, а не ребром.' };
  }
  const known = ((payload && payload.graph && payload.graph.nodes) || []).map((node) => node && node.id).filter(Boolean);
  if (!known.includes(orchestrator)) {
    return {
      status: 400,
      error: 'orchestrator «' + orchestrator + '» не объявлен в структуре',
      fix: known.length > 0
        ? 'Укажите id одного из объявленных узлов: ' + known.join(', ') + '.'
        : 'Сначала добавьте узел: папку должен представлять объявленный агент.',
    };
  }
  const folder = { id, box: { path: boxPath, root: boxRoot } };
  if (raw.exchange !== undefined) {
    if (raw.exchange === false) {
      folder.exchange = false;
    } else if (!raw.exchange || typeof raw.exchange !== 'object' || Array.isArray(raw.exchange)) {
      return { status: 400, error: 'exchange у папки «' + id + '» должен быть объектом или false', fix: 'Передайте exchange: { "threads": ["critic-report"], "contract": "contract.md" }.' };
    } else {
      folder.exchange = {};
      if (raw.exchange.threads !== undefined) {
        if (!Array.isArray(raw.exchange.threads)
          || raw.exchange.threads.some((item) => typeof item !== 'string' || !item.trim())) {
          return { status: 400, error: 'exchange.threads должен быть массивом имён веток', fix: 'Передайте threads: ["critic-report"] — по имени на ветку.' };
        }
        folder.exchange.threads = raw.exchange.threads.map((item) => item.trim());
      }
      if (raw.exchange.contract !== undefined) {
        const contract = typeof raw.exchange.contract === 'string' ? raw.exchange.contract.trim() : '';
        if (!contract || contract.split(/[\\/]/u).includes('..') || path.isAbsolute(contract)) {
          return { status: 400, error: 'exchange.contract должен быть именем файла', fix: 'Контракт лежит в корне ящика: "contract.md".' };
        }
        folder.exchange.contract = contract;
      }
    }
  }
  const brief = typeof raw.brief === 'string' ? raw.brief.trim() : '';
  if (brief) folder.brief = brief;
  /*
   * Сверка с реестром (задание 0024, D2): неизвестная метка — 400 с причиной,
   * похожими метками реестра и рецептом; запись не происходит.
   *
   * 0375: пути — адресация папки, отдельная от подписей участников. Прежняя
   * запись (existing.paths) и явное тело сохраняются: сохранение без правок не
   * меняет адресацию, круг «прочитал — сохранил — прочитал» сходится, а метка
   * участника больше не подменяет объявленный путь путём реестра. Объявленный
   * путь живёт и тогда, когда метки нет в participants (папка называет адрес
   * путём, 0374), поэтому унаследованные пары не выбрасываются. Резерв прежний:
   * метка без записанного пути получает путь из реестра.
   */
  const inherited = canonicalDeclaredFolderPaths(existing && existing.paths);
  const paths = { ...inherited.paths, ...declaredPaths.paths };
  const unknown = [];
  for (const label of participants) {
    const hit = Object.keys(paths).find((key) => key.toLowerCase() === label.toLowerCase());
    if (hit) {
      if (hit !== label) {
        paths[label] = paths[hit];
        delete paths[hit];
      }
      continue;
    }
    const row = registryRowFor(runtime, label);
    if (row) paths[label] = row.path;
    else unknown.push(label);
  }
  if (unknown.length > 0) {
    const first = unknown[0];
    const similar = similarParticipantLabels(runtime, first);
    return {
      status: 400,
      code: 'participant-unknown',
      label: first,
      unresolved: unknown,
      similar,
      error: 'метка «' + first + '» не найдена в реестре воркспейсов: папка не может звать того, кого нет',
      fix: similar.length > 0
        ? 'Выберите участника из реестра: ' + similar.join(', ') + '. Метка — подпись воркспейса, а не свободный текст; новый воркспейс объявляется в participants (cordis.patch.yml, метка: абсолютный путь).'
        : 'Объявите воркспейс в реестре: participants в cordis.patch.yml (метка: абсолютный путь) или откройте воркспейс в DSH. Метка — подпись воркспейса, а не свободный текст.',
    };
  }
  folder.participants = participants;
  folder.paths = paths;
  folder.orchestrator = orchestrator;
  return { folder };
}

/**
 * Сохранить поля exchange, которых нет в теле обновления (задание 0018).
 *
 * Редактор папки больше не шлёт threads: поле убрано как декларация, которая
 * ничего не фильтровала. Но у старых папок ветки объявлены, и «Сохранить» не
 * должно их стирать: тело без exchange.threads наследует их от существующей
 * записи. Так же переживают правку прочие поля exchange, которых нет в теле
 * (например contract). Явное «exchange: false» («выключить обмен») уважается.
 */
function inheritFolderExchange(folder, existing) {
  const current = existing && existing.exchange && typeof existing.exchange === 'object'
    && !Array.isArray(existing.exchange)
    ? existing.exchange
    : null;
  if (!current || folder.exchange === false) return folder;
  if (folder.exchange === undefined) return { ...folder, exchange: { ...current } };
  if (!folder.exchange || typeof folder.exchange !== 'object' || Array.isArray(folder.exchange)) {
    return folder;
  }
  return { ...folder, exchange: { ...current, ...folder.exchange } };
}

/**
 * Проверка РЕЗУЛЬТАТА записи папки (задание 0191).
 *
 * Действие папки применяется к копии структуры: текущие фрагменты читаются,
 * файл папки подменяется будущим содержимым и собирается тем же buildGraph, что
 * и лента. Поэтому update, который устраняет ошибку папки (например, прописывает
 * orchestrator), проходит и записывает поле, а add или update, после которых
 * структура остаётся невалидной, отклоняются прежним текстом 409 — fail-closed
 * сохраняется, а дедлок «невалидную папку нельзя исправить» снимается.
 *
 * @param runtime - graph runtime (structure folder).
 * @param root - project root.
 * @param relative - логическое имя файла папки, например structure/graph.json.
 * @param text - содержимое, которое файл получит после записи.
 * @returns null, если результат проходит проверку, иначе `{ status: 409, error, fix }`.
 */
function folderWriteProblem(runtime, root, relative, text, folderId) {
  const read = readStructure(root, runtime.structureDir);
  const name = String(relative === undefined || relative === null ? '' : relative).replace(/\\/gu, '/');
  const files = read.files.map((item) => (item.name === name ? { ...item, text } : item));
  if (!files.some((item) => item.name === name)) files.push({ name, text });
  const built = buildGraph(files, {
    dirName: runtime.structureDir,
    missingDir: read.exists !== true,
  });
  if (built.errors.length === 0) {
    const duplicate = duplicateBoxProblem({ root, folders: built.graph.folders || [], folderId });
    if (duplicate) return { status: 409, ...duplicate };
    return null;
  }
  const first = withRemedy(built.errors[0]);
  return {
    status: 409,
    error: 'структура уже недействительна: ' + first.message,
    fix: first.fix || 'Сначала исправьте ошибки структуры.',
  };
}

/**
 * 0320: первая папка нового воркспейса материализует неявного координатора.
 *
 * buildGraph добавляет узел coordinator с пометкой implicit: карточка есть, а
 * объявления в файле нет. Первая папка обмена не должна упираться в «узлов
 * нет»: если документ, который будет записан, не объявляет ни одного узла, а
 * orchestrator папки — тот самый неявный координатор из прочитанного графа,
 * узел { id, role } записывается в document.nodes явно и до добавления папки.
 * Чужой orchestrator сюда не доходит: normalizeFolderInput уже отказал.
 *
 * Объявленные узлы не трогаются: документ с хотя бы одним узлом — не пустой,
 * и правило 3 задания 0320 оставляет его nodes как есть.
 *
 * @param payload - ответ readGraph: источник неявного координатора.
 * @param document - документ файла папки, который будет записан.
 * @param folder - проверенная папка с полем orchestrator.
 * @returns true, если узел добавлен в документ.
 */
function materializeFolderOrchestrator(payload, document, folder) {
  const declared = Array.isArray(document.nodes) ? document.nodes : [];
  if (declared.length > 0) return false;
  if (document.nodes !== undefined && !Array.isArray(document.nodes)) return false;
  const nodes = payload && payload.graph && Array.isArray(payload.graph.nodes) ? payload.graph.nodes : [];
  const implicit = nodes.find((node) => node && node.implicit === true && isCoordinatorNode(node));
  if (!implicit || implicit.id !== folder.orchestrator) return false;
  const role = typeof implicit.role === 'string' && implicit.role.trim()
    ? implicit.role.trim()
    : COORDINATOR_SEED.role;
  document.nodes = declared.concat([{ id: implicit.id, role }]);
  return true;
}

export {
  declineFolder, folderWriteProblem, inheritFolderExchange, materializeFolderOrchestrator,
  normalizeFolderInput,
};
