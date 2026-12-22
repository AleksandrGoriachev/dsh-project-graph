/**
 * Маршруты обмена: шесть обработчиков, вынесенных из lib/api.js (задание 0433).
 *
 * Тела перенесены дословно: те же проверки, те же коды и тексты ответов.
 * api.js остаётся проводкой и передаёт в context только то, что принадлежит
 * ему самому (sendJson, readJsonBody, selectRoot и приватные помощники обмена);
 * чистые модули exchange, exchange-watch и obligations импортируются здесь
 * напрямую — так же, как это сделано в lib/api/anchors-routes.js.
 *
 * context: { runtime, req, res, url, rel, method, selection, sendJson,
 * readJsonBody, selectRoot, pathInsideRoot, samePath, exchangeMemberRows,
 * exchangeSelfRow, exchangeUnresolvedWarnings, letterPathKey, exchangeUnread,
 * closeExchangeRequest, saveExchangeParticipants }.
 *
 * handleExchangeRoutes отдаёт true, если маршрут обработан (ответ отправлен),
 * и false, если rel не из группы обмена или метод не тот.
 */
import fs from 'node:fs';
import path from 'node:path';

import { readExchange } from '../exchange.js';
import { readExchangeFolders, wakeWorkspaceSession } from '../exchange-watch.js';
import {
  evaluateObligations, exchangeAttention, markExchangeSeen, scanExchange,
} from '../obligations.js';
/* 0438: мост обмена — отправка, чтение входящих и квитанция живут в нём. */
import { ackLetter, readInbox, sendLetter } from '../exchange/bridge.js';

/*
 * 0433: группы маршрутов обмена. Литералы путей живут только здесь: api.js
 * сверяет по ним пропуск POST до проверки корня, поэтому список — экспорт.
 */
const POST_HANDLERS = {
  '/api/exchange/mark': handleExchangeMark,
  '/api/exchange/wake': handleExchangeWake,
  '/api/exchange/close': handleExchangeClose,
  '/api/exchange-participants': handleExchangeParticipants,
  '/api/exchange/send': handleExchangeSend,
  '/api/exchange/ack': handleExchangeAck,
};

const GET_HANDLERS = {
  '/api/exchange': handleExchangeRead,
  '/api/exchange/scan': handleExchangeScan,
  '/api/exchange/inbox': handleExchangeInbox,
};

/** POST-маршруты обмена: диспетчер пропускает их до проверки корня. */
export const EXCHANGE_POST_ROUTES = Object.freeze(Object.keys(POST_HANDLERS));

/** POST-маршруты, которые несут корень в теле: без ?root= они не отказывают. */
export const EXCHANGE_BODY_ROOT_ROUTES = Object.freeze([
  '/api/exchange/wake',
  '/api/exchange/close',
  '/api/exchange-participants',
  '/api/exchange/send',
  '/api/exchange/ack',
]);

export async function handleExchangeRoutes(context) {
  const method = String((context && context.method) || '').toUpperCase();
  const rel = context && context.rel;
  let handler = null;
  if (method === 'POST' && Object.prototype.hasOwnProperty.call(POST_HANDLERS, rel)) {
    handler = POST_HANDLERS[rel];
  } else if ((method === 'GET' || method === 'HEAD')
    && Object.prototype.hasOwnProperty.call(GET_HANDLERS, rel)) {
    handler = GET_HANDLERS[rel];
  }
  if (!handler) return false;
  await handler(context);
  return true;
}

/*
 * Отметка прочитанного (задание 0077): панель и CLI снимают плашку одним
 * маршрутом, а не каждое своим скриптом. Пустой или битый список — отказ с
 * рецептом, а не «ok: true, marked: 0»: вызов, который ничего не отметил,
 * иначе выглядел бы выполненным.
 */
