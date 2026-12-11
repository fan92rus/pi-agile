# Proposal

## Why

`workspace-prepare.mjs` acquires the cross-process prepare lock with `withLock(prepareLock, fn)` and no `waitMs`, so it falls back to merge-lock's default `WAIT_MS = 300000` ms. After the `git worktree add` timeout was raised to 120 s, one owner's worst-case critical section is `3 * 120000 + (500 + 2000 + 5000) = 367500` ms, so a prepare queued behind a maximally slow owner throws `timed out waiting for merge lock` ~67.5 s before the owner even gives up (found by the group-9 re-verification reviewer, br issue `pi-agile-6ubv`, run `k2eg-93-group9-reverify-mxighd5s-5fc6b0`). The serialization that makes concurrent prepares safe therefore fails exactly in the slow-mount case it was built for.

## What Changes

- In `docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs`: import the existing `worktreeAddTimeoutMs` export from `./preflight.mjs` (no new env parser), compute `const prepareWaitMs = 3 * worktreeAddTimeoutMs() + 7500` before the lock call, and pass it as the third argument `{ waitMs: prepareWaitMs }` of `withLock`. The `3` is `WORKTREE_ADD_ATTEMPTS`; the `7500` ms margin is the sum of `WORKTREE_ADD_BACKOFF_MS` (0.5 + 2 + 5 s). Computing before `withLock` keeps the contract that an invalid `TF_MVP_WORKTREE_TIMEOUT_MS` fails before lock acquisition, because `worktreeAddTimeoutMs()` throws on non-positive-integer values.
- In `tests/workspace-prepare-lock.test.mjs`: add one source-inspection pin test asserting (a) the wait budget derives from `worktreeAddTimeoutMs` as three add attempts plus the 7500 ms backoff margin (import present, formula present, computed before the `withLock` call) and (b) `withLock` receives `waitMs`.
- `merge-lock.mjs` is NOT changed: `WAIT_MS` (300000 ms), `STALE_MS` and `DEFAULT_LOCK_WAIT_MS` stay as they are, because `phase-runner.mjs`, `merge.mjs`, `gates.mjs` and `campaign/integration.mjs` rely on those defaults.
- No behavior change for the serialization itself: prepares remain serialized on the same lock path; only the wait budget widens to cover the owner's worst case.

## Owner decisions (verbatim, from the task assignment)

> change `agile-focus` itself; no separate flow; no human approval phase; planner and reviewer agreement on the OpenSpec change is authoritative; preserve the six phases; no commit, push or close; task-specific path and preservation decisions come only from ``.

Authoritative corrections (verbatim): `reuse the exported worktreeAddTimeoutMs from docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs instead of a new parser; the 7500 ms margin equals the 0.5/2/5 s worktree-add retry backoff; an invalid TF_MVP_WORKTREE_TIMEOUT_MS must still fail before lock acquisition because worktreeAddTimeoutMs throws. Evidence: br issue pi-agile-6ubv, found by the group-9 re-verification reviewer in run k2eg-93-group9-reverify-mxighd5s-5fc6b0.`

Context note: the flow-structure decisions (change `agile-focus` itself, no separate flow, no human approval phase, preserve the six phases) describe the broader `agile-focus` program; this change touches no flow file. The binding constraints here are: no commit, no push, no close; product edits stay inside `docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs` and `tests/workspace-prepare-lock.test.mjs`; `merge-lock.mjs` defaults are preserved.

## Capabilities

### New Capabilities

- None.

### Modified Capabilities

- `isolated-focus-runs`: the existing requirements "Concurrent worktree prepares are serialized" and "Worktree add timeout is 120 s with an env override" fix the lock and the per-attempt timeout but leave the waiter's budget unspecified, so the two interact badly at the defaults. This change ADDS requirements pinning that the prepare lock's wait budget derives from `worktreeAddTimeoutMs` as three attempts plus the 7500 ms backoff margin, that an invalid override fails before lock acquisition, and that the shared lock defaults stay unchanged for the other callers.

## Impact

- Edited product file (the only one): `docs/plans/taskflow-pilot/mvp/scripts/workspace-prepare.mjs` — one import line, one computed constant, one options argument on the existing `withLock` call.
- Edited test file: `tests/workspace-prepare-lock.test.mjs` — one new source-inspection pin test; the two existing behavioral tests are unchanged and must still pass.
- Read-only references, no edits: `docs/plans/taskflow-pilot/mvp/scripts/preflight.mjs` (source of `worktreeAddTimeoutMs`, `WORKTREE_ADD_ATTEMPTS = 3`, `WORKTREE_ADD_BACKOFF_MS = [500, 2000, 5000]`, `WORKTREE_ADD_TIMEOUT_DEFAULT_MS = 120000`), `docs/plans/taskflow-pilot/mvp/scripts/merge-lock.mjs` (must stay untouched), `docs/plans/taskflow-pilot/mvp/scripts/phase-runner.mjs` (dispatches `workspace-prepare` and holds `TF_MVP_MERGE_LOCK` for other phases), `docs/plans/taskflow-pilot/agile-focus-worktree.ts` (def builder invoking the phase).
- Gate: `node --test tests/workspace-prepare-lock.test.mjs` must pass with both existing tests plus the new pin.
- No flow files, no campaign engine, no merge-lock defaults, no git metadata are touched; nothing is committed, pushed or closed by this change.