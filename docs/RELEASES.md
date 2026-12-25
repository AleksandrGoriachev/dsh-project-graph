# Выпуски

Состав каждого выпуска: что изменилось для того, кто ставит и пользуется
плагином. Порядок — новее сверху. Текущая версия — та, что в `package.json`;
она же названа в разделе «Установка» в README.md и в
[docs/INSTALL-STORE.md](INSTALL-STORE.md).

## 1.2.1

Выпуск 1.2.1 — патч после 1.2.0: включает принятую 0802 (скрытие пустых
слотов Inventory/Install, `CLIENT_BUILD = "0802"`), факты публикации 1.2.0
и подтверждённую живую пару 1.2.0 + 2.8.28/0.9.46, а также всё из 1.2.0:
0788, 0789, 0792, 0793, 0794, 0795, 0796, 0797, 0798, additive-контракт
structure-integration 1.2.0
(12 схем, 12 примеров, 25 mustPass, 111 mustFail, standing install-level
`nodeMetadata`, targetSet `host-local`) и всё из 1.1.0. Пара-цель 1.2.1 —
1.2.1 + 2.8.28/0.9.46; 1.2.0/1.1.0/1.0.139, контракты и shared не
переписываются. Включает всё из 1.2.0.

- **0802 — пустые слоты Inventory/Install не рисуются.** Чистая функция
  `structurePanelVisible(snapshot)` скрывает отсутствующий снимок и
  `state: "empty"`; оба рендера (`renderInventoryPanel` и
  `renderNodeInstallPanel`) используют одну проверку. `ok`/`error`/`loading`
  показываются как прежде; main Structure, библиотека, owner-consent,
  серверные DTO/модели и data-атрибуты не менялись. `CLIENT_BUILD = "0802"`.
  Тест `test/structure-panels-visibility.test.mjs` 6/6; живой Playwright
  после 0802: пустые секции скрыты, main Structure/библиотека на месте.
- **Публикация 1.2.0.** tag `v1.2.0` на
  `fbb94f6e2ed36d6abaec9c798ef6fed0bf8cebec`, GitHub id 497609031,
  published 2026-12-25T18:33:07Z, ассет `dsh-project-graph-1.2.0.tgz`
  1155145, sha256
  `1e7af9aebce02accb064ac97d1cb87fc3d21dff6f41ae6a9c54444e2d0c9fcf5`,
  URL `releases/download/v1.2.0/dsh-project-graph-1.2.0.tgz`. Установка и
  рестарт хоста под 1.2.0 не заявляются.
- **Пара 1.2.0 + 2.8.28 — проверка проведена.** Живая пара 1.2.0 +
  2.8.28/0.9.46: pair-smoke 8/8, gate 77/77, live board 1.296s, status
  3.7ms; тег `v1.2.0`.
- **Пара 1.2.1 + 2.8.28 — проверка ожидается.** Дата — 25.12.2026.
- **Пара 1.0.138 + 2.8.26 — проверка проведена.** Живая пара
  0.9.45 + 2.8.26; подробности — в разделе 1.0.138.
- **Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.134 + 2.8.23 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.136 + 2.8.26 — не проверялась, заменена 1.0.137.** Дата — 22.12.2026.
- **Пара 1.0.139 + 2.8.27 — проверка ожидается.** Запрос — 25.12.2026.
- **Пара 1.1.0 + 2.8.27 — проверка ожидается.** Дата — 25.12.2026.
- **Что не проверено.** Живая пара 1.2.1 + 2.8.28/0.9.46 ожидает отдельной
  проверки; установка и рестарт хоста под 1.2.1 не заявляются;
  W7-runner (внешняя зависимость Workflow); живые пары
  1.0.139 + 2.8.27 и 1.1.0 + 2.8.27; живой DSH/Web и Playwright после
  host-wiring 0786 и UI 0794/0797/0798; реальные миграции FineTuning;
  наблюдение панели Structure в `running`-сессии; 0764/0767 на
  Windows-хосте (DSH 0.3.0-rc.4) и на DSH 0.3.0-rc.3; P2
  (lifecycle/архивация/очистка/подавление relay и no-provider-model ходов)
  — не сделано; прежние долги сохраняются.
- **Известные базовые падения.** `test/exchange-folder-regression.test.mjs`
  — 4/5 (Windows-пути `C:\Users`/`C:\inetpub` на POSIX);
  `test/spawn.test.mjs` — 70/140 `model-unavailable` в среде агента;
  `release-notes-accuracy` исторически красный: 2/3; `task-accept` regress
  preAccept — исторический warn-долг по старым задачам.
- **Тарбол:** `releases/download/v1.2.1/dsh-project-graph-1.2.1.tgz`.
- **Включает всё из 1.2.0.** Ключи состава 0482, 0478, 0485, 0486, 0487,
  0489, 0498, 0547, 0549, 0553, 0559, 0561, 0562. В этом выпуске — 0802
  поверх 0788, 0789, 0792, 0793, 0794, 0795, 0796, 0797, 0798 из 1.2.0;
  notes 1.2.0/1.1.0/1.0.139 не переписывались.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 217 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся
красным: 915 строк против 987 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

## 1.2.0

Выпуск 1.2.0 включает уже принятые 0788 (hotfix host-wiring Cordis ctx),
0789 (nodeInstallLangOf), 0792 (additive-контракт structure-integration
1.2.0), 0793 (owner install consent runtime и локальный Inventory без
FT-consent), 0794 (owner consent UI), 0795 (local Inventory empty), 0796
(local install panel target), 0797 (refresh-hygiene) и 0798 (refresh timeout
scope), additive-контракт structure-integration 1.2.0 (12 схем, 12 примеров,
25 mustPass, 111 mustFail, standing install-level `nodeMetadata`, targetSet
`host-local`) и всё из 1.1.0, а также факты публикации 1.1.0. Пара-цель —
1.2.0 + 2.8.28/0.9.46 (Workflow 0275 принята; 2.8.27/0.9.45 не
переписываются); Workflow 2.8.28/0.9.46 опубликованы (см. «Релиз Workflow
2.8.28/0.9.46»), установка панели 0.9.46 в профиль и живая проверка пары —
после публикации 1.2.0. Включает всё из 1.1.0.

- **0788 — hotfix host-wiring: Cordis ctx без inject.** `ctxHostValue(ctx, key)`
  читает `ctx.nodeInstallHost`/`ctx.nodeRuntimeHost` только через
  `Object.hasOwn` и `try/catch`; `ctx.get` идёт через безопасный
  `contextService`; `provideAll` больше не читает `ctx.provide` напрямую.
  Authority/сервисы/API и default deny не менялись; plain/fake ctx сохранён.
  Новый тест `test/node-wiring-cordis-ctx.test.mjs`; `node-runtime-wiring`
  7/7, `node-install-ui` 11/11, size-guard 0, publish-clean OK.
- **0789 — nodeInstallLangOf.** Рядом с `nodeInstallCode` добавлен делегат
  `nodeInstallLangOf(locale)` → `inventoryLangOf(locale)` и экспорт
  `__nodeInstallLangOf`; словари и вызовы не менялись. Новый тест
  `test/node-install-locale.test.mjs`; `node-install-ui` 11/11,
  `node-runtime-wiring` 7/7, size-guard 0, publish-clean OK.
- **0792 — additive-контракт structure-integration 1.2.0.** Отдельный пакет
  `contracts/structure-integration-1.2.0`: standing install-level consent
  (`standing`/`mode`, `targetSet: "host-local"`, `revokedAt`/`revokedBy`,
  `by`), `expiresAt` не безусловно обязателен и запрещён для standing,
  `scope.nodeMetadata: true`, `nodePrompts`/`nodeRuns` и остальные флаги
  `false`; обычный consent сохраняет TTL и запрещает `targetSet`. 12 схем,
  12 примеров, 25 mustPass, 111 mustFail; inline `$defs.consent` в
  `department` синхронизирован с `consent`. 1.1.0/shared `e4c8d872…` и архив
  1.0.0 не переписаны; sha256 1.2.0 — `86f53be6…`. Тест
  `test/structure-integration-1-2-0.test.mjs` (7 проверок); contract-gate
  verify/mustpass/mustfail/compat с 1.1.0 и 1.0.0.
- **0793 — owner install consent runtime.** Новый `lib/owner-consent.js`:
  store `owner-consent.json` (атомарная запись, права 0600, ленивая
  инициализация), `installMode` new/existing, состояния
  prompt/not-required/declined/granted/revoked, grant/decline/revoke и
  standing consent; FT-хуки по умолчанию false. `inventoryNodesLocal()`
  host-only, без FT-consent; `GET /api/graph` отдаёт `ownerConsent`,
  `POST /api/owner-consent` принимает только `grant|decline|revoke`, owner
  authority — из host. Тест `test/owner-consent-1-2-0.test.mjs` 14/14;
  обычные consent 1.1.0 с TTL сохранены.
- **0794 — owner consent UI.** Слой панели Structure: install-prompt и
  FT-prompt только при `needsPrompt`, состояния active/declined/revoked,
  тексты ru/en, отзыв через inline-подтверждение; браузер отправляет только
  `grant|decline|revoke`, без scope/targets/identity, self-grant отсутствует;
  метка сборки `CLIENT_BUILD` этим заданием не менялась. 8 PNG light/dark;
  тест `test/node-owner-consent-ui.test.mjs` 10/10; живой DSH/Playwright не
  заявляется.
- **0795 — local Inventory без host-source: честный empty.**
  `inventoryNodesLocal` без workspace/host-source возвращает `ok: true`,
  `workspace: "local"`, пустые `nodes`/`libraryEntries` и не запрашивает
  FT-consent; панель даёт `state: "empty"`; с host-source узлы,
  libraryEntries и target-фильтр сохранены; FT `inventoryNodes` без consent
  — отказ до чтения источника. Тест `test/local-inventory-empty.test.mjs`
  6/6.
- **0796 — локальная панель установки.** `nodeInstallPanelFor` при отсутствии
  host-target и валидном `localWorkspace` использует host-only
  `inventoryLocal`/`listLibraryLocal` и отдаёт empty/ok вместо
  `target-not-allowed`; без target и localWorkspace прежний отказ;
  plan/approve/apply и write-путь не открыты; `localWorkspace` — basename
  корня. Тест `test/local-install-panel.test.mjs` 7/7.
- **0797 — refresh-hygiene.** Один in-flight цикл `createRefreshController`;
  верхняя «Обновить» и refresh панелей идут лёгким `refreshGraph` (только
  graph+validation); `fetchJson` получил `timeoutMs`/`AbortController` и
  ошибку с `fix`, `busy` снимается в `finally`; `CLIENT_BUILD = "0797"`.
  Тест `test/structure-refresh-hygiene.test.mjs` 9/9; живой Playwright не
  выполнялся; R2 0797 — follow-up.
- **0798 — refresh timeout scope.** Таймаут 12 с только у refresh/валидации:
  `fetchJson` без `timeoutMs` таймер не ставит; `refreshFetchJson` передаёт
  `REFRESH_TIMEOUT_MS`; ошибка `code: "timeout"` и `fix`; `CLIENT_BUILD =
  "0798"`. Тест `test/refresh-timeout-scope.test.mjs` 5/5; R2 0797 и
  R1/R2/R3 0798 — non-blocking follow-up.
- **Публикация 1.1.0.** tag `v1.1.0` на
  `1c193a72a06321c9e40ad73ac191179d39a7d598`, GitHub id 496910661,
  published 2026-12-25T04:00:52Z, ассет `dsh-project-graph-1.1.0.tgz`
  1140553, sha256
  `4c615895da0403898d1cf574e22e431787d0625bf6fd4cbdf55df5b5fe965138`,
  URL `releases/download/v1.1.0/dsh-project-graph-1.1.0.tgz`. Установка и
  рестарт хоста под 1.1.0, а также живая пара 1.1.0 не заявляются.
- **Релиз Workflow 2.8.28/0.9.46.** Задача 0275 принята (0274 закрыт до
  работы). Релиз `v2.8.28`, release id 497577157, tag commit
  `5f16beb320c1412b14e6bd22778340969eeee5cf`, published
  2026-12-25T17:53:35Z, URL
  https://github.com/AleksandrGoriachev/subagent-workflow/releases/tag/v2.8.28.
  Ключевые ассеты (размер, sha256): `subagent-workflow-2.8.28.tar.gz` —
  5855750 байт,
  `a0a57886ff4c247cdb7f7dad75909fdbf7001237d7b67861a970215ab6a6c27d`;
  `subagent-workflow-2.8.28.zip` — 2981316 байт,
  `1384cd55619e69bbf230fbe5b9a2051fb8ba808b2d6dff8892324532e587cb8b`;
  `dsh-workflow-console-0.9.46.tgz` — 745073 байт,
  `65afe07e2fe4a4e06f20dab226cd671440d3cb47c0d47006267df30f9feccd6a`.
  Движок 2.8.28 установлен `init --force` в оба корня (`default-workspace` и
  `dsh-project-graph`), `VERSION` в обоих 2.8.28, `doctor` OK; DSH-хост не
  перезапускался. Панель 0.9.46 — ассет релиза; её установка в профиль и
  живая проверка пары — после публикации 1.2.0. Пара — 1.2.0 +
  2.8.28/0.9.46.
- **Пара 1.0.138 + 2.8.26 — проверка проведена.** Живая пара
  0.9.45 + 2.8.26; подробности — в разделе 1.0.138.
- **Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.134 + 2.8.23 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.136 + 2.8.26 — не проверялась, заменена 1.0.137.** Дата — 22.12.2026.
- **Пара 1.0.139 + 2.8.27 — проверка ожидается.** Запрос — 25.12.2026.
- **Пара 1.1.0 + 2.8.27 — проверка ожидается.** Дата — 25.12.2026.
- **Пара 1.2.0 + 2.8.28 — проверка ожидается.** Дата — 25.12.2026. Цель —
  живая пара с Workflow 0.9.46; 2.8.28/0.9.46 опубликованы, установка
  панели 0.9.46 в профиль и живая проверка — после публикации 1.2.0.
- **Что не проверено.** Живая пара 1.2.0 + 2.8.28/0.9.46 (Workflow
  2.8.28/0.9.46 опубликованы, установка панели 0.9.46 в профиль и живая
  проверка — после публикации 1.2.0); установка и рестарт хоста под 1.2.0;
  W7-runner (внешняя зависимость Workflow); живые пары
  1.0.139 + 2.8.27 и 1.1.0 + 2.8.27; живой DSH/Web и Playwright после
  host-wiring 0786 и UI 0794/0797/0798; реальные миграции FineTuning;
  наблюдение панели Structure в `running`-сессии; 0764/0767 на
  Windows-хосте (DSH 0.3.0-rc.4) и на DSH 0.3.0-rc.3; P2
  (lifecycle/архивация/очистка/подавление relay и no-provider-model ходов)
  — не сделано; прежние долги сохраняются.
- **Известные базовые падения.** `test/exchange-folder-regression.test.mjs`
  — 4/5 (Windows-пути `C:\Users`/`C:\inetpub` на POSIX);
  `test/spawn.test.mjs` — 70/140 `model-unavailable` в среде агента;
  `release-notes-accuracy` исторически красный: 2/3; `task-accept` regress
  preAccept — исторический warn-долг по старым задачам.
- **Тарбол:** `releases/download/v1.2.0/dsh-project-graph-1.2.0.tgz`.
- **Включает всё из 1.1.0.** Ключи состава 0482, 0478, 0485, 0486, 0487,
  0489, 0498, 0547, 0549, 0553, 0559, 0561, 0562. В этом выпуске — 0788,
  0789, 0792–0798 (включая контракт 1.2.0, consent runtime, owner consent
  UI, local Inventory, local install panel, refresh-hygiene 0797/0798),
  контракт 1.2.0 и всё из 1.1.0; notes 1.1.0 не переписывались.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 217 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся
красным: 915 строк против 987 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

## 1.1.0

Выпуск 1.1.0 включает уже принятые 0771–0786 (в том числе 0782 hardening,
0786 host-wiring и релизные 0784/0785 для 1.0.139), additive-контракт
structure-integration 1.1.0 (12 схем, 12 примеров, 23 mustPass, 93 mustFail,
compat 1.0.0) и всё из 1.0.139 (0770/0783), а также факты публикации
1.0.139. Включает всё из 1.0.139.

- **0771/0776/0781 — контракт structure-integration 1.1.0.** 0771 добавила
  `node-ref`, node-scoped consent/targets и необязательный `provider` узла;
  0776 — схему `node-inventory`, зависимость `nodeId` от `departmentId` в
  targets и разделы README/checklist/CHANGELOG; 0781 — эрратум README о
  фактическом распределении product-задач. Итого 12 схем, 12 примеров,
  23 mustPass, 93 mustFail; compat с архивом 1.0.0 сохранён, сам архив не
  менялся; каноническая копия контракта — shared `e4c8d872…`.
- **0772 — read-only inventory узлов и класс `analyst`.** Канонический
  `node-inventory`: `promptSha256`/`configSha256`/`templateSha256`/
  `artifactSha256` и отдельный `baselineSha256`, provider tri-state без
  fallback, class mapping через реестр классов, класс `analyst` только с
  `analyze`; `nodeRef` не содержит consentId/runId/prompt. Тест 28/28.
- **0773 — consent/targets/actorContext и лимиты.** Host-enforcement:
  consent с targets (workspace/department/node), TTL по умолчанию 24 часа
  без продления, отзыв и истечение на каждом вызове, `actorContext` только
  от host, независимые `nodeMetadata`/`nodePrompts`/`nodeRuns`, лимиты
  объёма и частоты (rate-limited/retry-after), sanitized audit. Тест 24/24.
- **0774 — node change proposal → owner approval → apply/audit.** Неизменяемое
  proposal с exact plan и before/after hashes, approval владельца с TTL и
  привязкой к proposal/consent/baseline, повторная проверка перед
  единственным commit, идемпотентность, TOCTOU и rollback.
- **0775 — UI фазы 2: инвентарь и статус оценки.** Read-only слот в панели
  Structure: состояния loading/empty/error/ok, consent-ошибки, безопасная
  проекция полей, 8 PNG light/dark; данные идут полем `inventory` в
  существующем ответе `/api/graph`, отдельного публичного API нет.
- **0777 — generic install standard и library/installed-record.** Планы
  install/update/remove/rollback, install-card/install-note, installNoteId,
  отдельный `baseline.sha256`, overrides и provenance, folder/uid
  необязательны для library/manual и обязательны для exchange/package,
  consent/owner approval/actor separation, host-лимиты, atomic commit.
  Тест 16 passed.
- **0778 — consent/notice/automation и guards.** `curator`/`writeSkills` и
  guards для write/shell/protected paths, одиночное уведомление
  `install-note:<id>` с dedupe, consent-flow owner grant/revoke с TTL и
  retry события, automation allowlist (`send-single-notice`,
  `read-only-analysis`) и запрет auto-start/approve/apply, sanitized audit.
  Тест 20/20.
- **0779 — generic minimal UI установки.** Панель install/status/restart/
  needs-peer/consent/notice на host-mediated действиях, подтверждение
  владельческих действий, safe DTO, 14 PNG light/dark (loading, empty,
  error-consent, ok, pending, restart, plan). Тест 10/10.
- **0780 — release/acceptance gate, owner approval и rollback.** Release-rule
  per-release/standing, contract-gate 1.1.0 (verify/mustpass/mustfail/
  compat 1.0.0), owner approval с TTL/revoke, publish/rollback с повторной
  проверкой consent/installed record, компенсация сбоя 0777 rollback.
  Явное mapping: 0770→1.0.139/contract 1.0.0 и 0780→1.1.0/contract 1.1.0,
  алиасы запрещены. W7-runner — внешняя зависимость Workflow, в Structure
  не реализуется. Тест 20/20.
- **0786 — host-wiring сервисов 1.1.0.** Runtime получает
  `nodeInstallService`, `consentFlow`, `noticeFlow`, `nodeChangeService` и
  `releaseGate` над host-источниками; host-target и restart-геттеры
  (`getNodeInstallPanelTarget`, `getNodeInstallRestartRequired`), default
  deny без актора/owner/consent; запрос браузера/FT не является authority.
  Тест 7/7.
- **0782 — hardening follow-up 0773/0774/0777/0778/0779/0780.** Bucket
  sweep rate-limiter, whitelist кодов audit, null-guard replay approve,
  повторная сверка consent/current state перед commit, executor ≠ approver,
  runtime-запрет traversal в folder, redaction-ассерты, retry события
  consent, try/catch install-моста, батч снимка панели (N+1), проверки
  consent-sha и actor separation в release-gate. Schema-долг
  FU-0777-3-schema (`a/../b` в JSON Schema) не менялся; контракт 1.1.0
  shared `e4c8d872…` и архив 1.0.0 не трогались.
- **Публикация 1.0.139.** tag `v1.0.139` на `5e4b83c`, GitHub id 496861626,
  published 2026-12-25T02:52:24Z, ассет `dsh-project-graph-1.0.139.tgz`
  1019565, HTTP 200, sha256
  `0fa861054460a2fe7bcee1132421877a0d2bf9862113fde3c1d197c3023af9bc`,
  release-verify 6/6, release-doctor --check — 1.0.139, запрещено 0,
  staging `5e4b83c`. Установка/рестарт и живая пара 1.0.139 не заявляются.
- **Пара 1.0.138 + 2.8.26 — проверка проведена.** Живая пара
  0.9.45 + 2.8.26; подробности — в разделе 1.0.138.
