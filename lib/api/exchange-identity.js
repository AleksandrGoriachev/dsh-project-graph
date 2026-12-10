/**
 * Опознание участников обмена (0612): контракты папок, метки и пути, ветки и
 * квитанции; тела перенесены из lib/api.js дословно.
 *
 * api.js остаётся проводкой: экспорт cascadeFolderRemoval — тот же объект, а
 * помощники api.js модуль получает регистрацией setExchangeIdentityDeps.
 */
import fs from 'node:fs';
import path from 'node:path';

/* 0612: помощники api.js — регистрацией, а не импортом: цикла импортов нет. */
let exchangeIdentityDepsRecord = null;

/** Подключить помощники api.js: api.js делает это один раз при загрузке. */
export function setExchangeIdentityDeps(deps) {
  exchangeIdentityDepsRecord = deps;
}

function identityDeps() {
  if (!exchangeIdentityDepsRecord) {
    throw new Error('api/exchange-identity: api.js не зарегистрировал помощников (setExchangeIdentityDeps)');
  }
  return exchangeIdentityDepsRecord;
}

function readGraph(runtime, root) { return identityDeps().readGraph(runtime, root); }
function resolveStructureFile(root, runtime, relative) { return identityDeps().resolveStructureFile(root, runtime, relative); }
function writeFileAtomic(absolute, text) { return identityDeps().writeFileAtomic(absolute, text); }
function messageFiles(dirs) { return identityDeps().messageFiles(dirs); }
function nextLetterNumber(dir, from) { return identityDeps().nextLetterNumber(dir, from); }
function normalizeSession(value) { return identityDeps().normalizeSession(value); }
function declaredExchangeWorkspaces(runtime, allowed) { return identityDeps().declaredExchangeWorkspaces(runtime, allowed); }
function commonParent(roots) { return identityDeps().commonParent(roots); }
function resolveBox(options) { return identityDeps().resolveBox(options); }
function resolveStructure(root, structureDir) { return identityDeps().resolveStructure(root, structureDir); }
function workspaceRegistry(runtime) { return identityDeps().workspaceRegistry(runtime); }
function folderParticipantLabels(runtime, participants) { return identityDeps().folderParticipantLabels(runtime, participants); }
function participantLabel(value, map) { return identityDeps().participantLabel(value, map); }
function samePath(left, right) { return identityDeps().samePath(left, right); }

/** Формат контракта в ящике (docs/exchange-format.md §8). */
const CONTRACT_FORMAT = 'dsh-exchange/1-contract';
const CONTRACT_DEFAULT = 'contract.md';

/** Местная отметка времени с поясом: «2026-11-02T14:46+03:00», как в примере формата. */
function localStamp(date = new Date()) {
  const pad = (value) => String(Math.trunc(Math.abs(value))).padStart(2, '0');
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate())
    + 'T' + pad(date.getHours()) + ':' + pad(date.getMinutes())
    + sign + pad(Math.trunc(offset / 60)) + ':' + pad(offset % 60);
}

/** Шапка контракта: ровно те поля, по которым стороны договариваются (Rev, Initiator, Invited). */
function contractText({ dir, rev, initiator, invited, created }) {
  return [
    'Format: ' + CONTRACT_FORMAT,
    'Portal: ' + dir.split(path.sep).join('/'),
    'Rev: ' + rev,
    'Initiator: ' + initiator,
    'Invited: ' + invited.join(', '),
    'Created: ' + created,
    '',
  ].join('\n');
}

/** Поля уже лежащего контракта: ревизия, инициатор и дата создания переживают ревизию. */
function readContractFields(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
  const field = (name) => {
    const match = new RegExp('^' + name + ':[ \t]*(.*)$', 'im').exec(String(text || ''));
    return match ? match[1].trim() : '';
  };
  const rev = Number.parseInt(field('Rev'), 10);
  const invited = field('Invited')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  return {
    rev: Number.isInteger(rev) && rev > 0 ? rev : 0,
    initiator: field('Initiator'),
    invited,
    created: field('Created'),
  };
}

/**
 * Имя файла контракта: exchange.contract; по умолчанию contract-<id>.md (задание 0024).
 *
 * Имя уникально на папку: две папки одного ящика не могут делить один файл, и
 * умолчание не сталкивает folder-1 с folder-2. Явное имя проверяется отдельно.
 */
function contractNameOf(folder) {
  const exchange = folder && folder.exchange;
  const declared = exchange && typeof exchange === 'object' && typeof exchange.contract === 'string'
    ? exchange.contract.trim()
    : '';
  if (declared) return declared;
  const id = folder && typeof folder.id === 'string' && folder.id.trim() ? folder.id.trim() : '';
  return id ? 'contract-' + id + '.md' : CONTRACT_DEFAULT;
}

/** Строка реестра для метки: точное совпадение, затем без учёта регистра. */
function registryRowFor(runtime, label) {
  const wanted = String(label || '').trim();
  if (!wanted) return null;
  const rows = workspaceRegistry(runtime);
  return rows.find((row) => row.label === wanted)
    || rows.find((row) => row.label.toLowerCase() === wanted.toLowerCase())
    || null;
}

/**
 * Пути, записанные в структуре рядом с метками (запись папки в structure/*.json).
 *
 * 0375: graph.js уже несёт объявленные пути папки (folders[].paths), но запись
 * читает карту из того же файла, где лежит запись: вызывающему не нужен
 * «свежий» граф, а у папки без paths путь по-прежнему вычисляется из реестра
 * (миграция из задания 0024).
 */
