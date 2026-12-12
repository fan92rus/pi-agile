# Design

## Context

See proposal.md — Why. Current state (verified against the tree at plan time):

- `phase-runner.mjs:36-39`: `if (BASE_REPO_PHASES.has(phase) && process.env.TF_MVP_MERGE_LOCK) { await withLock(process.env.TF_MVP_MERGE_LOCK, runPhase); } else { await runPhase(); }` — no `options` passed to `withLock`.
- `phase-runner.mjs:34`: `const BASE_REPO_PHASES = new Set(['preflight', 'merge-gate', 'merge', 'focus-merge', 'post-merge-gate', 'br-export', 'cleanup']);`
- `merge-lock.mjs:5`: `const WAIT_MS = 5 * 60 * 1000;` — the default wait `withLock` uses when `options.waitMs` is absent.
- `merge-lock.mjs:10-11`: `LOCK_WAIT_MS_ENV = 'TF_MVP_TEST_LOCK_WAIT_MS'`, `DEFAULT_LOCK_WAIT_MS = 600000`.
- `merge-lock.mjs:18`: `parseLockWaitMs(raw, fallbackMs = DEFAULT_LOCK_WAIT_MS)` — the parser exists, phase-runner never calls it.
- `merge-lock.mjs:110-114`: `withLock(lockPath, fn, options = {})` reads `options.waitMs ?? WAIT_MS`.
- `focus-merge.mjs:87-140`: runs `git branch --show-current`, `git rev-parse refs/heads/<baseBranch>`, then `git merge` in the **base repo** (main) and `git rev-parse HEAD` after — focus-merge mutates main.
- `merge-gate.mjs:34-36`: `git status --porcelain -- .beads/` (read-only) + `git rev-parse <branch>` (read-only) + the fast-gate run — does not mutate main.
- `preflight.mjs:235,365`: `git worktree add -b <branch> <worktree> HEAD` + `git checkout --force -B <branch> <baseSha>` in the **worktree**. Two distinct paths: legacy `preflight.mjs::main` (`:646`) calls `normalizeAfterBrWrite(repo)`, whose `commitBeads` (`lib/br-boundary.mjs:133-174`) stages and commits `.beads` in the base repo — so legacy preflight CAN mutate main and stays merge-locked. The prepare lock (`.git/tf-workspace-prepare.lock`) belongs to the separate `workspace-prepare.mjs:20-26` path (`withLock(prepareLock, ...)`, not the merge lock), which is what the agile-focus-worktree flow's worktree phase runs.
- `br-export.mjs:70`: `git rev-parse HEAD` (read-only) — does not mutate main.
- The archived `merge-queue-gates` design Decision 3 deliberately kept `post-merge-gate` under the merge lock so "another leaf cannot merge while the post-merge gate holds the lock"; `tests/agile-focus-worktree-apply.test.mjs` pins the locked set as the only external parser of the `BASE_REPO_PHASES` literal.

**Scope note:** the planner session authors only the OpenSpec artifacts (this change directory); it does not write product code. Implementation happens downstream per `tasks.md`.

## Goals / Non-Goals

**Goals:**

- The merge-lock wait budget is configurable via `TF_MVP_TEST_LOCK_WAIT_MS`, additive (default unchanged when unset).
- The locked-phase set stays the seven-phase set (`preflight`, `merge-gate`, `merge`, `focus-merge`, `post-merge-gate`, `br-export`, `cleanup`); the extraction was reverted because `preflight` and `merge-gate` are legacy `mvp/flow.json` phases invoked with the merge lock, and legacy `preflight` mutates main via `normalizeAfterBrWrite`.
- The merge-queue-gates invariant "another leaf cannot merge while the post-merge gate holds the lock" stays true (`post-merge-gate` stays locked).

**Non-Goals:**

- No change to `merge-lock.mjs` defaults (the "Shared lock defaults stay unchanged" requirement stays true).
- No change to `post-merge-gate.mjs`, `focus-merge.mjs`, `merge.mjs`, `merge-gate.mjs`, `br-export.mjs`, `cleanup.mjs`. **Exception:** `preflight.mjs` gains the race fix below (`startRef = head || 'HEAD'` in `addWorktreeWithRetry` + the `head` pass-through in `acquireWorkspace`), plus its regression test — needed because the unlocked `workspace-prepare` phase runs concurrently with other runs' `focus-merge`.
- No change to the def builder, the saved def, the taskflow fork, or `vendor/`.
- No new def-level env binding (the lock wait rides the existing `TF_MVP_TEST_LOCK_WAIT_MS`).

## Decisions

1. **Lock-wait wiring is additive.** `phase-runner.mjs` imports `parseLockWaitMs` from `merge-lock.mjs` and calls `withLock(process.env.TF_MVP_MERGE_LOCK, runPhase, { waitMs: parseLockWaitMs(process.env.TF_MVP_TEST_LOCK_WAIT_MS) })`. When `TF_MVP_TEST_LOCK_WAIT_MS` is unset, `parseLockWaitMs(undefined)` returns the `DEFAULT_LOCK_WAIT_MS` fallback (600000 ms) — **but** the current behavior is 5 min (`WAIT_MS`), not 10 min (`DEFAULT_LOCK_WAIT_MS`). To stay additive, pass `parseLockWaitMs(process.env.TF_MVP_TEST_LOCK_WAIT_MS, WAIT_MS)` so the fallback is the current 5-minute `WAIT_MS`, not 600000. This requires exporting `WAIT_MS` from `merge-lock.mjs` (or reading it via a named constant). Alternative considered: hardcode 300000 in phase-runner — rejected; it duplicates the constant and drifts. The additive choice means existing direct invocations and tests keep their 5-minute behavior; the launcher raises the budget by setting the env var.

