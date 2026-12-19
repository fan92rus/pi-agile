---
name: agile-solve
description: >-
  Run a br leaf campaign via agile_run action=start, or a two-cycle
  plan/work review flow for one br issue via the agile_focus tool (saved
  flow agile-focus) or its focus-only worktree wrapper.
when_to_use: >-
  Several br code leaves with a shared test gate, isolated worktrees,
  independent reviews, automatic merges and br close. For one issue that
  needs plan-review and work-review without campaign infrastructure, call
  the agile_focus tool (one call, the run is hosted in the target repo);
  for the same cycle inside an isolated worktree, use the focus-only wrapper.
when_not_to_use: >-
  A single gate-driven ceremony (ledger-solve), a trivial point fix, or a
  campaign requiring dynamic slot planning or per-task engine choice.
---

# agile-solve — кампании на Taskflow

## Жёсткие правила (прочитай до запуска)

1. **Запускай `agile_run` и `agile_focus` только из текущей live-сессии Pi**, в которой ведётся
   работа. Не запускай кампанию из внешнего `pi -p`, фонового CLI, другой
   сессии или через `taskflow run` по имени. Внешний headless-лаунчер теряет
   TUI и может сштамповать мёртвый `PI_SUBAGENT_ORCHESTRATOR_TARGET` в детей;
   обходной путь с `PI_AGILE_ORCHESTRATOR_TARGET` — исключение, а не норма.
   Если запуск уже ушёл во внешнюю сессию: `agile_taskflow stop` → убрать
   worktree (СНАЧАЛА отвязать junction/symlink директории зависимостей,
   в Node-репозитории это `node_modules`) → удалить ветку `tf-campaign/*` →
   перезапустить из текущей сессии. Прецедент 2026-12-05: `mxbejlcv-f7e3e1`.
2. **Модели — только точные id из живого реестра** `subagent({ action: "models" })`.
   Модели агентов запинены в flow-source; workModels/reviewModels должны совпадать с пинами (обычно `vllm-router/qwen4-35b-a3b[:xhigh]`), иначе запуск отклоняется;
   `openai-codex/gpt-6.2-terra` — только для явно запрошенного индивидуального запуска.
   Work и review могут использовать одну модель: независимость reviewer обеспечивается
   свежей сессией, а не отличием model id. Не подставляй «похожий» id: выдуманный id
   убивает агента на старте.
3. **Перед запуском:** база чистая; тела листьев проверены парсером
   `codeFields` из установленного pi-agile, без дублей `Acceptance:`;
   старые worktree/ветки убраны, а перед удалением worktree отвязана junction
   или symlink директории зависимостей (иначе рекурсивное удаление повредит
   базу); зависимости восстановлены менеджером репозитория (`npm install`,
   `pnpm install`, `uv sync` и т.п.).
4. **Во время кампании:** не вызывай `agile_taskflow action="wait"`; polling
   через `agile_status`, ответы на `contact_supervisor` — из запускающей
   сессии. `br create/update` в planner'е автоматически добавляет
   `.beads/issues.jsonl` в индекс — сразу
   `git restore --staged --worktree -- .beads/issues.jsonl`. Если planner
   повторяет один tool call 3+ раза подряд или сжигает миллионы токенов без
   прогресса — это model loop, а не работа: останови и чини prompt/модель.
5. **Новый tool расширения включается вручную.** Тул, добавленный новой версией
   pi-agile (например `agile_focus`, декабрь 2026), не появляется в следующей
   сессии сам: персистентное состояние тулов падает в глобальный allowlist
   `~/.pi/agent/tools-config.json`, где отсутствие имени = выключен. Симптом:
   расширение загружено, соседние тулы работают, нового нет в списке. Включение
   одним вызовом: `pi_extension_manager({ action: "enable", target: "tool",
   name: "<tool>" })` — мгновенно, без reload. После релиза с новым тулом
   `extensions/pi-agile/index.ts` проверь список тулов следующей сессии.
6. **После:** честность выводов — `merged` листа не равно закрытому эпику;
   закрой эпик в br и зафиксируй br-экспорт по правилам репозитория.
   `release.ps1 -Sync` — только при работе над самим pi-agile: это синхронизация
   live install и живого skill, а не универсальный шаг кампании.