function storedFolderPaths(runtime, root, folder) {
  const relative = folder && typeof folder.file === 'string' && folder.file.trim()
    ? folder.file.trim()
    : runtime.structureDir + '/graph.json';
  const absolute = resolveStructureFile(root, runtime, relative);
  if (!absolute) return {};
  let document;
  try {
    document = JSON.parse(fs.readFileSync(absolute, 'utf8'));
  } catch {
    return {};
  }
  const list = document && Array.isArray(document.folders) ? document.folders : [];
  const raw = list.find((item) => item && item.id === folder.id);
  if (!raw || !raw.paths || typeof raw.paths !== 'object' || Array.isArray(raw.paths)) return {};
  return canonicalDeclaredFolderPaths(raw.paths).paths;
}

/**
 * Канонические объявленные пути папки (задание 0375): метка → абсолютный путь.
 *
 * Карта приходит из тела сохранения или из прежней записи структуры (graph.js
 * несёт объявленные пути как есть). Значения приводятся к одному виду
 * path.resolve: путь с буквой диска и без неё — один каталог, и в файл не
 * попадает путь без буквы диска. Не абсолютный путь — не адрес: вызывающий
 * получает причину отказа, а не тихую подмену (инвариант 4).
 *
 * @returns { paths, problem } — problem = { label, value, shape } у первой
 *   непригодной пары; paths пуст, когда карта непригодна.
 */
function canonicalDeclaredFolderPaths(source) {
  const paths = {};
  if (source === undefined || source === null) return { paths, problem: null };
  if (typeof source !== 'object' || Array.isArray(source)) {
    return { paths, problem: { label: '', value: '', shape: true } };
  }
  for (const [label, value] of Object.entries(source)) {
    const name = String(label === undefined || label === null ? '' : label).trim();
    const declared = typeof value === 'string' ? value.trim() : '';
    if (!name || !declared) return { paths: {}, problem: { label: name, value: declared, shape: false } };
    if (!path.isAbsolute(declared)) return { paths: {}, problem: { label: name, value: declared, shape: false } };
    paths[name] = path.resolve(declared);
  }
  return { paths, problem: null };
}

/**
 * Канонический путь каждого участника папки: реестр сильнее записанного пути.
 *
 * @returns { paths, unresolved } — paths = { метка: абсолютный путь }.
 */
function folderParticipantPaths(runtime, root, folder) {
  const stored = storedFolderPaths(runtime, root, folder);
  const paths = {};
  const unresolved = [];
  for (const label of folderParticipantLabels(runtime, folder && folder.participants)) {
    const row = registryRowFor(runtime, label);
    if (row) {
      paths[label] = row.path;
      continue;
    }
    if (stored[label]) {
      paths[label] = stored[label];
      continue;
    }
    unresolved.push(label);
  }
  return { paths, unresolved };
}

/**
 * Участники папки для ленты обмена (задание 0028, D3): пара «метка + каталог».
 *
 * path — абсолютный путь (реестр сильнее записанного рядом с меткой) или null,
 * name — имя каталога. Метка, которая не разрешается ни реестром, ни записанным
 * путём, остаётся в members с path: null и честно помечается в states как
 * unresolved — лента не прячет неизвестного участника.
 */
function exchangeMemberRows(runtime, root, folder) {
  const resolved = folderParticipantPaths(runtime, root, folder);
  const members = [];
  for (const label of folderParticipantLabels(runtime, folder && folder.participants)) {
    const target = resolved.paths[label] || null;
    members.push({ label, path: target, name: target ? path.basename(target) : null });
  }
  return members;
}

/**
 * Карта «метка → путь» для предупреждений обмена (задание 0052, WC-15).
 *
 * Объявленный профиль сильнее второго аргумента: options.participants — только
 * источник для проверки, а не новая идентичность стороны. Копия изолирует
 * предупреждения от runtime.participants, которым живут квитанции и панель.
 */
function warningParticipantMap(runtime) {
  const declared = runtime && runtime.participants && typeof runtime.participants === 'object'
    ? runtime.participants
    : {};
  const extra = runtime && runtime.warningParticipants && typeof runtime.warningParticipants === 'object'
    ? runtime.warningParticipants
    : {};
  return { ...extra, ...declared };
}

/**
 * Почему ящик участника не читается (задание 0052, WC-15).
 *
 * Участник папки, не разрешённый в воркспейс, остаётся в ленте — но пустой ящик
 * нельзя выдавать за факт «0 писем»: панель обязана назвать причину и рецепт.
 * Разрешение даёт только объявление пути: карта participants профиля
 * (метка → абсолютный путь), путь, записанный рядом с меткой в структуре или
 * реестре, либо корень из roots, названный этой меткой. README ящика разрешением
 * НЕ является: таблица в ящике объявляет соседа, но не даёт права читать его
 * каталог — иначе предупреждение не возникло бы никогда, ведь свой ящик
 * перечисляет все стороны (проверка C1 задания это и требует).
 *
 * Читающая сторона не судит о себе: её собственный ящик открыт по определению.
 */
