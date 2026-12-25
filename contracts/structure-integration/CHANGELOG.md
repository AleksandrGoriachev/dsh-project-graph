# CHANGELOG

## 1.1.0 — 2026-12-23

Аддитивный minor к 1.0.0: `apiVersion` остаётся `v1`,
`structureContract: 1`, `compatibility.minReader: 1.1.0`. Все схемы,
примеры и записи 1.0.0 остаются валидными; обязательные поля не
добавлялись. Пакет 1.0.0 сохранён неизменяемым снимком в
`contracts/archive/structure-integration-1.0.0/` и используется для
`compat --previous`.

- новая surface-схема `node-ref` (`schemas/node-ref.schema.json`), пример
  `examples/node-ref.json` и mustPass/mustFail-фикстуры; описана семантика
  полей и формулы `promptSha256`, `configSha256`, `templateSha256`,
  `artifactSha256`; `configSha256` и workflow `baseline.sha256` — разные
  объекты, их равенство не требуется;
- в `consent.schema.json` и inline `$defs.consent` схемы `department`
  добавлены необязательные node-scoped поля `scope.nodeMetadata`,
  `scope.nodePrompts`, `scope.nodeRuns` (boolean) и необязательный
  `targets` — host-mediated allowlist для read-only снимков узлов
  (`workspace` обязателен, `departmentId`/`nodeId` необязательны);
  `foreignWorkspaces` остаётся `const: false`, произвольный доступ в чужой
  воркспейс запрещён; default deny и исполнение — 0772/0773;
- в `department.schema.json` для `template.nodes[]` добавлено необязательное
  поле `provider` (string, minLength 1); обязательные поля узла не
  менялись;
- mustPass/mustFail покрывают node-ref, consent с node-scope/targets,
  department с provider, targets без workspace/с лишним полем/пустые и
  нестроковый provider;
- product-код 1.1.0, inventory API, effective model/provider resolution,
  class mapping/класс `analyst`, apply/audit и UI в 0771 не входят;
- README, checklist и версия manifest обновлены до 1.1.0.
- дополнение 0776 в версии 1.1.0 (версия пакета не меняется):
  surface-схема `node-inventory` с `nodes[]`, `libraryEntries[]` и
  `$defs.libraryEntry`, пример и mustPass/mustFail-фикстуры; в targets
  `consent.schema.json` и inline `$defs.consent` схемы `department`
  добавлено условие `nodeId` требует `departmentId` (без пина версии
  отдела и без изменения required `workspace`); README/checklist
  дополнены разделами про node-inventory и подтверждённые владельцем
  API/consent-решения (Cordis `structure.inventory.v1`, host resolution,
  default deny, TTL/expiresAt, флаги node-scoped данных, запреты,
  канонические ошибки/аудит, provider resolution без fallback,
  `nodeConfigSha256` не вводится); product-код inventory/consent остаётся
  в задачах 0772/0773.
- эрратум 0781 (версия пакета не меняется): удалено ошибочное
  утверждение README, что generic install standard, library/installed-record
  lifecycle, consent/notice/automation, guards, generic UI и
  release/acceptance gate выполняются задачами 0772–0775; зафиксировано
  фактическое разделение: 0772–0775 — inventory/effective model/provider/
  class `analyst`, host enforcement consent/actorContext, change proposal
  → owner approval → apply/audit и UI фазы 2; 0777 — generic install
  standard, library/installed-record lifecycle; 0778 — consent/notice/
  automation и guards; 0779 — generic minimal UI; 0780 — release/
  acceptance gate и rollback; 0771/0776/0781 — контрактные задачи.
  Схемы (12), примеры (12), mustPass (20), mustFail (89), compat с 1.0.0
  не менялись; `manifest.sha256` пересчитан из-за правки README/CHANGELOG.
- дополнение 0777 в версии 1.1.0 (версия пакета не меняется): в
  `installed-record.schema.json` `folder`/`uid` исключены из безусловно
  обязательных полей и остаются обязательными только для
  `source=exchange/package` через `if`/`then`; для `source=library/manual`
  они необязательны. Это аддитивное дополнение: записи 1.0.0 и архив
  1.0.0 не ослаблены и остаются валидными. Добавлены mustPass (23) и
  mustFail (93): отсутствие folder/uid для library/manual, валидная
  exchange-запись с folder/uid, обязательность folder/uid для
  exchange/package, абсолютный folder и пустой uid. README/checklist
  описывают generic install standard, baseline+overrides, installNoteId,
  hashes/needs-peer/doctor/host-лимиты и нормализацию путей.
  Product-реализация 0777 — в `lib/node-install*.js` и
  `test/node-install.test.mjs`; `manifest.sha256` пересчитан.

## 1.0.0 — 2026-12-22

Первая версия пакета `structure-integration` (structureContract 1,
apiVersion v1, owner structure).

- manifest, sha256 содержимого пакета (кроме manifest.json), surface и
  compatibility.minReader;
- 10 JSON-схем: department, install-card, install-note, installed-record,
  consent, notice, actor-context, guard, release-rule, contract-gate-report;
- валидные примеры для каждой схемы и фикстуры mustPass/mustFail;
- декларации гарантий владельца: curator/writeSkills + guards,
  write/shell gate и read-only пресеты, scope.editStructure=false,
  read-only analyst, actor context, workspaceRequirements/needs-peer,
  consent как host object/событие, release rule после подтверждения,
  обязательный contract-gate;
- продуктовая реализация и FT-плагин в версию не входят; их машинное
  исполнение подтверждается задачами 1.1.0.
