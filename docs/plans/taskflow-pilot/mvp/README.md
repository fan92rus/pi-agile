# tf-leaf-mvp — one-task Taskflow MVP

Leaf DAG ведёт **одну br-задачу** от `br show` до `br close`. Кампания
встраивает один такой DAG на лист, не запуская `agile-loop.js`.

## Решения владельца (2026-11-27)

1. **Merge target** — в `base` (текущая branch тестового репо), а не в фиксированный `main`.
2. **br sync --flush-only** — отдельный финальный script phase после успешного merge.
3. **Worker tools** — давать `bash`, но worker не должен вызывать `br`, коммитить или пушить. Нарушение ловится gates.
4. **Models** — активный запуск по умолчанию использует `openai-codex/gpt-6-luna` для worker и `zcode/glm-5.3-flash` для reviewer; сборщик задаёт их в inline def по `workModels` и `reviewModels`.

## Как запускается leaf

`agile_run action=start` передаёт `host.launch` доверенный inline DAG. Вложенные
leaf, repeat-wrapper и final-cycle собираются в памяти из шаблонов `flow.json`,
`loop-flow.json` и `final-cycle.json`. Промежуточных saved-flow файлов нет.
Запуск эпика описан в [документации кампании](../campaign/README.md).
`prepare-packet` материализует `acceptance.md` и `criteria.md` вне base repo
из снимка `Files:`/`Acceptance:` перед `preflight`.

Worker/fix переиспользуют `{args.sessionId}` с `cleanup: keep`. При двух `pass`
`review-gate` пропускает `fix` и `final-cycles`. В активном пути reviewer-сессии
не переиспользуются; кеш финальных ревью зависит от incremental diff, criteria,
acceptance и fix summary. Динамические slot-фазы не экспонируются этим запуском.

## Входные аргументы

| Arg | Required | Default | Meaning |
|---|---|---|---|
| `taskId` | yes | — | br id, например `pi-agile-8en` |
| `repo` | yes | — | абсолютный путь к рабочему репозиторию |
| `worktreeCwd` | yes | — | абсолютный путь к isolated worktree |
| `branch` | yes | — | branch имени `tf-leaf-mvp/<id>` |
| `filesHint` | no | `""` | информационный CSV запланированных путей; пустой = scope из issue/плана |
| `acceptanceFile` | yes | — | файл с критериями приёмки |
| `criteriaFile` | yes | — | файл с criteria для reviewer'ов |
| `testCommand` | no | `npm test` | команда гейта |
| `sessionId` | no | `tf-leaf-mvp-<taskId>-worker` | Pi session id worker'а |
| `forceEscalation` | no | `false` | `true` заставляет worker спросить супервизора до работы |
| `brBin` | no | `br` | путь к `br`; нужен для тестовых shim |

Аргументы в таблице относятся к внутреннему leaf def, а не к `agile_run`.
Абсолютные `cwd` и путь до `phase-runner.mjs` подставляет inline builder при
чтении шаблонов; пути из исходных шаблонов не требуют ручной настройки.

## Запреты

Worker и reviewer не вызывают `br`, не коммитят, не пушат, не меняют `.beads/`.

`br` вызывают только script-фазы:

- `task-packet` — читает `br show`;
- `br-owner` — закрывает задачу после merge;
- `br-export` — делает export и отдельный commit.

## Артефакты внутри `worktreeCwd`

| Path | Writer | Meaning |
|---|---|---|
| `.taskflow-mvp/task.json` | `task-packet` |结构化 task packet |
| `.taskflow-mvp/acceptance.txt` | `task-packet` | criteria приёмки |
| `.taskflow-mvp/worker.json` | work/fix | output воркера |
| `.taskflow-mvp/diff.patch` | `diff` | diff against base SHA |
| `.taskflow-mvp/diff-sha256.txt` | `diff` | hash рабочего diff |
| `.taskflow-mvp/criteria-sha256.txt` | `diff` | hash review criteria |
| `.taskflow-mvp/review-fingerprint.txt` | `diff` | `diffHash + criteriaHash` |
| `.taskflow-mvp/blockers.json` | `rework-input` | blockers после первого review |
| `.taskflow-mvp/diff-final.patch` | `diff-final` | diff после fix |
| `.taskflow-mvp/review-fingerprint-final.txt` | `diff-final` | cache key финального review |
| `.taskflow-mvp/blockers-final.json` | `rework-input-final` | blockers после финального review |
| `.taskflow-mvp/merge-commit.txt` | `merge` | SHA merge commit |
| `.taskflow-mvp/gates.log` | `gates` / `recheck` | вывод тестов |
| `.taskflow-mvp/snapshots/cycle-N/` | `snapshot` | проверенное состояние файлов |
| `.taskflow-mvp/diff-cycle-N.patch` | `incremental-diff` | дельта с прошлого цикла |
| `.taskflow-mvp/fix-summary.json` | `incremental-diff` | untrusted резюме фикса |
| `.taskflow-mvp/blockers-cycle-N.json` | `cycle-aggregate` | blockers текущего цикла |
| `.taskflow-mvp/result.json` | `report` | финальный structured report |

