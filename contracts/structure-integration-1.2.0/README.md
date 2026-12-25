# structure-integration contract 1.2.0

Канонический пакет контрактов интеграции отделов (structure) с DSH.
Владелец: **structure**. Версия контракта: **1.2.0** (SemVer),
`apiVersion: "v1"`, `structureContract: 1`, `compatibility.minReader: 1.2.0`.

Каноническое место текущего пакета в репозитории:
`contracts/structure-integration-1.2.0/`. После приёмки координатор
копирует пакет в `coordination/contracts/structure-integration-1.2.0/`;
копия должна совпадать с этим пакетом побайтно до следующей версии.

Предыдущая версия **1.1.0** остаётся неизменной в
`contracts/structure-integration/` (shared sha256
`e4c8d872892da0216d2730ceb3597874295c53b28abee6c30c824c25b2126621`), а
версия **1.0.0** — неизменяемым снимком в
`contracts/archive/structure-integration-1.0.0/`. Эти пакеты не
переписываются; 1.1.0 и 1.0.0 используются как `--previous` для проверки
`compat`, а записи/примеры/фикстуры 1.1.0 и 1.0.0 остаются валидными под
схемами 1.2.0.

## Статус и границы

Сейчас пакет содержит **только контракт**: manifest, JSON-схемы, примеры,
фикстуры mustPass/mustFail, checklist и описание. Product-код 1.2.0
(standing install-level consent, host enforcement/активация/отзыв, интерфейс
FT) и код FT-плагина в этот пакет **не входят**; их реализация ведётся
отдельной продуктовой задачей 0793 после приёмки контракта 0792 и ревью
интерфейса FT. Продуктовый код 1.1.0 остаётся в задачах 0772–0780
(распределение — в разделе «Продуктовые задачи 1.1.0»).
Пакет `workflow-readonly` ведёт отдельный владелец workflow по тому же
формату manifest/fixtures/gate.

Поля гарантий ниже — **декларации контракта**. Их машинное исполнение
обязательно в product-коде соответствующей версии (1.1.0 — задачи
0772–0780; 1.2.0 — задача 0793) и должно быть подтверждено отдельными
машинными тестами критериев `C-CONTRACT-*` продуктовых задач.
Режим «кооперативной» дисциплины (cooperative-only fallback), когда
гарантия держится только на согласии плагина и не проверяется хостом,
**запрещён**. Этот пакет не заявляет, что машинное исполнение уже
реализовано.

## Состав

- `manifest.json` — описание пакета; `sha256` фиксирует содержимое пакета.
- `schemas/` — 12 JSON-схем: `department`, `install-card`,
  `install-note`, `installed-record`, `consent`, `notice`,
  `actor-context`, `guard`, `release-rule`, `contract-gate-report`,
  `node-ref`, `node-inventory`.
- `examples/` — по одному валидному нейтральному примеру на схему
  (`examples/<base>.json` проверяется против
  `schemas/<base>.schema.json`).
- `fixtures/mustPass/` и `fixtures/mustFail/` — фикстуры формата
  `{ "schema": "...", "value": ..., "expect": ... }`; у mustFail
  `expect = { "valid": false, "keyword": "...", "path": "..." }`.
- `checklist.md` — что заполнять в `department.json` и как пройти gate.
- `CHANGELOG.md` — история версий.

Схемы — JSON Schema draft 2020-12-совместимое подмножество, которое реально
проверяет `tools/contract-gate.mjs`: `$ref`, `type`, `required`,
`properties`, `additionalProperties`, `items`, `enum`, `const`, `pattern`,
`minLength`, `minItems`, `minimum`, `maximum`, `anyOf`, `oneOf`, `allOf`
(дополнительно поддерживаются `if`/`then`/`else`, `contains`, `uniqueItems`,
нужные самим схемам). Ошибки валидатора структурированы как
`{ path, keyword, message }`; путь начинается с `$`, свойства — через точку
(`$.requires.dsh-project-graph`), элементы массива — через `[i]`
(`$.guards[0].writers[0]`).

