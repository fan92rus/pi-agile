# Campaign layer over tf-leaf-mvp

The trusted planner has Bash/bd access; plan-apply is removed. It appends newly created ids to the campaign queue. Its session is kept and reused, and `roundDigest` tells later rounds what was achieved. The planner escalates important decisions and unclear task wording to the launching session via `contact_supervisor` (`need_decision`).

**Это активный путь кампаний:** он вызывается через skill
[`agile-solve`](../../../../skills/agile-solve/SKILL.md), который генерирует flow,
запускает его через `taskflow` и читает статус из артефактов. Старый `agile_run`
(`workflows/agile-loop.js`) в этом пути **не используется**.

Campaign layer не вводит новый движок. Он только:

1. берёт ready-листы из bd;
2. для каждого листа генерирует `tf-leaf-mvp-<taskId>` через `make-task-flow.mjs`;
3. строит Taskflow DAG, где каждый лист — обычная `flow`-фаза;
4. после всех листов запускает детерминированный `campaign-report`.

## Генерация

При установке/обновлении плагина pi-agile эти исходники (`campaign/`, `mvp/`)
копируются в `<repo>/.pi/taskflows/tf/`. Активный `agile-solve` запускает генератор
именно оттуда; путь `docs/plans/taskflow-pilot/...` остаётся источником для разработки
самого плагина.

```bash
node docs/plans/taskflow-pilot/campaign/make-campaign-flow.mjs \
  --repo D:/Documents/Repositories/pi-agile \
  --bdBin C:/tools/bd.exe \
  --worktreeRoot D:/tmp/tf-campaign-worktrees \
  --testCommand 'npm test' \
  --maxCycles 3 \
  --concurrency 3 \
  --reviewerModel opencode-go/hy4-flash-free
```

`--reviewerModel` по умолчанию `opencode-go/hy4-flash-free`: ревьюеры — самая дорогая часть leaf flow, а дешёвая модель на этой пачке задач дала сопоставимый вердикт. Worker остаётся на `openai-codex/gpt-6-luna`.

Поддерживаются оба маркера кодового листа в описании bd-задачи: `Files:` **или** `Файлы:`, плюс обязательный `Acceptance:`. Без них задача не попадает в кампанию — это отсекает операционные задачи вроде ff-merge/лендинга.

Источник задач (взаимоисключающие варианты):

```bash
--epic pi-agile-xxx        # открытые листья эпика через bd children
--tasks pi-agile-aaa,pi-agile-bbb  # явный набор
# без флагов — готовые листы из bd ready --json
```

Сгенерированный campaign JSON копируется также в `.pi/taskflows/` host project root; leaf flow (`tf-leaf-mvp-<taskId>.json`) остаётся в репозитории.

## Запуск

Сгенерированный flow:

```text
.pi/taskflows/tf-campaign-mvp.json
```

Синхронный режим выведен из эксплуатации: только detached-запуск передаёт
`contact_supervisor`. Текущий путь, который всё ещё документирует установленный
skill `agile-solve`, — прямой вызов taskflow из host project root (долгий
прогон — с явным таймаутом):

```text
taskflow({ action: 'run', name: '<name>', cwd: '<host project root>', detach: true })
```

Reference-путь миграции на публичный host API: генератор может дополнительно
выдать план запуска, не запуская Taskflow/Pi сам:

```bash
node docs/plans/taskflow-pilot/campaign/make-campaign-flow.mjs \
  --repo D:/Documents/Repositories/pi-agile \
  --tasks pi-agile-aaa,pi-agile-bbb \
  --launchPlan D:/tmp/tf-campaign-launch.json \
  --launchOwnership detached
```

План содержит ровно аргументы инструмента `agile_taskflow`:

```json
{
  "flow": "tf-campaign-mvp",
  "args": { "taskIds": "pi-agile-aaa,pi-agile-bbb" },
  "ownership": "detached"
}
```

Хост передаёт этот JSON в `agile_taskflow` (имя saved flow берётся из поля
`flow`). Это **reference-путь, уже покрытый тестом, но ещё не единственный
документированный**: skill `agile-solve` пока вызывает taskflow напрямую.
Существующие `spawnSync`-вызовы генератора для bd и генерации leaf flow
сохранены; новый handoff не порождает процессов.

Отдельного `action=status` у taskflow нет: состояние прогона лежит в
`<host root>/.pi/taskflows/runs/<name>/*.json`, результаты листов — в
`<repo>/.pi/taskflows/results/<taskId>.json`, итог — в
`<repo>/.pi/taskflows/results/campaign-<name>.json`.

## Публичный host API и adapter

`pi-taskflow/host` экспортирует `createTaskflowHost(pi, { cwd?, ownership? })`.
Это низкоуровневый facade: `start(runnerScript, contextFile, env)`,
`attach(runId, ui, { emitResult? })`, `status/wait/stop/subscribe/list` и wait-брокер
(`emitWaitEvent`, `registerWaitListener`, `waitForEvent`, `bindIntercomWaitEvents`).
detached-ветка `taskflow` движка вынесена сюда: один spawn-путь, `session`
убивает своих детей на `session_shutdown`, `detached` переживает сессию,
первый `attach` один раз публикует `taskflow-run-result`, supervisor bridge —
tолько для detached. Синхронный `action=run` отклоняется.

