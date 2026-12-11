# br-gates-policy Specification

## Purpose
Defines the policy-file contract behind br's workflow gate engine for pi-agile: which
named gates guard which status transitions, how verdicts are recorded and read back, and
the guarantee that this configuration stays passive — recording verdicts never performs
git operations.

## Requirements

### Requirement: Gate verdicts are accepted only for configured transitions
The system SHALL reject `br gate report` for a gate name that no `workflow.gates` rule
covers for the issue's current status, and SHALL accept and persist a verdict when a rule
exists. The rejection SHALL name the missing rule ("no configured transition from
<status> requires gate <gate>; add a workflow.gates rule").

#### Scenario: Unconfigured gate name is rejected
- **WHEN** `br gate report <id> --gate <name> --provider <name> --status pass` runs against
  an issue whose current status has no `workflow.gates` rule for that gate name
- **THEN** br exits non-zero, prints the "no configured transition ... add a
  workflow.gates rule" error, and records nothing

#### Scenario: Configured gate name roundtrips
- **WHEN** the draft policy is present in the scratch workspace and `br gate report` runs
  with a gate covered by a `workflow.gates` rule
- **THEN** the verdict is recorded, and `br gate list <id>` reads it back showing the gate
  name, provider, status and authorized target

### Requirement: Draft policy enables the required named-gate transitions
The DRAFT policy SHALL define `workflow.gates` rules covering the transitions
open→(plan-pass), open and in_progress→(gate-pass), in_progress→(review-pass), the
authorized move into `merged`, and `merged`→`closed`, and SHALL leave the failure routes
to `blocked` ungated so a failed verdict can always route work to `blocked`.

#### Scenario: Every required gate has a rule
- **WHEN** the draft `policy.yaml` is parsed
- **THEN** each of `plan-pass`, `gate-pass` and `review-pass` appears in at least one
  `workflow.gates` rule, and ungated `blocked` edges exist from `open` and `in_progress`

### Requirement: Proof runs only in a scratch database
All gate roundtrip proof SHALL run against a disposable beads workspace under
`D:/tmp/phnm-scratch`. `pi-agile/.beads/` — in the main checkout and in the worktree —
SHALL remain unmodified.

#### Scenario: Repository beads state is untouched
- **WHEN** the proof completes
- **THEN** `git status` in the worktree shows no changes under `.beads/`, and the scratch
  workspace lives entirely outside the repository

### Requirement: Gate configuration performs no git operations
The workflow policy SHALL be passive configuration read at transition/report time. br
SHALL NOT commit, push, pull, or install hooks as part of reading `policy.yaml` or
recording gate verdicts — the `no_automatic_git_operations` guarantee.

#### Scenario: Guarantee is evidenced in the report
- **WHEN** the research report is read
- **THEN** it quotes the `br capabilities` safety line ("br never commits, pushes, pulls,
  or installs hooks automatically") and its proof transcripts contain no git write
  commands
