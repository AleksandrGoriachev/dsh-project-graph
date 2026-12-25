/**
 * Панельные чтения HTTP-обработчика (задание 0611).
 *
 * Перенесено из lib/api.js дословно: те же проверки, те же коды, те же поля
 * ответа. Отступает от прежнего места только обёртка: каждая ветка теперь
 * возвращает true — маршрут обработан и ответ отправлен; false в конце
 * означает «не панельный путь», и диспетчер идёт дальше.
 *
 * Своё api.js передаёт регистрацией setPanelDeps: sendJson, selectRoot,
 * ensureWorkspaceStructure и attachExchangeReasons. Хранилища, отчёты и
 * помощники панели модуль импортирует напрямую — импорта api.js нет, цикла нет.
 *
 * context: { runtime, req, res, url, rel, method }.
 */
import fs from 'node:fs';
import path from 'node:path';

import { EDGE_KINDS } from '../graph.js';
import { nodeClassRows } from '../node-classes.js';
import { validationReport } from '../structure-validator.js';
import { TIMEKEEPER_LOG_DAYS, TimekeeperLog, timekeeperLogFile } from '../timekeeper-log.js';
import { collectCriticFeed } from '../critic-feed.js';
import { readAlternatives } from '../structure-policy.js';
import { listRuns } from '../runs.js';
import { evaluateObligations } from '../obligations.js';
import { messageFiles, readExchangeFolders } from '../exchange-watch.js';
import { exchangeDirs, parseHeader } from '../exchange.js';
import { readGraph } from '../api-shared.js';
import { readModelCatalog } from './model-routes.js';
import { readRuntimeService } from './graph-runtime.js';
import { workspaceRegistry } from './runtime.js';
import { inventoryPanelFor } from './inventory-panel.js';
import { OWNER_CONSENT_ERRORS } from '../owner-consent.js';
import { isSafeWorkspaceId } from '../node-consent.js';
import {
  INSTALL_PANEL_UNAVAILABLE,
  nodeInstallPanelFor,
  nodeInstallPanelAction,
} from './node-install-panel.js';

/*
 * Помощники api.js. Регистрация вместо импорта: модуль не тянет api.js,
 * цикла импортов нет. До регистрации вызов невозможен — api.js исполняется
 * первым у внешнего потребителя, тот же контракт, что у api/nodes.js.
 */
let panelDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setPanelDeps(deps) {
  panelDepsRecord = deps;
}

function ownerConsentUnavailable() {
  return {
    status: 'unavailable',
    installMode: null,
    promptStatus: null,
    needsPrompt: false,
    ftActive: false,
    isFtActive: false,
    consent: null,
    consentState: null,
  };
}

/** 0793: снимок owner consent для /api/graph; без сервиса — безопасный DTO. */
export function ownerConsentSnapshot(runtime) {
  const store = runtime && runtime.ownerConsent;
  if (store && typeof store.snapshot === 'function') {
    try {
      const snapshot = store.snapshot();
      if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) return snapshot;
    } catch {
      return ownerConsentUnavailable();
    }
  }
  if (runtime && typeof runtime.getOwnerConsentSnapshot === 'function') {
    try {
      const snapshot = runtime.getOwnerConsentSnapshot();
      if (snapshot && typeof snapshot === 'object' && !Array.isArray(snapshot)) return snapshot;
    } catch {
      return ownerConsentUnavailable();
    }
  }
  return ownerConsentUnavailable();
}

/**
 * 0793: host-действие владельца grant|decline|revoke. Тело задаёт только
 * действие (и необязательные reason/idempotencyKey); scope/targets/identity
 * из браузера или FT не принимаются и не становятся authority.
 */