async function handleExchangeMark(context) {
  const { runtime, req, res, url, selectRoot, sendJson, readJsonBody, pathInsideRoot } = context;
  let text;
  try {
    text = await readJsonBody(req);
  } catch (error) {
    sendJson(res, error && error.status ? error.status : 400, {
      ok: false,
      code: 'bad-request',
      error: error && error.message ? error.message : 'не удалось прочитать тело запроса',
      fix: 'Передайте { paths: ["<абсолютный путь письма>", ...] } одним JSON-объектом.',
    });
    return;
  }
  let draft;
  try {
    draft = JSON.parse(text || '{}');
  } catch (error) {
    sendJson(res, 400, {
      ok: false,
      code: 'bad-request',
      error: 'тело отметки не разбирается как JSON: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Передайте { paths: ["<абсолютный путь письма>", ...] }.',
    });
    return;
  }
  /*
   * 0292: поле называется letters — «отметить ровно эти письма». Прежнее
   * paths остаётся принятым: панель 0077 уже зовёт его, и ломать её ради
   * имени поля нельзя. Записываются ТОЛЬКО перечисленные пути; соседние
   * письма не трогаются (markExchangeSeen, SEEN_FILE).
   */
  const requested = draft && Array.isArray(draft.letters)
    ? draft.letters
    : (draft && Array.isArray(draft.paths) ? draft.paths : null);
  const paths = requested ? requested.filter((item) => typeof item === 'string' && item.trim()) : null;
  if (!paths || paths.length === 0) {
    sendJson(res, 400, {
      ok: false,
      code: 'bad-request',
      error: 'пустой список путей: отметить нечего',
      fix: 'Передайте { letters: ["<абсолютный путь письма>", ...] } (или прежнее { paths: [...] }) — пути берутся из unread[].path скана.',
    });
    return;
  }
  /*
   * 0292 R2: отметка пишется в ХРАНИЛИЩЕ ПРОЧТЕНИЯ СВОЕГО проекта, а store —
   * per-root. Корень берётся из query (?root=) или из тела (root), как у
   * wake: без него сервер брал roots[0], и в панели с несколькими проектами
   * отметка письма проекта B ложилась в store A. Прежняя форма { paths } без
   * root остаётся рабочей: корень вычисляется по самим путям, а
   * неоднозначность — отказ 400, а не молчаливый чужой store.
   */
  const queryRoot = url.searchParams.get('root') || '';
  const bodyRoot = draft && typeof draft.root === 'string' ? draft.root.trim() : '';
  const declaredRoot = queryRoot.trim() || bodyRoot;
  let markRoot = '';
  if (declaredRoot) {
    const choice = selectRoot(runtime, declaredRoot);
    if (!choice.root) {
      sendJson(res, 400, {
        ok: false,
        code: 'no-root',
        error: choice.error,
        fix: 'Передайте корень проекта из списка панели: хранилище прочтения у каждого проекта своё.',
      });
      return;
    }
    markRoot = choice.root;
  } else if (!(draft && Array.isArray(draft.letters))) {
    const allowed = runtime.allowedRoots();
    const matched = allowed.filter((root) => paths.every((file) => pathInsideRoot(root, file)));
    if (matched.length === 1) markRoot = matched[0];
  }
  if (!markRoot) {
    sendJson(res, 400, {
      ok: false,
      code: 'no-root',
      error: 'не назван корень проекта: отметка не знает, в чьё хранилище прочтения писать',
      fix: 'Передайте root проекта в query или в теле: { root, letters: [...] } — корень из списка панели.',
    });
    return;
  }
  /*
   * 0292 R7: названный корень обязан владеть КАЖДЫМ письмом. resolveLetter
   * возвращает абсолютный путь без проверки вложенности, поэтому без этой
   * сверки mark?root=B с письмом проекта A отвечал 200 {marked:1}: чужой
   * путь попадал в store B, а письмо A оставалось непрочитанным — ложный
   * успех и запись в чужое хранилище. Набор с чужим письмом отклоняется
   * целиком (запрос называет хранилище одного проекта; письмо другого —
   * рассинхронизация вызывающего со сканом), так что при нуле валидных
   * путей файл отметок не пишется вовсе.
   */
  const outside = paths.filter((file) => !pathInsideRoot(
    markRoot,
    path.isAbsolute(file) ? file : path.resolve(markRoot, file),
  ));
  if (outside.length > 0) {
    sendJson(res, 400, {
      ok: false,
      code: 'root-mismatch',
      marked: 0,
      skipped: paths.length,
      outside,
      error: 'письма вне корня проекта: ' + outside.length + ' из ' + paths.length
        + ' — отметка не пишет в чужое хранилище прочтения',
      fix: 'Передайте письма и корень из одного скана: unread[].path и root выбранного проекта.',
    });
    return;
  }
  let result;
  try {
    result = markExchangeSeen({ root: markRoot, paths });
  } catch (error) {
    sendJson(res, 500, {
      ok: false,
      code: 'mark-failed',
      error: 'не удалось отметить письма: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на каталог хранилища (DSH_PROJECT_GRAPH_STORE); отметки живут вне репозитория.',
    });
    return;
  }
  const marked = Number.isFinite(Number(result && result.marked)) ? Number(result.marked) : 0;
  sendJson(res, 200, {
    ok: true,
    marked,
    skipped: Math.max(0, paths.length - marked),
    written: Boolean(result && result.written === true),
  });
  return;
}