function exchangeUnresolvedWarnings(runtime, root, folder, members, self) {
  const map = warningParticipantMap(runtime);
  const allowed = typeof runtime.allowedRoots === 'function' ? runtime.allowedRoots() : [];
  const here = path.resolve(String(root || '.'));
  const me = runtime && typeof runtime.me === 'string' ? runtime.me.trim().toLowerCase() : '';
  const own = self && typeof self.label === 'string' ? self.label.trim().toLowerCase() : '';
  const warnings = [];
  for (const member of Array.isArray(members) ? members : []) {
    const label = member && typeof member.label === 'string' ? member.label.trim() : '';
    if (!label) continue;
    const lower = label.toLowerCase();
    if ((own && lower === own) || (me && lower === me)) continue;
    const declared = typeof map[label] === 'string' && map[label].trim() ? path.resolve(map[label].trim()) : '';
    const stored = typeof member.path === 'string' && member.path.trim() ? path.resolve(member.path) : '';
    /* Объявленный путь этой стороны — мы сами, а не чужой нечитаемый ящик. */
    if ((declared && sameExchangePath(declared, here)) || (stored && sameExchangePath(stored, here))) continue;
    const rooted = allowed
      .filter((item) => typeof item === 'string' && item.trim())
      .find((item) => path.basename(path.resolve(item)).toLowerCase() === lower);
    if (declared || stored || rooted) continue;
    warnings.push({
      code: 'participant-unresolved',
      label,
      message: 'участник «' + label + '» не в roots/participants — его ящик не читается',
      fix: 'добавьте ' + label + ' в roots и participants профиля (cordis.patch.yml)',
    });
  }
  return warnings;
}

/**
 * Same path on this platform (задание 0031, D4).
 *
 * Windows compares paths without case, POSIX compares them with case. Deciding
 * by the running file system keeps one rule for the panel, the guard and the
 * exchange box instead of a single "always lowercase" shortcut.
 */
