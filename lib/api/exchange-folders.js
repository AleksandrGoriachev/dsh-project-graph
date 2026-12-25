/**
 * Вступление в папку обмена (0613): квитанции папки, объявления ящиков,
 * идентификаторы папок, backupStamp и joinFolder; тела перенесены из lib/api.js
 * дословно.
 *
 * api.js остаётся проводкой: помощники api.js модуль получает регистрацией
 * setExchangeFoldersDeps (тот же приём, что setNodeDeps). Квитанции, контракты и
 * ветки читает lib/api/exchange-identity.js, ящики — lib/boxes.js.
 */
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { duplicateBoxProblem, resolveBoxes } from '../boxes.js';
import { GRAPH_VERSION } from '../graph.js';
import { readDeclaredStructure } from '../obligations.js';
import {
  CONTRACT_DEFAULT, declaredThreadOf, exchangeThreadsOf, firstThreadOf, folderContractTarget,
  identityWarnings, invitationThreadOf, letterAddressesFor, normalizeLetterRef, readContractFields,
  readLetterHead, receiptSession, registryRowFor, sideIdentity, storedFolderPaths, writeReceipt,
} from './exchange-identity.js';

/* 0613: помощники api.js — регистрацией, а не импортом: цикла импортов нет. */
let exchangeFoldersDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setExchangeFoldersDeps(deps) {
  exchangeFoldersDepsRecord = deps;
}

function foldersDeps() {
  if (!exchangeFoldersDepsRecord) {
    throw new Error('api/exchange-folders: api.js не зарегистрировал помощников (setExchangeFoldersDeps)');
  }
  return exchangeFoldersDepsRecord;
}

function readGraph(runtime, root) { return foldersDeps().readGraph(runtime, root); }
function resolveStructureFile(root, runtime, relative) { return foldersDeps().resolveStructureFile(root, runtime, relative); }
function writeFileAtomic(absolute, text) { return foldersDeps().writeFileAtomic(absolute, text); }
function messageFiles(dirs) { return foldersDeps().messageFiles(dirs); }
function declaredExchangeWorkspaces(runtime, allowed) { return foldersDeps().declaredExchangeWorkspaces(runtime, allowed); }
function commonParent(roots) { return foldersDeps().commonParent(roots); }
function samePath(left, right) { return foldersDeps().samePath(left, right); }
function folderParticipantLabels(runtime, participants) { return foldersDeps().folderParticipantLabels(runtime, participants); }
function participantLabel(value, map) { return foldersDeps().participantLabel(value, map); }
function inheritFolderExchange(folder, existing) { return foldersDeps().inheritFolderExchange(folder, existing); }

/** 0335: uid папки — UUID v4 (та же форма, что проверяет lib/graph.js). */
const FOLDER_UID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

/** Письма автора в ящике с mtime и относительным именем для тай-брейка. */
function authorHeads(boxDir, label) {
  const author = String(label || '').trim().toLowerCase();
  if (!author) return [];
  const heads = [];
  for (const entry of messageFiles([boxDir])) {
    const head = readLetterHead(entry.file);
    if (!head || String(head.from || '').trim().toLowerCase() !== author) continue;
    heads.push({ ...head, mtime: Number(entry.mtimeMs) || 0,
      relative: normalizeLetterRef(path.relative(boxDir, head.file)) });
  }
  return heads;
}

/**
 * Ответы (accepted/disconnected) по контракту и ревизии. Ref accepted адресует
 * контракт, Ref отключения — свою квитанцию; чужие папки не учитываются (0047,
 * 0770). Отключение связано с контрактом и через устаревшую квитанцию.
 */
function folderAnswers(heads, contractRef, rev) {
  const wanted = normalizeLetterRef(contractRef);
  const currentRev = Number.isInteger(rev) && rev > 0 ? rev : null;
  const accepted = heads.filter((head) => String(head.status || '').toLowerCase() === 'accepted'
    && (!wanted || normalizeLetterRef(head.ref) === wanted));
  const receiptPaths = new Set(accepted.map((head) => head.relative));
  const answers = heads.filter((head) => {
    if (currentRev !== null && head.rev !== currentRev) return false;
    const status = String(head.status || '').toLowerCase();
    if (status === 'accepted') return accepted.includes(head);
    if (status !== 'disconnected') return false;
    const ref = normalizeLetterRef(head.ref);
    return receiptPaths.has(ref) || (wanted !== '' && ref === wanted);
  });
  return { answers, wanted, currentRev };
}

/**
 * Последний ответ стороны по контракту: accepted/disconnected (0047, D2).
 * Самое позднее письмо: Date, mtime, затем относительное имя (0625, 0629).
 */
