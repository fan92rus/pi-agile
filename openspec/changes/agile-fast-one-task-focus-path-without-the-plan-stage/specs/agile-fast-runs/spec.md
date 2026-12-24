# Spec Delta

## Purpose

The plan-less one-task focus path: `agile_fast` launches a generated five-phase flow (work-author → work-gates → work-review → persist-verdict → final) for tasks whose acceptance criteria are already written into the task text, skipping the plan stage that measured a median 32% of leaf wall time (median 542 s) across 16 focus runs.

## ADDED Requirements

### Requirement: fast one-task launch entry

The pi-agile extension SHALL expose an `agile_fast` tool that launches the saved `agile-fast` flow for one task. Its description SHALL state plainly that the plan stage is skipped and that the tool is for tasks whose acceptance criteria are already written into `taskText`. Its arguments SHALL be `taskText` (required) plus `cwd`, `gateCommand` and `openspecSlug` (optional); plan-stage arguments are not part of the surface.

#### Scenario: one-call launch

- **WHEN** `agile_fast` is called with a non-empty `taskText` and a repository `cwd`
- **THEN** the saved `agile-fast` flow is launched detached hosted at that `cwd` and the result carries the run id

#### Scenario: argument surface and description

- **WHEN** the `agile_fast` registration is inspected
- **THEN** `taskText` is required, the optional arguments are `cwd`, `gateCommand`, `openspecSlug`, and the description names the skipped plan stage and the acceptance-criteria-in-taskText precondition

### Requirement: generated flow definition is the single source of truth

`docs/plans/taskflow-pilot/agile-fast.json` SHALL be generated from the hand-written `docs/plans/taskflow-pilot/agile-focus.json` by `scripts/build-agile-fast-def.mjs`: the generator drops the `plan-author` and `plan-review` phases, rewires `dependsOn` (work-author loses both plan deps; final loses its plan-review dep) and replaces every `{steps.plan-*}` interpolation. A drift test that regenerates the def from the source and compares SHALL guard the committed file.

#### Scenario: regeneration equals the committed file

- **WHEN** the drift test regenerates the fast def from `agile-focus.json` with the generator
- **THEN** the regenerated def deep-equals the committed `agile-fast.json` (phase ids/order, args, run arrays and prompt text included)

#### Scenario: the source stays untouched

- **WHEN** the change's diff is inspected
- **THEN** `git diff --exit-code -- docs/plans/taskflow-pilot/agile-focus.json` exits 0

### Requirement: fast def shape and prompt-text pins

The generated def SHALL contain no `plan-*` phase id and zero `{steps.plan-` occurrences; `work-author` SHALL carry an empty dependency set; `work-gates`, `work-review`, `persist-verdict` and `final` SHALL be present in the same order as in the full def; every work-phase prompt SHALL be byte-identical to the source modulo the documented plan-token replacement; and the def SHALL pass taskflow verification with zero issues.

#### Scenario: shape pins hold

- **WHEN** the pin test reads the committed fast def
- **THEN** no `plan-*` phase id exists, `{steps.plan-` occurs zero times, `work-author` has no dependencies, the four surviving phases appear in source order, and verification reports zero issues

#### Scenario: work-phase text is byte-identical modulo the replacement

- **WHEN** each work-phase task string is compared with the source task string under the same plan-token replacement
- **THEN** the strings are equal, and any other wording drift reddens the pin

### Requirement: plan-stage skip markers authorize the work phases

Every work-phase reference to a plan-stage step SHALL be replaced by an explicit marker stating that the plan stage is skipped and that the caller-supplied task text is the requirements and authorization source, so a fast run completes end-to-end without any plan-agreement artifact.

#### Scenario: markers replace every plan reference

- **WHEN** the generated def is serialized
- **THEN** each former `{steps.plan-*}` reference is replaced by the marker text and zero `{steps.plan-` occurrences remain

#### Scenario: end-to-end run without plan agreement

- **WHEN** a fast launch completes on a task whose acceptance criteria are in `taskText`
- **THEN** the run state carries no `plan-*` phase, no plan-agreement artifact is required, and the work phases proceed from the task text

### Requirement: final JSON contract keeps the planReview key

The final-summary script SHALL print one JSON object whose `planReview` key is always present. In fast mode the key SHALL carry an explicit skip-marker verdict instead of being dropped, so downstream consumers see a stable shape; focus-mode output (real verdicts, `unavailable` degradation) SHALL remain unchanged.

#### Scenario: fast mode emits the marker

- **WHEN** the script runs with the fast-mode skip binding and no plan-review JSON
- **THEN** stdout parses as one JSON object and `planReview` carries the skip-marker verdict

#### Scenario: focus mode is unchanged

- **WHEN** the script runs with focus-mode bindings
- **THEN** its output matches the pre-change contract and the existing summary tests stay green

### Requirement: launch path parameterization and packaged def

The launch path SHALL be parameterized by flow name and flow-source file so `agile_fast` launches the generated def: the launch request carries flow `agile-fast` and `flowSource` pointing at `agile-fast.json` under the install root. The generated def SHALL be listed in `package.json` `files`, and the saved user-scope copy `~/.pi/agent/taskflows/agile-fast.json` SHALL be syncable through the same documented `taskflow save` path as the `agile-focus` copy.

#### Scenario: launch request shape

- **WHEN** `agile_fast` assembles its launch request
- **THEN** the flow name is `agile-fast` and `flowSource` is `<installRoot>/docs/plans/taskflow-pilot/agile-fast.json`

#### Scenario: the def ships with the package

- **WHEN** the package `files` list is inspected
- **THEN** `docs/plans/taskflow-pilot/agile-fast.json` is included

### Requirement: documented choice between the two modes

The documentation SHALL state when to use `agile_fast` versus `agile_focus`, the measured cost of the plan stage (median 32% of leaf wall time, median 542 s across 16 runs), and the risk that dropping plan-review moves design errors into work-review and can cost a whole extra round.

#### Scenario: the doc section exists

- **WHEN** `docs/CAMPAIGN.md` is read
- **THEN** it contains the section naming both tools, the measurements and the design-error risk