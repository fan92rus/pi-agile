# RESULTS — tf-leaf-mvp

## Current inline campaign launch

`agile_run action=start` reads the code leaves of an epic, assembles the campaign
and nested leaf/review definitions in memory, and calls the public Taskflow
`host.launch({ define: def, ownership: "detached", attachUi })`. No generator,
launch-plan handoff or saved campaign/leaf flow file is required. The packaged
leaf JSON files are templates, and Taskflow still runs the leaf scripts and the
final `campaign-report`. Run-state and result JSON files are runtime artifacts,
not launch inputs. Dynamic slots and `planEpic` helpers remain covered as
standalone script phases; neither is exposed by `agile_run action=start`.
`prepare-slot.mjs` builds its inline leaf through the same plain JS
`mvp/scripts/inline-leaf.mjs` used by the plugin's `campaign.ts`. The standalone
phase is tested with Node's TypeScript stripping disabled when available.

`tests/pi-rpc-campaign-launch.test.mjs` runs a fixture epic using the real
`pi-taskflow/host` with no host shim. It checks the campaign report for
`status: "merged"`, `merged: true` and `bdClosed: true`, verifies the Taskflow
widget and exactly one `taskflow-run-result`, and checks that no orphan survives
stop. This is separate from the historical adapter proofs below.

> Results below describe earlier pilot versions and are not launch instructions.

## Fix session reuse A/B

Same synthetic `TEST-1` task, identical repo state and prompts; only the `fix` phase session differed. Reviewer reuse was disabled in both runs, `--maxCycles 1`. Two pairs were run.

| run | fix session | fresh tokens | cacheRead | turns | seconds | cost |
|---|---|---:|---:|---:|---:|---:|
| `mwz8ecty-0817b6` | reused | 19,736 | 37,248 | 3 | 18.4 | 0.002490 |
| `mwz8i6fg-6fb5c7` | fresh | 1,358 | 74,624 | 4 | 17.8 | 0.001012 |
| `mwz8l2h4-72bc02` | reused | 971 | 55,808 | 3 | 15.0 | 0.000742 |
| `mwz8nyqs-63130b` | fresh | 38,193 | 37,248 | 4 | 12.2 | 0.004259 |
| average | reused | 10,354 | 46,528 | 3.0 | 16.7 | 0.001616 |
| average | fresh | 19,776 | 55,936 | 4.0 | 15.0 | 0.002636 |

The token/cost difference is noisy because prompt caching and model nondeterminism dominate a no-op fix. A targeted probe removes that ambiguity: work chose a marker `CYCLE-NNNN` and stored it outside the worktree without mentioning it in its JSON; fix had to append that exact marker.

| probe | result | fix tokens | fix turns | fix seconds |
|---|---|---:|---:|---:|
| `token-probe-reuse-mwz8t7sl-8a4486` | `pass=true` | 1,284 | 3 | 18.9 |
| `token-probe-fresh-mwz8u5r4-9bbe77` | `pass=false`, invented `MVP TEST OK` | 19,692 | 7 | 40.3 |

Conclusion: session reuse makes fix cheaper and reduces turns in this pilot, and gives access to context that is not available in artifacts. Wall time is not reliably lower because a fresh session can be shorter when it does less verification.

## Full-flow reviewer session reuse A/B

Full 19-phase flow, same synthetic `TEST-1`, identical repo state and worker/fix sessions, `--maxCycles 1`. Both reviewer cache scopes were forced to `run-only` because taskflow rejects `cross-run` together with session reuse.

- **reuse** — initial reviewers and final-cycle reviewers shared one session id per reviewer role.
- **fresh** — initial and final-cycle reviewers used different session ids.

`review total` = `review-correctness` + `review-guardrails` + aggregated `final-cycles`. The last aggregate also includes `final-fix`, so this is reviewer-path cost rather than a pure reviewer-only measurement.

