---
name: agile-solve
description: >-
  Run a br leaf campaign via agile_run action=start, or a two-cycle
  plan/work review flow for one br issue via the agile-focus taskflow.
when_to_use: >-
  Several br code leaves with a shared test gate, isolated worktrees,
  independent reviews, automatic merges and br close. For one issue that
  needs plan-review and work-review without campaign infrastructure, use
  agile-focus instead.
when_not_to_use: >-
  A single gate-driven ceremony (ledger-solve), a trivial point fix, or a
  campaign requiring dynamic slot planning or per-task engine choice.
---

# agile-solve — кампании на Taskflow

## Жёсткие правила (прочитай до запуска)

1. **Запускай `agile_run` только из текущей live-сессии Pi**, в которой ведётся
   работа. Не запускай кампанию из внешнего `pi -p`, фонового CLI, другой
   сессии или через `taskflow run` по имени. Внешний headless-лаунчер теряет
   TUI и может сштамповать мёртвый `PI_SUBAGENT_ORCHESTRATOR_TARGET` в детей;
   обходной путь с `PI_AGILE_ORCHESTRATOR_TARGET` — исключение, а не норма.
   Если запуск уже ушёл во внешнюю сессию: `agile_taskflow stop` → убрать
   worktree (СНАЧАЛА отвязать junction/symlink директории зависимостей,
   в Node-репозитории это `node_modules`) → удалить ветку `tf-campaign/*` →
   перезапустить из текущей сессии. Прецедент 2026-12-05: `mxbejlcv-f7e3e1`.
2. **Модели — только точные id из живого реестра** `subagent({ action: "models" })`.
   Для всех агентов по умолчанию используй `openai-codex/gpt-6-luna`;
   `openai-codex/gpt-6.2-terra` — только для явно запрошенного индивидуального запуска.
   Work и review могут использовать одну модель: независимость reviewer обеспечивается
   свежей сессией, а не отличием model id. Не подставляй «похожий» id: выдуманный id
   убивает агента на старте.
3. **Перед запуском:** база чистая; тела листьев проверены парсером
   `codeFields` из установленного pi-agile, без дублей `Files:`/`Acceptance:`;
   старые worktree/ветки убраны, а перед удалением worktree отвязана junction
   или symlink директории зависимостей (иначе рекурсивное удаление повредит
   базу); зависимости восстановлены менеджером репозитория (`npm install`,
   `pnpm install`, `uv sync` и т.п.); `maxParallel: 1`, если у листа нет `Files:`
   или Scope листа касается общих артефактов — `vendor/`, установленных зависимостей, lock-файлов
   (`package-lock.json`, `pnpm-lock.yaml`, `Cargo.lock`, `uv.lock`), внешнего
   чекаута или путей вне worktree.
4. **Во время кампании:** не вызывай `agile_taskflow action="wait"`; polling
   через `agile_status`, ответы на `contact_supervisor` — из запускающей
   сессии. `br create/update` в planner'е автоматически добавляет
   `.beads/issues.jsonl` в индекс — сразу
   `git restore --staged --worktree -- .beads/issues.jsonl`. Если planner
   повторяет один tool call 3+ раза подряд или сжигает миллионы токенов без
   прогресса — это model loop, а не работа: останови и чини prompt/модель.
5. **После:** честность выводов — `merged` листа не равно закрытому эпику;
   закрой эпик в br и зафиксируй br-экспорт по правилам репозитория.
   `release.ps1 -Sync` — только при работе над самим pi-agile: это синхронизация
   live install и живого skill, а не универсальный шаг кампании.

## Двухцикловый focus-запуск одной задачи

