# agile-run-orchestration — delta

## ADDED Requirements

### Requirement: Single-task launches run one br task without campaign orchestration

The system MUST accept an optional `tasks` array of br issue ids on the `agile_run` launch schema beside `epic` and MUST route a tasks-mode launch through the existing `buildCampaignDef` tasks branch: one isolated worktree-backed leaf per id, no epic branch or epic lock, no `epic-prepare`/`epic-land` phases, no sprints and no epic close. `tasks` MUST NOT repurpose or replace `epic`.

#### Scenario: Single open leaf is launched directly

- **WHEN** `agile_run action=start` is called with `tasks: ["<id>"]` for an open br leaf
- **THEN** the launched definition contains exactly one leaf phase for `<id>` and no epic phases
- **AND** the launch reports `leafIds: ["<id>"]`
- **AND** the campaign completion criterion is that leaf's own merge commit and br close

#### Scenario: A single leaf does not pretend to be parallel

- **WHEN** a tasks-mode launch omits `maxParallel`
- **THEN** the definition's concurrency is 1, so a task without a `Files:` hint is a legal selection

#### Scenario: Non-leaf or closed selection

- **WHEN** `tasks` contains an id that has children of its own
- **THEN** that id is skipped with the note `skipped <id>: not a leaf`
- **AND** when no eligible open leaf remains the launch fails with `has no eligible open br leaves`
- **AND** a closed id is routed to the closed set exactly as the builder already does

#### Scenario: Tasks-mode dry-run is refused instead of simulated

- **WHEN** `agile_run action=plan` is called with `tasks`
- **THEN** the call fails with an explicit message stating that the dry-run snapshot is epic-only

### Requirement: Launch selector is exactly one of epic or tasks

`agile_run` MUST require exactly one selector of `epic` or `tasks` and MUST fail, before any run is created, when both or neither is provided. The failure MUST name the contract so a caller can correct the call without reading the source.

#### Scenario: Two selectors

- **WHEN** `agile_run` is called with both `epic` and `tasks`
- **THEN** the launch fails naming the `epic`/`tasks` contract before any br read and before the Taskflow host launch

#### Scenario: No selector

- **WHEN** `agile_run` is called with neither `epic` nor `tasks`
- **THEN** the launch fails with the same contract error

### Requirement: Epic launches stay unchanged by the task path

The system MUST keep every `epic` launch behavior exactly as before this change: the epic branch and epic lock, the `epic-prepare`/`epic-land` phases, the existing notes and the campaign verdict. Only an explicit `tasks` selection MUST take the task path.

#### Scenario: Epic launch is unchanged

- **WHEN** `agile_run action=start` is called with `epic`
- **THEN** the campaign keeps its epic branch, epic lock, `epic-prepare`/`epic-land` phases and existing notes
