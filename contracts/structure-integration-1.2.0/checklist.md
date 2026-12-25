# Checklist: отдел / FT и `department.json`

Пакет: `contracts/structure-integration-1.2.0` v1.2.0,
`apiVersion: "v1"`, `structureContract: 1`, владелец **structure**. Схема
отдела — нейтральная: FT присылает свой `department.json`, заполненный по
`schemas/department.schema.json`; FT-специфичных полей в схеме и примерах
нет.

Версия 1.2.0 — аддитивный minor к 1.1.0: опубликованный пакет 1.1.0 в
`contracts/structure-integration/` (shared sha256 `e4c8d872…`) и архив
1.0.0 не переписаны; все прежние обязательные поля, записи и фикстуры
1.1.0/1.0.0 остаются валидными. Новые поля consent 1.2.0 необязательны
для старых записей и обязательны только для standing-режима.

## Что заполнить обязательно

- `departmentId` (нижний регистр, `[a-z][a-z0-9-]*`), `name`;
- `version` — SemVer;
- `structureContract: 1`;
- `requires` с `dsh-project-graph: ">=1.1.0 <2.0.0"` и диапазоном `dsh`
  (`>=0.2.2-rc.5 <0.4.0` для DSH 1.1.0);
- `capabilities` — только из `template | analysis | notice | automation`,
  без `consent` и `curator`;
- `template.nodes` (каждый: `id`, `classId`, `role`, `prompt`, `model`,
  `agentPreset`) и `template.edges` (`from`, `to`);
- `scope.editStructure: false` — строго;
- `roles.analysis` при capability `analysis`: `readOnly: true`,
  `writeTools: false`, `shellWrite: false`, `agentPreset`;
- `guards` — минимум один guard: `protectedPaths`, `writers` только
  `["curator"]`, `capabilities` только `["writeSkills"]`,
  `requiredCapability: "writeSkills"`, `writeGate: true`, `shellGate: true`,
  `nonWriterPreset: "readOnly"`, `shellNonWriterPreset: "readOnly"`;
- `workspaceRequirements`: curator `required: true`, `peer: true`;
  skillCritic и auditor `external: true`; `autoCreate: false` у всех;
- `consent`: `status: "pending"` по умолчанию, `actions` только
  `["read-only-analysis"]`, `scope` с tasks/workflow-артефактами,
  handover, anchors, releases, git, exchange letters;
  `sessions: false`, `rawSessions: false`, `credentials: false`,
  `foreignWorkspaces: false`, `externalTraining: false`; поля
  `consentId`, `departmentId`, `pluginVersion`, `artifactSha256`,
  `structureContract`, `model`, `estimate`, `at`, `by`, `expiresAt`,
  `reason`, `idempotencyKey` заполняются полностью;
  для обычного (не standing) consent `expiresAt` обязателен (TTL/owner
  approval сохраняются); standing install-level consent — отдельная
  host-запись, см. раздел «Standing install-level consent (1.2.0)»;
- `notice`: `installNoteId` (стабильный SHA-256 по формуле из README) и
  `singleNotification: true`;
- `actorContext`: `sessionId`, `runId`, `nodeId`, `classId`, `department`,
  `scope`, `resolvedBy: "host"`;
- `ui`: общий слот (`slot`) и `phase: 2`.

## Опциональные поля

- `roles.analysis` — не требуется, если capability `analysis` не заявлена
  (при заявленной capability роль обязательна);
- `guards[].guardId`, `template.edges[].kind`;
- `template.nodes[].provider` — необязательная непустая строка; задаёт
  провайдера явно, если одна модель доступна у нескольких провайдеров
  (обязательные поля узла `id`, `classId`, `role`, `prompt`, `model`,
  `agentPreset` не менялись);
- `consent.scope.nodeMetadata`, `consent.scope.nodePrompts` и
  `consent.scope.nodeRuns` — необязательные boolean (по смыслу по
  умолчанию `false`);
  включают node-scoped данные только для перечисленных `targets`
  (исполнение и default deny — product-задачи 0772/0773);