| run | mode | review fresh | review cacheRead | review turns | total run sec | review cost |
|---|---|---:|---:|---:|---:|---:|
| `tf-leaf-mvp-review-reuse-mwz99x0a-382d80` | reused | 60,292 | 150,528 | 11 | 125.5 | 0.008060 |
| `tf-leaf-mvp-review-fresh-mwz9cukn-40adbf` | fresh | 43,487 | 281,600 | 17 | 128.1 | 0.007733 |
| `tf-leaf-mvp-review-reuse-mwz9ftso-38472f` | reused | 61,620 | 263,936 | 17 | 150.3 | 0.009391 |
| `tf-leaf-mvp-review-fresh-mwz9jd9g-3f4192` | fresh | 23,587 | 262,912 | 15 | 218.8 | 0.005597 |
| `tf-leaf-mvp-review-fresh-mwza0q3y-c01697` | fresh | 42,968 | 280,448 | 17 | 141.1 | — |
| `tf-leaf-mvp-review-reuse-mwza403d-f9caa5` | reused | 42,738 | 282,496 | 17 | 150.0 | — |

The first four runs looked like a reviewer-reuse penalty, but the reverse-order pair (`fresh` then `reuse`) came out essentially equal. To isolate reviewers from `final-fix`, the same flows were rerun with `final-fix` skipped (`when: 1 == 0`); `final-cycles` then contains only the two incremental reviewers plus deterministic scripts.

| run | mode | final-cycle fresh | final-cycle cacheRead | initial correctness fresh |
|---|---|---:|---:|---:|
| `tf-leaf-mvp-review-reuse-mwza964g-4f6816` | reused | 1,731 | 113,792 | 19,638 |
| `tf-leaf-mvp-review-fresh-mwzabj3r-b01a95` | fresh | 1,564 | 94,720 | 836 |
| `tf-leaf-mvp-review-fresh-mwzaf22k-8d4ed3` | fresh | 20,327 | 94,976 | 854 |
| `tf-leaf-mvp-review-reuse-mwzahbma-05e1c6` | reused | 1,491 | 94,848 | 19,640 |

Root cause: the numbers are governed by **provider prompt-cache state**, not by taskflow session reuse as such. Continuing a reviewer session sends the already-warmed prefix from the initial review, so the incremental review is cheap; a fresh session must rebuild that prefix and can be cold or warm depending on whether the provider has cached an identical prompt. Taskflow's own cross-run cache was disabled for both variants, but provider-level prefix caching was not observable or controllable from the flow. The `final-cycles` aggregate also includes `final-fix`, adding worker-session variance to the first table.

Practical conclusion: reviewer session reuse gives a *stable hot prefix* for the second review, but it is not a reliable token-cost win in these measurements. The pilot therefore defaulted to fresh reviewer sessions and kept worker/fix session reuse enabled. Any future claim must control run order and cache warmth, and should instrument nested phases separately instead of relying on the aggregate `final-cycles` usage.

## Campaign layer proof

This early proof built a Taskflow DAG from ready bd leaves using saved leaf defs. A final deterministic `campaign-report` checked leaf result artifacts. The current inline launch retains the same report boundary.

Synthetic two-leaf campaign `tf-campaign-mvp-mwzccj7w-e809b0`: completed 3/3; both leaves `merged`, `bdClosed true`, blockers empty, final report `status: merged`. Leaves ran with `concurrency: 1` because each merges into the same base branch.

At the time, the repo had no eligible ready code leaves after `pi-agile-8en`; `pi-agile-2nh` and `pi-agile-337` lacked the `Files:`/`Acceptance:` code-leaf shape and were intentionally filtered out.

## Repeat-cycle proof

Синтетический прогон `tf-leaf-mvp-TEST-1-mwz7k01r-d8c206`: completed 19/19, `final-cycles` завершился на `cycle=2` с `done=true`, blockers пуст, merge `1461622`, cleanup удалил worktree/branch. Reviewer'ы получали `.taskflow-mvp/diff-cycle-N.patch` и untrusted `fixSummary`; worker/fix и reviewer-сессии configured as `cleanup: keep`.

Два живых прогона на synthetic bd task `TEST-1` в throwaway repo `D:/tmp/tf-leaf-mvp-repo` с `bd` shim.

