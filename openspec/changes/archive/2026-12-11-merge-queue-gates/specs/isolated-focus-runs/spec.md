# Spec Delta

## MODIFIED Requirements

### Requirement: Post-merge gate is SHA-bound

The system MUST run the full gate on the exact merged master SHA exactly once per moved-main run, before br close. When the merge did not move main — the merge handoff SHA equals the prepare-time base SHA — the gate phase MUST skip the full gate, record `status: "skipped"` with reason `main-not-moved` in the gate artifact, and succeed without running the gate command. When main moved, the gate MUST run under a gate lock separate from the repository merge lock, retrying the gate command only within a bounded attempt cap.

#### Scenario: Gate passes

- **WHEN** the full gate passes on the verified merge commit of a moved-main run
- **THEN** the boundary may close the issue and the leaf result records that SHA
- **AND** the gate command ran exactly once against that merged SHA

#### Scenario: Gate runs concurrently

- **WHEN** another leaf attempts to merge while the post-merge gate is running
- **THEN** it waits on the same merge lock and cannot change the SHA under the running gate
- **AND** concurrent gate runs against one repository serialize on the gate lock separate from the merge lock

#### Scenario: Gate is skipped when the merge did not move main

- **WHEN** the merge handoff SHA equals the prepare-time base SHA stamped at worktree preparation
- **THEN** the gate command runs zero times, the phase succeeds, and the gate artifact records `status: "skipped"` with reason `main-not-moved`

#### Scenario: Missing base evidence fails safe

- **WHEN** the prepare-time base SHA file is missing or empty when the gate phase runs
- **THEN** the gate phase runs the full gate on the merged SHA instead of skipping

#### Scenario: Bounded retries on a red gate

- **WHEN** the gate command exits non-zero on a moved-main run
- **THEN** the phase retries within a bounded attempt cap of 3 attempts total and then fails naming the gate exit status, keeps the gate log, and writes no success artifact

### Requirement: Issue close stays behind the boundary

The system MUST close the br issue in a dedicated boundary phase only after the merge commit exists, is a real merge commit, is an ancestor of master and the post-merge gate phase succeeded — either gated green on the merged SHA or explicitly skipped because the merge did not move main.

#### Scenario: Valid merge commit

- **WHEN** the verified merge commit satisfies the boundary's shape check
- **THEN** the boundary closes the issue and records the commit in the transition comment

#### Scenario: Missing handoff

- **WHEN** the merge phase did not write a commit handoff
- **THEN** the boundary refuses to close and the run fails without pushing

#### Scenario: Skipped gate still requires a real merge commit

- **WHEN** the gate was skipped because the merge did not move main and the handoff is not a two-parent merge commit
- **THEN** the boundary refuses to close exactly as before, without acquiring the repository merge lock

## ADDED Requirements

### Requirement: br close runs outside the repository merge lock

The system MUST run the br-owner phase without acquiring the repository merge lock: the phase-runner locked-phase set MUST NOT include `br-owner`, br writes MUST rely on br's own storage write-lock for serialization, and the phase's read-only git shape checks MUST remain unchanged.

#### Scenario: br-owner is not a locked phase

- **WHEN** the phase-runner locked-phase set is inspected
- **THEN** `br-owner` is absent while `focus-merge`, `post-merge-gate`, `br-export` and `cleanup` remain locked phases

#### Scenario: br writes serialize on br's own lock

- **WHEN** two br-owner phases run concurrently against one repository
- **THEN** their close writes serialize through br's own storage write-lock, not the repository merge lock

#### Scenario: Read-only checks still gate close

- **WHEN** the handoff is not a valid two-parent merged commit that is an ancestor of master
- **THEN** br-owner refuses to close with the same error as before, without acquiring any lock