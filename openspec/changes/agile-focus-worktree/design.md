# Design

## Context

`agile-focus.json` defines six phases, requires caller-supplied `taskText` as its only requirements source, and its final phase explicitly states that no commit, push or issue close was performed. Plan authorization comes from planner/reviewer PASS agreement on the OpenSpec change; no approval phase or spec-file fingerprint is part of the base flow. It also hardcodes a `D:/tmp` log example in `work-author`, which stays untouched. `agile_run` builds an inline per-leaf def with `buildLeaf` (`extensions/pi-agile/campaign.ts:281`), owns the merge-lock path (`:241`), derives order from br `blocks` (`:39-58`, `:226-235`), keeps merge/br/tail phases for resume (`:291`) and adds integration plus report at `:340-360`. Existing `merge.mjs` is not reusable unchanged for focus leaves: it requires `TF_MVP_FILES_HINT` (`:163`), resolves only marker unions before aborting unresolved conflicts (`:265-300`), and rebases the worktree itself (`:254`). `br-owner.mjs` requires a real merge commit before closing (`:19-25`); `br-export.mjs` pushes whenever a remote exists (`:43`). `campaign/report.mjs:38-69` reads `repo/.pi/taskflows/results/<taskId>.<runId>.json` and requires `status: merged`, `merged: true` and `brClosed: true`; `mvp/scripts/report.mjs:74-95` writes that contract and `mvp/scripts/cleanup.mjs:22-47,67-77` exports it and releases the workspace safely. `preflight.mjs` exports `acquireWorkspace`, `checkDependencyTree`, `dependencyTreeEntries` and `releaseWorkspace` (`:399,87,99,456`) and creates the `node_modules` junction required for in-worktree gates (`:538-562`). Merge serialization lives in `phase-runner.mjs:24-27` through `withLock` from `merge-lock.mjs`. Saved-flow composition appears at `taskflow/packages/pi-taskflow/skills/taskflow/advanced.md:280-281` inside a `flow.repeat` example; the one-shot form is validated by `taskflow verify`. The `cwd: "worktree"` keyword is a throwaway worktree removed when its phase ends (`:310-331`). Model validation probes live at `extensions/pi-agile/launch.ts:308-315`. No Taskflow fork change is needed.

## Goals / Non-Goals

**Goals:**

- Run one caller-supplied task text (typically read from a br issue by the caller) through an isolated worktree with the unchanged, text-only `agile-focus` cycle.
- Let an agent decide every conflict while deterministic, locked phases apply the decision and close/push the result.
- Keep the existing leaf result contract and dependency-safe worktree ownership.
- Turn `agile_run` into an orchestrator over these runs without losing dependency order, merge serialization, campaign integration or the campaign verdict.

**Non-Goals:**

- Editing or copying the base `agile-focus` flow or changing its saved-flow identity and inherited log example.
- Changing the behavior or union-only conflict policy of `merge.mjs`; it gains additive named exports for existing helpers only.
- Letting the merge agent mutate master directly or spawn raw `br`.
- Reimplementing the suite lock, merge lock, hook isolation, br boundary or workspace acquisition/release.
- Making push the default.
- Expanding inner phases inline in the parent TUI; `flow { use }` keeps the sub-flow as one phase. Inline graft is a later amendment if visibility requires it.
- Removing the legacy inline leaf engine in the same commit as the orchestrator switch.

## Authoritative argument contract

Outer args (from `docs/plans/taskflow-pilot/agile-focus-worktree.ts`, pinned by `tests/agile-focus-worktree-contract.test.mjs`):

