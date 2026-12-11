# Инвентаризация lib/client.js для рефакторинга (28.11.2026)

Выполнено на deepseek-v4-pro (lead), без правки кода. Все замеры — по HEAD `7110162`.
Файл: 13 697 строк = 10 756 кода + 2 485 комментариев + 502 пустых (страж: 13 744).

## 1. Структура

- Монолит `createView` — строки 4913–13400, **8 488 строк**: состояние, загрузка, все рендеры, хендлеры.
- 484 объявления; рендер-функции по 40–270 строк (крупные: renderCanvas 264, renderPortal 239, renderFolderEditor 234, renderNodeEditModal 229, renderNodeInfo 210, renderDetails 210, renderValidatorTab 204, renderWorkflowStrip 191, renderLibrary 188, renderBuilder 181, renderAnchorsMenu 169).
- 161 тест-экспорт `exports.__*` (строки 13432–13679); 6 прямых `fetch` (1079 — помощник fetchJson, 5860, 5951, 6014, 6085, 6663); 114 вызовов `h("button"`.

## 2. Дубли (48 кластеров по ≥4 строк, главные)

| Кластер | Строки | Повторов | Шов |
| --- | --- | --- | --- |
| Оболочка диалога `role:dialog` + `aria-modal` + футер | 8740/8794/9152/9220 и др.; S.modalFooter ×11 | 9 диалогов | `modalShell({title, body, footer, width})` |
| Кнопки: S.buttonPrimary ×23, danger (color: T.danger) ×14, прочие из 114 | — | — | `button({tone, label, …})` только для идентичных форм |
| Блок ошибки S.error/errorTitle/fix | 3785, 8249, 9025, 9088, 9261, 10349… | 5 блоков по 3 строки | `errorNote({what, why, fix})` |
| Подсказки S.hint | ×94 | — | `hint(text)` (обёртка, экономия на многострочных) |
| Заголовок секции (marginTop 2px, fontWeight 600, fontSize 12px) | 7681, 7760, 7865, 8187, 8211 | 5 | `sectionTitle(text)` |
| Сброс состояния окна узла | setNodeEditor(null)-цепочки 11514/11582/11740 (+5342, 5636 для якорей/live) | 3–5 | `resetNodeEditor()`, `resetAnchors()`, `resetLive()` |
| Обвязка fetch: `.then(response=>response.json()…)` | 6015–6018, 6090–6093 | 2+ | перевести на `fetchJson` (уже есть, 1079) |
| Карта failure→message/fix | 5912, 5935, 5980 | 3 | `failureView(failure)` |
| updateBlockState ветки (state?…:…) | 6155–6162, 6216–6219 | 2 | один вызов updateBlockState |
| Клавиатурный хендлер Enter/Space | 2622, 9815, 9848 | 3 | `activateKey(event, fn)` |
| Геометрия rect/path | 2565, 3508, 1670/9637 | 2 | оставить (мелочь, рискованно) |

## 3. Мёртвый код — проверено, экономии почти нет

18 тест-экспортов без ссылок в test/, checks/, docs/tasks/, tools/ (bindingView, isTimekeeperNode, nodeMonitorDraft, nodeMonitorBody, nodeModelView, builderNodeRoute, reopenFolderEditor, workspaceName, registryEntry, similarWorkspaces, anchorsBadgeLayout, linkKinds, linkEdge, linkDuplicate, linkListRows, settingsFooterStyle, validatorAnchor, unreadResolveActions).

**Уточнение после проверки внутренних ссылок (28.11, 14:40):** все 18 объявлений **используются внутри файла** (у каждого 2–5 внутренних обращений; два — `ANCHORS_BADGE_LAYOUT` и `LINK_KINDS` — константы). Полностью мёртвых тел нет. Удаляемы только 18 строк `exports.__…`, экономия ~18 строк, ценность — гигиена, а не место.

Решение: отдельной задачей не выносить, приложить к первой же правке файла (0420 или 0421).

## 4. Оценка экономии и риска

| Шов | Экономия, строк | Риск |
| --- | --- | --- |
| Мёртвые экспорты (18×1, тела используются) | ~18 | низкий |
| errorNote + sectionTitle + hint | ~30–50 | низкий |
| modalShell (9 диалогов) | ~60–90 | средний (структуры различаются) |
| button с тонами (идентичные формы) | ~60–120 | средний |
| fetch→fetchJson + failureView + updateBlockState | ~40–60 | низкий-средний (семантика ошибок) |
| reset-хелперы | ~15–25 | низкий |
| ИТОГО реалистично | **250–400** | — |
| При углублении (унификация рендеров секций, каталог/билдер/обмен) | до 800–1200 | высокий, только после серии |

После серии 0420–0424 `lib/client.js` уходит под 13 400 и получает запас ≥300 строк на новые вкладки/экраны.

## 5. Чего НЕ трогать

- `nodeTabs()` — охраняемый факт проверок 0162/0122 (три вкладки окна); вкладки добавляются только concat-ом, как «Якоря» (0302).
- Секцию «Логи таймкипера» (0418) и «Монитор» — свежие, не рефакторить в той же серии.
- Комментарии-правила в шапке файла и комментарии о безопасности.
- `nodeFormFields`/`linkEditorView` контракты (на них завязаны проверки 0126/0162).
- Всё, что рендерит тест-обвязка client.test.mjs: любое изменение должно оставить 153/153 зелёным.

## 6. Порядок работ (серия задач, ≤250 строк диффа каждая)

**Факты серии:**

- **0420** (16:23, принята): 10 копий оболочки → `modalShell`, **−43 строки** (прогноз −60…−90 переоценён: ширины/головы/футеры разные, 18 строк экспорта — мелочь).
- **0421** (18:30, принята): фабрика `uiButton` с тонами, 25 кнопок переведено, `h("button")` 114 → 90, **−74 строки**.
- **0422** (21:00, принята): `fetch(` → `fetchJson`/`requestJson` (2 вхождения), `failureView`, `updateBlockModel`, **−30 строк**; публикация больше не берёт `docs/workflow/`.
- Итог с 0418: `lib/client.js` **13 743 → 13 551** (−192). Остаток серии: 0423 — reset-хелперы и финальный замер.

| Задача | Содержание | Критерий |
| --- | --- | --- |
| 0420 | **оболочка диалога** `modalShell` на 9 местах в 6 рендерах (renderValidatorWindow, renderNodeInfo ×2, renderFolderEditor, renderFolderDeleteConfirm, renderNodeDeleteConfirm, renderAnchorsWindow, renderAnchorsMenu ×2) + 18 строк мёртвых экспортов | client.test 153/153, size-guard, отчёт «до/после» |
| 0420-б (альтернатива «сначала безопасное») | только 18 строк экспортов + `errorNote` (5 блоков) | ~20 строк экономии, диф ~40 |
| 0421 | modalShell на 9 диалогах | client.test, size-guard, визуальный diff-отчёт |
| 0422 | button с тонами на идентичных формах | client.test, size-guard |
| 0423 | fetch→fetchJson, failureView, updateBlockState-дедуп | client.test, timekeeper-log-route, size-guard |
| 0424 | reset-хелперы + финальный замер | client.test, size-guard, отчёт сэкономили-строки |
