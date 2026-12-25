/**
 * MVP-1: spawning one agent per structure node.
 *
 * The panel only edits structure files; this module is the only place where the
 * plugin acts. A model calls `project_graph_spawn`, and the node it names
 * decides the route: `nodes[].model` -> `models[alias]` -> provider/model.
 * The model never chooses a model itself, so the declaration reviewed in git is
 * the whole authority.
 *
 * Nothing here talks to DSH directly: the tool is a plain definition over
 * `ctx.tools.register`, and the subagent service is injected. That keeps the
 * resolver and the refusals testable without a harness.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { readGraph } from './api.js';
/* 0186: якоря — утверждение (sha256/covers) и привязка к узлам структуры. */
import { anchorsDeclared, consumesOf, structureAnchorBindings, validateApproval, validateBinding } from './anchors.js';
/* 0305: документ якорей читается тем же читателем, что панель, — спека узла не собирается по-своему. */
import { readAnchorsDoc } from './anchors-editor.js';
/* 0484: граница защищённого воркспейса — предупредить внешний репозиторий. */
import { enforcementScope } from './enforcement-scope.js';
/* 0186: anchors объявлены во фрагментах структуры, а собранный граф их не хранит. */
import { readStructure } from './load.js';
/* 0138: фактический cwd сессии — тот же источник факта, что у обмена (кэш сессий хоста). */
import { readSessionCwd } from './exchange-watch.js';
import { listRuns, newRunId, noteRun } from './runs.js';
/* 0197: гейт активации по незакрытому результату на report-ребре. */
import { validateActivation } from './edge-obligations.js';
/* 0762: привязка созданной служебной сессии к Workspace её корня. */
import { attachCreatedSession } from './service-session.js';
/* 0202: неизменяемые пресеты узлов — гейт до активации, а не совет в промпте. */
import { presetGate } from './presets.js';
/* 0472: базовая спека класса — неизменяемая форма вида узла из lib/node-spec.js. */
import { nodeBaseSpec, nodeKindOf } from './node-spec.js';
/* 0206: роль задаёт политику — default all-auto у проверяющего узла без consumes. */
import { defaultConsumes } from './role-policy.js';
/* 0391: ворота запуска — по классу на файл; модуль спавна собирает цепочку. */
import { Gate } from './spawn/Gate.js';
import { GateChain } from './spawn/GateChain.js';
import { TaskContractGate } from './spawn/TaskContractGate.js';
import { ReviewGate } from './spawn/ReviewGate.js';
import { AuditGate } from './spawn/AuditGate.js';
import { PreflightGate } from './spawn/PreflightGate.js';
import { RunWatcher, resultText } from './spawn/RunWatcher.js';
import { createWaitTool } from './spawn/ChildWait.js';
/* 0392: факты задания — класс на файл; помощники путей импортируются оттуда же. */
import { TaskFacts, samePath, sameRealPath } from './spawn/TaskFacts.js';
/* 0393: маршрут узла — класс на файл; спавн держит прежний экспорт resolveNodePlan. */
import { RouteResolver } from './spawn/RouteResolver.js';
/* 0394: очередь запусков и конкурентность — класс на файл; спавн держит прежние
 * экспорты queueFilePath и прежнюю сигнатуру checkNodeConcurrency. */
import { RunQueue, nextSince, runsStoreProblem } from './spawn/RunQueue.js';
export { queueFilePath } from './spawn/RunQueue.js';

export const SPAWN_TOOL_NAME = 'project_graph_spawn';
export const DEFAULT_PROVIDER = 'spawn';

/**
 * 0745: опции ctx.agents.create — явный sessionId и cwd в meta.
 * 0749: agentPreset в meta — пресет родителя, иначе служебная сессия получает
 * дефолтный ограниченный набор инструментов, а не пресет вызывающего.
 * 0764: origin:'side' для служебной сессии (в DSH 0.3.0 скрывает её из UI);
 * без третьего аргумента meta прежняя.
 *
 * DSH 0.2.2-rc.5 требует sessionId и читает cwd из meta.cwd; без явного id
 * хост минтит авто-имя session-<counter>, которое уже сталкивалось с живыми
 * сессиями. cwd/agentPreset без значения не выдумываются: нет обоих — meta
 * не передаётся.
 */
export function createAgentOptions(cwd, agentPreset, origin) {
  const preset = text(agentPreset);
  const meta = {
    ...(cwd ? { cwd } : {}),
    ...(preset ? { agentPreset: preset } : {}),
    ...(text(origin) === 'side' ? { origin: 'side' } : {}),
  };
  return { sessionId: 'session-' + randomUUID(), ...(Object.keys(meta).length > 0 ? { meta } : {}) };
}

/**
 * 0749: пресет родителя для служебной сессии.
 *
 * Источники по порядку: заголовок сессии parent.session.header.agentPreset,
 * собственное поле parent.agentPreset, затем служба agentPresets:
 * parent.ctx.get('agentPresets').composedPreset(parent.ctx). Ошибки и
 * отсутствие — пустая строка: пресет необязателен, plain-моки без полей
 * не ломаются.
 */