export async function ownerConsentAction(runtime, body) {
  const store = runtime && runtime.ownerConsent;
  if (!store || typeof store.snapshot !== 'function') {
    return { ok: false, code: 'owner-consent-unavailable' };
  }
  const req = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const action = typeof req.action === 'string' ? req.action.trim() : '';
  if (!['grant', 'decline', 'revoke'].includes(action)) {
    return { ok: false, code: OWNER_CONSENT_ERRORS.REQUEST_INVALID };
  }
  let allowed = false;
  try {
    if (typeof runtime.isOwner === 'function') {
      allowed = (await runtime.isOwner({ operation: 'owner-consent', action })) === true;
    } else if (typeof runtime.checkOwner === 'function') {
      allowed = (await runtime.checkOwner({ operation: 'owner-consent', action })) === true;
    } else if (typeof store.ownerAllowed === 'function') {
      allowed = (await store.ownerAllowed({ operation: 'owner-consent', action })) === true;
    }
  } catch {
    allowed = false;
  }
  if (!allowed) return { ok: false, code: OWNER_CONSENT_ERRORS.ACTOR_FORBIDDEN };
  const input = {};
  if (typeof req.reason === 'string' && req.reason.trim()) input.reason = req.reason.trim().slice(0, 500);
  if (typeof req.idempotencyKey === 'string' && req.idempotencyKey.trim()) {
    input.idempotencyKey = req.idempotencyKey.trim().slice(0, 256);
  }
  let result;
  try {
    result = await store[action](input);
  } catch {
    return { ok: false, code: 'owner-consent-unavailable' };
  }
  const answer = result && typeof result === 'object' ? result : { ok: false, code: 'owner-consent-unavailable' };
  return { ...answer, action, ownerConsent: ownerConsentSnapshot(runtime) };
}

function panelDeps() {
  if (!panelDepsRecord) throw new Error('api/router-panel: api.js не зарегистрировал помощников');
  return panelDepsRecord;
}

/* Тело фида критика: шапки писем папок обмена (задание 0180). */
/**
 * Шапки писем папок обмена для фида критика (задание 0180).
 *
 * Фид спрашивает «что написал критик», а не «что написали этому воркспейсу»,
 * поэтому читаются все написания его подписи. Фильтр readExchange по своей
 * метке отбросил бы часть писем: письмо Critic — coordinator не этому
 * воркспейсу, но отчёт критика — его факт. Читаются только шапки, тело письма
 * не участвует.
 *
 * @returns [{ from, file, at, subject? }]: at — эпоха (мс), file — путь от
 *   корня проекта с прямыми слэшами; битые и чужие файлы пропускаются.
 */
function readCriticLetterHeaders(runtime, root) {
  let folders = [];
  try {
    folders = readExchangeFolders(runtime, root);
  } catch {
    folders = [];
  }
  const boxes = folders
    .map((folder) => (folder && typeof folder.box === 'string' ? folder.box : ''))
    .filter(Boolean);
  /* Объявленных папок нет — остаётся прежний общий ящик рядом с воркспейсом. */
  const dirs = exchangeDirs(root, boxes, { discover: boxes.length === 0 });
  const letters = [];
  const seen = new Set();
  for (const entry of messageFiles(dirs)) {
    if (!entry || typeof entry.file !== 'string' || seen.has(entry.file)) continue;
    seen.add(entry.file);
    let text;
    try {
      text = fs.readFileSync(entry.file, 'utf8');
    } catch {
      continue;
    }
    const parsed = parseHeader(text);
    if (!parsed) continue;
    /* parseHeader отдаёт поля факта, но не Subject; подпись фида берёт его здесь. */
    const subject = /^Subject:[ \t]*(.+?)[ \t]*$/imu.exec(text);
    letters.push({
      from: parsed.from,
      file: path.relative(root, entry.file).split(path.sep).join('/'),
      at: parsed.at,
      ...(subject ? { subject: subject[1] } : {}),
    });
  }
  return letters;
}

/** 0414: самое глубокое окно лога таймкипера, которое может запросить панель. */
const TIMEKEEPER_LOG_WINDOW_DAYS = 30;

/**
 * Панельные GET-маршруты: статус, активность, лог таймкипера, пресеты, модели,
 * проекты, фид критика, обязанности, валидация, граф и альтернативный путь.
 *
 * @returns true — маршрут обработан (ответ отправлен); false — не наш путь.
 */