| Run | Режим | Фаз | Статус | fresh | cacheRead | turns | commit | escalation |
|---|---|---:|---|---:|---:|---:|---|---|
| `tf-leaf-mvp-mwz2irfq-e59f76` | happy path | 19 | completed | 99,166 | 226,560 | 17 | `d4153e4` | no |
| `tf-leaf-mvp-mwz2opi4-20686c` | forced escalation | 19 | completed | 100,009 | 323,072 | 22 | `309ac47` | `supervisorToken:ALPHA` |

Оба прогона:

- preflight → task-packet → work → gates → diff;
- два первых reviewer → rework-input → fix → recheck;
- diff-final → два финальных reviewer → rework-input-final;
- merge-gate → merge → bd-owner → bd-export → report;
- status `merged`, `bdClosed: true`, `needsAttention: null`.

## Escalation proof

В прогоне `mwz2opi4` worker вызвал `contact_supervisor` mid-turn:

```text
Which token should I return: ALPHA or BETA?
```

Supervisor ответил `ALPHA`. Worker продолжил в том же turn и вернул:

```json
{"summary":"Added the acceptance-required README line. supervisorToken:ALPHA","filesChanged":["README.md"],"decisions":[]}
```

Это доказывает, что MVP использует supervisor bridge не только в отдельном probe, а внутри боевого one-task flow.

## Уроки

1. `model` не интерполируется через `{args.X}` — модель зашита в `flow.json`; смена модели пока делается правкой flow.
2. `cwd` из args требует `type: relative-path`, поэтому абсолютные пути зашиты literal в flow.
3. Reviewer нельзя просить проверять «worker не вызывал bd/commit/push» по файлам — это проверяют детерминированные script phases. Иначе reviewer блокирует по недоказуемому критерию.
4. Нужна вторая пара reviewer после fix: первая пара evaluates пре-fix diff, а fix может изменить код.
5. merge phase должен коммитить worker changes в feature branch до rebase, иначе rebase падает на unstaged changes.
6. `bd close` делает грязным `.beads/issues.jsonl`; `bd-export` должен разрешить только это загрязнение и закоммитить отдельным commit.

## Campaign vs agile-loop на одной пачке задач

Одни и те же два реальных bd-листа с пересекающимися файлами:

```text
pi-agile-wa6.1 — waveA() в lib/wave-overlap.mjs + тест
pi-agile-wa6.2 — waveB() в lib/wave-overlap.mjs + тест
```

Оба прогона шли с `concurrency/maxParallel = 2`, `testCommand = npm test`, одним спринтом и авто-мержем. Первая попытка agile-loop была отброшена: ревьюер `zcode/glm-5.4` вне `modelScope`; в-table ниже только успешный прогон с `opencode-go/hy4-flash-free`.

| Прогон | Результат | Wall | Children / фазы | Tokens | Cost | Turn'ы | bd |
|---|---|---:|---:|---:|---:|---:|---|
| taskflow campaign `tf-campaign-real-overlap-mx05rjzt-51ed66` | 2 merged, 3/3 done | 775.8 s | 2 flow-фазы (внутри 19 phased-шагов на лист) | 320,117 fresh + 659,712 cacheRead | $0.0405 | 46 | оба листа + эпик закрыты |
| agile-loop `4dfb8128-321e-4423-b582-4d06b542ccd3` | 2 merged, 0 failed | 1091.8 s (по status; analytics: 985.2 s) | 11 детей | 191,938 (172,455 in / 19,483 out) | $0.0092 | 70 | оба листа закрыты, эпик остался открытым |

Оба финальных состояния прошли `npm test`: 246/246. Модуль содержит обе функции, а тестовый файл — оба теста.

Вывод: на этой пачке taskflow campaign был быстрее примерно на 21–29% по wall-clock, но дороже примерно в 4.4 раза по учтённой стоимости. Сравнение не полностью сопоставимо: у campaign ревьюеры были `gpt-6-luna` с fresh sessions, у agile-loop — `hy4-flash-free`; accounting токенов тоже разный (taskflow считает usage всех agent-фаз, agile-loop считает totalTokens детей). Для выбор движка по стоимости нужно повторять замер на той же модели ревьюера.

