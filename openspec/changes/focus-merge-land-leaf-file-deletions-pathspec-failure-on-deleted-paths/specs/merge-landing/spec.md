# Spec Delta

## Purpose

The merge landing pipeline commits a leaf's change set in the leaf worktree and lands it onto the
base branch with a real merge commit. This capability fixes how the pipeline treats every shape of
leaf change — including files the leaf deletes — and how it protects the operator's uncommitted
work when the merge-window suite hangs or fails.

## ADDED Requirements

### Requirement: Deletion-aware staging list
Every per-file staging step of the merge pipeline (the legacy merge body in `merge.mjs` and the
locked focus-merge application in `focus-merge.mjs`) SHALL stage only paths that exist in the
worktree or in the index. A path the leaf deleted and already recorded in a leaf commit SHALL be
excluded from the staging command: per-file staging of a path present in neither the worktree nor
the index fails with `fatal: pathspec ... did not match any files`.

#### Scenario: Committed deletion no longer fails staging
- **WHEN** a fixture leaf worktree deletes a tracked file in a commit and focus-merge runs under
  the merge lock
- **THEN** the phase exits 0 with a FOCUS MERGE OK result and no pathspec error appears in its
  output

#### Scenario: Uncommitted deletion is staged
- **WHEN** a fixture leaf deletes a tracked file without committing it (the path is tracked in the
  index and absent from the worktree)
- **THEN** the staging step records the deletion and the following leaf commit carries it into
  the merge

### Requirement: Deletions land through the branch merge
The pipeline SHALL land a leaf deletion by merging the leaf branch ref: after the merge the
deleted file is absent from the base repository tree and the landing commit is a two-parent merge
commit. Excluding an already-committed deletion from the staging list SHALL NOT drop the deletion
from the landed result.

#### Scenario: Deleted file absent after locked merge
- **WHEN** focus-merge lands a fixture leaf whose change set deletes a tracked file
- **THEN** the base repository HEAD no longer contains that file and the commit handoff names a
  two-parent merge commit

#### Scenario: Legacy direct run lands the deletion
- **WHEN** `merge.mjs` is run directly against a leaf worktree whose committed state deletes a
  tracked file
- **THEN** the run ends with MERGE OK and the deleted file is absent from the base repository tree

### Requirement: Scope classification keeps seeing deletions
The change-set scope classification of the merge pipeline SHALL evaluate deleted paths like any
other changed path; the deletion-aware filtering SHALL apply only at the staging step, not to the
classification input. This keeps an out-of-scope deletion visible to the scope gate.

#### Scenario: Classification input still contains the deleted path
- **WHEN** a fixture leaf deletes a tracked file and the pipeline builds its tracked change list
  from the base SHA
- **THEN** the list handed to change-set classification still contains the deleted path, while the
  list handed to the staging command does not

### Requirement: Legacy suite spawn carries an explicit timeout
The legacy merge suite spawn in `merge.mjs` SHALL run the suite command under an explicit finite
timeout. The timeout SHALL be overridable through a `TF_MVP_*` environment variable for testing,
and its default SHALL satisfy: default suite-lock wait + 2 × suite timeout < 1800000 ms (the merge
phase template budget pinned by `tests/campaign-timeouts.test.mjs`), so the script reaches its own
timeout path before the phase template could kill it.

#### Scenario: Budget inequality holds
- **WHEN** the default suite-lock wait and the default suite timeout are read from the merge
  pipeline sources
- **THEN** their sum with two suite runs stays strictly below 1800000 ms and
  `tests/campaign-timeouts.test.mjs` passes

### Requirement: Suite timeout preserves the operator stash
When the legacy suite spawn times out, the merge phase SHALL fail with an error naming the suite
command and the timeout, exit nonzero, and run the operator-stash restore: the operator's WIP is
returned to the base repository tree, or — if the pop conflicts — it is retained in the stash with
the pointer artifact written. The timeout path SHALL NOT swallow the restore.

#### Scenario: Hanging suite with operator WIP
- **WHEN** `merge.mjs` runs with a suite command that hangs past the timeout override while the
  base repository holds uncommitted operator edits
- **THEN** the run exits nonzero with an error naming the suite command and the timeout, the
  operator edits are present in the base tree afterwards, and the stash list is empty