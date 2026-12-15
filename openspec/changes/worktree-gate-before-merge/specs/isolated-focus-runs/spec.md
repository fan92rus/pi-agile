# Spec Delta

## ADDED Requirements

### Requirement: Pre-merge worktree gate runs the full gate command

The isolated worktree run SHALL execute the launch-bound full gate command in the leaf worktree after the focus stage and before the merge decision, as a non-optional phase of the worktree chain. It SHALL run under an explicit timeout, write full output to a worktree log file, and record status, exit code and pass/fail counts in a run artifact readable by the reporting phase before cleanup.

#### Scenario: Green gate

- **WHEN** the gate command exits 0 in the worktree
- **THEN** the gate phase succeeds, the artifact records a pass status with parsed pass/fail counts and the log path, and the run proceeds to the merge decision
- **AND** the executed command is the launch-bound gateCommand arg (`docs/plans/taskflow-pilot/agile-focus-worktree.ts:77`, baked at `extensions/pi-agile/campaign.ts:243`)

#### Scenario: Red gate

- **WHEN** the gate command exits non-zero in the worktree
- **THEN** the gate phase fails, the log file holds the full command output, and the artifact records the failure status with the exit code and parsed counts

#### Scenario: Missing gate command fails safe

- **WHEN** the gate phase runs without a non-empty gate command binding
- **THEN** the phase fails naming the missing binding instead of silently succeeding (precedent: `post-merge-gate.mjs:37-42`)

### Requirement: A red pre-merge gate blocks the merge path

A failing pre-merge gate SHALL abort the run before the merge-decision phase (`merge-agent`, `agile-focus-worktree.ts:116`) and the locked merge application phase (`focus-merge`, `:138`): neither SHALL execute and no merge commit SHALL be created. Script-phase failure is terminal unless the phase is marked `optional` (`taskflow-core` schema default false), so the gate phase SHALL be non-optional; the failure hook (`:204-217`) retains the worktree and gate log for diagnosis.

#### Scenario: Failure blocks focus-merge

- **WHEN** the worktree gate fails on a run
- **THEN** `focus-merge` does not execute, no merge commit lands, and the leaf failure names the gate phase

#### Scenario: Gate position in the chain

- **WHEN** the worktree flow definition is built
- **THEN** the gate phase sits between the focus phase (`agile-focus-worktree.ts:99`) and the merge-decision phase (`:116`) in the dependency chain, so any gate failure precedes all merge activity
- **AND** the serialized definition still contains no base-flow phase id (contract pin `tests/agile-focus-worktree-contract.test.mjs:81`), so the new phase id differs from the nested `work-gates`

### Requirement: Gate numbers reach the decision input and run artifacts

The gate phase output SHALL carry the gate pass/fail numbers, and the merge-decision task input (merge-agent prompt, `agile-focus-worktree.ts:136`) SHALL include the worktree gate output so the merge decision is made with the gate result in view. The run artifact SHALL live at the stable worktree path (mirroring `post-merge-gate.mjs:109,139,170`) and stay readable by the reporting phase (`:179`) before cleanup.

#### Scenario: Decision input carries the numbers

- **WHEN** the merge-decision phase receives its task input
- **THEN** the input includes the worktree gate output with its pass/fail numbers

#### Scenario: Artifact readable for reporting

- **WHEN** the gate phase has completed
- **THEN** the gate artifact exists at the stable worktree path and is readable by the reporting phase

### Requirement: Merge-time gate and base flow stay unchanged

The post-merge gate (`post-merge-gate.mjs`; spec `openspec/specs/isolated-focus-runs/spec.md:173`) SHALL remain the authoritative post-merge check: it keeps running the same gate command on the verified merge commit with its existing SHA-bound skip, lock and retry contract, unchanged by the pre-merge gate. The nested `agile-focus` base flow — `work-gates` phase (`agile-focus.json:165-176`) and the work-review gate input (`:236`) — SHALL stay unmodified; it is owned by another leaf.

#### Scenario: Post-merge gate unchanged

- **WHEN** a run reaches the post-merge gate
- **THEN** the gate's SHA-bound behavior is byte-identical to the existing contract (skip on main-not-moved, lock, bounded retries)

#### Scenario: Base flow content equality holds

- **WHEN** the pre-merge gate is added to the worktree flow
- **THEN** the saved `agile-focus` flow definition stays content-equal to its source (pin `tests/agile-focus-openspec.test.mjs:257`) and its seven-phase list stays unchanged (pin `tests/agile-focus-worktree-launch.test.mjs:217-224`)