## Token work: что включено

1. **Clean-skip.** Новый `review-gate` после первых двух ревью пропускает `fix` и весь `final-cycles`, если оба вердикта `pass`. Вместо `fix` идёт дешёвый `fix-noop`, а `merge-gate` получает fallback от `review-gate` через `join: any`. Это убирает лишний fix и вторую пару ревьюеров для простых листов.
2. **Cache финальных ревью.** `review-correctness` и `review-guardrails` внутри `mvp-final-cycle` кешируются cross-run по стабильному файлу `.taskflow-mvp/review-fingerprint.txt`, который `incremental-diff` вычисляет из patch + criteria + acceptance + testCommand + fixSummary. Fingerprint в taskflow не интерполирует `{args.*}`, поэтому путь обязан быть относительным к cwd фазы. При `--reuseReviewerSession true` кеш снимается: taskflow запрещает cross-run cache для session-фаз.
3. **Дешёвый ревьюер по умолчанию.** `--reviewerModel` в генераторах теперь по умолчанию `opencode-go/hy4-flash-free`; worker остаётся на `gpt-6-luna`. Это главный рычаг стоимости.
4. **Учёт токенов.** `report.mjs` и `campaign/report.mjs` теперь берут usage из run state и пишут `freshTokens` / `cacheReadTokens` в leaf `result.json` и в campaign summary. В campaign usage имеет приоритет над возможным stale-значением из старого standalone leaf run. Раньше поля были всегда `0`.

### Почему не режем контекст ревьюеру

Отдельный пункт «дать ревьюеру только diff» я сознательно **не включил как общее правило**. Ранее уже были ложные blockers именно из-за размытых критериев; ревьюер начинает выдумывать проверки и провоцирует дополнительный rework-цикл, который свежевает ревьюера и съедает больше токенов, чем экономит короткий prompt. Оставляем: acceptance + criteria + filesHint + diff. Из лишнего убраны только инструкции, основанные на недоверенных заметках worker, там где они не нужны.

Живое доказательство: synthetic campaign `tf-token-opt-mx0bewp7-08dc61` — 2/2 done, merge и bd close зелёные; clean-skip path снова проходит после обработки `{steps.final-cycles.output}` как пропущенного выхода. В result и campaign summary записаны реальные `66,801` fresh и `200,704` cacheRead, совпадающие с usage campaign run state. Полный `npm test`: 258/258.

## A/B: старый flow против token-оптимизации

Одна и та же synthetic задача `T-OPT`, тот же fixture `D:/tmp/token-opt-fixture` на `be2025f`, `testCommand=npm test`, `maxCycles=3`, `reuseReviewerSession=false`, concurrency 3, worker `gpt-6-luna`. Старый flow взят из `a09231f`, новый — из `22ced75`. По два прогона на вариант, длина — среднее, в скобках разброс.

| Вариант | fresh | cacheRead | cost | turns | wall |
|---|---:|---:|---:|---:|---:|
| old (`a09231f`, reviewer `gpt-6-luna`) | 101,368 (83,275–119,460) | 330,880 (284,416–377,344) | $0.0143 (0.0130–0.0155) | 22.5 (21–24) | 141.2 s (135–147) |
| new default (reviewer `hy4-flash-free`) | 54,489 (45,043–63,935) | 166,528 (157,696–175,360) | $0.00220 (0.00148–0.00293) | 11 | 83.1 s (74–93) |
| new, reviewer принудительно `gpt-6-luna` | 31,846 (22,290–41,401) | 180,416 (170,624–190,208) | $0.00536 (0.00431–0.00640) | 11 (10–12) | 71.0 s (70–72) |

Экономия относительно old:

