/**
 * Сохранение папки обмена (0615): saveFolder перенесён из lib/api.js дословно —
 * создание, замена, удаление, контракт, согласие, отключение, вступление и отказ.
 *
 * api.js остаётся проводкой: публичный экспорт saveFolder — тот же объект
 * функции, что у модуля, а помощники api.js (чтение графа, разрешение структуры
 * и файла структуры, атомарная запись, метки участников) модуль получает
 * регистрацией setFolderSaveDeps — тот же приём, что setNodeDeps. Контракты,
 * квитанции и ветки читает lib/api/exchange-identity.js, вступление в папку —
 * lib/api/exchange-folders.js, отключение и подготовка —
 * lib/api/exchange-folder-lifecycle.js.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { GRAPH_VERSION } from '../graph.js';
import { duplicateBoxProblem } from '../boxes.js';
import {
  cascadeFolderRemoval, contractNameClash, contractNameOf, contractText, firstThreadOf,
  folderContractTarget, folderParticipantPaths, localStamp, ownReceipts, prepareMailBranch,
  readContractFields, receiptSession, workspaceLabel, writeReceipt,
} from './exchange-identity.js';
import { invitationLetters, joinFolder, ownFolderAnswer } from './exchange-folders.js';
import {
  declineFolder, folderWriteProblem, inheritFolderExchange, materializeFolderOrchestrator,
  normalizeFolderInput,
} from './exchange-folder-lifecycle.js';

/* 0615: помощники api.js — регистрацией, а не импортом: цикла импортов нет. */
let folderSaveDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setFolderSaveDeps(deps) {
  folderSaveDepsRecord = deps;
}

function folderSaveDeps() {
  if (!folderSaveDepsRecord) {
    throw new Error('api/folder-save: api.js не зарегистрировал помощников (setFolderSaveDeps)');
  }
  return folderSaveDepsRecord;
}

function folderParticipantLabels(runtime, participants) { return folderSaveDeps().folderParticipantLabels(runtime, participants); }
function folderParticipantSetEqual(left, right) { return folderSaveDeps().folderParticipantSetEqual(left, right); }
function readGraph(runtime, root) { return folderSaveDeps().readGraph(runtime, root); }
function resolveStructure(root, structureDir) { return folderSaveDeps().resolveStructure(root, structureDir); }
function resolveStructureFile(root, runtime, relative) { return folderSaveDeps().resolveStructureFile(root, runtime, relative); }
function writeFileAtomic(absolute, text) { return folderSaveDeps().writeFileAtomic(absolute, text); }

/**
 * Папка обмена: создание, замена, удаление и ревизия контракта.
 *
 * Папка живёт в `folders` и не трогает узлы: агентов панель не создаёт. Контракт
 * — манифест в корне ящика (docs/exchange-format.md §8): при создании Rev 1, при
 * действии `contract` ревизия растёт, инициатор сохраняется, приглашённые берутся
 * из participants. Каждый отказ несёт рецепт.
 *
 * При update поля exchange, которых нет в теле, наследуются от существующей
 * записи: панель больше не шлёт threads, но объявленные ветки старых папок
 * должны пережить «Сохранить» (задание 0018).
 *
 * @param runtime - graph runtime (structure folder, participants map, roots).
 * @param root - project root.
 * @param action - add | update | remove | contract | accept | disconnect | join | decline.
 * @param body - папка ({ id, box, exchange, participants, orchestrator }) или { id };
 *   для join/decline — ещё абсолютный путь ящика box из письма-приглашения.
 * @returns `{ status, ok, folder, contract, invitations, receipt }` or `{ status, error, fix }`.
 */
