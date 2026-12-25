/**
 * Текущий выпуск: принятые 0771–0786 (в том числе 0782 hardening и 0786
 * host-wiring), additive-контракт structure-integration текущего выпуска и
 * 1.0.139 (0770/0783), а также факты публикации 1.0.139. Тест берёт версию
 * из имени файла и манифеста, требует, чтобы раздел был первым и выше
 * 1.0.139, проверяет смысл и числа пунктов notes, контракт, публикацию
 * 1.0.139, маркеры пар, «Что не проверено», «Известные базовые падения»,
 * тарбол, исторический долг и README/INSTALL. Claim «проверка проведена» для
 * текущей пары и утверждение, что панель Structure проверена, запрещены.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const NAME = /(?:^|\/)release-(\d+)-(\d+)-(\d+)/u.exec(import.meta.filename);
const VERSION = NAME ? NAME.slice(1, 4).join('.') : '';
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'contracts', 'structure-integration', 'manifest.json'), 'utf8'));
const notes = fs.readFileSync(path.join(ROOT, 'docs', 'RELEASES.md'), 'utf8');
const headings = [...notes.matchAll(/^##\s+(\d+\.\d+\.\d+)\s*$/gmu)]
  .map((match) => ({ version: match[1], at: match.index }));
const AT = headings.findIndex((row) => row.version === VERSION);
const section = AT < 0 ? '' : notes.slice(headings[AT].at, headings[AT + 1] ? headings[AT + 1].at : notes.length);
const PREVIOUS = AT < 0 || !headings[AT + 1] ? '' : headings[AT + 1].version;
const lines = section.split(/\r?\n/u);
const flat = section.replace(/\s+/gu, ' ');

/** Пункт списка: строка и её продолжения с отступом. */
function itemAt(at) {
  let item = lines[at];
  for (let index = at + 1; index < lines.length && /^\s+\S/u.test(lines[index]); index += 1) {
    item += '\n' + lines[index];
  }
  return item;
}

/** Текст без версий, дат и номеров заданий: остаться должны только слова. */
function withoutFacts(text) {
  return text.replace(/\d+\.\d+\.\d+/gu, '').replace(/\d{2}\.\d{2}\.\d{4}/gu, '').replace(/--\d+/gu, '');
}

/** Пробелы внутри пункта сведены к одному: фразы не зависят от переносов. */
function flatItem(item) {
  return item.replace(/\s+/gu, ' ');
}

/** Индекс строки-пункта, начинающейся с «- » и содержащей фразу. */
function itemIndexOf(needle) {
  const at = lines.findIndex((row) => /^-\s+/u.test(row) && row.includes(needle));
  assert.ok(at >= 0, 'нет пункта «' + needle + '»');
  return at;
}

/** Текст пункта по фразе-маркеру, пробелы сведены к одному. */
function itemOf(needle) {
  return flatItem(itemAt(itemIndexOf(needle)));
}

/** Экранирование версии для RegExp. */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

let passed = 0;
const failures = [];
function test(name, body) {
  try { body(); passed += 1; } catch (error) { failures.push({ name, error }); }
}

test('выпуск: версия из имени файла = манифест, раздел первый и выше 1.0.139', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.equal(pkg.engines && pkg.engines.dsh, '>=0.2.2-rc.5 <0.4.0', 'engines.dsh изменён');
  assert.equal(pkg.engines && pkg.engines.node, '>=20', 'engines.node изменён');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, '1.0.139', 'предыдущий раздел не 1.0.139: ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: вводный абзац — 0771–0786, 1.0.139, контракт текущего выпуска, включает всё из 1.0.139', () => {
  const firstItem = lines.findIndex((row) => /^-\s+\*\*/u.test(row));
  assert.ok(firstItem > 0, 'в разделе нет пунктов списка');
  const intro = flatItem(lines.slice(0, firstItem).join('\n'));
  for (const phrase of ['Выпуск ' + VERSION, '0771–0786', '0782', '0786',
    'structure-integration ' + VERSION, '12 схем, 12 примеров, 23 mustPass',
    'всё из 1.0.139', 'факты публикации 1.0.139', 'Включает всё из 1.0.139']) {
    assert.ok(intro.includes(phrase), 'во вводном абзаце нет: ' + phrase);
  }
});