Для одной br-задачи, когда не нужны worktree, sprint-очередь, merge-gate и
автоматическое закрытие issue, используй `agile-focus` вместо `agile_run`.
Флоу сохраняет все шесть фаз (`plan-author`, `plan-review`, `work-author`,
`work-gates`, `work-review`, `final`) и работает по OpenSpec-циклу: planner
создаёт change и отпечаток, review замораживает содержимое, worker реализует
только замороженный spec, worker-review проверяет, что spec не изменился.
Это два последовательных цикла: `plan-author → plan-review` и
`work-author → work-review`. У author-фаз включён `session.key`; при
`onBlock: "retry"` taskflow переоткрывает ту же сохранённую сессию, поэтому
фикс продолжает прежний reasoning. У review-фаз `session` нет — каждый
проверяющий запуск свежий. Основной канал блокеров — `ctx_write` / `ctx_read`
per-run blackboard: reviewer первым делом пишет ключ `plan-blockers` или
`work-blockers`, author при повторном входе первым делом его читает. Файл-зеркало
`{args.blockerDir}/plan.json` или `{args.blockerDir}/work.json` пишется тем же
reviewer через `write` и читается как fallback; он нужен для postmortem и на
случай недоступности `ctx_*`. Адрес файла — `{args.blockerDir}/plan.json` или
`{args.blockerDir}/work.json`, где `blockerDir` — абсолютный каталог конкретной
задачи внутри её репозитория, например
`D:/Documents/Repositories/NewLampac/ReLampa/.pi/agile-focus-blockers/relampa-ixyk/`.
Каталог `.pi/` игнорируется git, поэтому campaign diff остаётся чистым.
Перед каждым новым запуском удаляй только каталог этой задачи **до** вызова
`taskflow`: `onBlock: retry` внутри уже идущего рана должен сохранять свежие
записки, поэтому очистку нельзя делать фазой флоу.
Ран `mxeh0fbt-018d4d` сломался потому, что `ctx_*` не были в whitelist: теперь
они явно перечислены в `tools` фаз, а `phase.tools` имеет приоритет над
frontmatter агента.

Решение владельца: меняется сам `agile-focus`, отдельный флоу не создаётся.
`plan-author` работает через OpenSpec: `openspec list --json`, при необходимости
`openspec init --tools pi --no-copilot-cloud --no-animation --force`, затем
`openspec new change <slug> --schema spec-driven --json` и артефакты
`proposal.md`, `specs/<capability>/spec.md`, `design.md`, `tasks.md` по шаблонам
`openspec instructions <artifact> --change <slug> --json` (id артефакта — `specs`).
`<slug>` берётся из `{args.openspecSlug}`, если аргумент непуст; иначе из
`{args.issue}` в нижний регистр, каждый участок вне `[a-z0-9]` заменяется на `-`,
крайние `-` отрезаются. Существующий change для этой же issue продолжается, а не
создаётся второй. `agile-focus-openspec-cycle` — только пример уже замороженного
change, не значение по умолчанию.
Он прогоняет `openspec validate --all --strict --no-interactive --json` и печатает
`FROZEN SPEC: slug=<slug> sha256=<hex> files=<sorted relative paths>`; продуктивный
код planner не пишет. Отпечаток считает helper `{args.freezeScript}` — абсолютный
путь к `docs/plans/taskflow-pilot/openspec-freeze.mjs`; аргумент обязателен и не
имеет machine-specific default. Он же проверяет SHA до и после работы. Второй
обязательный аргумент без default — `{args.flowSource}`: исходный путь флоу для
save/verify. Специфические для issue пути, запреты и правила сохранения чужих
артефактов приходят только через `{args.planSeed}`; в общем флоу их нет.

`plan-review` независимо прогоняет strict validation и status, проверяет покрытие
требований/сценариев и решений владельца и только на PASS пишет заморозку
`openspec-freeze` / `freeze.json` (`valid`, `slug`, `sha256`, `files`, `repo`,
`recordedBy`). Человеческой фазы одобрения нет, и её отсутствие не бывает
блокером: freeze агента авторитетен. Человеческое одобрение не добавляется.
`work-author` читает freeze, сверяет его с
результатом planner-review, выполняет `openspec instructions apply`, не пишет под
`openspec/changes/<slug>/` и не отмечает чекбоксы в `tasks.md` — замороженный SHA
обязан остаться побайтово равным. `work-review` сравнивает SHA до и после и
использует записанный `freeze.files` как baseline: совпадение SHA и набора файлов —
PASS, даже если `git diff` / `git status` против HEAD показывают правки planner'а
до заморозки; git-derived `drift` на продолжении информативен. Блокер — только
изменение SHA, изменение набора файлов или новый путь вне `freeze.files`. Review
заново гонит полный гейт и strict validation, сопоставляет каждый task с
доказательствами и сравнивает сохранённый флоу с исходником.