`cleanup` копирует `result.json` в `<repo>/.pi/taskflows/results/<taskId>.json`, затем удаляет worktree и branch.

Все эти файлы исключены из gate на changed files и из commit.

## Фазы

```text
preflight → task-packet → work → gates → diff
  → review-correctness ┬┐
  → review-guardrails ─┴→ rework-input → fix → recheck → diff-final
    → snapshot(cycle-0)
    → final-cycles (repeat ≤ N):
        incremental-diff → review-correctness/review-guardrails
        → cycle-aggregate → final-fix → recheck → snapshot → cycle-result
      → merge-gate → merge → br-owner → br-export → report → cleanup
```

На чистом ревью `review-gate` ведёт к merge-gate без исправлений. Ветка с
blockers проходит через fix, recheck и вложенные финальные циклы.

## Контракты script-фаз

### `preflight.mjs`

- проверяет洁净 base repo;
- проверяет существование `taskId`, `acceptanceFile`, `criteriaFile`;
- создаёт worktree и branch, если их нет;
- пишет `.taskflow-mvp/base-sha.txt`;
- output: `PREFLIGHT OK`.

### `task-packet.mjs`

- `br show <taskId> --json`;
- пишет `.taskflow-mvp/task.json`;
- копирует acceptance в `.taskflow-mvp/acceptance.txt`;
- output: `TASK PACKET OK`.

### `gates.mjs mode=full|quick`

- если `filesHint` задан, проверяет, что изменённые файлы ⊆ `filesHint`; при пустом hint не fences, но `.beads/` и `.taskflow-mvp/` остаются запрещёнными;
- запрещает `.beads/` и `.taskflow-mvp/` в diff;
- проверяет отсутствие коммитов выше base SHA;
- запускает `testCommand`;
- output: `GATES OK` / `GATES FAIL: <reason>`.

`mode=quick` не запускает tests — используется `recheck`, если diff не изменился.

### `diff.mjs`

- `git diff <baseSha> -- .` → `.taskflow-mvp/diff.patch`;
- пишет hash diff, hash criteria и combined fingerprint;
- output: `DIFF OK`.

### `rework-input.mjs`

- читает JSON обоих reviewer'ов;
- пишет `.taskflow-mvp/blockers.json`:

```json
{ "needsFix": true, "blockers": ["[-correctness] ...", "[-guardrails] ..."] }
```

- output: `NEEDS FIX` или `NO FIX`.

### `recheck.mjs`

- если diff hash совпадает → `RECHECK OK (no diff)`;
- если изменился → `gates.mjs mode=full`;
- output: `RECHECK OK` / `RECHECK FAIL: ...`.

### `merge-gate.mjs`

Пропускает только если:

- `gates` OK;
- оба reviewer'а `verdict == pass`;
- `recheck` OK;
- base repo остался чистым;
- SHA branch не изменился после review.

Output: `MERGE GATE OK` / `MERGE GATE FAIL: ...`.

### `merge.mjs`

- checkout base branch;
- rebase feature branch onto base SHA;
- `testCommand`;
- merge в base;
- output: `MERGE OK <sha>`.

`reset --hard` и авто-revert чужих файлов запрещены.

### `br-owner.mjs`

- только при `MERGE OK`;
- `br close <taskId> --comment "taskflow MVP: <commit>"`;
- output: `BR CLOSE OK`.

### `br-export.mjs`

- `br sync --flush-only`;
- коммитит только `.beads/issues.jsonl`;
- если base dirty до export → failing with explicit reason;
- output: `BR SYNC OK <sha>`.

### `report.mjs`

Читает все артефакты и печатает JSON:

```json
{
  "taskId": "pi-agile-8en",
  "status": "merged|blocked|failed",
  "commit": "abc1234",
  "merged": true,
  "brClosed": true,
  "blockers": [],
  "needsAttention": null,
  "freshTokens": 0,
  "cacheReadTokens": 0
}
```

Финальная фаза `report` — script, `final: true`.

## Definition of done

- [ ] `npm test` проверяет inline leaf DAG и запуск кампании через реальный Taskflow host
- [ ] preflight создаёт worktree
- [ ] worker не вызывает br и не коммитит
- [ ] gates ловит выход за объявленный `filesHint`; пустой hint разрешён и не ловит выход
- [ ] reviewer'ы независимые, свежие, кешируются по `diff+criteria`
- [ ] escalation через `contact_supervisor` проверен хотя бы один раз
- [ ] merge только после ok review + зелёного test gate
- [ ] `br close` только после merge
- [ ] `br sync --flush-only` отдельным commit
- [ ] `report` печатает валидный JSON
