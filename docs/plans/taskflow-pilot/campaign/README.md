# Кампании pi-agile на Taskflow

Запускайте кампанию через `agile_run` с `action: "start"` из Pi с загруженным
плагином pi-agile:

```text
agile_run({ action: "start", epic: "pi-agile-xxx", testCommand: "npm test", maxParallel: 3 })
```

`cwd` по умолчанию — каталог сессии. `maxParallel` принимает 1–4 (по умолчанию 3),
`workModels` задаёт ротацию моделей воркеров, из `reviewModels` для запуска
берётся первая модель. По умолчанию `agile_run` ЗАПУСКАЕТ кампанию (action:
"start"); `action: "plan"` — явный read-only снимок без запуска. Тексты листьев
(rationale, Acceptance:, Метод измерения:) передаются полностью, без срезов —
прецедент pi-agile-ocd.

1. `buildCampaignDef` выбирает открытые прямые листья эпика по непустому полю
   `Acceptance:`; `Files:` или `Файлы:` необязателен и служит подсказкой планировщику.
   Зависимости `blocks` между выбранными листьями учитываются, DAG строится в памяти.
2. `agile_run` передаёт `host.launch({ define: def, ownership: "detached", attachUi })`
   в публичный `pi-taskflow/host`. Листья и их циклы исправления — вложенные
   доверенные `flow.def`, а не ссылки на saved-flow файлы. Ни генераторы, ни
   копирование campaign/leaf JSON в каталог discovery для запуска не нужны.
3. Taskflow исполняет leaf-скрипты как script-фазы и завершает DAG фазой
   `campaign-report`. JSON-шаблоны в `mvp/` остаются входом сборщика; это не
   сохранённые определения отдельных запусков.

Детали приёмки материализует `prepare-packet` в runtime, до preflight. Листья
работают в отдельных worktree; фазы, которые меняют базовую ветку, используют
общий merge lock. При неразрешимом конфликте merge записывает диагностику,
откатывается и требует внимания.

## Статус и результат

`agile_run` возвращает `runId`, начальное состояние, выбранные `leafIds` и
`notes`. Для прогресса используйте `agile_status({ runId })`; `agile_taskflow`
принимает `attach`, `status`, `wait` и `stop` по `runId`. Для другого репозитория
укажите `cwd`, если текущая сессия не помнит исходный запуск. Запуск отдельного
saved flow через `agile_taskflow` не является путём запуска кампании.

| Артефакт | Путь относительно репозитория |
|---|---|
| Состояние Taskflow | `.pi/taskflows/runs/<name>/*.json` |
| Результат листа | `.pi/taskflows/results/<taskId>.json` |
| Итог кампании | `.pi/taskflows/results/campaign-<name>.json` |

`completed` в состоянии движка не доказывает merge или закрытие br. Успех
подтверждает `campaign-report`: `status: "merged"`, у каждого листа
`merged: true`, `brClosed: true`, нет блокеров или `needsAttention`.
Доказательства реального RPC-запуска — в [RESULTS.md](../mvp/RESULTS.md#current-inline-campaign-launch).

## Сохранённые script-фазы очереди и планирования

Динамическая очередь и планирование эпика (`planEpic`) не экспонируются в
`agile_run action=start`: запущенный DAG работает со снимком выбранных листьев
и не добавляет в него follow-up задачи. Отдельные скрипты сохранены и проверяются
как script-фазы с fixture-конфигурацией. `prepare-slot.mjs` выбирает лист из
очереди, возвращает inline `def` в stdout, а в slot-артефакт пишет только
метаданные. Он использует общий JS-сборщик `mvp/scripts/inline-leaf.mjs` без
TypeScript loader или type stripping; `extensions/pi-agile/campaign.ts` вызывает
тот же сборщик из плагина. `dynamic-report.mjs` проверяет очередь
и результаты. `epic-context`, `epic-plan-apply` и `epic-plan-commit` проверяются
отдельно. Queue lock защищает их критические секции, но не произвольные записи
в ту же br-базу.

Установка managed assets остаётся неразрушающей: старые локальные копии
генераторов могут оставаться на диске после обновления. Они не используются
новым запуском; установщик не удаляет их автоматически.