| Arg | Meaning |
|---|---|
| `issue` | br issue id for the outer merge/br/report bookkeeping only; NOT passed to the nested focus flow |
| `repoCwd` | Absolute repository root where master and the merge lock live |
| `worktreeCwd` | Absolute literal worktree path used as cwd only by `focus`, `merge-agent` and `focus-merge`; bound to the base flow's `issueCwd` |
| `blockerDir` | Absolute blocker mirror path under the worktree, excluded via common git dir |
| `gateCommand` | Launch-bound full gate command: in `focus` it executes with `worktreeCwd`; in `post-merge-gate` the same command executes with `repoCwd` (the base repo) on the verified merged master commit |
| `taskText` | Required caller-supplied requirement text; the nested base flow's only requirements source, bound verbatim |
| `openspecSlug` | OpenSpec change slug bound verbatim to the nested base flow; an empty value lets the base planner derive it from `taskText` |
| `flowSource` | Absolute path to the source `agile-focus.json` used by the nested base flow's save step |
| `planSeed` | Optional authoritative planning seed from prior review and owner decisions; no hard file allowlist |
| `mergeModel` | Explicit model id checked against the live registry before worktree creation |
| `push` | Boolean; default `false`, maps to `TF_MVP_PUSH=0`, `true` maps to `TF_MVP_PUSH=1` |

The nested `flow { use: 'agile-focus' }` binds exactly the seven args declared by the current text-only base flow: `taskText`, `issueCwd` (from `worktreeCwd`), `blockerDir`, `gateCommand`, `openspecSlug`, `flowSource` and `planSeed`. The earlier issue-and-helper argument table is superseded: no issue id, helper path, approval stage or hash-based spec-identity step is passed to the nested flow. Planner/reviewer PASS agreement with `specFiles` is the plan authorization. Every SHA reference remaining in this change means a git commit identity for the locked merge and post-merge gate, never a spec-file fingerprint.

Cwd mapping: `focus`, `merge-agent` and `focus-merge` run with `worktreeCwd`; `post-merge-gate`, `br-owner`, `br-export`, `report` and `cleanup` run with `repoCwd` while receiving the worktree path through env. The outer phases do not share one cwd: the pre-merge gate reads the worktree, the post-merge gate and its `gateCommand` read the base repo at the verified master SHA, and the br/report phases operate on master. The base flow's inherited `D:/tmp` log example is a known, unchanged detail and is not covered by the no-new-hardcoded-path rule.

## Focus-only launch amendment (current leaf)

Owner decision for this leaf, verbatim: "Owner approved a focus-only worktree launch mode now so remaining groups can be developed in parallel. Implement only this leaf. Do not start groups 3-7. Keep the full nine-phase def and the base agile-focus flow unchanged. Use taskflow action=run with detach:true for the wrapper. Parent handles commit, push and br close."

Owner decisions carried into this change: keep the base `agile-focus` flow unchanged; add an additive outer def for isolated worktree runs; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six base phases; no commit, push or close inside either flow.

The full nine-phase builder is not launchable while `focus-merge.mjs` and `post-merge-gate.mjs` are absent. The focus-only mode is therefore an **additive named export** `buildWorktreeFocusDef(input)` in `docs/plans/taskflow-pilot/agile-focus-worktree.ts`. It does not add a mode argument to `buildAgileFocusWorktreeDef`, does not edit that function's returned nine-phase contract, and does not edit `docs/plans/taskflow-pilot/agile-focus.json`. The input has exactly `issue`, `repoCwd`, `worktreeCwd`, `blockerDir`, `gateCommand`, `planSeed`, `openspecSlug`, `taskText` and `flowSource`; `mergeModel` and `push` are absent because no merge or publication phase exists. The returned def is named `agile-focus-worktree-focus-only`, version 1, `concurrency: 1`, `strictInterpolation: true`.

Phase contract (exactly three, chained by `dependsOn`):

1. `worktree-prepare`: `script` phase with `cwd = repoCwd`, invoking `node <phaseRunner> workspace-prepare` with `TF_MVP_TASK_ID={args.issue}`, `TF_MVP_REPO={args.repoCwd}`, `TF_MVP_WORKTREE_CWD={args.worktreeCwd}`, `TF_MVP_BRANCH=tf-focus/<issue>` and `TF_MVP_BLOCKER_DIR={args.blockerDir}`. This is the group 1/group 2 contract unchanged; no merge lock is bound.
2. `focus`: `flow { use: "agile-focus" }` with `cwd = worktreeCwd`, `output: "json"`, `dependsOn: ["worktree-prepare"]`, and exactly the seven current bindings `taskText`, `issueCwd` from `worktreeCwd`, `blockerDir`, `gateCommand`, `openspecSlug`, `flowSource`, `planSeed`. It is composition by reference: no inline `def`, no copied base phase text, no issue id in `with`.
3. `cleanup`: `script` phase with `cwd = repoCwd`, `dependsOn: ["focus"]`, invoking `node <phaseRunner> cleanup` with `TF_MVP_TASK_ID`, `TF_MVP_REPO`, `TF_MVP_WORKTREE_CWD` and `TF_MVP_BRANCH` only.

