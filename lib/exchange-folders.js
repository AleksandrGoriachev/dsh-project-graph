import fs from 'node:fs';
import path from 'node:path';
import { readGraph } from './api.js';
import { currentLabel, parseHeader } from './exchange.js';
import { normalizePath } from './live.js';
import { declaredExchangeWorkspaces, resolveFolderBox } from './exchange-boxes.js';
import { boxThreadUnion, findBoxContract, letterThreadOf } from './exchange-contracts.js';
/** Every message file under the exchange folders, newest write first. */
export function messageFiles(dirs) {
  const found = [];
  for (const dir of Array.isArray(dirs) ? dirs : []) {
    for (const root of [path.join(dir, 'threads'), dir]) {
      let entries = [];
      try {
        entries = fs.readdirSync(root, { withFileTypes: true });
      } catch {
        continue;
      }
      if (!entries.length) continue;
      const walk = (current, depth) => {
        let list = [];
        try {
          list = fs.readdirSync(current, { withFileTypes: true });
        } catch {
          return;
        }
        for (const entry of list) {
          const full = path.join(current, entry.name);
          if (entry.isDirectory()) {
            if (depth < 3) walk(full, depth + 1);
            continue;
          }
          if (!entry.isFile() || !/\.md$/iu.test(entry.name)) continue;
          let stat;
          try {
            stat = fs.statSync(full);
          } catch {
            continue;
          }
          found.push({ file: full, mtimeMs: stat.mtimeMs, base: path.basename(dir) });
        }
      };
      walk(root, 0);
      /* The same file must not be listed twice when `threads` is the folder itself. */
      if (root !== dir) break;
    }
  }
  const unique = new Map();
  for (const item of found) unique.set(item.file, item);
  return [...unique.values()].sort((left, right) => right.mtimeMs - left.mtimeMs);
}
/** Bytes of a message file that may hold its header: the body is never read. */
const HEADER_BYTES = 8192;
/** Read only the header block; a bounded slice is enough, body never enters memory. */
export function readHeaderSlice(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(HEADER_BYTES);
    const read = fs.readSync(fd, buffer, 0, HEADER_BYTES, 0);
    return buffer.subarray(0, read).toString('utf8');
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* already closed */ }
    }
  }
}

/** Ревизия из шапки письма; нет поля/не число — null. */
function headerRev(text) {
  for (const line of String(text || '').split(/\r?\n/u)) {
    if (!line.trim()) break;
    const match = /^Rev:[ \t]*(\d+)[ \t]*$/iu.exec(line);
    if (!match) continue;
    const value = Number.parseInt(match[1], 10);
    return Number.isInteger(value) && value >= 0 ? value : null;
  }
  return null;
}
/**
 * Устарела ли квитанция: Rev < ревизии контракта; contractRev=0 — не с чем сравнивать.
 * Квитанция без Rev (null) — legacy и трактуется как Rev 1 (задания 0770, 0783):
 * при контракте Rev 1 она действует, при Rev > 1 устарела. Явный Rev сравнивается
 * по-прежнему.
 */
export function staleReceipt(rev, contractRev) {
  const effectiveRev = rev === null ? 1 : rev;
  return Number.isInteger(effectiveRev) && Number.isInteger(contractRev)
    && contractRev > 0 && effectiveRev >= 0 && effectiveRev < contractRev;
}
/**
 * Причина устаревшей квитанции словами (задание 0159).
 *
 * Панель и check-exchange показывают её человеку: «папка не принята» без
 * ревизий заставляла искать причину в контракте вручную.
 */
