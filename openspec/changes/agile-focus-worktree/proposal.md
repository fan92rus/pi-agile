# Proposal: agile-focus-worktree

## Why

`agile-focus` is the proven single-issue cycle, but it edits the live tree and leaves commit, push and issue close to the operator. `agile_run` owns worktrees, merge locking, campaign integration and br ordering, but its inline leaf engine duplicates the review cycle. The change should make the focus cycle reusable as an isolated stage, then let an agent own conflict decisions while deterministic, locked phases apply the result. The owner explicitly decided: base `agile-focus` stays unchanged; merge is local with opt-in push; any conflict is decided by the merge agent, which may consult the operator through intercom.

## Owner decisions for this implementation round

Owner decisions fixed: implement only OpenSpec tasks 2.1-2.4 for worktree ownership and safety. Base agile-focus stays six-phase, text-only and unchanged; no human approval; planner/reviewer PASS agreement authorizes work. Merge stays local with opt-in push, merge agent owns conflicts, master mutation only in locked script phases. Do not start groups 3-7. Widen files only with a concrete call site or gate requirement. Parent handles commit, push, release sync and br close.

## Focus-only launch amendment (current round)

Owner decision for this leaf, verbatim: "Owner approved a focus-only worktree launch mode now so remaining groups can be developed in parallel. Implement only this leaf. Do not start groups 3-7. Keep the full nine-phase def and the base agile-focus flow unchanged. Use taskflow action=run with detach:true for the wrapper. Parent handles commit, push and br close."

Owner decisions carried into this change: keep the base `agile-focus` flow unchanged; add an additive outer def for isolated worktree runs; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six base phases; no commit, push or close inside either flow.

The full nine-phase definition cannot be launched yet because `focus-merge.mjs` and `post-merge-gate.mjs` do not exist. An additive focus-only definition makes the worktree wrapper useful now: it reuses the group 1/group 2 prepare and nested focus contracts, ends in repo-cwd cleanup, and performs no merge, br, commit, push or issue close. It is emitted as JSON for a detached `taskflow action=run` call; the full nine-phase definition remains the future merge path.

## Worktree-prepare serialization verification (current round)

Owner decision for this leaf, verbatim: "Owner decision 2026-12-09: serialize worktree prepares with a repo-derived cross-process lock and raise the git worktree add timeout default to 120 s; ordinary git calls stay at 30 s. Use vllm-router/qwen4-35b-a3b. Do not touch ReLampa worktrees."

Owner decisions carried into this round, verbatim: "change `agile-focus` itself; no separate flow; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six phases; no commit, push or close; task-specific path and preservation decisions come only from `Owner decision 2026-12-09: serialize worktree prepares with a repo-derived cross-process lock and raise the git worktree add timeout default to 120 s; ordinary git calls stay at 30 s. Use vllm-router/qwen4-35b-a3b. Do not touch ReLampa worktrees.`"

The fix is already committed on main as `b8e631f` ("fix(worktree): serialize focus prepares and raise add timeout"): `workspace-prepare.mjs` wraps `prepareWorkspace` in `withLock` on `<repo>/.git/tf-workspace-prepare.lock`; `WORKTREE_ADD_TIMEOUT_DEFAULT_MS` is 120000 while ordinary git calls stay at `GIT_CALL_TIMEOUT_MS=30000`; `tests/preflight-worktree.test.mjs` pins the new defaults and `tests/workspace-prepare-lock.test.mjs` proves four concurrent prepares never overlap `git worktree add`. This round is verification-only: no new product behavior is requested, no product code is written, and a blocker is reported only if a committed change fails one of the five acceptance criteria (no overlapping adds between concurrent prepares; lock released on success and on `process.exit(1)`; `TF_MVP_WORKTREE_TIMEOUT_MS` still overrides 120000; the focus-only def contract unchanged; the gate command passes).

## Agent decisions and locked application (current round)

