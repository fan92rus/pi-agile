# Spec Delta

## Purpose

The verification contract that proves a taskflow child spawned the way the runner
spawns it can load the fork dist, pi-fff, and pi-lean-ctx extensions simultaneously
without tool-name conflict, and that `board_read`, `ctx_read`, and `ctx_grep` each
return correct data inside that child.

## ADDED Requirements

### Requirement: The probe spawns the child under the runner contract

The probe SHALL spawn a real pi process that mirrors the taskflow runner's child
invocation: the pi CLI entry resolved as the runner resolves it, `-p` with
`--mode json`, the extensions passed explicitly via `--extension` (fork dist
entry, pi-fff entry, pi-lean-ctx entry), and the environment variables
`PI_TASKFLOW_CTX_DIR` and `PI_TASKFLOW_NODE_ID` set to a probe-owned context
directory and node id.

#### Scenario: Child starts under the contract
- **WHEN** the probe runs to completion
- **THEN** the child process exits 0 and emits a terminal json event

#### Scenario: Context-tree identity is active in the child
- **WHEN** the child is spawned with both `PI_TASKFLOW_CTX_DIR` and `PI_TASKFLOW_NODE_ID`
- **THEN** the fork extension takes its child-identity branch (board tools registered,
  host `taskflow` tool not registered) and `board_read` is callable in the child

### Requirement: The child starts without tool conflict

The probe SHALL assert that the child's combined output (stdout and stderr)
contains no tool-name conflict diagnostic, and that each of the three probe tool
calls (`board_read`, `ctx_read`, `ctx_grep`) executes at least once in the child.

#### Scenario: No conflict diagnostic
- **WHEN** the probe scans the child's stdout and stderr for a conflict diagnostic
  (case-insensitive match on "conflict")
- **THEN** no match is found

#### Scenario: All three tool surfaces execute
- **WHEN** the probe's task directs calls to `board_read`, `ctx_read`, and `ctx_grep`
- **THEN** the parsed json stream records an execution event for each of the three tools

### Requirement: board_read returns the seeded finding

The probe SHALL seed a finding under the child's node via the taskflow-core context
store before the spawn, and SHALL mark the board-read check PASS only when the
child's `board_read` result for that key contains the seeded value.

#### Scenario: Seeded value round-trips
- **WHEN** the probe seeds key `K` with value `V` via `writeFinding` and the child
  calls `board_read` with `K`
- **THEN** the child's reported result contains `V` exactly and the board-read check is PASS

#### Scenario: Missing seed fails the check
- **WHEN** the child's `board_read` result does not contain the seeded value
- **THEN** the board-read check is FAIL and the probe exits non-zero

### Requirement: ctx_read returns file content for a file path

The probe SHALL mark the ctx-read check PASS only when the child's `ctx_read` call
on the materialized fixture file path returns content containing the fixture marker.

#### Scenario: File read round-trips
- **WHEN** the child calls `ctx_read` on the fixture file path
- **THEN** the result contains the fixture marker and the ctx-read check is PASS

### Requirement: ctx_grep finds the needle

The probe SHALL mark the ctx-grep check PASS only when the child's `ctx_grep` call
with the needle pattern returns a result identifying the fixture file.

#### Scenario: Needle found
- **WHEN** the child calls `ctx_grep` with the needle inside the fixture workspace
- **THEN** the result references the fixture file and the ctx-grep check is PASS

### Requirement: The probe result is recorded

The probe SHALL write a machine-readable result record (JSON) listing each check
(child-start, no-conflict, board-read, ctx-read, ctx-grep) with PASS/FAIL, the
child's exit status, the extension paths used, and the run timestamp, and SHALL
exit non-zero when any check fails.

#### Scenario: Record written on success
- **WHEN** the probe completes with all checks PASS
- **THEN** the result record exists, lists all five checks as PASS, and the probe exits 0

#### Scenario: Failure is visible
- **WHEN** any check fails
- **THEN** the record marks that check FAIL and the probe exits non-zero