function ownFolderAnswer(boxDir, label, contractRef, rev) {
  const { answers } = folderAnswers(authorHeads(boxDir, label), contractRef, rev);
  if (answers.length === 0) return null;
  return answers.reduce((newest, head) => {
    if (!newest) return head;
    if (head.at > newest.at) return head;
    if (head.at === newest.at && head.mtime > newest.mtime) return head;
    if (head.at === newest.at && head.mtime === newest.mtime && head.relative > newest.relative) return head;
    return newest;
  }, null);
}

/**
 * Ответил ли участник на приглашение: accepted/disconnected этой ревизии этого
 * контракта (0020; 0770). Прошлые ревизии и чужие папки не блокируют; письмо
 * без Rev — Rev 1; отключение связано с контрактом через свою квитанцию или Ref.
 */
function hasAnyReceipt(boxDir, label, contractRef, rev) {
  const heads = authorHeads(boxDir, label);
  if (heads.length === 0) return false;
  const { answers, wanted, currentRev } = folderAnswers(heads, contractRef, rev);
  if (wanted) return answers.length > 0;
  return heads.some((head) => {
    if (currentRev !== null && head.rev !== currentRev) return false;
    const status = String(head.status || '').toLowerCase();
    return status === 'accepted' || status === 'disconnected';
  });
}

/**
 * Письма-приглашения после записи контракта (Rev+1).
 *
 * Приглашается каждый участник папки, кроме инициатора и того, кто уже ответил
 * на ЭТУ ревизию контракта квитанцией accepted или отключением disconnected
 * (0770: ответ прошлой ревизии приглашение не блокирует). Приглашение несёт Rev
 * новой ревизии и абсолютный путь ящика (Box): без него приглашённый не знает,
 * куда подключаться, а вывести путь из метки нельзя.
 */
function invitationLetters(runtime, folder, target, contract, sessionInfo) {
  const session = sessionInfo && typeof sessionInfo === 'object'
    ? String(sessionInfo.session || '')
    : String(sessionInfo || '');
  const sessionSource = sessionInfo && typeof sessionInfo === 'object' ? String(sessionInfo.source || '') : '';
  const labels = folderParticipantLabels(runtime, folder.participants);
  const initiator = contract.initiator || labels[0] || '';
  const labelsToInvite = labels.filter((label) => label !== initiator);
  const thread = firstThreadOf(folder, target.dir);
  const contractRef = path.relative(target.dir, target.file).split(path.sep).join('/');
  /*
   * Box — АБСОЛЮТНЫЙ путь ящика в том виде, в каком его понимает файловая
   * система приглашённого (на Windows — диск и обратные слэши). Именно это
   * значение приглашённый передаёт в join; вывести путь из метки нельзя.
   */
  const boxPath = path.resolve(target.dir);
  const written = [];
  for (const label of labelsToInvite) {
    if (hasAnyReceipt(target.dir, label, contractRef, contract.rev)) continue;
    const file = writeReceipt(target.dir, thread, {
      from: initiator,
      to: label,
      status: 'invitation',
      session,
      sessionSource,
      ref: contractRef,
      /*
       * Folder-Id рядом с Rev/Box (задание 0201, C3): приглашённый получает
       * точный id папки прямо из шапки письма, а не выуживает его из Subject.
       */
      extra: ['Rev: ' + contract.rev, 'Box: ' + boxPath, 'Folder-Id: ' + folder.id,
        /* 0335: uid — стабильный адрес папки; старые письма без него читаются по id. */
        ...(typeof folder.uid === 'string' && folder.uid.trim() ? ['Folder-Uid: ' + folder.uid.trim()] : [])],
      subject: 'приглашение в папку обмена',
      body: 'Приглашение в папку «' + folder.id + '» (контракт ' + contractRef + ', ревизия ' + contract.rev + ').\n'
        + 'Ящик: ' + boxPath + '\n'
        + 'Принять папку — действие join с этим путём ящика, отказаться — действие decline.\n'
        + '— ' + initiator,
    });
    written.push({ to: label, file });
  }
  return written;
}

/**
 * Объявление ящика для записи join.
 *
 * Приглашённый получил АБСОЛЮТНЫЙ путь ящика, а формат папки хранит только
 * относительный: внутри своего воркспейса — root: workspace, вне его — root: shared
 * от общего каталога участников. Если общего каталога нет, это отказ с рецептом,
 * а не абсолютный путь в structure/graph.json.
 */