В search-фазах флоу явно разрешены `ctx_grep`, `ctx_search`, `ffgrep`, `fffind`;
`grep` / `find` / `ls` из shell-команд не используются.

Источник флоу — `docs/plans/taskflow-pilot/agile-focus.json`; на machine он
сохранён как `/tf:agile-focus`. Если JSON меняли, заново сохрани флоу из файла:

```text
taskflow({ action: "save", name: "agile-focus",
  defineFile: "{args.flowSource}",
  scope: "user" })
```

Внутри самого флоу вызовы save/verify делает фаза `work-author`: `taskflow`
добавлен в её `tools`. После правки исходного флоу и skill она вызывает
`taskflow({ action: "save", name: "agile-focus", defineFile: "{args.flowSource}", scope: "user" })`
и `taskflow({ action: "verify", name: "agile-focus" })`; verify должен вернуть
0 issues. `work-review` сравнивает сохранённый JSON с исходником и запускает
локальный `verifyTaskflow` через bash — сам `taskflow` ему не нужен.

Запуск из текущей live-сессии:

```text
taskflow({
  action: "run", name: "agile-focus",
  args: {
    issue: "<br-issue-id>",
    issueCwd: "<абсолютный repo где читается br>",
    blockerDir: "<абсолютный repo с кодом>/.pi/agile-focus-blockers/<br-issue-id>",
    gateCommand: "<полный гейт с абсолютными путями>",
    freezeScript: "<абсолютный путь>/docs/plans/taskflow-pilot/openspec-freeze.mjs",
    flowSource: "<абсолютный путь>/docs/plans/taskflow-pilot/agile-focus.json",
    openspecSlug: "<необязательно; пусто — вывести из issue>",
    planSeed: "<обязательные правки после прошлого review + owner-run pending>
  }
})
```

Перед новым запуском очисти записки только этой задачи:

```text
node docs/plans/taskflow-pilot/reset-blockers.mjs "<blockerDir>"
```

`scope` из `agile-focus` удалён: файлы выводятся из issue, call graph и требований полного
гейта. Planner обязан перечислить их в плане и обосновать расширение; reviewer не блокирует
только за «файл вне аргумента scope», но блокирует необоснованные правки.

`planSeed` обязателен при повторном запуске после BLOCK: он убирает drift,
потому что reviewer следующих проходов проверяет только прошлые блокеры.
Пункты, которые не могут выполняться внутри флоу (живой `agile_run`,
полный `npm test`/`test:serial`, push), помечай как `owner-run/pending` с точной
командой и владельцем; они не являются блокерами work-цикла.

Не опирайся на `cwd` рана: detached-ран может остаться привязанным к pi-agile.
`issueCwd` — абсолютный путь, где `br show` находит issue (например, для
`relampa-*` это ReLampa); `blockerDir` и `gateCommand` тоже передаются абсолютными
путями. Перед work-review флоу выполняет детерминированный
`git -C {args.issueCwd} diff --check`, а reviewer смотрит diff через
`git -C {args.issueCwd} diff`. Пределы: `retry.max: 3` на
каждый цикл, `budget.maxUSD: 5`, явные `timeout` на фазы. Флоу **не делает**
commit, push и br close: после `VERDICT: PASS` оркестратор сам смотрит diff,
прогоняет гейт при необходимости, делает точечный коммит и закрывает issue.
Внутри флоу можно править installed hot paths, но для pi-agile после интеграции
всё равно нужен `release.ps1 -Sync`. Unit-тест проверяет только контракт
исходного skill; равенство установленной копии доказывает owner-run
`release.ps1 -Sync -SkipTests` (layer 4) после коммита, а не тест внутри флоу.

