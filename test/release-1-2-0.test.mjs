/**
 * Текущий выпуск: принятые 0788 (hotfix host-wiring Cordis ctx), 0789
 * (nodeInstallLangOf), 0792 (additive-контракт structure-integration 1.2.0),
 * 0793 (owner install consent runtime и локальный Inventory без FT-consent),
 * 0794 (owner consent UI), 0795 (local Inventory empty), 0796 (local install
 * panel target), 0797 (refresh-hygiene) и 0798 (refresh timeout scope) плюс
 * всё из 1.1.0. Тест берёт версию из имени файла и манифеста, требует, чтобы
 * раздел был первым и выше 1.1.0, проверяет смысл и числа пунктов notes,
 * контракт 1.2.0, факты публикации 1.1.0 (без release-verify), маркеры пар,
 * «Что не проверено», «Известные базовые падения», тарбол, исторический долг
 * и README/INSTALL. Claim «проверка проведена» для текущей пары и утверждение,
 * что панель Structure проверена, запрещены; 0790/0791 и Workflow 0274 не
 * упоминаются.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { packageContentSha256 } from '../tools/contract-gate.mjs';

const ROOT = path.resolve(import.meta.dirname, '..');
const NAME = /(?:^|\/)release-(\d+)-(\d+)-(\d+)/u.exec(import.meta.filename);
const VERSION = NAME ? NAME.slice(1, 4).join('.') : '';
const PREVIOUS_RELEASE = ['1', '1', '0'].join('.');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const manifest = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'contracts', 'structure-integration-' + VERSION, 'manifest.json'), 'utf8'));
const previousContract = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'contracts', 'structure-integration', 'manifest.json'), 'utf8'));
const archiveContract = JSON.parse(fs.readFileSync(
  path.join(ROOT, 'contracts', 'archive', 'structure-integration-1.0.0', 'manifest.json'), 'utf8'));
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

test('выпуск: версия из имени файла = манифест, engines, раздел первый и выше 1.1.0', () => {
  assert.match(VERSION, /^\d+\.\d+\.\d+$/u, 'имя теста не называет выпуск');
  assert.equal(pkg.version, VERSION, 'манифест не совпал с именем теста');
  assert.equal(pkg.engines && pkg.engines.dsh, '>=0.2.2-rc.5 <0.4.0', 'engines.dsh изменён');
  assert.equal(pkg.engines && pkg.engines.node, '>=20', 'engines.node изменён');
  assert.ok(section, 'нет раздела ## ' + VERSION);
  assert.equal(PREVIOUS, PREVIOUS_RELEASE, 'предыдущий раздел не ' + PREVIOUS_RELEASE + ': ' + PREVIOUS);
  assert.equal(headings[0].version, VERSION, 'раздел текущего выпуска не первый');
  assert.equal(headings[2] && headings[2].version, '1.0.139', 'раздел 1.0.139 сдвинут');
  assert.ok(notes.indexOf('## ' + VERSION) < notes.indexOf('## ' + PREVIOUS), 'раздел не выше предыдущего');
});

test('выпуск: вводный абзац — 0788/0789/0792–0798, 1.1.0, контракт ' + VERSION + ', 12/12/25, факты 1.1.0, 0275', () => {
  const firstItem = lines.findIndex((row) => /^-\s+\*\*/u.test(row));
  assert.ok(firstItem > 0, 'в разделе нет пунктов списка');
  const intro = flatItem(lines.slice(0, firstItem).join('\n'));
  for (const phrase of ['Выпуск ' + VERSION, '0788', '0789', '0792', '0793', '0794',
    '0795', '0796', '0797', '0798', 'structure-integration ' + VERSION,
    '12 схем, 12 примеров, 25 mustPass', '111 mustFail',
    'standing install-level `nodeMetadata`', '`host-local`', 'всё из 1.1.0',
    'факты публикации 1.1.0', '2.8.28/0.9.46', '0275', '2.8.27/0.9.45',
    'Включает всё из 1.1.0']) {
    assert.ok(intro.includes(phrase), 'во вводном абзаце нет: ' + phrase);
  }
});

