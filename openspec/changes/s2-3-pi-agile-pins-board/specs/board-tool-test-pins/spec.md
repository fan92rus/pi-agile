# Spec Delta

## Purpose

The contract for the board-tool names the `agile-focus` test pins may assert: the pins must agree
with the child tool registry (the vendored fork registers `board_read` / `board_write` /
`board_report` / `board_spawn`, never `ctx_read` / `ctx_write` / `ctx_report` / `ctx_spawn`), and
the worktree-gate negative guard must keep catching file-read instructions aimed at the
blackboard-only tool under its registered name.

## ADDED Requirements

### Requirement: No test asserts old board-tool names

The test suite SHALL contain no assertion naming `ctx_read`, `ctx_write`, `ctx_report` or
`ctx_spawn` as board tools. Comments naming `ctx_*` as the pre-rename form and the unregistered
lean-ctx names (`ctx_shell`, `ctx_grep`, `ctx_edit`, …) are not board-tool assertions and are
outside the rule.

#### Scenario: Suite-wide sweep is empty

- **WHEN** `grep -rn "ctx_read\|ctx_write\|ctx_report\|ctx_spawn" tests/` runs after the change
- **THEN** it returns no matches (the only pre-change hit was the `worktree-gate:203` guard)

### Requirement: The sweep scope covers the enumerated pin files

The sweep SHALL cover the five enumerated pin files (`tests/agile-focus-openspec.test.mjs`,
`tests/agile-focus-retry-feedback.test.mjs`, `tests/agile-focus-worktree-contract.test.mjs`,
`tests/agile-focus-worktree-gate.test.mjs`, `tests/agile-focus-worktree-merge.test.mjs`) plus the
confirmation that `tests/agile-focus-work-review-artifact.test.mjs` carries none.

#### Scenario: Each enumerated file sweeps empty

- **WHEN** each of the five files is grepped for the four old board-tool names
- **THEN** each grep returns no matches

#### Scenario: work-review-artifact confirmation

- **WHEN** `grep -c "ctx_" tests/agile-focus-work-review-artifact.test.mjs` runs
- **THEN** it returns 0

### Requirement: The worktree-gate regression guard names the registered board tool

The guard at `tests/agile-focus-worktree-gate.test.mjs:203` SHALL name `board_read` (the name the
vendored fork registers) instead of `ctx_read`: the negative guard anchors the regression shape
`read file contents with board_read` (the old `/ctx_read instead of read/` pattern matched no
natural phrasing — the def sentence contains no "instead of read"), and the positive assertion
pins the def's real tool-choice sentence `read file contents with read`.

#### Scenario: Guard carries the registered name

- **WHEN** `grep -n "read file contents with board_read" tests/agile-focus-worktree-gate.test.mjs`,
  `grep -n "read file contents with read" tests/agile-focus-worktree-gate.test.mjs` and
  `grep -n "ctx_read" tests/agile-focus-worktree-gate.test.mjs` run
- **THEN** the first two return the negative and positive guard lines and the third returns no
  matches

#### Scenario: Guard passes against the current def

- **WHEN** `node --test tests/agile-focus-worktree-gate.test.mjs` runs
- **THEN** it exits 0 (the def's tool-choice sentence reads "read file contents with read (the
  child board_read only resolves blackboard keys, it cannot open files)", so the negative pattern
  does not match and the positive pattern does)

#### Scenario: Guard fails on the regressed def (mutation, not tautology)

- **WHEN** the tool-choice sentence at `docs/plans/taskflow-pilot/agile-focus-worktree.ts:148` is
  rewritten in a throwaway copy of the repository to route file reads through the board tool (e.g.
  "read file contents with board_read …") and `node --test tests/agile-focus-worktree-gate.test.mjs`
  runs inside that copy
- **THEN** the test exits non-zero (red), proving the guard catches the regression it pins; the live
  tree is not modified

### Requirement: Already-moved pins are verified, not rewritten

The four pin files already moved by S2.1 (`agile-focus-openspec`, `agile-focus-retry-feedback`) and
S2.2 (`agile-focus-worktree-contract`, `agile-focus-worktree-merge`) SHALL be verified to carry
`board_*` board-tool assertions and zero old-name assertions; the change SHALL NOT rewrite them.

#### Scenario: Enumerated files assert board names

- **WHEN** the four files are grepped for the four old board-tool names
- **THEN** each returns no matches, and each contains `board_` board-tool names in its assertions
  (`board_read('plan-blockers')` / `board_read('work-blockers')` / `board_read` in tools arrays)

### Requirement: The leaf gate is green

The change's leaf gate SHALL pass: `npm run test:gate` exits 0 with 0 failures. The change-based
selector picks `tests/agile-focus-worktree-gate.test.mjs` (seed) and `tests/gate-select.test.mjs`
(reverse edge) for a change touching the worktree-gate pin.

#### Scenario: Full gate green

- **WHEN** `npm run test:gate` runs over the change's selection
- **THEN** it exits 0 with 0 failures