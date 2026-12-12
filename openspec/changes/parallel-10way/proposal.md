# Proposal

## Why

The merge-queue-gates change made the gate cheap (fast subset per run, full gate once per moved-main) and took `br-owner` out of the merge lock, but two bottlenecks still block N-way parallelization of `agile-focus-worktree` runs on one repository:

1. **The merge-lock wait budget is hardcoded at 5 minutes.** `phase-runner.mjs` calls `withLock(process.env.TF_MVP_MERGE_LOCK, runPhase)` with no options, so the wait is `WAIT_MS = 5 * 60 * 1000`. The `TF_MVP_TEST_LOCK_WAIT_MS` env var and `parseLockWaitMs` exist in `merge-lock.mjs`, but `phase-runner.mjs` never consulted the variable for the repository merge lock (the baseline already used it for the suite lock in `gates.mjs:21` and `merge.mjs:241`). With N≥3-4 concurrent runs the queue wait exceeds 5 minutes and runs die with `timed out waiting for merge lock`.
2. **A recorded-SHA race in the unlocked worktree phase.** The flow's worktree phase (`workspace-prepare`) runs without the merge lock and calls `prepareWorkspace`, which recorded the base SHA (`rev-parse HEAD`) but then created the worktree from a re-resolved `HEAD`. A concurrent `focus-merge` in another run can move main between those two git calls, leaving `base-sha.txt` pointing at the old SHA while the worktree checks out the new one — the post-merge gate would then compare the wrong base.

Note: an earlier revision of this change also tried to shrink `BASE_REPO_PHASES` (extract `preflight`/`merge-gate`), but that was reverted — both are phases of the legacy `mvp/flow.json` flow (invoked via phase-runner with `TF_MVP_MERGE_LOCK`), and legacy `preflight` (`main()` in `preflight.mjs`) calls `normalizeAfterBrWrite`, which commits `.beads` in the base repo, so it mutates main and must stay locked. The locked-phase set stays `{preflight, merge-gate, merge, focus-merge, post-merge-gate, br-export, cleanup}`.

Fixing bottleneck 1 (wait budget) plus bottleneck 2 (the race) lets the pipeline scale toward the owner's 10-way target.

## Owner decisions (verbatim, authoritative)

- "подумай насчет эфективного распаралеливания" — effective parallelization is the goal.
- "расскажи теперь можно паралелить агресивно?" → answered: moderate (2-3) yes, aggressive (10) no until these two bottlenecks are fixed.
- "заводи задачи и бери в работу" — proceed with the work.

## What Changes

- `docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs`: wire `TF_MVP_TEST_LOCK_WAIT_MS` into the `withLock` call via `parseLockWaitMs`, passing `{ waitMs }`. **Additive**: when the env var is unset the default stays the current 5-minute `WAIT_MS`, so direct invocations and tests keep their existing behavior; the env var overrides the budget when set (it can raise it for N-way runs, or lower it if a smaller value is given).
- `docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs`: create the worktree from the recorded base SHA — `addWorktreeWithRetry` takes `head` and uses `startRef = head || 'HEAD'`, and `acquireWorkspace` passes `head` through — so a concurrent `focus-merge` moving main does not desync `base-sha.txt` from the worktree checkout.
- `tests/preflight-worktree.test.mjs`: a regression test that advances main right before the `worktree add` and requires the worktree to still land on the recorded base SHA (mutation: revert `startRef` to `'HEAD'` → test red).
- `tests/agile-focus-worktree-contract.test.mjs`: pin that `TF_MVP_TEST_LOCK_WAIT_MS` reaches `withLock` (mutation: remove the wiring → test red).

Unchanged by design: `post-merge-gate.mjs`, `focus-merge.mjs`, `merge.mjs`, the def builder, the saved def, the taskflow fork, `vendor/`. `merge-lock.mjs` gains only a one-line `WAIT_MS` export — its **defaults** are unchanged (the "Shared lock defaults stay unchanged" requirement stays true). No new def-level env binding (the lock wait rides the existing `TF_MVP_TEST_LOCK_WAIT_MS`).

## Capabilities

### New Capabilities

_None — this change modifies existing capabilities only._

### Modified Capabilities

- `isolated-focus-runs`: a new requirement makes the merge-lock wait budget configurable via `TF_MVP_TEST_LOCK_WAIT_MS` (additive, default unchanged). The locked-phase set is unchanged.

## Impact

- Code: `docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs` (lock-wait wiring), `docs/plans/taskflow-pilot/mvp/scripts/merge-lock.mjs` (export `WAIT_MS`), `docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs` (race fix).
- Tests: `tests/agile-focus-worktree-contract.test.mjs` (lock-wait wiring pin), `tests/preflight-worktree.test.mjs` (race regression), with `tests/agile-focus-worktree-apply.test.mjs`, `tests/agile-focus-worktree-docs.test.mjs`, `tests/agile-focus-worktree-merge.test.mjs` and `tests/agile-focus-worktree-worktree.test.mjs` as regression neighbors that must stay green.
- No dependency, schema, saved-def or fork changes; no new def-level env binding.
- Scope note: the planner session authors only the OpenSpec artifacts; no product code is written here. Implementation happens downstream per `tasks.md`. No commit, no push, no br close inside this change — the parent/orchestrator handles those.