test('выпуск: 0788 — hotfix host-wiring Cordis ctx без inject', () => {
  const item = itemOf('0788 — hotfix host-wiring');
  for (const phrase of ['0788 — hotfix host-wiring: Cordis ctx без inject.',
    '`ctxHostValue(ctx, key)`', '`ctx.nodeInstallHost`/`ctx.nodeRuntimeHost`',
    '`Object.hasOwn`', '`try/catch`', '`contextService`', '`ctx.provide`',
    'default deny', 'plain/fake ctx сохранён',
    '`test/node-wiring-cordis-ctx.test.mjs`', '`node-runtime-wiring` 7/7',
    '`node-install-ui` 11/11', 'size-guard 0', 'publish-clean OK']) {
    assert.ok(item.includes(phrase), 'в пункте 0788 нет: ' + phrase);
  }
});

test('выпуск: 0789 — nodeInstallLangOf', () => {
  const item = itemOf('0789 — nodeInstallLangOf');
  for (const phrase of ['0789 — nodeInstallLangOf.', '`nodeInstallCode`',
    '`nodeInstallLangOf(locale)`', '`inventoryLangOf(locale)`',
    '`__nodeInstallLangOf`', '`test/node-install-locale.test.mjs`',
    '`node-install-ui` 11/11', '`node-runtime-wiring` 7/7', 'size-guard 0',
    'publish-clean OK']) {
    assert.ok(item.includes(phrase), 'в пункте 0789 нет: ' + phrase);
  }
});

test('выпуск: 0792 — additive-контракт ' + VERSION + ', 12/12/25/111, standing consent, shared e4c8d872', () => {
  const item = itemOf('0792 — additive-контракт');
  for (const phrase of ['0792 — additive-контракт structure-integration ' + VERSION + '.',
    '`contracts/structure-integration-' + VERSION + '`', 'standing install-level consent',
    '`standing`/`mode`', '`targetSet: "host-local"`', '`revokedAt`/`revokedBy`',
    '`expiresAt` не безусловно обязателен', '`scope.nodeMetadata: true`',
    '`nodePrompts`/`nodeRuns`', '12 схем', '12 примеров', '25 mustPass',
    '111 mustFail', '`$defs.consent`', '`department` синхронизирован',
    '1.1.0/shared `e4c8d872…`', 'архив 1.0.0 не переписаны',
    'sha256 ' + VERSION + ' — `86f53be6…`',
    '`test/structure-integration-1-2-0.test.mjs` (7 проверок)',
    'verify/mustpass/mustfail/compat с 1.1.0 и 1.0.0']) {
    assert.ok(item.includes(phrase), 'в пункте 0792 нет: ' + phrase);
  }
});

test('выпуск: 0793 — owner install consent runtime и локальный Inventory', () => {
  const item = itemOf('0793 — owner install consent runtime');
  for (const phrase of ['0793 — owner install consent runtime.',
    '`lib/owner-consent.js`', 'store `owner-consent.json`', 'атомарная запись',
    'права 0600', 'ленивая инициализация', '`installMode` new/existing',
    'prompt/not-required/declined/granted/revoked', 'grant/decline/revoke',
    'standing consent', 'FT-хуки по умолчанию false',
    '`inventoryNodesLocal()` host-only', 'без FT-consent',
    '`GET /api/graph` отдаёт `ownerConsent`',
    '`POST /api/owner-consent` принимает только `grant|decline|revoke`',
    'owner authority — из host', '`test/owner-consent-1-2-0.test.mjs` 14/14',
    'обычные consent 1.1.0 с TTL сохранены']) {
    assert.ok(item.includes(phrase), 'в пункте 0793 нет: ' + phrase);
  }
});