- new default: **−46.2% fresh**, **−49.7% cacheRead**, **−84.6% cost**, **−51.1% turns**, **−41.1% wall**.
- new при том же ревьюере `gpt-6-luna`: **−68.6% fresh**, **−45.5% cacheRead**, **−62.5% cost**, **−51.1% turns**, **−49.7% wall**.

Вывод: большая часть выигрыша в токенах и turns дают clean-skip + корректный cross-run cache; смена ревьюера на `hy4-flash-free` даёт дополнительный выигрыш именно в деньгах. В варианте с тем же `gpt-6-luna` первые ревью попали в cross-run cache, поэтому fresh упал сильнее, а cacheRead остался высоким — это ожидаемый эффект стабильного fingerprint. Все шесть прогонов завершились `2/2 done`, merge и bd close зелёные.

## Cross-repository final gates

- Closed leaves: `pi-agile-7yv.7`, `.8`, `.9`, `.10`, `.11`, `.12`.
- `D:/tmp/taskflow-upstream`: final fork merge `7aa287e`; rebuilt `pi-taskflow` dist was synced to `C:/Users/user/.pi/agent/npm/node_modules/pi-taskflow/dist/`.
- `pi-agile` verification HEAD: `77ecbb8`.
- Gate: `node D:/tmp/run-pbt-crossrepo-gates.mjs` — **green**: npm test 286/286, fork TypeScript check clean, 7 targeted detached/supervisor tests passed.
- Live induced failure: `detached-rpc-harness.mjs` with saved flow `tf-fail-detach` returned `evidence complete`; the parent-visible `taskflow-run-result` contained `Phase: deliberate-failure` and `Error: Script exited with code 7: LIVE DETACHED DIAGNOSTIC LINE`.
- Post-reload synchronous smoke test failed: synchronous execution does not provide the `contact_supervisor` bridge, so escalation-dependent work cannot complete reliably. Decision: retire synchronous mode; it is not a supported or verified campaign path. Campaigns must run detached.
- Detached regression proof: `runner.test.ts` supervisor tests pass 2/2 (`stripSupervisorInstructions` plus the opt-in bridge test), so the default/detached path still exposes `contact_supervisor`.
- The later installed dist has no `allowSupervisor` crutch at all (`action=run` rejects `detach !== true` with an actionable error). This confirms the smoke failure: only detached runs are documented for campaigns.
- Detached failure harness had 270 frames, 1 detached taskflow start, 2 result frames, and 0 supervisor starts for this script-only flow; the opt-in bridge itself is covered by the passing `supervisor opt-in` regression test.
- Supervisor regression tests cover `stripSupervisorInstructions` and the opt-in bridge. They do not establish support for synchronous campaign execution; that mode was retired after the post-reload smoke failure.
- Fork dist and installed dist have identical SHA-256 for `index.js`, `runner.js` and `detached-view.js`; no source file is newer than the built dist.
- Installed taskflow assets report `up-to-date` with no conflicts.
- Earlier missing `fast-check` failure was a worktree module-resolution artifact; the gate wrapper now links the host `node_modules` junction before running the suite.

## Async campaign: sync mode retirement and coverage stability

Run-state evidence boundary (DYN-4): a raw Taskflow run-state artifact records the
engine's observed phase/run statuses and can establish that the engine reached
`completed` (or that a phase recorded a failure). It does **not** by itself prove
that a leaf was merged, bd was closed, or that the campaign's semantic outcome
was successful. Those claims require the corresponding leaf result and the
separate `campaign-report` artifact; only `campaign-<name>.json` with
`status: "merged"`, all leaves merged and bd-closed, and empty blockers supports
the campaign-success claim. `completed` in run state and `merged` in campaign
report are distinct outcomes, not interchangeable labels.