export function agentPresetOf(parent) {
  try {
    const headerPreset = parent && parent.session && parent.session.header
      ? text(parent.session.header.agentPreset) : '';
    if (headerPreset) return headerPreset;
    const direct = text(parent && parent.agentPreset);
    if (direct) return direct;
    const ctx = parent && parent.ctx;
    const service = ctx && typeof ctx.get === 'function' ? ctx.get('agentPresets') : null;
    if (service && typeof service.composedPreset === 'function') {
      return text(service.composedPreset(ctx));
    }
  } catch {
    /* пресет — необязательный факт: сбой источника даёт пустую строку */
  }
  return '';
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/* 0392: samePath/sameRealPath — чистые помощники фактов задания; живут в
 * lib/spawn/TaskFacts.js и импортируются сюда. Сравнение путей (0138) прежнее. */

/*
 * 0392: факты задания (0179) переехали в класс lib/spawn/TaskFacts.js: приёмка,
 * отчёт, пути и поля записи прогона. Модуль спавна только передаёт классу
 * корень проекта и вызывает методы; экспорт taskRecordFacts сохранён ради
 * характеризации — имя, сигнатура и форма результата прежние.
 */

/** Факты задания для корня root: класс с состоянием (runtime, root). */
function taskFactsOf(runtime, root) {
  return new TaskFacts(runtime, { root });
}

/* 0393: маршрут узла — класс lib/spawn/RouteResolver.js. Модуль спавна создаёт
 * резолвер с runtime и зовёт его методы; каталог резолвер читает сам, лениво. */
function routeResolverOf(runtime) {
  return new RouteResolver(runtime);
}

/**
 * Факты задания для записи запуска (инвариант 1 задания 0179).
 *
 * Прежняя сигнатура модуля спавна: (root, taskRel, options). Реализация —
 * TaskFacts.taskRecordFacts; форма результата не меняется.
 *
 * @param root - корень проекта.
 * @param taskRel - контракт задания: путь к task.md, каталог задания или id.
 * @param options - { acceptor: true } у узла-приёмщика этого задания.
 * @returns {{ task: string, object: string, report: string, verdict?: 'ok'|'issues' }}
 */
export function taskRecordFacts(root, taskRel, options = {}) {
  return taskFactsOf(null, root).taskRecordFacts(taskRel, options);
}

/**
 * Где ребёнок работает на самом деле (0138).
 *
 * Проба — внешний факт, а не наш запрос: хост кладёт рабочий каталог сессии в
 * свой кэш, и только он говорит, куда сессия легла. Живой случай ws-school-app
 * --05: project_graph_spawn({ root }) вернул childId, а сессия легла в
 * воркспейс родителя.
 *
 * Отсутствие значения, пустая строка или исключение пробы — это «неизвестно», а
 * не «чужой воркспейс»: отказ по догадке запрещён (решение D1 задания). Проба
 * спрашивается один раз: повторять её — дело того, кто передал probeCwd, если
 * его источник пишется с задержкой.
 *
 * @returns {Promise<{ known: boolean, cwd?: string }>}
 */
async function probeChildCwd(probe, childId) {
  if (typeof probe !== 'function') return { known: false };
  const id = childId === undefined || childId === null ? '' : String(childId).trim();
  if (!id) return { known: false };
  let value;
  try {
    value = await probe(id);
  } catch {
    return { known: false };
  }
  const cwd = typeof value === 'string' ? value.trim() : '';
  return cwd ? { known: true, cwd } : { known: false };
}

/**
 * Поля записи прогона о каталоге (0138): что попросили и где ребёнок на самом
 * деле. cwdMismatch вычисляется, а не предполагается; при неизвестном cwd его
 * нет — «не знаем» не равно «совпало».
 */
function cwdFacts(root, childCwd) {
  const asked = path.resolve(String(root));
  if (!childCwd || !childCwd.known) return { cwd: asked, cwdSource: 'unknown' };
  return {
    cwd: asked,
    agentCwd: childCwd.cwd,
    cwdSource: 'session',
    cwdMismatch: !sameRealPath(childCwd.cwd, asked),
  };
}

/**
 * Факт о служебной сессии, созданной нами в корне узла (0142).
 *
 * Здесь cwd не наблюдение, а наше решение: сессия создана с явным cwd, и ребёнок
 * наследует её воркспейс. cwdSource:'created' называет источник факта (создание
 * сессии), sessionSource:'created' отличает такой запуск от обычного, где
 * родителем осталась сессия вызывающего.
 */
function createdSessionFacts(root, serviceSessionId) {
  const id = typeof serviceSessionId === 'string' ? serviceSessionId.trim() : '';
  return {
    cwd: path.resolve(String(root)),
    cwdSource: 'created',
    sessionSource: 'created',
    /* 0762: id служебной сессии, чтобы live.js не выбирал её координатором. */
    ...(id ? { serviceSessionId: id } : {}),
  };
}

/**
 * Ответ службы создания сессий бывает разной формы (0151).
 *
 * Хост возвращает запись сессии, а не агента: в живом случае ws-school-app id
 * лежал не в поле id, и запуск падал «agent id "undefined" does not match
 * session id "session-1"». Какое поле заполнил хост, плагин не выбирает, поэтому
 * id берётся из любого штатного: id → sessionId → session.id → agentId.
 * cwd — из ответа, иначе из запроса: cwd мы попросили явно (0142), это наше
 * решение, а не догадка о чужой сессии.
 *
 * Пустой ответ — не «успех с дырой»: id не выдумывается, и отказ называет
 * причину. Ответ без собственного id получает нормализованный id, остальные
 * поля (sessionId, dispose, …) остаются такими, какими их вернул хост.
 *
 * 0745: DSH 0.2.2-rc.5 возвращает AgentHandle { agent, dispose }, а id живёт в
 * agent.id. Для handle субъект — живой value.agent (его и ждёт хост в parent),
 * id/cwd ищутся в нём и в прежних полях ответа; plain-формы и замороженный
 * ответ обрабатываются по-прежнему.
 */
function normalizeCreatedSession(value, requestedCwd) {
  if (!isPlainObject(value)) return { id: '', cwd: '', agent: value };
  const live = isPlainObject(value.agent) ? value.agent : null;
  const subject = live || value;
  const session = isPlainObject(subject.session) ? subject.session : null;
  const outerSession = isPlainObject(value.session) ? value.session : null;
  const id = text(subject.id) || text(subject.sessionId)
    || (session ? text(session.id) : '') || (outerSession ? text(outerSession.id) : '')
    || text(subject.agentId) || text(value.id) || text(value.sessionId) || text(value.agentId);
  const cwd = text(value.cwd) || (live ? text(live.cwd) : '')
    || (session ? text(session.cwd) : '') || (outerSession ? text(outerSession.cwd) : '')
    || text(requestedCwd);
  if (live) return { id, cwd, agent: id ? withAgentId(live, id) : live };
  let agent = value;
  if (id && text(value.id) !== id) {
    try {
      Object.defineProperty(value, 'id', { value: id, enumerable: true, configurable: true, writable: true });
    } catch {
      /* замороженный ответ хоста: родителю отдаём копию с id */
      agent = { ...value, id };
    }
  }
  return { id, cwd, agent };
}

/** A refusal with a stable code: the model sees the code, tests assert it. */
/**
 * Глубина по умолчанию: структуре «координатор → воркер» нужна 2, а если сама
 * сессия-владелец запущена доставкой/панелью — воркер уже на глубине 2. Хозяйский
 * потолок по умолчанию в другом DSH был 1 и отклонял такой запуск
 * («subagent depth 2 exceeds maxDepth 1»). Профиль может переопределить.
 */
export const DEFAULT_MAX_DEPTH = 3;

export function spawnError(code, message) {
  const error = new Error(SPAWN_TOOL_NAME + ': ' + code + ': ' + message);
  error.code = code;
  return error;
}

/**
 * 0287: живой родитель для активации.
 *
 * Хост требует ровно тот объект, что лежит в реестре: `agents.get(parent.id) === parent`
 * (dsh-subagent, startActivation). Под PTC `exec.agent` может прийти описанием сессии
 * без `id` — тогда родитель берётся из службы `agents` (сначала по id, затем первый
 * живой). Нет ни одного — понятный отказ `no-parent` до активации, а не TypeError в хосте.
 */
export function agentSessionId(value) {
  const session = value && value.session;
  const bare = typeof session === 'string'
    ? session
    : (session && typeof session.id === 'string' ? session.id : '');
  const direct = value && (typeof value.id === 'string' ? value.id
    : (typeof value.sessionId === 'string' ? value.sessionId : ''));
  const agentId = value && typeof value.agentId === 'string' ? value.agentId : '';
  /* 0745: AgentHandle — id живёт в value.agent.id; без него живого родителя не найти. */
  const nested = value && isPlainObject(value.agent) && typeof value.agent.id === 'string'
    ? value.agent.id : '';
  return String(direct || bare || agentId || nested || '').trim();
}

/** Копия с полем id, если хост-объект пришёл без него (замороженный объект не ломаем). */
function withAgentId(value, id) {
  if (!value || typeof value !== 'object') return value;
  if (typeof value.id === 'string' && value.id.trim() !== '') return value;
  try {
    Object.defineProperty(value, 'id', { value: id, enumerable: true, configurable: true, writable: true });
    return value;
  } catch {
    return { ...value, id };
  }
}

/** Первый живой агент службы: roots(), иначе list(); записи без id пропускаются. */
export function pickLiveParent(runtime) {
  try {
    const agents = runtime && typeof runtime.getAgents === 'function' ? runtime.getAgents() : null;
    if (!agents) return null;
    let rows = typeof agents.roots === 'function' ? agents.roots() : [];
    if (!Array.isArray(rows) || rows.length === 0) {
      rows = typeof agents.list === 'function' ? agents.list() : [];
    }
    if (!Array.isArray(rows)) return null;
    for (const row of rows) {
      const id = agentSessionId(row);
      if (id !== '') return withAgentId(row, id);
    }
    return null;
  } catch {
    return null;
  }
}

/** Живой вызывающий сохраняется; иначе — из службы; иначе отказ no-parent. */
export function requireLiveParent(parent, runtime) {
  const ownId = agentSessionId(parent);
  if (ownId !== '') return withAgentId(parent, ownId);
  const found = pickLiveParent(runtime);
  if (found) return found;
  throw spawnError('no-parent',
    'живого родителя нет: exec.agent пуст, а служба agents не вернула ни одного живого агента; запуск узла не начат');
}

/**
 * 0288: маршрут узла проверяется инфраструктурой DSH до активации.
 *
 * Объявленный в структуре provider/model — предпочтение; доступ к модели даёт
 * DSH. Поэтому перед созданием сессии спрашиваем llm.resolveCallConfig — ту же
 * проверку, что делает нативный subagent: она резолвит провайдера, модель, effort
 * и адаптер. Отказ DSH — чистый model-unavailable с его текстом и списком
 * провайдеров; сессия ребёнка не создаётся, мёртвого запуска нет.
 *
 * @returns {Promise<{provider: string, model: string, reasoningEffort?: string}>}
 */
export async function assertRouteAvailable(llm, route, signal) {
  const provider = String(route && route.provider != null ? route.provider : '').trim();
  const model = String(route && route.model != null ? route.model : '').trim();
  if (provider === '' || model === '') {
    throw spawnError('model-unavailable', 'маршрут узла неполон: нужны provider и model');
  }
  if (!llm || typeof llm.resolveCallConfig !== 'function') {
    throw spawnError('model-unavailable',
      'служба llm недоступна: маршрут «' + provider + '/' + model
        + '» нельзя проверить через DSH, запуск не принят');
  }
  const effort = route && typeof route.reasoningEffort === 'string' && route.reasoningEffort.trim()
    ? route.reasoningEffort.trim()
    : '';
  let resolved;
  try {
    resolved = await llm.resolveCallConfig({ provider, model, ...(effort ? { reasoningEffort: effort } : {}) }, signal);
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    let available = '';
    try {
      if (typeof llm.listProviders === 'function') {
        const rows = llm.listProviders();
        if (Array.isArray(rows) && rows.length > 0) {
          available = rows.map((row) => (row && (row.id || row.name)) || '').filter(Boolean).join(', ');
        }
      }
    } catch {
      /* список провайдеров — подсказка, не причина отказа */
    }
    throw spawnError('model-unavailable',
      'DSH не даёт маршрут «' + provider + '/' + model + '»: ' + message
        + (available ? '; провайдеры в каталоге: ' + available : ''));
  }
  const answer = resolved && typeof resolved === 'object' ? resolved : {};
  const resolvedProvider = typeof answer.provider === 'string' && answer.provider.trim() ? answer.provider.trim() : provider;
  const resolvedModel = typeof answer.model === 'string' && answer.model.trim() ? answer.model.trim() : model;
  const resolvedEffort = typeof answer.reasoningEffort === 'string' && answer.reasoningEffort.trim()
    ? answer.reasoningEffort.trim()
    : effort;
  return { provider: resolvedProvider, model: resolvedModel, ...(resolvedEffort ? { reasoningEffort: resolvedEffort } : {}) };
}


/**
 * 0288: причина ошибки ребёнка лежит в событии agent/error его собственного
 * контекста, а activation.result несёт только stopReason.
 *
 * Квитанция активации (`SubagentActivation`) содержит только childId/result/
 * dispose — поля handle у неё нет, поэтому первым источником ребёнка служит
 * служба agents по childId, а handle остаётся запасным путём. Без живого
 * агента и его ctx геттер честно отдаёт пустую строку.
 */
export function captureChildError(activation, runtime) {
  let message = '';
  const subscribe = (agent) => {
    try {
      if (!agent || !agent.ctx || typeof agent.ctx.on !== 'function') return false;
      agent.ctx.on('agent/error', (payload) => {
        const error = payload && payload.error ? payload.error : payload;
        const text = error && error.message ? error.message : String(error);
        if (text) message = text;
      });
      return true;
    } catch {
      return false;
    }
  };
  const childId = activation && activation.childId ? String(activation.childId).trim() : '';
  let child = activation && activation.handle ? activation.handle.agent : null;
  let bound = subscribe(child);
  if (!bound && childId && runtime && typeof runtime.getAgents === 'function') {
    try {
      const agents = runtime.getAgents();
      child = agents && typeof agents.get === 'function' ? agents.get(childId) : null;
    } catch {
      child = null;
    }
    bound = subscribe(child);
  }
  return () => message;
}

/**
 * Родитель активации (0142): сессия вызывающего или служебная сессия в корне.
 *
 * Хост создаёт ребёнка с cwd родителя (доказано 0138), поэтому чужой воркспейс
 * нельзя исправить одним лишь request.cwd: cwd приходит от сессии. Если cwd
 * родителя известен и не равен корню узла, в корне создаётся служебная сессия
 * (createAgent) и родителем становится она. Нет createAgent или создание упало —
 * отказ root-mismatch: молча запустить ребёнка в чужом воркспейсе нельзя.
 * Неизвестный cwd — прежнее поведение 0138: доказывать нечего, а отказ по
 * догадке запрещён (D1), поэтому родитель остаётся прежним.
 *
 * Созданная сессия узнаётся по ответу службы: id берётся из любого штатного
 * поля (0151), cwd сверяется с корнем; сессия в чужой папке родителем не станет
 * и будет остановлена.
 *
 * @returns {Promise<{ ok: true, parent, sessionSource: 'parent'|'created', serviceSessionId?: string }
 *   | { ok: false, error }>}
 */
async function resolveActivationParent({ probe, parent, root, createAgent, label, node, runtime }) {
  const rootPath = path.resolve(String(root));
  const parentCwd = await probeChildCwd(probe, parent && parent.id);
  if (!parentCwd.known || sameRealPath(parentCwd.cwd, rootPath)) {
    return { ok: true, parent, sessionSource: 'parent' };
  }
  const refusal = (tail) => spawnError('root-mismatch',
    'сессия родителя открыта в другом воркспейсе: ' + parentCwd.cwd
      + ', а узел «' + node + '» объявлен в ' + rootPath + '. ' + tail);
  if (typeof createAgent !== 'function') {
    return {
      ok: false,
      error: refusal('Служебную сессию в корне узла создать нечем (ctx.agents.create недоступен): '
        + 'запуск не принят, иначе ребёнок читал бы и писал файлы чужого проекта, а не узла'),
    };
  }
  let created;
  try {
    created = await createAgent({
      cwd: rootPath,
      label,
      reason: 'сессия родителя работает в ' + parentCwd.cwd + ', а узел «' + node + '» объявлен в ' + rootPath,
      agentPreset: agentPresetOf(parent),
      origin: 'side',
    });
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    return {
      ok: false,
      error: refusal('Создать служебную сессию в корне узла не удалось: ' + message
        + '. Запуск не принят, иначе ребёнок читал бы и писал файлы чужого проекта, а не узла'),
    };
  }
  const createdSession = normalizeCreatedSession(created, rootPath);
  if (!createdSession.id) {
    return {
      ok: false,
      error: refusal('Служба создания сессий не вернула сессию: запуск не принят, '
        + 'иначе ребёнок читал бы и писал файлы чужого проекта, а не узла. '
        + 'Проверьте службу создания сессий (ctx.agents.create): она обязана вернуть сессию '
        + 'с id в поле id, sessionId, session.id, agentId или agent.id'),
    };
  }
  if (!sameRealPath(createdSession.cwd, rootPath)) {
    try {
      const stopping = created && typeof created.dispose === 'function' ? created.dispose() : null;
      if (stopping && typeof stopping.catch === 'function') stopping.catch(() => {});
    } catch {
      /* сессия могла ещё не подняться — отказ уже состоялся */
    }
    return {
      ok: false,
      error: spawnError('root-mismatch',
        'служебная сессия создана в другом воркспейсе: ' + createdSession.cwd
          + ', а узел «' + node + '» объявлен в ' + rootPath
          + '. Запуск не принят: ребёнок читал бы и писал файлы чужого проекта, а не узла'),
    };
  }
  /*
   * 0762: служебная сессия создана низкоуровневым ctx.agents.create и к
   * Workspace сама не привязана (инцидент Ungrouped). Привязка штатным API
   * Workspace; сбой только логируется и не отменяет уже принятый запуск.
   */
  await attachCreatedSession(runtime, createdSession.id, rootPath);
  return {
    ok: true,
    parent: createdSession.agent,
    sessionSource: 'created',
    serviceSessionId: createdSession.id,
  };
}

/* ------------------------------------------------------------------------- *
 * 0393: маршрут узла — класс lib/spawn/RouteResolver.js.
 *
 * Кластер маршрута (каталог, известные провайдеры, ближайшее совпадение, план
 * узла) переехал целиком: поведение, коды и тексты отказов прежние. Экспорт
 * resolveNodePlan сохранён ради branch.js, scheduler.js и характеризации —
 * имя, сигнатура и форма результата прежние; реализация — метод класса.
 * Каталог читается лениво: конструктор резолвера не трогает службу llm.
 * ------------------------------------------------------------------------- */

/**
 * Разрешить узел в маршрут без обращения к DSH.
 *
 * Реализация — RouteResolver.resolveNodePlan (lib/spawn/RouteResolver.js).
 * Прежняя сигнатура: (graph, nodeId, options) с { catalog, knownProviders,
 * anchorsDoc } и прежней формой результата плана.
 */
export function resolveNodePlan(graph, nodeId, options = {}) {
  return new RouteResolver(null).resolveNodePlan(graph, nodeId, options);
}

/** 0484: корни, покрытые физической защитой; запасной источник — allowedRoots. */
function protectedRootsOf(runtime) {
  for (const key of ['protectedRoots', 'sandboxRoots']) {
    const value = runtime && runtime[key];
    if (Array.isArray(value)) return value.filter((item) => typeof item === 'string' && item.trim());
  }
  return typeof runtime.allowedRoots === 'function' ? runtime.allowedRoots() : [];
}

/** Pick the project root: explicit, or the only allowed one. */
export function resolveRoot(runtime, requested) {
  const allowed = typeof runtime.allowedRoots === 'function' ? runtime.allowedRoots() : [];
  if (allowed.length === 0) {
    return { ok: false, code: 'no-roots', message: 'не задан ни один корень проекта (roots в cordis.patch.yml)' };
  }
  const value = typeof requested === 'string' ? requested.trim() : '';
  if (!value) {
    if (allowed.length === 1) return { ok: true, root: allowed[0] };
    return {
      ok: false,
      code: 'root-required',
      message: 'корней несколько (' + allowed.length + '): укажите root явно',
    };
  }
  if (!path.isAbsolute(value)) {
    return { ok: false, code: 'root-not-allowed', message: 'корень должен быть абсолютным путём: ' + value };
  }
  const resolved = path.resolve(value);
  const match = allowed.find((root) => samePath(root, resolved));
  if (!match) return { ok: false, code: 'root-not-allowed', message: 'корень вне разрешённого списка: ' + resolved };
  return { ok: true, root: match };
}

/**
 * 0197/0198: гейт активации узла.
 *
 * Незакрытый report-результат предыдущего планового прогона запрещает новый
 * запуск: узел обязан сначала доставить результат. Отказ называется
 * edge-obligation. Стор недоступен — доказать закрытость нельзя, а отказ по
 * догадке запрещён: гейт отказывает (fail-closed), а не пропускает. Ошибка
 * чтения названа в отказе и в журнале, но запуском не прикрыта.
 *
 * @returns {string[]} причины отказа; пустой список — активация разрешена.
 */
function edgeGateErrors(runtime, root, graph, node) {
  let runs;
  try {
    runs = listRuns(runtime, root);
    const storeProblem = runsStoreProblem(runtime);
    if (storeProblem) throw storeProblem;
  } catch (error) {
    const message = error && error.message ? error.message : String(error);
    console.warn('[dsh-project-graph] edge-obligation: история прогонов недоступна — активация запрещена: ' + message);
    return ['edge-obligation: история прогонов недоступна — активация запрещена: ' + message];
  }
  const result = validateActivation(runs, graph, node);
  return result.ok ? [] : result.errors;
}

/**
 * 0202: гейт пресетов — тот же принцип, что у 0197: отказ до активации.
 *
 * argv активации — это аргументы вызова (prompt) и командная строка процесса;
 * node.prompt проверяет сам гейт по графу. Ошибка пресета отказывает запуску
 * с его стабильным кодом, warning (preset-missing у необязательного узла) — нет.
 */
function presetGateCheck(graph, root, args, target) {
  return presetGate(graph, root, {
    target,
    argv: [...process.argv.slice(), String(args && args.prompt ? args.prompt : '')],
  });
}

/** Отказ гейта пресетов: код первого нарушения и все причины в тексте. */
function presetGateRefusal(gate) {
  const first = gate.errors[0];
  return spawnError(first.code, 'гейт пресетов не пропускает активацию: '
    + gate.errors.map((item) => item.code + ': ' + item.message).join('; '));
}

/*
 * 0394: занятость узла, очередь и замок — класс lib/spawn/RunQueue.js.
 *
 * Модуль спавна создаёт очередь с runtime и корнем узла и зовёт методы; формат
 * файла очереди, имя замка, тексты сообщения о занятости и коды отказа прежние.
 * Обёртка держит прежнюю сигнатуру checkNodeConcurrency (runtime, root, plan,
 * options): по ней зовут оба инструмента — спавн и запуск.
 */
function checkNodeConcurrency(runtime, root, plan, options = {}) {
  return new RunQueue(runtime, root).checkNodeConcurrency(plan, options);
}

/**
 * Текст отказа structure-invalid по error-находкам валидатора (0161).
 *
 * Коды называются первыми: по ним ищут причину, поэтому они в начале строки.
 * Подробности — до четырёх находок, чтобы отказ оставался читаемым; полный
 * список остаётся у валидатора (панель покажет все).
 */
function validatorRefusal(errors) {
  const codes = [];
  for (const item of errors) if (item && item.code && !codes.includes(item.code)) codes.push(item.code);
  const details = errors.map((item) => text(item.message)).filter(Boolean).slice(0, 4);
  return 'структура неисправна (валидатор): коды ' + codes.join(', ') + '. '
    + (details.length > 0 ? details.join('; ') + '. ' : '')
    + 'Запуск узла заблокирован, пока находки не устранены: исправьте structure/*.json.';
}

/* ------------------------------------------------------------------------- *
 * 0168/0187: ревью-гейт — приёмка не начинается без review.json ревьюера.
 *
 * Заказчик: если ревьюер объявлен, схема не скипуется ни координатором, ни
 * воркером. Значит запуск с заданием (task) требует файла ревьюера ещё до
 * активации агента: review.json лежит рядом с task.md и обязан назвать того же
 * ревьюера. «Файл есть, а имя чужое» — тот же отказ, что и отсутствие файла:
 * иначе гейт обходится правкой одного поля, а не работой ревьюера. С 0187
 * ревьюер определяется не только контрактом, но и графом:
 * узел с id reviewer* или ролью «ревьюер» — такой же обязательный шаг, и его
 * отсутствие в TASK-META не отменяет требование. Гейт относится только к
 * приёмщику: воркер с заданием идёт дальше, иначе ревью блокировало бы работу,
 * а не приёмку.
 * ------------------------------------------------------------------------- */

/* ------------------------------------------------------------------------- *
 * 0391: ворота запуска — цепочка проверок (GateChain).
 *
 * Прежние встроенные проверки (reviewGateProblem, auditGateProblem,
 * preflightGateCheck, readAcceptorConsistencyMode + acceptorGateCheck,
 * taskContractGate) переехали в классы lib/spawn/*.js: один класс — один файл.
 * Здесь остаются сборка цепочки и единственная проверка без своего файла —
 * якорная (0186): её кластер заданием 0391 не распилен.
 *
 * Порядок прежний: контракт задания (сверка приёмщика внутри) → ревью →
 * якоря → аудит → префлайт. Отказ первой проверки останавливает запуск.
 * ------------------------------------------------------------------------- */

/* ------------------------------------------------------------------------- *
 * 0177: узел «Аудитор задач» — вход в запуск, а не совет.
 *
 * Заказчик: аудитор — узел схемы, его вердикт — артефакт, без которого работа
 * не идёт дальше. Значит, если структура объявила аудитора, запуск с заданием
 * требует docs/tasks/<id>/audit.json: нет файла, файл битый или verdict rework —
 * отказ audit-required с путём и полями. Без аудитора в графе поведение прежнее.
 * Гейт относится к активации: plan (dry-run) файла не требует.
 *
 * 0391: сам гейт — класс AuditGate (lib/spawn/AuditGate.js); здесь остаётся
 * признак узла, по которому якорный гейт считает вход аудитора (0186).
 * ------------------------------------------------------------------------- */

/** Роль узла-аудитора: «Аудитор задач» и любые написания со словом «аудитор». */
const AUDITOR_ROLE = /аудитор|auditor/iu;

/**
 * Узел-аудитор структуры; null — аудитора нет.
 *
 * Признаки задания: id "auditor" либо роль со словом «аудитор». Другие роли
 * (ревьюер, приёмщик) аудитором не считаются: у них свои артефакты и гейты.
 */
function auditorNode(graph) {
  const nodes = graph && Array.isArray(graph.nodes) ? graph.nodes : [];
  return nodes.find((node) => {
    if (!node || typeof node !== 'object') return false;
    if (text(node.id).toLowerCase() === 'auditor') return true;
    return AUDITOR_ROLE.test(String(node.role === undefined || node.role === null ? '' : node.role));
  }) || null;
}

/**
 * 0391: якорный гейт (0186) — единственная проверка, оставшаяся в модуле.
 *
 * Кластер якорей (утверждение docs/anchors*.json и привязка якорей к узлам)
 * заданием 0391 не распилен, поэтому класс живёт здесь. Он же считает вход
 * аудитора (0186): auditorConsumesOf зовётся после того, как якоря прошли
 * проверку, и кладётся в контекст для AuditGate.
 */
class AnchorsGate extends Gate {
  static get gateName() {
    return 'anchors';
  }

  evaluate(context) {
    const anchorNodes = anchorNodesOf(this.runtime, context.root);
    const refusal = anchorsGateRefusal(anchorNodes, context.root);
    if (refusal) return Gate.refuse(refusal.code, refusal.problem);
    context.anchorNodes = anchorNodes;
    context.consumes = auditorConsumesOf(context.graph, anchorNodes, context.root);
    return Gate.ok();
  }
}

/**
 * 0391: упорядоченная цепочка ворот запуска с заданием.
 *
 * Один список на вызов: проверки читают контракт один раз, а отказ первой
 * останавливает остальные. plan:true оставляет только проверку контракта —
 * план ничего не запускает и квитанций и вердиктов не требует.
 */
function taskGateChain(runtime, root) {
  return new GateChain([
    new TaskContractGate(runtime, { root }),
    new ReviewGate(runtime),
    new AnchorsGate(runtime),
    new AuditGate(runtime),
    new PreflightGate(runtime),
  ]);
}

/* ------------------------------------------------------------------------- *
 * 0186: якоря утверждены и привязаны к узлам — предусловие вердикта аудитора.
 *
 * Заказчик: аудитор формально есть, но с чем сверяет — не задано. Поэтому до
 * вердикта проверяется сам механизм: docs/anchors.json утверждён файлом
 * docs/anchors.approval.json (sha256 совпадает, подпись покрывает hash+by+at),
 * а структура ссылается только на существующие якоря. Нет файла, хеш разошёлся
 * или привязка врёт — запуск с заданием отклоняется (anchors-unapproved /
 * anchors-binding), а не идёт «на доверии».
 *
 * Гейт включается, когда структура объявила якоря (anchors.consumes/produces
 * хотя бы у одного узла) или когда в проекте уже лежат документы якорей: тогда
 * удаление поля из узла гейт не выключает. Проект без якорей и без документов
 * якорей живёт по прежним правилам 0177: привязки нет — проверять нечего.
 * ------------------------------------------------------------------------- */

/** Путь файла в отказе — от корня проекта, с прямыми слэшами (читают и на Windows). */
function projectFileRel(root, file) {
  return path.relative(path.resolve(String(root)), file).split(path.sep).join('/');
}

/**
 * Документы якорей проекта: docs/anchors.json и docs/anchors.approval.json.
 *
 * Утверждение проверяется по дословному тексту файла якорей — тому, что лежит
 * на диске сейчас, а не по пересказу. Поэтому текст читается один раз и тем же
 * уходит и в validateApproval, и в разбор списка.
 *
 * @returns {{ ok: true, anchors: unknown } | { ok: false, problem: string }}
 */
function readAnchorsDocs(root) {
  const anchorsPath = path.join(path.resolve(String(root)), 'docs', 'anchors.json');
  const approvalPath = path.join(path.resolve(String(root)), 'docs', 'anchors.approval.json');
  const anchorsRel = projectFileRel(root, anchorsPath);
  const approvalRel = projectFileRel(root, approvalPath);
  let anchorsText;
  try {
    anchorsText = fs.readFileSync(anchorsPath, 'utf8');
  } catch {
    return {
      ok: false,
      problem: 'нет ' + anchorsRel + ': структура объявила якоря, но утверждать нечего. '
        + 'Файл якорей — предмет утверждения, а не приложение к нему.',
    };
  }
  let anchors;
  try {
    anchors = JSON.parse(anchorsText);
  } catch (error) {
    return {
      ok: false,
      problem: anchorsRel + ': файл не разбирается как JSON: '
        + (error && error.message ? error.message : String(error)) + '.',
    };
  }
  if (Array.isArray(anchors)) {
    anchors = { version: 1, anchors };
  } else if (!isPlainObject(anchors) || !Array.isArray(anchors.anchors)) {
    return {
      ok: false,
      problem: anchorsRel + ': нет списка anchors — якорей нет, привязывать не к чему.',
    };
  }
  let approvalText;
  try {
    approvalText = fs.readFileSync(approvalPath, 'utf8');
  } catch {
    return {
      ok: false,
      problem: 'нет ' + approvalRel + ': якоря перечислены, но не утверждены. '
        + 'Нужен файл с algo sha256, hash файла якорей и signature.covers = "hash+by+at".',
    };
  }
  let approval;
  try {
    approval = JSON.parse(approvalText);
  } catch (error) {
    return {
      ok: false,
      problem: approvalRel + ': файл не разбирается как JSON: '
        + (error && error.message ? error.message : String(error)) + '.',
    };
  }
  const verdict = validateApproval(approval, anchorsText, { root });
  if (!verdict.ok) {
    return {
      ok: false,
      problem: approvalRel + ': утверждение не состоялось: ' + verdict.errors.join('; ') + '. '
        + 'Якоря считаются утверждёнными только при sha256, совпадающем с ' + anchorsRel
        + ', и signature.covers = "hash+by+at".',
    };
  }
  return { ok: true, anchors };
}

/**
 * Якоря в игре: структура их объявила или в проекте уже лежат документы якорей.
 *
 * Одного поля в структуре мало: удалить anchors из узла — не способ выключить
 * утверждение, если docs/anchors.json уже лежит в проекте. Тогда гейт остаётся
 * включённым, и узел-аудитор без consumes получает anchors-binding, а не тихий
 * проход по правилам 0177. Выключить механизм можно только убрав сам корпус.
 */
function anchorsInPlay(structure, root) {
  if (anchorsDeclared(structure)) return true;
  const docs = path.join(path.resolve(String(root)), 'docs');
  return fs.existsSync(path.join(docs, 'anchors.json'))
    || fs.existsSync(path.join(docs, 'anchors.approval.json'));
}

/**
 * Отказ якорного гейта (0186); null — запуск с заданием привязку не нарушает.
 *
 * @param anchorNodes - узлы структуры с объявленными якорями (structureAnchorBindings).
 * @param root - корень проекта: docs/anchors*.json лежат в нём.
 * @returns {{ code: 'anchors-unapproved'|'anchors-binding', problem: string } | null}
 */
function anchorsGateRefusal(anchorNodes, root) {
  const structure = { nodes: anchorNodes };
  if (!anchorsInPlay(structure, root)) return null;
  const docs = readAnchorsDocs(root);
  if (!docs.ok) return { code: 'anchors-unapproved', problem: docs.problem };
  const binding = validateBinding(structure, docs.anchors);
  if (!binding.ok) {
    return {
      code: 'anchors-binding',
      problem: 'структура объявила якоря, но привязка не сходится: ' + binding.errors.join('; ') + '. '
        + 'Каждый якорь узла обязан существовать в docs/anchors.json, '
        + 'а узел-аудитор и узел-ревьюер — объявить непустой anchors.consumes.',
    };
  }
  return null;
}

/**
 * Узлы структуры с объявленными якорями — из фрагментов, а не из графа (0186).
 *
 * Собранный граф (lib/graph.js) хранит только объявленные поля узла и выбрасывает
 * anchors, поэтому гейт читает те же фрагменты, что и структура. Ошибка чтения —
 * пусто: исправность структуры уже проверил readGraph, а гейт не гадает.
 */
function anchorNodesOf(runtime, root) {
  try {
    const read = readStructure(root, runtime.structureDir);
    return structureAnchorBindings(read.files);
  } catch {
    return [];
  }
}

/**
 * Якоря входа узла-аудитора: с них спрашивается вердикт в audit.json (0186).
 *
 * 0206: явные consumes не меняются, а пустой вход проверяющей роли задаёт
 * политика роли — все auto-якоря. Default считается здесь, в runtime, и в
 * structure не пишется; нет утверждённых якорей — прежнее поведение 0177.
 *
 * @param graph - собранный граф структуры.
 * @param anchorNodes - узлы структуры с объявленными якорями (structureAnchorBindings).
 * @param root - корень проекта: docs/anchors.json лежит в нём.
 */
function auditorConsumesOf(graph, anchorNodes, root) {
  const auditor = auditorNode(graph);
  if (!auditor) return [];
  const id = text(auditor.id);
  const declared = (Array.isArray(anchorNodes) ? anchorNodes : []).find((node) => node && node.id === id);
  const explicit = declared ? consumesOf(declared) : [];
  if (explicit.length > 0 || !root) return explicit;
  const docs = readAnchorsDocs(root);
  if (!docs.ok) return [];
  return defaultConsumes(declared || auditor, docs.anchors);
}

/** The tool definition: JSON schema in, JSON value out. */
export function createSpawnTool(options) {
  const runtime = options.runtime;
  const config = isPlainObject(options.config) ? options.config : {};
  const getSubagents = options.getSubagents;
  const getAgentPresets = options.getAgentPresets;
  /* 0139: провайдеры рантайма — запасное доказательство, когда каталога нет. */
  const getKnownProviders = options.getKnownProviders;
  /*
   * 0138: проба фактического cwd ребёнка. По умолчанию — кэш сессий хоста, где
   * DSH держит рабочий каталог сессии; стенд и проверки передают свою пробу.
   */
  const probeCwd = typeof options.probeCwd === 'function' ? options.probeCwd : readSessionCwd;
  /*
   * 0142: создание служебной сессии в корне узла (ctx.agents.create). Хост без
   * такой службы не передаёт хук — тогда известный чужой cwd родителя даёт
   * честный отказ root-mismatch, а не молчаливый запуск не в том воркспейсе.
   */
  const createAgent = typeof options.createAgent === 'function' ? options.createAgent : null;
  /*
   * 0161: валидатор структуры — предусловие запуска, а не совет. Хук получает
   * собранный граф и отвечает { ok, findings }; error-находки блокируют запуск
   * до старта агента и называют свои коды. Не передан (стенд, проверка) —
   * поведение прежнее: проверку делает только сборщик графа.
   */
  const validateStructure = typeof options.validateStructure === 'function' ? options.validateStructure : null;

  return {
    name: SPAWN_TOOL_NAME,
    description:
      "Start one agent declared in the project's structure/ folder, on the provider and model assigned to that node. "
      + 'The model comes from the declaration, never from this call. Use it to delegate work to a declared role; '
      + 'use plan: true to check the route without starting anything.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        node: { type: 'string', description: 'Node id from structure/*.json (for example "lead-code").' },
        prompt: { type: 'string', description: 'The task for the child agent.' },
        root: { type: 'string', description: 'Absolute project root; optional when exactly one root is configured.' },
        task: { type: 'string', description: 'Task contract (docs/tasks/<id>) this run executes; refused when its executor/acceptor contradict the structure.' },
        plan: { type: 'boolean', description: 'Resolve and return the route without starting an agent.' },
      },
      required: ['node', 'prompt'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          kind: { type: 'string', enum: ['activation', 'plan', 'queued'] },
          childId: { type: 'string' },
          position: { type: 'number' },
          node: { type: 'string' },
          role: { type: 'string' },
          provider: { type: 'string' },
          model: { type: 'string' },
          preset: { type: 'string' },
        },
        required: ['kind', 'node', 'provider', 'model'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.kind === 'plan'
          ? 'node ' + value.node + ' -> ' + value.provider + '/' + value.model
            + (value.preset ? ' with preset ' + value.preset : '') + ' (plan only)'
          : value.kind === 'queued'
            ? 'node ' + value.node + ' is busy; queued at position ' + value.position
              + ' on ' + value.provider + '/' + value.model
            : 'started ' + value.node + ' as subagent ' + value.childId + ' on ' + value.provider + '/' + value.model
              + (value.preset ? ' with preset ' + value.preset : ''),
      }],
    },
    isConcurrencySafe: () => true,
    async execute(args, exec) {
      const parent = requireLiveParent(exec && exec.agent, runtime);
      const subagents = typeof getSubagents === 'function' ? getSubagents() : null;
      if (!subagents || typeof subagents.startActivation !== 'function') {
        throw spawnError('spawn-unavailable', 'служба ctx.subagents не подключена: проверьте, что в DSH загружен плагин subagent');
      }
      const providerName = typeof config.provider === 'string' && config.provider.trim()
        ? config.provider.trim()
        : DEFAULT_PROVIDER;
      const provider = subagents.getProvider ? subagents.getProvider(providerName) : undefined;
      if (!provider) {
        throw spawnError('spawn-unavailable', 'провайдер «' + providerName + '» не зарегистрирован: проверьте, что в DSH подключён subagent-spawn-in-process');
      }
      if (!provider.capabilities || provider.capabilities.agentOptions !== true) {
        throw spawnError('spawn-unavailable',
          'провайдер «' + providerName + '» не умеет agentOptions: нужен локальный провайдер spawn, иначе модель узла не передать');
      }

      const rootSelection = resolveRoot(runtime, args && args.root);
      if (!rootSelection.ok) throw spawnError(rootSelection.code, rootSelection.message);
      const payload = readGraph(runtime, rootSelection.root);
      if (payload.errors.length > 0) {
        const first = payload.errors[0];
        throw spawnError('structure-invalid',
          'структура недействительна: ' + first.message + (first.fix ? ' Что сделать: ' + first.fix : ''));
      }
      /*
       * 0161: валидатор структуры — до плана и до старта. Error-находка
       * блокирует запуск: отказ structure-invalid перечисляет коды находок.
       * Warning блокировкой не является и в отказе не участвует. Валидатор не
       * передан — поведение прежнее; сам валидатор упал — запуск тоже не идёт
       * (неизвестная структура не доказана, а не «наверное, исправна»).
       */
      if (validateStructure) {
        let result;
        try {
          result = await validateStructure(payload.graph);
        } catch (error) {
          throw spawnError('structure-invalid',
            'валидатор структуры не смог проверить граф: '
              + (error && error.message ? error.message : String(error))
              + '. Запуск узла не принят: исправность структуры не доказана');
        }
        const findings = Array.isArray(result)
          ? result
          : (result && Array.isArray(result.findings) ? result.findings : []);
        const errors = findings.filter((item) => item && item.severity === 'error');
        if (errors.length > 0) throw spawnError('structure-invalid', validatorRefusal(errors));
      }
      /*
       * A task contract is checked against the structure before any work starts:
       * the graph decides who accepts whose result, so a contract that names a
       * different acceptor is a bypass and is refused here, not noticed later.
       */
      const taskArg = args && typeof args.task === 'string' ? args.task.trim() : '';
      /* 0179: контракт задания и его мета читаются здесь — факты записи берут их отсюда. */
      let taskFile = '';
      let taskMeta = null;
      /* 0383: факт «префлайт недоступен» — для записи этого прогона, один раз за прогон. */
      let preflightNote = '';
      /* 0384: факт расхождения приёмщика — тоже один раз за прогон, полем записи. */
      let acceptorNote = '';
      if (taskArg) {
        const taskRoot = path.resolve(rootSelection.root);
        taskFile = path.resolve(taskRoot, taskArg);
        if (taskFile !== taskRoot && !taskFile.startsWith(taskRoot + path.sep)) {
          throw spawnError('task-outside-root', 'задание должно лежать внутри корня проекта: ' + taskArg);
        }
        /*
         * 0168: ревьюер в контракте обязателен. План агента не запускает —
         * гейт относится к активации, поэтому dry-run (plan: true) файла не
         * требует. Без reviewer в TASK-META поведение прежнее.
         *
         * 0391: порядок проверок прежний и живёт списком в taskGateChain: контракт
         * задания (сверка приёмщика внутри) → ревью → якоря (0186) → аудит (0177) →
         * префлайт (0383). plan: true проверяет только контракт, как раньше:
         * сверка приёмщика и вердикты — ворота активации, план ничего не запускает.
         */
        const gateContext = {
          runtime,
          graph: payload.graph,
          root: taskRoot,
          node: args && args.node,
          taskFile,
          meta: null,
          args,
          target: 'spawn',
          plan: Boolean(args && args.plan === true),
        };
        const gateResult = taskGateChain(runtime, taskRoot).run(gateContext);
        if (!gateResult.ok) throw spawnError(gateResult.code, gateResult.message);
        if (!gateContext.plan) {
          taskMeta = gateContext.meta || null;
          /* 0384: расхождение приёмщика — заметка контракта, одно поле записи на прогон. */
          acceptorNote = gateResult.notes.contract || '';
          /* 0383: факт «префлайт недоступен» — заметка префлайта, тоже одно поле. */
          preflightNote = gateResult.notes.preflight || '';
        }
      }
      /* 0383: поле записи прогона; пустая строка — префлайт ответил, писать нечего. */
      const preflightFields = preflightNote ? { preflight: preflightNote } : {};
      /* 0384: расхождение приёмщика — одно поле записи на прогон, а не строка на событие. */
      const acceptorFields = acceptorNote ? { acceptorConsistency: acceptorNote } : {};
      /*
       * Каталог проверяется в плане, до старта: неизвестный провайдер или модель
       * отказывают с именами, а не всплывают падением уже запущенного агента.
       * Каталога нет — сверяемся со списком провайдеров рантайма (0139): без
       * адаптера узел не родится и не упадёт NO_ADAPTER уже в сессии.
       */
      /* 0393: маршрут узла собирает класс RouteResolver: каталог и известные
         провайдеры читаются его методами в момент вызова, а не в конструкторе. */
      const routeResolver = routeResolverOf(runtime);
      const [catalog, knownProviders] = await Promise.all([
        routeResolver.readSpawnCatalog(),
        routeResolver.readKnownProviders(getKnownProviders),
      ]);
      /*
       * 0305: якоря узла в спеке. Документ читается тем же читателем, что у
       * панели (readAnchorsDoc), и уходит в план: маршрут узла и его вход
       * проверяются один раз, а спека ребёнка собирается из плана. Нет файла или
       * он битый — null: узел без входа работает как раньше, узел с входом
       * получает отказ anchors-spec, а не спеку без claim/check.
       */
      const anchorsDoc = readAnchorsDoc(rootSelection.root).doc || null;
      let plan = routeResolver.resolveNodePlan(payload.graph, args && args.node, { catalog, knownProviders, anchorsDoc });
      if (!plan.ok) throw spawnError(plan.code, plan.message);
      plan = withNodeKind(plan, payload.graph);
      /* 0202: пресеты узла — до активации; error отказ, warning не блокирует. */
      const presetCheck = presetGateCheck(payload.graph, rootSelection.root, args, plan.node);
      if (presetCheck.errors.length > 0) throw presetGateRefusal(presetCheck);

      if (plan.preset) {
        if (!provider.capabilities || provider.capabilities.agentPreset !== true) {
          throw spawnError('spawn-unavailable',
            'провайдер «' + providerName + '» не умеет agentPreset: пресет узла не передать');
        }
        const presets = typeof getAgentPresets === 'function' ? getAgentPresets() : null;
        if (!presets || typeof presets.resolve !== 'function') {
          throw spawnError('preset-unavailable',
            'узел «' + plan.node + '» требует пресет «' + plan.preset + '», но служба agentPresets не подключена');
        }
        try {
          const resolved = await presets.resolve(plan.preset);
          if (resolved && resolved.broken) {
            throw spawnError('preset-broken',
              'пресет «' + plan.preset + '» у узла «' + plan.node + '» не активируется: '
                + (typeof resolved.broken === 'string' ? resolved.broken : JSON.stringify(resolved.broken)));
          }
        } catch (error) {
          if (error && (error.code === 'preset-broken' || error.code === 'preset-unavailable' || error.code === 'unknown-preset')) throw error;
          let available = [];
          try {
            const rows = typeof presets.list === 'function' ? await presets.list() : [];
            available = (rows || []).map((row) => row && row.id).filter(Boolean);
          } catch {
            available = [];
          }
          throw spawnError('unknown-preset',
            'пресета «' + plan.preset + '» нет в DSH'
              + (available.length > 0 ? '; доступны: ' + available.join(', ') : '')
              + '. Исправьте agentPreset в structure/*.json или объявите пресет.');
        }
      }
      const value = {
        kind: args && args.plan === true ? 'plan' : 'activation',
        node: plan.node,
        role: plan.role || undefined,
        provider: plan.provider,
        model: plan.model,
        ...(plan.preset ? { preset: plan.preset } : {}),
      };
      if (value.kind === 'plan') return value;

      /*
       * 0179: предмет запуска — до первой записи о нём. Факты названы один раз,
       * чтобы очередь, запуск и завершение не разошлись в том, что принято.
       */
      const taskFields = taskFactsOf(runtime, rootSelection.root).taskRunFields(payload.graph, taskMeta, taskFile, plan.node);
      /*
       * 0383: факты записи прогона = факты задания + факт префлайта. Отдельно от
       * taskFields: started-свидетельство (launches.jsonl) остаётся прежним.
       */
      const runFields = preflightNote || acceptorNote
        ? { ...(taskFields || {}), ...preflightFields, ...acceptorFields }
        : (taskFields || {});

      /*
       * 0197: гейт активации — до родителя, очереди и startActivation. Незакрытый
       * результат предыдущего планового прогона нельзя перепрыгнуть новым
       * запуском; отказ пишется error-прогоном, ребёнок не поднимается.
       */
      const gateErrors = edgeGateErrors(runtime, rootSelection.root, payload.graph, plan.node);
      if (gateErrors.length > 0) {
        noteRun(runtime, {
          root: rootSelection.root,
          node: plan.node,
          state: 'error',
          since: nextSince(),
          finishedAt: Date.now(),
          ...runFields,
          message: 'edge-obligation: ' + gateErrors.join('; '),
        });
        throw spawnError('edge-obligation',
          gateErrors.map((line) => line.replace(/^edge-obligation:\s*/u, '')).join('; '));
      }

      /*
       * 0142: где работает вызывающая сессия — до занятости и до старта. Хост
       * берёт cwd ребёнка от родителя (0138), поэтому известный чужой воркспейс
       * вызывающего требует служебной сессии в корне узла; иначе честный отказ,
       * а не запуск не в том воркспейсе.
       */
      /* 0404: наблюдение прогона вынесено в RunWatcher — свидетельства и закрытие записи. */
      const watcher = new RunWatcher(runtime);
      const runId = newRunId();
      const parentChoice = await resolveActivationParent({
        probe: probeCwd,
        parent,
        root: rootSelection.root,
        createAgent,
        label: (plan.role ? plan.role + ':' : '') + plan.node,
        node: plan.node,
        runtime,
      });
      if (!parentChoice.ok) {
        /*
         * Свидетельство отказа до старта: сессии ребёнка нет, поэтому started с
         * пустым childId, settled ok:false и запись прогона error. Успешного
         * childId вызывающему не будет: он повёл бы работу не в том воркспейсе.
         */
        const refusalSince = nextSince();
        watcher.started({
          root: rootSelection.root,
          runId,
          ...taskFactsOf(runtime, rootSelection.root).launchTaskFields(taskFields, taskArg),
          node: plan.node,
          childId: '',
          provider: plan.provider,
          model: plan.model,
        });
        watcher.settled({ root: rootSelection.root, runId, ok: false, errorCode: 'root-mismatch' });
        noteRun(runtime, {
          root: rootSelection.root,
          node: plan.node,
          state: 'error',
          since: refusalSince,
          finishedAt: Date.now(),
          ...runFields,
          message: parentChoice.error.message,
        });
        throw parentChoice.error;
      }

      /*
       * Занятость узла — до старта (0136): отказ и очередь не должны поднимать
       * сессию. Свободный узел стартует как раньше, при любом режиме.
       */
      const queued = checkNodeConcurrency(runtime, rootSelection.root, plan, {
        queue: true,
        via: 'spawn',
        prompt: args && args.prompt,
        task: taskArg,
        taskFields,
      });
      if (queued) return queued;

      /* 0288: маршрут узла проверяется инфраструктурой DSH до создания сессии. */
      const llm = typeof runtime.getLlm === 'function' ? runtime.getLlm() : null;
      const route = await assertRouteAvailable(llm, {
        provider: plan.provider,
        model: plan.model,
        reasoningEffort: plan.reasoningEffort,
      }, exec.signal);
      plan = { ...plan, provider: route.provider, model: route.model, reasoningEffort: route.reasoningEffort };

      let maxDepth;
      if (typeof subagents.resolveMaxDepth === 'function') {
        maxDepth = subagents.resolveMaxDepth(config.maxDepth === undefined ? DEFAULT_MAX_DEPTH : config.maxDepth);
      }
      plan = { ...plan, cwd: rootSelection.root, protectedRoots: protectedRootsOf(runtime) };
      /*
       * 0752: ребёнку нужен явный пресет: DSH монтирует его только из
       * spec.agentPreset, а не из шапки служебной сессии. Источник — пресет
       * узла (он важнее), иначе пресет родителя, если провайдер его умеет.
       */
      const explicitPreset = plan.preset || ((provider.capabilities && provider.capabilities.agentPreset === true) ? agentPresetOf(parentChoice.parent) : '');
      const request = {
        /*
         * The child works in the workspace that declares the node, not in the
         * caller's directory: otherwise a structure of project B started from a
         * session of project A would read and write A's files while claiming to
         * run B's node.
         */
        cwd: rootSelection.root,
        /* 0287: хост ждёт части сообщения (массив), а не строку. */
        prompt: promptWithRunId(String(args.prompt), runId, plan),
        parent: parentChoice.parent,
        agentOptions: {
          provider: plan.provider,
          model: plan.model,
          ...(plan.reasoningEffort ? { reasoningEffort: plan.reasoningEffort } : {}),
        },
        ...(explicitPreset ? { agentPreset: explicitPreset } : {}),
        ...(maxDepth !== undefined ? { maxDepth } : {}),
      };
      const since = nextSince();
      noteRun(runtime, { root: rootSelection.root, node: plan.node, state: 'running', since, ...runFields });
      let activation;
      try {
        activation = await subagents.startActivation({
          provider: providerName,
          label: (plan.role ? plan.role + ':' : '') + plan.node,
          /* 0287: хост читает родителя, задачу и маршрут из spec; request оставлен для старого пути. */
          parent: parentChoice.parent,
          cwd: request.cwd,
          prompt: request.prompt,
          ...(request.agentPreset ? { agentPreset: request.agentPreset } : {}),
          ...(request.agentOptions ? { agentOptions: request.agentOptions } : {}),
          ...(maxDepth !== undefined ? { maxDepth } : {}),
          signal: exec.signal,
          delivery: 'parent',
        });
      } catch (error) {
        const baseMessage = error && error.message ? error.message : String(error);
        const stackLine = error && typeof error.stack === 'string'
          ? String(error.stack).split('\n').slice(0, 4).join(' | ')
          : '';
        const message = stackLine ? baseMessage + ' [' + stackLine + ']' : baseMessage;
        /*
         * Свидетельство «запуск не состоялся»: активация не вернула childId,
         * поэтому started идёт с пустым childId, а settled — ok=false. Движок
         * видит отказ, а не отсутствие записи.
         */
        watcher.started({
          root: rootSelection.root,
          runId,
          ...taskFactsOf(runtime, rootSelection.root).launchTaskFields(taskFields, taskArg),
          node: plan.node,
          childId: '',
          provider: plan.provider,
          model: plan.model,
        });
        watcher.settled({
          root: rootSelection.root,
          runId,
          ok: false,
          errorCode: (error && error.code) || 'activation-error',
        });
        noteRun(runtime, {
          root: rootSelection.root,
          node: plan.node,
          state: 'error',
          since,
          finishedAt: Date.now(),
          ...runFields,
          message,
        });
        throw error;
      }
      const childId = activation && activation.childId;
      let facts;
      if (parentChoice.sessionSource === 'created') {
        /*
         * 0142: родитель — сессия, созданная нами в корне узла. Воркспейс выбран
         * явно (и сверен с корнем при создании), а не навязан хостом; проба 0138
         * относится к случаю, когда cwd ребёнка задаёт чужая сессия вызывающего,
         * поэтому здесь она не применяется.
         */
        facts = createdSessionFacts(rootSelection.root, parentChoice.serviceSessionId);
      } else {
        /*
         * 0138: сначала факт, потом ответ вызывающему. Хост может принять root и
         * всё равно создать сессию в воркспейсе родителя (живой случай
         * ws-school-app --05) — тогда запуск не должен выглядеть успешным.
         * Недоступная проба — «неизвестно», и активация проходит как раньше (D1).
         */
        const childCwd = await probeChildCwd(probeCwd, childId);
        if (childCwd.known && !sameRealPath(childCwd.cwd, rootSelection.root)) {
          const rootPath = path.resolve(String(rootSelection.root));
          const message = 'сессия создана в другом воркспейсе: ' + childCwd.cwd
            + ', а узел объявлен в ' + rootPath
            + '. Запуск не принят: ребёнок читал бы и писал файлы чужого проекта, а не узла';
          /*
           * Свидетельство отказа: сессия действительно поднята, поэтому started
           * несёт её настоящий childId, но запуск не принят — settled ok:false, а
           * прогон записан как error. Успешного childId вызывающему не будет: он
           * повёл бы работу не в том воркспейсе.
           */
          watcher.started({
            root: rootSelection.root,
            runId,
            ...taskFactsOf(runtime, rootSelection.root).launchTaskFields(taskFields, taskArg),
            node: plan.node,
            childId,
            provider: plan.provider,
            model: plan.model,
          });
          watcher.settled({ root: rootSelection.root, runId, ok: false, errorCode: 'root-mismatch' });
          noteRun(runtime, {
            root: rootSelection.root,
            node: plan.node,
            state: 'error',
            since,
            finishedAt: Date.now(),
            childId,
            ...runFields,
            message,
            ...cwdFacts(rootSelection.root, childCwd),
          });
          /*
           * Ребёнок поднят не там: не оставляем его работать в чужом воркспейсе.
           * Остановка не ждётся — отказ не должен зависеть от dispose; его сбой
           * уже ничего не меняет.
           */
          try {
            const stopping = activation && typeof activation.dispose === 'function' ? activation.dispose() : null;
            if (stopping && typeof stopping.catch === 'function') stopping.catch(() => {});
          } catch {
            /* сессия могла ещё не подняться — отказ уже состоялся */
          }
          throw spawnError('root-mismatch', message);
        }
        facts = cwdFacts(rootSelection.root, childCwd);
      }
      /*
       * started несёт childId, поэтому пишется сразу после активации и до
       * ожидания результата: append-only строку нельзя переписать задним
       * числом, а контроль C1 требует session id в единственной started-записи.
       */
      watcher.started({
        root: rootSelection.root,
        runId,
        ...taskFactsOf(runtime, rootSelection.root).launchTaskFields(taskFields, taskArg),
        node: plan.node,
        childId,
        provider: plan.provider,
        model: plan.model,
      });
      noteRun(runtime, { root: rootSelection.root, node: plan.node, state: 'running', since, childId, ...runFields, ...facts });
      watcher.watch({
        root: rootSelection.root,
        node: plan.node,
        runId,
        since,
        activation,
        facts,
        taskFields: runFields,
        /* 0198: задание и граф нужны на завершении — движок пишет квитанцию ревьюера. */
        taskFile,
        taskMeta,
        graph: payload.graph,
        /* Вердикт мог появиться во время работы: на завершении факт перечитывается. */
        refreshTask: () => ({
          ...(taskFactsOf(runtime, rootSelection.root).taskRunFields(payload.graph, taskMeta, taskFile, plan.node) || {}),
          ...preflightFields,
          ...acceptorFields,
        }),
      });
      return { ...value, childId };
    },
  };
}