- **Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.134 + 2.8.23 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.136 + 2.8.26 — не проверялась, заменена 1.0.137.** Дата — 22.12.2026.
- **Пара 1.0.139 + 2.8.27 — проверка ожидается.** Запрос — 25.12.2026.
- **Пара 1.1.0 + 2.8.27 — проверка ожидается.** Дата — 25.12.2026.
- **Что не проверено.** Живой DSH/Web и Playwright после host-wiring 0786;
  установка и рестарт хоста под 1.1.0; живые пары 1.0.139 + 2.8.27 и
  1.1.0 + 2.8.27; W7-runner (внешняя зависимость Workflow); реальные
  миграции FineTuning; наблюдение панели Structure в `running`-сессии;
  0764/0767 на Windows-хосте (DSH 0.3.0-rc.4) и на DSH 0.3.0-rc.3;
  P2 (lifecycle/архивация/очистка/подавление relay и no-provider-model
  ходов) — не сделано.
- **Известные базовые падения.** `test/exchange-folder-regression.test.mjs`
  — 4/5 (Windows-пути `C:\Users`/`C:\inetpub` на POSIX);
  `test/spawn.test.mjs` — 70/140 `model-unavailable` в среде агента;
  `release-notes-accuracy` исторически красный: 2/3; `task-accept` regress
  preAccept — исторический warn-долг по старым задачам.
- **Тарбол:** `releases/download/v1.1.0/dsh-project-graph-1.1.0.tgz`.
- **Включает всё из 1.0.139.** Ключи состава 0482, 0478, 0485, 0486, 0487,
  0489, 0498, 0547, 0549, 0553, 0559, 0561, 0562. В этом выпуске — 0771–0786
  (включая 0782 и 0786), контракт 1.1.0 и всё из 1.0.139; notes 1.0.139
  не переписывались.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 206 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся
красным: 915 строк против 987 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

## 1.0.139

Выпуск 1.0.139 включает уже принятые 0770 (ревизионные квитанции: legacy без
`Rev` = `Rev 1`, `Rev` в accept/join/disconnect, приглашения по текущей
ревизии) и 0783 (0770 R2: legacy-квитанция без `Rev` = `Rev 1` в панельной
read-модели), а также факты публикации 1.0.138 и проверенной живой пары
1.0.138 + 0.9.45 + 2.8.26. Включает всё из 1.0.138.

- **0770 — ревизионные квитанции.** `readLetterHead` читает `Rev`;
  legacy-письмо без `Rev` = `Rev 1`. `accept`/`join`/`disconnect` пишут `Rev`
  текущей ревизии; `accepted`/`disconnected` старой `Rev` не действуют,
  идемпотентность только в пределах текущей `Rev`; после `disconnect` текущей
  `Rev` новый `accept` пишет новую квитанцию. Новая `Rev` приглашает всех
  участников без ответа именно на эту `Rev` (ответ прошлой `Rev` не
  блокирует); `update`, меняющий состав и поднимающий `Rev`, приглашает всех
  участников. Чужие контракты и папки не учитываются. Файлы:
  `lib/api/exchange-identity.js`, `lib/api/exchange-folders.js`,
  `lib/api/folder-save.js`, `docs/exchange-format.md`,
  `test/exchange-revision-receipt.test.mjs`, `test/invitation.test.mjs`,
  `test/api.test.mjs`. Проверки: новый тест 6/6, `invitation` 6/6, `api`
  249/249, C1–C6 зелёные, size-guard 0, publish-clean OK.
- **0783 — 0770 R2: legacy без `Rev` = `Rev 1` в панельной read-модели.**
  `staleReceipt(rev, contractRev)` трактует legacy-квитанцию (`null`) как
  `Rev 1`: при `contractRev > 1` она устарела, при `contractRev = 1` действует;
  явный `Rev` и `contractRev = 0` сравниваются по-прежнему.
  `staleReceiptReason` для legacy называет `Rev 1`. Файлы:
  `lib/exchange-folders.js`, `test/exchange-legacy-receipt.test.mjs`,
  `test/exchange-watch.test.mjs`. Проверки: новый тест 5/5,
  `exchange-watch` 102/102, `exchange-folders` 4/4, size-guard 0,
  publish-clean OK. UI-скриншот **NOT RUN**; панельное чтение проверено
  настоящими HTTP-образами `/api/exchange` и `/api/graph` на temp-фикстуре:
  `states.workflow: "invited"`, причина `Rev 1 < 2`; read-модель проверена.
- **Публикация 1.0.138.** tag `v1.0.138` на `b82dc55c`, GitHub id 493135527,
  published 2026-12-22T16:07:25Z, ассет `dsh-project-graph-1.0.138.tgz`
  1019001, HTTP 200, sha256
  `1fdc5aa885b1a8ba518d0333b2923019b4d5af38a819eacd3457b5a827737c0b`,
  штамп 77/77 на `b82dc55c`, release-verify 6/6, staging `7cec4b2`,
  release-doctor --check — 1.0.138, запрещено 0.
- **Пара 1.0.138 + 2.8.26 — проверка проведена.** Пара 0.9.45 + 2.8.26:
  `pair-smoke` 8/8 (лог `coordination/pair-smoke-live-1138-2826.log`,
  worktree `/tmp/st1138` на теге `v1.0.138`); `gate` 77/77 на `v1.0.138`;
  §9 allow (F1–F6); shadow 0; версии 2.8.26 / 2.8.26 / 1.0.138;
  `node-check` janitor-1 — ok 7/7; `/workflow/api/status` — 0.9.45 / 2.8.26;
  `/project-graph/api/status` — 1.0.138 / graphVersion 1; хост перезапущен
  22.12 19:27:42 (процесс 2550507); 0767/0768 отдельно на живом не
  проверялись; `origin:'side'` в UI вживую не проверялся; реальная миграция
  FineTuning не выполнялась.
- **Что не проверено.** Установка и рестарт хоста под 1.0.139; живая пара
  1.0.139 + 0.9.45 + 2.8.27; реальная миграция FineTuning; наблюдение панели
  Structure в `running`-сессии; 0764/0767 на Windows-хосте (DSH 0.3.0-rc.4) и
  на DSH 0.3.0-rc.3; P2 (lifecycle/архивация/очистка/подавление relay и
  no-provider-model ходов) — не сделано.
- **Известные базовые падения.** `test/exchange-folder-regression.test.mjs` —
  4/5 (Windows-пути `C:\Users`/`C:\inetpub` на POSIX);
  `test/spawn.test.mjs` — 70/140 `model-unavailable` в среде агента;
  `release-notes-accuracy` исторически красный: 2/3; `task-accept` regress
  preAccept — исторический warn-долг по старым задачам.
- **Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.134 + 2.8.23 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.134 + 2.8.24 — проверка проведена.** Пара 0.9.43 + 2.8.24:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.134`; §9 allow (F1–F6); shadow 0;
  версии 2.8.24 / 2.8.24 / 1.0.134; хост 18.12 22:42:30; `node-check` janitor-1 —
  ok 7/7; лог `coordination/pair-smoke-live-1134-2824.log`.
- **Пара 1.0.134 + 2.8.26 — проверка проведена.** Пара 0.9.45 + 2.8.26:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.134`; §9 allow (F1–F6); shadow 0;
  версии 2.8.26 / 2.8.26 / 1.0.134; хост 19.12 23:05:43; `node-check` janitor-1 —
  ok 7/7; лог `coordination/pair-smoke-live-1134-2826.log`.
- **Пара 1.0.135 + 2.8.26 — проверка проведена.** Пара 0.9.45 + 2.8.26:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.135`; §9 allow (F1–F6); shadow 0;
  версии 2.8.26 / 2.8.26 / 1.0.135; хост 20.12 17:33:46; `node-check` janitor-1 —
  ok 7/7; лог `coordination/pair-smoke-live-1135-2826.log`.
- **Пара 1.0.136 + 2.8.26 — не проверялась, заменена 1.0.137.** Дата — 22.12.2026.
- **Пара 1.0.137 + 2.8.26 — проверка проведена.** Пара 0.9.45 + 2.8.26:
  `pair-smoke` 8/8 (лог `coordination/pair-smoke-live-1137-2826.log`);
  `gate` 77/77 на `v1.0.137`; §9 allow (F1–F6); shadow 0; версии
  2.8.26 / 2.8.26 / 1.0.137; хост 22.12 13:59:39; `node-check` janitor-1 —
  ok 7/7; API 0.9.45 / 1.0.137 / engine 2.8.26.
- **Пара 1.0.139 + 2.8.27 — проверка ожидается.** Запрос — 25.12.2026.
- **Тарбол:** `releases/download/v1.0.139/dsh-project-graph-1.0.139.tgz`.
- **Включает всё из 1.0.138.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498,
  0547, 0549, 0553, 0559, 0561, 0562. В этом выпуске — 0770, 0783 и факты
  публикации 1.0.138; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

## 1.0.138

Выпуск 1.0.138 включает уже принятые 0767 (один ящик — одна папка) и 0768
(ожидание duplicate-box в api-тесте) и факты публикации 1.0.137. Включает всё
из 1.0.137.

- **0767 — один ящик — одна папка (duplicate-box).** Причина: проверки
  `add`/`update` (`folderWriteProblem` после `buildGraph`), `contract`/`accept`
  и `join` не видели дубль box, а `contractNameClash` легализовал две папки с
  разными именами контрактов в одном ящике; `resolveBoxes` и checker уже
  считали `duplicate-box`. Исправление: отказ **до записи**; `add`/`update`
  возвращают 409 `code:"duplicate-box"` с `folderIds`, `path`, `candidates`,
  `freeBox`/`freePath`; `contract` при существующем дубле — 409 до
  переписывания контракта и приглашений (Rev не растёт); `join` проверяет весь
  список папок, `accept` — 409 без квитанции; исправляющий `update` и `remove`
  проходят; `resolveBoxes`/checker/obligations не ослаблены и по-прежнему
  диагностируют старый дубль. Файлы: `lib/boxes.js`,
  `lib/api/folder-save.js`, `lib/api/exchange-folder-lifecycle.js`,
  `lib/api/exchange-folders.js`, `docs/exchange-format.md` (раздел «Один
  ящик — одна папка (0767)»), `test/folder-duplicate-box.test.mjs`. Проверки:
  новый тест 13/13, C1–C10 зелёные, size-guard 0, публикационная чистота OK.
- **0768 — api.test: ожидание duplicate-box.** В `test/api.test.mjs` тест 0024
  обновлён: вторая папка с тем же box `coordination` и другим именем
  контракта получает 409 `duplicate-box` без записи в структуру и без
  `contract-folder-2.md`; добавлен успешный сценарий на уникальном box
  `coordination-2`. `node test/api.test.mjs` — 249/249; C1–C5 зелёные;
  size-guard 0; publish-clean OK.
- **Публикация 1.0.137.** tag `v1.0.137` на `b2e53890`, GitHub id 492614958,
  ассет `dsh-project-graph-1.0.137.tgz` 1017249, HTTP 200, sha256
  `92b714c94346d638a6c8cd68ac1c323a8a85fdd3673fc3e2d9115ebd47a9c48b`;
  штамп 77/77 на `b2e53890`, release-verify 6/6; staging `6f80be6`.
- **Живая пара 1.0.137 + 0.9.45 + 2.8.26 — проверка проведена.** Пара
  0.9.45 + 2.8.26: `pair-smoke` 8/8 (лог
  `coordination/pair-smoke-live-1137-2826.log`); `gate` 77/77 на `v1.0.137`;
  §9 allow (F1–F6); shadow 0; версии 2.8.26 / 2.8.26 / 1.0.137; хост 22.12
  13:59:39 (процесс 2315766, DSH 0.3.0-rc.3, Node 24.24.0); `node-check`
  janitor-1 — ok 7/7; `/workflow/api/status` — 0.9.45 / 2.8.26;
  `/project-graph/api/status` — 1.0.137.
- **0764 на живом — наблюдения.** 17 run-записей с `serviceSessionId`,
  legacy-записей `sessionSource:'created'` без `serviceSessionId` — 0;
  служебные сессии привязаны к Workspace, не Ungrouped;
  `timekeeper-target.json` и свежие доставки обмена указывают на обычные
  сессии; `origin:'side'` скрывает сессию в DSH 0.3.0 по коду и тестам
  (`service-session-routing` 9/9, `service-session` 10/10), в UI вживую не
  проверялось; P2 (lifecycle/архивация/очистка/подавление relay и
  no-provider-model ходов) — follow-up.
- **Миграция 0767 проверена на temp-фикстуре.** Три стороны (FineTuning,
  structure, workflow), две папки FineTuning с общим box: исходно
  `resolveBoxes` даёт `duplicate-box` folder-1/folder-2; `remove` FT folder-2 →
  200, каскад снял structure local folder-2 (она представляет FT folder-1) и
  workflow local folder-4 (FT folder-2), история и письма в ящике не изменились;
  `update` FT folder-1 с участниками FineTuning, structure, workflow → 200,
  контракт Rev 2, приглашение workflow; `contract` FT folder-1 → 200, Rev 3,
  приглашения structure и workflow; `join` workflow folder-1 по uid → 200
  (квитанция accepted), `join` structure folder-2 по uid → 200 (квитанция
  accepted); `duplicate-box` у всех трёх сторон исчез, у FT осталась folder-1,
  у structure — folder-2, у workflow — folder-1. Вывод: `update` с изменением
  состава уже поднимает Rev, отдельный `contract` поднимает Rev ещё раз; после
  каскада structure вступает в folder-1 заново. Реальная миграция FineTuning не
  выполнялась; в её воркспейсе ничего не запускалось.
- **Что не проверено.** Установка и рестарт хоста под 1.0.138; живая пара
  1.0.138 + 0.9.45 + 2.8.26; реальная миграция FineTuning; наблюдение панели
  Structure в `running`-сессии; 0764/0767 на Windows-хосте
  (DSH 0.3.0-rc.4) и на DSH 0.3.0-rc.3; P2
  (lifecycle/архивация/очистка/подавление relay и no-provider-model ходов) — не
  сделано.
- **Известные базовые падения.** `test/exchange-folder-regression.test.mjs` —
  4/5 (Windows-пути `C:\Users`/`C:\inetpub` на POSIX);
  `test/spawn.test.mjs` — 70/140 `model-unavailable` в среде агента;
  `task-accept` regress preAccept — исторический warn-долг по старым задачам.
- **Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.134 + 2.8.23 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.134 + 2.8.24 — проверка проведена.** Пара 0.9.43 + 2.8.24:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.134`; §9 allow (F1–F6); shadow 0;
  версии 2.8.24 / 2.8.24 / 1.0.134; хост 18.12 22:42:30; `node-check` janitor-1 —
  ok 7/7; лог `coordination/pair-smoke-live-1134-2824.log`.
- **Пара 1.0.134 + 2.8.26 — проверка проведена.** Пара 0.9.45 + 2.8.26:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.134`; §9 allow (F1–F6); shadow 0;
  версии 2.8.26 / 2.8.26 / 1.0.134; хост 19.12 23:05:43; `node-check` janitor-1 —
  ok 7/7; лог `coordination/pair-smoke-live-1134-2826.log`.
- **Пара 1.0.135 + 2.8.26 — проверка проведена.** Пара 0.9.45 + 2.8.26:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.135`; §9 allow (F1–F6); shadow 0;
  версии 2.8.26 / 2.8.26 / 1.0.135; хост 20.12 17:33:46; `node-check` janitor-1 —
  ok 7/7; лог `coordination/pair-smoke-live-1135-2826.log`.
- **Пара 1.0.136 + 2.8.26 — не проверялась, заменена 1.0.137.** Дата — 22.12.2026.
- **Пара 1.0.137 + 2.8.26 — проверка проведена.** Пара 0.9.45 + 2.8.26:
  `pair-smoke` 8/8 (лог `coordination/pair-smoke-live-1137-2826.log`);
  `gate` 77/77 на `v1.0.137`; §9 allow (F1–F6); shadow 0; версии
  2.8.26 / 2.8.26 / 1.0.137; хост 22.12 13:59:39; `node-check` janitor-1 —
  ok 7/7; API 0.9.45 / 1.0.137 / engine 2.8.26.
- **Пара 1.0.138 + 2.8.26 — проверка ожидается.** Запрос — 22.12.2026.
- **Тарбол:** `releases/download/v1.0.138/dsh-project-graph-1.0.138.tgz`.
- **Включает всё из 1.0.137.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498,
  0547, 0549, 0553, 0559, 0561, 0562. В этом выпуске — 0767, 0768 и факты
  публикации 1.0.137; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

## 1.0.137

Выпуск 1.0.137 включает уже принятую 0764 (служебные сессии спавна: доставка
адресату, legacy и видимость) и факты публикации 1.0.136. Включает всё из
1.0.136.

- **0764 — служебные сессии спавна: доставка адресату, legacy и видимость.**
  Причина: 1.0.136 исправил привязку к Workspace и фильтр `lib/live.js`, но
  остальные выборы адресата (`timekeeper-target`/`rememberTarget`, digest,
  exchange wake/presence, `runPass`) шли через `pickLastActive` и выбирали
  служебную сессию; 15 legacy-записей `sessionSource:"created"` без
  `serviceSessionId` не распознавались; новые сессии оставались untitled с
  ошибками. Исправление: `serviceIdsFor`/`serviceSessionIds` (legacy
  `parentSession` из журнала ребёнка `session.v4.jsonl.zstd`, миграция
  `serviceSessionId` через `noteRun`), `excludeSessionIds` в `pickLastActive`
  и во всех выборах (scheduler `coordinatorHandle`/`wakeAddressees`, digest
  prompt/liveHandle, exchange wake/presence/runPass, `lib/live.js` уже
  исключал), `origin:'side'` для новых служебных сессий через
  `createAgentOptions`/`resolveActivationParent`/`createSpawnAgent` (скрывает
  в DSH 0.3.0; в 0.2.2-rc.5 видимость может остаться прежней). Файлы:
  `lib/service-session.js`, `lib/scheduler.js`, `lib/digest.js`,
  `lib/exchange-watch.js`, `lib/exchange-pass.js`, `lib/spawn.js`,
  `lib/index.js`, `lib/api/exchange-routes.js`,
  `test/service-session-routing.test.mjs`. C1–C11 зелёные, новый тест 9/9,
  `service-session` 10/10, size-guard 0. P2 (архивация/удаление после settled,
  подавление relay/no-provider-model ходов) — follow-up. На живом
  Windows-хосте (DSH 0.3.0-rc.4) и на DSH 0.3.0-rc.3 0764 не проверялась.
- **Публикация 1.0.136.** tag `v1.0.136` на d1277619, GitHub id 491992671,
  ассет `dsh-project-graph-1.0.136.tgz` 1014062, HTTP 200, sha256
  `c5f075cb68a6749ba486dc78822ad8a24c4d7864402529f45e3129af20a5ab7e`;
  штамп 77/77 на `d1277619`, release-verify 6/6; staging `44d0074`.
- **Что не проверено.** Установка и рестарт хоста под 1.0.137; живая пара
  1.0.136 + 0.9.45 + 2.8.26 и живая пара 1.0.137 + 0.9.45 + 2.8.26; 0764 на
  живом Windows-хосте (DSH 0.3.0-rc.4) и на DSH 0.3.0-rc.3; наблюдение
  панели Structure в `running`-сессии; P2
  (lifecycle/архивация/очистка/подавление relay и no-provider-model ходов) — не
  сделано.
- **Известные базовые падения.** 22.12 tester-1: полный прогон 25 из 382
  (базовая линия 25 из 380 + два новых набора 0762/0763), первое падение —
  `branch`/model-unavailable, повтор идентичен; 0194 `anchors` 53/53, c1–c7
  exit 0; набор 0762 `service-session` 10/10; после добавления 0764
  `service-session-routing` полный прогон не повторялся.
- **Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.134 + 2.8.23 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.134 + 2.8.24 — проверка проведена.** Пара 0.9.43 + 2.8.24:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.134`; §9 allow (F1–F6); shadow 0;
  версии 2.8.24 / 2.8.24 / 1.0.134; хост 18.12 22:42:30; `node-check` janitor-1 —
  ok 7/7; лог `coordination/pair-smoke-live-1134-2824.log`.
- **Пара 1.0.134 + 2.8.26 — проверка проведена.** Пара 0.9.45 + 2.8.26:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.134`; §9 allow (F1–F6); shadow 0;
  версии 2.8.26 / 2.8.26 / 1.0.134; хост 19.12 23:05:43; `node-check` janitor-1 —
  ok 7/7; лог `coordination/pair-smoke-live-1134-2826.log`.