- Epics: `pi-agile-ya6` (fork TaskFlow, 3 leaves) and `pi-agile-o9e` (pi-agile, 3 leaves). All six leaves are closed.
- Fork campaign final report: `D:/tmp/taskflow-upstream/.pi/taskflows/results/campaign-tf-retire-sync-final.json` — `status: merged`, all leaves `merged: true`, `bdClosed: true`, `needsAttention: null`, `blockers: []`; final fork merge `e471445`.
- pi-agile campaign final report: `.pi/taskflows/results/campaign-tf-async-stability-final.json` — `status: merged`, all leaves `merged: true`, `bdClosed: true`, `needsAttention: null`, `blockers: []`; final merge `f447b79`.
- Runtime change: `action=run` rejects `detach !== true` with an actionable error; synchronous supervisor suppression/allowSupervisor crutches were removed; detached supervisor bridge remains opt-in.
- Skill docs now state that synchronous mode is retired and campaigns must call `taskflow({ action: 'run', detach: true })`.
- Campaign generator fix: the leaf planner expect schema no longer types optional `learned`/`leadQuestion` as strings; generated leaf-flow contracts were verified before retry.
- New `validate:campaign-soak` CLI is registered in `package.json` and its tests are part of `npm test`.
- Infrastructure problems fixed during the run: stale generated leaf-flow contract, concurrent campaigns racing on `.beads/issues.jsonl`, and an incompatible docs-leaf acceptance requiring worker-authored `GODEN`. Retries ran only failed leaves; merged leaves were not redone.
- Final gates: `npm test` 288/288; fork gate `node D:/tmp/run-retire-sync-gate.mjs` 18/18; `tsc --noEmit -p packages/pi-taskflow/tsconfig.build.json` clean; installed dist SHA-256 matches rebuilt fork dist; installed skill matches repo skill.
- User-facing effect: campaigns now have a single supported launch mode (`detach: true`) instead of a flaky sync path; planner output no longer fails on legitimate array/null optional fields; leaf retries are scoped to failed tasks instead of rerunning merged work; the shared `.beads/issues.jsonl` race was removed by serializing campaigns against the same bd file; docs gates no longer require workers to fabricate a `GODEN` verdict.
- Measured outcomes: both final campaign reports are `status: merged` with 6/6 leaves merged and `bdClosed: true`; pi-agile suite grew from 286 to 288 tests; fork targeted gate passes 18/18; both repositories were pushed (`pi-agile` 6213295, fork `e471445`) with clean trees.
- Remaining limitation: the campaign queue lock serializes the implemented queue and bd-related critical sections (`prepare-slot`, `epic-plan-apply`, `epic-plan-commit`); it is not a database-wide lock and does not serialize arbitrary external bd writes or unrelated phases. Concurrent campaigns sharing a bd database can therefore still modify `.beads/issues.jsonl` outside those protected sections and dirty the base repo, causing `preflight`/`merge-gate` to fail. Avoid concurrent campaigns against the same bd database unless all writers participate in the same lock.

## PlanEpic dynamic contour: live proof

- `tf-planepic-soak3` (`tf-planepic-soak3-mx30ljx5-495b84`) finished `completed`, 12/12 phases done, with `queue-init → epic-context → epic-plan → epic-plan-apply → epic-plan-commit → prepare-slot-0 → leaf-slot-0 → ... → campaign-report`.
- Raw proof: `.pi/taskflows/slots-tf-planepic-soak3/epic-plan-apply.json` records `applied: ["pi-agile-jjn.1"]`; run state shows `prepare-slot-0` selected `pi-agile-jjn.1`; `.pi/taskflows/results/campaign-tf-planepic-soak3.json` is `status: merged`, task `merged: true`, `bdClosed: true`, `needsAttention: null`, `blockers: []`.
- The planner-created leaf added and registered `tests/planepic-autopick.mjs` (marker `PLANEPICK AUTOPICK OK`) in merge `8c4e0e4`; its bd issue was closed by Taskflow MVP.
- Defects found by the two fresh review agents and fixed before the green soak: missing `queue-lock.mjs`, missing untracked-file delivery in `merge.mjs`, missing `filesHint` in static and dynamic `merge`/`diff` phases, untracked files absent from `diff.patch`, unsafe stale-lock reclamation (now fail-closed via a lock directory with per-owner token files), non-atomic `epic-plan-commit` rollback, `needsLeadDecision` ids reaching the queue, stale flow files polluting taskflow discovery, and campaign reports being skipped on failed leaves.
- Final gates after the soak: `npm test` 299/299; fork gate `node D:/tmp/run-retire-sync-gate.mjs` 18/18; `tsc --noEmit -p packages/pi-taskflow/tsconfig.build.json` clean; installed taskflow assets report `up-to-date` with no conflicts; installed skill matches the repo skill; installed `dist` SHA-256 matches the rebuilt fork `dist`.
- TUI improvement was delivered by the `tf-tui-step-detail` campaign as `pi-agile-g2v.1`: the detached widget appends the current flow phase and compact parameters without prompts or secrets.
- Parallelism decision: the review/verification campaign intentionally used `concurrency 1` because its leaves edited the same campaign scripts/tests and shared bd/queue state. The generator supports 1..4 and parallel leaves are safe only when their `Files:` sets do not overlap and no mutable state is shared; future independent leaves can use `concurrency 2..3`. Base-repo phases are serialized by `--mergeLock`, and non-additive conflicts go to `needsAttention` rather than being auto-resolved.