test('выпуск: 0794 — owner consent UI, 8 PNG light/dark и границы доверия', () => {
  const item = itemOf('0794 — owner consent UI');
  for (const phrase of ['0794 — owner consent UI.', 'install-prompt и FT-prompt',
    'только при `needsPrompt`', 'active/declined/revoked', 'тексты ru/en',
    'inline-подтверждение', '`grant|decline|revoke`',
    'без scope/targets/identity', 'self-grant отсутствует',
    '8 PNG light/dark', '`test/node-owner-consent-ui.test.mjs` 10/10',
    'живой DSH/Playwright не заявляется']) {
    assert.ok(item.includes(phrase), 'в пункте 0794 нет: ' + phrase);
  }
});

test('выпуск: 0795 — local Inventory без host-source: честный empty', () => {
  const item = itemOf('0795 — local Inventory');
  for (const phrase of ['0795 — local Inventory без host-source: честный empty.',
    '`inventoryNodesLocal` без workspace/host-source',
    '`ok: true`', '`workspace: "local"`', 'пустые `nodes`/`libraryEntries`',
    'не запрашивает FT-consent', '`state: "empty"`', 'target-фильтр сохранены',
    'FT `inventoryNodes` без consent — отказ до чтения источника',
    '`test/local-inventory-empty.test.mjs` 6/6']) {
    assert.ok(item.includes(phrase), 'в пункте 0795 нет: ' + phrase);
  }
});

test('выпуск: 0796 — локальная панель установки: local snapshot вместо target-not-allowed', () => {
  const item = itemOf('0796 — локальная панель установки');
  for (const phrase of ['0796 — локальная панель установки.',
    '`nodeInstallPanelFor` при отсутствии host-target',
    'валидном `localWorkspace`', '`inventoryLocal`/`listLibraryLocal`',
    'empty/ok', '`target-not-allowed`', 'plan/approve/apply и write-путь не открыты',
    '`localWorkspace` — basename корня', '`test/local-install-panel.test.mjs` 7/7']) {
    assert.ok(item.includes(phrase), 'в пункте 0796 нет: ' + phrase);
  }
});

test('выпуск: 0797 — refresh-hygiene: один in-flight, лёгкий refresh и таймаут', () => {
  const item = itemOf('0797 — refresh-hygiene');
  for (const phrase of ['0797 — refresh-hygiene.', 'in-flight цикл `createRefreshController`',
    '`refreshGraph` (только graph+validation)',
    '`fetchJson` получил `timeoutMs`/`AbortController`', 'ошибку с `fix`',
    '`busy` снимается в `finally`', '`CLIENT_BUILD = "0797"`',
    '`test/structure-refresh-hygiene.test.mjs` 9/9',
    'живой Playwright не выполнялся', 'R2 0797 — follow-up']) {
    assert.ok(item.includes(phrase), 'в пункте 0797 нет: ' + phrase);
  }
});

test('выпуск: 0798 — refresh timeout scope: 12 с только у refresh/валидации', () => {
  const item = itemOf('0798 — refresh timeout scope');
  for (const phrase of ['0798 — refresh timeout scope.',
    'Таймаут 12 с только у refresh/валидации',
    '`fetchJson` без `timeoutMs` таймер не ставит',
    '`refreshFetchJson` передаёт `REFRESH_TIMEOUT_MS`',
    'ошибка `code: "timeout"` и `fix`', '`CLIENT_BUILD = "0798"`',
    '`test/refresh-timeout-scope.test.mjs` 5/5',
    'R2 0797 и R1/R2/R3 0798 — non-blocking follow-up']) {
    assert.ok(item.includes(phrase), 'в пункте 0798 нет: ' + phrase);
  }
});