7. **Эпики с пересекающимися features сериализуются.** Оркестратор запускает два эпика,
   листья которых меняют одну feature, строго последовательно — никогда параллельно: первый
   завершается (merge и landing), и только потом стартует следующий. Пересечение файлов само
   по себе сериализацию не требует: кампании над разными features могут идти параллельно,
   даже если их листья трогают одни и те же файлы — координацию обеспечивают epic locks и
   merge machinery.

## Двухцикловый focus-запуск одной задачи

Для одной задачи, когда не нужны worktree, sprint-очередь, merge-gate и
автоматическое закрытие issue, вызывай тул `agile_focus` вместо `agile_run`
(saved flow — `agile-focus`; имя флоу — внутренняя деталь запуска).
Вызывающая сторона (обёртка) сама читает br, если ей это нужно, и передаёт
тело задачи как `taskText`; единственный источник требований — этот текст.
Сам флоу к трекеру не обращается, а закрытие br-задачи остаётся за родителем
или оркестратором.

Точка входа для одной задачи — тул `agile_focus`: один вызов с `taskText` и
(опционально) `cwd` целевого репозитория, `gateCommand`, `planSeed`,
`openspecSlug`. Тул сам собирает аргументы флоу, хостит run в целевом репо
(фазы без своего cwd резолвятся в его checkout), кладёт blocker-зеркало
СНАРУЖИ checkout и отказывается, если в том же репо уже live focus/campaign
run (single-writer). Грязное дерево и неигнорируемые `.taskflow-mvp` / `.pi`
— предупреждения в result, не отказ.

Флоу сохраняет все семь фаз (`plan-author`, `plan-review`, `work-author`,
`work-gates`, `work-review`, `persist-verdict`, `final`) и работает по OpenSpec-циклу: planner
создаёт или продолжает change из `{args.taskText}`, review проверяет его
независимо и либо блокирует, либо записывает согласие, worker реализует задачи,
worker-review проверяет результат и гейты. Это два последовательных цикла:
`plan-author → plan-review` и `work-author → work-review`. У author-фаз
включён `session.key`; при `onBlock: "retry"` taskflow переоткрывает ту же
сохранённую сессию, поэтому фикс продолжает прежний reasoning. У review-фаз
`session` нет — каждый проверяющий запуск свежий. Основной канал блокеров —
`ctx_write` / `ctx_read` per-run blackboard: reviewer первым делом пишет ключ
`plan-blockers` или `work-blockers`, author при повторном входе первым делом его
читает. Файл-зеркало `{args.blockerDir}/plan.json` или
`{args.blockerDir}/work.json` пишется тем же reviewer через `write` и читается
как fallback; он нужен для postmortem и на случай недоступности `ctx_*`.
`blockerDir` — абсолютный каталог конкретной задачи внутри её репозитория.
Каталог `.pi/` игнорируется git, поэтому campaign diff остаётся чистым.
Перед каждым новым запуском очисти записки только этой задачи **до** вызова
`taskflow` (скриптом `reset-blockers.mjs`): `onBlock: retry` внутри уже идущего
рана должен сохранять свежие записки, поэтому очистку нельзя делать фазой
флоу. Ран `mxeh0fbt-018d4d` сломался потому, что `ctx_*` не были в whitelist:
теперь они явно перечислены в `tools` фаз, а `phase.tools` имеет приоритет над
frontmatter агента.

Решение владельца: базовый `agile-focus` остаётся шестифазным и без worktree; для изоляции есть аддитивная обёртка.
`plan-author` работает через OpenSpec: `openspec list --json`, при необходимости
`openspec init --tools pi --no-copilot-cloud --no-animation --force`, затем
`openspec new change <slug> --schema spec-driven --json` и артефакты
`proposal.md` и дельту `specs/<capability>/spec.md` по шаблонам (ТОЛЬКО их до кода; `design.md`/`tasks.md` не авторятся заранее — детали уточняются инкрементами)
`openspec instructions <artifact> --change <slug> --json` (id артефакта — `specs`).
`<slug>` берётся из `{args.openspecSlug}`, если аргумент непуст; иначе из
`{args.taskText}` в нижний регистр, каждый участок вне `[a-z0-9]` заменяется на
`-`, крайние `-` отрезаются. Существующий change для той же задачи продолжается,
а не создаётся второй. Продуктивный код planner не пишет; он прогоняет
`openspec validate --all --strict --no-interactive --json` и сообщает файлы и
проверки. Специфические для задачи пути, запреты и правила сохранения чужих
артефактов приходят только через `{args.planSeed}`; в общем флоу их нет.