function sameExchangePath(left, right) {
  const fold = (value) => {
    const resolved = path.resolve(String(value));
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  return fold(left) === fold(right);
}

/**
 * Paths a label is ALLOWED to have, without guessing (задание 0031, D5).
 *
 * Sources, strongest first: the profile participants map (label → absolute path),
 * a workspace registry row with a declared label, and the path stored next to the
 * label in the structure. A bare workspace root is NOT a source: its directory
 * name is not a declaration, so it cannot make a folder recognize this side.
 */
function declaredExchangePaths(runtime, root, folder) {
  const declared = new Map();
  const map = runtime && runtime.participants && typeof runtime.participants === 'object' ? runtime.participants : {};
  const add = (label, value) => {
    const name = typeof label === 'string' ? label.trim() : '';
    const target = typeof value === 'string' ? value.trim() : '';
    if (!name || !target || !path.isAbsolute(target) || declared.has(name)) return;
    declared.set(name, path.resolve(target));
  };
  for (const [label, value] of Object.entries(map)) add(label, value);
  let listed = [];
  try {
    const registry = runtime && typeof runtime.getWorkspaceRegistry === 'function' ? runtime.getWorkspaceRegistry() : null;
    if (registry && typeof registry.list === 'function') listed = registry.list() || [];
  } catch {
    listed = [];
  }
  for (const workspace of listed) {
    const label = ['label', 'name', 'title']
      .map((key) => (workspace && typeof workspace[key] === 'string' ? workspace[key].trim() : ''))
      .find(Boolean);
    add(label, workspace && typeof workspace.path === 'string' ? workspace.path : '');
  }
  for (const [label, value] of Object.entries(storedFolderPaths(runtime, root, folder))) add(label, value);
  return declared;
}

/**
 * Which side of a folder is THIS workspace (задание 0030 D2, уточнено 0031 D5).
 *
 * self = { label, path } — the label under which this workspace is known in the
 * folder and its absolute path. null means the folder does not recognize us:
 * then the panel must not apply the 409 "not your turn" rule and says so instead
 * of guessing a side. Two sources only: a participant label whose ALLOWED path
 * is this workspace, and the declared runtime.me. The directory name of the root
 * is not evidence: "alpha" as a label and "alpha" as a folder name are different
 * facts, and the panel invented a side from the second one.
 */
function exchangeSelfRow(runtime, root, folder, members) {
  const here = path.resolve(root);
  const labels = folderParticipantLabels(runtime, folder && folder.participants);
  const declared = declaredExchangePaths(runtime, root, folder);
  for (const label of labels) {
    const target = declared.get(label);
    if (target && sameExchangePath(target, here)) return { label, path: here };
  }
  const me = runtime && typeof runtime.me === 'string' && runtime.me.trim()
    ? runtime.me.trim().toLowerCase()
    : '';
  if (me) {
    const byDeclaration = labels.find((label) => label.toLowerCase() === me);
    if (byDeclaration) return { label: byDeclaration, path: here };
  }
  return null;
}

/**
 * Похожие метки реестра: подстрока и расстояние правки; список всегда непустой,
 * когда реестр не пуст, — человеку нужен адрес, а не констатация «нет».
 */
function similarParticipantLabels(runtime, label) {
  const wanted = String(label || '').trim().toLowerCase();
  const rows = workspaceRegistry(runtime);
  if (rows.length === 0) return [];
  const distance = (left, right) => {
    const a = Array.from(left);
    const b = Array.from(right);
    const row = Array.from({ length: b.length + 1 }, (_, index) => index);
    for (let i = 1; i <= a.length; i += 1) {
      let previous = row[0];
      row[0] = i;
      for (let j = 1; j <= b.length; j += 1) {
        const kept = row[j];
        row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
        previous = kept;
      }
    }
    return row[b.length];
  };
  const scored = rows.map((row) => {
    const name = row.label.toLowerCase();
    const substring = wanted && (name.includes(wanted) || wanted.includes(name)) ? 0 : 1;
    return { label: row.label, score: distance(wanted, name), substring };
  });
  scored.sort((left, right) => (left.substring - right.substring) || (left.score - right.score));
  const close = scored.filter((item) => item.substring === 0
    || item.score <= Math.max(2, Math.ceil(Array.from(wanted).length / 3)));
  const picked = (close.length > 0 ? close : scored.slice(0, 5)).map((item) => item.label);
  return picked.slice(0, 6);
}

/**
 * Пустая ветка threads в уже существующих ящиках папки (задание 0024, D3).
 *
 * Отказ по неразрешённой метке не пишет ни контракта, ни письма. Но отказ не
 * должен и прятать объявленный ящик: если каталог обмена уже есть на диске,
 * в нём остаётся пустая ветка threads — готовое место для писем. Новых
 * каталогов отказ не создаёт: он не меняет диск больше, чем разрешённая
 * ревизия. Общий ящик участников того же имени тоже готовится, если он уже
 * существует: папку читают с обеих сторон, и «писем нет» должно быть видно
 * из любого из них.
 */
function prepareMailBranch(runtime, root, folder) {
  const candidates = [];
  const target = folderContractTarget(runtime, root, folder);
  if (target && typeof target.dir === 'string') candidates.push(target.dir);
  const box = folder && folder.box && typeof folder.box.path === 'string' ? folder.box.path.trim() : '';
  if (box && !path.isAbsolute(box) && !box.split(/[\\/]/u).includes('..')) {
    try {
      const allowed = typeof runtime.allowedRoots === 'function' ? runtime.allowedRoots() : [root];
      const declared = declaredExchangeWorkspaces(runtime, allowed);
      for (const scope of [allowed, declared]) {
        const shared = scope.length > 0 ? commonParent(scope) : '';
        if (shared) candidates.push(path.resolve(shared, box));
      }
    } catch {
      /* общий ящик необязателен: его может не быть */
    }
  }
  for (const dir of candidates) {
    try {
      if (!fs.statSync(dir).isDirectory()) continue;
      fs.mkdirSync(path.join(dir, 'threads'), { recursive: true });
    } catch {
      /* каталога нет — готовить нечего и создавать нечего */
    }
  }
}

/** Ящик объявленной папки: каталог или null, если путь не разрешается. */
function folderContractBox(runtime, root, folder) {
  const target = folderContractTarget(runtime, root, folder);
  return target && typeof target.dir === 'string' ? target.dir : null;
}

/** Свободное имя контракта в этом ящике: contract-<id>.md, contract-<id>-2.md, … */
function freeContractName(runtime, root, folder, dir) {
  const taken = new Set();
  let folders = [];
  try {
    const payload = readGraph(runtime, root);
    folders = payload && payload.graph && Array.isArray(payload.graph.folders) ? payload.graph.folders : [];
  } catch {
    folders = [];
  }
  for (const other of folders) {
    if (!other || other.id === folder.id || other.exchange === false) continue;
    const otherDir = folderContractBox(runtime, root, other);
    if (!otherDir || !samePath(otherDir, dir)) continue;
    taken.add(contractNameOf(other).toLowerCase());
  }
  const id = folder && typeof folder.id === 'string' && folder.id.trim() ? folder.id.trim() : 'folder';
  let candidate = 'contract-' + id + '.md';
  let index = 2;
  while (taken.has(candidate.toLowerCase())) {
    candidate = 'contract-' + id + '-' + index + '.md';
    index += 1;
  }
  return candidate;
}

/**
 * Имя контракта уникально на папку в одном ящике (задание 0024, D4).
 *
 * @returns Отказ 409 с рецептом и свободным именем или null, когда имя свободно.
 */
function contractNameClash(runtime, root, folder, folders) {
  if (!folder || folder.exchange === false) return null;
  const name = contractNameOf(folder);
  const dir = folderContractBox(runtime, root, folder);
  if (!dir) return null;
  for (const other of Array.isArray(folders) ? folders : []) {
    if (!other || other.id === folder.id || other.exchange === false) continue;
    if (contractNameOf(other).toLowerCase() !== name.toLowerCase()) continue;
    const otherDir = folderContractBox(runtime, root, other);
    if (!otherDir || !samePath(otherDir, dir)) continue;
    const free = freeContractName(runtime, root, folder, dir);
    return {
      status: 409,
      code: 'contract-name-taken',
      error: 'имя контракта «' + name + '» уже занято папкой «' + other.id + '» в том же ящике: две папки не делят один файл',
      fix: 'Дайте папке своё имя контракта, свободное — «' + free + '»: имя уникально на папку.',
      free,
    };
  }
  return null;
}

/** Ящик папки, разрешённый тем же lib/boxes.js, что читают сторож и CLI. */
function folderBoxDir(runtime, root, folder) {
  const allowed = typeof runtime.allowedRoots === 'function' ? runtime.allowedRoots() : [root];
  const declared = declaredExchangeWorkspaces(runtime, allowed);
  const scope = declared.length > 0 ? declared : allowed;
  return resolveBox({ root, folder, roots: scope });
}

/**
 * 0296: снять декларацию папки обмена во всех известных структурах, кроме своей.
 *
 * Панель удаляла папку только в своей структуре, поэтому у второго участника
 * оставалась висячая декларация того же ящика. Каскад обходит
 * `workspaceRegistry(runtime)` (минимум — текущий корень) и ищет в чужой
 * структуре папки с ТЕМ ЖЕ каноническим ящиком (`resolveBox` через
 * `folderBoxDir`) и общей меткой участника; id папки при этом может
 * различаться. Форма объявления ящика тоже может различаться: у владельца
 * каталога это `root: workspace`, у второй стороны — `root: shared` от общего
 * предка; сравниваются канонические пути, а не текст box.path.
 *
 * Удаляются ТОЛЬКО декларации: каталог ящика, контракт, ветки, письма и память
 * прочтения не трогаются. Запись в чужую структуру атомарная (tmp+rename) и с
 * проверкой графа, как у удаления в своей; откат возвращает исходный текст.
 * Сбой одной структуры (нет прав, битый JSON) — `warnings`, остальные
 * структуры обрабатываются, а уже сделанное текущее удаление не откатывается.
 *
 * Идемпотентно: повторный вызов на уже удалённой декларации — пустой
 * `removed` без предупреждений (удалять нечего — не ошибка).
 *
 * @param runtime - graph runtime (реестр воркспейсов, папка структуры, участники).
 * @param root - корень воркспейса, где папку уже удалили.
 * @param folder - удалённая декларация (id, box, participants) из своей структуры.
 * @param options - необязательный `registry`: готовый список `{ label, path }`
 *   вместо `workspaceRegistry(runtime)` (проверки и CLI).
 * @returns { removed: [{ root, id, file }], warnings: [{ root, error }] }.
 */
export function cascadeFolderRemoval(runtime, root, folder, options = {}) {
  const removed = [];
  const warnings = [];
  const sourceRoot = path.resolve(String(root || ''));
  if (!folder || typeof folder !== 'object' || Array.isArray(folder)) return { removed, warnings };
  /*
   * Ящик удалённой папки разрешает тот же резолвер, что и у панели. Без
   * канонического пути сравнивать нечего: каскад не угадывает по тексту box.path.
   */
  const sourceBox = folderBoxDir(runtime, sourceRoot, folder);
  if (!sourceBox || sourceBox.status !== 'ok' || !sourceBox.path) return { removed, warnings };
  const keyOfLabel = (value) => (process.platform === 'win32' ? String(value).toLowerCase() : String(value));
  const sourceLabels = new Set(
    folderParticipantLabels(runtime, folder.participants).map(keyOfLabel),
  );
  const rows = Array.isArray(options && options.registry) ? options.registry : workspaceRegistry(runtime);
  for (const row of rows) {
    if (!row || typeof row.path !== 'string' || !row.path.trim()) continue;
    const otherRoot = path.resolve(row.path);
    if (samePath(otherRoot, sourceRoot)) continue;
    const relative = runtime.structureDir + '/graph.json';
    /* Откат нужен и при невалидном результате, и при сбое чтения после записи. */
    let rollback = null;
    try {
      /*
       * Логическое имя структуры то же и для репозитория, и для внешнего
       * хранилища: resolveStructure сам решает, где лежит graph.json.
       */
      const structure = resolveStructure(otherRoot, runtime.structureDir);
      const file = structure.graphFile;
      let original = null;
      try {
        original = fs.readFileSync(file, 'utf8');
      } catch (error) {
        /* Структуры нет — нет и декларации: это не сбой, удалять нечего. */
        if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) continue;
        throw error;
      }
      let document;
      try {
        document = JSON.parse(original);
      } catch {
        throw new Error('файл ' + relative + ' не разбирается как JSON');
      }
      if (!document || typeof document !== 'object' || Array.isArray(document) || !Array.isArray(document.folders)) {
        throw new Error('в файле ' + relative + ' нет массива folders');
      }
      const matches = [];
      for (const candidate of document.folders) {
        if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue;
        const candidateBox = folderBoxDir(runtime, otherRoot, candidate);
        if (!candidateBox || candidateBox.status !== 'ok' || !candidateBox.path) continue;
        if (!samePath(candidateBox.path, sourceBox.path)) continue;
        const shared = folderParticipantLabels(runtime, candidate.participants)
          .some((label) => sourceLabels.has(keyOfLabel(label)));
        if (!shared) continue;
        matches.push(candidate);
      }
      if (matches.length === 0) continue;
      const ids = new Set(matches
        .map((item) => (typeof item.id === 'string' ? item.id.trim() : ''))
        .filter(Boolean));
      if (ids.size === 0) continue;
      document.folders = document.folders.filter((item) => !(item && ids.has(item.id)));
      writeFileAtomic(file, JSON.stringify(document, null, 2) + '\n');
      /*
       * Проверка графа — на копии, уже записанной атомарно. Невалидный результат
       * откатывается к исходному тексту и становится предупреждением: чужая
       * структура остаётся ровно такой, какой была до каскада.
       */
      rollback = () => {
        try { fs.writeFileSync(file, original, 'utf8'); } catch { /* предупреждение ниже важнее */ }
      };
      const after = readGraph(runtime, otherRoot);
      if (after.errors.length > 0) {
        throw new Error('структура не прошла проверку после удаления: ' + after.errors[0].message);
      }
      rollback = null;
      for (const id of ids) removed.push({ root: otherRoot, id, file: relative });
    } catch (error) {
      if (rollback) rollback();
      warnings.push({ root: otherRoot, error: error && error.message ? error.message : 'ошибка каскада' });
    }
  }
  return { removed, warnings };
}

