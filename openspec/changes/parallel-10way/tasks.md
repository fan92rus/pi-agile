# Tasks

## 1. Lock-wait wiring (additive)

- [x] 1.1 Export `WAIT_MS` from `merge-lock.mjs` (named constant, no defaults change) so `phase-runner.mjs` can use it as the `parseLockWaitMs` fallback.
- [x] 1.2 In `phase-runner.mjs`, import `parseLockWaitMs` and `WAIT_MS`, and change the `withLock` call to `withLock(process.env.TF_MVP_MERGE_LOCK, runPhase, { waitMs: parseLockWaitMs(process.env.TF_MVP_TEST_LOCK_WAIT_MS, WAIT_MS) })`.
- [x] 1.3 Pin in `tests/agile-focus-worktree-contract.test.mjs`: with `TF_MVP_TEST_LOCK_WAIT_MS` set, phase-runner passes that value to `withLock`; with it unset, the fallback is 300000 ms (5 min). Mutation: remove the wiring → test red.

## 2. Locked-phase set unchanged (extraction reverted) + preflight race fix

- [x] 2.1 Keep `BASE_REPO_PHASES` as the seven-phase set `{preflight, merge-gate, merge, focus-merge, post-merge-gate, br-export, cleanup}`. The extraction was reverted: `preflight` and `merge-gate` are phases of the legacy `mvp/flow.json` flow (invoked via phase-runner with `TF_MVP_MERGE_LOCK`), and legacy `preflight` `main()` calls `normalizeAfterBrWrite`, which commits `.beads` in the base repo, so it mutates main and must stay locked.
- [x] 2.2 `tests/agile-focus-worktree-apply.test.mjs` keeps its original seven-phase locked-set assertion plus the `br-owner`-absent assertion. Mutation: remove `merge` from the set → test red.
- [x] 2.3 `preflight.mjs` race fix: `addWorktreeWithRetry` uses `startRef = head || 'HEAD'` instead of re-resolving `HEAD`, and `acquireWorkspace` passes its `head` through. Regression test in `tests/preflight-worktree.test.mjs` exercises `prepareWorkspace` (no explicit `head`) and asserts both `base-sha.txt` and the worktree `HEAD` equal the pre-move SHA. Mutations: revert `startRef` to `'HEAD'` → red; remove `head: baseSha` from the `prepareWorkspace`→`acquireWorkspace` call → red.
- [x] 2.4 Keep the merge-queue-gates invariant: `post-merge-gate` stays locked; the apply test's "another leaf cannot merge while the post-merge gate holds the lock" scenario stays green.

## 3. Verification

- [x] 3.1 `node --test tests/agile-focus-worktree-contract.test.mjs` green (count goes 14 → 15, the new lock-wait test added).
- [x] 3.2 `node --test tests/agile-focus-worktree-apply.test.mjs` green.
- [x] 3.3 Regression neighbors green: `tests/preflight-worktree.test.mjs`, `tests/workspace-boundary.test.mjs`, `tests/agile-focus-worktree-worktree.test.mjs`, `tests/agile-focus-worktree-docs.test.mjs`, `tests/agile-focus-worktree-merge.test.mjs`.
- [x] 3.4 `openspec validate --all --strict --no-interactive --json` all valid.
- [x] 3.5 No toolchain hardcoding: source scan of `phase-runner.mjs` for npm/yarn/pnpm literals stays empty (merge-queue-gates invariant).