`plan-review` независимо прогоняет strict validation и status, проверяет покрытие
всех требований/сценариев из `{args.taskText}` и решений владельца. На BLOCK он
пишет структурированные blockers в blackboard и в `{args.blockerDir}/plan.json`.
На PASS он добавляет согласие `plan-agreement` с полями `verdict`, пустым
`blockers`, `slug` и `specFiles` — отсортированным списком относительных путей
change без отпечатков; тот же объект пишется в `{args.blockerDir}/plan.json`.
Согласие planner/reviewer — единственная авторизация работы: человеческой фазы
одобрения нет, её отсутствие не бывает блокером, и человеческое одобрение не
добавляется. Никаких контрольных сумм и снимков содержимого нет.

`work-author` перед правками требует PASS-согласие (результат review, fallback —
`ctx_read('plan-agreement')` и `{args.blockerDir}/plan.json`), выполняет
`openspec instructions apply --change <slug> --json`, не пишет под
`openspec/changes/<slug>/`, не отмечает чекбоксы в `tasks.md`, а дефект spec
сообщает блокером вместо правки спеки. `work-review` сопоставляет каждый task с
доказательствами, независимо гонит полный гейт и strict validation.
`specFiles` в согласии — чисто информационный список, он никогда не даёт
блокер: machine-generated метаданные каталога change (например `.openspec.yaml`)
появляются без намерения воркера. Сравнения отпечатков нет; review также сверяет
сохранённый флоу с исходником.

