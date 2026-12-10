/**
 * HTTP half: loopback-only routes for the structure panel — GET reads and the
 * few POST writes limited to the structure folder (starter, links, node, layout,
 * build).
 *
 * The handler is a pure wiring function — mock request/response objects work in
 * tests, so every route is exercised without a DSH host. Nothing is read or
 * written outside the allowed project roots.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildGraph, classifyStructure, layoutGraph, summarizeGraph, ensureCoordinator, isCoordinatorNode,
  COORDINATOR_SEED, COORDINATOR_SPEC, GRAPH_VERSION, EDGE_KINDS, FOLDER_REMEDIES, PROMPT_REMEDY,
} from './graph.js';
import { readStructure } from './load.js';
import { resolveStructure, storeDir } from './store.js';
/*
 * 0611: лог таймкипера, фид критика, валидатор и журнал альтернатив читает
 * панельный модуль lib/api/router-panel.js — здесь их импортов больше нет.
 */
/*
 * 0611: маршруты обмена и их списки групп теперь импортирует lib/api/router.js —
 * диспетчер переехал туда. api.js литералов и вызовов обмена не содержит.
 */
/* 0433: шесть маршрутов обмена живут в отдельном модуле lib/api/exchange-routes.js. */
import { ensureCriticSpec, isCriticNode, isTesterNode } from './critic-spec.js';
import { parseHeader, readExchange } from './exchange.js';
/*
 * Ящик разрешает lib/boxes.js — один резолвер для панели, CLI, обязанностей и
 * сторожа (задание 0078). Остальные помощники обмена живут в exchange-watch; два
 * модуля импортируют друг друга, и это безопасно: exchange-watch читает граф
 * только во время работы, никогда при загрузке.
 */
import { commonParent, isInsidePath, resolveBox, resolveBoxes } from './boxes.js';
import {
  declaredExchangeWorkspaces, messageFiles, nextLetterNumber, normalizeSession, readExchangeFolders,
  wakeWorkspaceSession,
} from './exchange-watch.js';
/* 0355: монитор периодов проверяется тем же разбором времени, что и расписание. */
import { parseTimeOfDay, scheduleForGraph } from './schedule.js';
/*
 * Журнал альтернативного пути читается тем же роутером, что и структура: он
 * лежит в хранилище проекта (lib/store.js), а не в репозитории. Импорт не создаёт
 * цикла: structure-policy знает только graph/load/store.
 */
import { readStructurePolicy } from './structure-policy.js';
/*
 * Обязанности структуры (задание 0075) читаются тем же роутером: модуль берёт
 * объявление через lib/store.js, поэтому работает и для репозитория, и для
 * внешнего хранилища, и не тянет за собой рантайм хоста.
 */
import {
  exchangeAttention, exchangeSelfLabel, readDeclaredStructure,
} from './obligations.js';

/* 0586: общие помощники живут в одном месте — см. lib/api-shared.js. */
import { readGraph, resolveStructureFile, setApiDeps, setGraphReader, writeFileAtomic } from './api-shared.js';
export { readGraph, writeFileAtomic };
/* 0586: якорный домен и его маршруты вынесены в lib/api-anchors.js. */
import {
  coordinatorAnchorsFor, nodeAnchorsProblem, parseNodeAnchors, requestedAnchorsProblem,
} from './api-anchors.js';
export { nodeAnchorsView, resyncStructureAnchors, setNodeAnchors } from './api-anchors.js';
/* 0590: домен обновлений вынесен в lib/api-release.js; маршруты — в api/router.js. */
export {
  STRUCTURE_RELEASE_API, checkStructureRelease, checkWorkflow, describePnpmFailure, installWorkflow,
  readInstalledPluginVersion, readPluginLink, readStructureInstallMode, updateEngine, updateLinkRelease,
  updateStructureRelease, updateWorkflow,
} from './api-release.js';
/*
 * 0602: домен моделей и маршрутов вынесен в lib/api/model-routes.js — каталог
 * службы llm, проверка доступности и привязка маршрутов к узлам. api.js
 * остаётся проводкой; checkModelAvailability сохраняется публичным экспортом.
 */
import {
  attachModelRoutes, checkModelAvailability, setModelRouteDeps,
} from './api/model-routes.js';
export { checkModelAvailability };
/*
 * 0603: домен узлов вынесен в lib/api/nodes.js — добавление, правка и удаление
 * узла, разбор полей монитора и алиасов документа. api.js остаётся проводкой;
 * addNode/updateNode/removeNode сохраняются публичными экспортами (тот же
 * объект функции, что у модуля).
 */
import { addNode, removeNode, setNodeDeps, updateNode } from './api/nodes.js';
export { addNode, removeNode, updateNode };
/*
 * 0604: документ структуры вынесен в lib/api/structure-doc.js — черновик,
 * проверка, сборка и материализация графа. api.js остаётся проводкой;
 * checkDraft/buildGraphDocument/buildStructure сохраняются публичными
 * экспортами (тот же объект функции, что у модуля), а hasDeclaredCoordinator
 * нужен регистрации домена узлов.
 */
import {
  buildGraphDocument, buildStructure, checkDraft, hasDeclaredCoordinator, setStructureDocDeps,
} from './api/structure-doc.js';
export { buildGraphDocument, buildStructure, checkDraft };
/*
 * 0611: обработчик HTTP вынесен в lib/api/router.js, панельные чтения — в
 * lib/api/router-panel.js. api.js остаётся проводкой; публичный экспорт
 * createWebHandler — тот же объект функции, что у модуля, а помощники api.js
 * модуль получает регистрацией setRouterDeps при загрузке.
 */