`extensions/pi-agile/taskflow-launch.ts` даёт тонкий adapter
`taskflowLaunchTool(pi, { cwd, ui }, hostFactory = createTaskflowHost)`,
зарегистрированный как `agile_taskflow`. Его вход — `flow` (имя saved flow),
`args`, `ownership`, `action` (`start` по умолчанию, `attach/status/wait/stop`),
`runId`, `timeoutMs`; ошибки возвращаются как `{ ok: false, error: { message } }`.
Adapter не импортирует `child_process`, не трогает bd и не рисует свой widget.

Важная граница: вход adapter `{ flow, args, ownership }` НЕ совпадает с сигнатурой
установленного `createTaskflowHost.start(runnerScript, contextFile, env)`.
PI RPC-тесты подменяют `pi-taskflow/host` через loader hook: они доказывают
проводку плагина, канонический widget, один result, stop и supervisor reply,
но не прямую совместимость adapter с установленным низкоуровневым host. Подробные
доказательства и текущие числа — в [RESULTS.md](../mvp/RESULTS.md#public-taskflow-host-api-readiness-snapshot-pi-agile-190).

## Планировщик эпика

Чтобы разбить эпик на готовые листы **в начале кампании**, используйте dynamic-режим с `--planEpic true`:

```bash
node docs/plans/taskflow-pilot/campaign/make-campaign-flow.mjs \
  --repo D:/Documents/Repositories/pi-agile \
  --epic pi-agile-xxx \
  --mode dynamic --slots 3 --concurrency 1 \
  --planEpic true --maxEpicTasks 8
```

Порядок фаз:

```text
queue-init → epic-context → epic-plan → epic-plan-apply → epic-plan-commit → prepare-slot-N → leaf-slot-N → campaign-report
```

`epic-context` — детерминированный script: он читает `bd show`, `bd children`, `bd ready` и список файлов репозитория. `epic-plan` — доверенный агент с bash/bd и persistent session; он создаёт недостающие задачи под эпиком с `Files:`/`Acceptance:`, связывает зависимости, при неоднозначности спрашивает лида через `contact_supervisor` и возвращает JSON `ready | needsLeadDecision`. Новые id проходят через детерминированный `epic-plan-apply.mjs`: он проверяет, что задача открыта, является ребёнком эпика, содержит обязательные маркеры, добавляет `tf-queued` и без дублей добавляет в campaign queue. `epic-plan-commit.mjs` экспортирует bd и коммитит `.beads/issues.jsonl`, чтобы base repo был чистым перед preflight листьев. Лимит по умолчанию — 8 задач за прогон (`--maxEpicTasks`).

Планировщик запускается всегда, даже если эпик уже размечен: если делать нечего, он возвращает `ready` с пустым `createdIds`. Повторный запуск не плодит дубликаты — поиск по существующим детям идёт до создания. Без `--planEpic` генератор по-прежнему требует хотя бы один готовый лист.

## Динамическая очередь и решения лида

Чтобы подбирать задачи, созданные во время прогона, укажи `--mode dynamic --slots N`.
Верхний DAG остаётся статическим, но leaf flow больше не генерируется заранее:
`prepare-slot` выбирает задачу из bd и emit-ит task-specific def, а `leaf-slot`
выполняет его через `flow{def}` с `defTrusted: true`. Это требует taskflow с
поддержкой trusted dynamic defs. Planner-ом созданные задачи могут занять свободные
слоты. Метка `tf-queued` указывает на задачу, доступную очереди; `tf-needs-lead`
паркует задачу до решения ведущего. Кандидат должен содержать маркеры
`Files:`/`Файлы:` и `Acceptance:`.

Запросы решения хранятся в `.pi/taskflows/lead-decisions/<taskId>.json` с полями
`taskId`, `splitFrom`, `question`, `createdAt`. Чтобы одобрить/направить задачу,
лид записывает ответ в этот файл, например:

```json
{"taskId":"bd-123","instructions":"Продолжить с предложенным разделением"}
```

Допустимо поле `decision` вместо `instructions`. При подготовке следующего slot
драйвер применяет ответ к bd-задаче, переключает метку с `tf-needs-lead` на
`tf-queued`, включает её в очередь и переименовывает файл в `.applied`. Не снимай
метку вручную; именно файл ответа выпускает задачу из парковки.

## Почему parallelism безопасен

Leaf-и работают в отдельных worktree и могут правитьпересекающиеся файлы: совместимые изменения смержатся обычным `git merge`, а только текстовые additive-конфликты разрешаются union-резолвером (обе стороны сохраняются, артефакт `.taskflow-mvp/merge-resolution.json`). Не-additive конфликт НЕ резолвится автоматически. Фазы, которые трогают общую базовую ветку (`preflight`, `merge-gate`, `merge`, `bd-owner`, `bd-export`, `cleanup`), сериализуются через общий lock (`--mergeLock`). Операции с campaign queue и экспортом/применением bd, которые выполняют `prepare-slot`, `epic-plan-apply` и `epic-plan-commit`, дополнительно сериализованы файловым queue lock: это предотвращает одновременное read-modify-write очереди между процессами. Lock ограничен этими критическими секциями; он сам по себе не доказывает, что произвольные или внешние записи в bd сериализованы. Неразрешённый конфликт не игнорируется: `merge.mjs` записывает `.taskflow-mvp/merge-conflict.json`, откатывает merge и сообщает о `needs attention`.

## Ограничения v1

- нет динамического curator'а и выбора engine на tasks;
- нет автоматического повтора campaign при `needsAttention`;
- нет wave-планирования по `filesHint`;
- campaign-report читает уже созданные leaf `result.json` и падает, если какой-то лист не завершился merge+bd close.