Tool surface child-сессий флоу: native `read`/`write`/`edit`/`bash` плюс blackboard-инструменты
`ctx_read`, `ctx_write`, `ctx_report`, `ctx_spawn` — это единственные инструменты ctx-семейства,
которые резолвятся.
`ctx_grep`, `ctx_search`, `ffgrep`, `fffind` и остальное ctx/ff-семейство не зарегистрированы
в child-сессиях — не вызывайте их; поиск содержимого и путей и запуск команд — через bash.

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
    taskText: "<полное тело задачи, полученное вызывающей стороной>",
    issueCwd: "<абсолютный каталог целевого репозитория>",
    blockerDir: "<абсолютный каталог репозитория>/.pi/agile-focus-blockers/<id задачи>",
    gateCommand: "<полный гейт с абсолютными путями>",
    flowSource: "<абсолютный путь>/docs/plans/taskflow-pilot/agile-focus.json",
    openspecSlug: "<необязательно; пусто — вывести из taskText>",
    planSeed: "<обязательные правки после прошлого review + owner-run pending>"
  }
})
```

`taskText`, `issueCwd`, `blockerDir` и `flowSource` передаются
абсолютными путями и значениями; `taskText`, `issueCwd` и `flowSource` обязательны и не имеют machine-specific default.
Не опирайся на `cwd` рана: detached-ран может остаться
привязанным к pi-agile.

`gateCommand` (пост-merge гейт) пишется **repo-relative** — например
`cd PlayTorrioTV-Fork && flutter test`, без абсолютного пути репозитория. Гейт
гоняется с `cwd = merge-target` (база в task/direct, epic-worktree в epic), поэтому
одна относительная команда резолвится внутри нужного дерева и не возвращает гейт
на незамеренный main. `campaign.ts` валидирует это на старте (`assertRelativeGateCommand`)
и падает fail-fast, если `testCommand` несёт абсолютный путь корня репозитория.

Гейт по умолчанию строгий (падает на любом error). Если у репо есть пресуществующие
warning'и analyze (0 error), которые шумят на каждом leaf-merge — это долг
конфигурации репо, не костыль叶子: явно передай `--no-fatal-warnings`/`--no-fatal-infos`
в своём `testCommand` (per-repo opt-in). Дефолтом в `campaign.ts` это не делается —
ослабило бы гейт во всех репо сразу.

Worktree-вариант — дефы из `docs/plans/taskflow-pilot/agile-focus-worktree.ts`: полный
`agile-focus-worktree` (восемь фаз) и `agile-focus-worktree-focus-only` (три фазы
`worktree-prepare → focus → cleanup`, success-cleanup сохраняет worktree с причиной
`focus-success-pending-integration`). Базовый `agile-focus` подключается через `flow { use }` и
остаётся шестифазным и без worktree. Порядок фаз полного дефа:
`worktree-prepare → focus → merge-agent → focus-merge → br-owner → br-export → report → cleanup`;
`focus`, `merge-agent` и `focus-merge` работают в `worktreeCwd`, остальные пять фаз (включая
`worktree-prepare`) — в `repoCwd`. Решение владельца 2026-12-16: фазы `worktree-gate` и
`post-merge-gate` из пайплайна убраны (единственный полный прогон набора — in-round у work-review;
после мерджа дерево считается годным); режимы phase-runner для них сохранены для ручных прогонов. Контракт аргументов полного дефа (16):

```text
issue, repoCwd, worktreeCwd, blockerDir, gateCommand, openspecSlug, taskText,
flowSource, scriptCwd, planSeed, mergeModel, push, allowNoWork, epicBranch, epicWorktree, epicLock
```

`taskText` — единственный источник требований и передаётся во вложенный флоу; `issue` нужен
только внешнему учёту (merge/br/report) и во вложенный флоу не передаётся; `mergeModel`
проверяется по живому реестру до создания worktree. Публикация — opt-in: `push` по умолчанию
`false` и бьётся в `TF_MVP_PUSH=0`, `push: true` даёт `TF_MVP_PUSH=1`; в `br-export.mjs`
отсутствующее значение сохраняет legacy-поведение, любое иное значение роняет фазу с именем
переменной. Если master ушёл вперёд после решения merge-агента, рана падает с `base-moved`:
master не трогается, worktree с артефактом решения сохраняется. Любой терминальный сбой
запускает onFail-cleanup с `TF_MVP_KEEP_WORKTREE=1` под лимитом `timeoutMs: 60000`: worktree,
артефакты блокеров и постоянный указатель `<repo>/.pi/taskflows/results/<taskId>.retained-worktree.json`
сохраняются для разбора. Запуск — из live-сессии:
`agile_taskflow({ flow: "agile-focus-worktree", ownership: "detached", args: <те же 15 полей> })`;
host приклеивает ран к живой сессии, а терминальный сбой прямого рана сообщает имя упавшей фазы
(кампанийный leaf-notice остаётся прежним). Коммит, push, `br close` и merge остаются за
родителем; полный контракт — `docs/plans/taskflow-pilot/agile-focus-worktree.md`.

Перед work-review флоу
выполняет детерминированный `git -C {args.issueCwd} diff --check`, а reviewer
смотрит diff через `git -C {args.issueCwd} diff`. Пределы: `retry.max: 3` на
каждый цикл, `budget.maxUSD: 5`, явные `timeout` на фазы.

`scope` из `agile-focus` удалён: файлы выводятся из задачи, call graph и
требований полного гейта. Planner обязан перечислить их в плане и обосновать
расширение; reviewer не блокирует только за «файл вне аргумента scope», но
блокирует необоснованные правки. `planSeed` обязателен при повторном запуске
после BLOCK: он убирает drift, потому что reviewer следующих проходов проверяет
только прошлые блокеры. Пункты, которые не могут выполняться внутри флоу
(живой `agile_run`, полный `npm test`/`test:serial`, push), помечай как
`owner-run/pending` с точной командой и владельцем; они не являются блокерами
work-цикла.

Флоу **не делает** commit, push и закрытие issue: после `VERDICT: PASS`
оркестратор сам смотрит diff, прогоняет гейт при необходимости, делает точечный
коммит и сам закрывает задачу. Внутри флоу можно править installed hot paths,
но для pi-agile после интеграции всё равно нужен `release.ps1 -Sync`.
Unit-тест проверяет только контракт исходного skill; равенство установленной
копии доказывает owner-run `release.ps1 -Sync -SkipTests` (layer 4) после
коммита, а не тест внутри флоу.

## Prelaunch plan review (обязательный prolog)

Перед `agile_run` каждый открытый лист проходит отдельную дорабочую ветку.
Она последовательная и заканчивается **до** сборки campaign def — иначе
в def зашивается старое тело листа и план-правка теряет смысл.

1. Для листа вызови planner-агента (свежий, `workModels[leafIndex % len]`,
   по умолчанию `openai-codex/gpt-6-luna`; инструменты read/grep/find/ls/bash,
   **без br/commit/push**). Он читает br-тело листа и repo, пишет `plan.json`
   с полями `analysis`, `criteria[{criterion,check}]`, `filesHint`, `tests`,
   `risks`, `amendment{filesHint,acceptance}`. Планирование **имеет право**
   заполнить регистр `filesHint` (информационный, не гейт) и уточнить acceptance,
   но каждое новое поле должно быть обосновано `file:line` call site.
2. Прогони детерминированный ворота ДО ревью и СОХРАНИ его stdout — это и есть
   канонический план, который позже получит `plan-apply.mjs`:
   `node -e 'const fs=require("node:fs"),cp=require("node:child_process");const r=cp.spawnSync(process.execPath,["docs/plans/taskflow-pilot/campaign/plan-spec.mjs","<repo>","<draft.json>","<original.txt>"],{encoding:"utf8"});if(r.status!==0){process.stderr.write(r.stderr||"");process.exit(r.status||1)}const tmp="<plan.json>.tmp";fs.writeFileSync(tmp,r.stdout);fs.renameSync(tmp,"<plan.json>")'`.
   Это сохраняет stdout во временный файл и заменяет план только после успешной валидации;
   при отказе старый `plan.json` не портится.
   Он отклоняет пустой analysis, пустые/битые criteria, nerabochiy check-ссылку,
   conflict с guardrail и дубли acceptance; `filesHint` — информационный регистр,
   его содержимое не отклоняется (механизм Files удалён 2026-12-14).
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

## Настройка зависимостей репо (`.taskflow/setup.sh`)

Кампания не знает экосистемы: зависимости настраивает **сам репо** через файл `.taskflow/setup.sh`
в его корне. На старте кампании (фаза `repo-setup-check`, до любого leaf/плана) проверяется наличие
этого файла; нет — кампания падает с указателем на этот раздел. В каждом листе фаза
`worktree-prepare` исполняет `.taskflow/setup.sh` внутри своего worktree (fail-closed при ненулевом
коде). хардкод-ветки под JS (`node_modules`-линк) и Dart (`pub get`) удалены.

Что должен делать скрипт:
- устанавливать зависимости **в свой worktree** (cwd), идемпотентно;
- переиспользовать **глобальный кэш** пакетного менеджера, чтобы не ставить по несколько минут на
  каждую задачу: `npm ci --prefer-offline` / `pnpm install` (store + hardlinks), `uv sync`/pip-кэш,
  `cargo fetch`, `dotnet restore`, `go mod download`, `flutter/dart pub get` (`~/.pub-cache`);
- не симлинкать чужой `node_modules`/`.venv` между ветками — это конфликт версий и гонки.

Пример (Node): `#!/usr/bin/env bash` + `set -euo pipefail` + `npm ci --prefer-offline`.