## sha256 пакета

`manifest.json` содержит поле `sha256` — SHA-256 содержимого всех файлов
пакета **кроме самого `manifest.json`**. Алгоритм детерминирован:

1. Рекурсивно перечислить все обычные файлы пакета (символические ссылки не
   учитываются), получить пути относительно корня пакета с прямыми слэшами.
2. Исключить файл `manifest.json` в корне пакета.
3. Для каждого файла вычислить SHA-256 его сырых байтов (нижний hex).
4. Отсортировать записи по пути (лексикографически, по возрастанию) и
   сформировать UTF-8 текст, по одной строке на файл:
   `<relativePath>\t<fileSha256>\n`.
5. `sha256` = SHA-256 этого текста (нижний hex).

Gate пересчитывает это значение и сверяет с `manifest.sha256`. Любое
изменение любого файла пакета (кроме manifest) без обновления `sha256`
делает `verify` неуспешным.

## Standing install-level consent (1.2.0)

1.2.0 — аддитивный minor к 1.1.0. Схема `schemas/consent.schema.json` (и
идентичный inline `$defs.consent` схемы `department.schema.json`) добавляет
**standing install-level `nodeMetadata` consent** — постоянное согласие
уровня установки без обязательного TTL, действующее до отзыва. Consent
нужен **только для FT-доступа** к метаданным узлов; локальный
Structure/Inventory (сам хост) им **не гейтится** и работает независимо от
FT. Установка/активация FT использует выданное хостом стоячее согласие;
владелец может отозвать его в любой момент, новые локально
зарегистрированные воркспейсы попадают в эффективный targetSet хоста, а
чужие воркспейсы — нет. Код реализации — задача 0793; контракт 0792
фиксирует только форму записи и семантику.

Standing-запись (активный grant):

```json
{
  "consentId": "consent-standing-0001",
  "departmentId": "example-department",
  "pluginVersion": "1.2.0",
  "artifactSha256": "…64 hex…",
  "structureContract": 1,
  "mode": "standing",
  "standing": true,
  "targetSet": "host-local",
  "scope": {
    "tasks": false, "workflowArtifacts": false, "handover": false,
    "anchors": false, "releases": false, "git": false,
    "exchangeLetters": false, "sessions": false, "rawSessions": false,
    "credentials": false, "foreignWorkspaces": false,
    "externalTraining": false, "nodeMetadata": true,
    "nodePrompts": false, "nodeRuns": false
  },
  "actions": ["read-only-analysis"],
  "model": { "provider": "deepseek", "model": "deepseek-v4.1-flash" },
  "estimate": { "tokens": 40000, "cost": 0.1, "currency": "USD" },
  "status": "granted",
  "at": "2026-12-25T10:00:00.000Z",
  "by": "owner-0001",
  "revokedAt": null,
  "reason": "install-level standing consent for nodeMetadata",
  "idempotencyKey": "example-department-standing-consent-1.2.0"
}
```

Правила схемы (условие `allOf`/`if`/`then`/`else`):

- **Явный standing.** Согласие считается стоячим, если `standing: true`
  или `mode: "standing"` (эквивалентные признаки; при одновременном
  указании обязаны совпадать: `mode: "request"` с `standing: true`
  невалиден). `mode: "request"`/`standing: false`/отсутствие обоих полей —
  обычное consent.
- **`targetSet: "host-local"`.** Обязателен для standing; эффективный
  targetSet = host allowlist/зарегистрированные локальные воркспейсы ∩
  scope. Явный массив `targets` в standing запрещён, а `targetSet` в
  обычном consent запрещён. `foreignWorkspaces` всегда `false`: чужой
  воркспейс не входит в host-local и недоступен.