## Prelaunch plan review (обязательный prolog)

Перед `agile_run` каждый открытый лист проходит отдельную дорабочую ветку.
Она последовательная и заканчивается **до** сборки campaign def — иначе
`args.filesHint` замораживается старым и `preflight.mjs` падает с drift.

1. Для листа вызови planner-агента (свежий, `workModels[leafIndex % len]`,
   по умолчанию `openai-codex/gpt-6-luna`; инструменты read/grep/find/ls/bash,
   **без br/commit/push**). Он читает br-тело листа и repo, пишет `plan.json`
   с полями `analysis`, `criteria[{criterion,check}]`, `filesHint`, `tests`,
   `risks`, `amendment{filesHint,acceptance}`. Планирование **имеет право**
   расширить `Files:` и уточнить acceptance, но каждое новое поле должно быть
   обосновано `file:line` call site.
2. Прогони детерминированный ворота ДО ревью и СОХРАНИ его stdout — это и есть
   канонический план, который позже получит `plan-apply.mjs`:
   `node -e 'const fs=require("node:fs"),cp=require("node:child_process");const r=cp.spawnSync(process.execPath,["docs/plans/taskflow-pilot/campaign/plan-spec.mjs","<repo>","<draft.json>","<original.txt>"],{encoding:"utf8"});if(r.status!==0){process.stderr.write(r.stderr||"");process.exit(r.status||1)}const tmp="<plan.json>.tmp";fs.writeFileSync(tmp,r.stdout);fs.renameSync(tmp,"<plan.json>")'`.
   Это сохраняет stdout во временный файл и заменяет план только после успешной валидации;
   при отказе старый `plan.json` не портится.
   Он отклоняет conflict с guardrail, installed hot-path (`merge.mjs`,
   `flow.json`, `extensions/pi-agile/*`), traversal/absolute paths, дубли полей,
   пустые критерии и несуществующие parent directory.
3. Свежий reviewer (`reviewModels[0]`, не planner) проверяет только то, что
   машина не может: измеримость критериев, полноту call sites, реальность
   targeted tests. Цикл 1 — полный; циклы 2–3 — только прошлые блокеры.
   Новый блокер принимается только с `file:line`. После 3 циклов без сходимости
   лист **не идёт в работу**: `needsAttention`, заводится br-правка, перезапуск.
4. Одобренный план примени: `node .../plan-apply.mjs <repo> <leafId> <plan.json>`,
   где `<plan.json>` — файл из шага 2 с его `sha256`, а не черновик planner'а.
   Скрипт меняет только поля Files-/Файлы- и acceptance через общий br-boundary,
   сохраняя остальное тело и EOL; при `no-op` br не трогается, при расхождении
   `sha256` или невалидном итоговом теле отказывается. Затем
   `br sync --flush-only`, точечный commit и
   только после этого `agile_run`.
5. Замер первой волны: для каждого листа запиши `$ planner`, `$ review`, число
   циклов плана и число дефектов, пойманных до работы, во временный файл вне репо
   и перенеси итог в комментарий эпика. Это решение, включать ли prolog
   permanently, принимается по цифрам, не по интуиции.

## BR-зависимости между листьями: порядок S1..Sn (до agile_run start)

Кампания стартует листья в порядке br-зависимостей: `orderLeaves`
(`extensions/pi-agile/campaign.ts`) обходит `dependencies` типа `blocks` —
дефолтный тип `br dep add`. Без зависимостей порядок старта = порядок обхода
снимка листьев, а не объявленные стадии. Прецедент: кампания ReLampa-7oo8
(2026-12-08) — без зависимостей старт пошёл `.3 -> .2 -> .1`, хотя ID означали
S3 tests, S2 implementation, S1 schema.

1. Когда один лист создаёт схему или контракт, следующий его использует, а
   третий тестирует — между такими листьями обязательны явные
   br-зависимости типа `blocks`.
