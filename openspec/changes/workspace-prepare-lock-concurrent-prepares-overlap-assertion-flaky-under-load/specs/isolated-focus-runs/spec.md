# Spec Delta

## ADDED Requirements

### Requirement: Dependency setup is not queued behind the prepare lock

The system SHALL run each prepare's repo-declared dependency setup (`.taskflow/setup.sh`) outside the workspace-prepare lock hold, so a slow setup in one prepare never delays another prepare's lock acquisition, setup start, or completion. The test contract proving this property SHALL compare causal ordering (each setup starts no earlier than its own prepare's recorded lock release), not wall-clock interval overlap, so it stays deterministic under full-suite load.

#### Scenario: Two concurrent slow setups are each proven to run outside the lock hold

- **GIVEN** a fixture repository whose `.taskflow/setup.sh` stamps a tagged start and end, and two workspace-prepare phases launched concurrently against one base repository
- **WHEN** both prepares succeed and their stamped events are collected (per-tag setup start/end plus a release stamp recorded at the lock boundary for each prepare)
- **THEN** each prepare's setup start is no earlier than that prepare's own lock-release stamp, and every prepare stamped exactly one start and one end under its own tag

#### Scenario: Setup inside the lock hold fails the ordering proof

- **WHEN** dependency setup is moved back inside the lock critical section (the regression the property guards: a slow install queueing every other prepare behind the lock)
- **THEN** the same ordering proof fails for the affected prepare, because the release stamp is recorded only after setup completes and the setup start therefore precedes the release; the failure is deterministic, not timing-dependent

#### Scenario: The proof holds under full-suite load

- **WHEN** the unit suite runs with its full concurrency load, the condition under which the wall-clock overlap version of this check failed intermittently (second worktree-add stretching past the setup window)
- **THEN** the ordering proof still passes, because it compares same-clock causal ordering with no timing margin, and repeated serial runs of the test file all exit 0