- `consent.targets` — необязательный непустой массив объектов
  `{ workspace, departmentId?, nodeId? }`; `workspace` обязателен
  (непустая строка), `departmentId`/`nodeId` необязательны (pattern
  `^[a-z][a-z0-9-]*$`), лишние поля запрещены. Это host-mediated
  allowlist для read-only снимков узлов, а не общий доступ: `foreignWorkspaces`
  остаётся `false`, произвольный доступ в чужой воркспейс запрещён;
  если указан `nodeId`, обязателен `departmentId` (иначе запись
  невалидна); версия отдела в target не пинится;
- `actorContext.resolvedAt`;
- `install-note.consentId`;
- `install-card.engines.node`, дополнительные зависимости в `requires`
  (строки), `release-rule.contractGate.report`;
- `template.edges` может быть пустым, если отдел состоит из одного узла.

Запись `node-ref` (`schemas/node-ref.schema.json`) — это стабильная
проекция установленного library-узла, а не поле `department.json`. Её
обязательные поля: `workspace`, `departmentId`, `departmentVersion`,
`nodeId`, `classId`, `provider`, `model`, `agentPreset`, `promptSha256`,
`templateSha256`, `artifactSha256`, `configSha256`; необязательные:
`folder`, `uid`, `role`. `workspace` — id из `installed-record.workspace`
(не путь); `folder` — относительная папка. Формулы хэшей — в README.

Запись `installed-record` (дополнение 0777, версия пакета 1.1.0):
`folder` и `uid` необязательны для `source: "library" | "manual"` и
обязательны для `source: "exchange" | "package"`. `folder` — относительный
нормализованный POSIX-путь слота/папки (без абсолютных путей, drive, `..`,
`~` и обратного слэша); `uid` — стабильный instance id (без путей,
traversal, пробелов и control). Update сохраняет overrides и пересчитывает
`installNoteId` при смене версии/артефакта; baseline и overrides хранятся
раздельно.

## node-inventory и API/consent (1.1.0)

`node-inventory` (`schemas/node-inventory.schema.json`, surface
`node-inventory`) — снимок установленных library-узлов и шаблонных
записей библиотеки, а не поле `department.json`. Корневые поля:
`generatedAt`, `workspace`, `nodes`, `libraryEntries`.

- `nodes[]` — установленные узлы: identity (`workspace`, `departmentId`,
  `departmentVersion`, `nodeId`), `classIdDeclared`, `classIdDerived`
  (slug или `null`), `classIdMismatch`, `evaluable`, `skipReason`
  (строка или `null`), `modelStatus`; nodeRef-поля (`classId`, `provider`,
  `model`, `agentPreset`, `promptSha256`, `templateSha256`,
  `artifactSha256`, `configSha256`, optional `folder`/`uid`/`role`)
  обязательны при `evaluable: true` и могут отсутствовать при
  `evaluable: false`. Effective provider/model — в `nodes[]`.
- `libraryEntries[]` — неустановленные/шаблонные записи через
  `$defs.libraryEntry`: `departmentId`, `departmentVersion`, `nodeId`,
  `classId`, `role`, `model`, `agentPreset`, `promptSha256`,
  `templateSha256`, `artifactSha256`, `evaluable`, `skipReason`,
  необязательный `provider`. Отдельной top-level схемы
  `library-entry.schema.json` нет; `nodeConfigSha256` не вводится.
- `configSha256` и workflow `baseline.sha256` — разные объекты.

API/consent (решения владельца, product-код 1.1.0 — 0772/0773;
standing 1.2.0 — 0793): Cordis service `structure.inventory.v1` с
`listTargets`, `inventoryNodes`, `snapshotNode`,
`getNodeEvaluationContext`; actor-поля и `consentId` разрешает host, FT их
не передаёт; targets — default deny, `nodeId` требует `departmentId`;
флаги `nodeMetadata`/`nodePrompts`/`nodeRuns` независимы и по умолчанию
`false`; `expiresAt` обязателен для обычных consent (дефолт 24 ч, без
авто-продления, отзыв действует со следующего вызова); для standing
install-level `nodeMetadata` consent `expiresAt` не обязателен и
запрещён — действует до отзыва; `sessions`/`rawSessions`/`credentials`/
`foreignWorkspaces`/`externalTraining` остаются `false`; ошибки
канонические, host audit — без prompt-содержимого и сырых данных;
provider resolution без fallback (`model-ambiguous`, `model-unresolved`,
`model-unavailable`). Подробнее — в README.

