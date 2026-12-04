---
name: agile-solve
description: >-
  Run a campaign of bd code leaves on Taskflow via agile_run action=start.
  Use for multi-task campaigns in one repository, not a single ceremony.
when_to_use: >-
  Several bd code leaves with a shared test gate, isolated worktrees,
  independent reviews, automatic merges and bd close.
when_not_to_use: >-
  A single gate-driven ceremony (ledger-solve), a single point fix, or a
  campaign requiring dynamic slot planning or per-task engine choice.
---

# agile-solve — кампании на Taskflow

1. Проверь, что репозиторий чист, общий гейт зелёный, а открытые прямые листья
   эпика содержат непустые `Files:` (или `Файлы:`) и `Acceptance:`. Для отбора
   бери явный id эпика; запуск не принимает CSV задач или ready-источник.
   Поле file-scope содержит только литеральные пути, brace-группы вида
   `dir/{a,b}.ts` или markdown-список — без пояснений в скобках и прочего
   прозового текста внутри токенов; пояснения пиши в тело `description`.
   Ошибочный токен отклоняет `agile_run` со своей ошибкой — она остаётся
   авторитетной диагностикой (прецедент ReLampa-nwif: пояснение в скобках
   стоило итерации оркестратору).
2. Из Pi с загруженным `pi-agile` запусти:

   ```text
   agile_run({ action: "start", epic: "<epic-id>", testCommand: "npm test", maxParallel: 3 })
   ```

   При необходимости передай `cwd` другого репозитория, `workModels` и
   `reviewModels` (для запуска берётся первая review-модель). `maxParallel`:
   1–4, по умолчанию 3. По умолчанию `agile_run` ЗАПУСКАЕТ кампанию (detached
   Taskflow-ран, вернёт `runId`); `action: "plan"` — явный read-only снимок
   без запуска. Тексты листьев передаются полностью, без обрезок (pi-agile-ocd). `start` строит Taskflow DAG в памяти и передаёт доверенный
   inline def в `host.launch` с `ownership: "detached"`. Не запускай CLI
   генераторы, не ищи saved-flow JSON и не вызывай `taskflow run` по имени.
3. Сохрани `runId`, проверь `leafIds` и `notes`; используй
   `agile_status({ runId })` для прогресса и `agile_taskflow` с `runId` для
   `stop` (аварийно) или `attach`. НЕ ЗАПУСКАЙ `agile_taskflow action="wait"` для
   detached-кампаний: пока сессия висит в wait-вызове, `contact_supervisor` asks
   воркеров не доставляются (idle-wake отложен) и воркеров убивает idle-watchdog
   через 240s — прецедент tf-host-launch-mx3i5sg3-951e92. Правильный контракт:
   `start` → вернуть управление; терминальное событие кампании разбудит сессию
   само (sendUserMessage wakeup), а asks воркеров придут через intercom idle-wake.
   Если worker запрашивает `contact_supervisor`, ответь из запускающей сессии —
   worker продолжит тот же ход.
4. Проверь `.pi/taskflows/results/campaign-<name>.json`: нужен `status: "merged"`,
   у каждого листа `merged: true`, `bdClosed: true`, пустой `blockers` и нет
   `needsAttention`. `completed` в `.pi/taskflows/runs/<name>/` показывает
   состояние Taskflow, но не подтверждает успех кампании. Подробности каждого
   листа — `.pi/taskflows/results/<taskId>.json`.

Кампания берёт снимок листьев при запуске. Dynamic slots и `planEpic` сохранены
как отдельные script-фазы, но в этом пути не доступны. Нет автоматического
повтора: при красном гейте или `needsAttention` прочитай артефакт листа, исправь
причину и снова запусти эпик; закрытые листья в новый запуск не попадут.

См. [контракт кампании](../../docs/plans/taskflow-pilot/campaign/README.md).
