# Spec Delta

## ADDED Requirements

### Requirement: Post-merge gate diffs failures against a recorded baseline

When the post-merge gate command exits non-zero on a moved-main run, the system MUST compare the failing test-name set parsed from its output against the repository's committed baseline file `.taskflow/gate-baseline.json`, and MUST fail only when the current failure set contains a name absent from that baseline. The success path (exit 0) and the skipped main-not-moved path MUST be unchanged.

#### Scenario: Known failures pass against the baseline

- **WHEN** the gate command exits non-zero emitting only failing test names listed in `.taskflow/gate-baseline.json`
- **THEN** the phase succeeds, and the failure names are recorded as known failures in the phase output/artifact evidence

#### Scenario: A new failure name fails the gate

- **WHEN** the gate command emits a failing test name absent from `.taskflow/gate-baseline.json`
- **THEN** the phase fails naming the new test, keeps the gate log, and writes no success artifact

#### Scenario: Green gate and skip path unaffected

- **WHEN** the gate command exits zero, or the merge did not move main
- **THEN** the outcome is unchanged: `status: "ok"` artifact on green, `status: "skipped"` with reason `main-not-moved` without running the gate command

### Requirement: Missing baseline keeps strict behavior and refresh is documented

When `.taskflow/gate-baseline.json` is absent or unreadable, the post-merge gate phase MUST keep the strict old behavior: any gate failure fails the phase with no name-set comparison. The refresh/update command for regenerating the baseline MUST be documented next to the repository baseline (`docs/CAMPAIGN.md` line or README section).

#### Scenario: Missing baseline keeps strict any-failure behavior

- **WHEN** `.taskflow/gate-baseline.json` does not exist in the repository and the gate command exits non-zero for any reason
- **THEN** the phase fails exactly as before the baseline feature (no name-set comparison is attempted)