## ADDED Requirements

### Requirement: Detached stage-visibility note exists

The taskflow-pilot documentation SHALL contain `docs/plans/taskflow-pilot/stage-visibility-demo.md` recording that the detached agile-focus-worktree TUI keeps each flow's stages visible while running, including the six nested focus stages.

#### Scenario: Operator reads the pilot note

- **WHEN** an operator opens `docs/plans/taskflow-pilot/stage-visibility-demo.md`
- **THEN** the note states that the detached agile-focus-worktree TUI keeps each flow's stages visible while running
- **AND** the note names all six nested focus stages: `plan-author`, `plan-review`, `work-author`, `work-gates`, `work-review`, `final`

#### Scenario: Note is consistent with the pinned flow contract

- **WHEN** the note's stage list is compared against `BASE_IDS` in `tests/agile-focus-worktree-contract.test.mjs`
- **THEN** the six ids match exactly, in the pinned order

### Requirement: Single-file scope

The change SHALL add exactly one repository file, `docs/plans/taskflow-pilot/stage-visibility-demo.md`, and MUST NOT modify any other repository file; the OpenSpec artifacts of this change are the planning layer, not product files.

#### Scenario: Working tree diff is scoped to the note

- **WHEN** `git status --porcelain` is inspected after implementation
- **THEN** the only added or modified paths are `docs/plans/taskflow-pilot/stage-visibility-demo.md` and files under `openspec/changes/stage-visibility-demo/`

### Requirement: Contract gate stays green

The change SHALL leave the worktree contract gate passing without modification.

#### Scenario: Regression gate is run

- **WHEN** `node --test tests/agile-focus-worktree-contract.test.mjs` is run after the note is added
- **THEN** the run exits 0 with all tests passing