/**
 * The structure is the source of truth for who accepts whose work.
 *
 * A task contract names an executor and an acceptor as free text, so a hand-written
 * contract can quietly contradict the graph — exactly what happened with the design
 * tasks: the graph returns the designer's result to the coordinator, while the
 * contracts named the judge. Nothing checked the two against each other.
 *
 * These functions are the check: given the graph, the expected acceptor is derived
 * from the executor's outgoing edges — a reviewer if there is one, otherwise the
 * owner the result returns to. A mismatch is refused, not warned about.
 */
import fs from 'node:fs';
import path from 'node:path';
/*
 * 0467: реестр классов — в lib/node-classes.js (NODE_CLASSES, nodeClassOf),
 * классовые исключения приёмки — здесь, в покрытом критерием C3 контракте.
 * Тот же источник читает валидатор структуры: двух списков нет.
 * Импорт односторонний: node-classes.js не знает ни contract, ни validator.
 */
import { NODE_CLASSES, nodeClassOf } from './node-classes.js';
import { normalizeRole } from './role-policy.js';

/** Strip the `subagent:` prefix the contracts use for roles. */
export function bareName(value) {
  return String(value || '').trim().replace(/^subagent:/iu, '');
}

/** Корень структуры: задание агента его не пишет (0204). */
const STRUCTURE_ROOT = 'structure';

