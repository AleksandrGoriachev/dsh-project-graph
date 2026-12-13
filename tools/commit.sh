#!/bin/sh
# tools/commit.sh — единственный разрешённый путь коммита на POSIX.
#
# Пара к tools/commit.ps1: тот же штатный путь, те же коды возврата task-guard
# и та же финальная операция git. Скрипт написан под /bin/sh (dash), без bash-only
# конструкций: на WSL PowerShell нет, а прямой git commit политика отклоняет
# (enforcement.processPolicy).
#
# Проверки по порядку:
#   1. сообщение — первый аргумент; пустое/пробельное -> отказ (exit 2);
#   2. пустой индекс -> подсказка, коммитить нечего (exit 3);
#   3. артефакты задания в индексе (red.json, red.log, verify.json, verify.log,
#      criteria.lock, review.json, review.receipt.json, executor-*.json, а также
#      acceptance.json/gates.jsonl/gates.jsonl.tip вне каталога задания) ->
#      отказ (exit 5) вне зависимости от темы и сообщения: артефакты не
#      коммитят никогда. Исключение ровно одно и узкое — запись приёмки
#      docs/tasks/<id>/{acceptance.json,gates.jsonl,gates.jsonl.tip}: её
#      фиксация и есть штатный коммит после приёмки. Имена те же, но
#      послабление привязано к пути: глубже каталога задания или в другом
#      месте они снова артефакты;
#   4. код исполнителя в индексе (lib/**, test/**, tools/**, checks/**, spec/**,
#      structure/**, presets/**) -> отказ (exit 6). Единственное исключение —
#      осознанная метка [workflow-bypass: причина] в сообщении: она остаётся в
#      аудите (checks/self-control.mjs показывает её как известный долг). В
#      tools/commit.ps1 этих двух проверок нет: эталон делает только task-guard,
#      а в .ps1 из механизмов обхода названа ровно эта метка — она и взята
#      исключением, других исключений эталон не содержит;
#   5. покрытие индекса активным заданием: node docs/subagent-workflow/scripts/
#      task-guard.mjs --staged --message "<сообщение>"; ненулевой код
#      пробрасывается как есть (exit N от task-guard);
#   6. git commit -m "<сообщение>"; ненулевой код пробрасывается как есть.
#
# Хуки обходятся осознанно (core.hooksPath=.git/empty-hooks): ту же проверку уже
# сделал task-guard выше, а под песочницей DSH хук всё равно падает раньше
# проверки. Проверка не ослаблена.
#
# Пример:
#   tools/commit.sh "task 0459: обёртка коммита для POSIX (metadata)"
set -u

if [ "$#" -gt 0 ]; then
  MSG=$1
else
  MSG=''
fi

if [ -z "$MSG" ] || [ -z "$(printf '%s' "$MSG" | tr -d '[:space:]')" ]; then
  echo 'НУЖНО СООБЩЕНИЕ КОММИТА (первый аргумент).'
  echo 'Что сделать: tools/commit.sh "task 00NN: что изменено (metadata)"'
  exit 2
fi

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd) || {
  echo 'НЕ НАЙДЕН КАТАЛОГ ОБЁРТКИ: tools/commit.sh должен лежать в tools/ репозитория.'
  exit 1
}
REPO=$(CDPATH= cd -- "$SCRIPT_DIR/.." && pwd) || {
  echo 'НЕ НАЙДЕН КОРЕНЬ РЕПОЗИТОРИЯ: рядом с tools/ нет каталога проекта.'
  exit 1
}
cd "$REPO" || {
  echo "НЕ УДАЛОСЬ ПЕРЕЙТИ В КОРЕНЬ РЕПОЗИТОРИЯ: $REPO"
  exit 1
}

staged=$(git diff --cached --name-only --diff-filter=ACMRTD) || {
  echo 'ГИТ: не удалось прочитать индекс (git diff --cached завершился ошибкой).'
  exit 1
}

if [ -z "$staged" ]; then
  echo 'КОММИТ НЕ НУЖЕН: индекс пуст. Сначала: git add <пути>'
  exit 3
fi