Forbidden in this mode: `merge-agent`, `focus-merge`, `post-merge-gate`, `br-owner`, `br-export`, `report`, `TF_MVP_MERGE_LOCK`, commit, push, `br close`, `--no-ff` and any merge-model argument. Only `cleanup` may remove the worktree on success; no phase mutates master.

Failure containment reuses the full def's hook verbatim: `hooks.onFail[0]` is a `command` with `timeoutMs: 60000`, running `node <phaseRunner> cleanup` with `TF_MVP_REPO={args.repoCwd}` (the hook itself has no `cwd` field) and `TF_MVP_KEEP_WORKTREE=1`. `TF_MVP_RUN_ID=unknown-run` is **temporary** until run-id binding lands with group 3/P3 `.4`; the source comment and worker report must say so explicitly. The hook does not merge, close or push.

Parent-to-JSON handoff: the builder input is supplied as a JSON file, and this pinned command writes the full definition to a file for `taskflow action=run` with `detach: true` (no phase copying):

```bash
cd D:/Documents/Repositories/pi-agile && node --input-type=module -e "import { readFileSync, writeFileSync } from 'node:fs'; import { buildWorktreeFocusDef } from './docs/plans/taskflow-pilot/agile-focus-worktree.ts'; const input = JSON.parse(readFileSync(process.argv[1], 'utf8')); writeFileSync(process.argv[2], JSON.stringify(buildWorktreeFocusDef(input), null, 2));" D:/tmp/focus-only-input.json D:/tmp/agile-focus-worktree-focus-only.json
```

The parent then calls `taskflow({ action: "run", defineFile: "D:/tmp/agile-focus-worktree-focus-only.json", args: <same nine-value input object>, detach: true })`; `define` with the emitted object is the equivalent inline form. `defineFile` avoids manually pasting phases. The contract test pins the exact `-e` script from this command, executes it with a temporary input file, and requires deep equality with a direct `buildWorktreeFocusDef` call.

Verification for this leaf: `tests/agile-focus-worktree-contract.test.mjs` asserts exactly three phase ids and dependencies, exactly seven nested `with` bindings, cwd split, `strictInterpolation` (including an unbound-ref failure), `validateTaskflow` with only the known saved-flow advisory, `verifyTaskflow` with `ok: true, issues: []`, absence of every banned phase/command, the retention hook and its 60 s cap, and the JSON export command. Targeted tests plus `npm run test:unit` and strict OpenSpec validation are the gates. Alternative rejected: an explicit `mode: "focus-only"` flag on the nine-phase builder — it would widen that builder's contract and require the missing phases to be skipped conditionally.

## Decisions

Owner decisions for this implementation round, verbatim: "Owner decisions fixed: implement only OpenSpec tasks 2.1-2.4 for worktree ownership and safety. Base agile-focus stays six-phase, text-only and unchanged; no human approval; planner/reviewer PASS agreement authorizes work. Merge stays local with opt-in push, merge agent owns conflicts, master mutation only in locked script phases. Do not start groups 3-7. Widen files only with a concrete call site or gate requirement. Parent handles commit, push, release sync and br close."

Owner decision for this amendment, verbatim: "Owner decision: this is an OpenSpec amendment only. Base agile-focus stays text-only with six phases and adversarial plan-review; no human approval, no freeze. Do not start worktree groups 2-7. Builder and contract test are read-only reference unless a gate fails. Parent handles commit, push and br close."