import { createWebHandler, setRouterDeps } from './api/router.js';
export { createWebHandler };

/*
 * 0605: рут, пины и помощники запроса вынесены в lib/api/runtime.js — тот же
 * объект функций, что у модуля. api.js остаётся проводкой: регистрирует
 * зависимостями службу рантайма и таблицу рецептов REMEDIES.
 */
import {
  remedyFor, samePath, setRuntimeDomainDeps, withRemedy, workspaceRegistry,
} from './api/runtime.js';
export { remedyFor, workspaceRegistry };
/*
 * 0606: сохранения вынесены в lib/api/saves.js — расписание узла, период
 * ревизии якорей, привязка сессии к узлу и участники папки обмена. api.js
 * остаётся проводкой: публичные экспорты — те же объекты функций, а метки
 * участников импортируются для внутренних мест api.js.
 */
import {
  folderParticipantLabels, folderParticipantSetEqual, participantLabel, saveExchangeParticipants,
  saveSchedule, saveSessionBinding, setAnchorsMaxAgeDays, setSavesDeps,
} from './api/saves.js';
export { saveExchangeParticipants, saveSchedule, saveSessionBinding, setAnchorsMaxAgeDays };
/*
 * 0612: опознание участников обмена вынесено в lib/api/exchange-identity.js —
 * контракты папок, метки и пути участников, ветки и квитанции. api.js остаётся
 * проводкой: публичный экспорт cascadeFolderRemoval — тот же объект функции, что
 * у модуля, а помощники api.js модуль получает регистрацией
 * setExchangeIdentityDeps при загрузке (тот же приём, что setNodeDeps).
 */
import {
  cascadeFolderRemoval, contractNameClash, contractNameOf, contractText, exchangeMemberRows,
  exchangeSelfRow, exchangeUnresolvedWarnings, firstThreadOf, folderContractTarget, folderParticipantPaths,
  localStamp, ownReceipts, prepareMailBranch, readContractFields, receiptSession, setExchangeIdentityDeps,
  workspaceLabel, writeReceipt,
} from './api/exchange-identity.js';
export { cascadeFolderRemoval };
/*
 * 0613: вступление в папку вынесено в lib/api/exchange-folders.js — квитанции
 * папки, объявления ящиков, идентификаторы папок, backupStamp и joinFolder.
 * api.js остаётся проводкой: публичных экспортов у блока нет, а помощники
 * модуль получает регистрацией setExchangeFoldersDeps при загрузке (тот же
 * приём, что setNodeDeps).
 */
import {
  invitationLetters, joinFolder, ownFolderAnswer, setExchangeFoldersDeps,
} from './api/exchange-folders.js';
/*
 * 0614: отключение и подготовка папки вынесены в lib/api/exchange-folder-lifecycle.js.
 * api.js остаётся проводкой: публичных экспортов у блока нет, а помощники api.js
 * модуль получает регистрацией setFolderLifecycleDeps при загрузке (тот же приём,
 * что setNodeDeps).
 */
import {
  declineFolder, folderWriteProblem, inheritFolderExchange, materializeFolderOrchestrator,
  normalizeFolderInput, setFolderLifecycleDeps,
} from './api/exchange-folder-lifecycle.js';
/*
 * 0615: сохранение папки обмена вынесено в lib/api/folder-save.js — создание,
 * замена, удаление, контракт, согласие, отключение, вступление и отказ. api.js
 * остаётся проводкой: публичный экспорт saveFolder — тот же объект функции, что
 * у модуля, а помощники api.js модуль получает регистрацией setFolderSaveDeps
 * при загрузке (тот же приём, что setNodeDeps).
 */
import { saveFolder, setFolderSaveDeps } from './api/folder-save.js';
export { saveFolder };
/*
 * 0607: создание рантайма вынесено в lib/api/graph-runtime.js — readRuntimeService,
 * reasonOf и createGraphRuntime. api.js остаётся проводкой: публичный экспорт
 * createGraphRuntime — тот же объект функции, что у модуля, а имя плагина и
 * адрес выпуска workflow передаются регистрацией setGraphRuntimeDeps.
 */
import {
  createGraphRuntime, PLUGIN_VERSION, readRuntimeService, reasonOf, setGraphRuntimeDeps,
} from './api/graph-runtime.js';
export { createGraphRuntime, PLUGIN_VERSION };
/*
 * 0616: движок и проверка отчётов вынесены в lib/api/engine.js — рут по запросу,
 * карта движка, readEngine и проверка review.json движковым CLI. api.js остаётся
 * проводкой: публичные экспорты selectRoot, readEngine, checkReviewArtifact и
 * DEFAULT_ENGINE_ROOTS — те же объекты функций и та же строка, что у модуля;
 * тел перенесённых функций в api.js не остаётся, а сравнение путей samePath
 * модуль получает регистрацией setEngineDeps при загрузке (тот же приём, что
 * setNodeDeps у api/nodes.js).
 */
import {
  checkReviewArtifact, DEFAULT_ENGINE_ROOTS, readEngine, selectRoot, setEngineDeps,
} from './api/engine.js';
export { checkReviewArtifact, DEFAULT_ENGINE_ROOTS, readEngine, selectRoot };