test('выпуск: 0771/0776/0781 — контракт, 12/12/23/93, compat 1.0.0, эрратум README, shared e4c8d872', () => {
  const item = itemOf('0771/0776/0781 — контракт structure-integration ' + VERSION);
  for (const phrase of ['0771/0776/0781 — контракт structure-integration ' + VERSION,
    '`node-ref`', 'node-scoped consent/targets', '`provider`',
    'схему `node-inventory`', '`nodeId` от `departmentId`', 'эрратум README',
    '12 схем, 12 примеров', '23 mustPass, 93 mustFail',
    'compat с архивом 1.0.0 сохранён', 'архив не менялся',
    'shared `e4c8d872…`']) {
    assert.ok(item.includes(phrase), 'в пункте 0771/0776/0781 нет: ' + phrase);
  }
});

test('выпуск: 0772 — read-only inventory, хэши, provider tri-state, class mapping и analyst', () => {
  const item = itemOf('0772 — read-only inventory узлов и класс `analyst`');
  for (const phrase of ['0772 — read-only inventory узлов и класс `analyst`.',
    '`promptSha256`', '`configSha256`', '`templateSha256`', '`artifactSha256`',
    'отдельный `baselineSha256`', 'provider tri-state без fallback',
    'class mapping через реестр классов', 'только с `analyze`',
    '`nodeRef` не содержит consentId/runId/prompt', '28/28']) {
    assert.ok(item.includes(phrase), 'в пункте 0772 нет: ' + phrase);
  }
});

test('выпуск: 0773 — consent/targets, TTL, actorContext, node-флаги, лимиты и audit', () => {
  const item = itemOf('0773 — consent/targets/actorContext и лимиты');
  for (const phrase of ['0773 — consent/targets/actorContext и лимиты.',
    'consent с targets (workspace/department/node)', 'TTL по умолчанию 24 часа',
    'без продления', 'отзыв и истечение на каждом вызове',
    '`actorContext` только от host', '`nodeMetadata`', '`nodePrompts`', '`nodeRuns`',
    'rate-limited/retry-after', 'sanitized audit', '24/24']) {
    assert.ok(item.includes(phrase), 'в пункте 0773 нет: ' + phrase);
  }
});

test('выпуск: 0774 — proposal, approval, apply и audit, идемпотентность и TOCTOU', () => {
  const item = itemOf('0774 — node change proposal');
  for (const phrase of ['0774 — node change proposal → owner approval → apply/audit.',
    'Неизменяемое proposal', 'exact plan', 'before/after hashes',
    'approval владельца', 'TTL', 'proposal/consent/baseline',
    'повторная проверка перед единственным commit', 'идемпотентность',
    'TOCTOU', 'rollback']) {
    assert.ok(item.includes(phrase), 'в пункте 0774 нет: ' + phrase);
  }
});

test('выпуск: 0775 — UI фазы 2, состояния, 8 PNG, inventory в /api/graph', () => {
  const item = itemOf('0775 — UI фазы 2');
  for (const phrase of ['0775 — UI фазы 2: инвентарь и статус оценки.',
    'Read-only слот', 'loading/empty/error/ok', 'consent-ошибки',
    'безопасная проекция', '8 PNG', 'полем `inventory`',
    '`/api/graph`', 'отдельного публичного API нет']) {
    assert.ok(item.includes(phrase), 'в пункте 0775 нет: ' + phrase);
  }
});

test('выпуск: 0777 — generic install standard, планы, baseline, folder/uid и atomic commit', () => {
  const item = itemOf('0777 — generic install standard');
  for (const phrase of ['0777 — generic install standard и library/installed-record.',
    'install/update/remove/rollback', 'install-card/install-note', 'installNoteId',
    'отдельный `baseline.sha256`', 'overrides и provenance', 'folder/uid',
    'library/manual', 'exchange/package', 'consent/owner approval/actor separation',
    'host-лимиты', 'atomic commit', '16 passed']) {
    assert.ok(item.includes(phrase), 'в пункте 0777 нет: ' + phrase);
  }
});