export function saveFolder(runtime, root, action, body) {
  if (action !== 'add' && action !== 'update' && action !== 'remove' && action !== 'contract'
    && action !== 'accept' && action !== 'disconnect' && action !== 'join' && action !== 'decline') {
    return {
      status: 400,
      error: 'действие папки должно быть add, update, remove, contract, accept, disconnect, join или decline',
      fix: 'Передайте action=add, action=update, action=remove, action=contract, action=accept, action=disconnect, action=join или action=decline.',
    };
  }
  const input = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  const folderInput = input.folder && typeof input.folder === 'object' && !Array.isArray(input.folder) ? input.folder : input;
  const id = typeof folderInput.id === 'string' ? folderInput.id.trim()
    : (typeof input.id === 'string' ? input.id.trim() : '');
  /*
   * Отказ не трогает структуру и не требует действительного graph.json: у
   * приглашённого может не быть папки вообще — есть только письмо и путь ящика.
   * Поэтому decline отвечает раньше проверок структуры, а папку (если она есть)
   * читает снисходительно, ради имени контракта и участников.
   */
  if (action === 'decline') {
    let declared = [];
    try {
      const document = JSON.parse(fs.readFileSync(resolveStructure(root, runtime.structureDir).graphFile, 'utf8'));
      if (document && Array.isArray(document.folders)) declared = document.folders;
    } catch {
      declared = [];
    }
    return declineFolder(runtime, root, folderInput, input, declared);
  }
  const payload = readGraph(runtime, root);
  /*
   * 0320: первая папка в новом воркспейсе. Нет каталога структуры/store — это
   * не повод отказывать add: запись создаёт каталог сама (writeFileAtomic), а
   * неявный координатор материализуется ниже. Остальные действия структуру не
   * создают — для них прежний отказ 404.
   */
  if (!payload.exists && action !== 'add') {
    return { status: 404, error: 'в проекте нет папки ' + runtime.structureDir + '/', fix: 'Создайте структуру: папка обмена записывается в ' + runtime.structureDir + '/graph.json.' };
  }
  /*
   * 0191: add и update применяют действие к КОПИИ структуры и проверяют
   * результат (folderWriteProblem — перед записью). Валидация текущей структуры
   * здесь оставляла дедлок: update, который прописывает orchestrator невалидной
   * папке, отклонялся собственной ошибкой, которую должен был исправить.
   * Остальные действия структуру не чинят — для них прежний отказ остаётся.
   */
  const repairing = action === 'add' || action === 'update';
  if (!repairing && payload.errors.length > 0) {
    const first = payload.errors[0];
    return { status: 409, error: 'структура уже недействительна: ' + first.message, fix: first.fix || 'Сначала исправьте ошибки структуры.' };
  }
  const folders = Array.isArray(payload.graph.folders) ? payload.graph.folders : [];

  if (action === 'remove' || action === 'contract') {
    if (!id) return { status: 400, error: 'не указана папка', fix: 'Передайте id папки, например folder-1.' };
    const folder = folders.find((item) => item && item.id === id);
    if (!folder) {
      return { status: 404, error: 'папки «' + id + '» нет в структуре', fix: 'Обновите панель: возможно, папку уже удалили или переименовали.' };
    }
    if (action === 'contract') {
      if (folder.exchange === false) {
        return { status: 409, error: 'у папки «' + id + '» обмен выключен (exchange: false)', fix: 'Включите exchange у папки и повторите: контракт нужен только обмену.' };
      }
      /* 0767: дубликат ящика — до переписывания контракта и приглашений. */
      const duplicate = duplicateBoxProblem({ root, folders, folderId: id });
      if (duplicate) return { status: 409, ...duplicate };
      /*
       * Приглашение адресуется только разрешённому участнику (задание 0024, D3):
       * метка, которая не разрешается в путь, — 409 с названием метки и рецептом.
       * Проверка стоит ДО записи контракта: не переписанный контракт и ноль писем,
       * а не контракт, разосланный в пустоту.
       */
      const resolution = folderParticipantPaths(runtime, root, folder);
      if (resolution.unresolved.length > 0) {
        const label = resolution.unresolved[0];
        /*
         * Отказ не пишет ни контракта, ни письма. Ветку threads он готовит только
         * в тех ящиках папки, которые УЖЕ существуют: «писем нет» — пустой
         * список, а не отсутствующий каталог, и новых каталогов отказ не создаёт.
         */
        prepareMailBranch(runtime, root, folder);
        return {
          status: 409,
          code: 'participant-unresolved',
          label,
          unresolved: resolution.unresolved,
          error: 'метка «' + label + '» не разрешается в воркспейс: приглашение некуда адресовать',
          fix: 'Объявите воркспейс «' + label + '» в реестре (participants в cordis.patch.yml, метка: абсолютный путь) или уберите метку из папки; контракт не переписан, письма не записаны.',
        };
      }
      const target = folderContractTarget(runtime, root, folder);
      if (target.status) return target;
      const existing = readContractFields(target.file);
      const labels = folderParticipantLabels(runtime, folder.participants);
      const me = runtime && typeof runtime.me === 'string' ? runtime.me.trim() : '';
      /*
       * Ревизию поднимает только инициатор контракта (задание 0028, D2): если в
       * ящике объявлен чужой Initiator, ответ 409 с его названием и рецептом, а
       * Rev не растёт и письма не пишутся. Своя метка — runtime.me, иначе метка
       * реестра для нашего корня, если она среди участников папки: без опознания
       * себя отказ не выносится.
       */
      const mappedMe = me ? '' : workspaceLabel(runtime, root);
      const ownLabel = me || (labels.includes(mappedMe) ? mappedMe : '');
      const foreign = existing && existing.initiator && ownLabel
        && existing.initiator.toLowerCase() !== ownLabel.toLowerCase();
      if (foreign) {
        return {
          status: 409,
          code: 'contract-foreign-initiator',
          initiator: existing.initiator,
          error: 'контракт в ящике объявлен инициатором «' + existing.initiator
            + '», а не «' + ownLabel + '»: ревизию поднимает только инициатор',
          fix: 'Попросите инициатора «' + existing.initiator + '» выполнить action=contract в своём воркспейсе: Rev не поднят, письма не записаны.',
        };
      }
      const initiator = (existing && existing.initiator) || (me && labels.includes(me) ? me : (labels[0] || ''));
      const invited = labels.filter((label) => label !== initiator);
      const created = (existing && existing.created) || localStamp();
      const rev = ((existing && existing.rev) || 0) + 1;
      try {
        writeFileAtomic(target.file, contractText({ dir: target.dir, rev, initiator, invited, created }));
      } catch (error) {
        return {
          status: 500,
          error: 'не удалось переписать контракт: ' + (error && error.message ? error.message : 'ошибка'),
          fix: 'Проверьте права на ящик обмена ' + target.dir + ' и повторите.',
        };
      }
      /*
       * Rev+1 — это и есть приглашение (задание 0020): каждый участник, который
       * ещё не ответил квитанцией, получает письмо Status: invitation с Ref на
       * контракт, новой ревизией и абсолютным путём ящика.
       */
      let invitations = [];
      try {
        invitations = invitationLetters(runtime, folder, target, { rev, initiator }, receiptSession(input));
      } catch (error) {
        return {
          status: 500,
          error: 'контракт записан (Rev ' + rev + '), но письма-приглашения не записались: '
            + (error && error.message ? error.message : 'ошибка'),
          fix: 'Проверьте права на ящик обмена ' + target.dir + ' и повторите: ревизия уже поднята.',
        };
      }
      return { status: 200, ok: true, folder: id, contract: { rev, file: target.file }, invitations };
    }
    const relative = folder.file || runtime.structureDir + '/graph.json';
    const absolute = resolveStructureFile(root, runtime, relative);
    if (!absolute) return { status: 400, error: 'файл папки вне папки структуры: ' + relative, fix: 'Проверьте structure/*.json.' };
    let original = null;
    try {
      original = fs.readFileSync(absolute, 'utf8');
      const document = JSON.parse(original);
      if (!document || typeof document !== 'object' || Array.isArray(document) || !Array.isArray(document.folders)) {
        return { status: 409, error: 'в файле ' + relative + ' нет массива folders', fix: 'Исправьте файл вручную.' };
      }
      const kept = document.folders.filter((item) => !(item && item.id === id));
      if (kept.length === document.folders.length) {
        return { status: 404, error: 'папки «' + id + '» нет в файле ' + relative, fix: 'Обновите панель: структура изменилась.' };
      }
      document.folders = kept;
      writeFileAtomic(absolute, JSON.stringify(document, null, 2) + '\n');
    } catch (error) {
      if (original !== null) {
        try { fs.writeFileSync(absolute, original, 'utf8'); } catch { /* the message below is enough */ }
      }
      return { status: 500, error: 'не удалось удалить папку: ' + (error && error.message ? error.message : 'ошибка'), fix: 'Проверьте права на файл структуры.' };
    }
    const after = readGraph(runtime, root);
    if (after.errors.length > 0) {
      try { fs.writeFileSync(absolute, original, 'utf8'); } catch { /* ignore rollback failure */ }
      const first = after.errors[0];
      return { status: 409, error: first.message, fix: first.fix || 'Удаление отменено: структура не прошла проверку.' };
    }
    /*
     * 0296: текущее удаление уже состоялось. Декларацию того же ящика снимаем и
     * у других участников; сбой чужой структуры — предупреждение, а не откат.
     */
    let cascade = { removed: [], warnings: [] };
    try {
      cascade = cascadeFolderRemoval(runtime, root, folder);
    } catch (error) {
      cascade = {
        removed: [],
        warnings: [{ root: root, error: 'каскад не выполнен: ' + (error && error.message ? error.message : 'ошибка') }],
      };
    }
    return {
      status: 200,
      ok: true,
      removed: id,
      file: relative,
      removedIn: cascade.removed,
      warnings: cascade.warnings,
    };
  }

  /*
   * Подключение и отказ по приглашению (задание 0020). join несёт абсолютный путь
   * ящика из письма Box, потому что папки в структуре приглашённого ещё нет;
   * decline вообще не пишет структуру — это письмо, а не запись папки.
   */
  if (action === 'join') return joinFolder(runtime, root, folderInput, input);

  /*
   * Квитанция и отключение: связь в папке включается только явным письмом стороны.
   * accept кладёт ОДНО письмо Status: accepted с Ref на контракт и своим Session;
   * disconnect без квитанции — конфликт с рецептом, после квитанции — письмо
   * Status: disconnected с Ref на собственную квитанцию (docs/exchange-format.md §8).
   */
  if (action === 'accept' || action === 'disconnect') {
    if (!id) return { status: 400, error: 'не указана папка', fix: 'Передайте id папки, например folder-1.' };
    const folder = folders.find((item) => item && item.id === id);
    if (!folder) {
      return { status: 404, error: 'папки «' + id + '» нет в структуре', fix: 'Обновите панель: возможно, папку уже удалили или переименовали.' };
    }
    if (folder.exchange === false) {
      return { status: 409, error: 'у папки «' + id + '» обмен выключен (exchange: false)', fix: 'Включите exchange у папки и повторите: квитанция нужна только обмену.' };
    }
    if (action === 'accept') {
      /* 0767: квитанция не пишется, пока в структуре есть дубликат ящика. */
      const duplicate = duplicateBoxProblem({ root, folders, folderId: id });
      if (duplicate) return { status: 409, ...duplicate };
    }
    const target = folderContractTarget(runtime, root, folder);
    if (target.status) return target;
    const me = workspaceLabel(runtime, root);
    const labels = folderParticipantLabels(runtime, folder.participants);
    const contract = readContractFields(target.file) || { rev: 0, initiator: '', created: '' };
    const contractRef = path.relative(target.dir, target.file).split(path.sep).join('/');
    /* 0770: квитанция и отключение несут Rev текущей ревизии; без Rev в контракте — Rev 1. */
    const rev = Number.isInteger(contract.rev) && contract.rev > 0 ? contract.rev : 1;
    const initiator = contract.initiator || labels.find((label) => label !== me) || me;
    const sessionInfo = receiptSession(input);
    const session = sessionInfo.session;
    if (action === 'accept') {
      /*
       * Идемпотентность (задание 0047, D2; docs/exchange-format.md §8: одна
       * квитанция на пару папка-сторона). Если у стороны уже есть действующая
       * квитанция accepted по этой папке, второе письмо НЕ пишется: ответ 200
       * отдаёт прежнюю квитанцию и alreadyAccepted: true. Двойной клик по
       * кнопке «Принять папку» больше не плодит письма в ящике.
       *
       * Отключение сильнее квитанции: после Status: disconnected старый приём
       * не действует (§8 «старые приёмы истекли»), поэтому включение снова —
       * это новое письмо accepted, а не alreadyAccepted.
       */
      const answer = ownFolderAnswer(target.dir, me, contractRef, rev);
      if (answer && String(answer.status).toLowerCase() === 'accepted') {
        return {
          status: 200,
          ok: true,
          folder: folder.id,
          receipt: path.relative(target.dir, answer.file).split(path.sep).join('/'),
          session,
          ...(sessionInfo.source === 'absent' ? { sessionSource: 'absent' } : {}),
          ref: contractRef,
          alreadyAccepted: true,
        };
      }
      const thread = firstThreadOf(folder, target.dir);
      let receipt;
      try {
        receipt = writeReceipt(target.dir, thread, {
          from: me,
          to: initiator,
          status: 'accepted',
          session,
          sessionSource: sessionInfo.source,
          ref: contractRef,
          /* 0770: accepted-квитанция относится только к текущей Rev контракта. */
          extra: ['Rev: ' + rev],
          subject: 'приглашение в папку принято',
          body: 'Приглашение в папку «' + folder.id + '» принято. Обмен включён.\n— ' + me,
        });
      } catch (error) {
        return {
          status: 500,
          error: 'не удалось записать квитанцию: ' + (error && error.message ? error.message : 'ошибка'),
          fix: 'Проверьте права на ящик обмена ' + target.dir + ' и повторите.',
        };
      }
      return {
        status: 200,
        ok: true,
        folder: folder.id,
        receipt,
        session,
        ...(sessionInfo.source === 'absent' ? { sessionSource: 'absent' } : {}),
        ref: contractRef,
        alreadyAccepted: false,
      };
    }
    /*
     * Квитанция именно этой папки: Ref квитанции адресует её контракт
     * (задание 0063). Самая поздняя квитанция ящика — чужая, если папок
     * несколько; у папки без квитанции отключаться не от чего.
     */
    const receipts = ownReceipts(target.dir, me, contractRef, rev);
    if (receipts.length === 0) {
      return {
        status: 409,
        error: 'у папки «' + id + '» нет квитанции: отключаться не от чего',
        fix: 'сначала примите приглашение (accept)',
      };
    }
    /*
     * Идемпотентность отключения (задание 0065, D1; docs/exchange-format.md §8).
     * Действующее отключение этой стороны по этой папке — письмо Status:
     * disconnected, чей Ref ведёт на свою квитанцию (или на контракт папки) и
     * которое позже любого нового accepted по той же папке. Тогда второе письмо
     * не пишется: ответ 200 отдаёт путь существующего отключения и
     * alreadyDisconnected: true. Новый accept («старые приёмы истекли») снимает
     * это состояние — следующее отключение снова пишет письмо.
     */
    const answer = ownFolderAnswer(target.dir, me, contractRef, rev);
    if (answer && String(answer.status).toLowerCase() === 'disconnected') {
      return {
        status: 200,
        ok: true,
        folder: folder.id,
        receipt: path.relative(target.dir, answer.file).split(path.sep).join('/'),
        session,
        ...(sessionInfo.source === 'absent' ? { sessionSource: 'absent' } : {}),
        ref: answer.ref,
        alreadyDisconnected: true,
      };
    }
    const own = receipts[0];
    const thread = own.thread || firstThreadOf(folder, target.dir);
    const ownRef = path.relative(target.dir, own.file).split(path.sep).join('/');
    let receipt;
    try {
      receipt = writeReceipt(target.dir, thread, {
        from: me,
        to: initiator,
        status: 'disconnected',
        session,
        sessionSource: sessionInfo.source,
        ref: ownRef,
        /* 0770: отключение действует только в пределах текущей Rev. */
        extra: ['Rev: ' + rev],
        subject: 'отключение от папки',
        body: 'Отключение от папки «' + folder.id + '». Связь прекращена.\n— ' + me,
      });
    } catch (error) {
      return {
        status: 500,
        error: 'не удалось записать отключение: ' + (error && error.message ? error.message : 'ошибка'),
        fix: 'Проверьте права на ящик обмена ' + target.dir + ' и повторите.',
      };
    }
    return {
      status: 200,
      ok: true,
      folder: folder.id,
      receipt,
      session,
      ...(sessionInfo.source === 'absent' ? { sessionSource: 'absent' } : {}),
      ref: ownRef,
      alreadyDisconnected: false,
    };
  }

  /*
   * 0375: прежняя запись ищется ДО сверки полей: объявленные пути папки — часть
   * адресации, и сохранение без правок обязано их унаследовать, а не заменить
   * путями реестра. Файл читает graph.js, поэтому existing.paths — то, что
   * объявлено в structure/*.json.
   */
  const requestedFolderId = typeof folderInput.id === 'string' ? folderInput.id.trim() : '';
  const existingFolder = folders.find((item) => item && item.id === requestedFolderId) || null;
  const normalized = normalizeFolderInput(runtime, root, payload, folderInput, existingFolder);
  if (normalized.status) return normalized;
  let folder = normalized.folder;
  const existing = existingFolder;
  /*
   * 0335: новая папка получает uid сразу; у существующей uid неизменяем —
   * правка панели не переписывает адресный ключ, даже если тело его не несёт.
   * Старые папки без uid читаются как раньше (dual-read).
   */
  if (action === 'update' && existing && typeof existing.uid === 'string' && existing.uid.trim()) {
    folder.uid = existing.uid.trim();
  } else if (action === 'add' && !folder.uid) {
    folder.uid = randomUUID();
  }

  if (action === 'add') {
    if (existing) {
      return { status: 409, error: 'папка «' + folder.id + '» уже есть в структуре', fix: 'Выберите другой id или откройте портал папки и измените её.' };
    }
  } else if (!existing) {
    return { status: 404, error: 'папки «' + folder.id + '» нет в структуре', fix: 'Обновите панель: возможно, папку уже удалили. Новую создайте выносом «Папки» из библиотеки.' };
  } else {
    /*
     * Правка не стирает объявленные ветки: тело панели их больше не несёт,
     * а у старых папок exchange.threads остаётся источником первой ветки
     * для квитанции.
     */
    folder = inheritFolderExchange(folder, existing);
  }

  /*
   * Имя контракта уникально на папку в одном ящике (задание 0024, D4): совпадение
   * с контрактом другой папки — 409 со свободным именем, а не общий файл.
   * Умолчание contract-<id>.md записывается в exchange явно: так панель и
   * сторож обмена видят одно и то же имя, а не два разных умолчания.
   */
  const clash = contractNameClash(runtime, root, folder, folders);
  if (clash) return clash;
  if (folder.exchange !== false) {
    const contractName = contractNameOf(folder);
    folder = {
      ...folder,
      exchange: folder.exchange && typeof folder.exchange === 'object' && !Array.isArray(folder.exchange)
        ? { ...folder.exchange, contract: contractName }
        : { contract: contractName },
    };
  }

  /*
   * Новую папку панель пишет в structure/graph.json — тот же файл, что и
   * стартовая структура: папка не принадлежит ни одному узлу, поэтому её место
   * в общем файле. Существующую правят в том файле, где она объявлена.
   */
  const relative = action === 'update' && existing && existing.file
    ? existing.file
    : runtime.structureDir + '/graph.json';
  const absolute = resolveStructureFile(root, runtime, relative);
  if (!absolute) return { status: 400, error: 'файл папки вне папки структуры: ' + relative, fix: 'Проверьте structure/*.json.' };
  let original = null;
  try {
    original = fs.existsSync(absolute) ? fs.readFileSync(absolute, 'utf8') : null;
    const document = original === null ? { version: GRAPH_VERSION, folders: [] } : JSON.parse(original);
    if (!document || typeof document !== 'object' || Array.isArray(document)) {
      return { status: 409, error: 'файл ' + relative + ' — не JSON-объект', fix: 'Исправьте файл вручную.' };
    }
    if (document.folders !== undefined && !Array.isArray(document.folders)) {
      return { status: 409, error: 'в файле ' + relative + ' folders — не массив', fix: 'Исправьте файл вручную.' };
    }
    const list = Array.isArray(document.folders) ? document.folders : [];
    if (action === 'add') {
      /* 0320: координатор уже есть неявно — первая папка делает его явным. */
      materializeFolderOrchestrator(payload, document, folder);
      document.folders = list.concat([folder]);
    } else {
      const at = list.findIndex((item) => item && item.id === folder.id);
      if (at === -1) {
        return { status: 404, error: 'папки «' + folder.id + '» нет в файле ' + relative, fix: 'Обновите панель: структура изменилась.' };
      }
      document.folders = list.map((item, index) => (index === at ? folder : item));
    }
    /*
     * 0191: решение принимается на копии структуры до записи. Раньше проверка
     * стояла только на текущей структуре (и выше, и после записи), поэтому
     * невалидный результат всё равно попадал на диск и откатывался. Теперь
     * отказ не трогает файл, а прежний текст 409 сохранён.
     */
    const serialized = JSON.stringify(document, null, 2) + '\n';
    const problem = folderWriteProblem(runtime, root, relative, serialized, folder.id);
    if (problem) return problem;
    writeFileAtomic(absolute, serialized);
  } catch (error) {
    if (original !== null) {
      try { fs.writeFileSync(absolute, original, 'utf8'); } catch { /* the message below is enough */ }
    }
    /*
     * 0191: битый JSON самого файла папки — не сбой записи, а невалидная
     * структура: действие к такой копии не применить. Прежний отказ 409
     * сохраняется (раньше его выносила проверка текущей структуры), 500 здесь
     * врал бы о правах на файл.
     */
    if (error instanceof SyntaxError) {
      const first = (payload.errors || []).find((item) => item && item.file === relative) || null;
      return {
        status: 409,
        error: 'структура уже недействительна: '
          + (first ? first.message : 'файл ' + relative + ' не разбирается как JSON'),
        fix: (first && first.fix) || 'Исправьте файл вручную.',
      };
    }
    return { status: 500, error: 'не удалось записать папку: ' + (error && error.message ? error.message : 'ошибка'), fix: 'Проверьте права на файл структуры.' };
  }
  const after = readGraph(runtime, root);
  if (after.errors.length > 0) {
    try {
      if (original === null) fs.rmSync(absolute, { force: true });
      else fs.writeFileSync(absolute, original, 'utf8');
    } catch { /* ignore rollback failure */ }
    const first = after.errors[0];
    return { status: 409, error: first.message, fix: first.fix || 'Запись отменена: структура не прошла проверку.' };
  }
  /*
   * Запись панели несёт карту путей рядом с метками (задание 0024). С 0375
   * graph.js отдаёт объявленные пути сам, поэтому paths ответа — ровно то, что
   * записано в structure/*.json (канонический вид из normalizeFolderInput).
   */
  const savedFolder = (after.graph.folders || []).find((item) => item && item.id === folder.id) || folder;
  const written = { ...savedFolder, paths: folder.paths };

  /* Выключенный обмен контракта не требует: письма некуда писать. */
  if (folder.exchange === false) {
    return { status: 200, ok: true, folder: written, ...(action === 'update' ? { file: relative } : {}) };
  }
  const target = folderContractTarget(runtime, root, written);
  if (target.status) {
    try {
      if (original === null) fs.rmSync(absolute, { force: true });
      else fs.writeFileSync(absolute, original, 'utf8');
    } catch { /* ignore rollback failure */ }
    return target;
  }
  /*
   * Правка папки, у которой контракта ещё нет, его создаёт (Rev 1): папка,
   * объявленная в structure/graph.json без контракта, — черновик, а сохранение
   * из панели означает «папка настроена».
   */
  /*
   * 0323: правка, меняющая состав участников, переиздаёт контракт (Rev+1) и
   * приглашает добавленных. Правка без изменения состава контракт не трогает:
   * ревизия — договор о составе, а не отметка о нажатии «Сохранить».
   */
  const existingContract = readContractFields(target.file);
  if (action === 'update' && existingContract) {
    const before = folderParticipantLabels(runtime, existing && existing.participants);
    const afterLabels = folderParticipantLabels(runtime, written.participants);
    if (folderParticipantSetEqual(before, afterLabels)) {
      return { status: 200, ok: true, folder: written, file: relative };
    }
    const me = runtime && typeof runtime.me === 'string' ? runtime.me.trim() : '';
    const initiator = existingContract.initiator
      || (me && afterLabels.includes(me) ? me : (afterLabels[0] || ''));
    const invited = afterLabels.filter((label) => label !== initiator);
    const rev = (existingContract.rev || 0) + 1;
    try {
      writeFileAtomic(target.file, contractText({
        dir: target.dir,
        rev,
        initiator,
        invited,
        created: existingContract.created || localStamp(),
      }));
    } catch (error) {
      try {
        if (original === null) fs.rmSync(absolute, { force: true });
        else fs.writeFileSync(absolute, original, 'utf8');
      } catch { /* the message below is enough */ }
      return {
        status: 500,
        error: 'папка не обновлена: контракт не переписался (' + (error && error.message ? error.message : 'ошибка') + ')',
        fix: 'Проверьте права на ящик ' + target.dir + ' и повторите: ревизия не поднята, запись папки отменена.',
      };
    }
    /*
     * 0770: новая ревизия (update) приглашает всех участников, кроме инициатора,
     * у которых нет ответа на ЭТУ ревизию. Уже ответившие на прошлую Rev тоже
     * получают приглашение — их прежняя квитанция не действует.
     */
    let invitations = [];
    {
      try {
        invitations = invitationLetters(
          runtime,
          written,
          target,
          { rev, initiator },
          receiptSession(input),
        );
      } catch (error) {
        return {
          status: 500,
          error: 'папка обновлена и контракт переиздан (Rev ' + rev + '), но письма-приглашения не записались: '
            + (error && error.message ? error.message : 'ошибка'),
          fix: 'Проверьте права на ящик ' + target.dir + ' и повторите: ревизия уже поднята.',
        };
      }
    }
    return {
      status: 200,
      ok: true,
      folder: written,
      file: relative,
      contract: { rev, file: target.file },
      invitations,
    };
  }
  const labels = folderParticipantLabels(runtime, written.participants);
  const me = runtime && typeof runtime.me === 'string' ? runtime.me.trim() : '';
  const initiator = me && labels.includes(me) ? me : (labels[0] || '');
  const invited = labels.filter((label) => label !== initiator);
  try {
    writeFileAtomic(target.file, contractText({ dir: target.dir, rev: 1, initiator, invited, created: localStamp() }));
  } catch (error) {
    try {
      if (original === null) fs.rmSync(absolute, { force: true });
      else fs.writeFileSync(absolute, original, 'utf8');
    } catch { /* ignore rollback failure */ }
    return {
      status: 500,
      error: 'папка не создана: контракт не записался в ящик (' + (error && error.message ? error.message : 'ошибка') + ')',
      fix: 'Проверьте права на ящик ' + target.dir + ' и повторите.',
    };
  }
  /*
   * 0323: создание папки с участниками сразу рассылает приглашения: ждать
   * отдельного action=contract человеку не нужно. Invited в Rev 1 уже называет
   * всех, кроме инициатора.
   */
  let invitations = [];
  try {
    invitations = invitationLetters(runtime, written, target, { rev: 1, initiator }, receiptSession(input));
  } catch (error) {
    return {
      status: 500,
      error: 'папка создана (Rev 1), но письма-приглашения не записались: '
        + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на ящик ' + target.dir + ' и повторите: контракт уже записан.',
    };
  }
  return { status: 200, ok: true, folder: written, file: relative, contract: { rev: 1, file: target.file }, invitations };
}
