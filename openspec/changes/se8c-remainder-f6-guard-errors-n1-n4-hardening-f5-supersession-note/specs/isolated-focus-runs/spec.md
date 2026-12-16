## ADDED Requirements

### Requirement: Model-pin guard failures refuse the campaign build

The campaign build MUST NOT pass `workModels`/`reviewerModel` through when the flow-pin guard cannot read or parse its pin source: a guard error (missing or malformed pin file) MUST throw with a diagnostic naming the pin source, and the launch MUST be refused. A guard that cannot parse must never validate nothing and proceed.

#### Scenario: Malformed pin source refuses the build

- **WHEN** the pin source is malformed JSON and models are supplied to the build
- **THEN** the build throws a diagnostic naming the pin source and no campaign def is produced

#### Scenario: Absent pin source refuses the build

- **WHEN** the pin source file is missing when the build runs
- **THEN** the build throws a diagnostic naming the pin source and no campaign def is produced

#### Scenario: Contradiction refusal is unchanged

- **WHEN** the pin source parses and a supplied model contradicts a pinned model
- **THEN** the build refuses with the existing contradiction error naming both model sets

### Requirement: Epic landing proceeds loudly when leaf gate evidence is absent

When no leaf gate evidence for the run exists at landing time, epic-land MUST log a loud warning naming the missing artifacts — the results directory scanned, the expected run-scoped post-merge-gate artifact pattern, and the run id — and MUST still proceed with the landing. Absence of evidence means an export failure; stalling the landing on it is worse.

#### Scenario: No evidence warns by name and lands

- **WHEN** epic-land runs for a run that exported no post-merge-gate artifacts
- **THEN** the output carries a warning naming the results directory and the expected artifact pattern
- **AND** the landing completes successfully (the epic branch merges and the exit status is 0)

#### Scenario: Red evidence still refuses

- **WHEN** a same-run artifact carries a red status
- **THEN** the landing is refused by artifact name and master does not move

### Requirement: Cleanup exports the worktree-gate evidence artifacts

The cleanup evidence export MUST include the worktree-gate artifacts the pre-merge gate writes into the leaf worktree (status JSON and full-output log), exporting both into the repo results dir under the run-scoped names with the same byte-verification as the other evidence artifacts. Absent sources are skipped with a log naming the source, never fatal.

#### Scenario: Worktree-gate artifacts are exported

- **WHEN** cleanup runs on a leaf whose worktree carries the worktree-gate status JSON and log
- **THEN** both are exported into the results dir under run-scoped names and byte-verified against the sources

#### Scenario: Absent worktree-gate artifacts skip with a named source

- **WHEN** the worktree carries no worktree-gate artifacts
- **THEN** cleanup logs the skip naming each absent source and completes without error

### Requirement: The resume gate invariant is wired or removed

The resume decision's "resume must never weaken a gate" invariant MUST NOT remain an unwired claim: either the resume-plan decision is wired into the production resume path and pinned by a test that a weakening input forces a full restart, or the dead claim and its unused export are removed. Dead comments are drift.

#### Scenario: Invariant wired into the production resume path

- **WHEN** the production resume decision runs against a moved base, a foreign or failed gate stamp, or a failing review gate
- **THEN** it forces a full restart, and a test pins that a weakening input cannot resume

#### Scenario: Dead claim removed

- **WHEN** the resume module source is inspected
- **THEN** no unwired gate-weakening claim remains and no unused export carries it

### Requirement: Epic prepare git calls carry explicit bounded timeouts

Every child spawn in epic-prepare MUST carry an explicit bounded timeout: git calls use the per-call git budget, and the worktree-add call uses the worktree-add budget so a legitimate long add is not killed. A spawn that exceeds its budget MUST fail loudly naming the timeout instead of hanging the phase.

#### Scenario: A hanging git call is refused with the timeout named

- **WHEN** a git call in epic-prepare hangs beyond its budget
- **THEN** epic-prepare exits non-zero with an error naming the timeout and the call

#### Scenario: Every spawn carries a timeout

- **WHEN** the epic-prepare source is scanned for child spawns
- **THEN** every spawn carries an explicit timeout option, proven by the bounded-spawn pin

### Requirement: The prepare lock budget documents its supersession

The workspace-prepare lock wait budget MUST keep its existing derivation (three worktree-add attempts plus the retry backoff margin), and the code at the budget site MUST document that the audited zero-margin cascade is superseded, citing the junction-skip fix (0kl5) and the merge-lock budget raise (ljvj) as the evidence that closed it. This change MUST NOT re-raise the budget.

#### Scenario: The budget site cites the superseding evidence

- **WHEN** the prepare-lock budget site is read
- **THEN** the comment cites 0kl5 and ljvj as the evidence that closed the cascade

#### Scenario: The existing budget pins stay green

- **WHEN** the prepare-lock budget pins run
- **THEN** the derivation, import and ordering pins pass unchanged