## TUI current-step detail: campaign delivery

- `tf-tui-step-detail` (`tf-tui-step-detail-mx32937j-74de70`) finished `completed` 2/2; `.pi/taskflows/results/campaign-tf-tui-step-detail.json` (in the fork repo) is `status: merged` with task `merged: true`, `bdClosed: true`, `needsAttention: null`, `blockers: []`.
- `pi-agile-g2v.1` added two compact widget lines for running phases: `phase: <flow> -> <phase> [child:<id> cycle:<n>]` when an active child/cycle exists, and `params: agent=... model=... tools=... timeout=...` with placeholders for absent values. Long values are truncated; prompts, tasks and secrets are never printed. Active child definitions take precedence over parent parameters.
- The leaf was driven through three fix cycles: first-pass `contact_supervisor` decision, then a fresh-review cycle that tightened child resolution, then a third cycle that brought the legacy fast-check oracle into the leaf file scope.
- Generator fix: static campaigns now pass `--flowName <saved-leaf-name>` to the leaf generator so `flow.use` matches the generated flow's own `name`; without it cross-repo campaigns failed with `saved flow not found`.
- Final gates after that campaign: fork gate 20/20; fork build clean; rebuilt `dist/detached-view.js` matched the installed dist at that time. The current host-API gate re-verifies all runtime files below; a running Pi session still needs a reload to load a freshly installed dist.

## Public Taskflow host API: readiness snapshot (pi-agile-190)

This is a historical snapshot of the low-level host integration before the current inline launch. Numbers came from local re-runs in the worktree and the Taskflow fork, not from hosted CI.

### `createTaskflowHost` contract

- Installed package exports `pi-taskflow/host` (`package.json` `exports["./host"]` → `dist/host.js`, types `dist/host.d.ts`); source of truth is `packages/pi-taskflow/src/host.ts` in the fork. The plugin's `taskflow` tool delegates its detached spawn and first attach to this facade (`src/index.ts`), so there is one spawn path.
- Factory: `createTaskflowHost(pi, { cwd?, ownership? })`; `ownership` defaults to `"session"`.
- Returned API: `start(runnerScript, contextFile, env) -> ChildProcess`, `attach(runId, ui, { emitResult? })`, `status(runId)`, `wait(runId, intervalMs?)`, `stop(runId)` (detached cancel request), `subscribe(runId, listener)`, `list()`. Wait broker: `emitWaitEvent`, `registerWaitListener`, `waitForEvent(timeoutMs?)`, `bindIntercomWaitEvents(pi, emit)` and `TASKFLOW_WAIT_NAMESPACE = "taskflow-wait"`.
- `ownership: "session"` tracks started children and kills the tree on `session_shutdown`; `ownership: "detached"` unrefs them for long campaigns. The first `attach` emits one `taskflow-run-result`; secondary watchers pass `emitResult: false`. The supervisor bridge is detached-only, and `action=run` without `detach: true` is rejected with an actionable error.