/**
 * Ящик и файл контракта одной папки; причина и рецепт, если путь не разрешается.
 *
 * Код отказа резолвера (shared-ambiguous, duplicate-box, box-path-invalid, …)
 * уходит в ответ панели: текста «нельзя» мало, причина должна быть машинной.
 */
function folderContractTarget(runtime, root, folder) {
  const box = folderBoxDir(runtime, root, folder);
  if (box.code === 'box-missing') {
    return { status: 400, code: 'box-missing', error: 'у папки «' + folder.id + '» не объявлен box: где лежит ящик обмена', fix: 'Задайте box: { "path": "coordination", "root": "shared" }.' };
  }
  if (box.status !== 'ok' || !box.path) {
    return {
      status: 400,
      code: box.code || 'box-error',
      error: box.message,
      fix: 'Поставьте box.root: "workspace" (ящик внутри своего воркспейса) или откройте в панели второго участника для общего корня.',
      ...(Array.isArray(box.candidates) ? { candidates: box.candidates } : {}),
    };
  }
  return { dir: box.path, file: path.join(box.path, contractNameOf(folder)) };
}

/* Запись идёт через общую атомарную функцию: временное имя уникально, rename повторяется. */

/** Формат квитанции папки (docs/exchange-format.md §4, §8): документ обмена, не отчёт. */
const RECEIPT_FORMAT = 'dsh-exchange/1';
const RECEIPT_THREAD_FALLBACK = 'critic-report';
/** Сколько байт письма достаточно, чтобы прочитать шапку: тело не читается. */
const RECEIPT_HEADER_BYTES = 8192;