test('выпуск: контракт ' + VERSION + ' — манифест, 12/12/25/111, sha 86f53be6; 1.1.0 и 1.0.0 не переписаны', () => {
  assert.equal(manifest.version, VERSION, 'манифест контракта не совпал с выпуском');
  assert.equal(manifest.apiVersion, 'v1');
  assert.equal(manifest.structureContract, 1);
  assert.equal(manifest.schemas.length, 12, 'должно быть 12 схем');
  assert.equal(manifest.examples.length, 12, 'должно быть 12 примеров');
  assert.equal(manifest.fixtures.mustPass.length, 25, 'должно быть 25 mustPass');
  assert.equal(manifest.fixtures.mustFail.length, 111, 'должно быть 111 mustFail');
  assert.ok(String(manifest.sha256).startsWith('86f53be6'),
    'manifest.sha256 не 86f53be6: ' + manifest.sha256);
  assert.equal(packageContentSha256(path.join(ROOT, 'contracts', 'structure-integration-' + VERSION)),
    manifest.sha256, 'sha256 пакета ' + VERSION + ' не совпал');

  assert.equal(previousContract.version, '1.1.0', 'контракт 1.1.0 переписан');
  assert.equal(previousContract.sha256, 'e4c8d872892da0216d2730ceb3597874295c53b28abee6c30c824c25b2126621');
  assert.equal(packageContentSha256(path.join(ROOT, 'contracts', 'structure-integration')),
    previousContract.sha256, 'shared 1.1.0 sha256 изменился');
  assert.equal(previousContract.fixtures.mustPass.length, 23);
  assert.equal(previousContract.fixtures.mustFail.length, 93);

  assert.equal(archiveContract.version, '1.0.0', 'архив 1.0.0 переписан');
  assert.equal(packageContentSha256(
    path.join(ROOT, 'contracts', 'archive', 'structure-integration-1.0.0')),
  archiveContract.sha256, 'sha256 архива 1.0.0 не совпадает');
});

test('выпуск: публикация 1.1.0 — tag, id, published, ассет, sha256, URL; без release-verify', () => {
  const item = itemOf('Публикация 1.1.0');
  for (const phrase of ['Публикация 1.1.0',
    'tag `v1.1.0` на `1c193a72a06321c9e40ad73ac191179d39a7d598`',
    'GitHub id 496910661', 'published 2026-12-25T04:00:52Z',
    'ассет `dsh-project-graph-1.1.0.tgz` 1140553',
    'sha256 `4c615895da0403898d1cf574e22e431787d0625bf6fd4cbdf55df5b5fe965138`',
    'URL `releases/download/v1.1.0/dsh-project-graph-1.1.0.tgz`',
    'не заявляются']) {
    assert.ok(item.includes(phrase), 'в пункте публикации 1.1.0 нет: ' + phrase);
  }
  assert.equal(item.includes('release-verify'), false,
    'в публикации 1.1.0 заявлен release-verify');
  assert.equal(/проверка\s+проведена/iu.test(item), false,
    'в публикации 1.1.0 есть claim проверки');
});

