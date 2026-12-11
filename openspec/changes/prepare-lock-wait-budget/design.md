# Design

## Context

See proposal.md — Why. Current state (verified against the tree on 2026-12-11):

- `docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs` calls `await withLock(prepareLock, async () => {...})` with no options, so merge-lock's `const waitMs = options.waitMs ?? WAIT_MS` falls back to `WAIT_MS = 5 * 60 * 1000 = 300000` ms.
- `preflight.mjs` already exports `worktreeAddTimeoutMs(env = process.env)` (default `WORKTREE_ADD_TIMEOUT_DEFAULT_MS = 120_000`, throws on a non-positive-integer `TF_MVP_WORKTREE_TIMEOUT_MS`) plus `WORKTREE_ADD_ATTEMPTS = 3` and `WORKTREE_ADD_BACKOFF_MS = [500, 2000, 5000]` (sum 7500).
- Worst-case owner critical section: `3 * 120000 + 7500 = 367500` ms; shortfall against the 300000 ms default is 67500 ms (~67.5 s), matching the reported "throws ~67 s before the owner gives up".
- `withLock(lockPath, fn, options)` already validates and applies `options.waitMs`; no change to `merge-lock.mjs` is needed, and its defaults (`WAIT_MS`, `STALE_MS`, `DEFAULT_LOCK_WAIT_MS`) must stay because `phase-runner.mjs` (merge lock, no `waitMs`), `merge.mjs`, `gates.mjs` and `campaign/integration.mjs` rely on them.
- The gate is `node --test tests/workspace-prepare-lock.test.mjs`: two existing behavioral tests (four concurrent prepares never overlap adds; fatal prepare releases the lock) plus the new pin.

## Goals / Non-Goals

**Goals:**

- The prepare lock's wait budget is exactly `3 * worktreeAddTimeoutMs() + 7500`, computed before lock acquisition.
- A source-inspection pin test locks the budget derivation and the `waitMs` hand-off; the gate passes with three tests.
- Product edits stay inside the two task-named files; `merge-lock.mjs` is untouched.

**Non-Goals:**

- No change to the lock algorithm, the lock path, the stale/eviction logic, or any other `withLock` caller.
- No new env parser for `TF_MVP_WORKTREE_TIMEOUT_MS` anywhere in `workspace-prepare.mjs`.
- No behavioral test that waits real lock contention (a 367 s wait is not testable within the gate).

## Decisions

1. **Reuse the existing `worktreeAddTimeoutMs` export; no new parser** (authoritative correction). `workspace-prepare.mjs` already imports from `./preflight.mjs`, so the fix extends that import: `import { prepareWorkspace, releaseWorkspace, worktreeAddTimeoutMs } from './preflight.mjs';`. Alternative rejected: a local `Number(process.env.TF_MVP_WORKTREE_TIMEOUT_MS)` parser — duplicates the validation contract and can drift from `acquireWorkspace`'s own read.
2. **Literal formula `3 * worktreeAddTimeoutMs() + 7500`, not derived from the exported constants.** The task pins the formula verbatim; `3` is `WORKTREE_ADD_ATTEMPTS` and `7500` is `WORKTREE_ADD_BACKOFF_MS.reduce(...)`, documented in the comment next to the constant. Alternative rejected: computing from the exported arrays — same value today, but the task fixes the expression, and the pin test asserts that exact expression.
3. **Compute before `withLock`, at module top level.** `const prepareWaitMs = 3 * worktreeAddTimeoutMs() + 7500;` placed after the `prepareLock` line and before `await withLock(...)`. This preserves "invalid `TF_MVP_WORKTREE_TIMEOUT_MS` fails before lock acquisition": the throw happens during module evaluation, so no lock directory is ever created. Alternative rejected: computing inside the lock callback — that would acquire the lock first, violating the correction.
4. **Pass `{ waitMs: prepareWaitMs }` as `withLock`'s third argument.** `withLock` already validates positive-integer `waitMs`; no merge-lock edit. The call becomes `await withLock(prepareLock, async () => { ... }, { waitMs: prepareWaitMs });`.
5. **Source-inspection pin test, not a behavioral one.** A waiter that must outlast a 367 s owner cannot be tested inside the gate without fake clocks or multi-minute sleeps. The new test reads the source of `workspace-prepare.mjs` with `fs.readFileSync` and asserts: (a) the import brings `worktreeAddTimeoutMs` from `./preflight.mjs`; (b) the formula `3 * worktreeAddTimeoutMs() + 7500` appears; (c) the formula index is BEFORE `await withLock(` (budget computed before acquisition); (d) the `withLock` call receives `{ waitMs: prepareWaitMs }`. One `test()` block, so the gate runs exactly the two existing tests plus the new pin.
6. **Do not touch `merge-lock.mjs` or any other caller.** The preservation rule is enforced by review and by keeping the edit set at two files; the pin test does not assert merge-lock internals (that would pin another file's implementation).

## Risks / Trade-offs

- [Wider budget delays failure reporting when a lock is genuinely stuck] → Stale eviction is unchanged (`STALE_MS = 10 min`, `GRACE_MS = 5 s`); a dead owner's lock is still evicted immediately, so the extra wait only applies to a LIVE slow owner, which is exactly the case that must not be interrupted.
- [Literal `3` and `7500` can drift if `WORKTREE_ADD_ATTEMPTS`/`WORKTREE_ADD_BACKOFF_MS` change] → The comment beside the constant names both exports; changing them is a separate, reviewed change that must re-derive this budget. Accepted per the task's verbatim formula.
- [Pin test is source-level, so a refactor that preserves behavior but rewrites the call shape reds it] → Intended: the task demands this exact pin; the message text names the budget derivation so the fix is mechanical.
- [Existing tests spawn real git worktrees] → Unchanged by this edit; the gate command is fixed by the task (`node --test tests/workspace-prepare-lock.test.mjs`).

## Migration Plan

None — no data, config or deployment. Rollback is a two-file revert (the change touches only `workspace-prepare.mjs` and its test).

## Open Questions

None.