/**
 * Метка нашей стороны в квитанциях и письмах движка (задание 0085).
 *
 * Источники, в порядке силы:
 *   1. явный runtime.me — профиль сказал, как нас зовут;
 *   2. ключ карты runtime.participants, чей путь совпадает с нашим корнем
 *      (нормализованные пути: регистр и слэши не важны — samePath);
 *   3. имя каталога корня — прежнее поведение 0047.
 *
 * options.invitation — контракт, на который отвечаем отказом: если карты нет
 * ВОВСЕ, приглашённая метка контракта и есть наше имя, а имя каталога подписало
 * бы отказ чужим именем (дефект, ради которого выпущено задание). При живой
 * карте, где нашего корня нет, контракт не подставляется: профиль уже ответил
 * «мы не объявлены», и подпись приглашённой меткой была бы догадкой.
 *
 * declared: false означает «карта объявлена, а нашего корня в ней нет»: ответ
 * операции обязан нести предупреждение identity-not-declared, а не молчать.
 */
function sideIdentity(runtime, root, options = {}) {
  const here = path.resolve(String(root));
  const declared = runtime && typeof runtime.me === 'string' ? runtime.me.trim() : '';
  if (declared) return { label: declared, source: 'me', declared: true };
  const map = runtime && runtime.participants && typeof runtime.participants === 'object'
    ? runtime.participants
    : {};
  const labels = Object.keys(map).filter((label) => typeof map[label] === 'string' && path.isAbsolute(String(map[label]).trim()));
  for (const label of labels) {
    if (samePath(map[label], here)) return { label, source: 'participants', declared: true };
  }
  const contract = options && options.invitation;
  if (labels.length === 0 && contract && Array.isArray(contract.invited)) {
    const invited = contract.invited.filter((item) => typeof item === 'string' && item.trim()).map((item) => item.trim());
    const initiator = typeof contract.initiator === 'string' ? contract.initiator.trim() : '';
    if (invited.length === 1 && invited[0] !== initiator) {
      return { label: invited[0], source: 'invitation', declared: true };
    }
  }
  return { label: path.basename(here), source: 'directory', declared: labels.length === 0 };
}

/** Прежняя сигнатура резолвера: только метка строкой. */
function workspaceLabel(runtime, root) {
  return sideIdentity(runtime, root).label;
}

/** Предупреждение ответа операции, когда нашего корня нет в объявленной карте (0085). */
function identityWarnings(identity) {
  if (!identity || identity.declared !== false) return [];
  return [{
    code: 'identity-not-declared',
    label: identity.label,
    message: 'наш корень не объявлен в карте participants: квитанция подписана «' + identity.label + '» — именем каталога',
    fix: 'Добавьте наш корень в participants (cordis.patch.yml) под меткой контракта или задайте me: иначе партнёр видит чужую метку и держит нас непринятыми.',
  }];
}