- **Scope standing.** `scope.nodeMetadata` обязателен и `true`;
  `nodePrompts` и `nodeRuns` — `false`; остальные scope-флаги (`tasks`,
  `workflowArtifacts`, `handover`, `anchors`, `releases`, `git`,
  `exchangeLetters`, `sessions`, `rawSessions`, `credentials`,
  `foreignWorkspaces`, `externalTraining`) — `false`. Действия — только
  `["read-only-analysis"]`. Отдельные opt-in scope для prompts/runs
  остаются отдельными обычными consent с TTL.
- **Без TTL.** `expiresAt` в standing не обязателен и запрещён; стоячее
  согласие действует до отзыва. Обычные consent сохраняют обязательный
  `expiresAt`/TTL (условие `else` требует `expiresAt`; его отсутствие у
  обычного grant невалидно) и правила owner approval.
- **Владелец и аудит.** `by` — идентификатор владельца, подтверждённый
  хостом (`minLength: 1`); `at` — время выдачи; `revokedAt` — `null` для
  активного grant или ISO-8601 UTC при отзыве; `revokedBy` — необязательный
  идентификатор отозвавшего владельца; `idempotencyKey` сохраняется.
  `status` для standing — только `"granted"`; `status` `"expired"` или
  `"revoked"` схемой отклоняется. Запись с непустым `revokedAt` — это
  аудит-след отзыва: хост обязан считать её отозванной и отказывать со
  следующего вызова; активное согласие — `status: "granted"` и
  `revokedAt: null`.
- **Authority.** Триггер, actor/actorContext, consentId, standing-флаги и
  owner identity разрешает/проверяет хост на каждом вызове; браузер и
  FT-плагин не могут объявить себя владельцем, выдать/активировать
  standing consent или обойти default deny. Отзыв/истечение действуют со
  следующего вызова, авто-продления нет.
- **Совместимость.** Записи 1.1.0 (и 1.0.0) без новых полей остаются
  валидными: для них срабатывает ветка `else` (требуется `expiresAt`).
  `apiVersion` остаётся `"v1"`, `structureContract: 1`.

Новые фикстуры: mustPass `consent-standing.json` (активный standing grant)
и `consent-standing-revoked-at.json` (аудит-запись с ISO `revokedAt`);
mustFail — обычный consent без `expiresAt`, standing со status
`expired`/`revoked`, с `nodePrompts`/`nodeRuns`/`tasks`/`sessions` = true,
без/с `nodeMetadata: false`, без/с неверным `targetSet`, без/с неверным
`revokedAt`, с `expiresAt`/`targets`, без `by`, с `mode: "request"` при
`standing: true`, а также обычный consent с `targetSet`. Все прежние
mustPass/mustFail 1.1.0 проверяются под схемами 1.2.0 без ослабления.

## installNoteId

`installNoteId` — стабильный хеш привязки department/version/artifact/contract:
нижний hex SHA-256 от UTF-8 строки

```
structure-integration\n<departmentId>\n<departmentVersion>\n<artifactSha256>\n<structureContract>
```

(без завершающего перевода строки). При изменении любого из этих полей
установочная заметка получает новый идентификатор.

## generic install standard и folder/uid (1.1.0, дополнение 0777)

Product-задача 0777 реализует generic install standard для library/department-
узлов: lifecycle `install`/`update`/`remove`/`rollback-installed-record`,
install-card и install-note с `installNoteId`, baseline (immutable source) и
overrides (local) раздельно с provenance, artifact/template/contract hashes,
`workspaceRequirements`/`needsPeer`, `doctor` и `consentId`. Update сохраняет
overrides и пересчитывает `installNoteId` при смене версии/артефакта, а не
маскирует изменение; установка не обходит host consent/actorContext и owner
approval. Host-side лимиты объёма/частоты inventory и библиотечного списка
настраиваются только хостом; превышение даёт структурированный отказ
`inventory-limit-exceeded`/`rate-limited` без частичной выдачи данных.

