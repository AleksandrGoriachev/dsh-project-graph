# Отчёт: bwrap-совместимый раннер DSH на unshare (0482)

Дата: 2026-12-03. Статус: **прототип-шим**, в репозитории; конфиг DSH не менялся.

## Что сделано

- `lib/bwrap-shim.js` — чистая `planShim(argv)`: разбор bwrap-профиля и сборка shell-скрипта.
- `tools/bwrap-shim.mjs` — CLI: `unshare --user --map-root-user --mount [--pid --fork] [--kill-child] --
  sh -c '<script>' bwrap-shim <command...>`; `--probe` → 0/125; без namespace — 125.
- Профиль DSH: `--ro-bind / / --dev /dev --unshare-pid --proc /proc --die-with-parent
  [--tmpfs /tmp] [--bind <root> <root>] -- <argv>`; сверх bwrap после `--bind root root` шим
  ro-remount'ит продуктовые подкаталоги `${root}/{lib,test,tools,checks,spec,presets,structure}`.

## Доказательство ro/rw

Полный профиль DSH на временном дереве вне `/tmp` (`/var/tmp/...`):

```text
$ node tools/bwrap-shim.mjs --ro-bind / / --dev /dev --proc /proc --tmpfs /tmp \
    --bind <root> <root> --chdir <root> -- sh -c 'echo z > lib/full'
sh: 1: cannot create lib/full: Read-only file system
rc=2, файла нет

$ ... -- sh -c 'echo y > allowed/ok'
rc=0, allowed/ok = "y"

$ ... -- sh -c 'exit 7'
rc=7 (код команды проброшен)
```

`--probe` на этой машине (WSL2, uid 1000, unshare работает) → 0; при `PATH` без `unshare` → 125.

## Как разбираются аргументы

- `--ro-bind SRC DST` → bind + `remount,ro,bind`;
- `--bind SRC DST` → bind + `remount,rw,bind`;
- `--dev <dst>`, `--proc <dst>` → `mount --rbind /dev|<...>`; если недоступно — предупреждение в stderr,
  не отказ (как bwrap для dev/proc);
- `--tmpfs <dst>` → `mount -t tmpfs`; ошибка — 125;
- `--unshare-pid` → `unshare --pid --fork`; `--die-with-parent` → `--kill-child`;
- `--chdir DIR` / `--chdir=DIR` → `cd` перед exec;
- `--` → конец профиля, дальше argv команды без изменений;
- неизвестный флаг → `unknown-bwrap-flag` (exit 2), без догадок;
- `--ro-bind / /` — особый случай: bind `/` на себя ядро в userns отклоняет, поэтому шим делает
  `mount -o remount,ro,bind /` (проверено).

## Как подключить

В конфиг провайдера `@deepseek-ai/dsh-sandbox-local` (вне репозитория, отдельным шагом с заказчиком):

```json
{
  "@deepseek-ai/dsh-sandbox-local": {
    "runnerCommand": ["/usr/bin/node", "/abs/path/dsh-project-graph/tools/bwrap-shim.mjs"],
    "runnerFailureSignatures": ["bwrap-shim: отказ ("]
  }
}
```

DSH сам добавляет bwrap-профиль и `-- <argv>`: получается ровно тот argv, который разбирает `planShim`.
`runnerFailureSignatures` ловит отказ шима («bwrap-shim: отказ (125)…», «…(unknown-bwrap-flag)…»).
`runnerCommand` в DSH означает полную гарантию без встроенной пробы; `--probe` — ручная проверка
доступности для сценариев, где проба всё же нужна.

Проверка вручную:

```text
node tools/bwrap-shim.mjs --probe                    # 0/125
node tools/bwrap-shim.mjs --ro-bind / / --bind <root> <root> --chdir <root> -- sh -c 'echo x > lib/x'
# Read-only file system
node tools/bwrap-shim.mjs ... -- sh -c 'echo x > docs/.tmp/x'   # успех
```

## Ограничения

1. Linux/WSL2, unprivileged user namespaces; в контейнерах userns часто выключен. macOS/Windows — нет.
2. Профиль DSH с `--tmpfs /tmp` монтирует tmpfs поверх `/tmp`: если воркспейс сам лежит **под /tmp**,
   он будет скрыт (это ограничение и bwrap-профиля). DSH-воркспейс вне `/tmp`; демонстрация выше — на
   `/var/tmp`.
3. Цена: один `unshare` + bind/remount на каждый элемент профиля и до 7 продуктовых подкаталогов;
   на коротких командах накладные заметны.
4. Вне гарантии: файловые инструменты харнесса (собственный fs-fence DSH) и сессии
   `danger-full-access` — раннер исполняет только то, что реально запущено через `shell`; физический
   запрет действует для процесса внутри namespace.
5. `--dev`/`--proc` при недоступности только предупреждают; сеть, cgroup, pivot_root и прочий bwrap
   не эмулируются — только профиль DSH.
6. Шим не является частью DSH: пока `runnerCommand` не включён, это не гарантия, а подготовленный
   раннер.