/**
 * Текст якоря одной строкой (0305): переводы строк и повторные пробелы
 * схлопываются в один, потому что якорь — одна строка блока, а не абзац.
 */
function anchorInlineText(value) {
  return text(value).replace(/\s+/gu, ' ');
}

/**
 * Блок якорей узла (0305): заголовок и строка на якорь, иначе пустая строка.
 *
 * Пустой/отсутствующий список — пустая строка, а не «Якоря узла:» без якорей:
 * промпт узла без якорей обязан остаться побайтно прежним (0137, ветки,
 * расписания). Пустые claim/check печатаются пустой строкой, не undefined.
 */
function nodeAnchorsBlock(anchors) {
  const list = Array.isArray(anchors) ? anchors : [];
  if (list.length === 0) return '';
  const lines = ['Якоря узла (docs/anchors.json, вход по id):'];
  for (const item of list) {
    const id = anchorInlineText(isPlainObject(item) ? item.id : '');
    if (!id) continue;
    lines.push('- ' + id + ': ' + anchorInlineText(isPlainObject(item) ? item.claim : '')
      + ' (проверка: ' + anchorInlineText(isPlainObject(item) ? item.check : '') + ')');
  }
  return lines.length > 1 ? lines.join('\n') : '';
}

/** 0472: план узла с выведенным видом — базовую спеку класса печатает спавн. */
export function withNodeKind(plan, graph) {
  if (!isPlainObject(plan) || plan.ok !== true) return plan;
  const nodes = isPlainObject(graph) && Array.isArray(graph.nodes) ? graph.nodes : [];
  const node = nodes.find((item) => isPlainObject(item) && text(item.id) === text(plan.node));
  return { ...plan, kind: nodeKindOf(node || { id: plan.node, role: plan.role }),
    /* 0567: спека узла — prompt в графе; spec оставлен для совместимости. */
    spec: text(node && node.prompt) || text(node && node.spec) || plan.spec };
}