/*
 * 0617: чтение графа и поверхность обмена вынесены в lib/api/exchange-surface.js —
 * readGraphStructure, документ и структура воркспейса, причина обмена,
 * exchangeUnread, письма и closeExchangeRequest, registerGraphWeb. api.js
 * остаётся проводкой: публичные экспорты — те же объекты функций, тел
 * перенесённых функций здесь нет, а API_PREFIX и ROUTE_WATCHDOG_MS модуль
 * получает регистрацией setExchangeSurfaceDeps при загрузке (тот же приём,
 * что setNodeDeps у api/nodes.js).
 */
import {
  attachExchangeReasons, closeExchangeRequest, ensureWorkspaceStructure, exchangeUnread,
  letterPathKey, readGraphStructure, registerGraphWeb, setExchangeSurfaceDeps,
  workspaceStructureDocument,
} from './api/exchange-surface.js';
export {
  closeExchangeRequest, ensureWorkspaceStructure, exchangeUnread, registerGraphWeb,
  workspaceStructureDocument,
};

/**
 * What to do about a problem, in one sentence with an action.
 *
 * Every error and warning carries a remedy: a code alone tells a person what a
 * machine calls the problem, not what to change. The panel and the tool both
 * render this next to the message.
 */
export const REMEDIES = {
  'no-fragments': 'Положите в structure/ хотя бы один файл *.json — каждый файл считается фрагментом структуры.',
  'invalid-json': 'Откройте файл и исправьте JSON: кавычки, запятые, никаких комментариев.',
  'invalid-fragment': 'Сделайте содержимым файла JSON-объект { … }, а не массив или строку.',
  'unsupported-version': 'Поставьте "version": 1 или удалите поле version.',
  'invalid-models': 'Опишите модели объектом «алиас -> { provider, model }».',
  'invalid-model-alias': 'Дайте алиасу непустое имя, например "work".',
  'invalid-model': 'У модели должны быть непустые provider и model, например opencode и deepseek-v4.1-flash.',
  'invalid-nodes': 'Сделайте nodes массивом узлов: [ { "id": "…" } ].',
  'invalid-node': 'Опишите узел объектом с полем id.',
  'invalid-node-id': 'Используйте в id латиницу, цифры, точку, дефис или подчёркивание, без пробелов.',
  'duplicate-node': 'Оставьте один узел с таким id: объедините фрагменты или переименуйте.',
  'unknown-model': 'Укажите provider и model прямо в узле: provider — из каталога DSH, model — id модели.',
  'model-conflict': 'Сведите объявление алиаса к одному provider/model во всех фрагментах.',
  'unknown-edge-endpoint': 'Создайте узел с таким id или исправьте from/to у связи.',
  'self-loop': 'Уберите связь узла с самим собой.',
  'unknown-edge-kind': 'Поставьте kind: delegate, review или peer.',
  'delegate-cycle': 'Разорьте цикл: связи delegate должны идти в одну сторону, без возврата.',
  'same-family': 'Дайте одному из узлов модель другого семейства или уберите mustDifferFrom.',
  'empty-graph': 'Структура только создана: координатор уже есть неявно — добавьте в structure/*.json первых участников и связи.',
  'invalid-must-differ': 'Сделайте mustDifferFrom массивом id узлов.',
  'invalid-agent-preset': 'Укажите agentPreset непустой строкой — id пресета из DSH, например "standard".',
  'invalid-position': 'Задайте у узла x и y вместе, целыми числами ≥ 0 — это пиксели канвы, например x: 240, y: 40; или уберите обе координаты.',
  'invalid-schedule': 'Опишите расписание объектом { "at": "09:00", "timeZone": "Europe/Moscow" } или уберите schedule.',
  'invalid-schedule-at': 'Поставьте schedule.at строго в HH:MM, например "09:00"; часы 00–23, минуты 00–59.',
  'invalid-schedule-timezone': 'Укажите schedule.timeZone поясом из Intl, например "Europe/Moscow".',
  'invalid-edges': 'Сделайте edges массивом связей: [ { "from": "…", "to": "…" } ].',
  'invalid-edge': 'У связи должны быть непустые from и to — id существующих узлов.',
  'unknown-node': 'Исправьте id в mustDifferFrom: такого узла нет в структуре.',
  'read-problem': 'Проверьте, что файл существует, доступен на чтение и сохранён в UTF-8.',
  'no-model': 'Укажите nodes[].model — иначе агента по узлу запустить нельзя.',
  'no-role': 'Добавьте nodes[].role, чтобы было понятно, чем узел отличается от соседей.',
  'no-prompt': PROMPT_REMEDY,
  'isolated-node': 'Свяжите узел с другими: добавьте ребро delegate, review или peer.',
  'no-delegate-edges': 'Добавьте хотя бы одну связь delegate, если работа идёт сверху вниз; для равных достаточно peer.',
  'duplicate-edge': 'Удалите повторную связь: один вид связи между парой узлов достаточно объявить один раз.',
  'uncomparable-difference': 'Задайте модели обоим узлам из mustDifferFrom, иначе различие семейств не проверить.',
  'invalid-anchors': 'anchors узла — объект { consumes: [...], produces: [...] }; ссылка на якорь — непустой id строкой или { id, stage }.',
  /* Папки обмена — не узлы: рецепты живут в модели, панель повторяет их слово в слово. */
  ...FOLDER_REMEDIES,
};

/**
 * The starter structure `POST /api/init` writes on an explicit click.
 *
 * It is a valid three-node graph, not a placeholder: coordinator delegates to a
 * worker, the worker's result is reviewed by a judge on another model family.
 * The panel never edits or overwrites an existing structure; this file is only
 * created when the project has no fragments at all.
 */