test('выпуск: маркеры пар — 1.0.138 проверена, 1.0.139/1.1.0/' + VERSION + ' ожидаются, 2.8.18 скип, без claim ' + VERSION, () => {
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
  assert.equal(waiting(VERSION).test(section), true,
    'нет ожидания пары ' + VERSION);
  for (const version of ['1.0.139', '1.1.0']) {
    assert.equal(claim(version).test(section), false,
      'в разделе есть claim «проверка проведена» для пары ' + version);
    assert.equal(waiting(version).test(section), true,
      'нет ожидания пары ' + version);
  }
  assert.equal(claim('1.0.138').test(section), true,
    'в разделе нет claim «проверка проведена» для пары 1.0.138');
  assert.equal(waiting('1.0.138').test(section), false,
    'для 1.0.138 остался маркер ожидания');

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

  const previousWaiting = lines.find((row) => row.includes('Пара 1.1.0 + 2.8.27 — проверка ожидается'));
  assert.ok(previousWaiting, 'нет строки «Пара 1.1.0 + 2.8.27 — проверка ожидается»');
  const previousWaitingItem = flatItem(itemAt(lines.indexOf(previousWaiting)));
  assert.match(previousWaitingItem, /25\.12\.2026/u, 'в ожидании 1.1.0 нет даты 25.12.2026');
  assert.equal(/\d/u.test(withoutFacts(previousWaitingItem)), false,
    'в ожидании 1.1.0 есть лишние числа: ' + previousWaitingItem);

  const waitingLine = lines.find((row) => row.includes('Пара ' + VERSION + ' + 2.8.28 — проверка ожидается'));
  assert.ok(waitingLine, 'нет строки «Пара ' + VERSION + ' + 2.8.28 — проверка ожидается»');
  const waitingItem = flatItem(itemAt(lines.indexOf(waitingLine)));
  assert.match(waitingItem, /25\.12\.2026/u, 'в ожидании пары ' + VERSION + ' нет даты 25.12.2026');
  assert.equal(/\d/u.test(withoutFacts(waitingItem)), false,
    'в ожидании пары ' + VERSION + ' есть лишние числа: ' + waitingItem);
  assert.ok(flat.includes('2.8.28/0.9.46'), 'нет пары-цели 2.8.28/0.9.46');
  assert.ok(flat.includes('0275'), 'нет номера Workflow 0275');
  assert.match(flat, /0274\s+закрыт\s+до\s+работы/u, 'нет факта: 0274 закрыт до работы');
  const withoutClosed = section.replace(/0274\s+закрыт\s+до\s+работы/gu, '');
  assert.equal(withoutClosed.includes('0274'), false,
    'Workflow 0274 упомянут вне факта закрытия');
});

test('выпуск: панель Structure не названа проверенной', () => {
  const noDots = flat.replace(/\./gu, ' ');
  assert.equal(/Structure[\s\S]{0,120}проверен/iu.test(noDots), false,
    'в notes есть утверждение, что панель Structure проверена');
  assert.equal(/Панель\s+Structure\s*:/u.test(section), false,
    'в notes есть снятые с живого данные панели Structure');
});

test('выпуск: «Что не проверено» — живая пара, установка/рестарт, W7, прежние долги', () => {
  const item = itemOf('Что не проверено');
  for (const phrase of ['Что не проверено',
    'Живая пара ' + VERSION + ' + 2.8.28/0.9.46',
    'Workflow 2.8.28/0.9.46 опубликованы',
    'установка панели 0.9.46 в профиль и живая проверка — после публикации ' + VERSION,
    'установка и рестарт хоста под ' + VERSION,
    'W7-runner (внешняя зависимость Workflow)',
    'живые пары 1.0.139 + 2.8.27 и 1.1.0 + 2.8.27',
    'живой DSH/Web и Playwright после host-wiring 0786 и UI 0794/0797/0798',
    'реальные миграции FineTuning',
    'наблюдение панели Structure в `running`-сессии',
    '0764/0767 на Windows-хосте (DSH 0.3.0-rc.4) и на DSH 0.3.0-rc.3',
    'P2 (lifecycle/архивация/очистка/подавление relay и no-provider-model ходов) — не сделано',
    'прежние долги сохраняются']) {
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

test('выпуск: включает всё из 1.1.0, 0788/0789/0792–0798, ключи состава, тарбол; без 0790/0791', () => {
  assert.ok(section.includes('Включает всё из ' + PREVIOUS),
    'нет строки «Включает всё из ' + PREVIOUS + '»');
  for (const id of ['0788', '0789', '0792', '0793', '0794', '0795', '0796', '0797', '0798']) {
    assert.ok(section.includes(id), 'раздел не называет задачу ' + id);
  }
  for (const absent of ['0790', '0791']) {
    assert.equal(section.includes(absent), false, 'раздел называет невыпущенную задачу ' + absent);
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
  assert.match(debt, /14 217/u, 'в долге нет распила клиента: 14 217 строк');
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