/** Шаблон allowedPaths в виде пути от корня: прямые слэши, без ./, нижний регистр. */
function pathPatternKey(value) {
  return String(value || '')
    .replace(/\\/gu, '/')
    .replace(/^\.\//u, '')
    .replace(/^\/+/u, '')
    .replace(/\/+$/u, '')
    .toLowerCase();
}

/** Совпадение пути с шаблоном allowedPaths: * — сегмент, ** — любая глубина. */
function globMatches(relative, pattern) {
  let source = '^';
  for (let index = 0; index < pattern.length; index += 1) {
    const char = pattern[index];
    if (char === '*' && pattern[index + 1] === '*') {
      if (pattern[index + 2] === '/') {
        source += '(?:.*/)?';
        index += 2;
      } else {
        source += '.*';
        index += 1;
      }
      continue;
    }
    if (char === '*') { source += '[^/]*'; continue; }
    if (char === '?') { source += '[^/]'; continue; }
    source += char.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  }
  source += '$';
  try {
    return new RegExp(source, 'u').test(relative);
  } catch {
    return false;
  }
}

/**
 * Пересекает ли путь allowedPaths каталог structure/** (0204)?
 *
 * Проверяются и буквальные записи (`structure`, `structure/graph.json`), и
 * шаблоны: representative-путь structure/graph.json прогоняется через тот же
 * glob, что у allowedPaths (двойная звезда, `structure/*.json`, вложенная
 * structure после двойной звезды со слэшем).
 * Регистр не важен: путь структуры один и тот же на Windows и в контракте.
 *
 * @param value - элемент allowedPaths.
 * @returns true, если запись разрешает путь внутри structure/**.
 */
export function crossesStructurePath(value) {
  const raw = pathPatternKey(value);
  if (!raw) return false;
  if (raw === STRUCTURE_ROOT || raw.startsWith(STRUCTURE_ROOT + '/')) return true;
  return globMatches('structure/graph.json', raw);
}

/**
 * Parse the TASK-META JSON block from a task file.
 *
 * The block is returned as written, and the reviewer fields are read too (0168):
 * reviewer holds the role-style name the contracts use (`subagent:reviewer-1`),
 * reviewerNode the bare node id. Both are optional; the gate that requires their
 * review.json normalizes them through declaredReviewer, so a stray space in the
 * declaration cannot decide whether the review step exists.
 *
 * @param text - task.md contents.
 * @returns metadata object or null.
 */
export function parseTaskMeta(text) {
  const match = /<!--\s*TASK-META\s*([\s\S]*?)-->/u.exec(String(text || ''));
  if (!match) return null;
  try {
    const parsed = JSON.parse(match[1]);
    if (!parsed || typeof parsed !== 'object') return null;
    for (const key of ['reviewer', 'reviewerNode']) {
      if (typeof parsed[key] === 'string') parsed[key] = parsed[key].trim();
    }
    return parsed;
  } catch {
    return null;
  }
}

/**
 * Reviewer declared by a task contract (0168).
 *
 * A task that names a reviewer cannot be accepted without that reviewer's
 * review.json, so the gate needs one canonical answer: which node must sign the
 * file. reviewerNode is the node id and wins; reviewer is the role-style name and
 * loses the `subagent:` prefix, so `subagent:reviewer-1` and `reviewer-1` mean
 * the same node. Absent or empty fields mean "no reviewer" — the old behaviour.
 *
 * @param meta - parsed TASK-META (parseTaskMeta) or any object.
 * @returns {{ reviewer: string, node: string } | null}
 */
export function declaredReviewer(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const reviewer = typeof meta.reviewer === 'string' ? meta.reviewer.trim() : '';
  const reviewerNode = typeof meta.reviewerNode === 'string' ? meta.reviewerNode.trim() : '';
  if (!reviewer && !reviewerNode) return null;
  return { reviewer, node: reviewerNode || bareName(reviewer) };
}

/** Roles that mean "reviewer": the node checks the work but does not sign it. */
const REVIEWER_ROLES = new Set(['ревьюер', 'reviewer', 'review']);

/** The structure names reviewers reviewer-1, reviewer-2, … — the id is a signal too. */
const REVIEWER_ID = /^reviewer/iu;

/**
 * Is this node a reviewer?
 *
 * The chain worker → reviewer-1 → judge is the customer's: the reviewer reads the
 * diff, the judge signs. A reviewer has no key, so it never accepts; the work is
 * accepted by the node the reviewer answers to. The role is compared normalized
 * (trimmed, lower-cased); the id prefix reviewer* is the second signal, because
 * the structure already names these nodes reviewer-1, reviewer-2, …
 *
 * @param node - graph node object.
 * @returns true when the node is an intermediate reviewer.
 */
function isReviewer(node) {
  if (!node || typeof node !== 'object') return false;
  const role = String(node.role === undefined || node.role === null ? '' : node.role).trim().toLowerCase();
  if (REVIEWER_ROLES.has(role)) return true;
  const id = String(node.id === undefined || node.id === null ? '' : node.id).trim();
  return REVIEWER_ID.test(id);
}

/** The edge that names the acceptor: a reviewer wins over an owner. */
function acceptEdge(edges) {
  return edges.find((edge) => edge.kind === 'review') || edges.find((edge) => edge.kind === 'report') || null;
}

/** Слова роли приёмщика: класс judge из реестра плюс свободные написания. */
const ACCEPTOR_ROLES = new Set(['приёмщик', 'приемщик', 'судья', 'judge', 'acceptor']);

/**
 * Is this node an acceptor of work (the signer)?
 *
 * Class `judge` from the registry is the first answer; the role words stay as the
 * fallback for old graphs whose role is free text. A reviewer is never an
 * acceptor: the reviewer checks, the judge signs.
 */
function isAcceptorNode(node) {
  if (!node || typeof node !== 'object') return false;
  const found = nodeClassOf(node);
  if (found.ok) return found.classId === 'judge';
  const role = String(node.role === undefined || node.role === null ? '' : node.role).trim().toLowerCase();
  if (ACCEPTOR_ROLES.has(role) || role.includes('приёмщик') || role.includes('приемщик')) return true;
  /* Адрес тоже сигнал: старые графы зовут узел judge без роли (как reviewer-1). */
  const id = String(node.id === undefined || node.id === null ? '' : node.id).trim().toLowerCase();
  return ACCEPTOR_ROLES.has(id) || /^judge/iu.test(id);
}

/**
 * Классовые исключения приёмки (0467): один источник для валидатора структуры
 * и вывода приёмщика (`expectedAcceptor`). Узел такого класса работу на
 * приёмку не отдаёт — правило «ровно один приёмщик» к нему неприменимо.
 *
 * `link` — обязанность класса вместо приёмщика: adviser обязан иметь связь с
 * координатором (peer/delegate), timekeeper и janitor — связь «кому пишет»
 * (report). `exchange` — не класс реестра, а роль узла обмена; назван здесь,
 * чтобы у исключений было одно место. Сами классы остаются в lib/node-classes.js.
 */
export const ACCEPTOR_EXEMPT = Object.freeze({
  coordinator: Object.freeze({ classId: 'coordinator', title: 'координатор', link: null }),
  exchange: Object.freeze({ classId: 'exchange', title: 'узел обмена', link: null }),
  timekeeper: Object.freeze({ classId: 'timekeeper', title: 'таймкипер', link: 'report' }),
  /* 0665: уборщик сессий — служебный узел без модели; приёмщика не требует, пишет report. */
  janitor: Object.freeze({ classId: 'janitor', title: 'уборщик сессий', link: 'report' }),
  adviser: Object.freeze({ classId: 'adviser', title: 'советник', link: 'coordinator' }),
});

/** Координатор узнаётся по роли/адресу так же широко, как в lib/graph.js. */
function coordinatorRole(role) {
  const value = normalizeRole(role);
  return value === 'coordinator' || value === 'координатор' || value.includes('координатор');
}

/** Узел обмена: роль называет обмен, а класса обмена в реестре нет. */
function exchangeRole(role) {
  const value = normalizeRole(role);
  return value.includes('обмен') || value.includes('exchange');
}

/**
 * Исключение класса для узла: { exempt, classId, title, link }.
 *
 * Читают оба правила — `validateStructure` (какие находки применимы) и
 * `expectedAcceptor` (кому приёмщик не требуется). Своих списков у них нет.
 * Координатор и обмен узнаются по роли (и по legacy-id), таймкипер и
 * советник — по классу из `nodeClassOf`.
 */
export function acceptorExemption(node) {
  const entry = node && typeof node === 'object' && !Array.isArray(node) ? node : {};
  const role = normalizeRole(entry.role);
  const id = normalizeRole(entry.id);
  let classId = coordinatorRole(role) || id === 'coordinator' || id === 'координатор' ? 'coordinator' : '';
  if (!classId && exchangeRole(role)) classId = 'exchange';
  if (!classId) {
    const found = nodeClassOf(entry);
    if (found.ok && Object.hasOwn(ACCEPTOR_EXEMPT, found.classId)) classId = found.classId;
  }
  if (!classId) return { exempt: false, classId: null, title: '', link: null };
  return { exempt: true, ...ACCEPTOR_EXEMPT[classId] };
}

/**
 * Класс, названный именем узла: `designer`, `worker`, `reviewer-1` → reviewer.
 * Нужен проверке «роль не соответствует классу» (0467): имя узла — второй
 * сигнал рядом с ролью, и расхождение стоит предупредить, а не угадывать.
 * Неизвестное имя — null: чужой id не превращается в класс.
 */
export function classIdByNodeName(id) {
  const base = normalizeRole(id).replace(/[-_ ]?\d+$/u, '');
  if (!base) return null;
  return Object.hasOwn(NODE_CLASSES, base) ? base : null;
}

/**
 * Expected acceptor of a node's work, from the graph alone.
 *
 * 0467: вывод маршрутный, а не «кто получает отчёт». Отчёт исполнителя приходит
 * владельцу — это маршрут; если владелец делегирует приёмку узлу-приёмщику
 * (ребро delegate на узел класса judge), приёмщик работы исполнителя — этот
 * узел. Ревьюер остаётся промежуточной проверкой, подписантом не становится:
 * цепочка ревьюеров проходится до владельца. Узлы классов-исключений
 * (координатор, обмен, таймкипер, советник) приёмщика не требуют — решает
 * реестр lib/node-classes.js, своего списка здесь нет.
 *
 * Координатор как исполнитель задания не рассматривается: его собственный
 * вывод приёмки не нужен, прежний ответ «нет проверяющего» сохранён ради
 * контракта 0161 (тест 16/16).
 *
 * @param graph - built graph with nodes and edges.
 * @param executor - node id.
 * @returns { ok, acceptor, kind, message, required?, reason? }
 */
export function expectedAcceptor(graph, executor) {
  const list = (graph && Array.isArray(graph.nodes) ? graph.nodes : [])
    .filter((node) => node && typeof node === 'object' && node.id !== undefined);
  const byId = new Map(list.map((node) => [node.id, node]));
  if (!byId.has(executor)) {
    return { ok: false, message: 'в структуре нет узла «' + executor + '»' };
  }
  /*
   * Класс-исключение: приёмщик не требуется. Координатор оставлен прежнему
   * правилу (он постановщик, а не исполнитель), остальные — по реестру.
   */
  const exemption = acceptorExemption(byId.get(executor));
  if (exemption.exempt && exemption.classId !== 'coordinator') {
    return {
      ok: true, acceptor: null, kind: null, required: false, reason: exemption.classId,
      message: 'приёмщик не требуется: ' + exemption.title + ' не отдаёт работу на приёмку',
    };
  }
  const allEdges = (graph && Array.isArray(graph.edges) ? graph.edges : [])
    .filter((edge) => edge && typeof edge === 'object');
  const edgesOf = (id) => allEdges.filter((edge) => edge.from === id);
  const edge = acceptEdge(edgesOf(executor));
  if (!edge) {
    return {
      ok: false,
      message: 'у узла «' + executor + '» нет ни проверяющего (review), ни владельца (report): приёмка не назначена структурой',
    };
  }
  /*
   * Follow the chain while it leads through reviewers. The seen set also holds the
   * executor: a misconfigured ring of reviewers must stop instead of hanging.
   */
  let acceptor = edge.to;
  const seen = new Set([executor]);
  while (byId.has(acceptor) && !seen.has(acceptor) && isReviewer(byId.get(acceptor))) {
    seen.add(acceptor);
    const next = acceptEdge(edgesOf(acceptor));
    if (!next) break; // no one to answer to: the reviewer stays the acceptor
    acceptor = next.to;
  }
  /*
   * 0467: владелец делегирует приёмку — приёмщик работы исполнителя этот узел.
   * Сам исполнитель и сам владелец целью приёмки не считаются: независимость.
   */
  if (!isAcceptorNode(byId.get(acceptor))) {
    const delegated = edgesOf(acceptor).find((item) => item.kind === 'delegate'
      && item.to !== executor && item.to !== acceptor && isAcceptorNode(byId.get(item.to)));
    if (delegated) return { ok: true, acceptor: delegated.to, kind: edge.kind };
  }
  return { ok: true, acceptor, kind: edge.kind };
}

/**
 * Validate one task contract against the graph.
 *
 * 0204: с options.enforceStructure задание, выданное агентом (`issuedBy.kind`
 * `agent`), не может разрешать путь structure/**: структуру меняет только
 * владелец, поэтому проблема называется `agent-structure-path`. Человеческое
 * задание (`issuedBy.kind` `human`) правило не трогает. По умолчанию проверка
 * выключена: исторические задания читаются прежним контрактом.
 *
 * @param graph - built graph.
 * @param meta - TASK-META of the task.
 * @param options - { enforceStructure?: boolean }.
 * @returns list of problems, empty when the contract matches the structure.
 */
export function validateContract(graph, meta, options = {}) {
  const problems = [];
  if (!meta || typeof meta !== 'object') return ['нет TASK-META: задание не объявляет исполнителя и приёмщика'];
  const input = options && typeof options === 'object' ? options : {};
  if (input.enforceStructure === true) {
    const issuedBy = meta.issuedBy && typeof meta.issuedBy === 'object' && !Array.isArray(meta.issuedBy)
      ? meta.issuedBy
      : null;
    const kind = issuedBy && typeof issuedBy.kind === 'string' ? issuedBy.kind.trim().toLowerCase() : '';
    if (kind === 'agent') {
      const allowed = Array.isArray(meta.allowedPaths) ? meta.allowedPaths : [];
      const structurePaths = allowed.filter((item) => typeof item === 'string' && crossesStructurePath(item));
      if (structurePaths.length > 0) {
        problems.push('agent-structure-path: задание агента не пишет structure/**: allowedPaths '
          + structurePaths.map((item) => '«' + item + '»').join(', ')
          + ' — структуру меняет только владелец');
      }
    }
  }
  const executor = bareName(meta.executor);
  if (!executor) return ['в TASK-META нет executor'];
  /* 0401: узел называет acceptorNode; acceptor остаётся запасным путём старых контрактов. */
  const acceptorNode = bareName(meta.acceptorNode);
  const acceptor = bareName(meta.acceptor);
  const declared = acceptorNode || acceptor;
  const expected = expectedAcceptor(graph, executor);
  if (!expected.ok) {
    problems.push(expected.message);
    return problems;
  }
  /* 0467: классу-исключению приёмщик не нужен — контракт не обязан его называть. */
  if (expected.required === false) {
    if (declared) {
      problems.push('контракт называет acceptor=' + declared + ', но ' + expected.message
        + ': уберите поле приёмщика из TASK-META или смените исполнителя');
    }
    return problems;
  }
  if (!declared) problems.push('в TASK-META нет acceptor');
  if (declared && declared !== expected.acceptor) {
    const field = acceptorNode ? 'acceptorNode' : 'acceptor';
    problems.push('контракт говорит ' + field + '=' + declared + ', структура — ' + expected.acceptor
      + ' (' + (expected.kind === 'review' ? 'проверяет работу' : 'владелец, которому возвращается результат') + ')');
  }
  return problems;
}

/** «worker → judge вида review» — как ребро читается в тексте расхождения. */
function edgeLabel(edge) {
  return edge.from + ' → ' + edge.to + ' вида ' + edge.kind;
}

/**
 * Поле TASK-META, которым контракт называет приёмщика (0401).
 *
 * Узел называет «acceptorNode» — id узла структуры; «acceptor» остаётся видом
 * (subagent:<узел>) и запасным путём старых контрактов, где нового поля нет.
 * Сравнение идёт по свёрнутому значению, а имя поля нужно тексту расхождения и
 * рецепту: контракт без acceptorNode обязан говорить и вести себя как раньше.
 *
 * @param meta - parsed TASK-META (parseTaskMeta) or any object.
 * @returns {{ field: 'acceptorNode'|'acceptor', declared: string }}
 */
function declaredAcceptorField(meta) {
  const input = meta && typeof meta === 'object' ? meta : {};
  const acceptorNode = bareName(input.acceptorNode);
  const acceptor = bareName(input.acceptor);
  return { field: acceptorNode ? 'acceptorNode' : 'acceptor', declared: acceptorNode || acceptor };
}

/**
 * Рецепт правки: поле названо так, как его читает сверка (0401).
 *
 * « в TASK-META» было не во всех прежних текстах: у расхождений «ребро от
 * другого узла» и «цели ребра нет» рецепт старого контракта — «поправьте
 * acceptor на «subagent:<узел>»» без имени таблицы. inTaskMeta оставляет
 * контракт без acceptorNode слово в слово прежним, а новый контракт получает
 * рецепт «поправьте acceptorNode в TASK-META».
 */
function fixAcceptor(field, value, upper = false, inTaskMeta = true) {
  const verb = upper ? 'Поправьте' : 'поправьте';
  const place = inTaskMeta ? ' в TASK-META' : '';
  const target = field === 'acceptorNode' ? '«' + value + '»' : '«subagent:' + value + '»';
  return verb + ' ' + field + place + ' на ' + target;
}

/**
 * Сверка приёмщика: метаданные задания против графа структуры (0381, 0401).
 *
 * Правило, и оно в коде: **граф — источник**, поле «acceptorNode» в TASK-META —
 * проверяемый кэш. Кто принимает работу, решает граф (expectedAcceptor: сначала
 * ревьюер, иначе владелец возврата, цепочка ревьюеров проходится до подписанта);
 * метаданные обязаны называть того же узла. 0401: имя узла берётся из
 * «acceptorNode» (bareName), а поле «acceptor» — вид исполнителя и запасной путь
 * контрактов без нового поля: свёрнутое значение сравнивается так же, но тексты
 * расхождений старых контрактов остаются прежними. Сверка ничего не решает и не
 * меняет прежние проверки: она возвращает результат и текст, а решают вызывающие.
 *
 * Исходы (code): agreed; graph-edge-without-meta; meta-not-acceptance-target;
 * edge-from-another-node; intermediate-reviewer; other-acceptance-edge;
 * no-acceptor; no-executor. ok истинно только у agreed: расхождение — не
 * приговор, а названная причина с рецептом.
 *
 * Тексты расхождений называют оба значения и рецепт: какое поле поправить
 * (acceptorNode, у старых контрактов — acceptor) и какое ребро добавить
 * (review или report) либо снять. Функция чистая: без сети и записи на диск,
 * входы не меняются.
 *
 * @param graph - built graph with nodes and edges.
 * @param meta - parsed TASK-META (parseTaskMeta) or any object with executor/acceptor/acceptorNode.
 * @returns { ok, code, message, executor, metaAcceptor, metaAcceptorNode, graphAcceptor, kind, edge }
 */
export function acceptorConsistency(graph, meta) {
  const input = meta && typeof meta === 'object' ? meta : {};
  const executor = bareName(input.executor);
  const metaAcceptorNode = bareName(input.acceptorNode);
  const metaAcceptor = bareName(input.acceptor);
  const { field, declared } = declaredAcceptorField(input);
  /* Новый контракт назвал узел полем acceptorNode: текст расхождения называет его же. */
  const fieldMention = field === 'acceptorNode' ? ' (acceptorNode)' : '';
  const nodes = (graph && Array.isArray(graph.nodes) ? graph.nodes : [])
    .filter((node) => node && typeof node === 'object' && node.id !== undefined);
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const allEdges = (graph && Array.isArray(graph.edges) ? graph.edges : [])
    .filter((edge) => edge && typeof edge === 'object');
  /* Ребро приёмки — только review или report: прочие виды приёмку не назначают. */
  const acceptanceEdges = allEdges.filter((edge) => edge.kind === 'review' || edge.kind === 'report');
  const edgesFromExecutor = acceptanceEdges.filter((edge) => edge.from === executor);
  const result = {
    ok: false, code: '', message: '', executor, metaAcceptor, metaAcceptorNode,
    graphAcceptor: '', kind: '', edge: null,
  };
  if (!executor) {
    return {
      ...result,
      code: 'no-executor',
      message: 'в TASK-META нет executor: сверять приёмщика не с чем'
        + (declared ? ' (метаданные называют ' + field + ' «' + declared + '»)' : '')
        + '; добавьте "executor": "subagent:<узел>" — граф называет приёмщика сам',
    };
  }
  if (!byId.has(executor)) {
    return {
      ...result,
      code: 'no-executor',
      message: 'сверка приёмщика невозможна: «' + executor + '» — не узел структуры'
        + (declared ? ', а метаданные называют ' + field + ' «' + declared + '»' : '')
        + '; граф — источник: поправьте executor в TASK-META на узел графа или добавьте узел в structure',
    };
  }
  const expected = expectedAcceptor(graph, executor);
  /*
   * 0467: у класса-исключения приёмщика нет по определению. Сверка не ищет
   * ребро: называть некого. Названное метаданными поле — расхождение.
   */
  if (expected.ok && expected.required === false) {
    return {
      ...result,
      ok: !declared,
      code: declared ? 'meta-not-acceptance-target' : 'agreed',
      message: declared
        ? 'расхождение: метаданные называют приёмщиком «' + declared + '», но ' + expected.message
          + '; уберите ' + field + ' из TASK-META'
        : 'согласовано: ' + expected.message,
    };
  }
  if (!expected.ok) {
    if (!declared) {
      return {
        ...result,
        code: 'no-acceptor',
        message: 'ни граф, ни метаданные приёмщика не называют: у узла «' + executor + '» нет ребра review/report, '
          + 'в TASK-META поле acceptor пусто — добавьте ребро ' + executor + ' → <приёмщик> вида review (или report) '
          + 'и поле "acceptor": "subagent:<приёмщик>"',
      };
    }
    const towardsMeta = acceptanceEdges.filter((edge) => edge.to === declared);
    const foreign = towardsMeta.find((edge) => edge.from !== executor) || null;
    if (foreign) {
      return {
        ...result,
        code: 'edge-from-another-node',
        message: 'расхождение: метаданные называют приёмщиком «' + declared + '»' + fieldMention
          + ', но ребро приёмки к «' + declared
          + '» ведёт от «' + foreign.from + '», а не от исполнителя «' + executor + '»; у «' + executor
          + '» ребра приёмки (review/report) нет вовсе. Граф — источник, поле ' + field + ' в TASK-META — проверяемый кэш: '
          + 'поправьте ' + field + (field === 'acceptorNode' ? ' в TASK-META' : '')
          + ' на узел, к которому ведёт ребро, или добавьте ребро ' + executor + ' → ' + declared
          + ' вида review (или report)',
      };
    }
    return {
      ...result,
      code: 'meta-not-acceptance-target',
      message: 'расхождение: метаданные называют приёмщиком «' + declared + '»' + fieldMention
        + ', но у узла «' + executor
        + '» нет ребра приёмки (review/report) — граф приёмщика не называет. Граф — источник, поле ' + field + ' в TASK-META — '
        + 'проверяемый кэш: добавьте ребро ' + executor + ' → ' + declared + ' вида review (или report), '
        + 'либо уберите ' + field + ' из TASK-META',
    };
  }
  const edge = edgesFromExecutor.find((item) => item.kind === expected.kind) || edgesFromExecutor[0] || null;
  const graphAcceptor = expected.acceptor;
  const edgePart = edge ? ' (ребро ' + edgeLabel(edge) + ')' : '';
  if (!declared) {
    return {
      ...result,
      ok: false,
      code: 'graph-edge-without-meta',
      graphAcceptor,
      kind: expected.kind,
      edge,
      message: 'расхождение: граф назначает приёмщика «' + graphAcceptor + '»' + edgePart
        + ', а в TASK-META поле acceptor приёмщика не называет. Граф — источник, поле в метаданных — проверяемый кэш: '
        + 'добавьте "acceptor": "subagent:' + graphAcceptor + '" в TASK-META; если приёмщик не нужен — снимите ребро '
        + edge.from + ' → ' + edge.to,
    };
  }
  if (declared === graphAcceptor) {
    return {
      ...result,
      ok: true,
      code: 'agreed',
      graphAcceptor,
      kind: expected.kind,
      edge,
      message: 'согласовано: граф и метаданные называют приёмщика «' + graphAcceptor + '»' + edgePart,
    };
  }
  const towardsMeta = acceptanceEdges.filter((item) => item.to === declared);
  const ownEdge = towardsMeta.find((item) => item.from === executor) || null;
  if (ownEdge) {
    if (isReviewer(byId.get(declared))) {
      const next = acceptanceEdges.find((item) => item.from === declared) || null;
      return {
        ...result,
        code: 'intermediate-reviewer',
        graphAcceptor,
        kind: expected.kind,
        edge,
        message: 'расхождение: метаданные называют приёмщиком «' + declared + '»' + fieldMention
          + ', но это промежуточный ревьюер: '
          + 'приёмку подписывает «' + graphAcceptor + '»' + (next ? ' (ребро ' + edgeLabel(next) + ')' : '')
          + '; ' + fixAcceptor(field, graphAcceptor),
      };
    }
    return {
      ...result,
      code: 'other-acceptance-edge',
      graphAcceptor,
      kind: expected.kind,
      edge,
      message: 'расхождение: у узла «' + executor + '» есть ребро приёмки к «' + declared + '» вида ' + ownEdge.kind
        + ', но приёмку назначает review-ребро к «' + graphAcceptor + '»' + edgePart + ': review главнее report. '
        + fixAcceptor(field, graphAcceptor, true) + ' или смените вид ребра ' + executor + ' → '
        + declared + ' на review, если принимать должен «' + declared + '»',
    };
  }
  const foreign = towardsMeta.find((item) => item.from !== executor) || null;
  if (foreign) {
    return {
      ...result,
      code: 'edge-from-another-node',
      graphAcceptor,
      kind: expected.kind,
      edge,
      message: 'расхождение: метаданные называют приёмщиком «' + declared + '»' + fieldMention
        + ', но ребро приёмки к «' + declared
        + '» ведёт от «' + foreign.from + '», а не от исполнителя «' + executor + '»; у «' + executor
        + '» приёмщик — «' + graphAcceptor + '»' + edgePart + '. Граф — источник, поле ' + field + ' в TASK-META — '
        + 'проверяемый кэш: ' + fixAcceptor(field, graphAcceptor, false, field === 'acceptorNode') + '; если принимать должен «' + declared
        + '», добавьте ребро ' + executor + ' → ' + declared + ' вида review (или report)',
    };
  }
  return {
    ...result,
    code: 'meta-not-acceptance-target',
    graphAcceptor,
    kind: expected.kind,
    edge,
    message: 'расхождение: метаданные называют приёмщиком «' + declared + '»' + fieldMention
      + ', но среди целей рёбер приёмки '
      + '(review/report) узла «' + executor + '» его нет; граф называет приёмщика «' + graphAcceptor + '»' + edgePart
      + '. Граф — источник, поле ' + field + ' в TASK-META — проверяемый кэш: ' + fixAcceptor(field, graphAcceptor, false, field === 'acceptorNode')
      + '; если принимать должен «' + declared + '», добавьте ребро ' + executor + ' → ' + declared
      + ' вида review (или report)',
  };
}

/**
 * Validate a task file on disk; a missing node or unreadable file is a problem.
 * @param graph - built graph.
 * @param file - absolute path to task.md.
 */
export function validateTaskFile(graph, file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return ['не удалось прочитать ' + file];
  }
  return validateContract(graph, parseTaskMeta(text));
}

/** All task contracts of a repository: one task.md per task directory. */
export function contractFiles(root) {
  return taskFiles(root);
}

/** All task directories of a repository that carry a task.md. */
export function taskFiles(root) {
  const dir = path.join(root, 'docs', 'tasks');
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => path.join(dir, entry.name, 'task.md'))
    .filter((file) => fs.existsSync(file));
}