export async function handlePanelRoutes(context) {
  const { runtime, url, res, rel } = context;
  const { sendJson, selectRoot, ensureWorkspaceStructure, attachExchangeReasons } = panelDeps();

  if (rel === '/' || rel === '/api/status') {
    sendJson(res, 200, {
      plugin: runtime.plugin,
      roots: runtime.allowedRoots(),
      /* Same fallback as selectRoot: the registry may arrive after the runtime. */
    defaultRoot: runtime.defaultRoot || (runtime.allowedRoots()[0] || null),
      structureDir: runtime.structureDir,
      edgeKinds: EDGE_KINDS,
      /*
       * Реестр воркспейсов для панели (задание 0024): участник папки
       * выбирается из него, а не печатается. Один и тот же список сверяет
       * сервер при POST /api/folder — панель не может позвать не того.
       */
      workspaces: workspaceRegistry(runtime),
      /* The card needs to know whether it may offer an install button at all. */
      workflow: { installSpec: runtime.workflowInstallSpec || null },
    });
    return true;
  }

  if (rel === '/api/activity') {
    const selection = selectRoot(runtime, url.searchParams.get('root'));
    if (!selection.root) {
      sendJson(res, 400, {
        error: selection.error,
        fix: 'Передайте абсолютный root из списка проектов панели.',
      });
      return true;
    }
    sendJson(res, 200, { ok: true, runs: listRuns(runtime, selection.root) });
    return true;
  }

  /*
   * 0414: лог уведомлений таймкипера для панели. Читается только через
   * TimekeeperLog.read — окно, обрезка и формат живут в lib/timekeeper-log.js.
   * Пустой лог — норма: entries: [] и ok: true, а не ошибка. Ошибка чтения
   * тоже 200 с warning: панель не падает из-за занятого файла лога.
   */
  if (rel === '/api/timekeeper-log') {
    const selection = selectRoot(runtime, url.searchParams.get('root'));
    if (!selection.root) {
      sendJson(res, 400, {
        ok: false,
        code: 'no-root',
        error: selection.error,
        fix: 'Передайте абсолютный root из списка проектов панели.',
      });
      return true;
    }
    if (!fs.existsSync(selection.root)) {
      sendJson(res, 404, {
        ok: false,
        code: 'no-root',
        error: 'корень не найден: ' + selection.root,
        fix: 'Проверьте путь в roots: папка проекта должна существовать.',
      });
      return true;
    }
    /*
     * Окно — 1..30 суток, иначе умолчание лога (TIMEKEEPER_LOG_DAYS = 5):
     * мусор и выход за диапазон не превращаются в отказ. Фильтр по узлу
     * необязателен, в ответе он присутствует всегда (пустая строка — нет
     * фильтра), чтобы панель видела, что именно прочитано.
     */
    const node = String(url.searchParams.get('node') || '').trim();
    /*
     * 0417: days — только целое из цифр. parseInt резал «2.5» до 2 и «5abc»
     * до 5; теперь шаблон /^\d+$/ отсекает всё, что не число, и такой
     * параметр даёт умолчание, как мусор и выход за диапазон.
     */
    const asked = String(url.searchParams.get('days') || '').trim();
    const askedDays = /^\d+$/u.test(asked) ? Number.parseInt(asked, 10) : Number.NaN;
    const days = Number.isInteger(askedDays) && askedDays >= 1 && askedDays <= TIMEKEEPER_LOG_WINDOW_DAYS
      ? askedDays
      : TIMEKEEPER_LOG_DAYS;
    /*
     * Причину отказа read отдаёт предупреждением своего logger, наружу —
     * пустой список: причина собирается здесь, а не теряется в catch.
     */
    const warnings = [];
    const log = new TimekeeperLog({
      logger: { warn: (message) => { warnings.push(String(message)); } },
    });
    let rows;
    try {
      rows = log.read({ root: selection.root, days });
    } catch (error) {
      /*
       * 0417: текст предупреждения — тот же, что пишет сам класс
       * (TimekeeperLog.read): одна формулировка, без своей надстройки над
       * перехваченным сообщением.
       */
      rows = [];
      warnings.push('лог таймкипера: чтение «' + timekeeperLogFile(selection.root) + '» не удалось: '
        + (error && typeof error.message === 'string' && error.message ? error.message : String(error)));
    }
    if (!Array.isArray(rows)) rows = [];
    /* Новейшие последними: порядок уже задан read и здесь не меняется. */
    const entries = node
      ? rows.filter((row) => String((row && row.node) || '').trim() === node)
      : rows;
    sendJson(res, 200, {
      ok: true,
      root: selection.root,
      node,
      days,
      count: entries.length,
      entries,
      ...(warnings.length > 0 ? { warning: warnings.join(' | ') } : {}),
    });
    return true;
  }

  if (rel === '/api/presets') {
    const presets = readRuntimeService(runtime, 'getPresets');
    if (!presets || typeof presets.list !== 'function') {
      sendJson(res, 200, {
        ok: false,
        presets: [],
        error: 'список пресетов недоступен: служба agentPresets не подключена',
        fix: 'Проверьте, что плагин пресетов загружен; id пресета можно ввести вручную.',
      });
      return true;
    }
    const presetsDocument = typeof presets.readDocument === 'function' ? presets.readDocument.bind(presets) : null;
    let rows = [];
    try {
      rows = (await presets.list()) || [];
    } catch (error) {
      sendJson(res, 500, {
        error: 'не удалось прочитать пресеты: ' + (error && error.message ? error.message : 'ошибка'),
        fix: 'Проверьте настройки пресетов в DSH.',
      });
      return true;
    }
    const items = [];
    for (const row of rows) {
      if (!row || !row.id) continue;
      let plugins = [];
      if (!row.broken && typeof presetsDocument === 'function') {
        try {
          const document = await presetsDocument(row.id);
          if (document && typeof document.content === 'string') {
            plugins = [...document.content.matchAll(/^\s*(?:-\s*)?name:\s*["']?([^"'\n]+)/gmu)]
              .map((match) => match[1].trim())
              .filter((name, index, all) => name && all.indexOf(name) === index)
              .slice(0, 12);
          }
        } catch { plugins = []; }
      }
      items.push({
        id: row.id,
        ...(row.name ? { name: row.name } : {}),
        ...(row.description ? { description: row.description } : {}),
        ...(row.broken ? { broken: true } : {}),
        ...(plugins.length > 0 ? { plugins } : {}),
      });
    }
    sendJson(res, 200, { ok: true, presets: items });
    return true;
  }

  if (rel === '/api/models') {
    /*
     * Каталог читается при КАЖДОМ вызове: список моделей — факт рантайма на
     * момент вопроса, а не запомненный ответ. Отметка at говорит, когда
     * именно служба ответила. Отказ службы тоже датирован и несёт рецепт:
     * молча пустого списка не бывает.
     */
    const catalog = await readModelCatalog(runtime);
    if (catalog.ok !== true) {
      sendJson(res, 200, {
        ok: false,
        at: catalog.at,
        providers: [],
        error: 'список моделей недоступен: ' + (catalog.reason || 'служба llm не ответила'),
        fix: 'Проверьте, что плагин LLM загружен и отвечает, затем обновите панель. '
          + 'Пока каталог недоступен, маршруты узлов имеют статус unknown, и панель не подставляет модель по умолчанию.',
      });
      return true;
    }
    sendJson(res, 200, { ok: true, at: catalog.at, source: 'llm', providers: catalog.providers });
    return true;
  }

  if (rel === '/api/projects') {
    const projects = runtime.allowedRoots().map((root) => {
      if (!fs.existsSync(root)) {
        return { root, name: path.basename(root), exists: false, hasStructure: false, error: 'корень не найден', nodes: 0, edges: 0, errors: 1, warnings: 0 };
      }
      const payload = readGraph(runtime, root);
      return {
        root,
        name: payload.name,
        exists: true,
        hasStructure: payload.exists,
        nodes: payload.summary.nodes,
        edges: payload.summary.edges,
        errors: payload.errors.length,
        warnings: payload.warnings.length,
      };
    });
    sendJson(res, 200, { plugin: runtime.plugin, projects });
    return true;
  }

  /*
   * Фид критика (задание 0180): счёт по фактам, а не по одному написанию
   * имени. Письма читаются из папок обмена, report/delivered — из стора
   * запусков; окно за 24 ч от now, параметр since сужает его. Ответ
   * { ok, feed } — то же число, что у collectCriticFeed, без второго счёта.
   */
  if (rel === '/api/critic-feed') {
    const selection = selectRoot(runtime, url.searchParams.get('root'));
    if (!selection.root) {
      sendJson(res, 400, {
        ok: false,
        code: 'no-root',
        error: selection.error,
        fix: 'Выберите проект в панели или передайте root абсолютным путём.',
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
    let letters = [];
    try {
      letters = readCriticLetterHeaders(runtime, selection.root);
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        code: 'feed-failed',
        error: 'не удалось прочитать письма критика: ' + (error && error.message ? error.message : 'ошибка'),
        fix: 'Проверьте права на папку обмена; фид читает только шапки писем.',
      });
      return true;
    }
    /*
     * Стор запусков — вспомогательный факт: без него фид считает письма и
     * честно не показывает report/delivered, а не выдаёт пустой ответ.
     */
    let runs = [];
    try {
      runs = listRuns(runtime, selection.root);
    } catch {
      runs = [];
    }
    const feed = collectCriticFeed({
      letters,
      runs,
      since: url.searchParams.get('since') || undefined,
      now: url.searchParams.get('now') || undefined,
    });
    sendJson(res, 200, { ok: true, feed });
    return true;
  }

  /*
   * Обязанности структуры: домен проверяется машинно, а не обещается текстом.
   * Ответ всегда 200 с `ok` — панель показывает отказ как факт, а не как
   * сломанную страницу; `fix` называет, что именно поправить в структуре.
   */
  if (rel === '/api/obligations') {
    const selection = selectRoot(runtime, url.searchParams.get('root'));
    if (!selection.root) {
      sendJson(res, 400, {
        ok: false,
        code: 'no-root',
        error: selection.error,
        fix: 'Выберите проект в панели или передайте root абсолютным путём.',
      });
      return true;
    }
    let status;
    try {
      status = evaluateObligations({ root: selection.root });
    } catch (error) {
      sendJson(res, 200, {
        ok: false,
        code: 'obligations-failed',
        error: 'не удалось проверить обязанности: ' + (error && error.message ? error.message : 'ошибка'),
        fix: 'Проверьте структуру и права на каталог хранилища; маршрут не роняет панель.',
      });
      return true;
    }
    if (status.error) {
      sendJson(res, 200, {
        ok: false,
        code: status.error.code,
        error: status.error.error,
        fix: status.error.fix,
      });
      return true;
    }
    sendJson(res, 200, { ok: true, workspace: status.workspace, obligations: status.obligations });
    return true;
  }

  /*
   * Отчёт валидатора (задание 0167): панель спрашивает структуру и каталог,
   * а не собирает проверку заново. Ответ 200 и при находках: ok:false — это
   * данные, а не сломанный маршрут; findings несут коды, рецепты и severity.
   * Каталог недоступен — проверка моделей не выдумывается (остаются
   * инварианты), причина названа полем catalog. root принимается телом
   * запроса панели, как у остальных читающих маршрутов этого файла.
   */
  if (rel === '/api/validation') {
    const selection = selectRoot(runtime, url.searchParams.get('root'));
    if (!selection.root) {
      sendJson(res, 400, {
        ok: false,
        code: 'no-root',
        error: selection.error,
        fix: 'Выберите проект в панели или передайте root абсолютным путём.',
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
     * Каталог читается при каждом вызове: модель могла появиться или
     * исчезнуть с момента прошлого вопроса. Отказ службы llm не блокирует
     * отчёт: структурные находки от него не зависят.
     */
    const catalog = await readModelCatalog(runtime);
    const providers = catalog.ok === true && Array.isArray(catalog.providers) ? catalog.providers : [];
    const knownProviders = [];
    const models = {};
    for (const provider of providers) {
      if (!provider || typeof provider.id !== 'string' || !provider.id.trim()) continue;
      knownProviders.push(provider.id.trim());
      models[provider.id.trim()] = (Array.isArray(provider.models) ? provider.models : [])
        .map((model) => (model && typeof model.id === 'string' ? model.id.trim() : ''))
        .filter(Boolean);
    }
    let report;
    try {
      report = validationReport(selection.root, {
        structureDir: runtime.structureDir,
        catalog: { ok: catalog.ok === true, at: catalog.at, reason: catalog.reason },
        ...(knownProviders.length > 0 ? { knownProviders, models } : {}),
      });
    } catch (error) {
      sendJson(res, 500, {
        ok: false,
        code: 'validation-failed',
        error: 'не удалось проверить структуру: ' + (error && error.message ? error.message : 'ошибка'),
        fix: 'Проверьте права на папку структуры и повторите; панель не подменяет отказ пустым ok.',
      });
      return true;
    }
    sendJson(res, 200, {
      plugin: runtime.plugin,
      root: selection.root,
      catalog: catalog.ok === true
        ? { ok: true, at: catalog.at }
        : { ok: false, at: catalog.at, reason: catalog.reason },
      ...report,
    });
    return true;
  }

  if (rel === '/api/graph') {
    const selection = selectRoot(runtime, url.searchParams.get('root'));
    if (!selection.root) {
      sendJson(res, 400, {
        error: selection.error,
        fix: 'Добавьте абсолютный путь проекта в roots (cordis.patch.yml) и перезагрузите плагин.',
      });
      return true;
    }
    if (!fs.existsSync(selection.root)) {
      sendJson(res, 404, {
        error: 'корень не найден: ' + selection.root,
        fix: 'Проверьте путь в roots: папка проекта должна существовать.',
        /* 0307: поле revision присутствует в ответе всегда. */
        revision: { status: 'none', pending: false },
      });
      return true;
    }
    /*
     * Ленту отдаём после ожидания: маршруты моделей должны быть сверены с
     * каталогом службы llm на момент этого ответа, а не на момент начала.
     */
    /*
     * 0323: новый воркспейс открывается рабочей структурой, а не warning
     * empty-graph: первый GET создаёт store-граф с явным координатором.
     * Сбой подготовки не мешает чтению — лента остаётся честной.
     */
    try {
      ensureWorkspaceStructure(runtime, selection.root);
    } catch { /* чтение остаётся прежним, если подготовка не удалась */ }
    const graphPayload = await readGraph(runtime, selection.root);
    /*
     * Задание 0159: причина отказа папки видна и в ленте структуры. Поле
     * добавляется только когда оно есть, — прежний ответ не меняется.
     */
    attachExchangeReasons(runtime, selection.root, graphPayload);
    /*
     * 0311: класс каждого узла — top-level поле рядом с graph, а не правка
     * самой ленты. Прежние поля не меняются: старый клиент читает ответ
     * как раньше, а панель получает класс и его возможности.
     */
    const classNodes = graphPayload && graphPayload.graph && Array.isArray(graphPayload.graph.nodes)
      /* Неявный координатор — карточка чтения пустой канвы, а не объявленный узел:
         у пустого графа паспортов классов нет, как и узлов в structure/*.json. */
      ? graphPayload.graph.nodes.filter((node) => !node || node.implicit !== true)
      : [];
    const inventory = await inventoryPanelFor(runtime);
    /* 0782: непредвиденный throw моста не должен ронять /api/graph и
       раскрывать error.message через общий 500 диспетчера. */
    let nodeInstall;
    try {
      /*
       * 0796: локальный workspace для панели установки — только из
       * валидированного selection.root (basename, без путей и без полей
       * запроса). Иначе handler остаётся на host-target/прежнем отказе.
       */
      const localName = path.basename(selection.root);
      const localWorkspace = isSafeWorkspaceId(localName) ? localName : null;
      nodeInstall = await nodeInstallPanelFor(runtime, { localWorkspace });
    } catch {
      nodeInstall = { state: 'error', code: INSTALL_PANEL_UNAVAILABLE };
    }
    sendJson(res, 200, {
      plugin: runtime.plugin,
      ...graphPayload,
      nodeClasses: nodeClassRows(classNodes),
      inventory,
      nodeInstall,
      ownerConsent: ownerConsentSnapshot(runtime),
    });
    return true;
  }

  /*
   * Альтернативный путь виден панели: последние события журнала (не больше
   * 50, новые первыми). Это наблюдение, а не контракт — поэтому даже ошибка
   * чтения отдаётся как `ok: true` с пустым списком и предупреждением:
   * плашка в панели не имеет права ломаться из-за журнала.
   */
  if (rel === '/api/alternatives') {
    const selection = selectRoot(runtime, url.searchParams.get('root'));
    if (!selection.root) {
      sendJson(res, 200, {
        ok: true,
        events: [],
        warnings: [{
          code: 'no-root',
          message: selection.error || 'не выбран корень проекта для журнала альтернативных вызовов',
          fix: 'Добавьте абсолютный путь проекта в roots (cordis.patch.yml) и перезагрузите плагин.',
        }],
      });
      return true;
    }
    try {
      sendJson(res, 200, { ok: true, events: readAlternatives({ root: selection.root }) });
    } catch (error) {
      sendJson(res, 200, {
        ok: true,
        events: [],
        warnings: [{
          code: 'alternatives-unreadable',
          message: 'не удалось прочитать журнал альтернативных вызовов: '
            + (error && error.message ? error.message : 'ошибка'),
          fix: 'Проверьте права на каталог хранилища; журнал живёт вне репозитория и не влияет на структуру.',
        }],
      });
    }
    return true;
  }

  return false;
}

/**
 * 0779: host-mediated действия generic-панели установки. Маршрут один:
 * POST /api/node-install. Тело — только выбор операции/цели; actor, consent,
 * approval и scope из браузера не являются authority (см. node-install-panel).
 */
export async function handleNodeInstallPost(context) {
  const { runtime, req, res, rel, method, sendJson, readJsonBody } = context;
  if (method !== 'POST' || rel !== '/api/node-install') return false;
  let raw;
  try {
    raw = await readJsonBody(req);
  } catch (error) {
    const status = error && error.status === 413 ? 413 : 400;
    sendJson(res, status, {
      ok: false, code: 'request-invalid',
      error: 'тело запроса не разобрано',
      fix: 'Передайте JSON с action; панель не меняет данные без host-проверок.',
    });
    return true;
  }
  let body = {};
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      body = JSON.parse(raw);
    } catch {
      sendJson(res, 400, {
        ok: false, code: 'request-invalid',
        error: 'тело запроса не является JSON',
        fix: 'Передайте JSON-объект с action; данные панель не меняет.',
      });
      return true;
    }
  }
  /* 0782: изоляция throw на границе router-panel — только канонический код,
     без error.message/путей в 500 диспетчера. */
  let answer;
  try {
    answer = await nodeInstallPanelAction(runtime, body);
  } catch {
    answer = { ok: false, code: INSTALL_PANEL_UNAVAILABLE };
  }
  sendJson(res, 200, answer);
  return true;
}

/**
 * 0793: POST /api/owner-consent — owner-action grant|decline|revoke.
 * Маршрут host-половины: тело не несёт scope/targets/identity, owner
 * authority проверяется host-хуком; ответ содержит обновлённый snapshot.
 */
export async function handleOwnerConsentPost(context) {
  const { runtime, req, res, rel, method, sendJson, readJsonBody } = context;
  if (method !== 'POST' || rel !== '/api/owner-consent') return false;
  let raw;
  try {
    raw = await readJsonBody(req);
  } catch (error) {
    const status = error && error.status === 413 ? 413 : 400;
    sendJson(res, status, {
      ok: false,
      code: 'request-invalid',
      error: 'тело запроса не разобрано',
    });
    return true;
  }
  let body = {};
  if (typeof raw === 'string' && raw.trim().length > 0) {
    try {
      body = JSON.parse(raw);
    } catch {
      sendJson(res, 400, { ok: false, code: 'request-invalid', error: 'тело запроса не является JSON' });
      return true;
    }
  }
  let answer;
  try {
    answer = await ownerConsentAction(runtime, body);
  } catch {
    answer = { ok: false, code: 'owner-consent-unavailable' };
  }
  sendJson(res, 200, answer);
  return true;
}