export const STARTER_GRAPH = {
  version: 1,
  models: {
    work: { provider: 'opencode', model: 'deepseek-v4.1-flash' },
    critic: { provider: 'opencode', model: 'glm-5.3-flash', family: 'zhipu' },
  },
  nodes: [
    { id: 'coordinator', role: 'координатор', model: 'work', brief: 'ведёт план и раздаёт работу',
      prompt: COORDINATOR_SPEC },
    { id: 'worker', role: 'исполнитель', model: 'work', brief: 'делает основную работу',
      prompt: 'Роль: исполнитель — делает основную работу по заданию. Definition of Done: результат собран, тесты пройдены, в отчёте названы файлы, команды и отклонения.' },
    { id: 'judge', role: 'приёмщик', model: 'critic', brief: 'проверяет работу отдельной сессией', mustDifferFrom: ['worker'],
      prompt: 'Роль: приёмщик — проверяет работу отдельной сессией. Definition of Done: вердикт принято или отклонено, замечания подкреплены доказательствами, чужой код не правится.' },
  ],
  edges: [
    { from: 'coordinator', to: 'worker', kind: 'delegate' },
    { from: 'worker', to: 'judge', kind: 'review' },
  ],
};

/**
 * The peer starter: equal members, no coordinator and no direction. Every edge
 * is `peer`; the validator allows cycles there by design.
 */
export const PEER_STARTER_GRAPH = {
  version: 1,
  models: {
    work: { provider: 'opencode', model: 'deepseek-v4.1-flash' },
    critic: { provider: 'opencode', model: 'glm-5.3-flash', family: 'zhipu' },
  },
  nodes: [
    { id: 'analyst', role: 'аналитик', model: 'work', brief: 'разбирает требования и проверяет факты',
      prompt: 'Роль: аналитик — разбирает требования и проверяет факты. Definition of Done: требования сформулированы, факты подтверждены источниками, спорные места названы явно.' },
    { id: 'developer', role: 'разработчик', model: 'work', brief: 'делает основную работу',
      prompt: 'Роль: разработчик — делает основную работу по общему плану. Definition of Done: код собран, тесты пройдены, отчёт называет файлы, команды и отклонения.' },
    { id: 'designer', role: 'дизайнер', model: 'critic', brief: 'отвечает за интерфейс и подачу',
      prompt: 'Роль: дизайнер — отвечает за интерфейс и подачу. Definition of Done: макеты соответствуют брифу, исходники и превью приложены, отклонения названы.' },
  ],
  edges: [
    { from: 'analyst', to: 'developer', kind: 'peer' },
    { from: 'analyst', to: 'designer', kind: 'peer' },
    { from: 'developer', to: 'designer', kind: 'peer' },
  ],
};

/**
 * The mixed starter: both shapes in one graph. Delegation gives the hierarchy
 * (two leads under a coordinator), peers make the leads equal, and reviews send
 * both results to a judge on another model family.
 */
export const MIXED_STARTER_GRAPH = {
  version: 1,
  models: {
    work: { provider: 'opencode', model: 'deepseek-v4.1-flash' },
    critic: { provider: 'opencode', model: 'glm-5.3-flash', family: 'zhipu' },
  },
  nodes: [
    { id: 'coordinator', role: 'координатор', model: 'work', brief: 'ведёт план и раздаёт работу',
      prompt: COORDINATOR_SPEC },
    { id: 'lead-code', role: 'lead', model: 'work', brief: 'координирует программистов',
      prompt: 'Роль: ведущий программист — координирует программистов и держит план кода. Definition of Done: задачи распределены, код собран и проверен, итог передан приёмщику.' },
    { id: 'lead-design', role: 'lead', model: 'work', brief: 'координирует дизайнеров',
      prompt: 'Роль: ведущий дизайнер — координирует дизайнеров и держит подачу. Definition of Done: макеты готовы, исходники приложены, итог передан приёмщику.' },
    { id: 'judge', role: 'приёмщик', model: 'critic', brief: 'проверяет работу отдельной сессией', mustDifferFrom: ['lead-code', 'lead-design'],
      prompt: 'Роль: приёмщик — проверяет работу отдельной сессией. Definition of Done: вердикт принято или отклонено, замечания подкреплены доказательствами, чужой код не правится.' },
  ],
  edges: [
    { from: 'coordinator', to: 'lead-code', kind: 'delegate' },
    { from: 'coordinator', to: 'lead-design', kind: 'delegate' },
    { from: 'lead-code', to: 'lead-design', kind: 'peer' },
    { from: 'lead-code', to: 'judge', kind: 'review' },
    { from: 'lead-design', to: 'judge', kind: 'review' },
  ],
};

/**
 * The team starter: a hierarchy with no evaluator. Delegation only, no review
 * edge, so the graph shows who hands work down without a judge.
 */
