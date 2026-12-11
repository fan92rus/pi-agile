# taskflow-pilot-evidence Specification

## Purpose

The taskflow pilot keeps per-run merge-evidence notes under `docs/plans/taskflow-pilot/` that record how a disposable leaf was processed in an isolated worktree, which gate proved it, and how the result merged.

## Requirements

### Requirement: Merge evidence note exists

The repository SHALL contain `docs/plans/taskflow-pilot/dogfood-k2eg-10.md` recording the k2eg.10 dogfood run. The note SHALL state that a disposable br issue (`pi-agile-6rkv`) was processed in the isolated worktree `dogfood-k2eg.10`, that the full unit gate (`npm run test:unit`) passed there, and that the result was merged by a two-parent commit.

#### Scenario: Note present after the run

- **WHEN** the k2eg.10 dogfood run has produced its evidence note
- **THEN** `docs/plans/taskflow-pilot/dogfood-k2eg-10.md` exists and names the disposable br issue, the isolated worktree, the passing unit gate, and the two-parent merge commit

### Requirement: Note length bound

The evidence note SHALL be at most 20 lines.

#### Scenario: Line count within bound

- **WHEN** the note is counted with a line-count command such as `wc -l`
- **THEN** the count is less than or equal to 20

### Requirement: Nested-flow scope preservation

The nested nine-phase flow SHALL NOT commit, push, or close br; those operations belong to the outer phases. Only the evidence note and the OpenSpec change artifacts for slug `dogfood-k2eg-10` may be modified by the run.

#### Scenario: Worktree diff stays within scope

- **WHEN** the nested flow finishes inside worktree `dogfood-k2eg.10`
- **THEN** `git status --porcelain` lists only `docs/plans/taskflow-pilot/dogfood-k2eg-10.md` and `openspec/changes/dogfood-k2eg-10/`, and HEAD is unchanged since the run started