- **Пара 1.0.135 + 2.8.26 — проверка проведена.** Пара 0.9.45 + 2.8.26:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.135`; §9 allow (F1–F6); shadow 0;
  версии 2.8.26 / 2.8.26 / 1.0.135; хост 20.12 17:33:46; `node-check` janitor-1 —
  ok 7/7; лог `coordination/pair-smoke-live-1135-2826.log`.
- **Пара 1.0.136 + 2.8.26 — проверка ожидается.** Запрос — 22.12.2026.
- **Пара 1.0.137 + 2.8.26 — проверка ожидается.** Запрос — 22.12.2026.
- **Тарбол:** `releases/download/v1.0.137/dsh-project-graph-1.0.137.tgz`.
- **Включает всё из 1.0.136.** В этом выпуске — уже принятая 0764 и факты
  публикации 1.0.136; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

## 1.0.136

Выпуск 1.0.136 включает уже принятую 0762 и живые факты 1.0.135: публикация
1.0.135, живая пара 1.0.135 + 0.9.45 + 2.8.26 — 8/8. Включает всё из 1.0.135.

- **0762 — служебные сессии спавна: привязка к Workspace и исключение из binding.**
  Причина: кросс-воркспейсный `project_graph_spawn` создаёт служебную
  сессию-родителя в корне узла, она не входит в Workspace; после первого
  inbox-события — ошибка `has no provider/model` и Ungrouped; `bindSessions`
  выбирает её как свежую не-child сессию → coordinator, из-за чего
  `timekeeper-target`, digest и уведомления уходят в неё. Исправление:
  `attachCreatedSession` через
  `workspaceRegistry.resolveByPath(cwd).attachSession(id)`, сбой только `warn`;
  `serviceSessionId` в run-фактах; `bindSessions`/`attributeSessions` исключают
  id; файлы `lib/service-session.js`, `lib/spawn.js`, `lib/live.js`,
  `test/service-session.test.mjs`; C1–C7 зелёные, `SERVICE SESSION TEST OK:
  10/10`, `lib/spawn.js` 2001 ≤ 2083, `lib/live.js` 992 ≤ 1000. P2
  (lifecycle/очистка/скрытие/relay без модели) — follow-up; инцидент был на
  другом компьютере (Windows, DSH 0.3.0-rc.4, плагин 1.0.134), на живом хосте
  0762 не проверялся.
- **Публикация 1.0.135.** tag `v1.0.135` на e6154455, GitHub id 489816222,
  ассет `dsh-project-graph-1.0.135.tgz` 1011533, HTTP 200, sha256
  `ac4d2e2d1ab2b047e5d5743b1c0d9bd6fbc7f2bf9df11e4660b02a86cd0bcff6`; штамп
  77/77, release-verify 6/6.
- **1.0.135 на живом.** На DSH 0.3.0-rc.3 (Node 24.24.0): 20.12 17:33:46,
  процесс 1524663; пара 1.0.135 + 0.9.45 + 2.8.26 — 8/8; gate 77/77 на
  `v1.0.135`; §9 allow (F1–F6); shadow 0; версии 2.8.26 / 2.8.26 / 1.0.135;
  `node-check` janitor-1 — ok 7/7; лог
  `coordination/pair-smoke-live-1135-2826.log`. Панель Structure на тихой сессии
  отрисована (Structure 12/17, pageerror 0, сборка 0685, «структура исправна»);
  наблюдение в `running`-сессии остаётся отдельным и не заявляется.
- **Что не проверено.** Установка и рестарт хоста под 1.0.136; живая пара
  1.0.136 + 0.9.45 + 2.8.26; 0762 на живом Windows-хосте (DSH 0.3.0-rc.4) и на
  DSH 0.3.0-rc.3; наблюдение панели Structure в `running`-сессии; P2
  (lifecycle/очистка/скрытие/relay без модели) — не сделано.
- **Известные базовые падения.** 21.12 tester-1: полный прогон 25 из 380, первый
  — `branch`/model-unavailable; `exchange-delivery` 1/7, `spawn` 70/140,
  `structure-validator` 1/42, `task-preflight` 5/5; набор 0762 `service-session`
  10/10; после его добавления полный прогон не повторялся.
- **Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.134 + 2.8.23 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.134 + 2.8.24 — проверка проведена.** Пара 0.9.43 + 2.8.24:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.134`; §9 allow (F1–F6); shadow 0;
  версии 2.8.24 / 2.8.24 / 1.0.134; хост 18.12 22:42:30; `node-check` janitor-1 —
  ok 7/7; лог `coordination/pair-smoke-live-1134-2824.log`.
- **Пара 1.0.134 + 2.8.26 — проверка проведена.** Пара 0.9.45 + 2.8.26:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.134`; §9 allow (F1–F6); shadow 0;
  версии 2.8.26 / 2.8.26 / 1.0.134; хост 19.12 23:05:43; `node-check` janitor-1 —
  ok 7/7; лог `coordination/pair-smoke-live-1134-2826.log`.
- **Пара 1.0.135 + 2.8.26 — проверка проведена.** Пара 0.9.45 + 2.8.26:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.135`; §9 allow (F1–F6); shadow 0;
  версии 2.8.26 / 2.8.26 / 1.0.135; хост 20.12 17:33:46; `node-check` janitor-1 —
  ok 7/7; лог `coordination/pair-smoke-live-1135-2826.log`.
- **Пара 1.0.136 + 2.8.26 — проверка ожидается.** Запрос — 22.12.2026.
- **Тарбол:** `releases/download/v1.0.136/dsh-project-graph-1.0.136.tgz`.
- **Включает всё из 1.0.135.** В этом выпуске — уже принятая 0762 и живые факты
  1.0.135; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

## 1.0.135

Выпуск 1.0.135 включает уже принятые 0757–0760: таймкипер — `timekeeper-delivery`
7/7 и `timekeeper-guaranteed` 8/8, presence-доставка берёт cwd из кэша сессии,
тест изоляции runsDir учитывает `PG_RUNS_DIR` драйвера, устаревшая проверка
review-ребра c1 удалена; живая пара 1.0.134 + 0.9.45 + 2.8.26 — 8/8; публикация
1.0.134. Включает всё из 1.0.134.

- **0757 — таймкипер: доставка 7/7 и гарантированный 8/8.** `timekeeper-delivery`
  7/7 и `timekeeper-guaranteed` 8/8. Причина ENOENT — автоизоляция временных
  корней перекрывала `PG_RUNS_DIR`; теперь непустой `PG_RUNS_DIR` главнее
  изоляции (0554 сохранён, явный `runsDir` главнее всего, обычные корни не
  задеты). Причина лишнего `start` — догоняющий catch-up писал журнальную
  запись на каждом тике внутри периода без живой сессии; теперь он допустим
  только для первого ещё не записанного `start`, а с живой сессией догон
  работает как раньше. Ревьюер зафиксировал отклонение от буквального «только
  живой handle»: буквальный гейт валит защищённый `timekeeper-multi-model`
  (4/6), поэтому judge принял осознанное отклонение с `--deviation`. Timekeeper
  monitor не менялся.
- **0758 — presence-доставка: cwd из кэша сессии, partial называет причину.**
  В окне 18.12–19.12 20 из 25 записей `structure`/`exchange` были `partial`:
  `wake.reason: presence`, `wake.target` живой сессии, `cwdSource`/`agentCwd`
  отсутствовали. Причина — `lib/exchange-pass.js` брал cwd только из
  `handle.cwd`, а `handle` DSH 0.3.0 может его не иметь; факт уже есть в кэше
  сессии (`readSessionCwd(wake.target)`). Теперь handle-ветка читает факт
  оттуда (`lib/exchange-cwd.js`), при наличии даёт `done`/`cwdSource: session`/
  `agentCwd`/`cwdMismatch`, без факта остаётся `partial` с причиной в
  `message`. C1–C7 зелёные, `exchange-watch` 102/102; исторические записи не
  переписывались.
- **0759 — тест изоляции runsDir учитывает PG_RUNS_DIR драйвера.** После 0757
  непустой `PG_RUNS_DIR` законно главнее автоизоляции (0554), но
  `test/api-graph-runtime.test.mjs` не убирал переменную, которую драйвер
  `tools/test.mjs` задаёт каждому набору, и в полном прогоне падал
  (`API GRAPH RUNTIME FAILED: 6/7`). Сценарий изоляции обёрнут в
  сохранение/сброс/восстановление `PG_RUNS_DIR`; ожидание
  `<root>/pg-runs-isolated` сохранено, product-код не менялся. C1–C5 зелёные;
  полный прогон после фикса — 25 из 379, первый оставшийся —
  `branch`/model-unavailable.
- **0760 — устаревшая проверка review-ребра c1 удалена.** Из
  `checks/0198-review-receipts.mjs` убраны функция c1, запись в actions, строка
  в шапке и usage; usage — `c2…c7`, старый вызов `c1` даёт usage и exit 2.
  c2–c7 не менялись; C1–C6 зелёные, red C1 на базе доказан. Product-код,
  тесты, якоря и `docs/tasks/0198/**` не тронуты.
- **Публикация 1.0.134.** tag `v1.0.134` на 332e1bad, GitHub id 488225350, ассет
  `dsh-project-graph-1.0.134.tgz` 1010499, HTTP 200; sha256
  `1e4d9270758bd0f6134956f8c8d37cbb2f294861d8f16552e3b907eae3672a0b`; штамп
  77/77, release-verify 6/6.
- **1.0.134 на живом.** На DSH 0.3.0-rc.3 (Node 24.24.0): 18.12 22:42:30,
  процесс 1010982, пара 1.0.134 + 0.9.43 + 2.8.24 — 8/8; gate 77/77 на
  `v1.0.134`; §9 allow (F1–F6); shadow 0; версии 2.8.24 / 2.8.24 / 1.0.134;
  `node-check` janitor-1 — ok 7/7; лог
  `coordination/pair-smoke-live-1134-2824.log`. На DSH 0.3.0-rc.3:
  19.12 23:05:43, процесс 1284667, пара 1.0.134 + 0.9.45 + 2.8.26 — 8/8;
  gate 77/77 на `v1.0.134`; §9 allow (F1–F6); shadow 0; версии
  2.8.26 / 2.8.26 / 1.0.134; `node-check` janitor-1 — ok 7/7; лог
  `coordination/pair-smoke-live-1134-2826.log`.
- **Что не проверено.** Установка и рестарт хоста под 1.0.135; живая пара
  1.0.135 + 0.9.45 + 2.8.26; панель Structure на 0.9.45 — наблюдение 19.12
  23:15–23:30 остаётся открытым до повторной проверки на спокойной сессии.
- **Известные базовые падения.** Полный прогон `node tools/test.mjs` — 25 из
  379, средовые/исторические падения (первый — `branch`/model-unavailable);
  0194 точечно зелёный. Прежние `timekeeper-delivery` (2/7) и
  `timekeeper-guaranteed` (5/8) исправлены 0757.