/**
 * Блок идентичности узла (0137): кто ребёнок, зачем он в структуре и по какой
 * спеке работает.
 *
 * Строки пустых полей не печатаются: узел без brief не получает
 * «Назначение: .», узел без роли — «роль undefined». undefined в промпте —
 * это утечка внутреннего поля в текст, который читает агент, поэтому каждое
 * поле проходит через text() и добавляется только непустым.
 *
 * 0305: после спеки (или после «Назначение», если спеки нет) идёт блок якорей
 * входа — по строке на якорь. Порядок частей блока не меняется: он объясняет
 * спеку, а не заменяет её.
 */
function nodeIdentityBlock(plan) {
  const role = text(plan && plan.role);
  const brief = text(plan && plan.brief);
  const spec = text(plan && plan.spec);
  const lines = ['Ты — узел ' + text(plan && plan.node) + (role ? ', роль ' + role : '') + '.'];
  /* 0484: только для внешнего каталога; внутри воркспейса предупреждения нет. */
  if (plan && Array.isArray(plan.protectedRoots)) {
    const scope = enforcementScope({ cwd: plan.cwd, protectedRoots: plan.protectedRoots });
    if (!scope.protected) lines.push(scope.warning);
  }
  if (brief) lines.push('Назначение: ' + brief + '.');
  /* 0472: своя спека узла главнее; без неё печатается база класса с пометкой. */
  const base = spec ? '' : nodeBaseSpec({ kind: plan && plan.kind, id: plan && plan.node, role });
  const specLines = (value) => String(value).split(/\r?\n/u).map((line) => line.trim()).filter(Boolean);
  if (spec) lines.push('Спека: ' + specLines(spec).join('\n'));
  else if (base) lines.push('Спека (база класса):\n' + specLines(base).join('\n'));
  const anchorsBlock = nodeAnchorsBlock(plan && plan.anchors);
  if (anchorsBlock) lines.push(anchorsBlock);
  return lines.join('\n');
}