/*
 * 0292: разбудить живую сессию этого воркспейса. Цель называет свежий
 * presence, иначе прежняя схема (живой агент → последняя активная сессия),
 * иначе — запуск в корне адресата. Механизм тот же, что у сторожа обмена:
 * sessionController.prompt/agent handle/spawn через subagents, без второго
 * контура доставки.
 */
async function handleExchangeWake(context) {
  const { runtime, req, res, url, selectRoot, sendJson, readJsonBody, samePath, pathInsideRoot, selection } = context;
  let text;
  try {
    text = await readJsonBody(req);
  } catch (error) {
    sendJson(res, error && error.status ? error.status : 400, {
      ok: false,
      code: 'bad-request',
      error: error && error.message ? error.message : 'не удалось прочитать тело запроса',
      fix: 'Передайте { root: "<абсолютный путь проекта>" } одним JSON-объектом.',
    });
    return;
  }
  let draft;
  try {
    draft = JSON.parse(text || '{}');
  } catch (error) {
    sendJson(res, 400, {
      ok: false,
      code: 'bad-request',
      error: 'тело пробуждения не разбирается как JSON: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Передайте { root: "<абсолютный путь проекта>" }.',
    });
    return;
  }
  const requested = draft && typeof draft.root === 'string' && draft.root.trim()
    ? draft.root.trim()
    : selection.root;
  const choice = selectRoot(runtime, requested);
  if (!choice.root) {
    sendJson(res, 400, {
      ok: false,
      code: 'no-root',
      error: choice.error,
      fix: 'Передайте корень проекта из списка панели: сессия этого воркспейса ищется по его папке.',
    });
    return;
  }
  /*
   * 0293: если папка письма известна — из запроса (box) или из пути
   * письма (letter), — пробуждение адресуется presence ИМЕННО этой папки.
   * Без папки остаётся root-форма 0292.
   */
  const requestedBox = draft && typeof draft.box === 'string' && draft.box.trim()
    ? draft.box.trim()
    : '';
  const letterPath = draft && typeof draft.letter === 'string' && draft.letter.trim()
    ? draft.letter.trim()
    : '';
  /*
   * Папка пробуждения — только ОБЪЯВЛЕННЫЙ ящик (задание 0293, R3):
   * box из запроса сверяется с папками структуры, иначе первый же
   * произвольный каталог подсунул бы чужой presence. Ящик письма — самый
   * ГЛУБОКИЙ из совпавших, а не первый объявленный: вложенный ящик должен
   * побеждать внешний.
   */
  let declaredFolders = null;
  const foldersOfRoot = () => {
    if (declaredFolders) return declaredFolders;
    try {
      declaredFolders = readExchangeFolders(runtime, choice.root);
    } catch {
      declaredFolders = [];
    }
    return Array.isArray(declaredFolders) ? declaredFolders : [];
  };
  let wakeBox = '';
  if (requestedBox) {
    const resolvedRequested = path.resolve(requestedBox);
    const declared = foldersOfRoot().find(
      (record) => record && typeof record.box === 'string' && record.box && samePath(record.box, resolvedRequested),
    );
    if (!declared) {
      sendJson(res, 400, {
        ok: false,
        code: 'box-not-declared',
        error: 'ящик «' + requestedBox + '» не объявлен ни одной папкой обмена',
        fix: 'Передайте box одного из объявленных ящиков (structure/graph.json → folders[].box) '
          + 'или не передавайте box: тогда presence читается по root-форме.',
      });
      return;
    }
    wakeBox = declared.box;
  } else if (letterPath) {
    try {
      const absolute = path.isAbsolute(letterPath) ? letterPath : path.resolve(choice.root, letterPath);
      const hits = foldersOfRoot()
        .filter((record) => record && record.box && pathInsideRoot(record.box, absolute))
        .sort((left, right) => path.resolve(right.box).length - path.resolve(left.box).length);
      wakeBox = hits.length > 0 ? hits[0].box : '';
    } catch {
      wakeBox = '';
    }
  }
  const answer = await wakeWorkspaceSession({
    root: choice.root, runtime,
    box: wakeBox,
    workspace: draft && typeof draft.workspace === 'string' ? draft.workspace : '',
    text: draft && typeof draft.text === 'string' ? draft.text : '',
    getAgents: () => (typeof runtime.getAgents === 'function' ? runtime.getAgents() : null),
    getSessionController: () => (typeof runtime.getSessionController === 'function'
      ? runtime.getSessionController()
      : null),
    getSubagents: () => (typeof runtime.getSubagents === 'function' ? runtime.getSubagents() : null),
    getParent: (target) => (typeof runtime.getParent === 'function' ? runtime.getParent(target) : null),
    provider: runtime.providerName,
  });
  const body = answer && typeof answer === 'object' ? answer : { woken: false, reason: 'no-answer' };
  sendJson(res, 200, { ok: body.woken === true, ...body });
  return;
}