test('выпуск: 0778 — guards, notice dedupe, consent-flow, automation allowlist и audit', () => {
  const item = itemOf('0778 — consent/notice/automation и guards');
  for (const phrase of ['0778 — consent/notice/automation и guards.',
    '`curator`/`writeSkills`', 'protected paths', 'install-note:<id>', 'dedupe',
    'consent-flow owner grant/revoke', 'TTL', 'retry события',
    'automation allowlist', 'send-single-notice', 'read-only-analysis',
    'запрет auto-start/approve/apply', 'sanitized audit', '20/20']) {
    assert.ok(item.includes(phrase), 'в пункте 0778 нет: ' + phrase);
  }
});

test('выпуск: 0779 — generic minimal UI, 14 PNG light/dark и safe DTO', () => {
  const item = itemOf('0779 — generic minimal UI установки');
  for (const phrase of ['0779 — generic minimal UI установки.',
    'install/status/restart', 'needs-peer/consent/notice', 'host-mediated',
    'подтверждение владельческих действий', 'safe DTO', '14 PNG light/dark',
    'loading, empty', 'error-consent', 'ok, pending, restart, plan', '10/10']) {
    assert.ok(item.includes(phrase), 'в пункте 0779 нет: ' + phrase);
  }
});

test('выпуск: 0780 — release gate, mapping 0770/1.0.139 и 0780/' + VERSION + ', W7 внешняя', () => {
  const item = itemOf('0780 — release/acceptance gate');
  for (const phrase of ['0780 — release/acceptance gate, owner approval и rollback.',
    'per-release/standing', 'verify/mustpass/mustfail', 'compat 1.0.0',
    'owner approval', 'TTL/revoke', 'publish/rollback',
    'повторной проверкой consent/installed record', '0770→1.0.139/contract 1.0.0',
    '0780→' + VERSION + '/contract ' + VERSION, 'алиасы запрещены',
    'W7-runner — внешняя зависимость Workflow, в Structure не реализуется',
    '20/20']) {
    assert.ok(item.includes(phrase), 'в пункте 0780 нет: ' + phrase);
  }
});

test('выпуск: 0786 — host-wiring сервисов, host target/restart и default deny', () => {
  const item = itemOf('0786 — host-wiring сервисов ' + VERSION);
  for (const phrase of ['0786 — host-wiring сервисов ' + VERSION + '.',
    '`nodeInstallService`', '`consentFlow`', '`noticeFlow`', '`nodeChangeService`',
    '`releaseGate`', 'host-источниками', '`getNodeInstallPanelTarget`',
    '`getNodeInstallRestartRequired`', 'default deny', 'не является authority', '7/7']) {
    assert.ok(item.includes(phrase), 'в пункте 0786 нет: ' + phrase);
  }
});

test('выпуск: 0782 — hardening follow-up, runtime traversal и schema-долг FU-0777-3-schema', () => {
  const item = itemOf('0782 — hardening follow-up');
  for (const phrase of ['0782 — hardening follow-up 0773/0774/0777/0778/0779/0780.',
    'Bucket sweep', 'whitelist кодов audit', 'null-guard replay approve',
    'повторная сверка consent/current state', 'executor ≠ approver',
    'runtime-запрет traversal в folder', 'redaction-ассерты',
    'retry события consent', 'try/catch install-моста',
    'батч снимка панели (N+1)', 'consent-sha', 'actor separation в release-gate',
    'FU-0777-3-schema', 'не менялся', 'shared `e4c8d872…`',
    'архив 1.0.0 не трогались']) {
    assert.ok(item.includes(phrase), 'в пункте 0782 нет: ' + phrase);
  }
});

test('выпуск: контракт текущего выпуска — версия, 12/12/23/93 и shared e4c8d872', () => {
  assert.equal(manifest.version, VERSION, 'манифест контракта не совпал с выпуском');
  assert.equal(manifest.apiVersion, 'v1');
  assert.equal(manifest.structureContract, 1);
  assert.equal(manifest.schemas.length, 12, 'должно быть 12 схем');
  assert.equal(manifest.examples.length, 12, 'должно быть 12 примеров');
  assert.equal(manifest.fixtures.mustPass.length, 23, 'должно быть 23 mustPass');
  assert.equal(manifest.fixtures.mustFail.length, 93, 'должно быть 93 mustFail');
  assert.ok(String(manifest.sha256).startsWith('e4c8d872'),
    'manifest.sha256 не shared e4c8d872: ' + manifest.sha256);
});