/**
 * Промпт активации: блок идентичности + дословный промпт вызывающего + runId.
 *
 * Порядок — часть контракта (0137): первым ребёнок читает, кто он, затем
 * задачу, которую ему передали, затем свой runId (0101). Блок стоит в том же
 * текстовом блоке, что и задача, — так ребёнок видит одно сообщение, а промпт
 * вызывающего остаётся в первом блоке дословно (на него опираются проверки
 * ветки, расписания и обмена: prompt[0].text — это задача).
 *
 * 0305: якоря входа (plan.anchors) — часть блока идентичности, до дословного
 * промпта вызывающего. Пустые/отсутствующие якоря промпт не меняют.
 */
export function promptWithRunId(prompt, runId, plan) {
  const identity = nodeIdentityBlock(plan);
  return [
    { type: 'text', text: identity ? identity + '\n\n' + prompt : prompt },
    { type: 'text', text: 'runId: ' + runId },
  ];
}

export const RUN_TOOL_NAME = 'project_graph_run';

function clampTimeout(value, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) return fallback;
  return Math.min(Math.max(Math.round(number), 1000), 30 * 60 * 1000);
}

/**
 * The waiting half of the tool pair: same route as project_graph_spawn, but
 * delivery 'caller' and an awaited result. It also records running/done/error
 * in the runtime store the panel reads through /api/activity.
 */
