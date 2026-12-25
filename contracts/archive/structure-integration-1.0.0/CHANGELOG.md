# CHANGELOG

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