test('выпуск: публикация 1.0.139 — tag, id, published, ассет, HTTP 200, sha256, release-verify, staging', () => {
  const item = itemOf('Публикация 1.0.139');
  for (const phrase of ['Публикация 1.0.139', 'tag `v1.0.139` на `5e4b83c`',
    'GitHub id 496861626', 'published 2026-12-25T02:52:24Z',
    '`dsh-project-graph-1.0.139.tgz` 1019565', 'HTTP 200',
    'sha256 `0fa861054460a2fe7bcee1132421877a0d2bf9862113fde3c1d197c3023af9bc`',
    'release-verify 6/6', 'release-doctor --check — 1.0.139, запрещено 0',
    'staging `5e4b83c`']) {
    assert.ok(item.includes(phrase), 'в пункте публикации 1.0.139 нет: ' + phrase);
  }
  assert.equal(/pair-smoke/iu.test(item), false, 'в публикации 1.0.139 есть pair-smoke');
  assert.equal(/проверка\s+проведена/iu.test(item), false,
    'в публикации 1.0.139 есть claim проверки пары');
});

test('выпуск: маркеры пар — 1.0.138 проверена, 1.0.139 и текущая ожидаются, исторические без чисел', () => {
  const claim = (version) => new RegExp('Пара\\s+' + escapeRegExp(version)
    + '\\s*\\+\\s*2\\.8\\.\\d+\\s*[—–-]\\s*проверка\\s+проведена', 'u');
  const waiting = (version) => new RegExp('Пара\\s+' + escapeRegExp(version)
    + '\\s*\\+\\s*2\\.8\\.\\d+\\s*[—–-]\\s*проверка\\s+ожидается', 'u');
  assert.equal(claim(VERSION).test(section), false,
    'в разделе есть claim «проверка проведена» для пары ' + VERSION);
  const anyClaim = new RegExp('Пара\\s+' + escapeRegExp(VERSION)
    + '\\s*\\+\\s*2\\.8\\.\\d+[^\\n]*проверен', 'u');
  assert.equal(anyClaim.test(section), false,
    'в разделе есть утверждение «проверена» для пары ' + VERSION);
  assert.equal(claim('1.0.139').test(section), false,
    'в разделе есть claim «проверка проведена» для пары 1.0.139');
  assert.equal(claim('1.0.138').test(section), true,
    'в разделе нет claim «проверка проведена» для пары 1.0.138');
  assert.equal(waiting('1.0.138').test(section), false,
    'для 1.0.138 остался маркер ожидания');
  assert.equal(waiting('1.0.139').test(section), true,
    'нет ожидания пары 1.0.139');
  assert.equal(waiting(VERSION).test(section), true,
    'нет ожидания пары ' + VERSION);

  const previousLine = lines.find((row) => row.includes('Пара 1.0.139 + 2.8.27 — проверка ожидается'));
  assert.ok(previousLine, 'нет строки ожидания пары 1.0.139');
  const previousItem = flatItem(itemAt(lines.indexOf(previousLine)));
  assert.match(previousItem, /25\.12\.2026/u, 'в ожидании 1.0.139 нет даты 25.12.2026');
  assert.equal(/\d/u.test(withoutFacts(previousItem)), false,
    'в ожидании 1.0.139 есть лишние числа: ' + previousItem);

  const waitingLine = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.27 — проверка ожидается'));
  assert.ok(waitingLine, 'нет строки ожидания пары ' + VERSION);
  const waitingItem = flatItem(itemAt(lines.indexOf(waitingLine)));
  assert.match(waitingItem, /25\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты 25.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false,
    'в ожидании пары ' + VERSION + ' есть лишние числа: ' + waitingItem);

  const skipped218 = lines.find((row) => row.includes('Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается'));
  assert.ok(skipped218, 'нет строки «Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается»');
  const skipped218Item = flatItem(itemAt(lines.indexOf(skipped218)));
  assert.match(skipped218Item, /18\.12\.2026/u, 'в маркере 2.8.18 нет даты 18.12.2026');
  assert.equal(skipped218Item.includes('проверка ожидается'), false,
    '«не ожидается» засчитано как ожидание: ' + skipped218Item);

  const skipped223 = lines.find((row) => row.includes('Пара 1.0.134 + 2.8.23 — отдельной проверки не ожидается'));
  assert.ok(skipped223, 'нет строки «Пара 1.0.134 + 2.8.23 — отдельной проверки не ожидается»');
  const skipped223Item = flatItem(itemAt(lines.indexOf(skipped223)));
  assert.match(skipped223Item, /18\.12\.2026/u, 'в маркере 2.8.23 нет даты 18.12.2026');
  assert.equal(skipped223Item.includes('проверка ожидается'), false,
    '«не ожидается» засчитано как ожидание: ' + skipped223Item);

  const skip136 = lines.find((row) => row.includes('Пара 1.0.136 + 2.8.26 — не проверялась, заменена 1.0.137'));
  assert.ok(skip136, 'нет строки «Пара 1.0.136 + 2.8.26 — не проверялась, заменена 1.0.137»');
  const skip136Item = flatItem(itemAt(lines.indexOf(skip136)));
  assert.match(skip136Item, /22\.12\.2026/u, 'в маркере 1.0.136 нет даты 22.12.2026');
  assert.equal(skip136Item.includes('проверка проведена'), false,
    '1.0.136 названа проверенной: ' + skip136Item);
  assert.equal(skip136Item.includes('проверка ожидается'), false,
    'у 1.0.136 остался маркер ожидания: ' + skip136Item);

  const claim138Line = lines.find((row) => row.includes('Пара 1.0.138 + 2.8.26 — проверка проведена'));
  assert.ok(claim138Line, 'нет строки «Пара 1.0.138 + 2.8.26 — проверка проведена»');
  const claim138Item = flatItem(itemAt(lines.indexOf(claim138Line)));
  assert.ok(claim138Item.includes('разделе 1.0.138'), 'у пары 1.0.138 нет ссылки на раздел 1.0.138');

  const markers = [skipped218Item, skipped223Item, skip136Item, previousItem,
    waitingItem, claim138Item];
  assert.equal(new Set(markers).size, markers.length, 'маркеры пар должны быть отдельными пунктами');
});

