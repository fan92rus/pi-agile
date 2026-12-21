# agile-focus-spec-cycle Specification

## Purpose
Defines the text-only, reviewed OpenSpec cycle used by `agile-focus`: a planner and an adversarial reviewer agree on a change, a worker implements it without editing the spec, and independent gates verify the result without br access or content fingerprints.

## Requirements

### Requirement: Text-only requirements contract

The flow SHALL require `args.taskText` as its only requirements source and MUST NOT declare `args.issue`. Callers or wrappers MAY read br/bd and MUST pass the body as `taskText` before launch; no phase prompt SHALL call `br show`, check br status, or perform `br close` as a flow step. `final` MUST state that no br close was performed by the flow.

#### Scenario: Caller converts an issue to text

- **WHEN** a wrapper reads a br/bd body and launches `agile-focus` with that body as `taskText`
- **THEN** every requirement-bearing phase reads `{args.taskText}` and no prompt reads an issue tracker

#### Scenario: Prompt scan

- **WHEN** the source flow, saved flow, skill and tests are inspected
- **THEN** they contain no `{args.issue}`, `br show` or br-status flow step
- **AND** the only `br close` wording is the final negative statement that the flow performed none

### Requirement: Six-phase reviewed cycle

The flow SHALL retain exactly `plan-author`, `plan-review`, `work-author`, `work-gates`, `work-review` and `final` in that order. `plan-review` SHALL remain an adversarial gate with structured blockers, per-run blackboard and file mirror, and `onBlock: retry`. Planner/reviewer agreement after a PASS verdict is the only plan authorization; no human approval phase exists.

#### Scenario: Incomplete plan

- **WHEN** `plan-review` finds a requirement or scenario missing from the authored change
- **THEN** it returns `verdict: "block"` with structured blockers on the blackboard and in `plan.json`
- **AND** `work-author` does not start until a later review returns PASS

#### Scenario: Agreement authorizes work

- **WHEN** `plan-review` returns PASS with empty blockers
- **THEN** its agreement record authorizes `work-author` to start
- **AND** no approval phase or approval blocker is added

### Requirement: Plan authoring from taskText

`plan-author` SHALL create or update one OpenSpec change from `{args.taskText}`, derive its slug from `{args.openspecSlug}` or `taskText`, author only the MINIMAL upfront spec (`proposal.md` plus the delta spec), defer `design.md` and `tasks.md`, validate with `openspec validate <slug> --type change --strict`, and write no product code.

#### Scenario: Authoring a change

- **WHEN** `plan-author` receives a task body and no change exists for it
- **THEN** it creates `openspec/changes/<slug>/` with `proposal.md` and the delta spec only, fetching templates via `openspec instructions proposal|specs --change <slug> --json`, and reports the validation result
- **AND** it continues an existing change for the same task instead of creating a second one

#### Scenario: Fix review

- **WHEN** `plan-blockers` contains prior review findings
- **THEN** `plan-author` fixes only those blockers and leaves the rest of the plan unchanged

### Requirement: Plan review agreement

`plan-review` SHALL independently run strict validation, check requirement and scenario coverage against `{args.taskText}`, and verify artifact consistency. On failure it MUST write structured blockers. On PASS it MUST emit an agreement containing `verdict`, `blockers: []`, `slug` and `specFiles` only as an informational file list; no hash SHALL be part of it.

#### Scenario: Review passes

- **WHEN** validation and coverage are complete and no contradiction exists
- **THEN** `plan-review` writes the agreement to the blackboard and `plan.json`
- **AND** downstream phases use `specFiles` solely as a path baseline for worker-added files

#### Scenario: Review blocks

- **WHEN** a requirement is uncovered or a validation command fails
- **THEN** `plan-review` writes one structured blocker with command output or `path:line` evidence
- **AND** no agreement authorizing work is emitted

### Requirement: Worker apply contract

`work-author` SHALL verify the PASS agreement before editing, consume `openspec instructions apply --change <slug> --json`, implement the accepted minimal spec in self-contained increments, and report evidence. It MUST NOT write under `openspec/changes/<slug>/`, MUST NOT tick `tasks.md` checkboxes, and MUST report any spec defect as a blocker instead of editing the spec.

#### Scenario: Apply instructions

- **WHEN** the PASS agreement names a slug and `apply` returns task instructions
- **THEN** `work-author` implements the tasks in order and maps each to evidence in its report

#### Scenario: Spec defect found

- **WHEN** apply guidance or implementation reveals a defect in the authored change
- **THEN** `work-author` writes a structured work blocker and leaves the change directory untouched

### Requirement: Work review without hashes

`work-review` SHALL read `{args.taskText}` and the change files directly, map every task to worker evidence, independently run `{args.gateCommand}` and strict validation, and check paths under the change directory against the planner's `specFiles` baseline with `git diff` and `git status`. It MUST NOT compare hashes or staged snapshots; a path outside that baseline is a blocker.

#### Scenario: Review passes

- **WHEN** every task has evidence, both gates are green and no path outside `specFiles` exists under the change
- **THEN** `work-review` returns PASS with commands and pass/fail numbers
- **AND** status entries for baseline paths remain informational because planner edits precede the baseline

#### Scenario: Worker adds a spec path

- **WHEN** `git status --porcelain --untracked-files=all` or `git diff --name-only` shows a path under the change directory that is absent from `specFiles`
- **THEN** `work-review` returns BLOCK with the unexpected path as evidence

### Requirement: Freeze machinery removed

The flow SHALL NOT contain `openspec-freeze.mjs`, `freezeScript`, `freeze.json`, freeze blackboard keys, `FROZEN SPEC` output, SHA checks or `valid`/`recordedBy` fields. No file hash or staged snapshot SHALL be used to prove spec identity; agreement plus path-level review replaces freeze.

#### Scenario: Repository scan

- **WHEN** a regression test scans the source flow, saved flow, skill and its own literals
- **THEN** none of the removed freeze identifiers appear as executable flow behaviour
- **AND** the helper file is absent

### Requirement: Owner boundaries and portable saved flow

`final` SHALL state explicitly that the flow performed no commit, push, `br close` or human approval and that the parent handles them. Absolute `issueCwd`/`blockerDir`/`gateCommand` rules and the caller-side pre-launch blocker reset SHALL be preserved. The source skill SHALL document the text-only wrapper contract, and the saved user-scope flow SHALL stay content-equal to the source; release sync remains owner-run.

#### Scenario: Final handoff

- **WHEN** both review cycles return PASS
- **THEN** `final` reports verdicts, commands and numbers and names commit, push, release sync and issue close as parent/owner steps
- **AND** no flow phase performs those steps

#### Scenario: Saved flow check

- **WHEN** tests compare the saved `agile-focus` flow with the source JSON
- **THEN** they are deeply equal
- **AND** installed-copy equality is left to owner-run `release.ps1 -Sync`
