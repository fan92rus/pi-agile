# Spec Delta

## Purpose

Defines how the agile-focus taskflow turns one br issue into a reviewed, frozen OpenSpec change and then implements and verifies only that frozen change without a human approval gate, with an issue-derived slug and portable paths.

## ADDED Requirements

### Requirement: Plan authoring produces OpenSpec artifacts

The `plan-author` phase SHALL create or update an OpenSpec change with `proposal.md`, delta specs, `design.md` and `tasks.md`, MUST derive `<slug>` from `{args.openspecSlug}` when supplied and otherwise from `{args.issue}`, MUST run strict validation until it is green, and MUST emit a slug plus a content fingerprint of the change. It MUST NOT write product code. A fixed slug is never the default; `agile-focus-openspec-cycle` is only an example of a previously frozen change.

#### Scenario: New change for an issue

- **WHEN** `plan-author` handles an issue without an existing change for it
- **THEN** it derives `<slug>` from the issue id (lowercase, runs outside `[a-z0-9]` replaced by `-`, trimmed) or from an explicit `openspecSlug` argument, creates the change with `openspec new change <slug> --schema spec-driven --json` and writes the four artifact kinds with `openspec instructions <artifact> --change <slug> --json`
- **AND** it emits `FROZEN SPEC: slug=<slug> sha256=<hex> files=<sorted relative paths>` and states that no product code was written

#### Scenario: A change already exists for this issue

- **WHEN** an OpenSpec change for the issue already exists
- **THEN** `plan-author` continues that change instead of creating a second one
- **AND** it MUST NOT create or edit an unrelated in-flight change

#### Scenario: Two issues derive two slugs

- **WHEN** the generic prompt is rendered for two different issue ids with no `openspecSlug` override
- **THEN** the derived slugs are different and the regression test proves the difference from the rendered prompts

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

The `work-author` phase SHALL have the `taskflow` tool whitelisted and SHALL call `taskflow` save with `scope:"user"` and a `defineFile` derived from an explicit `flowSource` argument or a documented repo-relative source path, followed by `taskflow` verify, after editing the source flow and skill and before the gates. No machine-specific absolute path SHALL be embedded in the generic prompt or its test.

#### Scenario: Save and verify succeed

- **WHEN** the source flow and skill have been edited
- **THEN** `work-author` saves the source flow to user scope using the portable source path argument and verifies it
- **AND** it reports zero verification issues in its worker report

#### Scenario: Save path has no machine-specific default

- **WHEN** the generic prompt and its test are inspected for the save call
- **THEN** they reference an argument or repo-relative path instead of `D:/Documents/Repositories/pi-agile`
- **AND** the saved user-scope flow remains content-equal to the source flow

### Requirement: Work review detects drift and reruns gates

The `work-review` phase SHALL treat the recorded freeze SHA and file list as the baseline, check them again after implementation, rerun the full gate and strict validation, and map every apply task to worker evidence. A mismatch, an added path, an uncovered task or a failed command MUST become a structured blocker. Planner edits made before the freeze belong to the baseline; git diff/status against HEAD is informational.

#### Scenario: Implementation preserves the freeze

- **WHEN** the before/after SHA values match, the current file set equals the freeze's `files`, no path outside that set was added, every task has evidence, and both gates are green
- **THEN** `work-review` writes a pass verdict with the SHA values and commands and ends with `VERDICT: PASS`
- **AND** uncommitted planner edits present before the freeze are not treated as worker drift

#### Scenario: Frozen artifact drift

- **WHEN** the after SHA differs from the before SHA, the file set differs from `freeze.files`, or a path under `openspec/changes/<slug>/` outside that set was added
- **THEN** `work-review` writes a blocker containing expected/actual values and the drift paths
- **AND** a git-derived drift list alone, with matching SHA and file set, is informational rather than a blocker

#### Scenario: Saved flow drift

- **WHEN** the saved user-scope flow JSON differs from the source flow or local `verifyTaskflow` reports an issue
- **THEN** `work-review` writes a blocker with the differing key paths

### Requirement: Owner boundaries remain outside the flow

The flow SHALL keep the six phase ids and MUST NOT add a human approval phase, commit, push, close an issue, or edit another issue's blockers, the backup directory or an unrelated OpenSpec change. Generic prompts MUST NOT hardcode one issue's slug, paths or prohibitions; such constraints SHALL enter only through `planSeed` for that issue. Owner-run release sync and installed-copy equality SHALL be reported as post-commit checks, not in-flow gates.

#### Scenario: No approval gate

- **WHEN** a review phase evaluates the implementation
- **THEN** absence of human approval is never a blocker
- **AND** the agent freeze is authoritative

#### Scenario: Owner-run sync

- **WHEN** unit tests check the source skill contract
- **THEN** they do not assert installed-copy equality
- **AND** the owner-run `release.ps1 -Sync -SkipTests` layer 4 proves that equality after commit

### Requirement: Generic flow carries no issue-specific constraints

The generic flow prompt, saved flow, skill and tests SHALL NOT encode a particular issue's slug, backup directory, `agile-focus-worktree` prohibition or requirement to preserve another issue's artifacts. Issue-specific constraints MUST be supplied through `{args.planSeed}` for the run that needs them.

#### Scenario: Generic run without planSeed

- **WHEN** a new issue is run with no `planSeed`
- **THEN** no prompt mentions a backup directory path, a worktree change ban or another issue's artifacts
- **AND** the slug is derived from the issue id

#### Scenario: Per-issue constraint

- **WHEN** an issue needs a special path or preservation rule
- **THEN** the constraint is written in that issue's `planSeed`
- **AND** the generic flow files remain unchanged for the next issue

### Requirement: Portable helper and source arguments

`freezeScript` and the source flow path used by the save call SHALL be portable: explicit arguments or a documented repo-relative layout, with no machine-specific absolute default. The source flow, saved flow, skill and tests MUST state the same contract.

#### Scenario: Explicit portable arguments

- **WHEN** the caller supplies an absolute `freezeScript` and `flowSource` for the current machine
- **THEN** the prompts use `{args.freezeScript}` and `{args.flowSource}`
- **AND** no `D:/Documents/Repositories/pi-agile` literal appears as a generic default in the flow or tests

#### Scenario: Missing portable argument

- **WHEN** neither an explicit argument nor an allowed repo-relative default exists
- **THEN** the run fails closed with a missing-argument error
- **AND** it never substitutes another machine's path