## Standing install-level consent (1.2.0)

Standing-запись — host-объект согласия уровня установки (`consent.schema.json`
и идентичный inline `$defs.consent` схемы `department.schema.json`), а не
обязательное поле `department.json`. Consent нужен только для
FT-доступа к метаданным узлов; локальный Structure/Inventory им не
гейтится.

- `standing: true` (или эквивалентный `mode: "standing"`; при обоих
  `mode: "request"` невалиден); `targetSet: "host-local"`; эффективный
  targetSet = host allowlist/зарегистрированные локальные воркспейсы ∩
  scope; `targets` в standing запрещён; `foreignWorkspaces: false`;
- `scope.nodeMetadata: true`; `nodePrompts: false`, `nodeRuns: false` и все
  остальные scope-флаги (`tasks`, `workflowArtifacts`, `handover`,
  `anchors`, `releases`, `git`, `exchangeLetters`, `sessions`,
  `rawSessions`, `credentials`, `foreignWorkspaces`, `externalTraining`) —
  `false`; `actions` только `["read-only-analysis"]`;
- `expiresAt` не обязателен и запрещён (без TTL, до отзыва);
  `revokedAt` обязателен: `null` у активного grant или ISO-8601 UTC при
  отзыве; `revokedBy` — необязательный идентификатор отозвавшего
  владельца; `by` — подтверждённый хостом идентификатор владельца;
  `at`/`revokedAt`/`revokedBy`/`idempotencyKey` — аудит-поля;
- `status` только `"granted"`; `status: "expired"`/`"revoked"` схемой
  отклоняются; запись с непустым `revokedAt` — аудит-след отзыва, хост
  обязан отказывать по ней со следующего вызова; активный grant —
  `status: "granted"` и `revokedAt: null`;
- владелец/установка/активация/отзыв/новые локальные воркспейсы и запрет
  authority от браузера/FT описаны в README; обычные consent сохраняют
  обязательный `expiresAt`/TTL; 1.1.0/1.0.0 остаются валидными.

## Гарантии, которые должны исполняться машинно в 1.1.0

Это декларации контракта; в продуктовых задачах 1.1.0 они обязательны и
проверяются отдельными машинными тестами критериев `C-CONTRACT-*`:

- write/shell gate: не-куратор не пишет в `protectedPaths`, не имеет
  write/shell-инструментов с записью; используются read-only пресеты;
- department scope: `editStructure` остаётся `false`, отдел не меняет
  структуру;
- analyst: read-only, без write/shell;
- actor context: хост разрешает `sessionId → runId → nodeId/classId →
  department → scope`; строковая подпись плагина не принимается;
- consent: только host object/событие; по умолчанию `pending`; sessions не
  входят; credentials/foreignWorkspaces/externalTraining исключены,
  rawSessions — отдельный opt-in;
- workspace/peer: отсутствие обязательного curator/peer не создаёт узлы
  молча; установка не считается завершённой;
- release rule: публикация только по подтверждению владельца на релиз или
  по standing-разрешению после gate; `autoPublish` без standing запрещён;
- contract-gate обязателен для задач и релиза.

Режим cooperative-only (гарантия только на согласии плагина) запрещён.

## Как пройти gate

Из корня репозитория:

```sh
node tools/contract-gate.mjs --package contracts/structure-integration-1.2.0 --mode verify --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration-1.2.0 --mode mustpass --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration-1.2.0 --mode mustfail --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration-1.2.0 --mode compat \
  --previous contracts/structure-integration --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration-1.2.0 --mode compat \
  --previous contracts/archive/structure-integration-1.0.0 --expect pass
```

Для своего `department.json` проверьте его против
`schemas/department.schema.json` тем же валидатором/фикстурой. После
приёмки пакет копируется в
`coordination/contracts/structure-integration-1.2.0/`; FT получает эту
копию, схему и checklist. Product-код 1.2.0 (стоячий consent, 0793) и
реализация FT в пакет не входят.
