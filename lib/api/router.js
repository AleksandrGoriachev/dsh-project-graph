/**
 * HTTP-обработчик панели (задание 0611): createWebHandler и помощники ответа.
 *
 * Перенесено из lib/api.js дословно: тот же loopback-запрос, тот же префикс,
 * те же маршруты, коды и тексты ответов. api.js остаётся проводкой и
 * сохраняет публичный экспорт createWebHandler — тот же объект функции.
 *
 * Домены, вынесенные ранее (узлы, документ структуры, сохранения, модели,
 * обмен, обновления, якоря, рут), модуль импортирует напрямую. То, что осталось
 * в api.js (selectRoot, стартовая структура, раскладка, папка, связь и
 * приватные помощники обмена), приходит регистрацией setRouterDeps при
 * загрузке — до первого вызова обработчика.
 *
 * Панельные чтения живут в lib/api/router-panel.js: диспетчер зовёт их одной
 * проверкой, а тела веток не меняются.
 */
import fs from 'node:fs';
import path from 'node:path';

import { readGraph } from '../api-shared.js';
import { handleAnchorsRoutes } from '../api-anchors.js';
import { checkNode } from '../node-check.js';
import { handleReleaseRoutes } from '../api-release.js';
import {
  availabilityVerifier, catalogRefusal, checkModelAvailability, nodeAvailabilityVerdict,
  plannedNodeRoute, readModelCatalog,
} from './model-routes.js';
import { addNode, removeNode, updateNode } from './nodes.js';
import { buildStructure, checkDraft } from './structure-doc.js';
import { saveExchangeParticipants, saveSchedule, saveSessionBinding, setAnchorsMaxAgeDays } from './saves.js';
import {
  pathInsideRoot, readJsonBody, readLiveAgentRows, readSessionPins, rootMismatch,
  rootMismatchAnswer, samePath,
} from './runtime.js';
import { EXCHANGE_BODY_ROOT_ROUTES, EXCHANGE_POST_ROUTES, handleExchangeRoutes } from './exchange-routes.js';
import {
  handleNodeInstallPost,
  handleOwnerConsentPost,
  handlePanelRoutes,
  setPanelDeps,
} from './router-panel.js';
import { validateReport, projectBox } from '../report-evidence.js';
import { listRuns } from '../runs.js';
import {
  attributeSessions, bindSessions, mapLiveAgents, mapNodeActivity, mapRunActivity, readSessionActivity,
} from '../live.js';

/*
 * 0611: помощники api.js. Регистрация вместо импорта: модуль не тянет api.js,
 * цикла импортов нет. api.js импортирует этот модуль первым и регистрирует
 * зависимости при загрузке — до первого вызова createWebHandler.
 */
let routerDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setRouterDeps(deps) {
  routerDepsRecord = deps;
  /*
   * Панельный модуль получает своё из этой же регистрации: sendJson живёт
   * здесь, остальное api.js передал диспетчеру. Так у панели один источник
   * проводки и нет импорта api.js.
   */
  setPanelDeps({
    sendJson,
    selectRoot: deps.selectRoot,
    ensureWorkspaceStructure: deps.ensureWorkspaceStructure,
    attachExchangeReasons: deps.attachExchangeReasons,
  });
}

function routerDeps() {
  if (!routerDepsRecord) throw new Error('api/router: api.js не зарегистрировал помощников');
  return routerDepsRecord;
}

/*
 * Помощники api.js, на которые ссылаются контексты вынесенных маршрутов и тело
 * диспетчера: тонкие обёртки к регистрации. Так имена остаются теми же, что
 * были в api.js, а модуль по-прежнему не импортирует api.js.
 */
function selectRoot(runtime, requested) { return routerDeps().selectRoot(runtime, requested); }
function createStarterStructure(runtime, root, template) {
  return routerDeps().createStarterStructure(runtime, root, template);
}
function editLink(runtime, root, query) { return routerDeps().editLink(runtime, root, query); }
function saveLayout(runtime, root, draft) { return routerDeps().saveLayout(runtime, root, draft); }
function saveFolder(runtime, root, action, draft) {
  return routerDeps().saveFolder(runtime, root, action, draft);
}
function exchangeMemberRows(runtime, root, folder) {
  return routerDeps().exchangeMemberRows(runtime, root, folder);
}
function exchangeSelfRow(runtime, root, folder, members) {
  return routerDeps().exchangeSelfRow(runtime, root, folder, members);
}
function exchangeUnresolvedWarnings(runtime, root, folder, members, self) {
  return routerDeps().exchangeUnresolvedWarnings(runtime, root, folder, members, self);
}
function letterPathKey(value) { return routerDeps().letterPathKey(value); }
function exchangeUnread(options) { return routerDeps().exchangeUnread(options); }
function closeExchangeRequest(options) { return routerDeps().closeExchangeRequest(options); }