### Как оформлять и тестить `.taskflow/setup.sh`

Оформление:
- первая строка `#!/usr/bin/env bash`, затем `set -euo pipefail` (падение на первой же ошибке);
- НЕ делать `cd` — prepare уже запускает скрипт с cwd = worktree; ставь зависимости в текущий каталог;
- печатай диагностику (`echo "…" >&2` перед рискованными шагами) — при молчаливом ненулевом коде
  prepare теперь показывает stdout+stderr в ошибке, но пустой вывод = недиагностируемо, так что комментируй шаги;
- идемпотентно и без интерактива (ни одного prompts: `--yes`/`--no-input`, `CI=1`);
- флаг кэша по экосистеме: npm `--prefer-offline`, pnpm store, pip/uv кэш, `~/.pub-cache`, NuGet/GOPATH/`~/.cargo`.

Тестирование (гейт `repo-setup-check` проверяет только НАЛИЧИЕ файла, не корректность — скрипт гоняй сам):
1. из корня репо: `bash .taskflow/setup.sh; echo exit=$?` — жди `exit=0` и появления зависимостей;
2. в одноразовом worktree: `git worktree add -q /tmp/wt-probe HEAD && (cd /tmp/wt-probe && bash <repo>/.taskflow/setup.sh)`
   → затем резолв: `node -e "require('dep')"` / `cargo metadata` / `dotnet build --no-restore` и т.п.;
3. убери `git worktree remove --force /tmp/wt-probe` после проверки.
Частая причина «exit 1 с пустым выводом»: команда под `set -e` упала молча — добавь `echo`/`set -x` отладку.

### Ловушки окружения runner'а (Windows, выучено 2026-12-12)