1. **Compose, do not copy.** The outer def uses `{"type":"flow","use":"agile-focus","with":{...}}`. This preserves the single source of truth for plan/work review and keeps the base flow untouched. Alternative considered: `expand` with `expandMode: "graft"` would show inner phases in the parent TUI but needs an inline copy and would drift. Rejected for MVP.
2. **Persistent literal worktree owned by existing boundary.** A new `workspace-prepare.mjs` calls an additive `prepareWorkspace` export on `preflight.mjs` that wraps `acquireWorkspace`, the `node_modules` junction creation, `checkDependencyTree` and `base-sha.txt`. A linked worktree's `.git` is a file, so exclusions go through `git rev-parse --git-path info/exclude`. Cleanup reuses `releaseWorkspace`, which unlinks the junction before `git worktree remove` and checks `assertDependencyTreeIntact` so a Windows recursive delete cannot empty the base repo's `node_modules`. Each outer phase uses a literal absolute cwd chosen by the mapping under the argument table.
3. **Agent decides, scripts apply and report.** Phase order is `worktree-prepare`, `focus`, `merge-agent`, `focus-merge`, `post-merge-gate`, `br-owner`, `br-export`, `report`, `cleanup`. The `merge-agent` phase works inside the worktree, resolves textual and semantic conflicts and writes `.taskflow-mvp/focus-merge-decisions.json` with each resolution and evidence. It does not mutate master. `focus-merge.mjs` consumes that artifact under the repository merge lock, verifies master still equals the recorded base SHA (otherwise `base-moved`, worktree retained), creates a real `--no-ff` merge commit on master and writes `.taskflow-mvp/merge-commit.txt`. It reuses additive named exports from `merge.mjs` for the dependency-tree fingerprint, `.beads` restore, operator-WIP stash and hook-isolated commit; it does not import `TF_MVP_FILES_HINT` handling or `resolveUnionConflicts`. `br-owner.mjs` accepts the env commit over the file handoff, and this priority is pinned by test.
4. **Locked phases have one owner.** `phase-runner.mjs` adds `focus-merge` and `post-merge-gate` to `BASE_REPO_PHASES` alongside `preflight`, `merge-gate`, `merge`, `br-owner`, `br-export` and `cleanup`. Every one of these phases acquires `withLock(process.env.TF_MVP_MERGE_LOCK, ...)` from `merge-lock.mjs`. The lock path remains the one built in `campaign.ts:241`; no agent phase holds a second lock. `post-merge-gate.mjs` runs the full gate on the verified master SHA under this lock, so no other leaf can change it mid-gate.
5. **br close stays at the boundary.** A dedicated `br-owner` script phase reads the commit handoff and closes the issue only when the commit is a real merge commit and an ancestor of master (`br-owner.mjs:19-25`). A dedicated `br-export` phase follows it. Neither is performed by the agent.
6. **Push is a named env gate.** `TF_MVP_PUSH` is absent for direct legacy script callers, `0` for the new path by default and `1` only with `push: true`. `br-export.mjs` gains this gate while keeping behavior unchanged when absent. Because campaigns migrate to the new path, migrated campaigns default to local; this is the owner's explicit push-opt-in decision. Bind `TF_MVP_RUN_ID` in every phase so tail artifacts never use the shared `legacy` name.
7. **Result and evidence survive cleanup.** The new `report` phase invokes `mvp/scripts/report.mjs` with the leaf id and run id, producing `status`, `merged`, `brClosed`, `commit`, both `result.json` and `result.<runId>.json`, and token fields bound from the outer leaf run state via `TF_MVP_FRESH_TOKENS`/`TF_MVP_CACHE_READ_TOKENS`. Success cleanup copies the run-scoped result to `repo/.pi/taskflows/results/<taskId>.<runId>.json`, exports `.taskflow-mvp/focus-merge-decisions.json`, `.taskflow-mvp/merge-conflict.json` and `.taskflow-mvp/merge-resolution.json` to the same results directory, removes prepare-added exclusion entries, verifies the dependency tree and then releases the workspace. `cleanup.mjs` owns writing the durable pointer when `TF_MVP_KEEP_WORKTREE=1` is set; in that mode it skips release while still exporting artifacts.
8. **Failure containment.** A blocked/failed focus stage or red post-merge gate ends the run before br close and before push. `campaign.ts` adds `TF_MVP_KEEP_WORKTREE=1` to its onFail cleanup hook and the direct-run launch path binds the same variable on failure; `cleanup.mjs` then writes the durable pointer and skips release. Diagnostic pointers, blocker artifacts and the worktree are retained. Cleanup on success is idempotent and has an explicit timeout.
9. **Campaign migration is staged.** `buildCampaignDef` keeps its epic snapshot, orderLeaves, outside-blocker notes, merge lock, integration, guard and report phases. `campaign/report.mjs` is no longer unchanged: `writeCampaignReport` folds `integration.ok === false` into `failed` so a red or skipped integration makes the campaign status non-`merged` and names integration in the summary. Its per-leaf inline def becomes the new outer def and remains a `flow` phase (`campaign.ts:333`) with the same `leaf-*` id shape, so the existing failure watcher at `index.ts:49-53` still matches campaign leaves. Direct single-issue runs need a separate failure notice because that watcher only matches `leaf-*` phases, while detached restore is already flow-name agnostic (`taskflow-launch.ts:153-154`). The old `buildLeaf` path stays until parity gates pass; removal is task 7.2.
10. **Model resolution at launch.** `mergeModel` is an explicit argument validated against the live registry as `launch.ts:308-315` already does for work/review models. A missing id stops the launch before worktree creation.
11. **Tests are named with the code.** Each new invariant names its test file or fixture; no verification step relies on an unnamed "targeted test".