**Historical boundary:** that version of the facade started a runner script with a context file and did not accept trusted inline definitions. Those RPC harnesses replaced `pi-taskflow/host` through a loader hook and proved plugin/RPC wiring, not compatibility with the low-level host. For the later real-host integration, see [Current inline campaign launch](#current-inline-campaign-launch).

### `agile_taskflow` adapter

- `extensions/pi-agile/taskflow-launch.ts` exports `taskflowLaunchTool(pi, { cwd, ui }, hostFactory = createTaskflowHost)`; `extensions/pi-agile/index.ts` registers it as the `agile_taskflow` tool. The default factory imports the real host; tests inject a fake one.
- Input: `flow` (saved flow name), optional `args`, `ownership` (`session` | `detached`), `action` (`start` by default, or `attach` | `status` | `wait` | `stop`), `runId`, `timeoutMs`. `start` forwards `{ flow, args, ownership }`; run-control forwards the required `runId` and optional `timeoutMs`.
- Result: `{ ok: true, result }` or `{ ok: false, error: { message } }`; unknown actions and missing `runId` fail before calling the host. No `child_process` import, no bd mutation, no `process.kill`, no second TUI renderer; an untrusted inline `definition` is not forwarded. `tests/agile-taskflow-launch.test.mjs` covers each delegated field and every error branch with a fake host.

### PI RPC proof (deterministic, no LLM/bd)

- `tests/pi-rpc-taskflow-host.test.mjs` + `tests/fixtures/pi-rpc-taskflow-host.json`: a real Pi CLI child in `--mode rpc` loads the real agile plugin (the tool list contains `agile_taskflow`) and invokes the adapter. Only `pi-taskflow/host` is hook-replaced by a deterministic shim that renders the widget with the **installed** `pi-taskflow/dist/render.js`. Assertions: widget lines equal canonical `renderProgress` output; exactly one `taskflow-run-result` message; run-state and detached-child records exist; `stop` kills the child and no orphan survives. Limitation: the host facade itself is shimmed here — no real host process start is proven.
- `tests/pi-rpc-taskflow-supervisor.test.mjs` + `tests/fixtures/pi-rpc-taskflow-supervisor.json`: the same RPC/plugin setup routes the host boundary to an adapter that delegates to the **installed** `dist/host.js`, `taskflow-core` and `dist/runner.js`. A scripted detached child writes `contact_supervisor`/`need_decision` with `Which token should I return: ALPHA or BETA?`; the RPC parent observes the same `intercom_ask` on the real host wait broker, replies `ALPHA`, and the same child writes `ack.json` and a completed `final.json` with `supervisorToken: ALPHA`. Canonical widget, one terminal result, exactly one detached launch, zero session launches and no orphan are asserted. The host proxy suppresses `sendUserMessage` only to avoid starting an unattended RPC turn. This is a scripted bridge proof, not an LLM worker escalation.
- Both RPC tests are registered in `npm test`; combined local result: **308/308 green**.

### Historical launch handoff

The reference migration replaced a manual Taskflow launch command with a JSON
handoff naming a saved flow. The current path supersedes both: the plugin calls
`host.launch` directly with an inline definition. The separate
`agile_taskflow` tool still accepts user-owned saved flows; it is not the
campaign launcher.

### Final gates for the readiness snapshot

- `npm test`: 308/308 pass (includes both PI RPC tests and the adapter contract tests).
- Fork gate from `D:/tmp/taskflow-upstream`: `node D:/tmp/run-retire-sync-gate.mjs` — TypeScript `--noEmit -p packages/pi-taskflow/tsconfig.build.json` clean, 24/24 targeted tests pass, including `runAgentTask: supervisor opt-in exposes contact_supervisor bridge` and the namespaced wait-tool test.
- Installed `pi-taskflow/dist` and rebuilt fork dist have identical SHA-256 for `index.js`, `runner.js`, `detached-view.js`, `host.js` and `render.js`; no source file is newer than the built dist.
- Owner-only after merge (not done by this worker): rebuild/sync installed dist, sync the skill, verify byte-identical dist, clean git and push.