/*
 * Закрытие заявки без ответа (задание 0128): панель пишет ack-письмо в
 * свой ящик, счётчик внимания снимает заявку сам (Reply-To полным путём).
 * Повторное закрытие идемпотентно: второй ack не пишется.
 */
async function handleExchangeClose(context) {
  const { runtime, req, res, url, selectRoot, sendJson, readJsonBody, selection, closeExchangeRequest } = context;
  let text;
  try {
    text = await readJsonBody(req);
  } catch (error) {
    sendJson(res, error && error.status ? error.status : 400, {
      ok: false,
      code: 'bad-request',
      error: error && error.message ? error.message : 'не удалось прочитать тело запроса',
      fix: 'Передайте { root, path } одним JSON-объектом: путь — из карточки обмена.',
    });
    return;
  }
  let draft;
  try {
    draft = JSON.parse(text || '{}');
  } catch (error) {
    sendJson(res, 400, {
      ok: false,
      code: 'bad-request',
      error: 'тело закрытия не разбирается как JSON: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Передайте { root, path: "<путь письма>" }.',
    });
    return;
  }
  const requested = draft && typeof draft.root === 'string' && draft.root.trim()
    ? draft.root.trim()
    : selection.root;
  const choice = selectRoot(runtime, requested);
  if (!choice.root) {
    sendJson(res, 400, {
      ok: false,
      code: 'no-root',
      error: choice.error,
      fix: 'Передайте корень проекта из списка панели: ack пишется только в свой ящик.',
    });
    return;
  }
  const closed = closeExchangeRequest({ root: choice.root, path: draft && draft.path });
  if (!closed.ok) {
    sendJson(res, closed.status || 400, {
      ok: false,
      ...(closed.code ? { code: closed.code } : {}),
      error: closed.error,
      fix: closed.fix,
    });
    return;
  }
  sendJson(res, 200, closed);
  return;
}