## Worktree-prepare serialization verification (current leaf)

Owner decision for this leaf, verbatim: "Owner decision 2026-12-09: serialize worktree prepares with a repo-derived cross-process lock and raise the git worktree add timeout default to 120 s; ordinary git calls stay at 30 s. Use vllm-router/qwen4-35b-a3b. Do not touch ReLampa worktrees."

Owner decisions carried into this change, verbatim: "change `agile-focus` itself; no separate flow; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six phases; no commit, push or close; task-specific path and preservation decisions come only from `Owner decision 2026-12-09: serialize worktree prepares with a repo-derived cross-process lock and raise the git worktree add timeout default to 120 s; ordinary git calls stay at 30 s. Use vllm-router/qwen4-35b-a3b. Do not touch ReLampa worktrees.`"

Committed shape (main @ `b8e631f`):

- `docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs` wraps `prepareWorkspace` in `withLock` (from `merge-lock.mjs`) on `<TF_MVP_REPO>/.git/tf-workspace-prepare.lock`. The lock path is derived from the repo env var, so both the focus-only and nine-phase wrappers share it without adding a token to the pinned worktree-prepare env contract; the fatal path releases a created worktree and calls `process.exit(1)` inside the lock, and `withLock`'s exit handler releases the lock on that path.
- `docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs`: `WORKTREE_ADD_TIMEOUT_DEFAULT_MS = 120_000`, new `GIT_CALL_TIMEOUT_MS = 30_000` as the `spawnGit` default; `worktreeAddTimeoutMs` reads `TF_MVP_WORKTREE_TIMEOUT_MS` once per acquisition (preflight.mjs:407) and the value reaches only the `git worktree add` call as its third argument.
- `tests/preflight-worktree.test.mjs` pins default 120000, empty→default, override 180000, invalid→throws naming the variable, `GIT_CALL_TIMEOUT_MS === 30000`, and the 120 s documenting comment.
- `tests/workspace-prepare-lock.test.mjs` proves four concurrent prepares never overlap `git worktree add` (a post-checkout hook stamps S/E per add; the event order proves mutual exclusion rather than trusting durations) and that a fatal prepare releases the lock for the next run.

Verification design (planner; verification-only — the planner writes no product code):