export const TEAM_STARTER_GRAPH = {
  version: 1,
  models: {
    work: { provider: 'opencode', model: 'deepseek-v4.1-flash' },
  },
  nodes: [
    { id: 'coordinator', role: 'координатор', model: 'work', brief: 'ведёт план и раздаёт работу',
      prompt: COORDINATOR_SPEC },
    { id: 'lead-code', role: 'lead', model: 'work', brief: 'координирует программистов',
      prompt: 'Роль: ведущий программист — координирует программистов и держит план кода. Definition of Done: задачи распределены, код собран и проверен, итог передан приёмщику.' },
    { id: 'dev-code', role: 'developer', model: 'work', brief: 'делает работу по коду',
      prompt: 'Роль: разработчик — делает работу по коду в своей ветке. Definition of Done: код собран, тесты пройдены, отчёт называет файлы и команды.' },
    { id: 'lead-design', role: 'lead', model: 'work', brief: 'координирует дизайнеров',
      prompt: 'Роль: ведущий дизайнер — координирует дизайнеров и держит подачу. Definition of Done: макеты готовы, исходники приложены, итог передан приёмщику.' },
    { id: 'designer', role: 'designer', model: 'work', brief: 'делает дизайн',
      prompt: 'Роль: дизайнер — отвечает за интерфейс и подачу. Definition of Done: макеты соответствуют брифу, исходники и превью приложены, отклонения названы.' },
  ],
  edges: [
    { from: 'coordinator', to: 'lead-code', kind: 'delegate' },
    { from: 'coordinator', to: 'lead-design', kind: 'delegate' },
    { from: 'lead-code', to: 'dev-code', kind: 'delegate' },
    { from: 'lead-design', to: 'designer', kind: 'delegate' },
  ],
};

/** The templates `POST /api/init` can write, keyed by the request's template. */
export const STARTER_TEMPLATES = {
  hierarchy: STARTER_GRAPH,
  peer: PEER_STARTER_GRAPH,
  mixed: MIXED_STARTER_GRAPH,
  team: TEAM_STARTER_GRAPH,
};

/**
 * Create the starter structure in a project that has none.
 *
 * @returns { ok: true, created } or { ok: false, status, error, fix }.
 *   Nothing is overwritten: an existing fragment, or a file racing us to the
 *   same name, is refused with 409.
 */
export function createStarterStructure(runtime, root, template = 'hierarchy') {
  const graph = STARTER_TEMPLATES[template];
  if (!graph) {
    return {
      ok: false,
      status: 400,
      error: 'неизвестный шаблон структуры: ' + template,
      fix: 'Доступны hierarchy (иерархическая), peer (одноранговая), mixed (смешанная) и team (без оценщика).',
    };
  }
  /*
   * The starter goes where the structure of this project lives: the repository
   * for a legacy project, the external store for a fresh one. In store mode the
   * repository must stay untouched — that is the whole point of the change.
   */
  const target = resolveStructure(root, runtime.structureDir);
  const legacy = target.mode === 'repo';
  const logical = runtime.structureDir + '/graph.json';
  const place = legacy ? runtime.structureDir + '/' : target.dir;
  let read;
  try {
    read = readStructure(root, runtime.structureDir);
  } catch (error) {
    return {
      ok: false,
      status: 500,
      error: 'не удалось прочитать папку структуры: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на папку проекта и нажмите «Создать структуру» ещё раз.',
    };
  }
  if (read.count > 0) {
    return {
      ok: false,
      status: 409,
      error: 'в проекте уже есть структура (' + read.count + ' файлов)',
      fix: 'Панель не перезаписывает существующую структуру: откройте её или удалите файлы вручную, если хотите начать заново.',
    };
  }
  const dir = target.dir;
  const file = target.graphFile;
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (error) {
    return {
      ok: false,
      status: 500,
      error: 'не удалось создать папку ' + place + ': ' + (error && error.message ? error.message : 'ошибка'),
      fix: legacy
        ? 'Проверьте, что путь не занят файлом и у процесса есть право записи в корень проекта.'
        : 'Проверьте, что каталог хранилища доступен для записи и не занят файлом.',
    };
  }
  try {
    fs.writeFileSync(file, JSON.stringify(graph, null, 2) + '\n', { encoding: 'utf8', flag: 'wx' });
  } catch (error) {
    if (error && error.code === 'EEXIST') {
      return {
        ok: false,
        status: 409,
        error: 'файл ' + (legacy ? logical : file) + ' уже существует',
        fix: 'Панель не перезаписывает файлы: откройте структуру или удалите файл вручную.',
      };
    }
    return {
      ok: false,
      status: 500,
      error: 'не удалось записать ' + (legacy ? logical : file) + ': ' + (error && error.message ? error.message : 'ошибка'),
      fix: legacy
        ? 'Проверьте права на запись в корень проекта и повторите.'
        : 'Проверьте права на каталог хранилища и повторите.',
    };
  }
  /* `created` names the real file: the panel opens it and the checks look there. */
  return { ok: true, created: legacy ? logical : file, template, mode: target.mode };
}

/**
 * Add or remove one edge in the structure file that owns it.
 *
 * The panel writes only edges: nodes, roles, models and fragments stay hand-made.
 * An edge inside one fragment goes to that fragment; an edge between fragments
 * goes to `<structureDir>/links.json`. Every write is validated by re-reading
 * the whole structure and rolled back if it introduces an error (a delegate
 * cycle, a duplicate, a broken reference).
 */