2. **The locked-phase set is unchanged — the extraction was reverted.** An earlier revision tried to extract `preflight` and `merge-gate` from `BASE_REPO_PHASES`, but that was reverted: both are phases of the legacy `mvp/flow.json` flow, invoked via phase-runner with `TF_MVP_MERGE_LOCK` set, so they are locked phases. Legacy `preflight` (`main()` in `preflight.mjs`) additionally calls `normalizeAfterBrWrite` (`lib/br-boundary.mjs`), which stages and commits `.beads` in the base repo — it mutates main, so it must stay under the merge lock regardless. The agile-focus-worktree flow does not invoke either; its worktree phase runs `workspace-prepare` (prepare lock, not merge lock), already outside `BASE_REPO_PHASES`. So `BASE_REPO_PHASES` stays `{preflight, merge-gate, merge, focus-merge, post-merge-gate, br-export, cleanup}`. The **race fix below is what matters** for parallelism: `workspace-prepare` runs concurrently with other runs' `focus-merge`, which moves main. `post-merge-gate` stays locked (merge-queue-gates Decision 3 invariant). `br-export` and `cleanup` stay locked per the existing "br close runs outside the repository merge lock" requirement's pinned scenario (it names them as locked phases).

   **Race fix (review blocker, `preflight.mjs`):** `prepareWorkspace` records `baseSha = rev-parse HEAD`, then `acquireWorkspace`→`addWorktreeWithRetry` created the worktree from a re-resolved `HEAD`. A concurrent `merge` in another run can move main between those two git calls, leaving `base-sha.txt` pointing at the old SHA while the worktree checks out the new one — the post-merge gate would then compare the wrong base. Fix: `addWorktreeWithRetry` now takes the recorded `head` and creates the worktree from it (`startRef = head || 'HEAD'`), so the stamp and the checkout stay equal even when main moves. `acquireWorkspace` passes `head` through. A regression test in `tests/preflight-worktree.test.mjs` advances main right before the `worktree add` call and requires the worktree HEAD to still equal the recorded base SHA; reverting the fix turns it red.

3. **The apply test's locked-set pin is unchanged (reverted).** Since the extraction was reverted, `tests/agile-focus-worktree-apply.test.mjs` keeps its original seven-phase assertion (`preflight, merge-gate, merge, focus-merge, post-merge-gate, br-export, cleanup`) plus the `br-owner`-absent assertion. The mutation pin (removing `merge` from the set turns the test red) still applies.

4. **The contract test pins the lock-wait wiring (source pin).** `tests/agile-focus-worktree-contract.test.mjs` gains a source-pattern assertion: it matches that `phase-runner.mjs` imports `{ withLock, parseLockWaitMs, WAIT_MS }` from `./merge-lock.mjs` and calls `withLock(process.env.TF_MVP_MERGE_LOCK, runPhase, { waitMs: parseLockWaitMs(process.env.TF_MVP_TEST_LOCK_WAIT_MS, WAIT_MS) })`, and that `DEFAULT_LOCK_WAIT_MS` is not used as the fallback. Mutation: removing the wiring turns the test red.

5. **No toolchain hardcoding.** The lock-wait wiring reads only `TF_MVP_TEST_LOCK_WAIT_MS` (a number) and passes it to `withLock`; no npm/yarn/pnpm literal is introduced. The merge-queue-gates toolchain-agnostic invariant (no runner literals in `phase-runner.mjs`) stays intact — the contract test's source scan still passes.

## Risks / Trade-offs

- [Additive default keeps 5 min when the env var is unset] → accepted: the launcher must set `TF_MVP_TEST_LOCK_WAIT_MS` to raise the budget for N-way runs; direct invocations and tests keep their existing behavior (no regression).
- [The unlocked `workspace-prepare` phase could race with another run's `focus-merge` moving main] → fixed by the race fix in Decision 2: the worktree is created from the recorded base SHA, not a re-resolved HEAD, so a concurrent `focus-merge` moving main does not desync `base-sha.txt` from the worktree checkout. The regression test pins this; reverting the fix turns it red.
- [`post-merge-gate` is the slowest locked phase] → accepted: the merge-queue-gates invariant requires it under the lock; the lock-wait wiring (Decision 1) is what makes the queue survivable at N=10.
- [Field widened beyond phase-runner + two tests] → `merge-lock.mjs` may need to export `WAIT_MS` (Decision 1) so phase-runner can use it as the fallback; this is a one-line export, not a defaults change, so the "Shared lock defaults stay unchanged" requirement stays true.

## Migration Plan

None — no data or saved-def migration. The saved `agile-focus-worktree` def stays valid: the builder is untouched. Rollback = revert the field files (phase-runner, merge-lock export, preflight, contract test, preflight-worktree test); no state to undo.

## Open Questions

None blocking. Decision 1's fallback choice (`WAIT_MS` vs `DEFAULT_LOCK_WAIT_MS`) is the one judgment call — it is stated explicitly so the review cycle can refute it.