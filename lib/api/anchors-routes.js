/**
 * Проектные якоря: чтение для раздела «Якоря» (задание 0413).
 *
 * Обработчик перенесён из lib/api.js дословно: тот же порядок проверок, те же
 * коды 400/404, те же поля ответа. api.js остаётся проводкой и передаёт в deps
 * только то, что принадлежит ему самому: selectRoot, sendJson, readGraph.
 * Хранилище якорей, значок, срок и журнал — чистые модули lib/anchors.js и
 * lib/anchors-editor.js, они импортируются здесь напрямую.
 *
 * context: { runtime, url, res, deps: { selectRoot, sendJson, readGraph } }.
 */
import fs from 'node:fs';

import { anchorsApprovalState, readAnchorsDoc } from '../anchors-editor.js';
import {
  anchorFreshness, anchorsBadge, recordAnchorTransitions, resolveAnchorsRevision, validateAnchorsDoc,
} from '../anchors.js';
import { GRAPH_VERSION } from '../graph.js';

export function handleAnchorsGet(context) {
  const { runtime, url, res, deps } = context;
  const { selectRoot, sendJson, readGraph } = deps;

  const selection = selectRoot(runtime, url.searchParams.get('root'));
  if (!selection.root) {
    sendJson(res, 400, {
      ok: false,
      code: 'no-root',
      error: selection.error,
      fix: 'Добавьте абсолютный путь проекта в roots (cordis.patch.yml) и перезагрузите плагин.',
      /* 0307: поле revision присутствует в ответе всегда. */
      revision: { status: 'none', pending: false },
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
  const read = readAnchorsDoc(selection.root);
  const approval = anchorsApprovalState(selection.root);
  /*
   * 0303: значок состояния якорей. Прежние поля ответа не меняются —
   * badge и policy только добавляются. Находки про отсутствие файла
   * (anchors-missing) — пустое состояние, а не «документу нельзя
   * доверять»: пустой документ — норма. Граф берётся тот же, что у
   * панели, чтобы применимость считал уже собранный граф.
   */
  const graphPayload = readGraph(runtime, selection.root);
  const graph = graphPayload && graphPayload.graph
    ? graphPayload.graph
    : { version: GRAPH_VERSION, models: {}, nodes: [], folders: [], edges: [] };
  /*
   * Находки чтения — кроме отсутствия файла (пустой документ — норма).
   *
   * Редактор (anchors-editor) живёт на ветке v2, поэтому его единственная
   * ложная для v3 находка — «version N не манифест 0.3» — выбрасывается,
   * а ВСЕ прочие находки (битый JSON, нечитаемый файл, неизвестный
   * appliesToKinds, пустые поля) остаются: подмена проверки недопустима.
   *
   * Документ проверяется v3-осведомлённым validateAnchorsDoc из
   * lib/anchors.js всегда, когда файл существует, — включая литерал
   * null: «файл есть, но doc === null» обязан дать docErrors и красный
   * значок, а не ok. Файла нет — проверять нечего (пустое состояние).
   */
  const docErrors = [];
  const pushDocError = (message) => {
    const value = String(message === undefined || message === null ? '' : message).trim();
    if (value && !docErrors.includes(value)) docErrors.push(value);
  };
  const isV2OnlyVersionFinding = (finding) => Boolean(finding)
    && finding.code === 'anchors-invalid'
    && /^version\s+«[^»]*»\s+не манифест 0\.3/u.test(String(finding.message || ''));
  for (const finding of Array.isArray(read.findings) ? read.findings : []) {
    if (!finding || finding.code === 'anchors-missing') continue;
    if (isV2OnlyVersionFinding(finding)) continue;
    pushDocError(finding.message);
  }
  if (read.exists === true) {
    const checkedDoc = validateAnchorsDoc(read.doc);
    if (!checkedDoc.ok) {
      for (const message of checkedDoc.errors) pushDocError(message);
    }
  }
  /*
   * 0306: движок срока вызывается на чтение. maxAgeDays берётся из того же
   * собранного графа (anchorsPolicy), а его уже проверил значок: сначала
   * считается значок, потому что его maxAgeDays и есть политика графа.
   */
  const now = new Date();
  /*
   * 0307: ожидание повторной подписи решается на чтение — по уже прочитанным
   * подписи (anchorsApprovalState) и тексту (readAnchorsDoc). Подписанный
   * новый текст закрывает ожидание и пишет аудит; без подписи якоря не
   * действуют, поэтому freshness считается ПОСЛЕ ревизии и сам решает срок.
   * Сбой журнала не отменяет подпись и не ломает чтение: revision — данные
   * ответа, а не условие 200.
   */
  let revision;
  try {
    revision = resolveAnchorsRevision(selection.root, {
      approvalOk: approval.ok === true,
      approvalHash: approval.approvedHash || '',
      currentHash: read.hash || '',
      approvalAt: approval.at || '',
      now,
    });
  } catch (error) {
    revision = {
      status: 'none',
      pending: false,
      error: 'ревизия якорей не проверена: '
        + (error && error.message ? error.message : 'ошибка'),
    };
  }
  const badgeBase = anchorsBadge({
    graph,
    anchorsDoc: read.doc,
    docErrors,
    approved: approval.ok === true,
  });
  const freshness = anchorFreshness({
    anchorsDoc: read.doc,
    approvedAt: approval.at,
    approvalOk: approval.ok === true,
    maxAgeDays: badgeBase.maxAgeDays,
    now,
  });
  /*
   * Аудит переходов — только просрочки; дедуп по approvalHash делает чтение
   * идемпотентным. Сбой журнала не ломает чтение: audit.ok:false и причина,
   * ответ по-прежнему 200 — журнал не подпись и не гейт.
   */
  let audit;
  try {
    audit = recordAnchorTransitions({
      root: selection.root,
      freshness,
      approvalHash: read.hash || approval.approvedHash || '',
      now,
    });
  } catch (error) {
    audit = {
      ok: false,
      file: 'docs/anchors.audit.jsonl',
      written: [],
      error: 'журнал переходов не записан: ' + (error && error.message ? error.message : String(error)),
    };
  }
  const freshnessView = { ...freshness, audit };
  /*
   * Значок получает freshness: просроченный якорь становится причиной
   * внимания (code overdue), строка — действующим статусом. counts не
   * меняется: просрочка не новая категория назначения (0303/0304 целы).
   */
  const badge = anchorsBadge({
    graph,
    anchorsDoc: read.doc,
    docErrors,
    approved: approval.ok === true,
    freshness: freshnessView,
  });
  sendJson(res, 200, {
    ok: true,
    plugin: runtime.plugin,
    root: selection.root,
    path: read.path,
    rel: read.rel,
    exists: read.exists,
    hash: read.hash,
    doc: read.doc,
    findings: read.findings,
    approval,
    badge,
    policy: { maxAgeDays: badge.maxAgeDays },
    /* 0307: состояние ревизии присутствует в ответе всегда (нет — none). */
    revision,
    freshness: freshnessView,
  });
  return;
}