Окружение node-процесса runner'а НЕ равно интерактивному shell — скрипт обязан быть детерминирован:
- **PATH урезан/иной порядок**: в runner'е нет `/usr/bin` и `/mingw64/bin` (PATH начинается с CUDA и т.п.),
  поэтому внутри bash-скрипта не находятся `git`, `sed` и прочие утилиты. Всегда начинай с
  `export PATH="/mingw64/bin:/usr/bin:$PATH"`.
- **Голые бинарники резолвятся не туда** (пример: `flutter` попадал в WSL-шим → UTF-16 ошибка про ext4.vhdx).
  Критичные тулы вызывай по абсолютному пути с фолбэком на `command -v`, и пиши трассу в файл вне worktree
  (`/d/tmp/<name>.log`) — worktree после падения удаляется вместе со всеми логами внутри.
- **CRLF**: `core.autocrlf` выкатывает `.sh` с CRLF и bash падает молча (exit 1, пустой вывод) — в репо
  обязателен `*.sh text eol=lf` в `.gitattributes`; проверяй `od -c` после checkout в свежем worktree.
- Перед каждым перезапуском после падения чищи остатки: worktrees (`git worktree remove --force`),
  ветки `tf-*`, lock-файлы `.git/tf-*.lock`, записи в `.git/info/exclude` — иначе следующий ран падает
  на guard'ах (`epic-ref-exists`) вместо собственного дефекта.
- **Post-merge gate в epic-режиме падал структурно** (дефект harness, найден 2026-12-12): gate сверял
  HEAD главного репо с merge handoff, а focus-merge мержит в epic-ветку — main не двигается → гарантированный
  фейл «base repo changed under the gate» на первом же leaf-мерже. Локальный патч: head читать из
  TF_MVP_MERGE_REPO если задан; жди формального фикса от владельца pi-agile. Не путай с внешними
  коммитами в main во время кампании (они тоже ломают gate).

## Порядок работы

1. Проверь, что репозиторий чист, общий гейт зелёный, а открытые прямые листья
   эпика содержат `Acceptance:`. Строка `Files:`/`Файлы:` в теле листа — инертный
   текст (механизм filesHint удалён, owner decision 2026-12-14): planner выводит
   файлы из issue и call graph. Для отбора бери явный id эпика; запуск не принимает
   CSV задач или ready-источник.
2. Из **текущей live-сессии Pi** с загруженным `pi-agile` запусти (не из внешнего `pi -p` / CLI):

   ```text
   agile_run({ action: "start", epic: "<epic-id>", testCommand: "<гейт репозитория>", maxParallel: 3 })
   ```

   `<гейт репозитория>` — это команда, которая реально проверяет этот
   репозиторий (`npm test`, `pytest`, `go test ./...` и т.п.), а не фиксированный
   `npm test`. При необходимости передай `cwd`
   другого репозитория, `workModels` и
   `reviewModels` (для запуска берётся первая review-модель). `maxParallel`:
   1–4, по умолчанию 3. По умолчанию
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

## Справочник аргументов инструментов (пин tests/docs-drift-pin.test.mjs)

Тест `tests/docs-drift-pin.test.mjs` извлекает все имена аргументов из схем `pi.registerTool`
в `extensions/pi-agile/index.ts` (разбором исходного текста — `@sinclair/typebox` не резолвится
из `node_modules` этого репозитория) и требует, чтобы каждое имя упоминалось целым словом
с учётом регистра в `docs/CAMPAIGN.md` и в этом файле. Источник истины — исходник схемы:
если аргумент удалён или переименован, а документация не обновлена в том же проходе,
`npm run test:unit` краснеет.

Зарегистрированная поверхность аргументов (замер на момент введения пина):

- `agile_run`: `action`, `attachUi`, `epic`, `tasks`, `testCommand`, `cwd`, `sprintTasks`,
  `maxSprints`, `maxParallel`, `mergeApproval`, `workModels`, `reviewModels`, `mergeModel`,
  `bundleScript`, `debug`, `launchTimeoutMs`, `endGate`, `orchestratorTarget`
- `agile_taskflow`: `flow`, `cwd`, `args`, `ownership`, `action`, `runId`, `timeoutMs`
- `agile_campaigns`: `action`, `cwd`, `status`, `limit`, `taskId`, `lines`, `runId`
- `agile_status`: `runId`, `cwd`

Таблица из пятнадцати аргументов дефа `agile-focus-worktree` остаётся запиненной поверхностью
этого пути; этот раздел пинит схемы инструментов — другой источник аргументов.