test('выпуск: панель Structure не названа проверенной', () => {
  const noDots = flat.replace(/\./gu, ' ');
  assert.equal(/Structure[\s\S]{0,120}проверен/iu.test(noDots), false,
    'в notes есть утверждение, что панель Structure проверена');
  assert.equal(/Панель\s+Structure\s*:/u.test(section), false,
    'в notes есть снятые с живого данные панели Structure');
});

test('выпуск: «Что не проверено» — живой DSH/Web/Playwright, установка/рестарт, пары, W7 и миграции', () => {
  const item = itemOf('Что не проверено');
  for (const phrase of ['Что не проверено',
    'Живой DSH/Web и Playwright после host-wiring 0786',
    'установка и рестарт хоста под ' + VERSION,
    'живые пары 1.0.139 + 2.8.27 и ' + VERSION + ' + 2.8.27',
    'W7-runner (внешняя зависимость Workflow)',
    'реальные миграции FineTuning',
    'наблюдение панели Structure в `running`-сессии',
    '0764/0767 на Windows-хосте (DSH 0.3.0-rc.4) и на DSH 0.3.0-rc.3',
    'P2 (lifecycle/архивация/очистка/подавление relay и no-provider-model ходов) — не сделано']) {
    assert.ok(item.includes(phrase), 'в «Что не проверено» нет: ' + phrase);
  }
});

test('выпуск: «Известные базовые падения» — 4/5, 70/140, release-notes-accuracy и task-accept', () => {
  const item = itemOf('Известные базовые падения');
  for (const phrase of ['Известные базовые падения',
    '`test/exchange-folder-regression.test.mjs` — 4/5',
    'Windows-пути `C:\\Users`/`C:\\inetpub` на POSIX',
    '`test/spawn.test.mjs` — 70/140 `model-unavailable` в среде агента',
    '`release-notes-accuracy` исторически красный: 2/3',
    '`task-accept` regress preAccept — исторический warn-долг по старым задачам']) {
    assert.ok(item.includes(phrase), 'в «Известные базовые падения» нет: ' + phrase);
  }
});