Owner decision for this leaf, verbatim: "Owner decision 2026-12-09 step 1: derive TF_MVP_RUN_ID from TASKFLOW_DETACHED_CONTROL_RUN_ID in phase-runner.mjs when no explicit TF_MVP_RUN_ID was passed; keep unknown-run/legacy fallback for non-detached calls. Evidence: live detached env probe at D:/tmp/tf-env-probe.json containing TASKFLOW_DETACHED_CONTROL_RUN_ID=env-probe-mxgecgiu-6466c8. Do not add a runId arg to the pinned def arg table; update the OpenSpec artifacts with this decision."

Owner decisions carried into this round, verbatim: "change `agile-focus` itself; no separate flow; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six phases; no commit, push or close; task-specific path and preservation decisions come only from `Owner decision 2026-12-09 step 1: derive TF_MVP_RUN_ID from TASKFLOW_DETACHED_CONTROL_RUN_ID in phase-runner.mjs when no explicit TF_MVP_RUN_ID was passed; keep unknown-run/legacy fallback for non-detached calls. Evidence: live detached env probe at D:/tmp/tf-env-probe.json containing TASKFLOW_DETACHED_CONTROL_RUN_ID=env-probe-mxgecgiu-6466c8. Do not add a runId arg to the pinned def arg table; update the OpenSpec artifacts with this decision. Reuse prior-stage work: withLock from mvp/scripts/merge-lock.mjs, phase-runner adapter, existing merge.mjs helpers, workspace-prepare/preflight real-git fixtures, focus-only def shape, contract tests and the saved user-scope agile-focus flow. Model vllm-router/qwen4-35b-a3b. Do not touch ReLampa worktrees or the peer worktree .4; do not commit, push or write br inside the flow; planner/reviewer PASS agreement authorizes work. Groups 4-7 and the other br leaves are out of scope."

This round implements only OpenSpec tasks 3.1–3.6: additive named exports on `merge.mjs` with the legacy merge unchanged; the `merge-agent` phase contract with its JSON verdict `{verdict, decisions, commit, conflicts, gates, pushed}`; the six named fixtures under `tests/fixtures/agile-focus-worktree/`; `focus-merge.mjs` and `post-merge-gate.mjs` added to the locked `BASE_REPO_PHASES` set; and the `br-owner`/`br-export` binding tests. Master mutation stays exclusive to the locked script phases; the flow performs no commit, push or br close; the base `agile-focus` six phases stay unchanged; groups 4–7 and the other br leaves are out of scope. The run id is bound by deriving `TF_MVP_RUN_ID` from `TASKFLOW_DETACHED_CONTROL_RUN_ID` in `phase-runner.mjs` — no new def argument.

## What Changes

