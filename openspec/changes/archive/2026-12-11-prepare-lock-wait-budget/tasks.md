# Tasks

## 1. Product edit: wait budget in workspace-prepare.mjs

- [x] 1.1 Extend the existing `./preflight.mjs` import in `docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs` to include `worktreeAddTimeoutMs` (no new env parser anywhere in the file). Verify: `grep -n "worktreeAddTimeoutMs" docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs` shows the import line, and `grep -c "TF_MVP_WORKTREE_TIMEOUT_MS" docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs` counts only comment mentions (no parser code).
- [x] 1.2 Add `const prepareWaitMs = 3 * worktreeAddTimeoutMs() + 7500;` between the `prepareLock` line and the `await withLock(...)` call, with a comment naming `WORKTREE_ADD_ATTEMPTS` (3) and `WORKTREE_ADD_BACKOFF_MS` (0.5+2+5 = 7500 ms), and pass `{ waitMs: prepareWaitMs }` as the third argument of `withLock`. Verify: `node --check docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs` exits 0, and the formula's line number is below the `withLock` call's line number.

## 2. Pin test in tests/workspace-prepare-lock.test.mjs

- [x] 2.1 Add one source-inspection `test()` that reads the source of `docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs` and asserts: (a) `worktreeAddTimeoutMs` is imported from `./preflight.mjs`; (b) the wait budget is `3 * worktreeAddTimeoutMs() + 7500` (three add attempts plus the 7500 ms backoff margin); (c) the formula appears BEFORE the `await withLock(` call (budget computed before lock acquisition); (d) the `withLock` call receives `{ waitMs: prepareWaitMs }`. Verify: `node --test --test-name-pattern="wait budget" tests/workspace-prepare-lock.test.mjs` passes (timeout 60 s).

## 3. Gate and scope

- [x] 3.1 Run the full gate `node --test tests/workspace-prepare-lock.test.mjs` (timeout 300 s) and require exactly three passing tests: the two existing behavioral tests plus the new pin. Verify: exit code 0 and `# pass 3` in the TAP summary.
- [x] 3.2 Confirm the edit set: `git status --porcelain` shows changes only under `docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs`, `tests/workspace-prepare-lock.test.mjs` and `openspec/changes/prepare-lock-wait-budget/`, and `git diff --stat -- docs/plans/taskflow-pilot/mvp/scripts/merge-lock.mjs` is empty (merge-lock defaults preserved).

## Workflow follow-up

- Independent reviewer verifies the change against the delta spec (fresh context, own gate run); planner and reviewer agreement on the OpenSpec change is authoritative.
- Per the owner decisions: no commit, no push, no close by the planner; the owner decides publication after review.