export function editLink(runtime, root, query) {
  const action = String(query.action || '');
  const from = String(query.from || '').trim();
  const to = String(query.to || '').trim();
  const kind = String(query.kind || '').trim();
  if (action !== 'add' && action !== 'remove') {
    return { status: 400, error: 'действие связи должно быть add или remove', fix: 'Передайте action=add или action=remove.' };
  }
  if (!from || !to) {
    return { status: 400, error: 'нужны from и to — id узлов', fix: 'Выберите узел-источник и узел-цель.' };
  }
  if (from === to) {
    return { status: 400, error: 'узел не может быть связан сам с собой', fix: 'Выберите другой узел.' };
  }
  if (action === 'add' && !EDGE_KINDS.includes(kind)) {
    return { status: 400, error: 'неизвестный вид связи: ' + kind, fix: 'Доступны delegate, review и peer.' };
  }
  const before = readGraph(runtime, root);
  if (before.errors.length > 0) {
    const first = before.errors[0];
    return {
      status: 409,
      error: 'структура уже недействительна: ' + first.message,
      fix: first.fix || 'Сначала исправьте ошибки структуры.',
    };
  }
  const nodes = new Map(before.graph.nodes.map((node) => [node.id, node]));
  const fromNode = nodes.get(from);
  const toNode = nodes.get(to);
  if (!fromNode || !toNode) {
    return {
      status: 404,
      error: 'узла «' + (!fromNode ? from : to) + '» нет в структуре',
      fix: 'Выберите узлы из списка — панель не создаёт узлы.',
    };
  }
  const edge = { from, to, kind };
  let relative;
  let original = null;
  if (action === 'add') {
    if (before.graph.edges.some((item) => item.from === from && item.to === to && item.kind === kind)) {
      return { status: 409, error: 'такая связь уже объявлена', fix: 'Выберите другой вид связи или другой узел.' };
    }
    relative = fromNode.file === toNode.file ? fromNode.file : runtime.structureDir + '/links.json';
  } else {
    const existing = before.graph.edges.find((item) => item.from === from && item.to === to && item.kind === kind);
    if (!existing) {
      return { status: 404, error: 'такой связи нет в структуре', fix: 'Обновите панель: возможно, связь уже удалена.' };
    }
    relative = existing.file;
  }
  const absolute = resolveStructureFile(root, runtime, relative);
  if (!absolute) {
    return { status: 400, error: 'файл связи вне папки структуры: ' + relative, fix: 'Проверьте structure/*.json.' };
  }
  try {
    original = fs.existsSync(absolute) ? fs.readFileSync(absolute, 'utf8') : null;
    const document = original === null ? { version: 1, edges: [] } : JSON.parse(original);
    if (!document || typeof document !== 'object' || Array.isArray(document)) {
      return { status: 409, error: 'файл ' + relative + ' — не JSON-объект', fix: 'Исправьте файл вручную.' };
    }
    const edges = Array.isArray(document.edges) ? document.edges : [];
    if (action === 'add') {
      document.edges = edges.concat([edge]);
    } else {
      document.edges = edges.filter((item) => !(item && item.from === from && item.to === to && item.kind === kind));
      if (document.edges.length === edges.length) {
        return { status: 404, error: 'связь не найдена в файле ' + relative, fix: 'Обновите панель.' };
      }
    }
    fs.writeFileSync(absolute, JSON.stringify(document, null, 2) + '\n', 'utf8');
  } catch (error) {
    if (original !== null) {
      try { fs.writeFileSync(absolute, original, 'utf8'); } catch { /* the message below is enough */ }
    }
    return { status: 500, error: 'не удалось записать связь: ' + (error && error.message ? error.message : 'ошибка'), fix: 'Проверьте права на файл структуры.' };
  }
  const after = readGraph(runtime, root);
  if (after.errors.length > 0) {
    try { if (original === null) fs.rmSync(absolute, { force: true }); else fs.writeFileSync(absolute, original, 'utf8'); } catch { /* ignore rollback failure */ }
    const first = after.errors[0];
    return {
      status: 409,
      error: first.message,
      fix: first.fix || 'Такая связь нарушает правила структуры; изменение отменено.',
    };
  }
  return { status: 200, ok: true, file: relative, action };
}

/**
 * Save the canvas layout: x/y of nodes, or a reset that removes them.
 *
 * Positions live next to their node declaration, in the same fragment that
 * declares it, so a structure split over several files stays one graph. A node
 * of structure/graph.json therefore gets x/y in structure/graph.json; a node of
 * structure/teams/code.json gets them there — a coordinate written into another
 * file would not belong to any node.
 *
 * Validation is the whole point of the route: coordinates are integers ≥ 0, node
 * ids must exist, and the request's root must be one the panel may write. Every
 * file is written through a temp file and renamed, so a crash never leaves half
 * a JSON document on disk.
 *
 * @returns { status, ... }: 200 with the files touched, or 400/404/500 with an
 *   error and the one action that fixes it.
 */