Аддитивное дополнение к `installed-record.schema.json` (версия пакета
остаётся 1.1.0): `folder` и `uid` исключены из безусловно обязательных
полей. Для `source: "library" | "manual"` они необязательны; для
`source: "exchange" | "package"` остаются обязательными (условие
`if`/`then` по `source`), поэтому записи exchange/package не ослаблены.
`folder` — нормализованный относительный POSIX-путь слота/папки установки:
абсолютные пути, drive, `~`, `..` и обратный слэш запрещены; `uid` —
стабильный instance id без path-семантики, traversal, пробелов и control.
Записи 1.0.0 и архив 1.0.0 остаются валидными; новые mustPass/mustFail
покрывают отсутствие folder/uid для library/manual, обязательность для
exchange/package и абсолютный путь.

## node-ref (1.1.0)

Новая surface-схема `schemas/node-ref.schema.json` и поверхность `node-ref`
описывают стабильную проекцию установленного library-узла. Обязательные
поля: `workspace`, `departmentId`, `departmentVersion`, `nodeId`, `classId`,
`provider`, `model`, `agentPreset`, `promptSha256`, `templateSha256`,
`artifactSha256`, `configSha256`. Необязательные: `folder`, `uid`, `role`.
`additionalProperties: false`; `consentId`, `runId`, `actorContext` и
содержимое prompt в запись не входят.

Семантика полей:

- `workspace` — идентификатор из `installed-record.workspace`, не путь
  файловой системы;
- `departmentId`, `nodeId` — идентификаторы отдела и узла
  (`^[a-z][a-z0-9-]*$`);
- `departmentVersion` — версия department/library entry (SemVer);
- `classId` — effective класс узла;
- `role` — declared slug роли (необязателен);
- `provider`, `model`, `agentPreset` — effective параметры установленного
  узла;
- `folder` — относительная папка из installed record (не абсолютный путь);
- `uid` — идентификатор установленного узла.

Формулы хэшей (значения — нижний hex SHA-256, 64 символа):

- `promptSha256` — SHA-256 UTF-8 effective prompt-строки без нормализации;
- `configSha256` — SHA-256 канонического JSON объекта
  `{agentPreset, classId, model, provider, promptSha256, role}`:
  ключи сортируются лексикографически, пробелов нет, значения — строки;
  `role` равен declared slug или `null`, если роль не объявлена;
- `templateSha256` — SHA-256 канонического JSON снимка шаблона
  `{nodes, edges}` (ключи сортируются, пробелов нет);
- `artifactSha256` — SHA-256 сырых байтов релизного артефакта.

`configSha256` и workflow `baseline.sha256` — разные объекты; равенство
между ними не требуется.

## node-inventory (1.1.0)

Новая surface-схема `schemas/node-inventory.schema.json`, поверхность
`node-inventory`, пример `examples/node-inventory.json` и
mustPass/mustFail-фикстуры описывают снимок установленных library-узлов и
шаблонных записей библиотеки. Корневые поля обязательны:
`generatedAt` (string, minLength 1), `workspace` (string, minLength 1),
`nodes` (массив), `libraryEntries` (массив); `additionalProperties: false`.
Отдельной top-level схемы `library-entry.schema.json` нет: записи
библиотеки описываются через `$defs.libraryEntry` внутри
`node-inventory.schema.json`.

`nodes[]` — установленные library-узлы. Обязательные поля:
`workspace`, `departmentId`, `departmentVersion`, `nodeId`,
`classIdDeclared`, `classIdDerived`, `classIdMismatch`, `evaluable`,
`skipReason`, `modelStatus`. Необязательные nodeRef-поля: `classId`,
`provider`, `model`, `agentPreset`, `promptSha256`, `templateSha256`,
`artifactSha256`, `configSha256`, `folder`, `uid`, `role`; их типы и
pattern-ы совпадают с `node-ref.schema.json`. При `evaluable: true`
обязательны все обязательные nodeRef-поля (`classId`…`configSha256`);
при `evaluable: false` они могут отсутствовать, но identity-поля, класс,
`skipReason` и `modelStatus` остаются. `classIdDeclared` — класс из
библиотеки/отдела, `classIdDerived` — класс из effective class mapping
(строка slug или `null`); `classIdMismatch` фиксирует расхождение.
`skipReason` — строка или `null`; `modelStatus` — непустая строка.