export function staleReceiptReason(rev, contractRev, label) {
  /* Legacy-квитанция без Rev — это Rev 1: причину называем той же ревизией. */
  const effectiveRev = rev === null ? 1 : rev;
  return 'квитанция устарела: Rev ' + effectiveRev + ' < ' + contractRev
    + ' — нужна новая квитанция от ' + label;
}
/** Labels of the participants a folder declares: labels stay, absolute paths become labels. */
function folderParticipantLabels(list, participants) {
  const source = Array.isArray(list) ? list : [];
  const labels = participants && typeof participants === 'object' ? Object.entries(participants) : [];
  const result = [];
  for (const item of source) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const value = item.trim();
    if (!path.isAbsolute(value)) {
      if (!result.includes(value)) result.push(value);
      continue;
    }
    const match = labels.find(([, target]) => typeof target === 'string' && normalizePath(target) === normalizePath(value));
    const label = match ? match[0] : path.basename(value);
    if (!result.includes(label)) result.push(label);
  }
  return result;
}
/**
 * The label of THIS workspace inside one folder: declared `me`, the profile map,
 * then the folder's own participant whose path (or name) is this workspace.
 * Without a label the direction of a letter stays unknown, and the counters say 0.
 */
function folderSelfLabel(root, folder, participants, runtime) {
  const declared = runtime && typeof runtime.me === 'string' && runtime.me.trim() ? runtime.me.trim() : null;
  if (declared) return declared;
  const mapped = currentLabel(root, participants);
  if (mapped) return mapped;
  const base = path.basename(root);
  for (const item of Array.isArray(folder && folder.participants) ? folder.participants : []) {
    if (typeof item !== 'string' || !item.trim()) continue;
    const value = item.trim();
    if (path.isAbsolute(value)) {
      if (normalizePath(value) === normalizePath(root)) return folderParticipantLabels([value], participants)[0] || base;
      continue;
    }
    if (value.toLowerCase() === base.toLowerCase()) return value;
  }
  return null;
}
/**
 * One of the three folder states of docs/exchange-format.md §8, in words the JSON
 * contract uses: `draft` — обмена ещё не было; `portal` — у канала две стороны;
 * `archive` — стороны сведены к одной, а переписка осталась.
 */
function folderStateOf(folder, total, hasContract, participantCount) {
  if (folder && folder.exchange === false) return 'draft';
  /*
   * Портал — только при контракте в ящике (docs/exchange-format.md §8): папка с
   * двумя участниками, но без контракта остаётся черновиком. Без контракта не
   * бывает ни портала, ни архива: обмена ещё не было.
   */
  if (!hasContract) return 'draft';
  if (participantCount >= 2) return 'portal';
  /* Контракт был, участников свели к одному — архив: данные читаются, доставки нет. */
  return 'archive';
}
/**
 * Полуобъявленная папка (задание 0450): папка объявлена, контракта нет, участников
 * меньше двух. Это предупреждение, а не ошибка: `state` не меняется, скан продолжается.
 */
function halfDeclaredWarning(folder, record, hasContract) {
  if (folder && folder.exchange === false) return null;
  const participants = Array.isArray(record && record.participants) ? record.participants.length : 0;
  if (hasContract || participants >= 2) return null;
  const id = record && typeof record.id === 'string' ? record.id : '';
  return {
    code: 'half-declared',
    id,
    hint: 'папка «' + id + '» объявлена, но контракта нет и участников меньше двух: '
      + 'положите contract.md в корень ящика или объявите второго участника',
  };
}
/**
 * Facts of every exchange folder the structure declares: one element per folder.
 *
 * The panel draws a portal per element, so a broken folder must never hide the
 * healthy ones: an unresolved box or an unreadable directory becomes an element
 * with `error` and state `draft` instead of an exception for the whole response.
 * Counters are taken from message headers only — letter bodies are never read.
 *
 * @returns `[{ id, box, participants, state, outgoing, incoming, lastIncoming?, lastOutgoing?, error? }]`
 *   in declaration order; an empty list when the structure declares no folders.
 */