export function saveLayout(runtime, root, body) {
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : null;
  if (!input) {
    return {
      status: 400,
      error: 'тело раскладки должно быть JSON-объектом',
      fix: 'Передайте { root, positions: { nodeId: { x, y } } } — или { root, reset: true } для сброса.',
    };
  }
  if (input.reset !== undefined && typeof input.reset !== 'boolean') {
    return { status: 400, error: 'reset должен быть true или false', fix: 'Передайте { root, reset: true } без positions.' };
  }
  const reset = input.reset === true;
  const hasPositions = input.positions !== undefined && input.positions !== null;
  if (reset && hasPositions) {
    return {
      status: 400,
      error: 'нельзя одновременно сохранить позиции и сбросить раскладку',
      fix: 'Передайте либо { root, positions: { … } }, либо { root, reset: true }.',
    };
  }
  if (!reset && !hasPositions) {
    return {
      status: 400,
      error: 'нечего сохранять: в теле нет positions',
      fix: 'Передайте { root, positions: { nodeId: { x, y } } } с целыми x и y ≥ 0.',
    };
  }

  const payload = readGraph(runtime, root);
  if (!payload.exists) {
    return {
      status: 404,
      error: 'в проекте нет папки ' + runtime.structureDir + '/',
      fix: 'Создайте структуру, иначе сохранять раскладку некуда.',
    };
  }
  const nodeFiles = new Map(payload.graph.nodes.map((node) => [node.id, node.file]));

  const wanted = new Map();
  if (!reset) {
    if (typeof input.positions !== 'object' || Array.isArray(input.positions)) {
      return { status: 400, error: 'positions должен быть объектом «id -> {x, y}»', fix: 'Передайте { root, positions: { nodeId: { x, y } } }.' };
    }
    const entries = Object.entries(input.positions);
    if (entries.length === 0) {
      return { status: 400, error: 'в positions нет ни одного узла', fix: 'Передайте хотя бы одну позицию: { root, positions: { nodeId: { x, y } } }.' };
    }
    for (const [rawId, value] of entries) {
      const id = String(rawId || '').trim();
      if (!id) return { status: 400, error: 'пустой id узла в positions', fix: 'Укажите id узла, объявленного в структуре.' };
      if (!nodeFiles.has(id)) {
        return {
          status: 404,
          error: 'узла «' + id + '» нет в структуре',
          fix: 'Панель сохраняет раскладку только существующих узлов: обновите панель после правки структуры.',
        };
      }
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return { status: 400, error: 'позиция узла «' + id + '» должна быть объектом {x, y}', fix: 'Передайте { x: 240, y: 40 }.' };
      }
      if (!Number.isInteger(value.x) || !Number.isInteger(value.y) || value.x < 0 || value.y < 0) {
        return {
          status: 400,
          error: 'x и y узла «' + id + '» — целые числа ≥ 0',
          fix: 'Пиксели канвы: x: 8, y: 8 — допустимо, 0.5 и -8 — нет.',
        };
      }
      wanted.set(id, { x: value.x, y: value.y });
    }
  }

  const plans = [];
  const originals = new Map();
  try {
    if (reset) {
      const read = readStructure(root, runtime.structureDir);
      for (const file of read.files) {
        const absolute = resolveStructureFile(root, runtime, file.name);
        if (!absolute) continue;
        let document;
        try { document = JSON.parse(file.text); } catch { continue; }
        if (!document || typeof document !== 'object' || Array.isArray(document) || !Array.isArray(document.nodes)) continue;
        let touched = 0;
        for (const node of document.nodes) {
          if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
          if (Object.hasOwn(node, 'x') || Object.hasOwn(node, 'y')) {
            delete node.x;
            delete node.y;
            touched += 1;
          }
        }
        if (touched > 0) {
          originals.set(absolute, file.text);
          plans.push({ absolute, relative: file.name, text: JSON.stringify(document, null, 2) + '\n', touched });
        }
      }
    } else {
      const byFile = new Map();
      for (const [id, value] of wanted) {
        const relative = nodeFiles.get(id);
        if (!byFile.has(relative)) byFile.set(relative, new Map());
        byFile.get(relative).set(id, value);
      }
      for (const [relative, entries] of byFile) {
        const absolute = resolveStructureFile(root, runtime, relative);
        if (!absolute) {
          return { status: 400, error: 'файл узла вне папки структуры: ' + relative, fix: 'Проверьте structure/*.json.' };
        }
        const original = fs.readFileSync(absolute, 'utf8');
        let document;
        try { document = JSON.parse(original); } catch (error) {
          return {
            status: 409,
            error: 'файл ' + relative + ' не разбирается как JSON: ' + (error && error.message ? error.message : 'ошибка'),
            fix: 'Исправьте файл вручную — панель не пишет раскладку в битый файл.',
          };
        }
        if (!document || typeof document !== 'object' || Array.isArray(document) || !Array.isArray(document.nodes)) {
          return { status: 409, error: 'в файле ' + relative + ' нет массива nodes', fix: 'Исправьте файл вручную.' };
        }
        let touched = 0;
        for (const node of document.nodes) {
          if (!node || typeof node !== 'object' || Array.isArray(node)) continue;
          const position = entries.get(node.id);
          if (!position) continue;
          node.x = position.x;
          node.y = position.y;
          touched += 1;
        }
        if (touched !== entries.size) {
          return {
            status: 409,
            error: 'узел изменился во время сохранения: в ' + relative + ' нашлись не все',
            fix: 'Обновите панель и повторите: файл структуры правился параллельно.',
          };
        }
        originals.set(absolute, original);
        plans.push({ absolute, relative, text: JSON.stringify(document, null, 2) + '\n', touched });
      }
    }
  } catch (error) {
    return {
      status: 500,
      error: 'не удалось прочитать структуру для записи раскладки: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на папку structure/ и повторите.',
    };
  }

  const written = [];
  try {
    for (const plan of plans) {
      writeFileAtomic(plan.absolute, plan.text);
      written.push(plan);
    }
  } catch (error) {
    for (const plan of written) {
      try { fs.writeFileSync(plan.absolute, originals.get(plan.absolute), 'utf8'); } catch { /* best effort */ }
    }
    return {
      status: 500,
      error: 'не удалось записать раскладку: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на файлы structure/*.json и повторите.',
    };
  }

  return {
    status: 200,
    ok: true,
    root,
    reset,
    files: plans.map((plan) => plan.relative),
    positions: reset ? 0 : wanted.size,
    cleared: reset ? plans.reduce((sum, plan) => sum + plan.touched, 0) : 0,
  };
}

