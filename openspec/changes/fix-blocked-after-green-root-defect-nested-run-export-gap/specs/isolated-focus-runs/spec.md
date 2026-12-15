# Spec Delta — isolated-focus-runs

## ADDED Requirements

### Requirement: Blocked leaves export verdict and nested-run diagnostics

When the nested flow blocks, cleanup MUST export `<taskId>.<runId>.gate-verdict.json` (byte-identical to the worktree artifact) and `<taskId>.<runId>.runs` into `.pi/taskflows/results`, before worktree release and regardless of `TF_MVP_KEEP_WORKTREE`; absent sources are skipped non-fatally, and a missing `result.json` never suppresses these exports.

#### Scenario: Blocked work-review leaf leaves diagnostics

- **WHEN** a leaf's `work-review` phase blocks or its output fails to parse, no `result.json` exists, and cleanup runs with a bound run id
- **THEN** `.pi/taskflows/results/<taskId>.<runId>.gate-verdict.json` exists and parses as a JSON object with `verdict: "block"`, and `<taskId>.<runId>.runs` contains the nested run state

#### Scenario: Absent sources are skipped, never fatal

- **WHEN** cleanup runs for a leaf whose worktree has no `gate-verdict.json` and no `.pi/taskflows/runs` directory
- **THEN** cleanup logs the skips, exports nothing for those artifacts, and exits successfully

#### Scenario: Regression test pins blocked-leaf export

- **WHEN** the new regression test runs (`node --test` on its file) against a fixture worktree carrying both artifacts with `TF_MVP_RUN_ID` bound
- **THEN** it asserts both results entries exist byte-equal to their sources, and it fails if either export is removed