export function readExchangeFolders(runtime, root) {
  const resolvedRoot = path.resolve(String(root));
  let payload;
  try {
    payload = readGraph(runtime, resolvedRoot);
  } catch {
    return [];
  }
  const folders = payload && payload.graph && Array.isArray(payload.graph.folders) ? payload.graph.folders : [];
  if (folders.length === 0) return [];
  const allowed = runtime && typeof runtime.allowedRoots === 'function' ? runtime.allowedRoots() : [resolvedRoot];
  const scope = declaredExchangeWorkspaces(runtime, allowed);
  const resolvedScope = scope.length > 0 ? scope : allowed;
  const participants = runtime && runtime.participants && typeof runtime.participants === 'object' ? runtime.participants : {};
  const result = [];
  for (const folder of folders) {
    const id = folder && typeof folder.id === 'string' ? folder.id : '';
    const record = {
      id,
      box: null,
      participants: folderParticipantLabels(folder && folder.participants, participants),
      state: 'draft',
      /* Признак контракта — в ответе всегда: панель не должна угадывать состояние. */
      contract: false,
      /* Ревизия контракта: квитанция ссылается на неё, поэтому она видна в ответе. */
      contractRev: 0,
      /* Метка инициатора контракта: accepted по определению (задание 0048). */
      initiator: '',
      /* Состояние каждого участника (docs/exchange-format.md §8): по шапкам писем. */
      states: {},
      /*
       * Причина отказа папки словами (задание 0159): пустая строка — отказа нет.
       * Заполняется устаревшей квитанцией, чтобы панель и CLI не молчали.
       */
      reason: '',
      /* Та же причина по каждому участнику: «почему не принял именно он». */
      reasons: {},
      outgoing: 0,
      incoming: 0,
    };
    for (const label of record.participants) record.states[label] = 'invited';
    const box = resolveFolderBox(folder, resolvedRoot, resolvedScope);
    if (box.missing) {
      record.error = 'у папки «' + id + '» не объявлен box: где лежит ящик обмена';
      result.push(record);
      continue;
    }
    if (box.error) {
      record.error = box.error;
      result.push(record);
      continue;
    }
    record.box = box.dir;
    let files;
    try {
      /* readdir is the accessibility probe: EACCES/ENOENT names THIS folder, not the response. */
      fs.readdirSync(box.dir);
      files = messageFiles([box.dir]);
    } catch {
      record.error = 'папка обмена недоступна: ' + box.dir;
      result.push(record);
      continue;
    }
    const me = folderSelfLabel(resolvedRoot, folder, participants, runtime);
    /*
     * Контракт — файл в корне ящика. Имя берётся из exchange.contract, по
     * умолчанию contract.md: структура без поля всё равно несёт контракт.
     * Второе штатное имя — exchange.contract (задание 0048): ящик, у которого
     * контракт назван иначе, не должен выглядеть черновиком.
     * Задание 0450: если объявленные имена не нашлись, контракт ищется по ФАКТУ —
     * первый файл в корне ящика, названный по-своему (contract-folder-1.md).
     */
    const declaredContract = folder && folder.exchange && typeof folder.exchange === 'object'
      && typeof folder.exchange.contract === 'string'
      ? folder.exchange.contract.trim()
      : '';
    const contract = findBoxContract(box.dir, declaredContract);
    const hasContract = Boolean(contract);
    const contractText = contract ? contract.text : '';
    record.contract = hasContract;
    /*
     * Журнал решений называет не только признак, но и причину (задание 0450):
     * false больше не молчит — видно, что контракта нет, а не что он назван иначе.
     */
    record.hasContract = hasContract;
    record.contractName = contract ? contract.name : '';
    record.contractSource = contract ? contract.source : '';
    record.contractReason = contract ? 'found: ' + contract.name : 'missing';
    /*
     * Метка инициатора: он приглашает, а не принимает, поэтому квитанции от него
     * не требуют — и gate не должен держать его собственные письма в ящике.
     */
    const contractInitiator = (() => {
      const match = /^Initiator:[ \t]*(.+?)[ \t]*$/im.exec(contractText);
      return match ? match[1].replace(/`/gu, '').trim() : '';
    })();
    record.initiator = contractInitiator || '';
    if (hasContract) {
      const revMatch = /^Rev:[ \t]*(\d+)[ \t]*$/im.exec(contractText);
      const rev = revMatch ? Number.parseInt(revMatch[1], 10) : 0;
      record.contractRev = Number.isInteger(rev) && rev > 0 ? rev : 0;
    }
    /*
     * Ветки — объединение объявленных и фактических (задание 0450): письмо из ветки,
     * созданной на диске, больше не выпадает из перечня и счётчиков. Счётчики веток
     * считаются по тому же объединению, что и перечень.
     */
    record.threads = boxThreadUnion(folder, box.dir).map((row) => ({
      name: row.name, source: row.source, letters: 0, outgoing: 0, incoming: 0,
    }));
    record.threadCount = record.threads.length;
    const threadByName = new Map();
    for (const row of record.threads) threadByName.set(row.name.toLowerCase(), row);
    let total = 0;
    /* Последняя квитанция автора: accepted включает обмен, disconnected его гасит. */
    const receipts = new Map();
    for (const entry of files) {
      /* messageFiles returns { file, mtimeMs, base }: the path is its `file` field. */
      const text = readHeaderSlice(entry.file);
      if (text === null) continue;
      const parsed = parseHeader(text);
      if (!parsed) continue;
      total += 1;
      const thread = threadByName.get(letterThreadOf(entry.file, box.dir).toLowerCase());
      /*
       * Состояние участника читается по шапке, тело письма не читается никогда:
       * Status: accepted — квитанция, Status: disconnected — отключение. Автор
       * квитанции в поле From, поэтому чужое письмо состояние не меняет.
       */
      if (thread) thread.letters += 1;
      const status = String(parsed.status || '').trim().toLowerCase();
      if (status === 'accepted' || status === 'disconnected') {
        const author = String(parsed.from || '').trim().toLowerCase();
        /* Ревизия квитанции: без Rev — легаси, с Rev — сверяется с контрактом (0159). */
        const rev = headerRev(text);
        const previous = receipts.get(author);
        /*
         * Date в шапке — минута, а квитанция и отключение бывают в одну минуту.
         * Тогда решает время записи файла: более позднее письмо и есть последнее.
         */
        const at = Number.isFinite(parsed.at) ? parsed.at : 0;
        const mtime = Number(entry.mtimeMs) || 0;
        if (!previous || at > previous.at || (at === previous.at && mtime > previous.mtime)) {
          receipts.set(author, { status, at, mtime, rev });
        }
      }
      if (!me) continue;
      const self = me.toLowerCase();
      const from = String(parsed.from).toLowerCase();
      const to = String(parsed.to).toLowerCase();
      if (from === self) {
        if (to === self) continue;
        record.outgoing += 1;
        if (thread) thread.outgoing += 1;
        if (!record.lastOutgoing || parsed.at > record.lastOutgoing) record.lastOutgoing = parsed.at;
      } else if (to === self) {
        record.incoming += 1;
        if (thread) thread.incoming += 1;
        if (!record.lastIncoming || parsed.at > record.lastIncoming) record.lastIncoming = parsed.at;
      }
    }
    /*
     * Нет квитанции — invited; есть accepted — accepted; disconnected после неё —
     * disconnected; accepted со старой ревизией (Rev < Rev контракта) — снова
     * invited и с причиной словами (задание 0159). Квитанция без Rev — legacy и
     * считается Rev 1 (задания 0770, 0783): при контракте Rev 1 она действует, при
     * Rev > 1 устарела и сторона снова invited с причиной. Инициатор папки —
     * accepted ПО ОПРЕДЕЛЕНИЮ (задание 0049): он
     * приглашает, а не принимает, поэтому собственной квитанции у него нет. Его
     * состояние одинаково для любого читателя — и в копии папки, прочитанной
     * приглашённой стороной: читатель не является квитанцией инициатора. Явный
     * disconnected инициатора сильнее определения: он действительно ушёл.
     */
    for (const label of Object.keys(record.states)) {
      const entry = receipts.get(label.toLowerCase());
      const initiator = Boolean(contractInitiator && label.toLowerCase() === contractInitiator.toLowerCase());
      /*
       * Явное отключение сильнее и квитанции, и определения инициатора: он
       * действительно ушёл (задание 0048). Эта ветка не менялась.
       */
      if (entry && entry.status === 'disconnected') {
        record.states[label] = 'disconnected';
        continue;
      }
      /*
       * Инициатор папки — accepted ПО ОПРЕДЕЛЕНИЮ (задание 0049): он приглашает,
       * а не принимает, поэтому его Rev не спрашивают даже при старой квитанции.
       */
      if (initiator) {
        record.states[label] = 'accepted';
        continue;
      }
      if (entry) {
        /*
         * Задание 0159/0783: квитанция без Rev — legacy и считается Rev 1;
         * квитанция с Rev меньше ревизии контракта устарела — сторона снова
         * invited, а причина называется словами, чтобы панель и CLI не молчали.
         * При контракте Rev 1 legacy-квитанция действует.
         */
        if (staleReceipt(entry.rev, record.contractRev)) {
          const reason = staleReceiptReason(entry.rev, record.contractRev, label);
          record.states[label] = 'invited';
          record.reasons[label] = reason;
          continue;
        }
        record.states[label] = 'accepted';
      }
    }
    /*
     * Одна строка причины на запись папки: несколько устаревших квитанций
     * называются через «; », а порядок — порядок участников папки.
     */
    const staleReasons = Object.values(record.reasons);
    if (staleReasons.length > 0) record.reason = staleReasons.join('; ');
    record.state = folderStateOf(folder, total, hasContract, record.participants.length);
    /* Предупреждение — не ошибка: state выше уже посчитан, скан продолжается. */
    const warning = halfDeclaredWarning(folder, record, hasContract);
    if (warning) record.warnings = [warning];
    result.push(record);
  }
  return result;
}
/**
 * Состояния участников по ящикам: путь ящика -> { метка: invited|accepted|disconnected }.
 *
 * Папку объявляет структура любого разрешённого корня, поэтому карта собирается из
 * всех: сторож доставляет письмо по тому же ящику, состояние которого видит панель.
 */
export function acceptanceByBox(runtime, roots) {
  /* Ящик -> { состояния сторон, метки инициатора }: инициатор не ждёт квитанции. */
  const result = new Map();
  const list = Array.isArray(roots) ? roots : [];
  for (const root of list) {
    let records;
    try {
      records = readExchangeFolders(runtime, root);
    } catch {
      continue;
    }
    for (const record of Array.isArray(records) ? records : []) {
      if (!record || !record.box || !record.states || typeof record.states !== 'object') continue;
      const key = normalizePath(record.box);
      if (!result.has(key)) result.set(key, { states: new Map(), initiators: new Set(), reasons: new Map() });
      const entry = result.get(key);
      for (const [label, state] of Object.entries(record.states)) {
        const name = String(label).trim().toLowerCase();
        if (name && !entry.states.has(name)) entry.states.set(name, state);
      }
      /*
       * Причина устаревшей квитанции едет вместе с состоянием (задание 0159):
       * иначе гейт знал бы «invited», но не мог бы назвать, ПОЧЕМУ сторона
       * снова приглашена, и в журнале решений осталась бы общая фраза.
       */
      const reasons = record.reasons && typeof record.reasons === 'object' ? record.reasons : {};
      for (const [label, reason] of Object.entries(reasons)) {
        const name = String(label).trim().toLowerCase();
        const text = String(reason || '').trim();
        if (name && text && !entry.reasons.has(name)) entry.reasons.set(name, text);
      }
      const initiator = String(record.initiator || '').trim().toLowerCase();
      if (initiator) entry.initiators.add(initiator);
    }
  }
  return result;
}