async function handleExchangeParticipants(context) {
  const { runtime, req, res, selectRoot, sendJson, readJsonBody, selection, saveExchangeParticipants } = context;
  let text;
  try {
    text = await readJsonBody(req);
  } catch {
    sendJson(res, 400, { error: 'не удалось прочитать тело участников', fix: 'Передайте { root, node, participants }.' });
    return;
  }
  let draft;
  try {
    draft = JSON.parse(text || '{}');
  } catch {
    sendJson(res, 400, { error: 'участники не разбираются как JSON', fix: 'Проверьте кавычки и запятые.' });
    return;
  }
  const requested = draft && typeof draft.root === 'string' && draft.root.trim() ? draft.root.trim() : selection.root;
  const choice = selectRoot(runtime, requested);
  if (!choice.root) {
    sendJson(res, 400, { error: choice.error, fix: 'Передайте корень проекта из списка панели.' });
    return;
  }
  const saved = saveExchangeParticipants(runtime, choice.root, draft);
  if (saved.status !== 200) {
    sendJson(res, saved.status, { error: saved.error, fix: saved.fix });
    return;
  }
  sendJson(res, 200, saved);
  return;
}

async function handleExchangeRead(context) {
  const { runtime, res, url, selectRoot, sendJson, exchangeMemberRows, exchangeSelfRow, exchangeUnresolvedWarnings, letterPathKey, exchangeUnread } = context;
  const selection = selectRoot(runtime, url.searchParams.get('root'));
  if (!selection.root) {
    sendJson(res, 400, { error: selection.error, fix: 'Выберите проект в панели или передайте root абсолютным путём.' });
    return;
  }
  try {
    /*
     * A declared folder is authoritative: its box is the only source, and its
     * declared participants are shown as they are. Without declarations the
     * legacy single portal remains (auto-discovered coordination), but it
     * belongs to THIS workspace only: the read uses the workspace's own name,
     * so foreign labels and foreign letters never enter it.
     */
    let folders = [];
    let foldersError = null;
    try {
      folders = readExchangeFolders(runtime, selection.root);
    } catch (error) {
      folders = [];
      foldersError = 'не удалось прочитать папки обмена: '
        + (error && error.message ? error.message : 'ошибка');
    }
    const declared = folders.length > 0;
    const boxes = folders
      .map((folder) => (folder && typeof folder.box === 'string' ? folder.box : ''))
      .filter(Boolean);
    const facts = declared
      ? readExchange(selection.root, {
        paths: boxes,
        discover: false,
        participants: runtime.participants,
        me: runtime.me,
      })
      : readExchange(selection.root, { paths: [], discover: true, selfOnly: true });
    /*
     * One portal per folder the STRUCTURE declares: the panel draws the list,
     * and a broken folder is one element with an error instead of a failed read.
     * Участник отдаётся парой «метка + каталог» (задание 0028, D3): members
     * [{ label, path, name }], а неразрешённая метка — states[label] =
     * 'unresolved', чтобы панель не выдавала чужую подпись за воркспейс.
     */
    const participantWarnings = [];
    const warnedLabels = new Set();
    facts.folders = folders.map((folder) => {
      const members = exchangeMemberRows(runtime, selection.root, folder);
      const states = folder && folder.states && typeof folder.states === 'object'
        ? { ...folder.states }
        : {};
      for (const member of members) {
        if (member.path === null) states[member.label] = 'unresolved';
      }
      /*
       * self — сторона этого воркспейса в папке (задание 0030, D2). null
       * означает «своя метка не опознана»: панель тогда не применяет 409
       * и показывает, что сторона не определена.
       */
      const self = exchangeSelfRow(runtime, selection.root, folder, members);
      /*
       * Предупреждения о неразрешённых участниках (задание 0052, WC-15):
       * панель не имеет права показывать их пустой ящик как «0 писем».
       * Метка повторяется из папки в папку — предупреждение одно.
       */
      for (const warning of exchangeUnresolvedWarnings(runtime, selection.root, folder, members, self)) {
        const key = warning.code + ':' + warning.label.toLowerCase();
        if (warnedLabels.has(key)) continue;
        warnedLabels.add(key);
        participantWarnings.push(warning);
      }
      return { ...folder, members, states, self };
    });
    facts.warnings = participantWarnings;
    if (foldersError) facts.foldersError = foldersError;
    /*
     * Письма, требующие хода (задания 0082/0113/0128): число приходит из
     * exchangeAttention — того же счёта, что у CLI, поэтому панель
     * показывает его, не открывая ящик, и второго счёта нет. Поле unread
     * добавлено рядом: прежние label/links/folders/warnings не меняются.
     *
     * Внимание считается ОДИН раз: тем же ответом размечаются факты
     * карточки — кнопка «Закрыть» стоит у самой заявки, а не у похожей
     * строки. Разметка аддитивна: лишнее поле появляется только у заявки.
     */
    const attention = exchangeAttention({ root: selection.root });
    facts.unread = exchangeUnread({ root: selection.root, runtime, attention });
    const attentionByPath = new Map();
    const remember = (item, stale) => {
      if (item && typeof item.path === 'string') {
        attentionByPath.set(letterPathKey(item.path), { item, stale: stale === true });
      }
    };
    for (const item of Array.isArray(attention.items) ? attention.items : []) remember(item, false);
    for (const item of Array.isArray(attention.staleItems) ? attention.staleItems : []) remember(item, true);
    for (const fact of Array.isArray(facts.facts) ? facts.facts : []) {
      if (!fact || typeof fact.file !== 'string') continue;
      const row = attentionByPath.get(letterPathKey(path.resolve(selection.root, fact.file)));
      if (!row) continue;
      /* Заявка: свежая — в счётчике, просроченная — отдельной пометкой. */
      fact.attention = true;
      if (row.stale) fact.stale = true;
      /* Subject нужен подписи ack-письма; readExchange его не отдаёт. */
      if (typeof row.item.subject === 'string' && row.item.subject && !fact.subject) fact.subject = row.item.subject;
    }
    sendJson(res, 200, facts);
  } catch (error) {
    sendJson(res, 500, {
      error: 'не удалось прочитать обмен: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на папку обмена; панель читает только шапки сообщений.',
    });
  }
  return;
}