/** Первая ветка, уже объявленная каталогом threads/* в ящике, или '' — ветки ещё нет. */
function declaredThreadOf(boxDir) {
  try {
    const entries = fs.readdirSync(path.join(boxDir, 'threads'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    return entries.length > 0 ? entries[0] : '';
  } catch {
    return '';
  }
}

/** Первая ветка папки: exchange.threads, иначе первая объявленная, иначе умолчание. */
function firstThreadOf(folder, boxDir) {
  const declared = folder && folder.exchange && Array.isArray(folder.exchange.threads)
    ? folder.exchange.threads.filter((item) => typeof item === 'string' && item.trim())
    : [];
  if (declared.length > 0) return declared[0].trim();
  return declaredThreadOf(boxDir) || RECEIPT_THREAD_FALLBACK;
}

/** Ветки из объекта exchange: непустые строки, без повторов, в порядке объявления. */
function exchangeThreadsOf(exchange) {
  if (!exchange || typeof exchange !== 'object' || Array.isArray(exchange)) return [];
  if (!Array.isArray(exchange.threads)) return [];
  const threads = [];
  for (const item of exchange.threads) {
    const text = typeof item === 'string' ? item.trim() : '';
    if (text && !threads.includes(text)) threads.push(text);
  }
  return threads;
}

/**
 * Ветка, в которой лежит письмо: родительский каталог внутри threads/*.
 *
 * Формат §3 кладёт письмо в threads/<ветка>/<файл>.md, поэтому каталог письма и
 * есть ветка. Поле Thread шапки — резерв для письма, положенного прямо в threads/
 * (и согласованность с Ref, по которому письмо ищут).
 */
function letterThreadOf(boxDir, head) {
  let relative = '';
  try {
    relative = path.relative(boxDir, head.file);
  } catch {
    relative = '';
  }
  if (relative && !path.isAbsolute(relative) && !relative.startsWith('..')) {
    const parts = relative.split(path.sep);
    if (parts.length >= 3 && parts[0].toLowerCase() === 'threads') return parts[1];
  }
  const declared = typeof head.thread === 'string' ? head.thread.trim() : '';
  if (declared && declared !== '.' && declared !== '..'
    && !declared.includes('/') && !declared.includes('\\')) return declared;
  return '';
}

/**
 * Метки этой стороны по README ящика: таблица «метка → воркспейс» (формат §2).
 *
 * Реестр профиля может быть не передан join (приглашённый открыл панель без
 * второго воркспейса), а README канала — факт ящика: по нему и приглашение
 * адресовано стороне, и путь стороны известен.
 */
function boxLabelsFor(boxDir, root) {
  const labels = [];
  let text = '';
  try {
    text = fs.readFileSync(path.join(boxDir, 'README.md'), 'utf8');
  } catch {
    return labels;
  }
  for (const match of text.matchAll(/^\|\s*`([^`]+)`\s*\|\s*`([^`]+)`\s*\|/gmu)) {
    const label = match[1].trim();
    const value = match[2].trim();
    if (label && path.isAbsolute(value) && samePath(value, root) && !labels.includes(label)) labels.push(label);
  }
  return labels;
}

/** Адреса этой стороны для поля To: метка профиля, метка папки, README ящика и имя каталога. */
function letterAddressesFor(runtime, root, labels, boxDir) {
  const here = path.resolve(String(root));
  const addresses = [];
  const add = (value) => {
    const text = typeof value === 'string' ? value.trim() : '';
    if (text && !addresses.some((item) => item.toLowerCase() === text.toLowerCase())) addresses.push(text);
  };
  add(runtime && typeof runtime.me === 'string' ? runtime.me : '');
  add(participantLabel(here, runtime && runtime.participants));
  for (const label of boxLabelsFor(boxDir, here)) add(label);
  add(here);
  add(path.basename(here));
  for (const label of Array.isArray(labels) ? labels : []) {
    const row = registryRowFor(runtime, label);
    if (row && samePath(row.path, here)) add(label);
  }
  return addresses;
}

/**
 * Ветка письма-приглашения для этой папки (задание 0051, D1; задание 0064).
 *
 * В ящике бывает несколько веток threads/*, и первая по порядку каталога — не
 * доказательство того, что приглашённую сторону позвали именно туда. Приглашение
 * — письмо со Status: invitation (или с Ref на контракт этой папки), адресованное
 * этой стороне (To = её метка или путь). В ящике с двумя папками лежат приглашения
 * обеим, поэтому одного «самого позднего приглашения стороны» мало: сначала
 * берутся письма, чей Ref нормализованно равен контракту этой папки
 * (normalizeLetterRef, contractRef). Только если приглашения своей папки нет,
 * берётся любое приглашение этой стороне — совместимость со старым форматом без
 * Ref, порядок по времени сохраняется. Ветка приглашения — каталог письма;
 * из нескольких берётся самое позднее. Пустая строка — приглашения нет.
 */
function invitationThreadOf(boxDir, addresses, contractRef) {
  const wantedLabels = new Set(
    (Array.isArray(addresses) ? addresses : [])
      .filter((item) => typeof item === 'string' && !path.isAbsolute(item))
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean),
  );
  const wantedPaths = new Set(
    (Array.isArray(addresses) ? addresses : [])
      .filter((item) => typeof item === 'string' && path.isAbsolute(item))
      .map((item) => normalizeLetterRef(item)),
  );
  const contracts = (Array.isArray(contractRef) ? contractRef : [contractRef])
    .map((item) => normalizeLetterRef(item))
    .filter(Boolean);
  const invitations = [];
  for (const entry of messageFiles([boxDir])) {
    const head = readLetterHead(entry.file);
    if (!head || !head.to) continue;
    const status = String(head.status || '').toLowerCase();
    const ref = normalizeLetterRef(head.ref);
    const contractHit = contracts.length > 0
      && contracts.some((name) => ref === name || ref.endsWith('/' + name));
    if (status !== 'invitation' && !contractHit) continue;
    const addressed = String(head.to).split(/[,;]/u)
      .map((item) => item.trim())
      .filter(Boolean)
      .some((item) => wantedLabels.has(item.toLowerCase())
        || (path.isAbsolute(item) && wantedPaths.has(normalizeLetterRef(item))));
    if (!addressed) continue;
    const thread = letterThreadOf(boxDir, head);
    if (!thread) continue;
    invitations.push({ thread, at: head.at, mtime: Number(entry.mtimeMs) || 0, status, contractHit });
  }
  if (invitations.length === 0) return '';
  /*
   * Приоритет — приглашение своей папки: Ref письма адресует её контракт. Если
   * такого нет, остаётся прежний выбор любого приглашения этой стороне (0051).
   */
  const own = invitations.filter((item) => item.status === 'invitation' && item.contractHit);
  const pool = own.length > 0 ? own : invitations;
  const best = pool.reduce((newest, item) => {
    if (!newest) return item;
    if (item.at > newest.at) return item;
    if (item.at === newest.at && item.mtime > newest.mtime) return item;
    return newest;
  }, null);
  return best ? best.thread : '';
}

/**
 * Положить в ящик одно письмо-квитанцию и вернуть его путь относительно ящика.
 *
 * Имя — по формату §3: <дата>T<ЧЧ-ММ±ЧЧ-ММ>--<автор>--<NN>.md, номер — следующий
 * свободный у этого автора, а не «сколько файлов лежит»: две квитанции в одну
 * секунду не должны затирать друг друга.
 */
function writeReceipt(boxDir, thread, fields) {
  const dir = path.join(boxDir, 'threads', thread);
  fs.mkdirSync(dir, { recursive: true });
  const at = new Date();
  const stamp = localStamp(at).replace(/:/gu, '-');
  const from = fields.from;
  let counter = Number.parseInt(nextLetterNumber(dir, from), 10);
  if (!Number.isInteger(counter) || counter < 1) counter = 1;
  let name = stamp + '--' + from + '--' + String(counter).padStart(2, '0') + '.md';
  let absolute = path.join(dir, name);
  while (fs.existsSync(absolute)) {
    counter += 1;
    name = stamp + '--' + from + '--' + String(counter).padStart(2, '0') + '.md';
    absolute = path.join(dir, name);
  }
  /*
   * Дополнительные поля шапки идут между Ref и Subject: так приглашение несёт
   * Rev и Box (задание 0020), а квитанция — ровно те же восемь полей, что и раньше.
   */
  const extra = Array.isArray(fields.extra) ? fields.extra.filter((line) => typeof line === 'string' && line.trim()) : [];
  const head = [
    'Format: ' + RECEIPT_FORMAT,
    'From: ' + from,
    'To: ' + fields.to,
    'Date: ' + localStamp(at),
    'Thread: ' + thread,
    'Status: ' + fields.status,
    'Session: ' + fields.session,
    ...(fields.sessionSource === 'absent' ? ['Session-Source: absent'] : []),
    'Ref: ' + fields.ref,
    ...extra,
    'Subject: ' + fields.subject,
    '',
  ].join('\n');
  fs.writeFileSync(absolute, head + fields.body + '\n', 'utf8');
  return path.relative(boxDir, absolute).split(path.sep).join('/');
}

/**
 * Сессия автора квитанции: тело запроса, затем env DSH_SESSION_ID.
 *
 * Отсутствие сессии больше не прячется за молчаливой подстановкой: вызывающий
 * получает source:'absent' и обязан написать Session-Source: absent, чтобы
 * письмо не выдавало себя за адресованное живой сессии. session-unknown
 * остаётся в поле Session только как заглушка обязательного формата.
 */
function receiptSession(input) {
  const fromBody = input && typeof input.session === 'string' ? input.session.trim() : '';
  if (fromBody) return { session: normalizeSession(fromBody), source: 'body' };
  const fromEnv = typeof process !== 'undefined' && process.env && typeof process.env.DSH_SESSION_ID === 'string'
    ? process.env.DSH_SESSION_ID.trim()
    : '';
  /* Голый uuid — та же сессия, что session-<uuid>: формат §4 требует форму session-. */
  if (fromEnv) return { session: normalizeSession(fromEnv), source: 'env' };
  return { session: 'session-unknown', source: 'absent' };
}

/** Шапка одного письма: только заголовки, тело не читается. */
function readLetterHead(file) {
  let fd = null;
  try {
    fd = fs.openSync(file, 'r');
    const buffer = Buffer.alloc(RECEIPT_HEADER_BYTES);
    const read = fs.readSync(fd, buffer, 0, RECEIPT_HEADER_BYTES, 0);
    const text = buffer.subarray(0, read).toString('utf8');
    const header = {};
    for (const line of text.split(/\r?\n/u)) {
      if (!line.trim()) break;
      const match = /^([A-Za-z][A-Za-z-]*):\s*(.+?)\s*$/u.exec(line);
      if (match) header[match[1]] = match[2];
    }
    const from = (header.From || '').trim();
    if (!from) return null;
    const at = Date.parse((header.Date || '').trim());
    return {
      file,
      from,
      /* To нужен join: письмо-приглашение адресовано этой стороне (задание 0051). */
      to: (header.To || '').trim(),
      /* Ref адресует контракт папки (или собственную квитанцию): по нему письмо и относится к папке. */
      ref: (header.Ref || '').trim(),
      thread: (header.Thread || '').trim(),
      status: (header.Status || '').trim(),
      at: Number.isFinite(at) ? at : 0,
    };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* already closed */ }
    }
  }
}