2. Перед `agile_run action="start"` проверь: порядок leafIds, выведенный из
   br-зависимостей (`br show` / `br dep list` каждого листа), совпадает с
   объявленными стадиями S1..Sn. Если у листьев такой цепи зависимостей нет,
   план отклоняется: останови запуск и назови диагностику
   `missing-br-dependencies`, перечислив листья без зависимостей.

Пример для трёх листьев S1 (schema), S2 (implementation), S3 (tests):

```text
br dep add <epic>.2 <epic>.1   # S2 depends on S1
br dep add <epic>.3 <epic>.2   # S3 depends on S2
br show <epic>.1              # S1: зависимостей нет
br show <epic>.2              # S2: Dependencies -> <epic>.1 (blocks)
br show <epic>.3              # S3: Dependencies -> <epic>.2 (blocks)
```

Из этих зависимостей порядок запуска: `<epic>.1 -> <epic>.2 -> <epic>.3` —
совпадает со стадиями S1 -> S2 -> S3. Только так запускай кампанию.

## Порядок работы

1. Проверь, что репозиторий чист, общий гейт зелёный, а открытые прямые листья
   эпика содержат `Acceptance:`. `Files:` (или `Файлы:`) — опциональный seed для планировщика,
   не жёсткая изоляция: при его отсутствии planner выводит файлы из issue и call graph.
   Для отбора
   бери явный id эпика; запуск не принимает CSV задач или ready-источник.
   Когда `Files:` указано, поле file-scope содержит только литеральные пути, brace-группы вида
   `dir/{a,b}.ts` или markdown-список — без пояснений в скобках и прочего
   прозового текста внутри токенов; пояснения пиши в тело `description`.
   Ошибочный токен отклоняет `agile_run` со своей ошибкой — она остаётся
   авторитетной диагностикой (прецедент relampa-nwif: пояснение в скобках
   стоило итерации оркестратору).
2. Из **текущей live-сессии Pi** с загруженным `pi-agile` запусти (не из внешнего `pi -p` / CLI):

   ```text
   agile_run({ action: "start", epic: "<epic-id>", testCommand: "<гейт репозитория>", maxParallel: 3 })
   ```

   `<гейт репозитория>` — это команда, которая реально проверяет этот
   репозиторий (`npm test`, `pytest`, `go test ./...` и т.п.), а не фиксированный
   `npm test`. При необходимости передай `cwd`
   другого репозитория, `workModels` и
   `reviewModels` (для запуска берётся первая review-модель). `maxParallel`:
   1–4, по умолчанию 3; если у какого-либо листа нет `Files:`, используй 1. По умолчанию
   `agile_run` ЗАПУСКАЕТ кампанию (detached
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
   worker продолжит тот же ход. Один и тот же tool call, повторенный planner'ом
   несколько раз подряд, — признак зацикливания, а не ожидания владельца;
   проверь `liveText`/usage до того, как считать фазу живой.
4. Проверь `.pi/taskflows/results/campaign-<name>.json`: нужен `status: "merged"`,
   у каждого листа `merged: true`, `brClosed: true`, пустой `blockers` и нет
   `needsAttention`. `completed` в `.pi/taskflows/runs/<name>/` показывает
   состояние Taskflow, но не подтверждает успех кампании. Подробности каждого
   листа — `.pi/taskflows/results/<taskId>.json`.
5. Когда все листы эпика закрыты, закрой сам эпик в br и зафиксируй br-экспорт
   по правилам репозитория. Если это репозиторий pi-agile, дополнительно
   `release.ps1 -Sync` и убедись, что layer 4 зелёный (живой skill и live
   install совпадают с исходником).

Кампания берёт снимок листьев при запуске. Dynamic slots и `planEpic` сохранены
как отдельные script-фазы, но в этом пути не доступны. Нет автоматического
повтора: при красном гейте или `needsAttention` прочитай артефакт листа, исправь
причину и снова запусти эпик; закрытые листья в новый запуск не попадут.

См. [контракт кампании](../../docs/plans/taskflow-pilot/campaign/README.md).