`nodes[]` содержит **effective** provider/model установленного узла.
`libraryEntries[]` — неустановленные/шаблонные записи библиотеки:
`departmentId`, `departmentVersion`, `nodeId`, `classId`, `role`,
`model`, `agentPreset`, `promptSha256`, `templateSha256`,
`artifactSha256`, `evaluable`, `skipReason`; необязательный `provider`.
Это шаблонные данные, а не effective-состояние установленного узла; для
установленного узла effective provider/model находятся в `nodes[]`.

`node-inventory` не заменяет `node-ref`: он встраивает nodeRef-поля в
`nodes[]` для evaluable-узлов. `nodeConfigSha256` не вводится;
`configSha256` и workflow `baseline.sha256` остаются разными объектами,
их равенство не требуется.

## node-scoped consent и targets (1.1.0)

В `schemas/consent.schema.json` и в inline `$defs.consent` схемы
`department.schema.json` добавлены необязательные поля:

- в `scope`: `nodeMetadata`, `nodePrompts`, `nodeRuns` — boolean
  (по смыслу по умолчанию `false`; исполнение — задачи 0772/0773);
- в корень consent: `targets` — непустой массив объектов
  `{ workspace, departmentId?, nodeId? }`, где `workspace` обязателен
  (string, minLength 1), `departmentId`/`nodeId` — optional по pattern
  `^[a-z][a-z0-9-]*$`, `additionalProperties: false`. Если указан
  `nodeId`, обязателен `departmentId` (условие `if`/`then` в items
  `targets` одинаково в `consent.schema.json` и в inline
  `$defs.consent` схемы `department.schema.json`); версия отдела при
  этом не пинится, а `workspace` остаётся единственным безусловно
  обязательным полем target.

`targets` — это **host-mediated allowlist** для read-only снимков узлов.
Это не общий доступ к чужому воркспейсу: `foreignWorkspaces` остаётся
`const: false`, произвольный доступ в чужой воркспейс запрещён. Default deny
и фактическое исполнение per-node consent/targets — в product-задачах
0772/0773. Старые consent-записи без `targets` и без новых scope-полей
остаются валидными; новые поля необязательны в схеме и обязательны для
новой функциональности только по смыслу.

`nodeId` без `departmentId` невалиден в `targets` обеих схем (consent и
inline consent отдела): узел не адресуется без отдела, поэтому владелец
зафиксировал зависимость `nodeId → departmentId`. Это не пин версии
отдела: `departmentVersion` в target не добавляется.

В `department.schema.json` для `template.nodes[]` добавлено необязательное
поле `provider` (string, minLength 1). Оно устраняет неоднозначность выбора
провайдера, когда одна модель доступна у нескольких провайдеров; список
обязательных полей узла не меняется, старые `department.json` остаются
валидными.

## API/consent: подтверждённые решения владельца (1.1.0)

Ниже — решения владельца от 23.12.2026 (Structure--19), зафиксированные
в контракте. Product-код inventory и host enforcement consent/actorContext
реализуется задачами 0772/0773; 0776 добавляет только контракт и эту
документацию.

- **Cordis service** `structure.inventory.v1` предоставляет методы
  `listTargets`, `inventoryNodes`, `snapshotNode` и
  `getNodeEvaluationContext`.
