# Spec Delta

## Purpose

Bind the operator-facing documentation (campaign runbook and agile-solve skill) to the real tool
argument surface of the pi-agile extension, so docs can never again advertise removed or renamed
parameters: a test pin derives every schema argument name from the tool source and requires it to be
mentioned in the docs.

## ADDED Requirements

### Requirement: Docs mention every tool-schema argument name

The test pin SHALL extract every tool-schema argument name registered in
`extensions/pi-agile/index.ts` by source-text parsing (runtime schema import is infeasible:
`@sinclair/typebox` does not resolve from this repo's `node_modules`), and SHALL require every
extracted name to be mentioned in `docs/CAMPAIGN.md` and in `skills/agile-solve/SKILL.md`. Extraction
is the single source of truth: the test MUST NOT carry a hardcoded name list.

#### Scenario: Pin passes on the synced tree

- **WHEN** the full set of extracted argument names (measured at plan time: 26 unique names across
  `agile_run` 17, `agile_taskflow` 7, `agile_campaigns` 7, `agile_status` 2) is mentioned in both
  docs
- **THEN** the pin test exits 0

#### Scenario: Pin fails when a CAMPAIGN.md mention is removed

- **WHEN** one argument name mention (e.g. `mergeApproval`) is removed from `docs/CAMPAIGN.md`
- **THEN** the pin test exits non-zero and names both the missing argument and the file
- **AND** restoring the mention makes the test exit 0 again

#### Scenario: Pin fails when a SKILL.md mention is removed

- **WHEN** one argument name mention (e.g. `sprintTasks`) is removed from `skills/agile-solve/SKILL.md`
- **THEN** the pin test exits non-zero and names both the missing argument and the file
- **AND** restoring the mention makes the test exit 0 again

### Requirement: Whole-word case-sensitive matching over the whole skill file

Argument-name matching SHALL be whole-word and case-sensitive: a name counts only when delimited by
non-identifier boundaries (`(?<![A-Za-z0-9_$])name(?![A-Za-z0-9_$])`). Substring occurrences SHALL
NOT count (`cwds` does not satisfy `cwd`; `workModelsX` does not satisfy `workModels`). The skill-side
check SHALL target the whole `skills/agile-solve/SKILL.md` file, its `## Жёсткие правила` rule block
included; the rule block alone is not the scan unit (measured: it misses 22 of 26 names).

#### Scenario: Substring form does not satisfy the pin

- **WHEN** a doc contains only `cwds` but never the whole word `cwd`
- **THEN** the pin test fails on the missing name `cwd`

#### Scenario: A mention outside the rule block counts

- **WHEN** an argument name is mentioned anywhere in `skills/agile-solve/SKILL.md`, including outside
  the `## Жёсткие правила` section
- **THEN** the pin test counts that mention as coverage for that name

### Requirement: The pin fails on empty extraction (non-vacuity)

When extraction from `extensions/pi-agile/index.ts` yields zero tools or zero argument names, the pin
test SHALL fail instead of passing vacuously. The runnable non-vacuity proof is the coverage-direction
mutation: removing one doc mention turns the pin red, restoring it turns the pin green.

#### Scenario: Empty extraction fails the pin

- **WHEN** the extraction step finds no tool schemas or no argument names (e.g. proven by mutating a
  throwaway copy of the source in the test's own harness)
- **THEN** the pin test exits non-zero with an extraction-failure message

#### Scenario: Coverage mutation is red then green

- **WHEN** one argument-name mention is deleted from a doc and the pin runs, then the mention is
  restored and the pin runs again
- **THEN** the first run exits non-zero and the second run exits 0

### Requirement: Current drift is fixed in the same pass without breaking doc-shape pins

The drift the pin reveals on the pre-fix tree (measured at plan time: 16 missing names in
`docs/CAMPAIGN.md`, 10 in `skills/agile-solve/SKILL.md`) SHALL be fixed by wording-only doc edits in
the same change. The edits SHALL preserve every existing doc-shape pin that reads those files.

#### Scenario: Full unit gate green after the fix

- **WHEN** `npm run test:unit` runs on the tree after the pin and the doc sync are applied
- **THEN** the gate exits 0 with the new pin included

#### Scenario: Preservation subset stays green

- **WHEN** the five doc-reading preservation tests run (`tests/agile-focus-worktree-docs.test.mjs`,
  `tests/agile-focus-worktree-contract.test.mjs`, `tests/agile-focus-openspec.test.mjs`,
  `tests/agile-focus-worktree-push.test.mjs`, `tests/skill-dependency-gate.test.mjs`)
- **THEN** all of them pass (baseline on the pre-fix tree: 53 tests, 53 pass)

#### Scenario: Doc-shape pins hold after the edit

- **WHEN** the doc-sync edits are applied
- **THEN** each doc keeps exactly one plain ```text arg-list block equal to the pinned 15-name
  worktree table
- **AND** the SKILL.md focus-slice headings stay intact with no banned identifiers inside the slice
- **AND** SKILL.md contains no `bd` word, no stale `(11)`/`eleven` counts, and neither doc gains a
  new `D:/tmp` example

### Requirement: The pin is test-only and auto-included by the unit gate

The pin SHALL live under `tests/` only, matching the existing `test:unit` glob at `package.json:63`
(`tests/!(pi-rpc-*).test.mjs`) so no `package.json` change is needed. Product source
(`extensions/`), engine scripts (`docs/plans/taskflow-pilot/mvp/scripts/`), `vendor/` and `.beads`
history SHALL NOT be modified by this change; merge and issue closure remain engine-owned.

#### Scenario: Gate inclusion without package changes

- **WHEN** `npm run test:unit` runs
- **THEN** the new pin test executes as part of the glob, and `package.json` is unchanged in the diff

#### Scenario: Change scope stays inside the allowed paths

- **WHEN** the change set is inspected (`git status --short`)
- **THEN** modified paths are limited to `tests/`, `docs/CAMPAIGN.md`, `skills/agile-solve/SKILL.md`
  and `openspec/changes/docs-drift-pin/`, with no product-code or vendor edits