export function createRunTool(options) {
  const runtime = options.runtime;
  const config = isPlainObject(options.config) ? options.config : {};
  const getSubagents = options.getSubagents;
  const getAgentPresets = options.getAgentPresets;

  return {
    name: RUN_TOOL_NAME,
    description:
      'Run one agent declared in the structure/ folder and wait for its result. '
      + 'The node decides provider, model and preset; the caller gets status, output and duration. '
      + 'Use project_graph_spawn when the caller should not wait.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        node: { type: 'string', description: 'Node id from structure/*.json.' },
        prompt: { type: 'string', description: 'The task for the child agent.' },
        root: { type: 'string', description: 'Absolute project root; optional when exactly one root is configured.' },
        task: { type: 'string', description: 'Task contract (docs/tasks/<id>) this run executes; refused when its executor/acceptor contradict the structure.' },
        timeoutMs: { type: 'number', description: 'How long to wait for the child, 1s..30min. Default 10min.' },
      },
      required: ['node', 'prompt'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          node: { type: 'string' },
          childId: { type: 'string' },
          status: { type: 'string', enum: ['ok', 'error', 'timeout'] },
          output: { type: 'string' },
          error: { type: 'string' },
          stopReason: { type: 'string' },
          durationMs: { type: 'number' },
          provider: { type: 'string' },
          model: { type: 'string' },
          preset: { type: 'string' },
        },
        required: ['node', 'status', 'provider', 'model'],
      },
      render: (_args, value) => [{
        type: 'text',
        text: value.node + ' ' + value.status + ' in ' + value.durationMs + 'ms on '
          + value.provider + '/' + value.model
          + (value.preset ? ' with preset ' + value.preset : '')
          + (value.output ? ': ' + value.output : '')
          + (value.error ? ' (' + value.error + ')' : ''),
      }],
    },
    isConcurrencySafe: () => false,
    async execute(args, exec) {
      const parent = requireLiveParent(exec && exec.agent, runtime);
      const subagents = typeof getSubagents === 'function' ? getSubagents() : null;
      if (!subagents || typeof subagents.startActivation !== 'function') {
        throw spawnError('spawn-unavailable', 'служба ctx.subagents не подключена: проверьте, что в DSH загружен плагин subagent');
      }
      const providerName = typeof config.provider === 'string' && config.provider.trim()
        ? config.provider.trim()
        : DEFAULT_PROVIDER;
      const provider = subagents.getProvider ? subagents.getProvider(providerName) : undefined;
      if (!provider) {
        throw spawnError('spawn-unavailable', 'провайдер «' + providerName + '» не зарегистрирован: проверьте, что в DSH подключён subagent-spawn-in-process');
      }
      if (!provider.capabilities || provider.capabilities.agentOptions !== true) {
        throw spawnError('spawn-unavailable',
          'провайдер «' + providerName + '» не умеет agentOptions: нужен локальный провайдер spawn, иначе модель узла не передать');
      }
      const rootSelection = resolveRoot(runtime, args && args.root);
      if (!rootSelection.ok) throw spawnError(rootSelection.code, rootSelection.message);
      const payload = readGraph(runtime, rootSelection.root);
      if (payload.errors.length > 0) {
        const first = payload.errors[0];
        throw spawnError('structure-invalid',
          'структура недействительна: ' + first.message + (first.fix ? ' Что сделать: ' + first.fix : ''));
      }
      /*
       * A task contract is checked against the structure before any work starts:
       * the graph decides who accepts whose result, so a contract that names a
       * different acceptor is a bypass and is refused here, not noticed later.
       */
      const taskArg = args && typeof args.task === 'string' ? args.task.trim() : '';
      /* 0179: мета задания нужна и гейту, и фактам записи — читается один раз. */
      let taskFile = '';
      let taskMeta = null;
      /* 0383: факт «префлайт недоступен» — в запись этого прогона, один раз. */
      let preflightNote = '';
      /* 0384: факт расхождения приёмщика — тоже одно поле записи на прогон. */
      let acceptorNote = '';
      if (taskArg) {
        const taskRoot = path.resolve(rootSelection.root);
        taskFile = path.resolve(taskRoot, taskArg);
        if (taskFile !== taskRoot && !taskFile.startsWith(taskRoot + path.sep)) {
          throw spawnError('task-outside-root', 'задание должно лежать внутри корня проекта: ' + taskArg);
        }
        /*
         * 0384: ожидающий запуск — та же активация, поэтому те же ворота.
         *
         * 0391: порядок проверок прежний и живёт списком в taskGateChain: контракт
         * задания (сверка приёмщика внутри) → ревью (0198 R1) → якоря (0186) →
         * аудит (0177) → префлайт (0383). Плана здесь нет: запуск настоящий.
         */
        const gateContext = {
          runtime,
          graph: payload.graph,
          root: taskRoot,
          node: args && args.node,
          taskFile,
          meta: null,
          args,
          target: 'run',
        };
        const gateResult = taskGateChain(runtime, taskRoot).run(gateContext);
        if (!gateResult.ok) throw spawnError(gateResult.code, gateResult.message);
        taskMeta = gateContext.meta || null;
        /* 0384: расхождение приёмщика — заметка контракта, одно поле записи на прогон. */
        acceptorNote = gateResult.notes.contract || '';
        /* 0383: факт «префлайт недоступен» — заметка префлайта, тоже одно поле. */
        preflightNote = gateResult.notes.preflight || '';
      }
      /* 0383: поле записи прогона; пусто — префлайт ответил, писать нечего. */
      const preflightFields = preflightNote ? { preflight: preflightNote } : {};
      /* 0384: расхождение приёмщика — одно поле записи на прогон, а не строка на событие. */
      const acceptorFields = acceptorNote ? { acceptorConsistency: acceptorNote } : {};
      /*
       * Каталог проверяется в плане, до старта: неизвестный провайдер или модель
       * отказывают с именами, а не всплывают падением уже запущенного агента.
       * Недоступная служба llm каталога не даёт — план работает как раньше.
       */
      /* 0305: ожидающий запуск собирает спеку тем же планом и тем же документом, что спавн. */
      const anchorsDoc = readAnchorsDoc(rootSelection.root).doc || null;
      const routeResolver = routeResolverOf(runtime);
      let plan = routeResolver.resolveNodePlan(payload.graph, args && args.node, {
        catalog: await routeResolver.readSpawnCatalog(),
        anchorsDoc,
      });
      if (!plan.ok) throw spawnError(plan.code, plan.message);
      plan = withNodeKind(plan, payload.graph);
      /* 0202: ожидающий запуск идёт через тот же гейт пресетов, до активации. */
      const presetCheck = presetGateCheck(payload.graph, rootSelection.root, args, plan.node);
      if (presetCheck.errors.length > 0) throw presetGateRefusal(presetCheck);

      /* 0179: предмет запуска — как у спавна: task/object/report, у приёмщика verdict. */
      const taskFields = taskFactsOf(runtime, rootSelection.root).taskRunFields(payload.graph, taskMeta, taskFile, plan.node);
      const refreshTaskFields = () => {
        try {
          return taskFactsOf(runtime, rootSelection.root).taskRunFields(payload.graph, taskMeta, taskFile, plan.node) || taskFields || {};
        } catch {
          return taskFields || {};
        }
      };

      if (plan.preset) {
        if (!provider.capabilities || provider.capabilities.agentPreset !== true) {
          throw spawnError('spawn-unavailable',
            'провайдер «' + providerName + '» не умеет agentPreset: пресет узла не передать');
        }
        const presets = typeof getAgentPresets === 'function' ? getAgentPresets() : null;
        if (!presets || typeof presets.resolve !== 'function') {
          throw spawnError('preset-unavailable',
            'узел «' + plan.node + '» требует пресет «' + plan.preset + '», но служба agentPresets не подключена');
        }
        try {
          const resolved = await presets.resolve(plan.preset);
          if (resolved && resolved.broken) {
            throw spawnError('preset-broken',
              'пресет «' + plan.preset + '» у узла «' + plan.node + '» не активируется: '
                + (typeof resolved.broken === 'string' ? resolved.broken : JSON.stringify(resolved.broken)));
          }
        } catch (error) {
          if (error && (error.code === 'preset-broken' || error.code === 'preset-unavailable' || error.code === 'unknown-preset')) throw error;
          throw spawnError('unknown-preset',
            'пресета «' + plan.preset + '» нет в DSH. Исправьте agentPreset в structure/*.json или объявите пресет.');
        }
      }

      /*
       * 0197: та же дисциплина обмена, что у спавна. project_graph_run тоже
       * активирует агента, поэтому незакрытый report-результат предыдущего
       * планового прогона запрещает запуск и здесь: отказ edge-obligation,
       * error-запись, startActivation не вызывается.
       */
      const gateErrors = edgeGateErrors(runtime, rootSelection.root, payload.graph, plan.node);
      if (gateErrors.length > 0) {
        const gateBranchId = exec && typeof exec.branchId === 'string' ? exec.branchId : undefined;
        noteRun(runtime, {
          root: rootSelection.root,
          node: plan.node,
          state: 'error',
          since: nextSince(),
          finishedAt: Date.now(),
          ...(taskFields || {}),
          ...preflightFields,
          ...(gateBranchId ? { branchId: gateBranchId } : {}),
          message: 'edge-obligation: ' + gateErrors.join('; '),
        });
        throw spawnError('edge-obligation',
          gateErrors.map((line) => line.replace(/^edge-obligation:\s*/u, '')).join('; '));
      }

      /*
       * 0136: та же дисциплина узла, что и у спавна. Ожидающий вызов не умеет
       * ждать очередь (у queued задачи нет сессии, а run обязан вернуть
       * результат), поэтому при режиме queue занятость — отказ с советом.
       */
      checkNodeConcurrency(runtime, rootSelection.root, plan, { via: 'run' });

      /* 0288: тот же маршрут через DSH, что у спавна, — до создания сессии. */
      const llm = typeof runtime.getLlm === 'function' ? runtime.getLlm() : null;
      const route = await assertRouteAvailable(llm, {
        provider: plan.provider,
        model: plan.model,
        reasoningEffort: plan.reasoningEffort,
      }, exec.signal);
      plan = { ...plan, provider: route.provider, model: route.model, reasoningEffort: route.reasoningEffort };

      let maxDepth;
      if (typeof subagents.resolveMaxDepth === 'function') {
        maxDepth = subagents.resolveMaxDepth(config.maxDepth === undefined ? DEFAULT_MAX_DEPTH : config.maxDepth);
      }
      const runId = newRunId();
      plan = { ...plan, cwd: rootSelection.root, protectedRoots: protectedRootsOf(runtime) };
      /* 0752: тот же явный пресет ребёнку, что и у спавна: узел важнее родителя. */
      const explicitPreset = plan.preset || ((provider.capabilities && provider.capabilities.agentPreset === true) ? agentPresetOf(parent) : '');
      const request = {
        /*
         * The child works in the workspace that declares the node, not in the
         * caller's directory: otherwise a structure of project B started from a
         * session of project A would read and write A's files while claiming to
         * run B's node.
         */
        cwd: rootSelection.root,
        /* 0287: хост ждёт части сообщения (массив), а не строку. */
        prompt: promptWithRunId(String(args.prompt), runId, plan),
        parent,
        agentOptions: {
          provider: plan.provider,
          model: plan.model,
          ...(plan.reasoningEffort ? { reasoningEffort: plan.reasoningEffort } : {}),
        },
        ...(explicitPreset ? { agentPreset: explicitPreset } : {}),
        ...(maxDepth !== undefined ? { maxDepth } : {}),
      };
      /* 0404: тот же наблюдатель прогона, что у спавна. */
      const watcher = new RunWatcher(runtime);
      const since = nextSince();
      /* A branch tags every step, so the panel can group them later. */
      const branchId = exec && typeof exec.branchId === 'string' ? exec.branchId : undefined;
      const note = (fields) => {
        const row = { ...(taskFields || {}), ...preflightFields, ...acceptorFields, ...fields };
        return noteRun(runtime, branchId ? { ...row, branchId } : row);
      };
      note({ root: rootSelection.root, node: plan.node, state: 'running', since, childId: undefined });
      let activation;
      try {
        activation = await subagents.startActivation({
          provider: providerName,
          label: (plan.role ? plan.role + ': ' : '') + plan.node,
          /* 0287: хост читает родителя, задачу и маршрут из spec; request оставлен для старого пути. */
          parent,
          cwd: request.cwd,
          prompt: request.prompt,
          ...(request.agentPreset ? { agentPreset: request.agentPreset } : {}),
          ...(request.agentOptions ? { agentOptions: request.agentOptions } : {}),
          ...(maxDepth !== undefined ? { maxDepth } : {}),
          signal: exec.signal,
          delivery: 'caller',
        });
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        /* Активация не вернула childId: started пустой, settled — отказ (0101). */
        watcher.started({
          root: rootSelection.root,
          runId,
          ...taskFactsOf(runtime, rootSelection.root).launchTaskFields(taskFields, taskArg),
          node: plan.node,
          childId: '',
          provider: plan.provider,
          model: plan.model,
        });
        watcher.settled({
          root: rootSelection.root,
          runId,
          ok: false,
          errorCode: (error && error.code) || 'activation-error',
        });
        note({ root: rootSelection.root, node: plan.node, state: 'error', since, finishedAt: Date.now(), message });
        throw error;
      }
      /*
       * started с childId — сразу после активации, до ожидания результата:
       * append-only строку нельзя переписать, а контроль C1 требует session id.
       */
      watcher.started({
        root: rootSelection.root,
        runId,
        ...taskFactsOf(runtime, rootSelection.root).launchTaskFields(taskFields, taskArg),
        node: plan.node,
        childId: activation && activation.childId,
        provider: plan.provider,
        model: plan.model,
      });
      note({ root: rootSelection.root, node: plan.node, state: 'running', since, childId: activation && activation.childId });
      const childErrorOf = captureChildError(activation, runtime);
      const timeoutMs = clampTimeout(args && args.timeoutMs, clampTimeout(config.runTimeoutMs, 10 * 60 * 1000));
      const marker = { timeout: true };
      let timer;
      const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(marker), timeoutMs); });
      try {
        const settled = await Promise.race([
          activation && activation.result ? activation.result : Promise.resolve({ output: [], stopReason: 'error' }),
          timeout,
        ]);
        if (settled === marker) {
          try { await activation.dispose(); } catch { /* cancellation is best effort */ }
          watcher.settled({ root: rootSelection.root, runId, ok: false, errorCode: 'timeout' });
          note({ root: rootSelection.root, node: plan.node, state: 'error', since, finishedAt: Date.now(), childId: activation && activation.childId, ...refreshTaskFields(), message: 'истекло ожидание ' + timeoutMs + ' мс' });
          return {
            node: plan.node,
            childId: activation && activation.childId,
            status: 'timeout',
            error: 'истекло ожидание ' + timeoutMs + ' мс',
            durationMs: Date.now() - since,
            provider: plan.provider,
            model: plan.model,
            ...(plan.preset ? { preset: plan.preset } : {}),
          };
        }
        const output = resultText(settled);
        const failed = Boolean(settled && settled.stopReason === 'error');
        /* 0288: причина ошибки ребёнка — из его события agent/error, если хост её не передал. */
        const childError = failed ? (childErrorOf() || '') : '';
        const runStopReason = settled && settled.stopReason ? String(settled.stopReason) : '';
        watcher.settled({
          root: rootSelection.root,
          runId,
          ok: !failed,
          errorCode: failed ? 'agent-error' : '',
          ...(failed ? { stopReason: runStopReason || 'error', message: output || childError || 'агент завершился с ошибкой' } : {}),
        });
        note({
          root: rootSelection.root,
          node: plan.node,
          state: failed ? 'error' : 'done',
          since,
          finishedAt: Date.now(),
          childId: activation && activation.childId,
          ...refreshTaskFields(),
          ...(failed ? { message: output || childError || 'агент завершился с ошибкой', stopReason: runStopReason || 'error' } : {}),
        });
        return {
          node: plan.node,
          childId: activation && activation.childId,
          status: failed ? 'error' : 'ok',
          ...(output ? { output } : {}),
          ...(failed ? { error: output || childError || 'агент завершился с ошибкой' } : {}),
          ...(settled && settled.stopReason ? { stopReason: String(settled.stopReason) } : {}),
          durationMs: Date.now() - since,
          provider: plan.provider,
          model: plan.model,
          ...(plan.preset ? { preset: plan.preset } : {}),
        };
      } catch (error) {
        const message = error && error.message ? error.message : String(error);
        watcher.settled({ root: rootSelection.root, runId, ok: false, errorCode: (error && error.code) || 'run-error' });
        note({ root: rootSelection.root, node: plan.node, state: 'error', since, finishedAt: Date.now(), childId: activation && activation.childId, ...refreshTaskFields(), message });
        return {
          node: plan.node,
          childId: activation && activation.childId,
          status: 'error',
          error: message,
          durationMs: Date.now() - since,
          provider: plan.provider,
          model: plan.model,
          ...(plan.preset ? { preset: plan.preset } : {}),
        };
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function registerRunTool(ctx, runtime, config) {
  if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') {
    throw new Error(RUN_TOOL_NAME + ': tools service is not available');
  }
  /*
   * 0404: пара инструментов на одном входе — запуск с ожиданием и ожидание по
   * childId. Имя экспорта и сигнатура прежние, lib/index.js не меняется.
   */
  const runTool = ctx.tools.register(createRunTool({
    runtime,
    config,
    getSubagents: () => ctx.subagents,
    getAgentPresets: () => {
      try { return ctx.get ? ctx.get('agentPresets') : null; } catch { return null; }
    },
  }));
  ctx.tools.register(createWaitTool({ runtime, config }));
  return runTool;
}