- **Host resolution.** `session`, `agent`, `actorContext` и `consentId`
  разрешает хост; FT-плагин не передаёт actor-поля (sessionId/runId/
  nodeId/classId/department/scope) как доверенные данные.
- **Consent и targets.** Default deny: без действующего consent и
  подходящего target доступ не выдаётся. `targets` — host-mediated
  allowlist; `nodeId` требует `departmentId`. `workspace` обязателен,
  версия отдела не пинится.
- **Node-scoped флаги.** `nodeMetadata`, `nodePrompts`, `nodeRuns` —
  независимые opt-in флаги; по умолчанию `false`. Каждый включается
  только для перечисленных targets.
- **TTL и отзыв.** `expiresAt` обязателен в consent; дефолт 24 часа
  задаёт владелец при выдаче. Авто-продления нет; отзыв действует со
  следующего вызова.
- **Запреты.** `sessions`, `rawSessions`, `credentials`,
  `foreignWorkspaces` и `externalTraining` остаются `false` в пределах
  этого consent; для них нужны отдельные правила/согласия, если это
  вообще разрешено. `foreignWorkspaces` — `const: false`.
- **Ошибки и аудит.** Ошибки канонические (единый машиночитаемый набор
  кодов для consent/targets/provider); host audit пишет события без
  содержимого prompt-ов и сырых данных сессий/воркспейсов.
- **Provider resolution.** Явный `provider` в записи узла приоритетен.
  Без явного provider: если модель доступна у единственного провайдера —
  он выбирается; если у нескольких — `model-ambiguous`; если провайдер
  не найден/недоступен — `model-unresolved`/`model-unavailable`.
  Fallback на другую модель или провайдера запрещён.
- **Хэши.** `nodeConfigSha256` не нужен; `configSha256` и workflow
  `baseline.sha256` — разные объекты, их равенство не требуется.

## Гарантии владельца (декларации контракта)

1. **Curator/writeSkills + guards.** В `department.json` обязателен хотя бы
   один guard: `protectedPaths`, `writers: ["curator"]`,
   `requiredCapability: "writeSkills"`, `capabilities: ["writeSkills"]`,
   `writeGate: true`, `shellGate: true`. Писать в защищённые пути может
   только curator с возможностью `writeSkills`.
2. **Write/shell gate.** Не-куратор не получает write/shell-инструментов с
   записью: `nonWriterPreset` и `shellNonWriterPreset` обязаны быть
   `readOnly`. Попытка записи не-куратором должна отклоняться хостом.
3. **Department scope.** `scope.editStructure` в `department.json` строго
   `false`: отдел не редактирует структуру.
4. **Read-only analyst.** При capability `analysis` роли `roles.analysis`
   обязательна и содержит `readOnly: true`, `writeTools: false`,
   `shellWrite: false`, `agentPreset`. Аналитик не имеет write/shell записи.
5. **Actor context.** `actorContext` обязателен и разрешается хостом:
   `sessionId → runId → nodeId/classId → department → scope`; поле
   `resolvedBy` фиксировано `"host"`. Контекст не подписывается и не
   принимается строкой от плагина.
6. **Workspace requirements / peer.** `workspaceRequirements` обязателен:
   curator — `required: true`, `peer: true`; skill-критик и аудитор —
   `external: true`; `autoCreate: false` у всех. Хост не создаёт узлы
   молча; при отсутствии peer/внешнего узла установка не завершается
   успешно (installed record несёт `needsPeer`, install note —
   `workspaceRequirements`).
7. **Consent только как host object/событие.** `consent` — не capability;
   статус по умолчанию `pending`, действия только `read-only-analysis`.
   Scope по умолчанию покрывает tasks/workflow-артефакты, handover, anchors,
   releases, git и exchange letters. `sessions` исключены
   (`const: false`), `rawSessions` требуют отдельного opt-in,
   `credentials`, `foreignWorkspaces` и `externalTraining` исключены
   (для внешнего обучения — отдельное согласие). Node-scoped поля и
   `targets` — opt-in по смыслу; default deny и исполнение — 0772/0773.