/** Контекст панельных маршрутов: свои помощники api.js + реальные req/res. */
function panelRoutesContext({ runtime, req, res, url, rel, method }) {
  return { runtime, req, res, url, rel, method };
}

function sendJson(res, status, value) {
  const body = Buffer.from(JSON.stringify(value), 'utf8');
  if (res.writableEnded === true) return;
  if (typeof res.writeHead === 'function') {
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(body.length),
      'Cache-Control': 'no-store',
    });
  }
  if (typeof res.end === 'function') res.end(body);
}

function isLoopback(req) {
  const address = req && req.socket ? req.socket.remoteAddress : undefined;
  if (address === undefined || address === null || address.length === 0) return true;
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

/**
 * 0433: context для вынесенных маршрутов обмена. api.js отдаёт только своё:
 * sendJson, readJsonBody, selectRoot, внешний selection POST-ветки и приватные
 * помощники обмена. Чистые модули exchange, exchange-watch и obligations
 * новый модуль импортирует сам, поэтому в context их нет.
 */
function exchangeRoutesContext({ runtime, req, res, url, rel, method, selection }) {
  return {
    runtime, req, res, url, rel, method, selection,
    sendJson, readJsonBody, selectRoot,
    pathInsideRoot, samePath,
    exchangeMemberRows, exchangeSelfRow, exchangeUnresolvedWarnings, letterPathKey,
    exchangeUnread, closeExchangeRequest, saveExchangeParticipants,
  };
}

/**
 * 0586: context для вынесенных якорных маршрутов. api.js передаёт только своё:
 * ответчик JSON, чтение тела, выбор корня, сверку корней и период ревизии;
 * якорный домен и его хранилища новый модуль импортирует сам.
 */
function anchorsRoutesContext({ runtime, req, res, url, rel, method }) {
  return {
    runtime, req, res, url, rel, method,
    sendJson, readJsonBody, selectRoot, rootMismatch, rootMismatchAnswer,
    setAnchorsMaxAgeDays,
  };
}

/** The prefix route handler: pure wiring over {@link readGraph}. */
export function createWebHandler(runtime) {
  return async function handler(req, res) {
    const { API_PREFIX } = routerDeps();
    try {
      if (!isLoopback(req)) {
        sendJson(res, 403, { error: 'панель отвечает только локально' });
        return;
      }
      const method = String((req && req.method) || 'GET').toUpperCase();
      const url = new URL(String((req && req.url) || '/'), 'http://127.0.0.1');
      let rel = url.pathname;
      if (rel.startsWith(API_PREFIX)) rel = rel.slice(API_PREFIX.length);
      if (rel === '' ) rel = '/';
      rel = rel.replace(/\/+$/u, '') || '/';

      /*
       * 0586: маршруты якорей — в lib/api-anchors.js. Вызов стоит до прежнего
       * PUT-блока: для якорных путей порядок проверок не меняется, остальные
       * запросы проходят дальше без изменений.
       */
      if (await handleAnchorsRoutes(anchorsRoutesContext({
        runtime, req, res, url, rel, method,
      }))) return;

      /*
       * 0590: маршруты обновлений (проверка и установка workflow, обновление
       * структуры, проверка релиза) — в lib/api-release.js. Вызов стоит до
       * пропуска POST и выбора корня: эти маршруты отвечают раньше них, как и
       * прежде, а остальные запросы проходят дальше без изменений.
       */
      if (await handleReleaseRoutes({
        runtime, res, url, rel, method, sendJson,
      })) return;

      /* 0779: действия generic-панели установки — только host-сервисами. */
      if (await handleNodeInstallPost({
        runtime, req, res, rel, method, sendJson, readJsonBody,
      })) return;

      /* 0793: owner-consent grant|decline|revoke — host-действие владельца. */
      if (await handleOwnerConsentPost({
        runtime, req, res, rel, method, sendJson, readJsonBody,
      })) return;

      /*
       * 0291: доступность маршрута — проверка, а не запись: файл структуры не
       * меняется, поэтому GET. Панель спрашивает её при выборе модели и перед
       * сохранением; POST /api/node остаётся записью, как и было.
       */
      if (method === 'GET' && rel === '/api/node') {
        const action = url.searchParams.get('action') || '';
        if (action === 'check') {
          const answer = await nodeAvailabilityVerdict(
            runtime,
            url.searchParams.get('provider') || '',
            url.searchParams.get('model') || '',
          );
          sendJson(res, answer.status, answer.body);
          return;
        }
      }

      /*
       * 0704: GET /api/janitor-default удалён. Панель с 0702 подставляет
       * стабильную ссылку plugin:session-gc сама, ручку никто не вызывал;
       * неизвестный GET теперь доходит до общего 404.
       */

      if (method === 'POST') {
        if (rel !== '/api/init' && rel !== '/api/link' && rel !== '/api/node' && rel !== '/api/layout'
          && rel !== '/api/node/check'
          && rel !== '/api/schedule' && rel !== '/api/session'
          && !EXCHANGE_POST_ROUTES.includes(rel)
          && rel !== '/api/check'
          && rel !== '/api/build' && rel !== '/api/folder' && rel !== '/api/report-check') {
          sendJson(res, 405, {
            error: 'панель пишет только структуру: метод ' + method + ' не поддерживается',
            fix: 'Доступны стартовая структура, проверка и сборка графа, связь, узел, папка обмена и раскладка.',
          });
          return;
        }

        /*
         * The layout route carries its own root in the body (the canvas belongs to
         * the selected project), so the query-only gate must not run first: with an
         * empty roots list it refused before the body was even read.
         */
        const selection = selectRoot(runtime, url.searchParams.get('root'));
        /*
         * Canvas routes carry their root in the body, so a query-less request is not
         * fatal there: the body root is checked in its own branch below.
         */
        const bodyRootRoute = rel === '/api/layout' || rel === '/api/schedule' || rel === '/api/session'
          || EXCHANGE_BODY_ROOT_ROUTES.includes(rel);
        if (!bodyRootRoute && !selection.root) {
          sendJson(res, 400, {
            error: selection.error,
            fix: 'Добавьте абсолютный путь проекта в roots (cordis.patch.yml) и перезагрузите плагин.',
          });
          return;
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
          return;
        }
        /*
         * 0433: маршруты обмена (mark/wake/close/участники) — в
         * lib/api/exchange-routes.js. Вызов стоит на месте прежней группы,
         * поэтому порядок проверок диспетчера не меняется.
         */
        if (await handleExchangeRoutes(exchangeRoutesContext({
          runtime, req, res, url, rel, method, selection,
        }))) return;

        if (rel === '/api/init') {
          const template = url.searchParams.get('template') || 'hierarchy';
          const created = createStarterStructure(runtime, selection.root, template);
          if (!created.ok) {
            sendJson(res, created.status, { error: created.error, fix: created.fix });
            return;
          }
          sendJson(res, 201, {
            ok: true,
            created: created.created,
            template: created.template,
            plugin: runtime.plugin,
            ...(await readGraph(runtime, selection.root)),
          });
          return;
        }
        /*
         * Доказательный отчёт шага (CONTRACT-report-evidence v1): маршрут зовёт тот
         * же модуль, что и приёмочная проверка. Отказ — 422 с code/message/missing/fix,
         * чтобы панель показала не «нельзя», а что именно дописать.
         */
        if (rel === '/api/report-check') {
          let text;
          try {
            text = await readJsonBody(req);
          } catch (error) {
            sendJson(res, error && error.status ? error.status : 400, {
              error: error && error.message ? error.message : 'не удалось прочитать тело запроса',
              fix: 'Передайте { file: "docs/tasks/<id>/report.<node>.json" } одним JSON-объектом: ящик и часы берутся из проекта.',
            });
            return;
          }
          let draft;
          try {
            draft = JSON.parse(text || '{}');
          } catch (error) {
            sendJson(res, 400, {
              error: 'тело проверки отчёта не разбирается как JSON: ' + (error && error.message ? error.message : 'ошибка'),
              fix: 'Передайте { file: "docs/tasks/<id>/report.<node>.json" }.',
            });
            return;
          }
          /*
           * The clock and the box belong to the runtime, not to the request. A body
           * that could move either one would let the caller pass exactly the check
           * the acceptance check would fail: P-10 would accept a future report and
           * P-5 would look at an empty box instead of the project's letters.
           * draft.now and draft.box are therefore read but never used; the box is
           * the one the project declares in its structure, the clock is Date.now().
           */
          const checked = validateReport({
            root: selection.root,
            file: draft && typeof draft.file === 'string' ? draft.file : '',
            box: projectBox(selection.root, runtime.structureDir) || undefined,
          });
          if (!checked.ok) {
            sendJson(res, 422, {
              ok: false,
              code: checked.code,
              message: checked.message,
              missing: checked.missing,
              fix: checked.fix,
            });
            return;
          }
          sendJson(res, 200, { ok: true });
          return;
        }
        /*
         * The canvas layout: the only route that writes x/y, and only next to
         * the declaration of an existing node. The body carries its own root, so
         * the request cannot write a node of one project into the panel's
         * default one; selectRoot still refuses anything outside the list.
         */
        if (rel === '/api/layout') {
          let text;
          try {
            text = await readJsonBody(req);
          } catch (error) {
            sendJson(res, error && error.status ? error.status : 400, {
              error: error && error.message ? error.message : 'не удалось прочитать тело запроса',
              fix: 'Передайте раскладку одним JSON-объектом: { root, positions: { nodeId: { x, y } } }.',
            });
            return;
          }
          let draft;
          try {
            draft = JSON.parse(text || '{}');
          } catch (error) {
            sendJson(res, 400, {
              error: 'раскладка не разбирается как JSON: ' + (error && error.message ? error.message : 'ошибка'),
              fix: 'Проверьте кавычки и запятые в JSON.',
            });
            return;
          }
          const requested = draft && typeof draft.root === 'string' && draft.root.trim()
            ? draft.root.trim()
            : selection.root;
          const choice = selectRoot(runtime, requested);
          if (!choice.root) {
            sendJson(res, 400, {
              error: choice.error,
              fix: 'Передайте корень проекта из списка панели: раскладка пишется только в свой проект.',
            });
            return;
          }
          const saved = saveLayout(runtime, choice.root, draft);
          if (saved.status !== 200) {
            sendJson(res, saved.status, { error: saved.error, fix: saved.fix });
            return;
          }
          sendJson(res, 200, saved);
          return;
        }
        if (rel === '/api/session') {
          let text;
          try {
            text = await readJsonBody(req);
          } catch (error) {
            sendJson(res, 400, { error: 'не удалось прочитать тело привязки', fix: 'Передайте { root, node, session }.' });
            return;
          }
          let draft;
          try {
            draft = JSON.parse(text || '{}');
          } catch {
            sendJson(res, 400, { error: 'привязка не разбирается как JSON', fix: 'Проверьте кавычки и запятые.' });
            return;
          }
          const requested = draft && typeof draft.root === 'string' && draft.root.trim() ? draft.root.trim() : selection.root;
          const choice = selectRoot(runtime, requested);
          if (!choice.root) {
            sendJson(res, 400, { error: choice.error, fix: 'Передайте корень проекта из списка панели.' });
            return;
          }
          const saved = saveSessionBinding(runtime, choice.root, draft);
          if (saved.status !== 200) {
            sendJson(res, saved.status, { error: saved.error, fix: saved.fix });
            return;
          }
          sendJson(res, 200, saved);
          return;
        }
        if (rel === '/api/schedule') {
          let text;
          try {
            text = await readJsonBody(req);
          } catch (error) {
            sendJson(res, error && error.status ? error.status : 400, {
              error: error && error.message ? error.message : 'не удалось прочитать тело запроса',
              fix: 'Передайте { root, node, at: "HH:MM" } одним JSON-объектом.',
            });
            return;
          }
          let draft;
          try {
            draft = JSON.parse(text || '{}');
          } catch (error) {
            sendJson(res, 400, { error: 'расписание не разбирается как JSON', fix: 'Проверьте кавычки и запятые в JSON.' });
            return;
          }
          const requested = draft && typeof draft.root === 'string' && draft.root.trim() ? draft.root.trim() : selection.root;
          const choice = selectRoot(runtime, requested);
          if (!choice.root) {
            sendJson(res, 400, { error: choice.error, fix: 'Передайте корень проекта из списка панели: расписание правится только в своём проекте.' });
            return;
          }
          const saved = saveSchedule(runtime, choice.root, draft);
          if (saved.status !== 200) {
            sendJson(res, saved.status, { error: saved.error, fix: saved.fix });
            return;
          }
          sendJson(res, 200, saved);
          return;
        }
        /* 0685: проверка узла до эксплуатации — POST /api/node/check. Тело { node } — id объявленного
         * узла (или карточка с id). Маршрут ничего не пишет, разбор тела — как у сохранения (те же 400),
         * ответ — { verdict, checks }; негодный узел — 400 с вердиктом fail. */
        if (rel === '/api/node/check') {
          let text;
          try { text = await readJsonBody(req); } catch (error) { sendJson(res, error && error.status ? error.status : 400, { error: error && error.message ? error.message : 'не удалось прочитать тело запроса', fix: 'Передайте { "node": "worker-1" } одним JSON-объектом.' }); return; }
          let draft;
          try { draft = JSON.parse(text || '{}'); } catch (error) { sendJson(res, 400, { error: 'узел не разбирается как JSON: ' + (error && error.message ? error.message : 'ошибка'), fix: 'Проверьте кавычки и запятые в JSON.' }); return; }
          const wanted = draft && typeof draft === 'object' && !Array.isArray(draft) ? draft.node : undefined;
          const id = typeof wanted === 'string' ? wanted.trim() : (wanted && typeof wanted === 'object' && !Array.isArray(wanted) && typeof wanted.id === 'string' ? wanted.id.trim() : '');
          if (!id) { sendJson(res, 400, { error: 'не указан узел для изменения', fix: 'Передайте { "node": "worker-1" } — id узла из structure/*.json.' }); return; }
          const current = readGraph(runtime, selection.root);
          const declaration = ((current && current.graph && current.graph.nodes) || []).find((item) => item && item.id === id) || null;
          if (!declaration) { sendJson(res, 404, { error: 'узла «' + id + '» нет в структуре', fix: 'Обновите панель: возможно, узел уже удалён или переименован.' }); return; }
          const report = checkNode({ node: declaration, graph: current.graph });
          if (report.verdict === 'fail') {
            const broken = report.checks.filter((item) => item && item.level === 'fail');
            sendJson(res, 400, { verdict: report.verdict, checks: report.checks, error: 'узел «' + id + '» не годен к эксплуатации: ' + broken.length + (broken.length === 1 ? ' причина' : ' причин'), fix: (broken[0] && broken[0].fix) || 'Исправьте находки проверки и повторите.' });
            return;
          }
          sendJson(res, 200, report); return;
        }
        if (rel === '/api/node') {
          let text;
          try {
            text = await readJsonBody(req);
          } catch (error) {
            sendJson(res, error && error.status ? error.status : 400, {
              error: error && error.message ? error.message : 'не удалось прочитать тело запроса',
              fix: 'Передайте узел одним JSON-объектом: { "id": "..." }.',
            });
            return;
          }
          let draft;
          try {
            draft = JSON.parse(text || '{}');
          } catch (error) {
            sendJson(res, 400, {
              error: 'узел не разбирается как JSON: ' + (error && error.message ? error.message : 'ошибка'),
              fix: 'Проверьте кавычки и запятые в JSON.',
            });
            return;
          }
          const action = url.searchParams.get('action') || 'add';
          if (action !== 'add' && action !== 'update' && action !== 'remove' && action !== 'check') {
            sendJson(res, 400, {
              error: 'действие узла должно быть add, update, remove или check',
              fix: 'Передайте action=add, action=update, action=remove или action=check.',
            });
            return;
          }
          /* Удаление — своё действие: узел и все его связи уходят одним заданием. */
          if (action === 'remove') {
            const removed = removeNode(runtime, selection.root, draft);
            if (removed.status !== 200) {
              sendJson(res, removed.status, { error: removed.error, fix: removed.fix });
              return;
            }
            sendJson(res, 200, { ok: true, removed: removed.removed, file: removed.file, edges: removed.edges });
            return;
          }
          /*
           * 0291: та же проверка доступности телом запроса, без записи. Панель
           * берёт GET-ветвь (проверка — чтение); POST оставлен клиентам, которые
           * передают пару телом.
           */
          if (action === 'check') {
            const source = draft && typeof draft === 'object' && !Array.isArray(draft) ? draft : {};
            const answer = await nodeAvailabilityVerdict(runtime, source.provider, source.model);
            sendJson(res, answer.status, answer.body);
            return;
          }
          /*
           * 0291: маршрут проверяется ДО записи в два шага, и это разные вещи.
           * Каталог отвечает «кто объявлен», служба llm — «кого DSH обслужит»:
           * модель из списка ещё не значит, что узел запустится. Поэтому
           * add/update без успешной проверки доступности не доходят до файла.
           */
          const beforeWrite = readGraph(runtime, selection.root);
          const wanted = plannedNodeRoute(action === 'update' ? 'update' : 'add', beforeWrite, draft);
          /*
           * Сначала каталог: отказ маршрута (provider-missing, model-missing,
           * catalog-unavailable) приходит с кодом, чтобы панель показала не
           * «нельзя», а что именно выбрано и что доступно. Доступность
           * спрашивается только о паре, которую каталог уже принял.
           */
          const catalog = await readModelCatalog(runtime);
          const catalogRefused = catalogRefusal(runtime, wanted, catalog);
          if (catalogRefused) {
            sendJson(res, catalogRefused.status, {
              ok: false,
              code: catalogRefused.code,
              error: catalogRefused.error,
              fix: catalogRefused.fix,
            });
            return;
          }
          /*
           * Доступность спрашивается у службы, которая умеет её проверить:
           * отказ службы — 400 без записи, а стенд без resolveCallConfig
           * остаётся при своём проверенном каталоге (verified:false в check).
           */
          if ((wanted.provider || wanted.model) && availabilityVerifier(runtime).canVerify) {
            const availability = await checkModelAvailability(runtime, wanted.provider, wanted.model);
            if (!availability.ok) {
              sendJson(res, 400, {
                ok: false,
                code: availability.code,
                error: availability.error,
                fix: availability.fix,
              });
              return;
            }
          }
          const result = action === 'update'
            ? updateNode(runtime, selection.root, draft, { catalog })
            : addNode(runtime, selection.root, draft, { catalog });
          if (result.status !== 200) {
            sendJson(res, result.status, {
              ok: false,
              ...(result.code ? { code: result.code } : {}),
              error: result.error,
              fix: result.fix,
            });
            return;
          }
          /*
           * 0346: предупреждение о невыполнимой привязке — добавка к ответу,
           * прежние ok/file/node не меняются.
           */
          sendJson(res, action === 'update' ? 200 : 201, {
            ok: true,
            file: result.file,
            node: result.node,
            ...(result.anchorsWarning ? { anchorsWarning: result.anchorsWarning } : {}),
          });
          return;
        }
        /*
         * Папка обмена: создание, правка, удаление и ревизия контракта. Корень
         * проекта берётся из запроса или из тела (абсолютный путь), а поля самой
         * папки — из тела: box.root у папки значит «shared/workspace», не путь.
         */
        if (rel === '/api/folder') {
          let text;
          try {
            text = await readJsonBody(req);
          } catch (error) {
            sendJson(res, error && error.status ? error.status : 400, {
              error: error && error.message ? error.message : 'не удалось прочитать тело запроса',
              fix: 'Передайте папку одним JSON-объектом: { id, box, exchange, participants, orchestrator }.',
            });
            return;
          }
          let draft;
          try {
            draft = JSON.parse(text || '{}');
          } catch (error) {
            sendJson(res, 400, {
              error: 'папка не разбирается как JSON: ' + (error && error.message ? error.message : 'ошибка'),
              fix: 'Проверьте кавычки и запятые в JSON.',
            });
            return;
          }
          if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
            sendJson(res, 400, { error: 'папка должна быть JSON-объектом', fix: 'Передайте { id, box, participants, orchestrator }.' });
            return;
          }
          const action = url.searchParams.get('action') || 'add';
          if (action !== 'add' && action !== 'update' && action !== 'remove' && action !== 'contract'
            && action !== 'accept' && action !== 'disconnect' && action !== 'join' && action !== 'decline') {
            sendJson(res, 400, {
              error: 'действие папки должно быть add, update, remove, contract, accept, disconnect, join или decline',
              fix: 'Передайте action=add, action=update, action=remove, action=contract, action=accept, action=disconnect, action=join или action=decline.',
            });
            return;
          }
          const declaredRoot = typeof draft.root === 'string' && draft.root.trim() && path.isAbsolute(draft.root.trim())
            ? draft.root.trim()
            : selection.root;
          const choice = selectRoot(runtime, declaredRoot);
          if (!choice.root) {
            sendJson(res, 400, { error: choice.error, fix: 'Передайте корень проекта из списка панели: папка пишется только в свой проект.' });
            return;
          }
          const saved = saveFolder(runtime, choice.root, action, draft);
          if (saved.status !== 200) {
            /*
             * Отказ участника несёт не только рецепт: similar — похожие метки
             * реестра, free — свободное имя контракта, label — виновника.
             * Панель показывает их человеку, а проверка читает тело.
             */
            sendJson(res, saved.status, {
              error: saved.error,
              fix: saved.fix,
              ...(saved.code ? { code: saved.code } : {}),
              ...(saved.reason ? { reason: saved.reason } : {}),
              ...(Array.isArray(saved.freeIds) ? { freeIds: saved.freeIds } : {}),
              ...(Array.isArray(saved.similar) ? { similar: saved.similar } : {}),
              ...(saved.label ? { label: saved.label } : {}),
              ...(saved.initiator ? { initiator: saved.initiator } : {}),
              ...(Array.isArray(saved.unresolved) ? { unresolved: saved.unresolved } : {}),
              ...(saved.free ? { free: saved.free } : {}),
            });
            return;
          }
          sendJson(res, 200, { ...saved, action });
          return;
        }
        if (rel === '/api/check' || rel === '/api/build') {
          let text;
          try {
            text = await readJsonBody(req);
          } catch (error) {
            sendJson(res, error && error.status ? error.status : 400, {
              error: error && error.message ? error.message : 'не удалось прочитать тело запроса',
              fix: 'Передайте граф одним JSON-объектом.',
            });
            return;
          }
          let draft;
          try {
            draft = JSON.parse(text);
          } catch (error) {
            sendJson(res, 400, {
              error: 'граф не разбирается как JSON: ' + (error && error.message ? error.message : 'ошибка'),
              fix: 'Проверьте кавычки и запятые в JSON.',
            });
            return;
          }
          if (rel === '/api/check') {
            const checked = await checkDraft(runtime, draft);
            sendJson(res, 200, checked);
            return;
          }
          const built = await buildStructure(runtime, selection.root, draft, url.searchParams.get('overwrite') === 'true');
          if (built.status !== 200) {
            sendJson(res, built.status, {
              error: built.error,
              fix: built.fix,
              ...(built.details ? { details: built.details } : {}),
            });
            return;
          }
          sendJson(res, 200, { ok: true, file: built.file, ...built });
          return;
        }
        const result = editLink(runtime, selection.root, {
          action: url.searchParams.get('action'),
          from: url.searchParams.get('from'),
          to: url.searchParams.get('to'),
          kind: url.searchParams.get('kind'),
        });
        if (result.status !== 200) {
          sendJson(res, result.status, { error: result.error, fix: result.fix });
          return;
        }
        sendJson(res, 200, { ok: true, file: result.file, action: result.action });
        return;
      }

      if (method !== 'GET' && method !== 'HEAD') {
        sendJson(res, 405, {
          error: 'панель не поддерживает метод ' + method,
          fix: 'Панель читает структуру, создаёт стартовую и меняет связи; остальное — вручную.',
        });
        return;
      }

      /*
       * 0611: панельные GET-маршруты — в lib/api/router-panel.js. Вызов стоит
       * на месте первой из них: дальше диспетчер проверяет только свои ветки
       * (живые агенты и обмен), поэтому порядок для каждого пути прежний.
       */
      if (await handlePanelRoutes(panelRoutesContext({
        runtime, req, res, url, rel, method,
      }))) return;

      /*
       * Live agents of the host, mapped onto this project's nodes.
       *
       * The open session sees only its own children; an agent started from another
       * session or workspace is alive too. The route reads them from ctx.agents and
       * matches each one by cwd and label. A missing service is not an error: the
       * panel gets an empty list with a recipe and keeps working.
       */
      if (rel === '/api/live') {
        const selection = selectRoot(runtime, url.searchParams.get('root'));
        if (!selection.root) {
          sendJson(res, 400, {
            error: selection.error,
            fix: 'Передайте абсолютный root из списка проектов панели.',
          });
          return;
        }
        let nodes = [];
        let folders = [];
        try {
          const graphPayload = readGraph(runtime, selection.root);
          nodes = (graphPayload.graph && graphPayload.graph.nodes) || [];
          folders = (graphPayload.graph && graphPayload.graph.folders) || [];
        } catch {
          nodes = [];
          folders = [];
        }
        const live = await readLiveAgentRows(runtime);
        /*
         * The agent service is the primary source, but in some host builds it hands
         * the plugin nothing. Sessions on disk are the second source: a recently
         * written journal proves work is happening here even when no agent is
         * visible, and the binding already knows which node that session works on.
         */
        const sessions = readSessionActivity(selection.root,
          typeof runtime.sessionsDir === 'string' && runtime.sessionsDir.trim() ? { sessionsDir: runtime.sessionsDir } : {});
        /*
         * The run journal is the third source, and the only one that names the node
         * actually working: the tools write { node, state: 'running', root, since }
         * when they start, so a running record of this root is an exact fact of the
         * run. Reading it must never fail the route: a broken store is no evidence,
         * not a 500.
         */
        let runs = [];
        try {
          runs = listRuns(runtime, selection.root);
        } catch {
          runs = [];
        }
        const sample = live.agents.length > 0
          ? Object.fromEntries(Object.entries(live.agents[0]).filter(([key]) => ['id', 'cwd', 'state', 'label', 'title', 'role'].includes(key)))
          : null;
        /*
         * Who works on which node is a projection, not a declaration: the route
         * computes it from the sessions and the pins on every call, so the panel
         * never writes the answer into structure/*.json. Pins are read from the
         * profile file; a missing or broken file is an empty map with a reason,
         * never an exception on the route.
         */
        const pinState = readSessionPins(runtime);
        const pinReport = {
          file: pinState.file,
          count: pinState.count,
          ...(pinState.error ? { error: pinState.error } : {}),
        };
        const mapped = live.available
          ? mapLiveAgents(live.agents, selection.root, nodes)
          : { agents: [], active: [], unknown: [] };
        /*
         * The binding is computed even without the agents service: sessions on disk
         * are enough for the automatic source, and the service reason is not hidden.
         */
        const now = Date.now();
        const bound = bindSessions({
          root: selection.root,
          sessions: sessions.items,
          nodes,
          folders,
          agents: mapped.agents,
          pins: pinState.pins,
          /* A child session must not be auto-bound to the coordinator's node. */
          runs,
          now,
        });
        const bindingFields = {
          binding: bound.binding,
          ...(bound.reason ? { bindingReason: bound.reason } : {}),
        };
        /*
         * Every session gets its node and the name of the source, one row at a
         * time: the binding covers one session, an agent of this root covers its
         * own, and a running record of the run journal covers the child it started.
         * What remains without a node is "outside the structure" — and only while
         * it is actually running. The projection invents no node and no role.
         */
        const attributed = attributeSessions({
          root: selection.root,
          sessions: sessions.items,
          nodes,
          binding: bound.binding,
          agents: mapped.agents,
          runs,
          now,
        });
        /*
         * Живой дефект 2026-11-06: сессия, привязанная к узлу (binding/run), оставалась
         * в mapped.unknown, потому что хост отдаёт голую сессию без метки — панель
         * показывала «вне структуры: 1», хотя это работающий координатор. Неизвестный
         * агент — только тот, кому узел не достался ни одним источником.
         */
        const attributedIds = new Set(attributed.items
          .filter((row) => row && row.node)
          .map((row) => row.id));
        const unknownAgents = mapped.unknown.filter((id) => !attributedIds.has(id));
        const base = {
          root: selection.root,
          label: path.basename(selection.root),
          sessions: { running: sessions.running, items: attributed.items.slice(0, 10) },
          /* Unattributed sessions of this root, with the agent label when the host gave one. */
          unattributed: attributed.unattributed,
          total: live.agents.length,
          sample,
          pins: pinReport,
        };
        /*
         * Activity has three honest sources and the answer names which one: a live
         * agent of this root, a running record of the run journal, or the fresh
         * journal of the session bound to a node. The run journal is what makes the
         * node actually working light up: the binding points at the freshest
         * session of the workspace (the orchestrator), so a run of the worker or the
         * judge used to light the coordinator and leave the working node grey.
         * Priority is agent > run > session: an agent is the strongest fact, a run
         * record is exact about the node, and a session journal only proves that
         * someone works here. No source invents a node, and a session is never
         * counted as an unnamed agent.
         */
        const runActivity = mapRunActivity({
          active: mapped.active,
          runs,
          nodes,
          root: selection.root,
          now,
        });
        const sessionActivity = mapNodeActivity({
          active: mapped.active,
          binding: bound.binding,
          sessions: sessions.items,
        });
        const activity = { active: [...runActivity.active], activityByNode: { ...runActivity.activityByNode } };
        for (const node of sessionActivity.active) {
          if (!activity.active.includes(node)) activity.active.push(node);
          /* A run record (or an agent) on the same node is stronger than a journal. */
          if (!activity.activityByNode[node]) activity.activityByNode[node] = 'session';
        }
        const activityFields = {
          active: activity.active,
          activityByNode: activity.activityByNode,
        };
        if (!live.available) {
          sendJson(res, 200, {
            ...base,
            ...bindingFields,
            ...activityFields,
            agents: [],
            unknown: [],
            reason: 'служба живых агентов недоступна: хост не передал ctx.agents'
              + (live.message ? ' (' + live.message + ')' : '')
              + ' — активность показана по журналу запусков и по сессиям, без имён агентов.',
            fix: 'Живые агенты приходят из ctx.agents; без службы панель видит работу по журналу запусков и по сессиям, но не имён агентов.',
          });
          return;
        }
        sendJson(res, 200, {
          ...base,
          ...bindingFields,
          ...activityFields,
          agents: mapped.agents,
          unknown: unknownAgents,
        });
        return;
      }

      /*
       * 0433: чтение ящика и сканер обмена — в lib/api/exchange-routes.js.
       * Вызов стоит на месте прежнего блока /api/exchange: между ними нет
       * других маршрутов обмена, порядок проверок не меняется.
       */
      if (await handleExchangeRoutes(exchangeRoutesContext({
        runtime, req, res, url, rel, method,
      }))) return;

      sendJson(res, 404, { error: 'Not found' });
    } catch (error) {
      if (res && res.writableEnded !== true) {
        sendJson(res, 500, { error: error && error.message ? error.message : 'Internal server error' });
      }
    }
  };
}