1. Gate: `node --test tests/workspace-prepare-lock.test.mjs tests/preflight-worktree.test.mjs` → 14 pass, 0 fail, exit 0 (~175 s).
2. Def contract unchanged: `git diff b8e631f^ b8e631f -- docs/plans/taskflow-pilot/agile-focus-worktree.ts tests/agile-focus-worktree-contract.test.mjs` is empty; `node --test tests/agile-focus-worktree-contract.test.mjs` → 13 pass, 0 fail.
3. Timeout override, checked directly by import: default/unset/empty = 120000; `TF_MVP_WORKTREE_TIMEOUT_MS=180000` → 180000; `0` rejected with an error naming the variable; `GIT_CALL_TIMEOUT_MS = 30000`.
4. Falsification in the throwaway copy `D:/tmp/wp-falsify` (scripts tree plus the lock test copied; the scripts tree has no upward imports, so the copy is self-contained):
   - Mutation A — lock path suffixed with `process.pid` (cross-process exclusion removed): the overlap test goes red (`'S' !== 'E'`, interleaved add stamps), exit 1. The mutex is load-bearing and the test is not vacuous.
   - Mutation B — `process.on('exit', release)` removed from `merge-lock.mjs`: the fatal test goes red ("the prepare lock must be released on process.exit(1)"), exit 1. The exit-path release is pinned by a test.
   - Direct probe — a live holder process takes the lock for 12 s; a concurrent prepare is blocked (killed at 6 s, status=null/SIGTERM); after the holder exits the next prepare exits 0. The mutex held against every attempt.
5. Acceptance mapping: (1) overlap test + probe step 2; (2) fatal test + probe step 3 + mutation B; (3) tests T1/T2 + direct import check; (4) empty def diff + contract test; (5) gate exit 0.

No commit, push or br write happens in the worktree; the parent handles commit, push and br close. ReLampa worktrees are untouched.

## Agent decisions and locked application (current round)

Owner decision for this leaf, verbatim: "Owner decision 2026-12-09 step 1: derive TF_MVP_RUN_ID from TASKFLOW_DETACHED_CONTROL_RUN_ID in phase-runner.mjs when no explicit TF_MVP_RUN_ID was passed; keep unknown-run/legacy fallback for non-detached calls. Evidence: live detached env probe at D:/tmp/tf-env-probe.json containing TASKFLOW_DETACHED_CONTROL_RUN_ID=env-probe-mxgecgiu-6466c8. Do not add a runId arg to the pinned def arg table; update the OpenSpec artifacts with this decision."

Owner decisions carried into this round, verbatim: "change `agile-focus` itself; no separate flow; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six phases; no commit, push or close; task-specific path and preservation decisions come only from `Owner decision 2026-12-09 step 1: derive TF_MVP_RUN_ID from TASKFLOW_DETACHED_CONTROL_RUN_ID in phase-runner.mjs when no explicit TF_MVP_RUN_ID was passed; keep unknown-run/legacy fallback for non-detached calls. Evidence: live detached env probe at D:/tmp/tf-env-probe.json containing TASKFLOW_DETACHED_CONTROL_RUN_ID=env-probe-mxgecgiu-6466c8. Do not add a runId arg to the pinned def arg table; update the OpenSpec artifacts with this decision. Reuse prior-stage work: withLock from mvp/scripts/merge-lock.mjs, phase-runner adapter, existing merge.mjs helpers, workspace-prepare/preflight real-git fixtures, focus-only def shape, contract tests and the saved user-scope agile-focus flow. Model vllm-router/qwen4-35b-a3b. Do not touch ReLampa worktrees or the peer worktree .4; do not commit, push or write br inside the flow; planner/reviewer PASS agreement authorizes work. Groups 4-7 and the other br leaves are out of scope."

This round implements only OpenSpec tasks 3.1–3.6. Design of the round:

