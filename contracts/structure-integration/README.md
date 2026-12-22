# structure-integration contract 1.0.0

Канонический пакет контрактов интеграции отделов (structure) с DSH.
Владелец: **structure**. Версия контракта: **1.0.0** (SemVer),
`apiVersion: "v1"`, `structureContract: 1`.

Каноническое место в репозитории: `contracts/structure-integration/`.
После приёмки координатор копирует пакет в
`coordination/contracts/structure-integration/`; копия должна совпадать с
этим пакетом побайтно до следующей версии.

## Статус и границы

Сейчас пакет содержит **только контракт**: manifest, JSON-схемы, примеры,
фикстуры mustPass/mustFail, checklist и описание. Product-код 1.1.0
(install standard, библиотека/installed record, consent/notice/actor context,
guards, UI slot) и код FT-плагина в этот пакет **не входят**. Пакет
`workflow-readonly` ведёт отдельный владелец workflow по тому же формату
manifest/fixtures/gate.

Поля гарантий ниже — **декларации контракта**. Их машинное исполнение
обязательно в product-коде версии 1.1.0 и должно быть подтверждено
отдельными машинными тестами критериев `C-CONTRACT-*` продуктовых задач.
Режим «кооперативной» дисциплины (cooperative-only fallback), когда
гарантия держится только на согласии плагина и не проверяется хостом,
**запрещён**. Этот пакет не заявляет, что машинное исполнение уже
реализовано.

## Состав

- `manifest.json` — описание пакета; `sha256` фиксирует содержимое пакета.
- `schemas/` — 10 обязательных JSON-схем: `department`, `install-card`,
  `install-note`, `installed-record`, `consent`, `notice`, `actor-context`,
  `guard`, `release-rule`, `contract-gate-report`.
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

## installNoteId

`installNoteId` — стабильный хеш привязки department/version/artifact/contract:
нижний hex SHA-256 от UTF-8 строки

```
structure-integration\n<departmentId>\n<departmentVersion>\n<artifactSha256>\n<structureContract>
```

(без завершающего перевода строки). При изменении любого из этих полей
установочная заметка получает новый идентификатор.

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
   (для внешнего обучения — отдельное согласие).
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

## Команды gate

```sh
node tools/contract-gate.mjs --package contracts/structure-integration --mode verify --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration --mode mustpass --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration --mode mustfail --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration --mode compat \
  --previous contracts/structure-integration --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration --mode verify \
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
standing-разрешения, неверный installNoteId/версия.

## Продуктовые задачи 1.1.0

Product-код 1.1.0 должен реализовать generic install standard, библиотеку и
installed record, consent/notice/actor context, curator/writeSkills guard,
ограничение department scope и read-only аналитика, UI slot. Критерии
`C-CONTRACT-*` этих задач обязаны включать **машинные тесты исполнения**
каждой гарантии (попытка записи не-куратором отклонена, analyst не имеет
write/shell, sessions не попадают в consent по умолчанию, релиз без
подтверждения невозможен). Деклараций в этом пакете недостаточно.