/** Register the tool on a context that already carries `tools` and `subagents`. */
export function registerSpawnTool(ctx, runtime, config, hooks = {}) {
  if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') {
    throw new Error(SPAWN_TOOL_NAME + ': tools service is not available');
  }
  const definition = createSpawnTool({
    runtime,
    config,
    getSubagents: () => ctx.subagents,
    getAgentPresets: () => {
      try {
        return ctx.get ? ctx.get('agentPresets') : null;
      } catch {
        return null;
      }
    },
    /* 0139: известные провайдеры рантайма; хост без llm передаёт undefined. */
    getKnownProviders: hooks.getKnownProviders,
    /*
     * 0138: проба фактического cwd ребёнка. Не передана — createSpawnTool берёт
     * умолчание (readSessionCwd), поэтому хост без кэша сессий не ломается.
     */
    probeCwd: hooks.probeCwd,
    /*
     * 0142: создание служебной сессии в корне узла. Не передано — известный
     * чужой cwd родителя даёт честный отказ root-mismatch (0138).
     */
    createAgent: hooks.createAgent,
    /*
     * 0161: предусловие запуска — валидатор структуры. lib/index.js передаёт
     * хук с настройками (forceModelCheck, knownProviders); хост без него
     * работает как раньше.
     */
    validateStructure: hooks.validateStructure,
  });
  return ctx.tools.register(definition);
}
