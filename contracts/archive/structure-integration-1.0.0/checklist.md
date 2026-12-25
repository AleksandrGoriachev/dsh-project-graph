# Checklist: отдел / FT и `department.json`

Пакет: `contracts/structure-integration` v1.0.0, `apiVersion: "v1"`,
`structureContract: 1`, владелец **structure**. Схема отдела — нейтральная:
FT присылает свой `department.json`, заполненный по
`schemas/department.schema.json`; FT-специфичных полей в схеме и примерах нет.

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
- `notice`: `installNoteId` (стабильный SHA-256 по формуле из README) и
  `singleNotification: true`;
- `actorContext`: `sessionId`, `runId`, `nodeId`, `classId`, `department`,
  `scope`, `resolvedBy: "host"`;
- `ui`: общий слот (`slot`) и `phase: 2`.

## Опциональные поля

- `roles.analysis` — не требуется, если capability `analysis` не заявлена
  (при заявленной capability роль обязательна);
- `guards[].guardId`, `template.edges[].kind`;
- `actorContext.resolvedAt`;
- `install-note.consentId`;
- `install-card.engines.node`, дополнительные зависимости в `requires`
  (строки), `release-rule.contractGate.report`;
- `template.edges` может быть пустым, если отдел состоит из одного узла.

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
node tools/contract-gate.mjs --package contracts/structure-integration --mode verify --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration --mode mustpass --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration --mode mustfail --expect pass
node tools/contract-gate.mjs --package contracts/structure-integration --mode compat \
  --previous contracts/structure-integration --expect pass
```

Для своего `department.json` проверьте его против
`schemas/department.schema.json` тем же валидатором/фикстурой. После
приёмки пакет копируется в `coordination/contracts/structure-integration/`;
FT получает эту копию, схему и checklist. Product-код 1.1.0 и реализация
FT в пакет не входят.