/**
 * Квитанции одного автора в ящике, самые новые первыми; при равных Date — по пути письма.
 *
 * В одном ящике лежат письма нескольких папок, поэтому одной метки автора мало
 * (задание 0063): при переданном contractRef остаются только квитанции, чей Ref
 * нормализованно равен контракту этой папки (normalizeLetterRef). Без contractRef
 * поведение прежнее — все квитанции автора: так вызывают совместимые места.
 */
function ownReceipts(boxDir, label, contractRef) {
  const wanted = String(label || '').trim().toLowerCase();
  if (!wanted) return [];
  const wantedRef = normalizeLetterRef(contractRef);
  /* 0629: при равных Date порядок задаёт относительный путь письма (больше — новее), а не обход ящика. */
  const where = (item) => normalizeLetterRef(path.relative(boxDir, item.file));
  return messageFiles([boxDir])
    .map((entry) => readLetterHead(entry.file))
    .filter((item) => item && item.from.toLowerCase() === wanted
      && item.status.toLowerCase() === 'accepted'
      && (!wantedRef || normalizeLetterRef(item.ref) === wantedRef))
    .sort((left, right) => (right.at - left.at) || (where(right) > where(left) ? 1 : where(left) > where(right) ? -1 : 0));
}

/** Путь из шапки письма сравнивается без разделителей, регистра и ведущего «./». */
function normalizeLetterRef(value) {
  return String(value || '').trim().replace(/\\/gu, '/').replace(/^\.\//u, '').toLowerCase();
}

export {
  CONTRACT_DEFAULT, canonicalDeclaredFolderPaths, contractNameClash, contractNameOf, contractText,
  declaredExchangePaths, declaredThreadOf, exchangeMemberRows, exchangeSelfRow, exchangeThreadsOf,
  exchangeUnresolvedWarnings, firstThreadOf, folderBoxDir, folderContractBox, folderContractTarget,
  folderParticipantPaths, freeContractName, identityWarnings, invitationThreadOf, letterAddressesFor,
  letterThreadOf, localStamp, normalizeLetterRef, ownReceipts, prepareMailBranch, readContractFields,
  readLetterHead, receiptSession, registryRowFor, sameExchangePath, sideIdentity,
  similarParticipantLabels, storedFolderPaths, warningParticipantMap, workspaceLabel, writeReceipt,
};
