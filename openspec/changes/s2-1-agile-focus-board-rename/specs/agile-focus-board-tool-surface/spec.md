# Spec Delta

## Purpose

Defines the board-tool name surface of the `agile-focus` flow: the blackboard tool names its four
phase tasks instruct child sessions to use, the names the phase tools whitelists offer, the
saved user-scope copy sync contract, and the test-pin assertions that keep the flow def and its
tests in agreement with the child tool registry.

## ADDED Requirements

### Requirement: Phase tasks name the board tools

The four phase tasks (`plan-author`, `plan-review`, `work-author`, `work-review`) of
`docs/plans/taskflow-pilot/agile-focus.json` SHALL name the blackboard tools `board_read`,
`board_write`, `board_report`, `board_spawn` and SHALL NOT name `ctx_read`, `ctx_write`,
`ctx_report`, `ctx_spawn` as board tools.

#### Scenario: Enforcement sentence names the board tools

- **WHEN** the four phase task strings are scanned for the four old names
- **THEN** `grep -oE 'ctx_(read|write|report|spawn)' docs/plans/taskflow-pilot/agile-focus.json | wc -l` returns 0
- **AND** the enforcement sentence lists `board_read/board_write/board_report/board_spawn`

#### Scenario: board_ occurrence threshold

- **WHEN** `board_` occurrences are counted in the flow
- **THEN** `grep -o 'board_' docs/plans/taskflow-pilot/agile-focus.json | wc -l` returns ≥ 18 (expected 39: `board_read` 18, `board_write` 13, `board_report` 4, `board_spawn` 4)
- **AND** the line-count reading is recorded: literal `grep -c board_` returns 12, because each phase task string is a single physical line (4 task lines + 8 tools-array lines); the ≥18 acceptance threshold is the occurrence count (pre-rename `ctx_read` occurrences = 18 = post-rename `board_read`)

### Requirement: Phase tools whitelists match the child registry

Each of the four agent phases' `tools` arrays SHALL list `board_read` and `board_write` in place
of `ctx_read` and `ctx_write`. The vendored fork registers only the `board_*` names
(`node_modules/pi-taskflow/dist/index.js`: `board_*` ×3/4/3/4, `ctx_*` ×0) and the runner passes
phase tools verbatim as `pi --tools`, silently dropping names the child session does not register
(`pi-agile-6bcq`), so a stale `ctx_*` entry strips blackboard access from the child.

#### Scenario: Whitelists carry the board names

- **WHEN** the four agent phases' `tools` arrays are read
- **THEN** each contains `board_read` and `board_write` and no `ctx_read`/`ctx_write`

#### Scenario: No old board-tool name anywhere in the def

- **WHEN** the whole flow JSON (task strings and tools arrays) is scanned
- **THEN** zero occurrences of `ctx_read`, `ctx_write`, `ctx_report`, `ctx_spawn` remain
- **AND** the unregistered-tool wording naming `ctx_shell`, `ctx_grep`, `ctx_edit` is unchanged

### Requirement: File-read wording stays native read until S4.1

Until the lean-ctx enablement step (`pi-agile-4hm4.8`), the phase tasks SHALL keep naming the
native `read` tool for file contents; `board_read` SHALL be named only for resolving blackboard
keys, never for file reads.

#### Scenario: Tool-choice sentence intact

- **WHEN** the four task strings are scanned for the file-read wording
- **THEN** `grep -o 'read file contents with read' docs/plans/taskflow-pilot/agile-focus.json | wc -l` returns 4
- **AND** the parenthetical names `board_read` as resolving blackboard keys only, not files

### Requirement: Saved user-scope copy is content-equal to the source

After editing the source flow, the worker SHALL sync `~/.pi/agent/taskflows/agile-focus.json`
with the source so the copy is byte-identical and verifies cleanly. Consumers: the
`tests/agile-focus-openspec.test.mjs` content-equality test (reads the homedir copy at gate time),
work-review's saved/source comparison, and live launches resolving the saved flow. Precedent:
br `pi-agile-jrux` (unit gate red on divergence).

#### Scenario: cmp equal

- **WHEN** `cmp docs/plans/taskflow-pilot/agile-focus.json "$HOME/.pi/agent/taskflows/agile-focus.json"` runs after the sync
- **THEN** it exits 0

#### Scenario: Saved copy verifies

- **WHEN** `verifyTaskflow` runs on the saved copy
- **THEN** the result is `{ ok: true, issues: [] }`

### Requirement: Gate-selected pins track the renamed surface

The change-based gate selects 32 test files for this change, including three that assert old
`ctx_*` board-tool names inside the flow; their assertions SHALL be updated to `board_*` names in
this change so the leaf gate (`npm run test:gate`) stays green. Recorded overlap: S2.3
(`pi-agile-4hm4.6`) sweeps the remaining pins; `tests/agile-focus-work-review-artifact.test.mjs`
is absent from S2.3's enumerated list, so the sweep SHALL confirm it.

#### Scenario: Pins assert board names

- **WHEN** `node --test tests/agile-focus-openspec.test.mjs tests/agile-focus-retry-feedback.test.mjs tests/agile-focus-work-review-artifact.test.mjs` runs
- **THEN** every test passes and no assertion names a board-tool `ctx_*`

#### Scenario: Full gate green

- **WHEN** `npm run test:gate` runs over the change's selection
- **THEN** it exits 0 with 0 failures