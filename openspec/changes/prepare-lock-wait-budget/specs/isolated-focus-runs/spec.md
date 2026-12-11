# Spec Delta

## ADDED Requirements

### Requirement: Prepare lock wait budget covers the owner's worst case

The workspace-prepare lock wait budget SHALL be derived from the worktree-add timeout as three add attempts plus the 7500 ms retry-backoff margin (`3 * worktreeAddTimeoutMs() + 7500`), so a prepare queued behind a maximally slow owner never times out before that owner releases the lock.

#### Scenario: Default budget covers the default worst case

- **WHEN** `TF_MVP_WORKTREE_TIMEOUT_MS` is unset or empty and a prepare queues behind an owner running its worst-case critical section
- **THEN** the waiter's budget is `3 * 120000 + 7500 = 367500` ms, which is greater than or equal to the owner's worst case of 367500 ms, and the waiter does not throw `timed out waiting for merge lock` before the owner gives up

#### Scenario: Override scales the budget with the add timeout

- **WHEN** `TF_MVP_WORKTREE_TIMEOUT_MS` is a positive integer other than the default
- **THEN** the wait budget equals three times that value plus 7500 ms

### Requirement: Invalid worktree timeout fails before lock acquisition

An invalid `TF_MVP_WORKTREE_TIMEOUT_MS` SHALL fail before the prepare lock is acquired, because the wait budget is computed from `worktreeAddTimeoutMs` before the lock call and that function throws on a non-positive-integer value.

#### Scenario: Non-positive-integer override creates no lock

- **WHEN** a workspace-prepare phase runs with `TF_MVP_WORKTREE_TIMEOUT_MS` set to a non-integer or non-positive value
- **THEN** the phase fails with an error naming the variable and the prepare lock directory under the base repository's `.git` directory is never created

### Requirement: Shared lock defaults stay unchanged for the other callers

The system MUST NOT change the default wait budget or the lock-wait constants of the shared merge lock (`merge-lock.mjs`), so callers that do not pass `waitMs` — notably `phase-runner.mjs` on `TF_MVP_MERGE_LOCK` — keep their existing wait behavior.

#### Scenario: Merge-lock default untouched

- **WHEN** the repository tree is inspected after this change
- **THEN** `merge-lock.mjs` still defines its default wait as `5 * 60 * 1000` ms and `DEFAULT_LOCK_WAIT_MS` as `600000` ms, unchanged from before this change