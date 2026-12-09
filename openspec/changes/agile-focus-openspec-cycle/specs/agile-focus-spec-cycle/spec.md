# Spec Delta

## Purpose

Defines how the agile-focus taskflow turns one br issue into a reviewed, frozen OpenSpec change and then implements and verifies only that frozen change without a human approval gate.

## ADDED Requirements

### Requirement: Plan authoring produces OpenSpec artifacts

The `plan-author` phase SHALL create or update an OpenSpec change with `proposal.md`, delta specs, `design.md` and `tasks.md`, MUST run strict validation until it is green, and MUST emit a slug plus a content fingerprint of the change. It MUST NOT write product code.

#### Scenario: New change for an issue

- **WHEN** `plan-author` handles an issue without an existing change for it
- **THEN** it creates the change with `openspec new change <slug> --schema spec-driven --json` and writes the four artifact kinds with `openspec instructions <artifact> --change <slug> --json`
- **AND** it emits `FROZEN SPEC: slug=<slug> sha256=<hex> files=<sorted relative paths>` and states that no product code was written

#### Scenario: A change already exists for this issue

- **WHEN** an OpenSpec change for the issue already exists
- **THEN** `plan-author` continues that change instead of creating a second one
- **AND** it MUST NOT create or edit an unrelated in-flight change

### Requirement: Plan review freezes a valid change

The `plan-review` phase SHALL independently run strict validation and status checks, verify requirement/scenario and owner-decision coverage, and MUST record a freeze only on PASS. Any new blocker MUST be backed by a concrete contradiction or failed command output with `path:line` or the command text.

#### Scenario: Review passes

- **WHEN** strict validation, coverage and artifact consistency all hold
- **THEN** `plan-review` writes the freeze record `{valid:true,slug,sha256,files,repo,recordedBy:"plan-review"}` to `openspec-freeze` and the per-issue `freeze.json`
- **AND** it clears `plan.json` blockers and emits a pass verdict with the freeze values

#### Scenario: Review blocks

- **WHEN** a requirement, scenario or owner decision is uncovered or a command fails
- **THEN** `plan-review` writes structured blockers to the blackboard and `plan.json`
- **AND** it clears any stale freeze record before ending with a block verdict

### Requirement: Worker implements only the frozen change

The `work-author` phase SHALL read the freeze, cross-check it against the plan-review result, assert the SHA before work, consume `openspec instructions apply --change <slug> --json`, implement each task in order and assert the SHA again after work. It MUST NOT write under `openspec/changes/<slug>/` or tick tasks.md checkboxes.

#### Scenario: Freeze matches and tasks are implemented

- **WHEN** the freeze is valid and matches the reviewer JSON and the pre-work SHA check exits 0
- **THEN** `work-author` applies every task, runs the full gate and strict validation, and reports every command with pass/fail numbers and task-to-evidence mapping

#### Scenario: Freeze is missing or mismatched

- **WHEN** the freeze is absent, invalid or disagrees with the plan-review result
- **THEN** `work-author` writes a structured work blocker and stops without editing implementation files

#### Scenario: Apply guidance asks to tick a checkbox

- **WHEN** `openspec instructions apply` suggests marking a task as done
- **THEN** `work-author` reports completion in its worker report and blackboard instead of modifying the frozen change directory

### Requirement: Work author saves and verifies the source flow

The `work-author` phase SHALL have the `taskflow` tool whitelisted and SHALL call `taskflow` save with `scope:"user"` and the absolute source `defineFile`, followed by `taskflow` verify, after editing the source flow and skill and before the gates.

#### Scenario: Save and verify succeed

- **WHEN** the source flow and skill have been edited
- **THEN** `work-author` saves the source flow to user scope and verifies it
- **AND** it reports zero verification issues in its worker report

### Requirement: Work review detects drift and reruns gates

The `work-review` phase SHALL treat the freeze SHA as before, check it again after implementation, prove that no frozen artifact changed, independently rerun the full gate and strict validation, and map every apply task to worker evidence. A SHA mismatch, a changed frozen path, an uncovered task or a failed command MUST become a structured blocker.

#### Scenario: Implementation preserves the freeze

- **WHEN** the before/after SHA values match, the frozen change directory has no diff or untracked files, every task has evidence, and both gates are green
- **THEN** `work-review` writes a pass verdict with the SHA values and commands and ends with `VERDICT: PASS`

#### Scenario: Frozen artifact drift

- **WHEN** the after SHA differs from the before SHA or a path under `openspec/changes/<slug>/` was edited or added
- **THEN** `work-review` writes a blocker containing expected/actual values and the drift paths

#### Scenario: Saved flow drift

- **WHEN** the saved user-scope flow JSON differs from the source flow or local `verifyTaskflow` reports an issue
- **THEN** `work-review` writes a blocker with the differing key paths

### Requirement: Owner boundaries remain outside the flow

The flow SHALL keep the six phase ids and MUST NOT add a human approval phase, commit, push, close an issue, or edit another issue's blockers, the backup directory or an unrelated OpenSpec change. Owner-run release sync and installed-copy equality SHALL be reported as post-commit checks, not in-flow gates.

#### Scenario: No approval gate

- **WHEN** a review phase evaluates the implementation
- **THEN** absence of human approval is never a blocker
- **AND** the agent freeze is authoritative

#### Scenario: Owner-run sync

- **WHEN** unit tests check the source skill contract
- **THEN** they do not assert installed-copy equality
- **AND** the owner-run `release.ps1 -Sync -SkipTests` layer 4 proves that equality after commit
