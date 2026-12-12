# isolated-focus-runs Delta

## ADDED Requirements

### Requirement: Merge-lock wait budget is configurable via TF_MVP_TEST_LOCK_WAIT_MS

The system MUST let the repository merge-lock wait budget be raised through `TF_MVP_TEST_LOCK_WAIT_MS` on the pipeline path, and MUST keep the existing 5-minute default when the variable is unset or empty so direct invocations and tests keep their current behavior.

#### Scenario: Env var overrides the budget

- **WHEN** `TF_MVP_TEST_LOCK_WAIT_MS` is a positive integer and a locked phase runs through `phase-runner.mjs`
- **THEN** `withLock` receives that value as its `waitMs` option; the phase retries acquiring the merge lock until that deadline and fails with `timed out waiting for merge lock` if it is not acquired in time

#### Scenario: Env var unset keeps the 5-minute default

- **WHEN** `TF_MVP_TEST_LOCK_WAIT_MS` is unset or empty and a locked phase runs
- **THEN** the wait budget is 300000 ms (the current `WAIT_MS`), unchanged from before this change

#### Scenario: Invalid value fails at phase start

- **WHEN** `TF_MVP_TEST_LOCK_WAIT_MS` is a nonempty value that is not a positive integer and a LOCKED phase (one that acquires the merge lock) runs through `phase-runner.mjs`
- **THEN** the phase fails with an error naming the variable and the raw value, before the merge lock is acquired. `phase-runner.mjs` reads the variable only for locked phases (to build `withLock`'s `waitMs` option); it does not validate it for unlocked phases. A script may still independently validate the same variable for its own separate lock — e.g. `gates.mjs` parses it for the suite lock even though `gates` is not a merge-locked phase — so an invalid value can still be rejected there