8. **Release rule.** Публикация — только после подтверждения владельца на
   релиз (`approvalMode: "per-release"`) либо по явному постоянному
   разрешению (`standing`) после contract-gate. `approvalBy`, `approvedAt`,
   `scope` и `contractGate` обязательны; `autoPublish: true` при
   `per-release` запрещён. Release rule — часть acceptance/release contract.
9. **contract-gate обязателен** для задач и релиза. Пакет и его копия должны
   проходить `verify`; `contract-gate-report` фиксирует результат.

## Версионирование и совместимость

- Аддитивные изменения (новые необязательные поля, новые фикстуры, новые
  схемы при сохранении старых) → **minor**.
- Ломающие изменения (удаление/сужение полей и схем, смена смысла) →
  **major** + **новый `apiVersion`** + миграция; в manifest нового major
  указывается `compatibility.previousApiVersion` с прежним `apiVersion`.
- В пределах одного `apiVersion` прежние схемы и записи `surface` не
  удаляются; изменение содержимого без роста версии запрещено.
- `compatibility.minReader` — минимальная версия читателя контракта.
- **1.2.0** — аддитивный minor к 1.1.0: `apiVersion: v1`,
  `structureContract: 1`, `minReader: 1.2.0`. Отдельный пакет
  `contracts/structure-integration-1.2.0/` (копия 1.1.0 как база); 1.1.0
  (`contracts/structure-integration/`, sha256 `e4c8d872…`) и 1.0.0 не
  переписаны. Добавлены standing install-level `nodeMetadata` consent
  (`standing`, `mode`, `targetSet: "host-local"`, `revokedAt`, `revokedBy`)
  с условиями `if`/`then`/`else`; обычные consent сохраняют обязательный
  `expiresAt`/TTL; записи 1.1.0/1.0.0 остаются валидными. Состав:
  12 схем, 12 примеров, 25 mustPass, 111 mustFail.
- **1.1.0** — аддитивный minor к 1.0.0: `apiVersion: v1`,
  `structureContract: 1`, `minReader: 1.1.0`. Добавлены необязательные
  node-scoped поля consent, `targets`, необязательный `provider` узла и
  surface `node-ref`. Дополнение 0776 в той же версии 1.1.0 добавляет
  surface `node-inventory` (с `nodes[]`/`libraryEntries[]` и
  `$defs.libraryEntry`), зависимость `nodeId → departmentId` в targets
  обеих consent-схем и разделы README/checklist про API/consent.
  Дополнение 0777 в той же версии 1.1.0 делает `folder`/`uid` в
  installed-record необязательными для `source=library/manual` и сохраняет
  их обязательность для `source=exchange/package` (условие `if`/`then`),
  добавляет mustPass/mustFail для этого правила и раздел про generic
  install standard; обязательные поля для exchange/package и 1.0.0 не
  ослаблены.
  Все схемы, примеры и записи 1.0.0 остаются валидными.
  Пакет 1.0.0 сохранён в
  `contracts/archive/structure-integration-1.0.0/`; `compat` выполняется
  против него как `--previous`.

## Команды gate

```sh
node tools/contract-gate.mjs --package contracts/structure-integration-1.2.0 --mode verify --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration-1.2.0 --mode mustpass --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration-1.2.0 --mode mustfail --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration-1.2.0 --mode compat \
  --previous contracts/structure-integration --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration-1.2.0 --mode compat \
  --previous contracts/archive/structure-integration-1.0.0 --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration-1.2.0 --mode verify \
  --out contract-gate-report.json
```