/*
 * 0586: единственный readGraph живёт в api-shared.js, api.js отдаёт ему свою
 * проводку — маршруты моделей. Регистрация идёт при загрузке модуля, до
 * первого вызова readGraph внешними потребителями.
 *
 * 0602: домен моделей получает помощники api.js (служба рантайма, текст
 * причины, местная отметка) регистрацией — тот же приём, что apiDeps у
 * api-release: модуль не импортирует api.js, цикла импортов нет.
 *
 * 0603: домен узлов получает помощники api.js тем же приёмом — чтение графа,
 * разрешение файла структуры, атомарную запись и признак объявленного
 * координатора. Регистрация идёт при загрузке, до первого вызова addNode /
 * updateNode / removeNode.
 *
 * 0604: домен документа структуры получает рецепт проблемы, службу рантайма и
 * чтение графа тем же приёмом. Регистрация идёт при загрузке, до первого
 * вызова checkDraft / buildStructure.
 */
setModelRouteDeps({ localStamp, readRuntimeService, reasonOf });
setGraphReader((runtime, root) => attachModelRoutes(readGraphStructure(runtime, root), runtime));
setNodeDeps({ hasDeclaredCoordinator, readGraph, resolveStructureFile, writeFileAtomic });
setStructureDocDeps({ readGraph, readRuntimeService, withRemedy });
/* 0605: домен рута получает помощники api.js тем же приёмом — службу рантайма и таблицу рецептов. */
setRuntimeDomainDeps({ readRuntimeService, remedies: REMEDIES });
/* 0606: сохранения получают чтение графа, файл структуры и атомарную запись тем же приёмом. */
setSavesDeps({ readGraph, resolveStructureFile, writeFileAtomic });
/* 0612: опознание участников обмена получает оставшиеся помощники api.js тем же приёмом. */
setExchangeIdentityDeps({
  commonParent, declaredExchangeWorkspaces, folderParticipantLabels, messageFiles, nextLetterNumber,
  normalizeSession, participantLabel, readGraph, resolveBox, resolveStructure, resolveStructureFile,
  samePath, workspaceRegistry, writeFileAtomic,
});
/* 0613: вступление в папку получает оставшиеся помощники api.js тем же приёмом. */
setExchangeFoldersDeps({
  commonParent, declaredExchangeWorkspaces, folderParticipantLabels, inheritFolderExchange, messageFiles,
  participantLabel, readGraph, resolveStructureFile, samePath, writeFileAtomic,
});
/* 0614: отключение и подготовка папки получают помощники api.js тем же приёмом. */
setFolderLifecycleDeps({
  buildGraph, folderParticipantLabels, isCoordinatorNode, participantLabel, readStructure, withRemedy,
});
/* 0615: сохранение папки получает оставшиеся помощники api.js тем же приёмом. */
setFolderSaveDeps({
  folderParticipantLabels, folderParticipantSetEqual, readGraph, resolveStructure, resolveStructureFile,
  writeFileAtomic,
});
/*
 * 0616: движок и проверка отчётов получают сравнение путей тем же приёмом.
 * Регистрация идёт при загрузке, до первого вызова selectRoot / readEngine /
 * checkReviewArtifact: без неё модуль отказывает понятной ошибкой.
 */
setEngineDeps({ samePath });

export const API_PREFIX = '/project-graph';
/**
 * How often the claimed prefix route is re-checked, in milliseconds. The value
 * stays here (public api.js export) and reaches api/exchange-surface.js through
 * setExchangeSurfaceDeps — 0617.
 */
export const ROUTE_WATCHDOG_MS = 2000;
/** Released bundle of the workflow console; used when the profile sets no spec. */
export const DEFAULT_WORKFLOW_INSTALL_SPEC =
  'https://github.com/AleksandrGoriachev/subagent-workflow/releases/latest/download/dsh-workflow-console.tgz';

export const PLUGIN_NAME = 'dsh-project-graph';

/*
 * 0617: чтение графа и поверхность обмена вынесены в api/exchange-surface.js.
 * Регистрация идёт при загрузке, до первого вызова функций модуля: без неё
 * registerGraphWeb отказывает понятной ошибкой.
 */
setExchangeSurfaceDeps({ API_PREFIX, ROUTE_WATCHDOG_MS });

/*
 * 0590: помощники для lib/api-release.js — одна реализация на репозиторий.
 * readEngine объявлен function declaration и поднимается к этому месту,
 * readRuntimeService и reasonOf пришли из api/graph-runtime.js (0607), а
 * PLUGIN_NAME и PLUGIN_VERSION уже вычислены.
 */
setApiDeps({ PLUGIN_NAME, PLUGIN_VERSION, readEngine, readRuntimeService, reasonOf });
/* 0607: домен рантайма получает имя плагина и адрес выпуска тем же приёмом. */
setGraphRuntimeDeps({ PLUGIN_NAME, DEFAULT_WORKFLOW_INSTALL_SPEC });

/*
 * 0611: обработчик HTTP и помощники ответа вынесены в lib/api/router.js,
 * панельные GET-чтения — в lib/api/router-panel.js. api.js остаётся
 * проводкой: здесь только регистрация того, что осталось в нём самом —
 * выбор корня, стартовая структура, раскладка, папка, связь и панельные
 * помощники; чтение графа и письма-ящики пришли из api/exchange-surface.js
 * (0617). Регистрация идёт при загрузке, до первого вызова createWebHandler.
 */
setRouterDeps({
  API_PREFIX,
  selectRoot, createStarterStructure, editLink, saveLayout, saveFolder,
  ensureWorkspaceStructure, attachExchangeReasons,
  exchangeMemberRows, exchangeSelfRow, exchangeUnresolvedWarnings, letterPathKey,
  exchangeUnread, closeExchangeRequest,
});