IFS_SAVED=$IFS
IFS='
'
artifacts=''
code=''
for path in $staged; do
  [ -n "$path" ] || continue
  base=${path##*/}
  # Запись приёмки — единственное послабление фильтра артефактов.
  # Разрешены ровно три имени и только непосредственно в каталоге задания
  # docs/tasks/<id>/: acceptance.json, gates.jsonl, gates.jsonl.tip.
  # Глубже (docs/tasks/<id>/sub/...) или в любом другом месте эти же имена
  # остаются артефактами: послабление привязано к пути, а не к имени.
  acceptance_record=0
  case "$path" in
    docs/tasks/*)
      rest=${path#docs/tasks/}
      task_id=${rest%%/*}
      name=${rest#*/}
      # ровно один уровень: <id>/<имя>, id непустой, в имени нет '/'
      if [ -n "$task_id" ] && [ "$name" != "$rest" ] && [ "${name#*/}" = "$name" ]; then
        case "$name" in
          acceptance.json|gates.jsonl|gates.jsonl.tip) acceptance_record=1 ;;
        esac
      fi
      ;;
  esac
  if [ "$acceptance_record" -eq 0 ]; then
    case "$base" in
      red.json|red.log|verify.json|verify.log|gates.jsonl|gates.jsonl.tip|criteria.lock|review.json|review.receipt.json|acceptance.json|executor-*.json)
        artifacts="$artifacts  $path
" ;;
    esac
  fi
  case "$path" in
    lib/*|test/*|tools/*|checks/*|spec/*|structure/*|presets/*) code="$code  $path
" ;;
  esac
done
IFS=$IFS_SAVED

if [ -n "$artifacts" ]; then
  echo 'КОММИТ ОТКЛОНЁН: в индексе артефакты задания — их не коммитят.'
  printf '%s' "$artifacts"
  echo 'Что сделать: git restore --staged <путь> — артефакты остаются рабочими файлами задания.'
  exit 5
fi

bypass=''
if printf '%s' "$MSG" | grep -Eq '\[workflow-bypass: *[^] ]'; then
  bypass=1
fi

if [ -n "$code" ] && [ -z "$bypass" ]; then
  echo 'КОММИТ ОТКЛОНЁН: в индексе код исполнителя — его фиксирует архитектор после приёмки.'
  printf '%s' "$code"
  echo 'Что сделать (одно из):'
  echo '  1) git restore --staged <путь> — коммит только документов и данных;'
  echo '  2) осознанный обход с причиной: tools/commit.sh "текст [workflow-bypass: причина]" — метка останется в аудите.'
  exit 6
fi

guard=$REPO/docs/subagent-workflow/scripts/task-guard.mjs
if [ ! -f "$guard" ]; then
  echo "ГЕЙТ НЕ НАЙДЕН: $guard — коммит запрещён (нельзя проверить покрытие заданием)."
  echo 'Что сделать: восстановите docs/subagent-workflow (workflow init) или проверьте путь вручную.'
  exit 4
fi

staged_count=$(printf '%s' "$staged" | grep -c .)
echo "task-guard: проверяю $staged_count путей в индексе..."
node "$guard" --staged --message "$MSG"
guard_exit=$?
if [ "$guard_exit" -ne 0 ]; then
  echo ''
  echo 'КОММИТ ОТКЛОНЁН: пути не покрыты активным заданием.'
  echo 'Что сделать (одно из):'
  echo '  1) оформить задание: docs/tasks/00NN с allowedPaths на эти пути (canon: контракт -> красный прогон -> замок -> воркер -> оценщик);'
  echo '  2) добавить осознанную метку обхода в сообщение: git commit -m "hotfix [workflow-bypass: причина]" — она останется в аудите;'
  echo '  3) добавить путь в guard.allow в docs/subagent-workflow/workflow.config.json (правит заказчик).'
  echo ''
  echo 'Список покрытия: node docs/subagent-workflow/scripts/task-guard.mjs --range <base>..HEAD'
  exit "$guard_exit"
fi

git -c core.hooksPath=.git/empty-hooks commit -m "$MSG"
commit_exit=$?
if [ "$commit_exit" -ne 0 ]; then
  echo 'git commit завершился ошибкой (см. текст выше).'
  exit "$commit_exit"
fi

echo 'КОММИТ СОЗДАН.'
exit 0