1. **Additive exports on `merge.mjs`.** The four existing helper groups — the dependency-tree fingerprint (`dependencyTreeEntries`/`assertDependencyTreeIntact` usage), the `.beads` restore, the operator-WIP stash and the hook-isolated commit (`runWithHookIsolation`/`commitInternal`) — are extracted into named exports, and the top-level script body is guarded so importing the module never runs the legacy merge. Legacy behavior when run as `node merge.mjs` is unchanged: `tests/merge-imports.test.mjs`, `tests/merge-operator-wip.test.mjs` and `tests/merge-hook-tolerance.test.mjs` stay green and gain an exact export-surface assertion.
2. **`focus-merge.mjs`.** It imports only those named exports and never uses `TF_MVP_FILES_HINT` or `resolveUnionConflicts`. Contract: read `.taskflow-mvp/base-sha.txt` and `.taskflow-mvp/focus-merge-decisions.json`; fail on a missing, unparseable or malformed decision artifact (invalid-shape fixture) before any mutation; verify the base repo's master branch HEAD equals the recorded base SHA, else fail `base-moved` with master untouched and the worktree retained; apply the agent's recorded resolutions inside the worktree (committing uncommitted resolutions hook-isolated); run under the repository merge lock (`phase-runner` wraps the phase in `withLock(process.env.TF_MVP_MERGE_LOCK, ...)`); create a real `--no-ff` two-parent merge commit on master; write `.taskflow-mvp/merge-commit.txt`. A rebase or fast-forward commit is rejected by `br-owner`'s existing parent-count/ancestor check before close, with the handoff present.
3. **`post-merge-gate.mjs`.** Runs under the same lock: read `.taskflow-mvp/merge-commit.txt`, assert `git -C <gate cwd> rev-parse HEAD` equals that SHA, assert the gate cwd is `repoCwd` and not `worktreeCwd` (refusing to run in the worktree, still on the leaf branch), then execute `TF_MVP_GATE_COMMAND` verbatim with `repoCwd` through `parseCommand` + `suiteEnv` (the same rule `merge.mjs`'s `test()` uses) and pin the verified SHA in the leaf result artifacts.
4. **Locked phase set and run id.** `phase-runner.mjs` adds `focus-merge` and `post-merge-gate` to `BASE_REPO_PHASES` beside the six existing locked phases, so both acquire the one `TF_MVP_MERGE_LOCK` and two authors never mutate master concurrently. Per the owner decision above, `phase-runner.mjs` derives `TF_MVP_RUN_ID` from `TASKFLOW_DETACHED_CONTROL_RUN_ID` when no explicit `TF_MVP_RUN_ID` was passed, keeping the unknown-run/legacy fallback for non-detached calls; no run-id argument is added to the pinned def arg table and the onFail hook keeps its explicit `TF_MVP_RUN_ID=unknown-run` binding.
5. **Merge-agent verdict contract.** The `merge-agent` phase keeps the `bash`, `read`, `write`, `edit`, `intercom`, `contact_supervisor` tools and `model: mergeModel`; its task text names the JSON verdict `{verdict, decisions, commit, conflicts, gates, pushed}` and keeps the rule that an unanswered consultation never stalls or replaces the recorded verdict. The agent's prohibitions are enforced mechanically where possible: `focus-merge`'s base-SHA check fails on direct master mutation (`base-moved`), `br-owner`'s shape check fails on a non-merge commit, the new scripts contain no force push, `reset --hard` or raw `br` call (pinned by source scan in `tests/agile-focus-worktree-merge.test.mjs`), and the def's task text pins the prohibitions and the no-wait consultation rule.
6. **Named fixtures.** `tests/fixtures/agile-focus-worktree/` provides `clean`, `text-conflict`, `semantic-conflict`, `invalid-shape`, `base-moved` and `red-gate` as real-git fixtures; the agent artifact is `.taskflow-mvp/focus-merge-decisions.json` with evidence per resolution; decisions apply only inside the worktree and master stays untouched until `focus-merge` runs; `base-moved` retains the worktree.
7. **br binding.** The `br-owner` and `br-export` phases stay bound with `TF_MVP_TASK_ID`, `TF_MVP_REPO`, `TF_MVP_WORKTREE_CWD`, `TF_MVP_MERGE_LOCK` plus the derived `TF_MVP_RUN_ID` and the commit handoff; `br-owner` refuses close without a handoff and prefers the env commit over the file handoff with the same hash; every `br` write goes through `lib/br-boundary.mjs` — no raw `br` call exists in the new path.

Verification for this round: targeted tests `tests/merge-imports.test.mjs`, `tests/merge-operator-wip.test.mjs`, `tests/merge-hook-tolerance.test.mjs`, `tests/agile-focus-worktree-merge.test.mjs`, `tests/agile-focus-worktree-apply.test.mjs`, `tests/agile-focus-worktree-contract.test.mjs` and `tests/merge-lock.test.mjs`; the full gate `npm run test:unit`; and `openspec validate --all --strict --no-interactive --json`. The planner writes no product code; the worker implements, and the parent commits, pushes and closes br.

## Risks / Trade-offs

- **Sub-flow granularity is collapsed in the parent TUI** → accept for MVP; inner run state stays inspectable by run id, and inline graft is an amendment.
- **`.beads/issues.jsonl` is shared across worktrees** → serialize merge/br phases per repository and route br writes through the one boundary; never commit br dirt from another leaf.
- **Agent conflict resolution can be wrong** → the agent must record each decision with evidence and the full gate must pass on master; a bad decision that still passes the gate is a residual risk accepted by owner decision. Evidence is exported before cleanup.
- **Base can move after a decision** → fail with `base-moved`, keep the worktree and let the operator decide; no silent rebase.
- **Additive exports touch hot scripts** → exports are named only, no control-flow change; existing merge/preflight/cleanup tests must stay green.
- **Worktree retained on failure consumes disk** → the durable pointer names the exact path for inspection or manual removal; a `TF_MVP_KEEP_WORKTREE=1` failure run retains the worktree but MUST still remove only the prepare-added `info/exclude` entries through the common git dir before the durable pointer is written; operator and other-worktree entries stay untouched; success cleanup remains the only automatic worktree removal.
- **Installed hot paths are involved** → after applying this change run `release.ps1 -Sync`; do not hand-edit derived copies.
- **Old and new campaign paths coexist temporarily** → keep `buildLeaf` tests green until parity, then remove it in a separate commit; dual paths are not a permanent design.

## Migration Plan

1. Add the outer def builder with the nine phases; verify with `taskflow verify` that `flow { use }`, strict interpolation, locked phase order and result handoff resolve, and pin that no phase ids from `agile-focus` were copied.
2. Add `prepareWorkspace`, `workspace-prepare.mjs`, common-git-dir exclusion, durable failure pointer and contract tests for absolute paths, base SHA, dependency junction and safe success cleanup.
3. Add additive named exports on `merge.mjs`, `focus-merge.mjs`, `post-merge-gate.mjs` and their locked phase names; prove existing merge behavior unchanged and that the new path excludes the hint/union policy.
4. Add the merge-agent phase, decision artifact, `base-moved` check and post-merge SHA-bound gate; test clean, conflicted and red-gate paths with named fixtures.
5. Add the `report` phase and artifact export in `cleanup.mjs`, including `TF_MVP_KEEP_WORKTREE`; verify campaign report reads a green leaf result and conflict evidence survives success cleanup.
6. Add `TF_MVP_PUSH`, `TF_MVP_RUN_ID` binding and `mergeModel` validation; test absent, `0`, `1` cases and unknown-model refusal.
7. Add direct launch, failure notice, docs and one real single-issue smoke run.
8. Switch `buildCampaignDef` per-leaf defs to the outer def while keeping integration/report/guard; run unit and integration gates plus one br-backed smoke campaign.
9. Update `skills/agile-solve/SKILL.md` and `docs/CAMPAIGN.md`, run release sync, then remove the legacy inline leaf engine as a final separate commit. Rollback: revert the orchestrator switch first, leaving the new flow available but unused; remove retained worktrees only after confirming no detached run references them.

## Open Questions

None. Owner decisions captured in this change: base `agile-focus` unchanged and text-only with six phases and adversarial plan-review; planner/reviewer agreement on the OpenSpec change is authoritative and no human approval phase exists; local merge by default with opt-in push; the merge agent owns conflict decisions with optional intercom consultation; no commit, push or br close inside the flow. This amendment changes only planning text; groups 2–7 are not started.