Режимы: `verify` — manifest, sha256, схемы, примеры, все mustPass и все
mustFail; `mustpass` и `mustfail` — только собственный набор фикстур;
`compat` — SemVer, `apiVersion`, `surface`, набор схем и sha256 относительно
`--previous`. `--expect pass|fail` задаёт ожидание (при `--expect fail`
успешное отклонение пакета даёт exit 0). `--out` атомарно пишет JSON
`contract-gate-report`. `--json` печатает только JSON-отчёт. Коды: 0 —
ожидание выполнено, 1 — нет, 2 — ошибка аргументов.

## Как устроены mustFail

Каждая mustFail-фикстура обязана быть отклонена валидатором именно с
указанными `keyword` и `path`. Покрыты: отсутствие обязательного поля,
неверный тип/enum, неизвестное поле, `scope.editStructure=true`,
отсутствие guards/writeSkills, writer не curator, аналитик не
readOnly/writeTools, `sessions` в согласии, отсутствие scope/actions,
нет actorContext, установленная запись без needsPeer, install note без
workspaceRequirements, релиз без подтверждения, `autoPublish` без
standing-разрешения, неверный installNoteId/версия. В 1.1.0 добавлены
mustFail для `node-ref` (нет обязательного поля, лишнее поле, плохой
хэш), для `consent.targets` (нет `workspace`, лишнее поле, пустой массив)
и для нестрокового `provider` узла; mustPass покрывают `node-ref` без
необязательных полей и с ними, consent с node-scope/targets и department с
`provider`. В 1.2.0 добавлены mustPass standing consent (активный grant и
аудит-запись с ISO `revokedAt`) и mustFail на отсутствие `expiresAt` у
обычного consent, standing со status `expired`/`revoked`, лишними
scope-флагами, неверным/отсутствующим `targetSet`, `revokedAt`, `by`, а
также standing с `expiresAt`/`targets` и обычный consent с `targetSet`. Дополнение 0776 добавляет mustPass для `node-inventory`
(evaluable-узлы и libraryEntries) и targets с парой
`departmentId`+`nodeId` в обеих схемах, а также mustFail для
`node-inventory` (нет обязательного поля, лишнее поле, evaluable без
nodeRef-поля, лишнее/недостающее поле libraryEntry, плохие pattern/тип) и
для targets с `nodeId` без `departmentId`.

## Продуктовые задачи 1.1.0

Product-код 1.1.0 должен реализовать generic install standard, библиотеку и
installed record, node-scoped consent/targets и node-ref, inventory API,
effective model/provider resolution, class mapping и класс `analyst`,
consent/actorContext enforcement, apply/audit, UI и release/acceptance gate.
Эти части в 0771 не входят; их реализация распределена между продуктовыми
задачами (план задач, а не утверждение о готовности):

- **0772** — read-only inventory узлов библиотеки, сервис
  `structure.inventory.v1`, effective model/provider resolution, class
  mapping и класс `analyst`;
- **0773** — host enforcement consent/actorContext и per-node targets,
  TTL/отзыв, node-scoped флаги;
- **0774** — node change proposal → owner approval → apply/audit;
- **0775** — UI-слот фазы 2: инвентарь и статус оценки узлов;
- **0777** — generic install standard, library/installed-record lifecycle и
  folder/uid;
- **0778** — consent/notice/automation и curator/writeSkills/guards, а также
  department scope;
- **0779** — generic minimal UI: install/status/restart/needs-peer/consent/notice;
- **0780** — release/acceptance gate, release-rule/owner approval и
  rollback.

**0771, 0776 и 0781 — контрактные задачи** (контракт 1.1.0, дополнение
node-inventory/API-consent и README-эрратум); product-код они не
реализуют. **0792 — контрактная задача 1.2.0** (standing install-level
consent); product-реализация 1.2.0, включая host enforcement standing
consent, активацию/отзыв FT и интерфейс владельца, — задача **0793**
(после ревью FT-интерфейса).

Критерии `C-CONTRACT-*` продуктовых задач обязаны включать **машинные
тесты исполнения** каждой гарантии. Деклараций в этом пакете недостаточно.