/*
 * Сканер обмена (задание 0077): один ответ на вопрос «что не разобрано».
 * unread — письма этому воркспейсу, которых нет в отметках прочитанного;
 * obligations — тот же вывод, что у /api/obligations, чтобы плашка панели и
 * скан не расходились в том, какая обязанность не выполнена.
 */
async function handleExchangeScan(context) {
  const { runtime, res, url, selectRoot, sendJson } = context;
  const selection = selectRoot(runtime, url.searchParams.get('root'));
  if (!selection.root) {
    sendJson(res, 400, {
      ok: false,
      code: 'no-root',
      error: selection.error,
      fix: 'Выберите проект в панели или передайте root абсолютным путём.',
    });
    return;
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
    return;
  }
  let scan;
  try {
    scan = scanExchange({ root: selection.root });
  } catch (error) {
    sendJson(res, 500, {
      ok: false,
      code: 'scan-failed',
      error: 'не удалось прочитать обмен: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на папку обмена; сканер читает только шапки писем.',
    });
    return;
  }
  let status = null;
  try {
    status = evaluateObligations({ root: selection.root });
  } catch {
    status = null;
  }
  const obligations = status && Array.isArray(status.obligations) ? status.obligations : [];
  if (scan.error) {
    sendJson(res, 200, {
      ok: false,
      code: scan.error.code,
      error: scan.error.error,
      fix: scan.error.fix,
      unread: [],
      seen: 0,
      skipped: [],
      boxes: [],
      obligations,
    });
    return;
  }
  sendJson(res, 200, {
    ok: true,
    unread: scan.unread,
    seen: scan.seen,
    skipped: scan.skipped,
    boxes: scan.boxes,
    obligations,
  });
  return;
}

/*
 * 0438: мост обмена — три тонких маршрута над lib/exchange/bridge.js: разбор
 * тела, выбор корня и код ответа по коду отказа (api.js не тронут).
 */