- **Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.134 + 2.8.23 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.134 + 2.8.24 — проверка проведена.** Пара 0.9.43 + 2.8.24:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.134`; §9 allow (F1–F6); shadow 0;
  версии 2.8.24 / 2.8.24 / 1.0.134;
  хост 18.12 22:42:30; `node-check` janitor-1 — ok 7/7; лог
  `coordination/pair-smoke-live-1134-2824.log`.
- **Пара 1.0.134 + 2.8.26 — проверка проведена.** Пара 0.9.45 + 2.8.26:
  `pair-smoke` 8/8; `gate` 77/77 на `v1.0.134`; §9 allow (F1–F6); shadow 0;
  версии 2.8.26 / 2.8.26 / 1.0.134;
  хост 19.12 23:05:43; `node-check` janitor-1 — ok 7/7; лог
  `coordination/pair-smoke-live-1134-2826.log`.
- **Пара 1.0.135 + 2.8.26 — проверка ожидается.** Запрос — 20.12.2026.
- **Тарбол:** `releases/download/v1.0.135/dsh-project-graph-1.0.135.tgz`.
- **Включает всё из 1.0.134.** В этом выпуске — уже принятые 0757–0760 и живые
  факты 1.0.134; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

## 1.0.134

Выпуск 1.0.134 — исправление 0756 (плановый критик получает отчёт из text-блоков
ответа; content-блоки type=reasoning в отчёт не попадают); живая пара
1.0.133 + 2.8.20 — 8/8; живая пара 1.0.133 + 0.9.42 + 2.8.23 — 8/8; публикация
1.0.133. Включает всё из 1.0.133.

- **0756 — отчёт критика без reasoning.** `lib/scheduler.js` склеивал content-блоки
  `settled.output` с `.text`, включая `type=reasoning`; DSH 0.3.0 отдаёт content
  последнего assistant-сообщения целиком, поэтому длинные рассуждения перед отчётом
  валили прогон «в ответе нет отчёта — только рассуждения». Теперь content-блоки
  `type=reasoning` при извлечении исключаются, остальные части с `.text` и строковый
  `settled` обрабатываются как раньше; промпты, число попыток, модели, доставка,
  spawn/RunWatcher и timekeeper не тронуты. Тест
  `test/scheduler-reasoning-filter.test.mjs`: reasoning+text → done, отчёт в
  `docs/critic/<дата>.md` и письме, reasoning отсутствует; reasoning-only → error;
  обычный text → done; ретраи прежние; мутация со снятием фильтра — C1 краснеет.
  `scheduler.test` 38/38, `scheduled-report-firstline` 7/7.
- **Публикация 1.0.133.** tag `v1.0.133` на 6bbe026a, GitHub id 487803735, ассет
  `dsh-project-graph-1.0.133.tgz` 1010478, HTTP 200; штамп 77/77, release-verify 6/6.
- **1.0.133 на живом.** На DSH 0.2.2-rc.5: рестарт 18.12 16:24:17, пара
  1.0.133 + 2.8.20 — 8/8, gate 77/77 на `v1.0.133`, §9 allow, shadow 0, версии
  2.8.20 / 2.8.20 / 1.0.133, `node-check` janitor-1 — ok 7/7, лог
  `coordination/pair-smoke-live-1133.log`, 18.12 16:28. На DSH 0.3.0-rc.3 (Node
  24.24.0): рестарт 18.12 18:36:19, пара 1.0.133 + 2.8.23 — 8/8, gate 77/77 на
  `v1.0.133`, §9 allow, shadow 0, версии 2.8.23 / 2.8.23 / 1.0.133, плагин хоста
  1.0.133, `node-check` janitor-1 — ok 7/7, лог
  `coordination/pair-smoke-live-1133-2823.log`, 18.12 18:47. Панель Structure:
  1.0.133 / 0.9.42, сборка 0685, 11 узлов/15 связей, pageerror 0.
- **Что не проверено.** Живой плановый прогон `critic` после исправления (ближайшее
  окно 19.12 03:00); установка и рестарт хоста под 1.0.134; живая пара
  1.0.134 + 2.8.23.
- **Известные базовые падения.** `timekeeper-delivery` (2/7) и
  `timekeeper-guaranteed` (5/8) падают одинаково на базе 3345d9ea и на 1.0.134
  из-за изоляции `PG_RUNS_DIR` (0554); к 0750 не относятся.
- **Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.133 + 2.8.20 — проверка проведена.** `pair-smoke` 8/8; `gate` 77/77
  на `v1.0.133`; версии 2.8.20 / 2.8.20 / 1.0.133; shadow 0; хост 16:24:17;
  `node-check` janitor-1 — ok 7/7; 18.12 16:28.
- **Пара 1.0.133 + 2.8.23 — проверка проведена.** `pair-smoke` 8/8; `gate` 77/77
  на `v1.0.133`; §9 allow; shadow 0; версии 2.8.23 / 2.8.23 / 1.0.133; хост
  18:36:19; `node-check` janitor-1 — ok 7/7; 18.12 18:47.
- **Пара 1.0.134 + 2.8.23 — проверка ожидается.** Запрос — 18.12.2026.
- **Тарбол:** `releases/download/v1.0.134/dsh-project-graph-1.0.134.tgz`.
- **Включает всё из 1.0.133.** В этом выпуске — исправление 0756 и живые факты
  18.12; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

## 1.0.133

Выпуск 1.0.133 — совместимость с DSH 0.3.0-rc.3/rc.4 (откат на 0.2.2-rc.5):
0754 добавила `engines.dsh` и React 19, аудит 97 гайдов не нашёл удалённых API.
Живые факты 18.12: рестарт 09:57:26 под 1.0.132, пара 1.0.132 + 2.8.19 — 8/8,
node-check 7/7; 0752 судья с bash принял 0259; движок workflow 2.8.20 выпущен,
пара 1.0.132 + 2.8.20 — 8/8. Включает всё из 1.0.132.

- **0754 — DSH 0.3.0: `engines.dsh` и React 19.** В `package.json` добавлено
  `engines.dsh >=0.2.2-rc.5 <0.4.0`; `engines.node >=20` оставлен: DSH 0.3.0
  требует Node.js 24.22.3+ от хоста, а не от плагина. devDependencies: React
  ^19.3.1 (`react` и `react-dom`). Аудит 18.12: 97 гайдов в 8 релизах от
  v0.2.2-rc.5 до v0.3.0-rc.2 (цель 0.3.0-rc.3); удалённых API нет —
  `ctx.tools.register`, `ctx.agents.create`, `startActivation/agentPreset`,
  `session/event`, `tools/pre-execute`/`tools/post-execute`,
  `ctx.webServer.register`, `ctx.slots` сохранены. В клиенте нет удалённых
  React API, формат `window.__ModuleLoader__.load` прежний. `lib/**` не
  менялся; `dsh-0-3-0-compat` 22/22.
- **1.0.132 на живом.** Рестарт хоста 09:57:26 (18.12), в памяти 1.0.132;
  живая пара 1.0.132 + 2.8.19 — 8/8: gate 77/77 на `v1.0.132`, §9 allow,
  shadow 0, версии 2.8.19 / 2.8.19 / 1.0.132; `node-check` janitor-1 — ok 7/7;
  лог `coordination/pair-smoke-live-1132.log`.
- **0752 работает: judge с bash принял 0259.** Judge заспавнен с `agentPreset`
  и bash (сессия `c4cfdb79-b023-44d7-95dd-dbb455a0cc53`). 0259 ПРИНЯТА: status
  accepted, candidate a734b58e…, actor c4cfdb79…, независимость
  separate-session, ключ agent-judge, metadata 00f0948, факты 6a16b06;
  `task-check-acceptance` — «запись корректна».
- **Движок workflow 2.8.20 выпущен.** Тег `v2.8.20`, GitHub id 487702219;
  ассеты: `dsh-workflow-console-0.9.41.tgz` 725702,
  `subagent-workflow-2.8.20.tar.gz` 5493667, `.zip` 2933552,
  `SMOKE-v2.8.20.json`. Включает 0259 и hotfix 7fb2a8a; развёрнут в оба корня
  (2.8.20 / 2.8.20).
- **Что не проверено.** Живой стенд 0.3.0-rc.3/rc.4: панель/Playwright,
  консоль React 19, обмен, спавн, `ctx.tools.guard`; установка и рестарт хоста
  под 1.0.133; живая пара 1.0.133 + 2.8.20; 0.3.0 в боевом профиле.
- **Известные базовые падения.** `timekeeper-delivery` (2/7) и
  `timekeeper-guaranteed` (5/8) падают одинаково на базе 3345d9ea и на 1.0.133
  из-за изоляции `PG_RUNS_DIR` (0554); к 0750 не относятся.
- **Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.132 + 2.8.19 — проверка проведена.** `pair-smoke` 8/8; `gate` 77/77
  на `v1.0.132`; версии 2.8.19 / 2.8.19 / 1.0.132; shadow 0; хост 09:57:26;
  `node-check` janitor-1 — ok 7/7; 18.12 13:10.
- **Пара 1.0.132 + 2.8.20 — проверка проведена.** `pair-smoke` 8/8; `gate` 77/77
  на `v1.0.132`; версии 2.8.20 / 2.8.20 / 1.0.132; shadow 0; 18.12 13:10.
- **Пара 1.0.133 + 2.8.20 — проверка ожидается.** Запрос — 18.12.2026.
- **Тарбол:** `releases/download/v1.0.133/dsh-project-graph-1.0.133.tgz`.
- **Включает всё из 1.0.132.** В этом выпуске — исправление 0754 и живые факты
  18.12; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

## 1.0.132

Выпуск 1.0.132 отдаёт исправление 0752 (`project_graph_spawn` и
`project_graph_run` передают ребёнку явный `agentPreset` — субагентный `judge`
снова получает bash) и живые факты 18.12: 1.0.131 опубликован, установлен и
перезапущен; живая пара 1.0.131 + 2.8.19 — 8/8; 0749 не дал judge bash, 0259
пока не принята. Включает всё из 1.0.131.

- **0752 — спавн: явный agentPreset для субагента.** 1.0.131 (0749) записал
  `agentPreset` в шапку служебной сессии, но DSH наследует пресет только от
  связанного `composedPreset`-родителя; субагент `judge` снова получил 9
  инструментов без bash (child `49e33b28-…`, cwd default-workspace,
  `state: done`), приёмка 0259 не выполнена. Теперь `createSpawnTool` и
  `createRunTool` вычисляют
  `explicitPreset = plan.preset || agentPresetOf(parent)` (только при
  `provider.capabilities.agentPreset === true`) и передают его в
  `request.agentPreset` → `startActivation`; DSH монтирует пресет на `childCtx`
  (`childSessionMeta` + `applyChildComposition`): шапка ребёнка получает
  `agentPreset`, набор инструментов — bash. `plan.preset` важнее пресета
  родителя; без пресета/возможности провайдера поле не передаётся;
  `lib/index.js`, `createAgentOptions`, `agentPresetOf`, `createSpawnAgent`,
  `createHeadlessAgent` не тронуты. Тесты `spawn-preset-explicit` 6/6,
  `spawn-preset` 6/6, `spawn-agent-handle` 3/3,
  `spawn-characterization` 32/32; мутации: без явного пресета, без
  `request.agentPreset` — C1 краснеет.
- **Публикация 1.0.131.** id 487187860, ассет 1009906, HTTP 200, tag v1.0.131 на
  86e231f0; штамп 77/77; release-verify 6/6. Установлен из ассета 18.12 07:29;
  заказчик перезапустил хост 07:33:11, в памяти 1.0.131; доставка 0747 работает.
- **Critic 18.12 01:32 — done.** attempt 1, gpt-6-luna, файл
  `docs/critic/2026-12-18.md` (16 строк, «## Итог дня», без шапки и
  рассуждений); прежние замечания об ошибках обмена закрыты 0747.
- **tester-1 18.12 04:00–04:07 — fail 28/373 в окне останова.** Полный прогон
  `node tools/test.mjs` начат 04:00:36 в останове 04:00–07:00; первое падение
  BRANCH 7/10 — `model-unavailable` opencode/deepseek-v4.1-flash; точечные 0194:
  anchors 53/53, c1–c7 exit 0; после 07:00 нужен повтор. Не регрессия кода.
- **Что не проверено.** Живая пара 1.0.132 + 2.8.19; рестарт хоста под 1.0.132;
  спавн judge для 0259 с bash после 0752 (0259 пока не принята); движок workflow
  2.8.20 (0259 — run-tmp в verify/red).
- **Известные базовые падения.** `timekeeper-delivery` (2/7) и
  `timekeeper-guaranteed` (5/8) падают одинаково на базе 3345d9ea и на 1.0.132
  из-за изоляции `PG_RUNS_DIR` (0554); к 0750 не относятся.
- **Пара 1.0.131 + 2.8.18 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.131 + 2.8.19 — проверка проведена.** `pair-smoke` 8/8; `gate` 77/77
  на `v1.0.131`; версии 2.8.19 / 2.8.19 / 1.0.131; shadow 0; хост 07:33:11;
  `node-check` janitor-1 — ok 7/7; 18.12 07:41.
- **Пара 1.0.132 + 2.8.19 — проверка ожидается.** Запрос — 18.12.2026.
- **Тарбол:** `releases/download/v1.0.132/dsh-project-graph-1.0.132.tgz`.
- **Включает всё из 1.0.131.** В этом выпуске — исправление 0752 и живые факты
  18.12; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

Критерии verify/red напрямую льют `/tmp` до движка workflow 2.8.20.

## 1.0.131

Выпуск 1.0.131 отдаёт исправление 0749 (служебная сессия спавна наследует
`agentPreset` родителя — у judge снова есть bash) и исправление 0750 (таймкипер
сверяется с живой моделью координатора и уведомляет только покрывающую её запись
monitor). Живые факты 18.12: 1.0.129 и 1.0.130 закрыты живыми парами, 1.0.130
опубликован, установлен и перезапущен, доставка 0747 восстановлена; 0259 ещё не
принята. Включает всё из 1.0.130.

- **0749 — спавн: служебная сессия наследует agentPreset.** После 1.0.130
  `project_graph_spawn` в другой корень создавал служебную сессию без
  `agentPreset`; `judge` получал 9 инструментов (только `llm_memory_*`,
  `project_graph_*`, `working_directory`) без bash/read/write/edit, и приёмка 0259
  не выполнена (AgentHandle-0745 уже работал). Исправление:
  `createAgentOptions(cwd, agentPreset)` кладёт `meta.agentPreset`;
  `agentPresetOf(parent)` читает `session.header.agentPreset` →
  `parent.agentPreset` → `ctx.get('agentPresets').composedPreset(ctx)`
  (ошибки/plain-моки — пустая строка); `resolveActivationParent` передаёт пресет;
  `createSpawnAgent` в `lib/index.js` передаёт `options.agentPreset`;
  `createHeadlessAgent` не тронут; `lib/index.js` — 1487 строк. Тесты
  `spawn-preset` 6/6, `spawn-agent-handle` 3/3, `spawn-characterization` 32/32;
  мутации: без `agentPreset` в `resolveActivationParent`, без `meta.agentPreset`,
  пустой `agentPresetOf` — C1 краснеет.
- **0750 — таймкипер: живая модель координатора и одна запись monitor.**
  `timekeeperNoticesAt` больше не перебирает все записи monitor: уведомляет только
  запись, выбранную `monitorEntryForModel` для модели координатора; нет покрытия —
  ровно одно uncovered; общая запись без provider/model — как раньше. Перебор
  всех usable из 0588 отменён. Активация берёт модель живой сессии
  (`coordinatorHandle` → `agent.model.current()`), а не статический
  `node.provider/model` (fallback — статический маршрут, если живой модели нет);
  догоняющий start — только по выбранной записи. Поэтому `opencode-go` и
  `opencode` с одной моделью больше не дают двух писем и чужая модель не
  останавливается. Тесты `timekeeper-live-model` 5/5,
  `timekeeper-multi-model` 6/6, `timekeeper-dedup` 6/6, `timekeeper-modelless`
  6/6, `structure-uncovered-wide` 6/6; мутации: статический маршрут, перебор всех
  usable, без фильтра догоняющего — C1 краснеет.
- **Публикация 1.0.130.** id 486395739, ассет 1008631, HTTP 200, tag v1.0.130 на
  b3d758a1; штамп 77/77; release-verify 6/6. Установлен из ассета 18.12 00:32;
  заказчик перезапустил хост 00:56:48, в памяти 1.0.130; доставка 0747
  восстановлена (structure--178 доставлено 00:59:25).
- **Публикация 1.0.129 и живая пара (поправка).** id 486296903, ассет 1008461,
  HTTP 200, tag v1.0.129 на 8b50af88; штамп 77/77; release-verify 6/6.
  Установлен в профиль 17.12 15:05; заказчик перезапустил хост 17.12 20:36:15 —
  в памяти 1.0.129; живая пара `pair-smoke` 8/8, `gate` 77/77 на `v1.0.129`,
  версии 2.8.19 / 2.8.19 / 1.0.129, shadow 0, `node-check` janitor-1 — ok 7/7.
  В записи 1.0.130 было «живой пары 1.0.129 не было»: на момент публикации
  17.12 16:13 рестарта ещё не было; он случился в 20:36:15, поэтому 1.0.129
  закрыта живой.
- **Уборка 18.12 00:30 (на 1.0.129, scoped).** Сессий 25→24, перенесено в
  карантин 1 (6,4 МБ), субагентских 23 защищены, удалено 0, стало 24; объём
  12,9→6,5 МБ; карантин 3 записи, сверка с диском 1:1; папка `2026-12-17` —
  UTC-день; режим ЗАПИСЬ, state done, attempt 1.
- **Что не проверено.** Живая пара 1.0.131 + 2.8.19; рестарт хоста под 1.0.131;
  спавн judge для 0259 с bash после 0749 (0259 пока не принята); движок workflow
  2.8.20 (0259 — run-tmp в verify/red).
- **Известные базовые падения.** `timekeeper-delivery` (2/7) и
  `timekeeper-guaranteed` (5/8) падают одинаково на базе 3345d9ea и на 1.0.131
  из-за изоляции `PG_RUNS_DIR` (0554); к 0750 не относятся.
- **Пара 1.0.130 + 2.8.18 — отдельной проверки не ожидается.** Дата — 18.12.2026.
- **Пара 1.0.130 + 2.8.19 — проверка проведена.** `pair-smoke` 8/8; `gate` 77/77
  на `v1.0.130`; версии 2.8.19 / 2.8.19 / 1.0.130; shadow 0; хост 00:56:48;
  `node-check` janitor-1 — ok 7/7; 18.12 01:10.
- **Пара 1.0.131 + 2.8.19 — проверка ожидается.** Запрос — 18.12.2026.
- **Тарбол:** `releases/download/v1.0.131/dsh-project-graph-1.0.131.tgz`.
- **Включает всё из 1.0.130.** В этом выпуске — исправления 0749 и 0750 и живые
  факты 18.12; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

Критерии verify/red напрямую льют `/tmp` до движка workflow 2.8.20.

## 1.0.130

Выпуск 1.0.130 отдаёт исправление доставки 0747: сессия workflow, открытая в
родительском корне, снова получает письма; соседняя/чужая сессия остаётся чужой.
Живые факты 17.12: 1.0.128 прошла живую пару 8/8, 1.0.129 опубликован и
установлен в профиль, но без рестарта. Включает всё из 1.0.129.

- **0747 — щит обмена: cwd-предок корня не чужая.** После 1.0.127 доставка в
  сессию workflow, открытую в родительском корне
  `<домашний>/Documents/deepseek-harness`, падала «чужая сессия: cwd …
  вне корня …/default-workspace»: `foreignSession` проверял только cwd внутри
  root. Теперь своей считается сессия, если cwd внутри/равен root или root внутри
  cwd (cwd-предок корня); сессия соседнего/чужого корня остаётся чужой,
  неизвестный cwd — прежнее поведение; `filterSessionsByRoot` использует
  `foreignSession`. Тесты `exchange-guard-ancestor` 2/2,
  `exchange-foreign-session` 6/6; мутации: без cwd-предка и «все свои» — C1
  краснеет.
- **Публикация 1.0.129.** id 486296903, ассет 1008461, HTTP 200, tag v1.0.129 на
  8b50af88; штамп 77/77; release-verify 6/6. Установлен в профиль 17.12 15:05;
  хост процесса 14:46:16 в памяти 1.0.128 — живой пары 1.0.129 + 2.8.19 не было,
  перекрыт 1.0.130 по отсутствию рестарта.
- **Публикация 1.0.128 и живая пара.** id 485856443, ассет 1007863, HTTP 200,
  tag v1.0.128 на 44a0dd9a; штамп 77/77; release-verify 6/6. Установлен в профиль
  17.12 08:31; заказчик перезапустил хост 14:46:16, и 1.0.128 прошла живую пару:
  `pair-smoke` 8/8, `gate` 77/77 на `v1.0.128`, версии
  2.8.19 / 2.8.19 / 1.0.128, shadow 0, `node-check` janitor-1 — ok 7/7.
- **Что не проверено.** Живые пары 1.0.129 и 1.0.130 + 2.8.19; рестарт хоста под
  ними (1.0.129/1.0.130); движок workflow 2.8.20 (0259 — run-tmp в verify/red).
- **Пара 1.0.129 + 2.8.18 — отдельной проверки не ожидается.** Дата — 17.12.2026.
- **Пара 1.0.129 + 2.8.19 — проверка ожидается.** Запрос — 17.12.2026.
- **Пара 1.0.130 + 2.8.19 — проверка ожидается.** Запрос — 17.12.2026.
- **Пара 1.0.128 + 2.8.19 — проверка проведена.** `pair-smoke` 8/8; `gate` 77/77
  на `v1.0.128`; версии 2.8.19 / 2.8.19 / 1.0.128; shadow 0; хост 14:46:16;
  `node-check` janitor-1 — ok 7/7; 17.12 15:08.
- **Тарбол:** `releases/download/v1.0.130/dsh-project-graph-1.0.130.tgz`.
- **Включает всё из 1.0.129.** В этом выпуске — исправление доставки 0747 и
  живые факты 17.12; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

Критерии verify/red напрямую льют `/tmp` до движка workflow 2.8.20.

## 1.0.129

Выпуск 1.0.129 отдаёт исправление спавна 0745: DSH 0.2.2-rc.5 возвращает
AgentHandle, поэтому `createSpawnAgent` передаёт явный `sessionId` и `meta.cwd`.
Живые факты 17.12: 1.0.128 опубликован и установлен в профиль, но без рестарта —
живой пары 1.0.128 + 2.8.19 не было, выпуск перекрыт 1.0.129; последняя живая
пара — 1.0.127 + 2.8.19; уборка, окно tester-1 и Critic закрыты. Включает всё из
1.0.128.

- **0745 — спавн: AgentHandle, явный sessionId и meta.cwd.** DSH 0.2.2-rc.5
  `ctx.agents.create()` возвращает AgentHandle `{ agent, dispose }` и требует
  `sessionId`, cwd — в `meta.cwd`; прежний код передавал `{ cwd }` и читал id
  только на handle → id `''` и отказ; авто-имя `session-1` сталкивалось с
  прежними логами (`session "session-1" already exists`). `lib/spawn.js`:
  `normalizeCreatedSession` разворачивает `value.agent`, id/cwd — в
  agent/session и прежних полях, родитель — точный живой `value.agent`; plain и
  замороженный ответ сохранены; `agentSessionId` читает `value.agent.id`;
  `createAgentOptions(cwd)` → `{ sessionId: 'session-' + randomUUID(), meta: { cwd } }`.
  `lib/index.js`: `createSpawnAgent` передаёт `createAgentOptions(cwd)` и
  возвращает handle; файл 1487 строк. `spawn-agent-handle` 3/3;
  `spawn-characterization` 32/32; `spawn-parent` 7/7; мутации: без разворота
  agent, без sessionId, без meta.cwd — C1 краснеет. `createHeadlessAgent`
  (планировщик) не менялся — отдельная задача.
- **Публикация 1.0.128.** id 485856443, ассет 1007863, HTTP 200, tag v1.0.128 на
  44a0dd9a; штамп 77/77; release-verify 6/6. Установлен в профиль 17.12 08:31;
  хост процесса 17.12 07:25:13 в памяти 1.0.127 — живой пары 1.0.128 + 2.8.19 не
  было, перекрыт 1.0.129 по отсутствию рестарта.
- **Живые факты 16–17.12 (подтверждено на 1.0.127).** Последняя живая пара —
  1.0.127 + 2.8.19: `pair-smoke` 8/8, `gate` 77/77 на дереве v1.0.127, версии
  2.8.19 / 2.8.19 / 1.0.127, shadow 0, установка из ассета 1007863, `node-check`
  по janitor-1 — verdict ok, 7/7; хост 16.12 18:51:50.
- **Уборка 17.12 00:30 (0741).** Сессий 24→23, 1 в карантин (2,4 МБ),
  субагентских 21 защищены, удалено 0, стало 23 (11,9 МБ), карантин 2 записи
  (377,2 МБ), сверка 1:1.
- **tester-1 17.12 03:30 на 1.0.127 — done.** attempt 1, glm-5.3-flash,
  «Вердикт: pass · 363/363», сводка отдельными строками, лог 363/363; валидатор
  1.0.119 на живом засчитан.
- **Critic 17.12 01:32 — done.** attempt 1, gpt-6-luna, 19 строк, «## Итог дня»,
  4 раздела, без шапки и рассуждений.
- **Что не проверено.** Живые пары 1.0.128 и 1.0.129 + 2.8.19; рестарт хоста под
  1.0.128/1.0.129; движок workflow 2.8.20 (run-tmp в verify/red — прямые прогоны
  критериев пока льют `/tmp`).
- **Пара 1.0.128 + 2.8.18 — отдельной проверки не ожидается.** Дата — 17.12.2026.
- **Пара 1.0.128 + 2.8.19 — проверка ожидается.** Запрос — 17.12.2026.
- **Пара 1.0.129 + 2.8.19 — проверка ожидается.** Запрос — 17.12.2026.
- **Тарбол:** `releases/download/v1.0.129/dsh-project-graph-1.0.129.tgz`.
- **Включает всё из 1.0.128.** В этом выпуске — исправление спавна 0745;
  остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

Критерии verify/red напрямую льют `/tmp` до движка workflow 2.8.20.

## 1.0.128

Живые факты 16–17.12 на 1.0.127: выпуск опубликован, хост перезапущен, живая
пара проверена, уборка прошла scoped, окна тестера и Critic зелёные. Код плагина
не меняется: выпуск включает всё из 1.0.127.

- **Живые факты 16–17.12.** 1.0.127 опубликован: id 484789687, ассет 1007863,
  HTTP 200, tag v1.0.127 на f02d1d68; хост перезапущен 16.12 18:51:50 и в
  памяти 1.0.127; живая пара 1.0.127 + 2.8.19: 8/8, gate 77/77 на дереве
  v1.0.127, версии 2.8.19 / 2.8.19 / 1.0.127, shadow 0, установка из ассета
  1007863, `node-check` по janitor-1 — verdict ok, 7/7, скрипт
  `.../dsh-project-graph-1.0.127/tools/session-gc.mjs`; 1.0.125 и 1.0.126
  опубликованы (id 484029162 и 484309270, ассеты 1001335 и 1002760, HTTP 200),
  установлены, живого прогона не имели — перекрыты 1.0.127 по отсутствию
  рестарта; останов 17.12 04:00–07:00 для opencode/deepseek-v4.1-flash прошёл по
  уведомлению timekeeper.
- **Уборка 17.12 00:30 — первый scoped-прогон (0741).** Сессий было 24, объём
  14,3 МБ; к переносу 1; субагентских 21 — не переносятся (защищены); перенесено
  в карантин 1 (2,4 МБ); удалено 0; стало 23 (11,9 МБ); карантин — 2 записи
  (377,2 МБ); сверка с диском 1:1; режим ЗАПИСЬ, state done, attempt 1.
  Замечание о папке `2026-12-16`: день карантина считается по UTC (`dayOf` →
  `toISOString`), 17.12 00:30 MSK = 16.12 21:30 UTC — давнее намеренное
  поведение, не регрессия 0741.
- **Tester: окна 16.12 и 17.12.** tester-1 16.12 03:30 и 04:00 — error по форме
  (валидатор 1.0.119 тогда не засчитан); tester-1 17.12 03:30 на 1.0.127 — done,
  attempt 1, glm-5.3-flash: «Вердикт: pass · 363/363», сводка отдельными
  строками, лог 363/363; validateTesterVerdict → ok:true, log {tests:363,
  pass:363}; валидатор 1.0.119 на живом засчитан (0736/0739).
- **Critic: два зелёных окна подряд.** Critic 16.12 01:32 — done (промпт
  1.0.118); Critic 17.12 01:32 на 1.0.127 — done, attempt 1, gpt-6-luna; файл
  `docs/critic/2026-12-17.md`, 19 строк, `## Итог дня`, 4 раздела, без шапки и
  рассуждений; второе done-окно подряд.
- **Что не проверено.** Живая пара 1.0.128 + 2.8.19; рестарт хоста под 1.0.128;
  движок workflow 2.8.20 (run-tmp в verify/red — прямые прогоны критериев пока
  льют `/tmp`).
- **Пара 1.0.127 + 2.8.18 — отдельной проверки не ожидается.** Дата — 16.12.2026.
- **Пара 1.0.127 + 2.8.19 — проверка проведена.** `pair-smoke` 8/8; `gate` 77/77
  на дереве v1.0.127; версии 2.8.19 / 2.8.19 / 1.0.127; shadow 0; установка из
  ассета 1007863; хост перезапущен 16.12 18:51:50; `node-check` по janitor-1 —
  verdict ok, 7/7.
- **Пара 1.0.128 + 2.8.19 — проверка ожидается.** Запрос — 17.12.2026.
- **Тарбол:** `releases/download/v1.0.128/dsh-project-graph-1.0.128.tgz`.
- **Включает всё из 1.0.127.** Код плагина не меняется; в этом выпуске — живые
  факты 16–17.12, остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

Критерии verify/red напрямую льют `/tmp` до движка workflow 2.8.20.

## 1.0.127

Строгая адресация и изоляция: обмен не доставляет чужим сессиям, таймкипер пишет
только своему координатору, уборщик чистит только свой воркспейс, вердикт тестера
понимает несколько сводок. В выпуске — задания 0738, 0740, 0741 и 0739; живые
факты 16.12 — ниже, без claim о непроведённых проверках.

- **Строгая адресация: обмен, таймкипер и id сессии (0738 + 0740).**
  Причина инцидента — `String(handle.sessionId || handle.session || handle.id)`
  при объектном `.session` давала `[object Object]` всем агентам; им же уходили
  эскалации `structure--162`/`structure--165` в сессию arduino-sim `06dd96f0…`
  (подтверждено письмом `workflow--165`). 0738: `lib/exchange-guard.js` —
  `foreignSession(sessionId, root)` по cwd сессии из `session_projcache`;
  `exchange-pending-pass` при foreign пишет `skip:foreign-session` и удаляет
  запись pending; `exchange-pass` не вызывает `sendViaHandle`/`controller.prompt`
  для чужой сессии; журнал delivered пишет реальный id сессии (вместо
  `[object Object]`/root); `sessionIdOf` из `exchange-ack` — в группировке и
  handle. `exchange-foreign-session` 6/6; мутации 5/6, 5/6, 5/6. 0740:
  `lib/session-address.js` (`addressIdOf`/`isValidAddressId`/`belongsToRoot`:
  cwd известен → внутри root; cwd нет → activity/presenceOk; иначе false);
  `lib/exchange-ack.js` не менялся; `sessionIdOf` вместо строкового id в
  scheduler, exchange-watch, exchange-presence, exchange-pending-pass,
  exchange-archive, digest, index; `coordinatorHandle` — все 7 путей через
  `belongsToRoot` + валидный id, presence сверяет `sessionId === addressIdOf`,
  remembered с невалидным id забывается, валидная память per-root принимается
  как presenceOk (но известный чужой cwd отвергается); `timekeeper-activate` —
  `refusalOf` перед `deliverToHandle` в runNotice и deliverLate. `session-address`
  6/6, `timekeeper-idle-target` 5/5. Найдено: в `timekeeper-target.json`
  (default-workspace-2ea496c2, dsh-project-graph-3b14d836, arduino-sim-4fc329b2)
  хранился `sessionId: "[object Object]"` (запись 09:00:04); сессия workflow
  95940d1f не получила «останов включён с 09:00», хотя timekeeper-log писал
  deliveredVia session.
- **Уборщик чистит только свой воркспейс (0741).** Scoped-план/apply/карантин:
  `lib/janitor-scope.js` — `projectKey`, копия DSH-кодирования (сепараторы → «-»,
  прочие символы → `~XXXX`, `--slug--`); `janitor-run` передаёт
  `DSH_WORKSPACE_ROOT=path.resolve(root)`; `session-gc.mjs` — scope = env или
  `process.cwd()`, всегда, глобального режима нет; `collectPlan` при scope
  читает только `<home>/sessions/<key>`, readTrash/purge — только `<day>/<key>`;
  applyPlan с scope отвергает чужой move (`foreign-workspace`) и чистит только
  свой key. `janitor-workspace-scope` 7/7; мутации 4/7, 6/7, 5/7. Живой факт:
  janitor-1 (default-workspace) 16.12 00:30 насчитал 774 сессии / 461,2 МБ,
  тогда как в его каталоге 24 сессии (dsh-project-graph 612, arduino-sim 28,
  tv-calculator 27).
- **Вердикт тестера при нескольких сводках (0739).** `lib/tester-verdict.js`:
  `logSummaries` — все пары tests/pass по порядку (inline ℹ-цитаты; драйвер
  `TESTS FAILED: K из M` → tests=M, pass=M-K; plain — фолбэк);
  `validateTesterVerdict` принимает вердикт при совпадении ХОТЯ БЫ с одной парой
  (`check.log` = совпавшая), иначе ошибка с числами вердикта и всех сводок;
  голый fail требует сводку; `parseLogSummary` — прежнее «последнее вхождение».
  Промпт: «Сводка в отчёте — только итогового полного прогона; строки ℹ точечных
  прогонов в отчёт не включай; если полный прогон идёт через драйвер и печатает
  «TESTS FAILED: K из M» — приведи эту строку дословно». `lib/scheduler.js` 1877
  строк. `tester-verdict-multi-run` 8/8; мутации 6/8, 5/8, 7/8.
- **Живые факты 16.12.** 1.0.125 опубликован (id 484029162, ассет 1001335,
  HTTP 200, tag v1.0.125 на ff43520f); 1.0.126 опубликован (id 484309270, ассет
  1002760, HTTP 200, tag v1.0.126 на 520772a2); 1.0.126 установлен в профиль,
  хост в памяти 1.0.124 (процесс 16.12 00:45:40) — живая пара 1.0.125/1.0.126
  ждёт рестарта; последняя живая пара — 1.0.124 + 2.8.19 (8/8, gate 77/77 на
  v1.0.124, ассет 1001243, хост 00:02:32, node-check 7/7); первая реальная
  уборка 16.12 00:30 — режим ЗАПИСЬ, state done, 774 сессии, 461,2 МБ, к переносу
  0, перенесено 0, удалено 0, стало 774 (тогда без scope); Critic 01:32 done
  (промпт 1.0.118 на живом); tester-1 03:30 и 04:00 — error по форме (п. 0736/0739),
  числа верны; «валидатор 1.0.119 на живом пока не засчитан — ждём окно done с
  совпавшими числами».
- **Что не проверено.** Живые пары 1.0.125, 1.0.126, 1.0.127; окно `tester-1` до
  `done`; отчёт уборщика 17.12 00:30 (scoped, со строкой защищённых
  субагентских); движок workflow 2.8.20 (run-tmp в verify/red); рестарт хоста
  под 1.0.126/1.0.127.
- **Пара 1.0.126 + 2.8.18 — отдельной проверки не ожидается.** Дата — 16.12.2026.
- **Пара 1.0.126 + 2.8.19 — проверка ожидается.** Запрос — 16.12.2026.
- **Пара 1.0.127 + 2.8.19 — проверка ожидается.** Запрос — 16.12.2026.
- **Тарбол:** `releases/download/v1.0.127/dsh-project-graph-1.0.127.tgz`.
- **Включает всё из 1.0.126.** В этом выпуске задания 0738, 0740, 0741 и 0739;
  остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

Критерии verify/red напрямую льют `/tmp` до движка workflow 2.8.20.

## 1.0.126

Вердикт тестера больше не зависит от оформления цитаты сводки: inline-цитата и
отдельная строка понимаются одинаково. `parseLogSummary` читает `ℹ tests`/`ℹ pass`
внутри строки и сводку драйвера, `parseVerdict` принимает голый fail, а отчёт
начинается с чистой строки вердикта. Notes честно фиксируют оба окна `tester-1`
16.12: ошибки по форме при верных числах — и что валидатор 1.0.119 ещё не засчитан.

- **Вердикт тестера: цитаты в строке, сводка драйвера, чистая строка вердикта (0736).**
  `lib/tester-verdict.js`: `parseLogSummary` находит `ℹ tests N` и `ℹ pass M` в любом
  месте строки (в бэктиках или внутри фразы), берёт последнее вхождение; строки `#`
  игнорируются. Строка драйвера «TESTS FAILED: K из M» даёт tests=M и pass=M-K
  (25 из 358 → tests 358, pass 333), если ℹ-цитат нет; при ℹ-цитатах приоритет у них;
  plain-строки — фолбэк. `parseVerdict`: голый fail принят (цитата сводки
  обязательна); `fail · 333/358` — ok; `fail · 25/358` при драйвере 25 из 358 —
  отказ расхождения (pass 333); голый pass — нет вердикта. `lib/report-body.js`:
  граница — строка ЦЕЛИКОМ вердикт (метка-целиком → голая-целиком → префиксный
  фолбэк). `lib/scheduler.js` (1877 строк): промпт тестера — строка вердикта
  отдельная, после неё в строке ничего; для полного прогона драйвером привести его
  строку дословно, ℹ последнего набора за итог не выдавать. Стражи
  `tester-verdict-inline` 12/12, `tester-verdict` 12/12, `report-body` 8/8,
  `report-body-verdict-label` 7/7; мутации 8 из 12, 11 из 12, 9 из 12.
- **Оба окна tester-1 16.12 — честно.** Окно 03:30 (письмо `workflow--163`):
  `state: error` — «в отчёте нет строк сводки лога»: тестер процитировал `ℹ tests 363`
  и `ℹ pass 363` внутри фразы, числа верны (363/363, fail 0); форма файла — вердикт
  первой строкой, без шапки. Окно 04:00: `state: error` — файл начинался с
  «Verdict: fail. <рассуждения>», 11 строк рассуждений (файл 39 строк), чистый
  `fail` на 12-й строке; после 0736 граница — 12-я строка (чистый `fail`). Полный
  прогон exit 1, 7m42s,
  «TESTS FAILED: 25 из 358», первое падение «ветка: уровень за уровнем…» —
  `model-unavailable`; точечные 0194 c1–c7 и anchors 53/53 — exit 0; последний
  ℹ-блок 4/4. Валидатор 1.0.119 на живом пока не засчитан — ждём окно `done` с
  совпавшими числами.
- **Critic 01:32 — done.** промпт 1.0.118 проверен на живом: `state: done`, attempt 1,
  `docs/critic/2026-12-16.md` с «## Итог дня», четыре раздела, без шапки и
  рассуждений (подробности — в 1.0.125).
- **Первая уборка 00:30.** `state: done`, режим ЗАПИСЬ: 774 сессии, 461,2 МБ; к переносу
  по сроку 0, перенесено 0, удалено 0; стало 774; карантин хранит 1 (2026-12-11).
- **Живая пара 1.0.124 + 2.8.19 — итоги проверки.** `pair-smoke` — 8/8, `gate` — 77/77
  на дереве `v1.0.124`; версии 2.8.19 / 2.8.19 / 1.0.124; shadow 0; ассет 1001243;
  хост 16.12 00:02:32; `node-check` — ok 7/7. Первая попытка 00:04 — 3/8:
  перезагрузка стёрла worktree, не дефект продукта.
- **Что не проверено.** Окно `tester-1` до `done`; живая пара 1.0.125 и 1.0.126; отчёт
  уборщика 17.12 00:30 со строкой защищённых (0734).
- **Пара 1.0.125 + 2.8.18 — отдельной проверки не ожидается.** Дата — 16.12.2026.
- **Пара 1.0.125 + 2.8.19 — проверка ожидается.** Запрос — 16.12.2026.
- **Пара 1.0.126 + 2.8.19 — проверка ожидается.** Запрос — 16.12.2026.
- **Тарбол:** `releases/download/v1.0.126/dsh-project-graph-1.0.126.tgz`.
- **Включает всё из 1.0.125.** В этом выпуске задание 0736 — вердикт тестера и
  честные окна; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

Критерии verify/red напрямую льют `/tmp` до движка workflow 2.8.20.

## 1.0.125

Строка о защищённых субагентских снова в отчёте уборщика — и на встроенном
скрипте. Notes фиксируют первые живые факты рабочего режима: живую пару
1.0.124 + 2.8.19, первую реальную уборку и Critic с промптом 1.0.118.

- **Строка о защищённых субагентских — и на встроенном скрипте (0734).**
  В отчёте уборщика строка печатается и на встроенном скрипте: если
  `archive.subagentDue > 0` — «субагентских по сроку: N — не переносятся
  (защищены)»; иначе, если `sessions.subagent > 0` — «субагентских: N — не
  переносятся (защищены)» без «по сроку»; иначе строки нет. Старый
  counts-тест обновлён по существу. Стражи `janitor-report-subagent-line` —
  5/5, `janitor-report-counts` — 4/4. Мутации: 4/5, 4/5 и 3/4.
- **Первая реальная уборка (16.12 00:30).** Отчёт уборщика: режим ЗАПИСЬ,
  `state: done`: 774 сессии, 461,2 МБ, к переносу по сроку 0, перенесено в
  карантин 0 (0,0 МБ), удалено из карантина 0, сессий стало 774; сухой прогон
  и диск сходятся; карантин хранит 1 запись (2026-12-11, 5 дней — меньше 7/14).
- **Пара 1.0.124 + 2.8.19 — проверка проведена.** Живая пара 1.0.124 +
  2.8.19: проба `pair-smoke` — 8/8; `gate` — 77/77 на дереве тега `v1.0.124`;
  версии 2.8.19 / 2.8.19 / 1.0.124; shadow 0 расхождений; установка из ассета
  1001243; хост 16.12 00:02:32 (после перезагрузки машины в 00:01:51);
  `node-check` по `janitor-1` — `verdict: ok`, 7/7. Первая попытка
  `pair-smoke` в 00:04 упала 3/8 — перезагрузка стёрла `/tmp/pair-st-1124`,
  worktree пары исчез; после пересоздания — 8/8, не дефект продукта.
- **Critic 01:32 — промпт 1.0.118 проверен на живом.** `state: done`,
  attempt 1, отчёт `docs/critic/2026-12-16.md` начинается с «## Итог дня»,
  шапки письма нет, ровно четыре раздела, рассуждений нет.
- **Пара 1.0.124 + 2.8.18 — отдельной проверки не ожидается.** Дата — 16.12.2026.
- **Пара 1.0.125 + 2.8.19 — проверка ожидается.** Запрос — 16.12.2026.
- **Что не проверено.** Остаётся живая пара 1.0.125; `tester-1` 03:30 —
  валидатор 1.0.119 и формат файла тестера.
- **Тарбол:** `releases/download/v1.0.125/dsh-project-graph-1.0.125.tgz`.
- **Включает всё из 1.0.124.** В этом выпуске задание 0734 — строка о
  защищённых субагентских на встроенном скрипте; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

Критерии verify/red напрямую льют `/tmp` до движка workflow 2.8.20.

## 1.0.124

Полный прогон тестов больше не оставляет мусор в `/tmp`: один каталог прогона
на запуск, `TMPDIR` и его спутники — детям, уборка на всех путях выхода. Notes
честно называют остаток прямых запусков критериев и слепую зону стража.

- **Тесты не мусорят в /tmp (0731).** `tools/test.mjs` создаёт один каталог
  прогона `pg-test-run-*` до любых spawn, выставляет `TMPDIR, TEMP, TMP` в
  `process.env` и передаёт их наборам и детям (`PG_RUNS_DIR` детей и outFile
  `task-regress` — внутри каталога прогона); чистит в `finally`, на
  `SIGINT`/`SIGTERM` (коды 130/143) и в `process.on('exit')`; `--help` каталог
  не создаёт; вывод, коды и allowlist не изменены. Страж
  `test/test-run-tmp.test.mjs` — 8 из 8: минимальный репозиторий и набор с
  `mkdtemp(os.tmpdir())` и `process.exit(1)` дают во внешнем `TMPDIR`
  0 каталогов, а код падения не потерян (exit ≠ 0); зелёный набор — 0 каталогов
  и exit 0. Мутации: убрать чистку — 6 из 8; не выставлять `TMPDIR` детям —
  6 из 8.
- **Остаток и кто его закроет.** Критерии `task-verify`/`task-red` запускают
  тесты напрямую, не через `tools/test.mjs`, поэтому каталоги `pg-api-*` и
  `dsh-graph-*` при verify ещё создаются. Закрытие — на уровне `workflow`:
  `TMPDIR`/каталог прогона на критерий; запрос отправлен; остаётся слепая зона
  стража: дети без `TMPDIR` вовсе — утечка уходит в настоящий `/tmp`.
- **Живой janitor-1.** `plugin:session-gc`, `dryRun: false`, сроки 14/7/14/7,
  расписание 00:30; `verdict: ok`, 7/7. Прогон без записи: 739 сессий,
  621 субагентская, 440 930 900 байт, к переносу 0, перенесено 0.
  **Уборка 15.12 00:30 не состоялась** — окон не было, хост стартовал 06:48;
  первая реальная уборка ожидается в следующее окно с живым хостом.
- **Пара 1.0.123 + 2.8.18 — отдельной проверки не ожидается.** Дата — 15.12.2026.
- **Пара 1.0.123 + 2.8.19 — проверка ожидается.** Запрос — 15.12.2026.
- **Что не проверено.** Остаётся живая пара 1.0.123; первая реальная уборка
  (запись); промпт 1.0.118 и валидатор 1.0.119 на живом (окна 15.12).
- **Тарбол:** `releases/download/v1.0.124/dsh-project-graph-1.0.124.tgz`.
- **Включает всё из 1.0.123.** В этом выпуске задание 0731 — один каталог
  прогона и чистое завершение; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

## 1.0.123

Факт пары больше не собирается по всему разделу: он засчитывается только
блоком, где числа и тег своей пары стоят вместе. Notes фиксируют живую пару
1.0.122 + 2.8.19 и живой janitor-1; что не проверено — названо честно.

- **Пара закрывается только своими числами (0729).** Факт пары — это блок
  (пункт или абзац), где одновременно стоят `pair-smoke` со счётом, `gate`
  со счётом и тег `v<previous>`. Чужие числа и чужой тег из соседних пунктов
  claim больше не закрывают: claim «проверка проведена» без такого блока
  даёт fail «проверка проведена без чисел своего тега». Стражи `pair-facts` —
  9/9, `pair-facts-binding` — 6/6. Мутации: поиск по всему разделу — 5/6
  (краснеет C1), блок без своего тега — 4/6.
- **Пара 1.0.122 + 2.8.19 — проверка проведена.** Живая пара: проба
  `pair-smoke` — 8/8; `gate` — 77/77 на дереве тега `v1.0.122`; версии
  2.8.19 / 2.8.19 / 1.0.122; shadow 0 расхождений; установка из ассета
  999446; хост 14.12 18:27:09; `node-check` по `janitor-1` — `verdict: ok`,
  7/7, скрипт разрешается из каталога плагина по стабильной ссылке; живой
  `janitor-1` в рабочем режиме (`plugin:session-gc`, `deleteDays 14`,
  `dryRun: false`, 00:30). Дата проверки — 14.12.2026.
- **Живой janitor-1 без записи.** 739 сессий, 621 субагентская,
  440 930 900 байт, к переносу 0, перенесено 0.
- **Пара 1.0.122 + 2.8.18 — отдельной проверки не ожидается.** Дата — 14.12.2026.
- **Пара 1.0.123 + 2.8.19 — проверка ожидается.** Запрос — 14.12.2026.
- **Что не проверено.** Первая реальная уборка 15.12 00:30 (запись, перенос,
  удаление) и отчёт после неё; промпт 1.0.118 и валидатор 1.0.119 на живом
  (окна 15.12).
- **Тарбол:** `releases/download/v1.0.123/dsh-project-graph-1.0.123.tgz`.
- **Включает всё из 1.0.122.** В этом выпуске задание 0729 — привязка факта
  пары к блоку своего тега; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

Счёт пары привязан к блоку, но не к строкам `pair-smoke`/`gate` (следующая
итерация).

## 1.0.122

Уборщик переведён в рабочий режим, и настройка на старую копию скрипта вне
плагина больше не проходит проверку. Это и был корень жалобы «уборщик не
работает»: живой janitor-1 указывал на копию, которую `node-check` считал
рабочей.

- **Уборщик в рабочем режиме (0725).** `node-check` даёт `fail` с кодом
  `janitor-script-legacy`, если узел указывает на устаревшую копию скрипта вне
  плагина в каталоге `tools`; fix — `plugin:session-gc`; свои скрипты с другим
  именем допустимы, путь с версией плагина — `warn`. `--apply` передаётся только
  при `deleteDays > 0` и `dryRun: false`. Рабочее применение (локально) переносит
  только положенное: активные, субагентские и свежие сессии защищены, а повторный
  прогон — no-op. Все шесть параметров узла и расписание сохраняются и
  перечитываются через API. Стражи `janitor-stale-script` — 7/7,
  `janitor-live-mode` — 4/4.
- **Живой janitor-1 переведён в рабочий режим.** `script: plugin:session-gc`,
  `dryRun: false`, сроки 14/7/14/7, расписание 00:30 Europe/Moscow; `node-check` —
  `verdict: ok`, 7/7. Прогон без записи: 739 сессий,
  621 субагентская,
  440 930 900 байт,
  к переносу 0 по сроку,
  перенесено 0.
  До правки узел указывал на копию 11.12 — теперь это fail.
- **Пара 1.0.121 + 2.8.19 — проверка проведена.** Пара 1.0.121 + 2.8.18 — отдельной проверки не ожидается. Дата проверки — 14.12.2026.
- **Пара 1.0.122 + 2.8.19 — проверка ожидается.** Запрос — 14.12.2026.
- **Живая пара 1.0.121 + 2.8.19: числа.** Проба `pair-smoke` — все проверки,
  8/8;
  gate
  77/77 на дереве тега `v1.0.121`;
  версии 2.8.19 / 2.8.19 / 1.0.121;
  shadow
  0 расхождений;
  ассет
  998566;
  `node-check` по `janitor-1` — `verdict: ok`;
  хост 14.12 15:30:34;
  `writeTesterReport` на установленном 1.0.121 пишет файл с вердикта —
  первая строка «Вердикт: fail», рассуждения отрезаны;
  расписание уборщика
  10:30
  сохранено и перечитано, затем восстановлено
  00:30.
- **Что не проверено.** Первая живая запись уборщика по расписанию (00:30) и
  проверка отчёта после неё; промпт 1.0.118 и валидатор 1.0.119 на живом —
  окна 15.12.
- **Тарбол:** `releases/download/v1.0.122/dsh-project-graph-1.0.122.tgz`.
- **Включает всё из 1.0.121.** В этом выпуске задание 0725 — уборщик в рабочем
  режиме и сторож устаревшей копии скрипта; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

## 1.0.121

Отчёт тестера начинается с вердикта: в файл попадает тело ответа, а рассуждения
модели до первой строки вердикта — нет. Граница отчёта выбирается по метке
«Вердикт:», а не по первой голой строке `pass`/`fail`.

- **Отчёт тестера начинается с вердикта (0722).** `writeTesterReport` больше не
  пишет ответ модели как есть: в файл попадает тело отчёта, а рассуждения до
  первой строки вердикта не пишутся. Индикаторы отчёта — «Первая строка —
  вердикт», «без рассуждений». Текст без вердикта не теряется: он пишется
  целиком с причиной `verdict-not-found`; пустой ответ даёт `empty`. Стражи
  `report-body` — 8/8, `scheduler` — 38/38.
- **Граница отчёта — по метке «Вердикт:» (0723).** Метка «Вердикт:/Verdict:»
  приоритетна по всему тексту; голая строка `pass`/`fail` — только запасной
  путь, когда метки нет. Живой пример `docs/tester/2026-12-14.md`: голый `fail`
  в цитате черновика на 13-й строке не становится границей, настоящая метка
  «**Вердикт: fail**» на 39-й — становится, `stripped: 6140`. Новый страж
  `report-body-verdict-label` — 4/4. Сама запись следующего планового отчёта ещё
  не проверена живьём — проверена только функция на живых строках.
- **Прибор: что проверено, что нет.** Проверено стражами и чтением
  живого файла `docs/tester/2026-12-14.md` (граница на 39-й строке,
  `stripped: 6140`; файл не переписывался). **Что не проверено:** фактическая
  запись планового отчёта через планировщик; живая пара 1.0.120 + 2.8.19 (ждала
  рестарта); промпт 1.0.118 и валидатор 1.0.119 на живом — ночные окна были
  `error` «нет живого агента».
- **Живой отчёт уборщика (1.0.117 на живом).** `janitor-1` 14.12 00:30:
  714 сессий,
  431,7 МБ;
  к переносу по сроку 0;
  субагентских по сроку 94 — не переносятся (защищены);
  перенесено/удалено 0/0;
  файл без шапки, первая строка — «режим: отчёт».
- **Пара 1.0.120 + 2.8.19 — проверка ожидается.** Пара 1.0.120 + 2.8.18 — отдельной проверки не ожидается. Запрос — 14.12.2026.
- **Пара 1.0.121 + 2.8.19 — проверка ожидается.** Запрос — 14.12.2026.
- **Тарбол:** `releases/download/v1.0.121/dsh-project-graph-1.0.121.tgz`.
- **Включает всё из 1.0.120.** В этом выпуске задания 0722 (отчёт начинается с
  вердикта) и 0723 (граница по метке вердикта); остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

`dryRun` у `janitor-1` — решение заказчика.

## 1.0.120

Три вещи этой ночи: расписание уборщика сохраняется, стык панели и сервера
проверяется машиной, а бюджет проверок `api` приведён к одному источнику.

- **Расписание уборщика сохраняется (0717).** Поле времени больше не теряется:
  панель показывает время у уборщика так же, как у остальных узлов. `saveSchedule`
  создаёт и обновляет расписание для класса `janitor`, `addNode` даёт дефолт
  09:00, а прочие узлы без расписания по-прежнему получают 409. Страж
  `schedule-janitor` — 6/6 (критик, тестировщик, уборщик); проверено end-to-end
  по HTTP.
- **Стык панели и сервера проверяется машиной (0718).** `panel-server-contract` —
  5/5: для всех трёх классов расписания сервер принимает значение и пишет его,
  неизвестная роль отвергается, а круговая карточка уборщика (`plugin:session-gc`
  + сроки + `dryRun` + время) перечитывается без потерь. При расхождении
  сообщение называет оба конца — `withSchedule` в панели и `saveSchedule` на
  сервере.
- **Бюджет проверок `api` — один источник (0719).** Числа `EXPECTED_PASSED` и
  `EXPECTED_TOTAL` объявлены только в `api-red-budget` — 249/249; потребитель
  `api-default-consumes` читает их оттуда, а страж `api-budget-single-source` не
  даёт завести второй экземпляр. Отчёт тестера 14.12 с выдуманным «ждём 248»
  после этого краснеть не должен.
- **Живой отчёт уборщика (1.0.117 на живом).** `janitor-1` 14.12 00:30:
  714 сессий,
  431,7 МБ;
  к переносу по сроку 0;
  субагентских по сроку 94 — не переносятся (защищены);
  перенесено/удалено 0/0;
  файл без шапки, первая строка — «режим: отчёт».
- **Ночные окна 14.12 — условие эксплуатации, не дефект выпуска.** `Critic`
  01:32 и `tester-1` 03:30 закрылись `error` «нет живого агента в воркспейсе»;
  модели не запускались, окон не было, отчётов этих окон нет. Проверки промптов
  1.0.118 и валидатора 1.0.119 переносятся на окно с живой сессией.
- **Пара 1.0.119 + 2.8.19 — проверена на живом хосте:** все восемь проверок —
  8/8;
  77 из 77 на дереве тега `v1.0.119`;
  версии 2.8.19 / 2.8.19 / 1.0.119;
  дата проверки — 13.12.2026, хост 07:43:42;
  shadow
  0 расхождений; установка из ассета 996185; `node-check` по `janitor-1` —
  `verdict: ok` (6/6).
- **Пара 1.0.119 + 2.8.18 — отдельной проверки не ожидается.** Запрос — 14.12.2026.
- **Пара 1.0.120 + 2.8.19 — проверка ожидается.** Запрос — 14.12.2026.
- **Тарбол:** `releases/download/v1.0.120/dsh-project-graph-1.0.120.tgz`.
- **Включает всё из 1.0.119.** В этом выпуске задания 0717 (расписание
  уборщика), 0718 (стык панели и сервера) и 0719 (один источник бюджета `api`);
  остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

7 стэшей отменённых попыток остаются в рабочем дереве — убрать после сверки.

14.12: рассуждения модели попадают в файл отчёта тестера (первая строка не
вердикт) — чинится в 1.0.121.

## 1.0.119

Вердикт тестера принимается только с цитатой сводки лога, а цель уборки
считается по календарному дню плана; бюджет проверок api приведён к факту.

- **Вердикт тестера — только из сводки лога (0712).** Число в вердикте больше не
  берётся на глаз: оно читается из строк сводки лога полного прогона — `ℹ tests N`
  и `ℹ pass M`; из нескольких блоков берётся последний, а `#`-строки вложенного
  TAP игнорируются. В отчёте обязательны обе цитаты — `ℹ tests` и `ℹ pass`: кто не
  привёл их дословно, тот вердикта не получил. При расхождении «X/Y» с логом окно
  закрывается **красным** с причиной «вердикт тестера не сходится с логом», но файл
  и письмо остаются с исходным текстом — человек видит и число, и причину.
  Промпт тестера требует цитировать сводку и запрещает считать самому: «сам не
  считай», «числа не выдумывай».
- **Календарная цель уборки (0712).** День карантина фиксируется в плане
  (`plan.day`), `applyPlan` проверяет цель переноса по нему, а не по своим часам, и
  CLI передаёт в применение тот же момент, что и в построение плана. Перенос
  работает и через полночь; подложный день (`..`, абсолютный путь) не расширяет
  корень карантина.
- **Бюджет проверок `api` — 249, дефект вердикта закрыт.** Набор `api.test` даёт
  249 проверок вместо 248 — бюджет поднят осознанно и записан в одном месте (0713).
  Дефект той же ночи: окно `tester-1` 13.12 03:30 закрылось вердиктом «pass · 60/60»,
  а в логе полного прогона стояло 363/363 — число выдумано; закрыто валидатором и
  требованием цитаты сводки. Числа — на отдельных строках:
  в логе полного прогона: 363/363;
  в вердикте тестера: 60/60.
- **Пара 1.0.118 + 2.8.18 — отдельной проверки не ожидается.** Запрос — 13.12.2026.
- **Пара 1.0.119 + 2.8.19 — проверка ожидается.** Запрос — 13.12.2026.
- **Тарбол:** `releases/download/v1.0.119/dsh-project-graph-1.0.119.tgz`.
- **Включает всё из 1.0.118.** В этом выпуске задания 0712 (вердикт из лога, день
  цели уборки) и 0713 (бюджет проверок api); остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

## 1.0.118

Отчёт планового узла уходит только текстом ответа: инструменты отправки его
больше не подменяют.

- **Отчёт планового узла — только текст ответа (0708).** Критик получает жёсткий
  блок первым абзацем и повтор в конце: «ОТЧЁТ — ЭТО ТОЛЬКО ТЕКСТ ТВОЕГО ОТВЕТА»;
  вызов `send_message` и любых инструментов отправки закрывает окно красным
  (error), даже если сам отчёт идеален. Первая строка ответа — `## Итог дня`,
  далее ровно четыре раздела в заданном порядке; пустой раздел — «нет данных»;
  «Не выводи рассуждения», планы и черновики («Let me…», «I must…»): ответ —
  только отчёт. У общего строителя (тестер, уборщик) — только запрет отправки и
  первая строка-результат, каркас критика к нему не протекает (0687).
- **Пара 1.0.117 + 2.8.18 — отдельной проверки не ожидается.** Живой проверки
  1.0.117 пока не было: рестарт после установки ожидается. Запрос — 13.12.2026.
- **Пара 1.0.118 + 2.8.19 — проверка ожидается.** Запрос — 13.12.2026.
- **Тарбол:** `releases/download/v1.0.118/dsh-project-graph-1.0.118.tgz`.
- **Включает всё из 1.0.117.** В этом выпуске одно задание — 0708; остальное —
  прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

Три стэша прошлых попыток (0704, 0707, 0690) остаются в рабочем дереве — убрать
после сверки.

## 1.0.117

Отчёт планового узла начинается с результата — и в файле, а отчёт уборки честно
разделяет переносимых и защищённых.

- **Отчёт узла начинается с результата — и в файле (0705).** Шапка письма
  From/To/Date/Thread/Status/Subject остаётся только в письме доставки: файл
  `docs/<роль>/<день>.md` начинается с результата прогона, шапка в него не
  переносится. Правило одно для janitor, tester и critic.
- **Отчёт уборки показывает защищённых отдельно (0705).** Сводка уборки печатает
  «к переносу по сроку: 0» и «субагентских по сроку: 90 — не переносятся
  (защищены)»: переносимые и защищённые видны раздельно, защита не растворяется в
  общем остатке. Заодно удалена мёртвая ручка `GET /api/janitor-default`, а время
  в `collectPlan` приводится строгим моментом.
- **Первый плановый прогон уборщика janitor-1 (13.12.2026, 00:30, `dryRun: true`):**
  записей в хранилище не появилось.
  было сессий: 672;
  субагентских: 554;
  к переносу по сроку: 0;
  субагентских по сроку: 90 — не переносятся (защищены);
  перенесено/удалено: 0/0;
  сверка с независимым прогоном скрипта — 1:1.
- **Пара 1.0.116 + 2.8.19 — отдельной проверки не ожидается.** Пара 1.0.116 + 2.8.18 — тоже
  не ожидается: 1.0.116 отдельно не проверяется, живой прогон перенесён на 1.0.117;
  запрос — 12.12.2026.
- **Пара 1.0.117 + 2.8.19 — проверка ожидается.** Запрос — 13.12.2026.
- **Тарбол:** `releases/download/v1.0.117/dsh-project-graph-1.0.117.tgz`.
- **Включает всё из 1.0.116.** В этом выпуске одно задание — 0705; остальное —
  прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 212 строк при норме 1000; план
нарезки — документ 0674. Исторический `release-notes-accuracy` остаётся красным:
915 строк против 965 фактических.

## 1.0.116

Скрипт уборки больше не зависит от версии плагина, а время применения берётся только из входа.

- **Скрипт уборки: стабильная ссылка вместо версионного пути (0702).** В конфиге узла
  допускается `plugin:session-gc`: панель подставляет именно ссылку, а не абсолютный путь с
  версией. При каждом запуске ссылка разрешается по текущему каталогу плагина, поэтому
  обновление плагина не ломает карточку узла. `node-check` предупреждает о сохранённых
  абсолютных путях с версией: сохранённый версионный путь после обновления становится
  мёртвым. Подложное время из плана (`plan.now`) больше не влияет на уборку: время
  применения берётся только из явного входа.
- **Пара 1.0.115 + 2.8.19 — проверена на живом хосте:** все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.115`;
  версии 2.8.19 / 2.8.19 / 1.0.115; дата проверки — 12.12.2026, хост 20:19:21;
  shadow
  0 расхождений.
- **Установка из ассета 990211:** 1.0.115 поставлена из опубликованного ассета; ассет 990211 —
  тарбол из раздела «Тарбол».
- **Живая проверка окна уборщика:** встроенный путь из каталога плагина
  (`GET /api/janitor-default`) подставляется в пустое поле; расписание и путь
  не теряются при сохранении и перечитывании узла; `node-check` — `verdict: ok`.
- **1.0.114 — установлена, живой прогон не проводился, перекрыта 1.0.115** (12.12.2026).
- **Пара 1.0.115 + 2.8.18 — отдельной проверки не ожидается:** 1.0.115 проверена сразу на
  2.8.19, числа выше; запрос — 12.12.2026.
- **Пара 1.0.116 + 2.8.19 — проверка ожидается.** Запрос — 12.12.2026.
- **Тарбол:** `releases/download/v1.0.116/dsh-project-graph-1.0.116.tgz`.
- **Включает всё из 1.0.115.** В этом выпуске одно задание — 0702; остальное — прошлый
  выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 222 строки при норме 1000; план нарезки —
документ 0674. Исторический `release-notes-accuracy` остаётся красным: 915 строк
против 965 фактических.

Две низкие находки уборки — мёртвая ручка `/api/janitor-default` и `Number()` в
`collectPlan` — закрываются следующим патчем.

## 1.0.115

Скрипт уборки сессий поставляется вместе с плагином и защищает данные при уборке.

- **Скрипт уборки сессий — часть плагина (0696).** Модуль уборки `lib/janitor-gc.js` и его CLI
  `tools/session-gc.mjs` входят в поставку — и в список `files` пакета, и в публикуемый список;
  встроенный путь ищется сначала в каталоге установленного плагина, затем во внешних местах.
  Логика защищает данные: субагентские сессии не переносятся и не удаляются никогда, неархивные
  не переносятся, активные (свежий замок, недавняя запись, текущая сессия) не трогаются; карантин
  чистится только по сроку и только каталоги-даты. Аргументы `--prune` и `--home` удалены из кода.
- **Защита уборки не берётся из плана (0698, 0699, 0700).** `applyPlan` перечитывает реестр
  архивных с диска, сам считает возраст дня карантина, обходит содержимое дня перед удалением,
  проверяет цель переноса на принадлежность карантину, а источник — только внутри хранилища;
  срок хранения и текущая сессия берутся только из явного входа применения. Защита пересчитана
  отдельными атакующими стражами: подложный план (`archivedIds`, `quarantineDays`), подложные
  идентификаторы, подложные даты.
- **Пара 1.0.113 + 2.8.19 — проверена на живом хосте:** все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.113`;
  версии 2.8.19 / 2.8.19 / 1.0.113; дата проверки — 12.12.2026, хост 08:17:25;
  shadow
  0 расхождений.
- **Установка из ассета 977377:** 1.0.113 поставлена из опубликованного ассета.
- **Пара 1.0.114 + 2.8.18 — отдельной проверки не ожидается:** 2.8.18 отдельно не проверяется;
  запрос — 12.12.2026.
- **Пара 1.0.115 + 2.8.19 — проверка ожидается.** Запрос — 12.12.2026.
- **Тарбол:** `releases/download/v1.0.115/dsh-project-graph-1.0.115.tgz`.
- **Включает всё из 1.0.114.** В этом выпуске четыре задания — 0696, 0698, 0699, 0700; остальное —
  прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 222 строки при норме 1000; план нарезки —
документ 0674. Исторический `release-notes-accuracy` остаётся красным: 915 строк
против 965 фактических.

Один остаточный вектор уборки — чтение `plan.now` в `applyPlan`: время применения
по-прежнему берётся из плана; закрывается следующим патчем.

## 1.0.114

Окно узла: расписание включается галочкой, путь к скрипту уборки встроен.

- **Расписание включается в окне узла (0692).** Чекбокс «запускать по расписанию» — у любого
  узла, у уборщика включён по умолчанию; атрибут `data-schedule-toggle`. Снятие галочки только
  скрывает поле и не стирает сохранённое расписание. При пустом скрипте сохранение узла
  проходит, но в окне появляется красная строка «настройки уборки не сохранены: не указан путь
  к скрипту» с рецептом.
- **Путь к скрипту уборки встроен (0693).** Сервер вычисляет кандидатов (каталог DSH_HOME и
  подкаталог tools, домашний каталог и .dsh/tools, каталог данных и tools), отбирает первый
  годный (существует, не симлинк, .mjs или .js, читается) и отдаёт через
  `GET /api/janitor-default`. Панель подставляет встроенный путь сама в пустое поле
  (`data-janitor-script-default`) и не перезаписывает сохранённый; при отсутствии файла —
  честный рецепт. Симлинк и не-JS отклоняются.
- **Пара 1.0.113 + 2.8.19 — проверена на живом хосте:** все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.113`;
  версии 2.8.19 / 2.8.19 / 1.0.113; дата проверки — 12.12.2026, хост 08:17:25;
  shadow
  0 расхождений.
- **Установка из ассета 977377:** 1.0.113 поставлена из опубликованного ассета.
- **Живая проверка узла 0685:** `POST /project-graph/api/node/check` по `janitor-1` —
  `verdict: ok`, 6 проверок (роль, маршрут не нужен, расписание, скрипт не симлинк и читается,
  сроки, адрес отчёта, node), HTTP 200.
- **Пара 1.0.113 + 2.8.18 — отдельной проверки не ожидается:** 1.0.113 проверена сразу на
  2.8.19, числа выше; запрос — 12.12.2026.
- **Пара 1.0.114 + 2.8.19 — проверка ожидается.** Запрос — 12.12.2026.
- **Тарбол:** `releases/download/v1.0.114/dsh-project-graph-1.0.114.tgz`.
- **Включает всё из 1.0.113.** В этом выпуске два задания — 0692, 0693; остальное — прошлый
  выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 222 строки при норме 1000; план нарезки —
документ 0674. Исторический `release-notes-accuracy` остаётся красным: 915 строк
против 965 фактических.

## 1.0.113

Узел проверяется перед эксплуатацией, плановый отчёт начинается с результата, тест-долг ночи
закрыт.

- **Проверка узла перед эксплуатацией (0685).** Модуль проверки узла `lib/node-check.js` и
  маршрут `POST /api/node/check` проверяют каждый параметр до запуска: роль и канал,
  provider+model, расписание, путь скрипта уборщика (абсолютный, с расширением скриптов node,
  существует, не симлинк, читаем), сроки против карантина, наличие `node`, адрес отчёта. В окне
  узла — кнопка «Проверить узел» и вердикт «годен к эксплуатации» / «не годен: N причин» с
  рецептами; сохранение не блокируется.
- **Отчёт планового прогона начинается с результата (0687).** Шапка письма запрещена и названа по
  полям: From, To, Date, Thread, Status, Subject; первая строка ответа — результат прогона. Причина —
  ночное окно Critic 12.12 01:32 и первая упавшая проверка tester-1 04:00.
- **Тест-долг после ночи закрыт (0688).** Бюджет `api.test` равен факту (248; рост дали задания
  0649/0654); страж исторического долга больше не привязан к номеру выпуска и проверяет первый
  раздел общим правилом.
- **Пара 1.0.112 + 2.8.19 — проверена на живом хосте:** все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.112`;
  версии 2.8.19 / 2.8.19 / 1.0.112; дата проверки — 12.12.2026, хост 02:28:28;
  shadow
  0 расхождений.
- **Установка из ассета 970779:** 1.0.112 поставлена из опубликованного ассета.
- **Пары 1.0.110 и 1.0.111 живьём не проверялись — перекрыты 1.0.112 по решению заказчика**
  (хост не перезапускался между выпусками; продуктовая разница обеих — `lib/client.js`); дата —
  12.12.2026.
- **Пара 1.0.112 + 2.8.18 — отдельной проверки не ожидается:** 1.0.112 проверена сразу на 2.8.19,
  числа выше; запрос — 12.12.2026.
- **Пара 1.0.113 + 2.8.19 — проверка ожидается.** Запрос — 12.12.2026.
- **Включает всё из 1.0.112.** В этом выпуске три задания — 0685, 0687, 0688; остальное — прошлый
  выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 222 строки при норме 1000; план нарезки —
документ 0674. Исторический `release-notes-accuracy` остаётся красным: 915 строк
против 965 фактических.

## 1.0.112

Отчёт планового прогона — только текст ответа: без сообщений и писем, файл и доставку делает
раннер.

- **Плановые прогоны возвращают отчёт текстом ответа (0681).** Инструкция прямо запрещает
  отправлять сообщения и письма инструментами — не отправляй их: файл и доставку делает раннер.
  У критика обязательный каркас: четыре раздела, а в пустом — «нет данных». Это закрывает
  причину ночного сбоя окна Critic 12.12 01:32: отчёт ушёл сообщением, ответ пустой, и fallback
  вернул рассуждения.
- **Пара 1.0.111 + 2.8.18 — отдельной проверки не ожидается:** 1.0.111 будет проверена на 2.8.19;
  запрос — 12.12.2026.
- **Пара 1.0.110 + 2.8.19: проверка ожидается.** Запрос — 12.12.2026.
- **Включает всё из 1.0.111.** В этом выпуске одно изменение — 0681; остальное — прошлый выпуск.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Распил клиента не сделан: `lib/client.js` — 14 222 строки при норме 1000; план нарезки —
документ 0674. Исторический `release-notes-accuracy` остаётся красным: 915 строк
против 965 фактических.

## 1.0.111

Контур места сброса считается от точки постановки, подтверждения спрашивает одна функция, а
стражи клиента приведены к факту.

- **Контур места сброса: под курсором при любой прокрутке (0673, 0676).** Координаты контура
  считаются от того же элемента, что точка постановки; слагаемые прокрутки убраны.
  Двойного учёта прокрутки нет. Слой-обёртка размером со весь контент канвы: у края контур
  обрезается, а прокрутка не расширяется; кламп не возвращён.
- **Одна функция подтверждения вместо четырёх модалок (0672).** Удаление связи, перезапись
  структуры, обновление Workflow и развёртывание движка идут через общий `confirmAsk`;
  поведение и атрибуты прежние, клиент короче на 65 строк.
- **Стражи клиента приведены к факту (0670).** Потолок копий разметки, снятый запрет на экспорт
  `isTimekeeperNode` (нужен тесту «узел без модели»), ожидание 14 карточек палитры; новый
  исходный страж сверяет число карточек с панельным тестом.
- **Метка сборки — формат и нижняя граница, без литералов (0677, 0678).** Ни один тест не
  сравнивает метку с конкретным значением; страж `client-build-pin` проверяет саму метку и все
  тесты с ней, белой карты нет.
- **Разведка нарезки клиента (0674).** Добавлен документ с планом нарезки на модули: один файл
  и детерминированная сборка, 8 шагов с бюджетами; продуктовый код не менялся.
- **Пара 1.0.109 + 2.8.19 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.109`; версии 2.8.19 / 2.8.19 / 1.0.109;
  дата проверки — 11.12.2026, хост 20:13:51;
  shadow
  0 расхождений.
- **Установка из ассета 968412:** 1.0.109 поставлена из опубликованного ассета, §9 F1–F6 allow.
- **Пара 1.0.109 + 2.8.18 — отдельной проверки не ожидается:** 1.0.109 проверена
  сразу на 2.8.19, числа выше; запрос — 11.12.2026.
- **Пара 1.0.110 + 2.8.19: проверка ожидается.** Запрос — 12.12.2026.
- **Пара 1.0.110 + 2.8.18 — отдельной проверки не ожидается:** 1.0.110 будет
  проверена на 2.8.19; запрос — 12.12.2026.
- **Включает всё из 1.0.110.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547,
  0549, 0553, 0559, 0561, 0562, 0632, 0635, 0638, 0643, 0644, 0646, 0649, 0651, 0654,
  0656, 0658, 0661, 0662, 0664, 0665, 0666, 0668, 0670, 0672, 0673, 0674, 0676, 0677, 0678.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Клиентские расхождения 0420/0421 сняты заданием 0670 в этом же выпуске.

Распил клиента не сделан: `lib/client.js` — 14 222 строки при норме 1000; план нарезки —
документ 0674. Исторический `release-notes-accuracy` остаётся красным: 915 строк
против 965 фактических.

## 1.0.110

Настройки уборщика сессий видны и правятся в окне узла, а пара 1.0.109 проверена на живом хосте.

- **Настройки уборщика сессий — в окне узла (0668).** В «Настройках» узла-уборщика появился блок
  «Уборка сессий»: путь к скрипту, срок субагентских (7), срок архивных (14), карантин (7), срок
  удаления (`deleteDays`) и пробный прогон (`dryRun`). Время запуска — общее поле «Расписание», у
  блока своего поля нет. Поля входят в черновик редактора и сохраняются тем же `POST /api/node`
  (объект `janitor` рядом с `monitor`); пустой срок удаления означает «только отчёт»: `--apply`
  скрипту не передаётся, а в граф пустое значение уходит как отсутствие поля, а не как `0`.
- **Пара 1.0.109 + 2.8.19 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.109`; версии 2.8.19 / 2.8.19 / 1.0.109;
  дата проверки — 11.12.2026, хост 20:13:51;
  shadow
  0 расхождений.
- **Установка из ассета 968412:** 1.0.109 поставлена из опубликованного ассета, §9 F1–F6 allow.
- **Пара 1.0.109 + 2.8.18 — отдельной проверки не ожидается:** 1.0.109 проверена
  сразу на 2.8.19, числа выше; запрос — 11.12.2026.
- **Пара 1.0.110: проверка ожидается.** Запрос — 11.12.2026.
- **Включает всё из 1.0.109.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547,
  0549, 0553, 0559, 0561, 0562, 0632, 0635, 0638, 0643, 0644, 0646, 0649, 0651, 0654,
  0656, 0658, 0661, 0662, 0664, 0665, 0666, 0668.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Клиентские регрессы «кнопки» и «окна панели» (0420/0421 против 0561/0664) известны и
остаются долгом: тест кнопок держит потолок вызовов `h("button")` до 100, а в панели их 102;
тест окна панели запрещает `exports.__isTimekeeperNode`, который требует 0561.
Панельный тест отрисовки ждёт 13 карточек при 14 — расхождение известно.

Распил клиента не сделан: `lib/client.js` — 14 283 строки при норме 1000. Исторический
`release-notes-accuracy` остаётся красным: 915 строк против 965 фактических.

## 1.0.109

Уведомления таймкипера не дублируются, подтверждения спрашивает сама панель, а сессии убирает
узел в графе.

- **Уведомления таймкипера больше не дублируются (0661).** Ключ окна различает запись монитора,
  а не маршрут: две записи `monitor` по-прежнему дают два уведомления (контракт 0588), а смена
  провайдера/модели внутри записи и повторные тики — ни одного лишнего; догоняющая и поздняя
  доставки сверяются с базой окна; журнал — одна строка на окно-фазу.
- **Подтверждения в панели — окнами панели, без `window.confirm` (0662).** Удаление связи,
  перезапись структуры проекта, обновление Workflow и развёртывание движка спрашивают
  собственным окном; браузерное «предотвращать дополнительные диалоги» больше не отменяет
  действие молча.
- **Узел «Уборщик сессий» (0664, 0665, 0666).** Класс `janitor`, карточка в палитре,
  расписание и поля `script`, `deleteDays`, `subagentDays`, `archiveDays`, `quarantineDays`,
  `dryRun` в графе; запуск без модели через `execFile` без shell, таймаут 120 с, `SIGKILL`,
  белый список окружения (включая `DSH_SESSION_ID`), запрет симлинков и файлов не того типа;
  `--apply` только при явном `deleteDays` и `dryRun: false`, `--prune` не передаётся никогда.
- **Один индикатор при переносе карточки (0666).** Над канвой только контур места сброса,
  вне канвы только призрак «сброс отменится».
- **Пара 1.0.108 + 2.8.19 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.108`; версии 2.8.19 / 2.8.19 / 1.0.108;
  дата проверки — 11.12.2026, хост 14:00:19;
  shadow
  0 расхождений.
- **Установка из ассета 952028:** код 1.0.108 идентичен 1.0.107 — различия ассетов
  только README.md и package.json.
- **Пара 1.0.108 + 2.8.18 — отдельной проверки не ожидается:** 1.0.108 проверена
  сразу на 2.8.19, числа выше; запрос — 11.12.2026.
- **Пара 1.0.109: проверка ожидается.** Запрос — 11.12.2026.
- **Включает всё из 1.0.108.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547,
  0549, 0553, 0559, 0561, 0562, 0632, 0635, 0638, 0643, 0644, 0646, 0649, 0651, 0654,
  0656, 0658, 0661, 0662, 0664, 0665, 0666.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

Панельные регрессы «кнопки» и «окна панели» (0420/0421 против 0561/0664) известны и
остаются долгом: тест кнопок держит потолок вызовов `h("button")` до 100, а в панели их 102;
тест окна панели запрещает `exports.__isTimekeeperNode`, который требует 0561.
Панельный тест отрисовки ждёт 13 карточек при 14 — расхождение известно.

## 1.0.108

Порядок в проверках: реестр задач снова сходится с каталогами, якоря 0186/0194 снова проверяют то,
что должны.

- **Реестр задач и каталоги снова согласованы (0658).** Отмену задания теперь определяет реестр —
  файл закрытия стал пояснением, а не обязанностью; известные статусы включают `superseded` и
  `absorbed`; пустой каталог при статусе «открыто» — по-прежнему расхождение. Правило одно и живёт
  в `checks/lib/registry-status.mjs`: его вызывают и якорь `0194 c6`, и `test/registry.test.mjs`
  (снова 14/14). Заодно выровнены 42 исторических названия в реестре — заголовки контрактов,
  правившиеся после выдачи, теперь совпадают с записями.
- **Якоря 0186/0194 проверяют себя снова (0656).** Фикстуры утверждений подписываются настоящей
  Ed25519-подписью, которую чеканят сами проверки; валидатор при этом не ослаблен — подпись
  по-прежнему сверяется, а испорченные фикстуры отказывают по своей причине (хеш, покрытие,
  автор).
- **Бюджет проверок приведён к факту (0654).** Набор `api.test` вырос до 248 проверок после
  заданий 0649 и 0651; бюджет поднят осознанно и записан в одном месте — оттуда его читают четыре
  стража (бюджет, свежесть фикстур, переносимость `box.path`, подписи фикстур).
- **Пара 1.0.106 + 2.8.19 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.106`; версии 2.8.19 / 2.8.19 / 1.0.106;
  дата проверки — 10.12.2026, хост 23:42:04;
  shadow
  0 расхождений.
- **Пара 1.0.106 + 2.8.18 — отдельной проверки не ожидается:** 1.0.106 проверена
  сразу на 2.8.19, числа выше; запрос — 11.12.2026.
- **Пара 1.0.107 + 2.8.19 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.107`; версии 2.8.19 / 2.8.19 / 1.0.107;
  дата проверки — 11.12.2026, хост 11:24:17;
  shadow
  0 расхождений.
- **Пара 1.0.107 + 2.8.18 — отдельной проверки не ожидается:** 1.0.107 проверена
  сразу на 2.8.19, числа выше; запрос — 11.12.2026.
- **Пара 1.0.108: проверка ожидается.** Запрос — 11.12.2026.
- **Установка и подтверждение проверены там же (0651):** 1.0.107 поставлена из опубликованного
  ассета 952028, симлинк профиля переключён; ack на новой записи даёт `ackByAddressee: true`,
  на исторической записи Critic (до фикса) — `false`, как и должно быть.
- **Включает всё из 1.0.107.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547,
  0549, 0553, 0559, 0561, 0562, 0632, 0635, 0638, 0643, 0644, 0646, 0649, 0651, 0654, 0656, 0658.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.107

Кнопка «Обновить» в панели Structure работает и объясняет себя; критик видит свежий обмен.

- **«Обновить» ставит релиз, а причина ошибки видна (0649).** Если плагин стоит ссылкой на
  установленную копию (как `~/.dsh/plugins/dsh-project-graph-<версия>`) — панель скачивает ассет
  релиза, раскладывает его рядом и переключает ссылку профиля, а не пытается зря делать `git pull`.
  Для пакетной установки прежняя версия удаляется перед установкой и восстанавливается при сбое
  (DSH больше не отвечает `already-installed`). Причина любой ошибки обновления теперь видна
  текстом под полосой — раньше она жила только во всплывающей подсказке, и красная рамка выглядела
  загадкой.
- **Длинная команда проверки не режется (0646).** Если команда в строке дайджеста не влезает в
  потолок, она опускается целиком.
- **Критик видит свежий обмен (0651).** Метка участника берётся из карты профиля, а не из имени
  каталога: письма, адресованные этой стороне, попадают в факты (раньше приходили только старые).
- **Подтверждение доставки работает (0651).** `ack` ставится по `Session:` письма или по имени
  узла-адресата, а не по идентификатору сессии в поле, где лежит `[object Object]`; поле
  `ackByAddressee` говорит правду о том, кто подтвердил.
- **Внутреннее (0650, 0652):** тест панели проверяет формат метки сборки, а не конкретное число;
  тест обмена согласован с правилом метки из карты.
- **Пара 1.0.106 + 2.8.19 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.106`; версии 2.8.19 / 2.8.19 / 1.0.106;
  дата проверки — 10.12.2026, хост 23:42:04;
  shadow
  0 расхождений.
- **Пара 1.0.106 + 2.8.18 — отдельной проверки не ожидается:** 1.0.106 проверена
  сразу на 2.8.19, числа выше; запрос — 11.12.2026.
- **Пара 1.0.107: проверка ожидается.** Запрос — 11.12.2026.
- **Включает всё из 1.0.106.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547,
  0549, 0553, 0559, 0561, 0562, 0632, 0635, 0638, 0643, 0644, 0646, 0649, 0651.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.106

Дайджест входящих в чужом проекте ведёт туда, где инструмент действительно есть.

- **Команда проверки обмена существует в любом проекте (0643).** Хвост строки дайджеста
  больше не печатает относительный путь, которого в проекте нет: берётся переопределение
  `DSH_PROJECT_GRAPH_CHECK_COMMAND`, иначе локальный `tools/check-exchange.mjs` проекта, иначе
  полный путь установленного сканера с `--root <корень>`, а если инструмента нет — команда не
  печатается вовсе. Сам сканер теперь входит в пакет (`tools/check-exchange.mjs`), публичный
  список файлов вынесен в `tools/publish-files.mjs`.
- **Длинная команда не режется (0646).** Если команда проверки не влезает в потолок строки,
  она опускается целиком: обрезанного пути посреди строки больше не бывает.
- **Тест сборки сверяет список с модулем (0644).** Внутреннее: список публикуемых файлов больше
  не дублируется в тесте, источник истины один.
- **Пара 1.0.105 + 2.8.19 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.105`; версии 2.8.19 / 2.8.19 / 1.0.105;
  дата проверки — 10.12.2026, хост 20:33:55;
  shadow
  0 расхождений.
- **Пара 1.0.105 + 2.8.18 — отдельной проверки не ожидается:** 1.0.105 проверена
  сразу на 2.8.19, числа выше; запрос — 10.12.2026.
- **Пара 1.0.106 + 2.8.19 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.106`; версии 2.8.19 / 2.8.19 / 1.0.106;
  дата проверки — 10.12.2026, хост 23:42:04;
  shadow
  0 расхождений.
- **Установлен из опубликованного ассета 945486:** плагин 1.0.106 поставлен из релиза
  (945 486 байт, HTTP 200) до перезапуска DSH; §9 F1–F6 — allow; запрос — 10.12.2026.
- **Строка дайджеста проверена (0643):** полный путь установленного сканера с `--root` на корень
  проекта, команда из строки запускается; длина 204 при потолке 300 — не обрезана.
- **Включает всё из 1.0.105.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547,
  0549, 0553, 0559, 0561, 0562, 0632, 0635, 0638, 0643, 0644, 0646.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.105

Критик видит структуру проекта и отвечает отчётом, а не рассуждениями о чужом графе.

- **Критик видит структуру прогона (0638).** В промпт критика добавлен блок
  «Структура проекта»: узлы (`id`, роль, расписание) и связи `from→to`/`kind`, и прямо
  сказано, что это и есть живой граф этого прогона, других графов нет. Сборка блока
  вынесена в `lib/critic-structure.js` — `lib/scheduler.js` не растёт. Ответ
  «это фикстуры, живой граф в другом воркспейсе» больше не должен повторяться.
- **Пара 1.0.104 + 2.8.19 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.104`; версии 2.8.19 / 2.8.19 / 1.0.104;
  дата проверки — 10.12.2026, хост 18:49:17;
  shadow
  0 расхождений.
- **Пара 1.0.104 + 2.8.18 — отдельной проверки не ожидается:** 1.0.104 проверена
  сразу на 2.8.19, числа выше; запрос — 10.12.2026.
- **Пара 1.0.105 + 2.8.19 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.105`; версии 2.8.19 / 2.8.19 / 1.0.105;
  дата проверки — 10.12.2026, хост 20:33:55;
  shadow
  0 расхождений.
- **Установлен из опубликованного ассета 933416:** плагин 1.0.105 поставлен из релиза
  (933 416 байт, HTTP 200) до перезапуска DSH; §9 F1–F6 — allow; запрос — 10.12.2026.
- **Включает всё из 1.0.104.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547,
  0549, 0553, 0559, 0561, 0562, 0632, 0635, 0638.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.104

Монитор понимает алиасы провайдера; журнал таймкипера говорит правду о доставке.

- **Монитор понимает алиасы провайдера (0632).** `canonicalProviderId` сводит
  алиас `opencode-go` к `opencode`; сравнение идёт по канонике при строгом
  совпадении модели; `uncovered` при alias-конфликте называет искомую пару и то,
  что в мониторе. Ложных «монитор не покрывает модель координатора» больше нет.
- **Журнал таймкипера говорит правду о доставке (0635).** к записи добавлены
  `deliveryState` (`queued` — вручено в очередь сессии, `logged` — только лог) и
  `queuedAt`; `deliveredVia` остаётся каналом транспорта; `readAt` не пишется —
  подтверждения чтения у нас нет, и журнал этого не выдумывает: сообщение 08:30
  может всплыть в 10:12 — теперь это видно по `queuedAt`.
- **Пара 1.0.103 + 2.8.19 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.103`; версии 2.8.19 / 2.8.19 / 1.0.103;
  дата проверки — 10.12.2026, хост 15:48:20;
  shadow
  0 расхождений.
- **Пара 1.0.103 + 2.8.18 — отдельной проверки не ожидается:** 1.0.103 проверена
  сразу на 2.8.19, числа выше; запрос — 10.12.2026.
- **Пара 1.0.104 + 2.8.19 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.104`; версии 2.8.19 / 2.8.19 / 1.0.104;
  дата проверки — 10.12.2026, хост 18:49:17;
  shadow
  0 расхождений.
- **Установлен из опубликованного ассета 932275:** плагин 1.0.104 поставлен из релиза
  (932 275 байт, HTTP 200) до перезапуска DSH; запрос — 10.12.2026.
- **Включает всё из 1.0.103.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547,
  0549, 0553, 0559, 0561, 0562.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.103

Распил API-модуля завершён; `api.test` впервые зелёный целиком; живая пара 1.0.102 принята.

- **Распил API-модуля (0602–0617).** `lib/api.js` — 7981 → 857 строк; 16 модулей в
  `lib/api/` не длиннее 1000 строк каждый; поверхность экспортов та же, каждый шаг
  проверен мутацией.
- **`api.test` — все 246 проверок зелёные (0619, 0620, 0621, 0627, 0628).** box.path
  переносим, просроченные фикстуры обмена 0082/0113 сняты, подпись 0192 R5 —
  настоящая Ed25519, `0192` приведён к правилам 0206/0346, стражи берут числа из
  бюджета.
- **Валидатор монитора больше не ругается ложно (0609).** `timekeeper-uncovered`
  считается по структуре; при двух таймкиперах находок ноль, активация не пишет
  фазу `uncovered`, если структура покрыта.
- **Наблюдаемость модели попытки и промпт критика (0622/0623).** в строку прогона
  пишутся `attemptModelSource` (`node|fallback|ultimate`) и `attemptModelReason`;
  критик прямо предупреждён, что тестовые фикстуры — не граф.
- **Порядок писем и квитанций детерминирован (0625/0629).** при равных `Date`
  `ownFolderAnswer` и `ownReceipts` решают по имени письма.
- **Тест отказа моста `apiDeps` (0618).** мост отвечает отказом, а не падением.
- **Пара 1.0.103 + 2.8.19 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.103`; версии 2.8.19 / 2.8.19 / 1.0.103;
  дата проверки — 10.12.2026, хост 15:48:20;
  shadow
  0 расхождений.
- **Пара 1.0.102 + 2.8.18 — уже проверена 10.12.2026; повторной проверки не ожидается, числа ниже.**
- **Пара 1.0.102 + 2.8.18 — проверена на живом хосте:** проба `pair-smoke`
  и gate прошли целиком, все восемь проверок —
  8/8; 77 из 77 на дереве тега `v1.0.102`; версии 2.8.18 / 2.8.18 / 1.0.102;
  дата проверки — 10.12.2026, хост 11:47:41;
  shadow
  0 расхождений.
- **Пара 1.0.100 + 2.8.18 — проверка не проводилась:** хост перешёл с 1.0.99 на
  1.0.101, живого прогона 1.0.100 не было.
- **Пары 1.0.99, 1.0.98, 1.0.97 и 1.0.96 проверены; числа — в разделах 1.0.99, 1.0.98, 1.0.97 и 1.0.96.**
- **Включает всё из 1.0.102.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547,
  0549, 0553, 0559, 0561, 0562.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.102

Снятие останова будит спящую сессию; журнал гейта называет запись.

- **Снятие останова и пробуждение спящей сессии (0600).** `Status: request` будит
  последнюю неархивную **спящую** сессию адресата через `resume` за один тик; повтор
  не будит второй раз — идемпотентен; если все сессии архивные — `skip:all-archived`
  без запуска; `ack` спящего не будит. Тесты 3/3 и 4/4, мутации краснеют.
- **Журнал гейта называет запись (0600).** Решение `gate:invited` /
  `gate:stale-receipt` / `gate:disconnected` пишет `gateSide`, `gateSideLabel`,
  `gateState`, `gateReason`, `gateReceipt` (ревизия из «Rev N < M»); разбор «чья
  квитанция держала письмо» больше не требует часов.
- **Пара 1.0.102 + 2.8.18: проверка ожидается.** Запрос — 09.12.2026; Пара 1.0.101 + 2.8.18 — проверена на живом хосте, числа ниже.
- **Пара 1.0.101 + 2.8.18 — проверена на живом хосте:** `pair-smoke`
  8/8; gate 77 из 77 на дереве тега `v1.0.101`; версии 2.8.18 / 2.8.18 / 1.0.101;
  дата проверки — 09.12.2026; shadow
  0 расхождений.
- **Пара 1.0.100 + 2.8.18 — проверка не проводилась:** хост перешёл с 1.0.99 на
  1.0.101, живого прогона 1.0.100 не было.
- **Пары 1.0.99, 1.0.98, 1.0.97 и 1.0.96 проверены; числа — в разделах 1.0.99, 1.0.98, 1.0.97 и 1.0.96.**
- **Включает всё из 1.0.101.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547,
  0549, 0553, 0559, 0561, 0562.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.101

Ночные прогоны снова доходят до агента; тесты наследия читают плоскую спеку.

- **Ночные прогоны снова доходят до агента (0597).** Спека активации планировщика
  передаётся плоско: `cwd`, `prompt`, `parent`, `agentOptions` лежат верхними
  полями, а не во вложенном `request`. `critic` (00:00) и `tester-1` (01:00)
  больше не падают с «Cannot read properties of undefined (reading 'some')»;
  регрессию держит `scheduler-activation-spec` — возврат вложенной формы краснит
  (вложенная форма ловится), как и пропажа `prompt`.
- **Наследие тестов переведено на плоские поля (0598 → в этом выпуске).**
  `schedule` 40/40, `scheduler-parent-spec` 3/3; строка про родителя теперь
  проверяет **отсутствие** поля `request` в спеке, а не его наличие.
- **Пара 1.0.101 + 2.8.18: проверка ожидается.** Запрос — 09.12.2026; числа — после
  живого прогона.
- **Пара 1.0.99 + 2.8.18 — проверена на живом хосте: `pair-smoke`
  8/8; gate 77/77 на дереве тега `v1.0.99`; версии 2.8.18 / 2.8.18 / 1.0.99;
  дата проверки — 09.12.2026; shadow
  0 расхождений.**
- **Пара 1.0.100 + 2.8.18: проверка ожидается.** Запрос — 09.12.2026; числа —
  после перезапуска хоста, в 1.0.102.
- **Пары 1.0.98, 1.0.97 и 1.0.96 проверены; числа — в разделах 1.0.98, 1.0.97 и 1.0.96.**
- **Включает всё из 1.0.100.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547,
  0549, 0553, 0559, 0561, 0562.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.100

Hotfix таймкипера: снятие доходит до простаивающей сессии, устаревший `start` не приходит.

- **Таймкипер находит простаивающую сессию (0593).** Память последней доставки
  (`timekeeper-target.json`) и перечисление зарегистрированных сессий по cwd
  воркспейса: `end` доходит до сессии, даже если она простаивала часами; чужая
  сессия и мёртвая привязка отсекаются.
- **Устаревший «останов включён» больше не приходит (0594).** Окно проверяется:
  `warn`/`start` не отправляются после конца окна (в том числе поздней доставкой
  из очереди), `end` — один раз в пределах десяти минут; устойчивый след
  отправленного (`timekeeper-sent.json`) не даёт дублей между экземплярами
  активации.
- **Почему hotfix:** живой журнал 09.12 — `end 07:00:26 deliveredVia:"journal"` при
  живой сессии и `start 07:00:56 deliveredVia:"session"` уже после снятия.
- **Пара 1.0.100 + 2.8.18: проверка ожидается.** Запрос — 09.12.2026.
- **Пара 1.0.99 + 2.8.18: проверка ожидается.** Запрос — 09.12.2026.
- **Пары 1.0.98, 1.0.97 и 1.0.96 проверены; числа — в разделах 1.0.98, 1.0.97 и 1.0.96.**
- **Включает всё из 1.0.99.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547,
  0549, 0553, 0559, 0561, 0562.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.99

Палитра под тему DSH, таймкипер на несколько моделей и начало распила `api.js`.

- **Палитра узлов следует теме DSH (0587).** Карточки палитры и иконки корешка не
  заданы литералом `#efeff3`, кружок «+» — не `#fff`: цвет берётся из
  `var(--dsw-alias-bg-layer-2 …)` / `var(--dsw-alias-bg-base …)` через
  `paletteSurfaceColors()`. На тёмной схеме палитра в тон канве, светлая не
  изменилась. Тест `palette-theme` 5/5, мутация «вернуть литерал» краснит.
- **Таймкипер обслуживает несколько моделей в одном узле (0588).**
  `timekeeperNoticesAt` перебирает все записи `monitor`; письмо уходит на каждое
  активное окно, модель названа в тексте и журнале («… для provider/model»);
  `uncovered` — один раз, когда модель координатора не покрыта. В панели — список
  строк «модель + периоды» с кнопкой «Добавить модель» и удалением. Поведение одной
  записи прежнее: `live-delivery` 7/7, `pending` 6/6, `idle-session` 3/3,
  `log-route` 14/14.
- **Распил `lib/api.js` начат и продолжен (0586, 0590).** Якорный домен вынесен в
  `lib/api-anchors.js` (878 строк), домен обновлений — в `lib/api-release.js`
  (921 строка), общие помощники — в `lib/api-shared.js`; `lib/api.js` 9872 → 7981
  строка. Поведение держит бюджет: `test/api-red-budget.test.mjs` требует ровно
  240 из 246 и тот же набор шести известных провалов; публичные экспорты сверены
  57 = 57.
- **Малые долги (0589).** Кнопка «Добавить модель» под тестом (`client` 154/154,
  мутация краснит); устаревшее исключение сторожа для `lib/structure-validator.js`
  убрано (файл 801 строка), список исключений охраняет отдельный тест.
- **Пара 1.0.98 + 2.8.18 проверена; числа — в разделе 1.0.98.** Пара 1.0.97 и
  1.0.96 проверены; числа — в разделах 1.0.97 и 1.0.96.
- **Пара 1.0.99 + 2.8.18: проверка ожидается.** Запрос — 09.12.2026; Пара 1.0.98 + 2.8.18 — в разделе 1.0.98; чисел пары 1.0.99 не вписывать до живого прогона.
- **Включает всё из 1.0.98.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547,
  0549, 0553, 0559, 0561, 0562.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.98

Обмен закрывает входящее, уведомление таймкипера не теряется, валидатор и панель.

- **Ответ закрывает входящее (0576, 0577).** Правило закрытия живёт в одном модуле
  `lib/exchange-closure.js`: входящее, на которое в том же ящике есть наш `answer`/`ack`
  со `Reply-To` или `Ref`, не попадает в непрочитанные. `scanExchange` и turn-режим
  `check-exchange` разбирают адреса одинаково (голое имя — только из каталога письма,
  путь — от корня ящика, затем от письма), а контроль `0116` утверждает согласие
  сканера: `unread 0` + `seen 1`.
- **Уведомление таймкипера не теряется (0579, 0580).** Недоставленное уведомление
  попадает в очередь `timekeeper-pending.json` и досылается на следующих тиках, даже
  когда период уже закончился (фаза `idle`); поздняя доставка пишется в журнал
  `session` и не повторяется. Резолвер адресата нашёл пятый путь: зарегистрированная,
  но простаивающая сессия координатора поднимается через `agents.get` (причина
  `agents-get` в журнале). Инцидент 08.12: снятие останова в 13:00 не дошло — запись
  `journal`, причина «нет живой сессии координатора» при живой сессии.
- **`release-verify`: лимит набора настраивается (0574).** `--timeout <сек>` и
  `RELEASE_VERIFY_TIMEOUT_MS`, старшинство флаг > переменная > 600 с вместо жёстких
  300 с; снятие по таймауту называется причиной и не попадает в KNOWN-RED.
- **Поля узла координатора под замком (0575, 0583).** Набор полей
  `{id, role, brief, prompt}` и допустимые добавки `implicit`/`provider`/`model`
  закреплены и на сиде, и в API-пути (store-граф создаётся и читается с диска);
  постороннее поле валит проверку с его именем.
- **Валидатор структуры: модели в отдельном модуле (0581).** `modelFindings` и
  помощники вынесены в `lib/validation-models.js` и `lib/validation-shared.js`;
  валидатор 1056 → 801 строка, поведение и тексты находок — байт в байт.
- **Непокрытие монитора таймкипера — находка валидатора (0582).**
  `timekeeper-uncovered` (warning, `node` = таймкипер) приходит в `/api/validation`
  и виден в панели; раньше это было только в журнале.
- **Пара 1.0.97 + 2.8.18 проверена; числа — в разделе 1.0.97.** Пара 1.0.96 + 2.8.18
  проверена; числа — в разделе 1.0.96.
- **Пара 1.0.98 + 2.8.18: проверка ожидается.** Пара 1.0.97 + 2.8.18 проверена
  08.12.2026, числа — в разделе 1.0.97; чисел пары 1.0.98 не вписывать до живого прогона.
- **Включает всё из 1.0.97.** Проверка структуры в панели, Планируемый узел не требует связи;
  ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547, 0549, 0553, 0559, 0561, 0562.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.97

Проверка структуры в панели и планируемые узлы.

- **Проверка структуры в панели.** Плашка «Структура исправна» висела всегда: панель искала находки в поле, которого сервер не отдаёт, и не вызывала `/api/validation` вовсе. Теперь отчёт валидатора запрашивается вместе с графом, корень берётся из ответа, при недоступности — «проверка недоступна», «Запустить» блокируется при ошибке. Метка сборки клиента `0356` → `0563`.
- **Планируемый узел не требует связи от координатора.** Узел живой, если координатор делегирует работу **или** у узла есть расписание. Расписание не отменяет приёмщика; узел без расписания и без связи — по-прежнему ошибка.
- **Спека узла доходит до агента.** Definition of Done узла раньше оставался в графе и панели, а в запуск не попадал: агент видел только общую форму класса. Теперь промпт запуска включает спеку узла целиком.
- **Карточка палитры ставит исправную структуру.** Одна карточка создаёт и маршрут от координатора, и отчёт о работе; новой структуре из одного координатора приёмщик заранее не нужен — панель предупредит, что принимать будет координатор, и предложит добавить приёмщика для независимой приёмки.
- **Отчёт идёт тому, кому пишет роль.** Таймкипер и критик снова пишут координатору; приёмщику отчитываются только те, кому он назначен.
- **Координатор при создании получает спеку с Definition of Done.** Новый узел координатора — и в свежей структуре, и из публичного стартового графа — приходит с Definition of Done (план, у каждого задания исполнитель и срок, итог сверен с заказчиком) и с дисциплиной утверждений: любое утверждение о системе — со ссылкой на источник, без источника — «не подтверждено», при нехватке фактов — вопрос, в ответе разделены `[факт] / [вывод] / [догадка]`. Там же — правило долга обмена: адресованное письмо считается требованием, отметка «разобрал» ставится точечно по одному письму, заявка закрывается только ответом `answer/ack` со `Reply-To` или `Ref`.
- **Маршрут приёмщика.** Узел `judge` переведён с `deepseek-official/deepseek-flash` на `opencode/deepseek-v4.1-flash` 05.12.2026: первый маршрут перестал отвечать, четыре запуска приёмщика упали без ответа. Роль, ключ `agent-judge-4`, узел и независимость `separate-session` не менялись; 07.12 на новом маршруте приняты 0549, 0550, 0553.
- **Пара 1.0.96 + 2.8.18: проверка ожидается.** Публикация 1.0.96 — 07.12.2026, живой `pair-smoke` запускает workflow. Чисел не вписывать.
- **Включает всё из 1.0.96.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498, 0547, 0549, 0553, 0559, 0561, 0562.
- **Разбор `exchange-watch.js`.** Файл 915 строк, 26 модулей: `exchange-log`, `exchange-presence`, `exchange-seen-file`, `exchange-pending`, `exchange-journal`, `exchange-telemetry`, `exchange-boxes`, `exchange-boxes-pass`, `exchange-folders`, `exchange-contracts`, `exchange-ack`, `exchange-archive`, `exchange-agents-pass`, `exchange-delivery-target`, `exchange-io`, `exchange-journal-pass`, `exchange-labels`, `exchange-lifecycle`, `exchange-pass`, `exchange-pending-pass`, `exchange-read-marks`, `exchange-state`, `exchange-targets`, `exchange-wake`, `exchange-wake-queue`, `exchange-wake-text`.
- **Дефекты 1.0.96.** Голый `loadSeen`, пропавший импорт `exchange-lifecycle`, проверка `0210` C2; эквивалентность проверялась нормализованным диффом.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.96

Пробуждение адресата, причина no-root и маршрут приёмщика.

- **Пробуждение адресата.** Письмо будит последнюю активную сессию, **не находящуюся в архиве** (0547): архив из `workspaceRegistry.archivedSessionIds`; архивные исключены из presence, `pickLastActive`, `deliverableSessions`, peer-привязки и spawn/resume; если все сессии архивные — `skip:all-archived`, письмо остаётся в ящике. Эскалация не поднимает архивную (`skip:archived`, растут `attempts`, ставится `retryAt`) — 0549.
- **`no-root` называет причину** (0553): метка, число меток области папки, участники профиля и runtime; отказ остаётся честным.
- **Маршрут приёмщика.** Узел `judge` переведён с `deepseek-official/deepseek-flash` на `opencode/deepseek-v4.1-flash` 05.12.2026: первый маршрут перестал отвечать, четыре запуска приёмщика упали без ответа. Роль, ключ `agent-judge-4`, узел и независимость `separate-session` не менялись; 07.12 на новом маршруте приняты 0549, 0550, 0553. Возврат — отдельным заданием после двух подряд успешных запусков на прежнем.
- Пара 1.0.95 + 2.8.18 проверена на живом хосте после перезапуска DSH: `pair-smoke` 8/8; gate записи 77/77 на дереве тега `v1.0.95`; доставка писем в живые сессии; shadow — 0 расхождений; версии пары зафиксированы. Версии пары: workflow 2.8.18 / structure 1.0.95.
- **Включает всё из 1.0.95.** Ключи 0482, 0478, 0485, 0486, 0487, 0489, 0498 и **Пересборка выпуска** с 0502.
- **Разбор `exchange-watch.js`.** Файл 915 строк, 26 модулей: `exchange-log`, `exchange-presence`, `exchange-seen-file`, `exchange-pending`, `exchange-journal`, `exchange-telemetry`, `exchange-boxes`, `exchange-boxes-pass`, `exchange-folders`, `exchange-contracts`, `exchange-ack`, `exchange-archive`, `exchange-agents-pass`, `exchange-delivery-target`, `exchange-io`, `exchange-journal-pass`, `exchange-labels`, `exchange-lifecycle`, `exchange-pass`, `exchange-pending-pass`, `exchange-read-marks`, `exchange-state`, `exchange-targets`, `exchange-wake`, `exchange-wake-queue`, `exchange-wake-text`.
- **Дефекты 1.0.95.** Голый `loadSeen`, пропавший импорт `exchange-lifecycle`, проверка `0210` C2; эквивалентность проверялась нормализованным диффом.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.95

Разбор наблюдателя обмена завершён.

- **Разбор `exchange-watch.js` завершён.** Файл сократился с 5766 до 915 строк;
  вынесено 26 модулей: `exchange-ack`, `exchange-archive`, `exchange-agents-pass`, `exchange-boxes`,
  `exchange-boxes-pass`, `exchange-contracts`, `exchange-delivery-target`,
  `exchange-folders`, `exchange-io`, `exchange-journal`, `exchange-journal-pass`,
  `exchange-labels`, `exchange-lifecycle`, `exchange-log`, `exchange-pass`,
  `exchange-pending`, `exchange-pending-pass`, `exchange-presence`,
  `exchange-read-marks`, `exchange-seen-file`, `exchange-state`, `exchange-targets`,
  `exchange-telemetry`, `exchange-wake`, `exchange-wake-queue`, `exchange-wake-text`;
  поведение проверено наборами, каждый шаг — только перемещение. Тела перенесённых
  функций совпадают построчно: единственные правки — `ctx.` перед свободными именами,
  `export`/`async` и защитная обёртка телеметрии в главном проходе; эквивалентность
  проверялась нормализованным диффом на каждом шаге.
- **Включает всё из 1.0.94.** Физический запрет записи (0482), детектор записи
  по факту (0478), финализация приёмки (0485), честный обмен (0486/0487/0489)
  и **Пересборка выпуска** с исправлениями 0498 и 0502.
- Пара 1.0.94 + 2.8.18 проверена на живом хосте после перезапуска DSH: `pair-smoke` 8/8; gate записи 77/77 на дереве тега `v1.0.94`; доставка писем в живые сессии; shadow — 0 расхождений; версии пары зафиксированы.

- **Голый `loadSeen` в возвращаемом объекте.** Обёрнут в `loadSeen: (refresh) => loadSeen(journalPassCtx, refresh)`; внешний вызов снова работает.
- **Пропавший импорт `exchange-lifecycle`.** `start()` падал с `ReferenceError`; импорт восстановлен, тест вызывает `watcher.start()`.
- **Проверка 0210 C2 была привязана к файлу, а не к стеку.** Переведена на проверку поведения прохода, а не расположения функции.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.94

Согласованная пара и разбор сторожа обмена.

- Пара 1.0.93 + 2.8.18 проверена на живом хосте после перезапуска DSH: `pair-smoke` 8/8; gate записи 77/77 на дереве тега `v1.0.93`; доставка писем в живые сессии; shadow — 0 расхождений; версии пары зафиксированы.
- **Включает всё из 1.0.93.** Физический запрет записи (0482), детектор записи
  по факту (0478), финализация приёмки (0485), честный обмен (0486/0487/0489)
  и **Пересборка выпуска** с исправлениями 0498 и 0502.
- **Разбор `exchange-watch.js` на десять модулей.** `exchange-log`,
  `exchange-presence`, `exchange-seen-file`, `exchange-pending`,
  `exchange-journal`, `exchange-telemetry`, `exchange-boxes`,
  `exchange-boxes-pass`, `exchange-folders`, `exchange-contracts`; файл
  сократился с 5766 до 3889 строк, поведение проверено наборами, каждый шаг —
  только перемещение.
- **`tools/release-verify.mjs`.** Профильные наборы проверяются на коммите релиза
  в отдельном worktree; известные платформенные расхождения называются.
- **`docs/PUBLISHING.md`.** Объясняет, что чистота гарантируется для
  публикуемого набора, а не для всего дерева.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием `0467` позже,
контракты оставлены как есть.

## 1.0.93

Физический запрет записи, честный обмен и узкая финализация приёмки.

- **Физический запрет записи через оболочку.** Раннер песочницы на `unshare`
  (0482/0483): `ro-bind` продуктовых каталогов, `/proc` в PID-namespace, живые
  фоновые процессы. Вне защищённого воркспейса действует предупреждение о
  деградации — защита там не притворяется полной (0484).
- **Детектор записи по факту в shadow-журнале.** Запись определяется по
  фактическому эффекту, а не только по разобранной команде (0478).
- **Гейт оболочки.** Закрыты ложные отказы (0474), `node -e` с порождением
  процессов — deny (0480), `stash drop`/`clear` — deny (0481), cd-цепочки и
  `git cherry-pick` (0468/0470).
- **Финализация приёмки инструментом плагина вне песочницы.** `git reset` на
  кандидата, восстановление снимка приёмки и metadata-коммит делает
  `project_graph_finalize`, а не временное ослабление политики (0485).
- **Обмен.** Вручение в живую сессию узла и честная отметка «прочитано» (0486),
  единый факт прочтения через union отметок (0487), граница временных хранилищ
  только для автоподписки (0489).
- **Безмодельный таймкипер.** Уведомления таймкипера не требуют модели (0476).
- **Базовые спеки 13 классов и «первое чтение структуры».** (0472)
- **Проверка постановки до замка.** (0471/0477)
- **Маршрутный приёмщик.** (0467/0470)
- **Пересборка выпуска.** Нейтральный путь в тесте обмена и исправление классификации доставки
  (handle-доставка — не «шина») вошли в опубликованный `v1.0.93` пересборкой: содержимое тега
  проверено, задачи 0498/0502 в истории тега не значатся.

### Исторический долг

Задания `0001, 0002, 0003, 0004, 0009, 0058, 0332, 0333, 0334` принимались с
`acceptor=coordinator`; маршрутный приёмщик введён заданием 0467 позже, контракты
оставлены как есть, приёмки оформлены новыми заданиями, миграция — отдельной
задачей.

## 1.0.92

Видно, когда сработает монитор, что делал таймкипер и что лежит в прогонах.

- **Дни недели у периода монитора.** Период действует по выбранным дням: в панели
  семь переключателей Пн…Вс. Днём периода считается день начала, поэтому
  предупреждение о понедельничном останове приходит в воскресенье.
- **Журнал таймкипера в настройках узла.** Экран показывает последние пять суток,
  новые записи сверху; причина отказа чтения — одной строкой.
- **Уведомления таймкипера идут своим журналом.** Сообщения таймкипера больше не
  проходят через очередь обмена, а конец останова прощается отдельной фазой.
- **Хранилище прогонов читается окном.** Прогоны читаются окном с кэшем, дубли
  записей сливаются, а старые записи убираются.

## 1.0.91

Письмо находит адресата по имени, а пути папки — свои объявленные пути.

- **Адресат письма разрешается при записи.** Получатель больше не угадывается при
  доставке: имя разрешается в момент записи — по ярлыку участника, по пути или по
  устаревшему адресу, — а неизвестный адресат даёт отказ с подсказкой, а не письмо
  в никуда.
- **Единый резолвер идентичности и учёт объявленных путей папки.** Разрешение имён
  собрано в один резолвер: он учитывает объявленные пути папки и в области обмена,
  и в составе папки, поэтому ярлык, путь и id больше не расходятся между собой.
- **Объявленные пути папки доходят до чтения.** Путь, объявленный владельцем,
  сохраняется как есть и без подмены метками: чтение и запись идут по тому пути,
  который объявлен, а не по тому, который подставился по дороге.
- **Отмена задания убирает свои артефакты.** Снятое задание не оставляет за собой
  своих файлов: отмена прибирает артефакты, а не только помечает задание снятым.

## 1.0.90

Таймкипер больше не молчит, а его письма видно в журнале.

- **Гарантированная доставка уведомления таймкипера.** Доставка стала лестницей
  каналов: живая сессия координатора → письмо в ящик обмена воркспейса → запись
  в журнал. Отсутствие живой сессии больше не обрывает уведомление, а каждая
  запись журнала несёт поле `deliveredVia` (`session` | `letter` | `journal`):
  видно, каким каналом дошло и почему не дошло предыдущим.
- **Адресация письма — ярлыку своего воркспейса.** Поле `To` письма таймкипера
  называет получателя, а не id узла (`coordinator`): ярлык берётся из карты
  `participants`, а если её нет — имя каталога корня. Свой ящик корня идёт
  первым, общий hub — вторым.
- **Проверка `review.json` движковым валидатором `checkReviewArtifact`.** Форму
  `review.json` (непустые `reviewer`/`reviewerNode` и `verdict`) проверяет CLI
  движка `check-review.mjs --json` до спавна приёмщика, а не приёмка после
  лишнего прогона ревьюера; в проекте без движка проверка отвечает
  `available: false` и приёмка идёт как раньше.
- **Журнал срабатываний таймкипера.** Каждая активация пишется в журнал прогонов
  записью `kind: 'timekeeper'` с фазой, текстом уведомления и каналом доставки.
  Ключ записи — момент активации, поэтому повторный тик того же момента
  переписывает запись, а не плодит вторую, и факт переживает перезапуск.