function boxDeclarationFor(runtime, root, boxDir, participantPaths = []) {
  const workspace = path.resolve(String(root));
  const box = path.resolve(String(boxDir));
  const contains = (base, target) => {
    const relative = path.relative(base, target);
    if (relative === '') return true;
    return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative);
  };
  if (contains(workspace, box)) {
    const relative = path.relative(workspace, box);
    if (!relative) {
      return {
        error: 'ящик совпадает с корнем воркспейса «' + workspace + '»',
        fix: 'Укажите ящик отдельным каталогом, например coordination внутри воркспейса.',
      };
    }
    return { box: { path: relative.split(path.sep).join('/'), root: 'workspace' } };
  }
  /*
   * 0335: база общего ящика выводится из ПУТЕЙ УЧАСТНИКОВ этой папки
   * (folder.paths / joinPaths), а не из всех allowedRoots. Второй участник может
   * быть открыт в другом профиле или на другом диске, и тогда прежняя база
   * (allowedRoots) давала box.path, который читатель резолвил в другой каталог.
   * Читатель (resolveBox) считает базу из folder.paths — писатель обязан считать
   * её по тому же правилу; расхождение ловится round-trip проверкой до записи.
   */
  const participants = [];
  for (const value of Array.isArray(participantPaths) ? participantPaths : []) {
    if (typeof value !== 'string' || !value.trim()) continue;
    const resolved = path.resolve(value.trim());
    if (!participants.some((item) => samePath(item, resolved))) participants.push(resolved);
  }
  let base = '';
  if (participants.length >= 2) {
    base = commonParent(participants);
    if (!base || !contains(base, box)) {
      return {
        error: 'ящик ' + box + ' вне общего каталога участников папки: ' + participants.join(', '),
        fix: 'Положите ящик внутрь общего каталога участников или укажите box.root: workspace, если ящик лежит внутри своего воркспейса.',
      };
    }
  } else {
    /*
     * Путей участников меньше двух (приглашённый знает только себя) — прежний
     * резерв: объявленные воркспейсы структуры, затем allowedRoots. Дальше база
     * поднимается от своего корня, пока не накроет ящик; round-trip в join
     * отвергнет объявление, если читатель резолвит его иначе.
     */
    const allowed = typeof runtime.allowedRoots === 'function' ? runtime.allowedRoots() : [workspace];
    const scope = [workspace];
    const push = (value) => {
      if (typeof value !== 'string' || !value.trim()) return;
      const resolved = path.resolve(value);
      if (!scope.some((item) => samePath(item, resolved))) scope.push(resolved);
    };
    const declared = declaredExchangeWorkspaces(runtime, allowed);
    if (declared.length > 0) for (const item of declared) push(item);
    else for (const item of allowed) push(item);
    base = commonParent(scope);
    if (!contains(base, box)) {
      let candidate = path.dirname(workspace);
      while (!contains(candidate, box) && path.dirname(candidate) !== candidate) candidate = path.dirname(candidate);
      if (contains(candidate, box)) base = candidate;
    }
    if (!contains(base, box)) {
      return {
        error: 'ящик ' + box + ' вне общего каталога участников',
        fix: 'Общего каталога нет: положите ящик внутрь своего воркспейса (box.root: workspace) или откройте второй воркспейс в панели.',
      };
    }
  }
  const relative = path.relative(base, box);
  if (!relative || path.isAbsolute(relative)) {
    return {
      error: 'не удалось выразить ящик относительным путём: ' + box,
      fix: 'Укажите ящик отдельным каталогом внутри общего корня участников.',
    };
  }
  return { box: { path: relative.split(path.sep).join('/'), root: 'shared' } };
}