const BRIDGE_REFUSAL_STATUS = Object.freeze({
  'addressee-unresolved': 400, 'no-addressee': 400, 'bad-thread': 400, 'no-root': 400,
  'box-error': 409, 'not-a-letter': 404, 'write-failed': 500, 'mark-failed': 500,
});

/** Тело JSON-объекта с общим отказом: три маршрута моста читают его одинаково. */
async function readBridgeDraft(context, fix) {
  const { req, res, sendJson, readJsonBody } = context;
  let text;
  try { text = await readJsonBody(req); } catch (error) {
    sendJson(res, error && error.status ? error.status : 400, {
      ok: false, code: 'bad-request', fix,
      error: error && error.message ? error.message : 'не удалось прочитать тело запроса',
    });
    return null;
  }
  let draft = null;
  try { draft = JSON.parse(text || '{}'); } catch (error) {
    sendJson(res, 400, {
      ok: false, code: 'bad-request', fix,
      error: 'тело не разбирается как JSON: ' + (error && error.message ? error.message : 'ошибка'),
    });
    return null;
  }
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) {
    sendJson(res, 400, { ok: false, code: 'bad-request', error: 'ожидается JSON-объект', fix });
    return null;
  }
  return draft;
}

/** Корень моста: тело сильнее query, как у wake и close. */
function bridgeRoot(context, draft) {
  const { runtime, url, selectRoot } = context;
  return selectRoot(runtime,
    (draft && typeof draft.root === 'string' && draft.root.trim()) || url.searchParams.get('root') || '');
}

/** Ответ моста: 200 при успехе, иначе по коду отказа. */
function answerBridge(context, result) {
  const { res, sendJson } = context;
  sendJson(res, result.ok ? 200 : (BRIDGE_REFUSAL_STATUS[result.code] || 400), { ...result });
}

async function handleExchangeSend(context) {
  const draft = await readBridgeDraft(context,
    'Передайте { root, to, subject, body, status, thread } одним JSON-объектом.');
  if (!draft) return;
  const choice = bridgeRoot(context, draft);
  if (!choice.root) {
    answerBridge(context, { ok: false, code: 'no-root', error: choice.error,
      fix: 'Передайте корень проекта из списка панели: письмо пишется в ящик этого воркспейса.' });
    return;
  }
  answerBridge(context, sendLetter({
    root: choice.root, to: draft.to, subject: draft.subject, body: draft.body,
    status: draft.status, thread: draft.thread, replyTo: draft.replyTo, now: draft.now,
    participants: context.runtime.participants,
  }));
}

async function handleExchangeAck(context) {
  const draft = await readBridgeDraft(context, 'Передайте { root, path, by, note } одним JSON-объектом.');
  if (!draft) return;
  const choice = bridgeRoot(context, draft);
  if (!choice.root) {
    answerBridge(context, { ok: false, code: 'no-root', error: choice.error,
      fix: 'Передайте корень проекта из списка панели: квитанция пишется в его ящик.' });
    return;
  }
  answerBridge(context, ackLetter({
    root: choice.root, path: draft.path, by: draft.by, note: draft.note, now: draft.now,
  }));
}

async function handleExchangeInbox(context) {
  const { runtime, url, selectRoot } = context;
  const selection = selectRoot(runtime, url.searchParams.get('root'));
  if (!selection.root) {
    answerBridge(context, { ok: false, code: 'no-root', error: selection.error,
      fix: 'Выберите проект в панели или передайте root абсолютным путём.' });
    return;
  }
  /*
   * limit — как есть, в том числе null/'' при отсутствии параметра: умолчание
   * 20 решает limitOf в мосте, а не маршрут. Передавать сюда 0 вместо
   * «не назван» нельзя: панель без ?limit= получала пустой ящик (R1 0438).
   */
  answerBridge(context, readInbox({
    root: selection.root, me: url.searchParams.get('me') || '', limit: url.searchParams.get('limit'),
  }));
}