test('выпуск: включает всё из 1.0.139, 0771–0786, 0782/0786, ключи состава и тарбол', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS),
    'нет строки «Включает всё из ' + PREVIOUS + '»');
  for (const id of ['0771', '0772', '0773', '0774', '0775', '0776', '0777',
    '0778', '0779', '0780', '0781', '0782', '0783', '0784', '0785', '0786']) {
    assert.ok(section.includes(id), 'раздел не называет задачу ' + id);
  }
  for (const key of ['0482', '0478', '0485', '0486', '0487', '0489',
    '0498', '0547', '0549', '0553', '0559', '0561', '0562']) {
    assert.ok(section.includes(key), 'в разделе нет ключа состава ' + key);
  }
  assert.ok(section.includes('releases/download/v' + VERSION + '/dsh-project-graph-' + VERSION + '.tgz'),
    'раздел не называет тарбол выпуска');
  assert.ok(flat.includes('Тарбол'), 'раздел не называет тарбол словом');
});

test('выпуск: исторический долг', () => {
  const at = section.indexOf('### Исторический долг');
  assert.ok(at >= 0, 'нет «### Исторический долг»');
  const debt = section.slice(at);
  for (const id of ['0001', '0002', '0003', '0004', '0009', '0058', '0332', '0333', '0334']) {
    assert.match(debt, new RegExp('(?:^|[^0-9])' + id + '(?:[^0-9]|$)', 'u'), 'в долге нет ' + id);
  }
  assert.match(debt, /0467/u, 'в долге нет строки про 0467');
  assert.match(debt, /14 206/u, 'в долге нет распила клиента: 14 206 строк');
  assert.match(debt, /при норме 1000/u, 'в долге нет нормы 1000 строк');
  assert.match(debt, /документ 0674/u, 'в долге нет плана нарезки 0674');
  assert.match(debt, /release-notes-accuracy/u, 'в долге нет исторического release-notes-accuracy');
  assert.match(debt, /915/u, 'в долге нет 915 строк');
  assert.match(debt, /987/u, 'в долге нет 987 фактических строк');
  assert.match(debt, /7 стэшей/u, 'в долге нет 7 стэшей');
  assert.match(debt, /убрать\s+после сверки/u, 'в долге не сказано убрать стэши после сверки');
});

test('выпуск: README и INSTALL называют выпуск, тарбол и диапазон DSH', () => {
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const install = fs.readFileSync(path.join(ROOT, 'docs', 'INSTALL-STORE.md'), 'utf8');
  const tarball = 'releases/download/v' + VERSION + '/dsh-project-graph-' + VERSION + '.tgz';
  const url = 'https://github.com/AleksandrGoriachev/dsh-project-graph/' + tarball;
  for (const [name, text] of [['README.md', readme], ['docs/INSTALL-STORE.md', install]]) {
    assert.ok(text.includes(VERSION), name + ' не называет ' + VERSION);
    assert.ok(text.includes(tarball), name + ' не ссылается на тарбол ' + VERSION);
    assert.ok(text.includes(url), name + ' не содержит полную ссылку тарбола ' + VERSION);
    for (const phrase of ['engines.dsh >=0.2.2-rc.5 <0.4.0',
      'DSH 0.2.2-rc.5 — 0.3.0-rc.4', 'Node.js 24.22.3+']) {
      assert.ok(text.includes(phrase), name + ' не содержит строку совместимости: ' + phrase);
    }
  }
  assert.ok(readme.includes('pnpm add ' + url), 'README не содержит команду pnpm add с тарболом');
});

if (failures.length > 0) {
  for (const failure of failures) {
    console.error('ПРОВАЛ: ' + failure.name);
    console.error(failure.error && failure.error.stack ? failure.error.stack : String(failure.error));
  }
  console.log('RELEASE ' + VERSION + ' TEST ' + passed + '/' + (passed + failures.length) + ' FAILED');
  process.exit(1);
}
console.log('RELEASE ' + VERSION + ' TEST OK: ' + passed + '/' + passed);