- Adds an outer flow `agile-focus-worktree` with phases: `worktree-prepare`, `focus`, `merge-agent`, `focus-merge`, `post-merge-gate`, `br-owner`, `br-export`, `report` and `cleanup`. The base flow and its six phases are not copied or edited.
- Adds an additive focus-only export of the same worktree wrapper: a three-phase `worktree-prepare → focus → cleanup` definition that is runnable today through a detached Taskflow run. The full nine-phase definition, base `agile-focus` and groups 3–7 are untouched.
- The merge agent resolves every textual and semantic conflict inside the worktree and records each decision with evidence. It does not mutate master directly or spawn raw `br`; it may use `intercom` to consult the launching session but does not have to wait.
- `focus-merge.mjs` applies the agent's decisions under the existing per-repository merge lock, refuses to apply when master moved after the decision, creates a real two-parent `--no-ff` merge commit and writes the commit handoff for `br-owner.mjs`.
- `post-merge-gate.mjs` reruns the full gate on the verified master commit under the same merge lock, so the verdict is tied to one SHA. `br-owner.mjs` then closes the issue and `br-export.mjs` handles publication.
- A leaf `report` phase keeps the existing campaign result contract (`status`, `merged`, `brClosed`, `commit`) and writes `result.<runId>.json`; cleanup copies it to `repo/.pi/taskflows/results/<taskId>.<runId>.json` before any worktree removal.
- Worktree ownership reuses `preflight.mjs` exports through an additive `prepareWorkspace` helper: `acquireWorkspace`, the `node_modules` junction required for in-worktree gates, `checkDependencyTree` and `base-sha.txt`. Cleanup reuses existing `releaseWorkspace`, which unlinks the junction before `git worktree remove` so a Windows recursive delete cannot empty the base repo's `node_modules`.
- `cleanup.mjs` gains artifact export for `.taskflow-mvp` decision/conflict artifacts and a `TF_MVP_KEEP_WORKTREE=1` failure mode that writes a durable pointer and skips workspace release. On success it exports artifacts, verifies the base dependency tree and releases the workspace; it also removes the `info/exclude` entries added by prepare.
- `br-export.mjs` gains a named env gate `TF_MVP_PUSH`: absent keeps legacy behavior, `0` suppresses push, `1` pushes after the gate. The new path always sets it from its `push` arg, so migrated campaigns default to local and must explicitly opt in — this is the owner's push-opt-in decision, not an accidental behavior change.
- `phase-runner.mjs` adds `focus-merge` and `post-merge-gate` to its locked base-repo phase set. `merge-lock.mjs`, `suite-env.mjs`, hook isolation, operator-WIP stash and dependency-tree checks are reused through additive named exports on `merge.mjs`; its union-only conflict policy and `TF_MVP_FILES_HINT` are not used by the new path.
- Adds an explicit `mergeModel` launch argument validated against the live registry, matching the existing work/review model checks.
- Extends the detached-view failure notice to direct worktree runs; the current watcher only matches `leaf-*` phases. Detached-run restore itself is already flow-name agnostic and is not duplicated.
- Switches `agile_run` per-leaf definitions to the new outer def while preserving `action=plan`, epic snapshot, br dependency ordering, campaign integration, guard and report. The legacy inline leaf engine is removed in a final, separate step only after parity.

## Capabilities

### New Capabilities

- `isolated-focus-runs`: One br issue runs the unchanged focus cycle in a dedicated worktree, then gets an agent-decided, deterministically applied and locally verified merge with opt-in publication.
- `agile-run-orchestration`: Epic campaigns dispatch their leaves through isolated focus runs while preserving dependency order, merge serialization and campaign verdicts.

### Modified Capabilities

None. `openspec/specs/` is empty; this is the first change in this repository's OpenSpec root.

## Impact

- Code: `extensions/pi-agile/campaign.ts` (leaf def switch plus `TF_MVP_KEEP_WORKTREE=1` in the onFail cleanup hook), `extensions/pi-agile/launch.ts` (explicit `mergeModel` validation and direct-run failure cleanup binding), `extensions/pi-agile/index.ts` (failure notice for direct runs), `extensions/pi-agile/taskflow-launch.ts` only if a new launch argument requires it.
- Scripts: new outer-def builder, `workspace-prepare.mjs`, `focus-merge.mjs`, `post-merge-gate.mjs`; additive named exports on `mvp/scripts/merge.mjs` and `preflight.mjs`; `TF_MVP_KEEP_WORKTREE` plus artifact export in `mvp/scripts/cleanup.mjs`; env gate in `mvp/scripts/br-export.mjs`; `focus-merge` and `post-merge-gate` added to the locked phase set in `mvp/scripts/phase-runner.mjs`.
- Reused unchanged as call sites: `mvp/scripts/merge-lock.mjs`, `mvp/scripts/br-owner.mjs`, `mvp/scripts/lib/suite-env.mjs`, `campaign/integration.mjs`, `mvp/scripts/report.mjs`. `campaign/report.mjs` is modified to fold a failed integration into the campaign verdict.
- Docs: `skills/agile-solve/SKILL.md`, `docs/CAMPAIGN.md`, new `docs/plans/taskflow-pilot/agile-focus-worktree.md`.
- Gates: `taskflow verify`, targeted contract tests, `npm run test:unit`, `npm run test:integration`, one br-backed smoke campaign and `release.ps1 -Sync -SkipTests`. Installed-copy equality remains owned by `release.ps1` layer 4.
- Risks: two worktrees in one repo both write `.beads/issues.jsonl`; merges are serialized per repo and br writes go through the one boundary. An agent can resolve a conflict incorrectly; the full gate on master is the backstop, and every resolution must be recorded and exported before cleanup.