/** Относительный box.path сравнивается без слэшей, ведущего «./» и хвостового «/». */
function normalizeDeclaredBoxPath(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return '';
  const normalized = text.replace(/\\/gu, '/').replace(/^\.\//u, '').replace(/\/+$/u, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/** box.root по умолчанию shared — так же, как его читает lib/graph.js. */
function normalizeDeclaredBoxRoot(value) {
  const text = typeof value === 'string' ? value.trim().toLowerCase() : '';
  return text === 'workspace' ? 'workspace' : 'shared';
}

/** Метки участников как множество: порядок списка не делает папку другой. */
function sameParticipantSet(left, right) {
  const key = (list) => (Array.isArray(list) ? list : [])
    .map((item) => String(item || '').trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join('\n');
  return key(left) === key(right);
}

/**
 * Чем id уже занят другой папкой (задание 0201, C1): box.path, exchange.contract,
 * participants, paths.
 *
 * Повторный join той же папки — не конфликт: box тех же очертаний и контракт из
 * прежней записи (join его наследует) совпадают. Расхождение контракта видно
 * только по явному имени в теле: унаследованное имя конфликтом не считается.
 *
 * box.path сравнивается в одной системе отсчёта (root). Если root'ы разные,
 * относительные пути не доказывают «другую папку» сами по себе; доказательством
 * остаётся существующий ящик прежней записи, отличный от ящика письма: такой
 * join затёр бы живую папку, а не дописал недостающую.
 */
function folderIdConflict(runtime, root, existingFolder, nextFolder, requestedContract, boxDir) {
  if (!existingFolder) return null;
  const fields = [];
  const currentBox = existingFolder.box && typeof existingFolder.box === 'object' ? existingFolder.box : {};
  const nextBox = nextFolder.box && typeof nextFolder.box === 'object' ? nextFolder.box : {};
  const currentPath = normalizeDeclaredBoxPath(currentBox.path);
  const nextPath = normalizeDeclaredBoxPath(nextBox.path);
  if (currentPath && nextPath && currentPath !== nextPath) {
    let different = normalizeDeclaredBoxRoot(currentBox.root) === normalizeDeclaredBoxRoot(nextBox.root);
    if (!different) {
      const currentTarget = folderContractTarget(runtime, root, existingFolder);
      let currentStat = null;
      if (currentTarget && !currentTarget.status && currentTarget.dir) {
        try { currentStat = fs.statSync(currentTarget.dir); } catch { currentStat = null; }
      }
      different = Boolean(currentStat && currentStat.isDirectory() && !samePath(currentTarget.dir, boxDir));
    }
    if (different) fields.push('box.path');
  }
  const currentContract = existingFolder.exchange && typeof existingFolder.exchange === 'object'
    && typeof existingFolder.exchange.contract === 'string'
    ? existingFolder.exchange.contract.trim()
    : '';
  if (currentContract && requestedContract
    && normalizeLetterRef(currentContract) !== normalizeLetterRef(requestedContract)) {
    fields.push('exchange.contract');
  }
  const currentLabels = folderParticipantLabels(runtime, existingFolder.participants);
  if (!sameParticipantSet(currentLabels, nextFolder.participants)) fields.push('participants');
  const storedPaths = storedFolderPaths(runtime, root, existingFolder);
  const nextPaths = nextFolder.paths && typeof nextFolder.paths === 'object' ? nextFolder.paths : {};
  for (const label of Object.keys(storedPaths)) {
    if (!Object.prototype.hasOwnProperty.call(nextPaths, label)) continue;
    if (!samePath(storedPaths[label], nextPaths[label])) {
      fields.push('paths');
      break;
    }
  }
  return fields.length > 0 ? fields : null;
}

/**
 * Свободные id для отказа id-conflict: следующий номер за занятым. Отдельное
 * имя без цифры получает пару «<id>-2»: панель и человек видят вариант, а не
 * голое «занято».
 */
function freeFolderIds(folders, id) {
  const taken = new Set((Array.isArray(folders) ? folders : [])
    .map((item) => (item && typeof item.id === 'string' ? item.id.trim().toLowerCase() : ''))
    .filter(Boolean));
  const text = String(id || '').trim();
  const match = /^(.*?)(\d+)$/u.exec(text);
  const base = match ? match[1] : text + '-';
  let next = match ? Number.parseInt(match[2], 10) + 1 : 2;
  const free = [];
  for (let guard = 0; free.length < 3 && guard < 1000; guard += 1) {
    const candidate = base + next;
    next += 1;
    if (!taken.has(candidate.toLowerCase())) free.push(candidate);
  }
  return free;
}

/** Метка backup структуры: локальное время без «:», чтобы имя годилось файловой системе. */
function backupStamp(date = new Date()) {
  const pad = (value) => String(Math.trunc(Math.abs(value))).padStart(2, '0');
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + 'T' + pad(date.getHours()) + '-' + pad(date.getMinutes()) + '-' + pad(date.getSeconds())
    + '-' + String(date.getMilliseconds()).padStart(3, '0');
}

/**
 * Подключение по приглашению (задание 0020).
 *
 * Тело несёт абсолютный путь ящика (Box из письма), участников и оркестратора.
 * Папка записывается в structure/graph.json приглашённого, затем пишется квитанция
 * accepted с Ref на контракт — та же, что у действия accept.
 *
 * Задание 0201: занятый id другой папкой — отказ 409 id-conflict (reason,
 * freeIds) без записи; force:true заменяет запись только после backup
 * structure/graph.json.bak-<stamp>, путь backup возвращается в ответе.
 */
function joinFolder(runtime, root, folderInput, input) {
  const body = input && typeof input === 'object' ? input : {};
  const requestedId = typeof folderInput.id === 'string' ? folderInput.id.trim() : '';
  /*
   * 0335: папку можно назвать uid (Folder-Uid письма) — id у сторон разный, uid
   * один. uid ищется по локальной структуре; старые письма без него называют
   * только id, и тогда поведение прежнее.
   */
  const requestedUid = [folderInput.uid, folderInput.folderUid, body.uid, body.folderUid]
    .find((value) => typeof value === 'string' && value.trim());
  const uid = typeof requestedUid === 'string' ? requestedUid.trim().toLowerCase() : '';
  if (uid && !FOLDER_UID.test(uid)) {
    return {
      status: 400,
      code: 'folder-uid-invalid',
      error: 'uid папки «' + uid + '» должен быть UUID v4',
      fix: 'Передайте uid из поля Folder-Uid письма-приглашения или уберите поле и подключайтесь по id.',
    };
  }
  if (!requestedId && !uid) {
    return { status: 400, error: 'не указана папка', fix: 'Передайте id или uid папки из письма-приглашения, например folder-1.' };
  }
  /* Локальный id: сначала id из письма; если назван только uid — он определится ниже. */
  let id = requestedId;
  const rawBox = typeof folderInput.box === 'string' ? folderInput.box.trim()
    : (folderInput.box && typeof folderInput.box === 'object' && typeof folderInput.box.path === 'string'
      ? folderInput.box.path.trim()
      : (typeof body.box === 'string' ? body.box.trim() : ''));
  if (!rawBox || !path.isAbsolute(rawBox)) {
    return {
      status: 400,
      error: 'для join нужен box — абсолютный путь ящика из письма-приглашения',
      fix: 'Передайте box: "C:/…/coordination" — значение поля Box в шапке письма Status: invitation.',
    };
  }
  const boxDir = path.resolve(rawBox);
  let stat = null;
  try {
    stat = fs.statSync(boxDir);
  } catch {
    stat = null;
  }
  if (!stat || !stat.isDirectory()) {
    return {
      status: 400,
      error: 'ящика нет по пути ' + boxDir,
      fix: 'Проверьте поле Box в письме-приглашении: папка обмена должна существовать.',
    };
  }
  const payload = readGraph(runtime, root);
  if (!payload.exists) {
    return { status: 404, error: 'в проекте нет папки ' + runtime.structureDir + '/', fix: 'Создайте структуру: папка обмена записывается в ' + runtime.structureDir + '/graph.json.' };
  }
  if (payload.errors.length > 0) {
    const first = payload.errors[0];
    return { status: 409, error: 'структура уже недействительна: ' + first.message, fix: first.fix || 'Сначала исправьте ошибки структуры.' };
  }
  /*
   * Запись папки приглашённого могла уже существовать (повторный join после
   * отключения). Её exchange — threads и имя контракта — наследуется так же, как
   * при update (задание 0028, D1): join не затирает объявленную ветку одной
   * строкой contract.
   */
  const declaredFolders = Array.isArray(payload.graph.folders) ? payload.graph.folders : [];
  const byUid = uid
    ? declaredFolders.find((item) => item && typeof item.uid === 'string' && item.uid.trim().toLowerCase() === uid) || null
    : null;
  /* uid важнее письменного id: у сторон локальные id могут отличаться. */
  if (byUid && byUid.id !== id) id = byUid.id;
  if (!id) id = 'folder-' + uid.slice(0, 8);
  let existingFolder = byUid || declaredFolders.find((item) => item && item.id === id) || null;
  const existingContract = existingFolder && existingFolder.exchange
    && typeof existingFolder.exchange === 'object'
    && typeof existingFolder.exchange.contract === 'string'
    ? existingFolder.exchange.contract.trim()
    : '';
  /*
   * Имя контракта join берёт из тела (Ref письма), затем из прежней записи папки,
   * затем из ящика: сначала имя, которое папка получила бы по умолчанию, потом
   * прежнее contract.md. Это факт файла, а не догадка — и старая, и новая папка
   * подключаются одним действием.
   */
  let contractName = typeof body.contract === 'string' && body.contract.trim()
    ? body.contract.trim()
    : (typeof folderInput.contract === 'string' && folderInput.contract.trim() ? folderInput.contract.trim() : '');
  if (!contractName) contractName = existingContract;
  if (!contractName) {
    const idName = id ? 'contract-' + id + '.md' : CONTRACT_DEFAULT;
    if (fs.existsSync(path.join(boxDir, idName))) contractName = idName;
    else if (fs.existsSync(path.join(boxDir, CONTRACT_DEFAULT))) contractName = CONTRACT_DEFAULT;
    else contractName = idName;
  }
  const contract = readContractFields(path.join(boxDir, contractName)) || { rev: 0, initiator: '', invited: [], created: '' };
  const given = Array.isArray(folderInput.participants)
    ? folderInput.participants.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim())
    : [];
  /* Без списка участников берём его из контракта: это факт, а не догадка. */
  const participants = given.length > 0
    ? given
    : [contract.initiator, ...(Array.isArray(contract.invited) ? contract.invited : [])].filter(Boolean);
  if (participants.length === 0) {
    return {
      status: 400,
      error: 'у папки «' + id + '» нет участников',
      fix: 'Передайте participants: ["structure", "workflow"] — тот же список, что в контракте ящика.',
    };
  }
  const known = (payload.graph.nodes || []).map((node) => node && node.id).filter(Boolean);
  const orchestrator = typeof folderInput.orchestrator === 'string' ? folderInput.orchestrator.trim() : '';
  if (!orchestrator) {
    return {
      status: 400,
      error: 'у папки «' + id + '» не задан orchestrator',
      fix: known.length > 0
        ? 'Укажите id одного из объявленных узлов: ' + known.join(', ') + '.'
        : 'Сначала добавьте узел: папку должен представлять объявленный агент.',
    };
  }
  if (!known.includes(orchestrator)) {
    return {
      status: 400,
      error: 'orchestrator «' + orchestrator + '» не объявлен в структуре',
      fix: known.length > 0 ? 'Укажите id одного из объявленных узлов: ' + known.join(', ') + '.' : 'Сначала добавьте узел.',
    };
  }
  /*
   * Путь рядом с меткой (задание 0024): приглашённый мог получить письмо раньше,
   * чем реестр узнал его метку, поэтому join пишет пути тех меток, которые
   * разрешаются, и не отвергает папку из-за чужой метки: отказ — дело contract.
   */
  const joinPaths = {};
  const participantMap = runtime && runtime.participants && typeof runtime.participants === 'object'
    ? runtime.participants
    : {};
  const joinLabels = [];
  for (const item of participants) {
    const label = participantLabel(item, participantMap);
    if (label && !joinLabels.includes(label)) joinLabels.push(label);
    const row = label ? registryRowFor(runtime, label) : null;
    if (row) joinPaths[label] = row.path;
  }
  /*
   * 0335: объявление ящика строится по путям участников ЭТОЙ папки (joinPaths), а
   * не по allowedRoots. После сборки папка проверяется тем же resolveBox, что
   * читает сторож: путь обязан вернуться в boxDir, иначе отказ 400 без записи.
   */
  const declaredBox = boxDeclarationFor(runtime, root, boxDir, Object.values(joinPaths));
  /*
   * 0335 R2: объявление, которое нельзя выразить от общего каталога участников,
   * — тот же отказ round-trip: читатель не вернёт им boxDir. Один код на оба
   * случая, чтобы вызывающий не различал «не объявилось» и «объявилось иначе».
   */
  if (declaredBox.error) return { status: 400, code: 'box-roundtrip', error: declaredBox.error, fix: declaredBox.fix };
  let folder = { id, box: declaredBox.box, participants: joinLabels, orchestrator };
  folder.paths = joinPaths;
  /*
   * uid неизменяем у той же папки: повторный join сохраняет прежний uid. Если
   * локальный id занят записью с ДРУГИМ uid — это другая папка, и join её не
   * переписывает (отказ uid-conflict ниже). Новая папка получает uid сама.
   */
  const existingUid = existingFolder && typeof existingFolder.uid === 'string' ? existingFolder.uid.trim().toLowerCase() : '';
  /*
   * 0335 R1: uid — адрес папки. Если локальный id занят записью с ДРУГИМ uid,
   * это не та папка: молчаливая замена uid и наследование её exchange.threads
   * склеили бы две разные папки. Отказ до записи; свободный id предлагается,
   * но выбирается только когда uid прежней записи не противоречит (нет uid).
   */
  if (uid && existingFolder && existingUid && existingUid !== uid) {
    const freeIds = freeFolderIds(declaredFolders, id);
    return {
      status: 409,
      code: 'uid-conflict',
      requestedId: requestedId || id,
      requestedUid: uid,
      existingUid,
      freeIds,
      reason: 'id «' + id + '» занят папкой с другим uid: ' + existingUid + ' вместо ' + uid,
      error: 'uid «' + uid + '» расходится с uid «' + existingUid + '» папки «' + id + '»: структура не изменена',
      fix: 'Подключайтесь к папке с её uid (Folder-Uid письма) или возьмите свободный id ('
        + (freeIds.length > 0 ? freeIds.join(', ') : 'проверьте имена папок') + ') и повторите join.',
    };
  }
  /* Та же папка: uid подтверждён (или его ещё нет) — только у неё наследуем exchange. */
  const sameIdentity = Boolean(existingFolder) && (!uid || (existingUid !== '' && existingUid === uid));
  if (existingUid && (!uid || existingUid === uid)) {
    folder.uid = existingUid;
  } else if (uid) {
    folder.uid = uid;
  } else {
    folder.uid = randomUUID();
  }
  if (id !== requestedId && requestedId) folder.requestedId = requestedId;
  /*
   * exchange наследуется от прежней записи папки (как update), а у первой записи
   * ветка выбирается по источникам: тело запроса, письмо-приглашение для этой
   * папки, и только последним резервом — первая threads/* каталога. Объявленная
   * ветка прежней записи сильнее приглашения: повторный join её не затирает
   * (задание 0028, инвариант 1; задание 0051, D1 и контроль C3). Так join не
   * теряет ни threads, ни имя контракта.
   */
  const bodyThreads = exchangeThreadsOf(folderInput.exchange);
  folder.exchange = { contract: contractName };
  if (bodyThreads.length > 0) folder.exchange.threads = [bodyThreads[0]];
  if (sameIdentity) {
    folder.exchange = inheritFolderExchange(folder, existingFolder).exchange;
  }
  const declaredThreads = exchangeThreadsOf(folder.exchange);
  if (declaredThreads.length > 0) {
    folder.exchange.threads = [declaredThreads[0]];
  } else if (!(sameIdentity && existingFolder.exchange === false)) {
    const addresses = letterAddressesFor(runtime, root, joinLabels, boxDir);
    const thread = invitationThreadOf(boxDir, addresses, contractName)
      || declaredThreadOf(boxDir);
    if (thread) folder.exchange.threads = [thread];
  }
  /*
   * Задание 0201, C1: id мог быть занят ДРУГОЙ папкой. Сверка идёт до чтения и
   * записи файла: отказ не трогает structure/graph.json байт-в-байт и называет
   * reason + свободные id. Повторный join той же папки конфликтом не считается.
   */
  const requestedContract = typeof body.contract === 'string' && body.contract.trim()
    ? body.contract.trim()
    : (typeof folderInput.contract === 'string' ? folderInput.contract.trim() : '');
  const conflictFields = folderIdConflict(runtime, root, existingFolder, folder, requestedContract, boxDir);
  const forced = body.force === true;
  const relative = runtime.structureDir + '/graph.json';
  const absolute = resolveStructureFile(root, runtime, relative);
  if (!absolute) return { status: 400, error: 'файл папки вне папки структуры: ' + relative, fix: 'Проверьте structure/*.json.' };
  if (conflictFields && !forced) {
    const freeIds = freeFolderIds(declaredFolders, id);
    /*
     * 0335: если папка названа uid, занятый локальный id — не повод отказать.
     * uid говорит, что это ТА ЖЕ папка другой стороны; локальный id свободен,
     * поэтому берём ближайший свободный, а requestedId сохраняем рядом.
     */
    /*
     * 0335 F3: тот же uid, но другие поля — это повторный join УЖЕ объявленной
     * папки, а не повод завести двойника со свободным id (duplicate-folder-uid).
     * Явный 409 по расходящимся полям; замена — только force с backup.
     */
    if (!uid || sameIdentity) {
      const sameUid = Boolean(uid) && sameIdentity;
      return {
        status: 409,
        code: 'id-conflict',
        ...(sameUid ? { sameUid: true, requestedUid: uid, requestedId: requestedId || id } : {}),
        reason: (sameUid
          ? 'uid подтверждает папку «' + id + '», но объявленная папка расходится: '
          : 'id «' + id + '» уже занят другой папкой: ') + conflictFields.join(', '),
        freeIds,
        error: (sameUid
          ? 'папка «' + id + '» уже объявлена, расходятся ' + conflictFields.join(', ') + ': структура не изменена'
          : 'id «' + id + '» занят другой папкой (' + conflictFields.join(', ') + '): структура не изменена'),
        fix: (sameUid
          ? 'Повторный join не меняет box.path/participants/contract объявленной папки: исправьте её действием update'
            + ' или повторите с force: true — перед заменой сохраняется backup ' + relative + '.bak-<stamp>.'
          : 'Возьмите свободный id (' + (freeIds.length > 0 ? freeIds.join(', ') : 'проверьте имена папок') + ')'
            + ' или повторите с force: true, если замена записи действительно нужна:'
            + ' перед заменой сохраняется backup ' + relative + '.bak-<stamp>.'),
      };
    }
    const chosen = freeIds[0] || (id + '-2');
    folder.requestedId = requestedId || id;
    folder.id = chosen;
    id = chosen;
  }
  /*
   * 0335 F1: круг-трип идёт по ТОМУ ЖЕ списку папок, что у читателя.
   * readDeclaredStructure отдаёт объявленные paths участников (с 0375 их несёт и
   * readGraph, но список читателя собирается здесь целиком): вторая папка может
   * разрешать метку, которой нет в runtime, и тогда писатель видел бы один
   * box.path, а читатель — другой (C:\coordination). Сверка — resolveBoxes тем же
   * списком; расхождение отказ до записи.
   */
  const declaredReader = readDeclaredStructure({ root });
  const readerFolders = declaredReader && declaredReader.ok && Array.isArray(declaredReader.folders)
    ? declaredReader.folders
    : declaredFolders;
  const framedFolders = [folder, ...readerFolders.filter((item) => item && item.id !== id)];
  const roundTripBoxes = resolveBoxes({ root, folders: framedFolders });
  const roundTrip = roundTripBoxes.boxes.find((item) => item && item.folderId === id) || null;
  if (!roundTrip || roundTrip.status !== 'ok' || !roundTrip.path || !samePath(roundTrip.path, boxDir)) {
    return {
      status: 400,
      code: 'box-roundtrip',
      error: 'box.path «' + folder.box.path + '» (root: ' + folder.box.root + ') читается как '
        + (roundTrip && roundTrip.path ? roundTrip.path : (roundTrip && roundTrip.message) || 'неизвестный путь')
        + ', а ящик лежит в ' + boxDir + ': запись папки отменена',
      fix: 'Проверьте participants/пути участников: box.path вычисляется от их общего каталога. '
        + 'Если общий каталог участников не выводится, укажите ящик внутри своего воркспейса (box.root: workspace).',
      candidates: [boxDir, ...(roundTrip && roundTrip.path ? [roundTrip.path] : [])],
    };
  }
  /* 0767: дубликат проверяется у ВСЕГО framedFolders, а не только у нового id. */
  const duplicate = duplicateBoxProblem({ root, folders: framedFolders, folderId: id });
  if (duplicate) return { status: 409, ...duplicate };
  /*
   * force (C2): замена записи разрешена только с backup, снятым ДО записи.
   * Backup остаётся на диске и после успешной замены — это доказательство, что
   * было, и путь к нему уходит в ответ. Без force backup не создаётся.
   */
  let backup = '';
  if (forced && existingFolder) {
    const stamp = backupStamp();
    let backupAbsolute = absolute + '.bak-' + stamp;
    let counter = 1;
    while (fs.existsSync(backupAbsolute)) {
      backupAbsolute = absolute + '.bak-' + stamp + '-' + counter;
      counter += 1;
    }
    try {
      fs.copyFileSync(absolute, backupAbsolute);
    } catch (error) {
      return {
        status: 500,
        error: 'force: backup структуры не создан — запись отменена: ' + (error && error.message ? error.message : 'ошибка'),
        fix: 'Проверьте права на файл ' + relative + ' и повторите: без backup замена запрещена.',
      };
    }
    backup = path.relative(root, backupAbsolute).split(path.sep).join('/');
  }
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
    /* Повторный join (после отключения) заменяет запись, а не плодит двойника. */
    document.folders = list.some((item) => item && item.id === id)
      ? list.map((item) => (item && item.id === id ? folder : item))
      : list.concat([folder]);
    writeFileAtomic(absolute, JSON.stringify(document, null, 2) + '\n');
  } catch (error) {
    if (original !== null) {
      try { fs.writeFileSync(absolute, original, 'utf8'); } catch { /* the message below is enough */ }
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
  const joinedFolder = (after.graph.folders || []).find((item) => item && item.id === id) || folder;
  const written = {
    ...joinedFolder,
    paths: folder.paths,
    ...(folder.requestedId ? { requestedId: folder.requestedId } : {}),
  };
  const identity = sideIdentity(runtime, root);
  const me = identity.label;
  const warnings = identityWarnings(identity);
  const labels = folderParticipantLabels(runtime, participants);
  const initiator = contract.initiator || labels.find((label) => label !== me) || labels[0] || '';
  const sessionInfo = receiptSession(body);
  const session = sessionInfo.session;
  /* 0770: квитанция несёт Rev текущей ревизии; старый контракт без Rev — Rev 1. */
  const rev = Number.isInteger(contract.rev) && contract.rev > 0 ? contract.rev : 1;
  const joinedResponse = {
    status: 200,
    ok: true,
    folder: written,
    file: relative,
    ref: contractName,
    session,
    ...(sessionInfo.source === 'absent' ? { sessionSource: 'absent' } : {}),
    uid: folder.uid,
    ...(folder.requestedId ? { requestedId: folder.requestedId } : {}),
    box: boxDir,
    ...(backup ? { backup } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
  /* 0770: join идемпотентен по текущей Rev; после disconnected той же Rev — новая квитанция. */
  const answer = ownFolderAnswer(boxDir, me, contractName, rev);
  if (answer && String(answer.status || '').toLowerCase() === 'accepted') {
    return { ...joinedResponse, reason: 'accepted', alreadyAccepted: true,
      receipt: path.relative(boxDir, answer.file).split(path.sep).join('/') };
  }
  const thread = firstThreadOf(folder, boxDir);
  let receipt;
  try {
    receipt = writeReceipt(boxDir, thread, {
      from: me,
      to: initiator,
      status: 'accepted',
      session,
      sessionSource: sessionInfo.source,
      ref: contractName,
      /* Reason объясняет «принято», Rev (0770) привязывает ответ к ревизии. */
      extra: ['Reason: accepted', 'Rev: ' + rev],
      subject: 'приглашение в папку принято',
      body: 'Приглашение в папку «' + id + '» принято. Обмен включён.\n— ' + me,
    });
  } catch (error) {
    return {
      status: 500,
      error: 'папка записана, но квитанция не записалась: ' + (error && error.message ? error.message : 'ошибка'),
      fix: 'Проверьте права на ящик обмена ' + boxDir + ' и повторите: папка уже есть в структуре.',
    };
  }
  return { ...joinedResponse, receipt, reason: 'accepted' };
}

export {
  backupStamp, boxDeclarationFor, folderIdConflict, freeFolderIds, hasAnyReceipt, invitationLetters,
  joinFolder, normalizeDeclaredBoxPath, normalizeDeclaredBoxRoot, ownFolderAnswer, sameParticipantSet,
};
