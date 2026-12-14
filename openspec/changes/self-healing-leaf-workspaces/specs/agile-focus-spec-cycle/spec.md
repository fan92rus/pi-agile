# Spec Delta — agile-focus-spec-cycle

## RENAMED Requirements

- FROM: `### Requirement: Six-phase reviewed cycle`
- TO: `### Requirement: Seven-phase reviewed cycle`

## MODIFIED Requirements

### Requirement: Seven-phase reviewed cycle

The flow SHALL retain exactly `plan-author`, `plan-review`, `work-author`, `work-gates`, `work-review`, `persist-verdict` and `final` in that order, with `persist-verdict` inserted immediately after `work-review`. `plan-review` SHALL remain an adversarial gate with structured blockers, per-run blackboard and file mirror, and `onBlock: retry`. Planner/reviewer agreement after a PASS verdict is the only plan authorization; no human approval phase exists.

#### Scenario: Incomplete plan

- **WHEN** `plan-review` finds a requirement or scenario missing from the authored change
- **THEN** it returns `verdict: "block"` with structured blockers on the blackboard and in `plan.json`
- **AND** `work-author` does not start until a later review returns PASS

#### Scenario: Agreement authorizes work

- **WHEN** `plan-review` returns PASS with empty blockers
- **THEN** its agreement record authorizes `work-author` to start
- **AND** no approval phase or approval blocker is added

## ADDED Requirements

### Requirement: Work-review verdict persistence

A script phase named `persist-verdict` SHALL run immediately after `work-review` and write that phase's result JSON — bound as `{steps.work-review.json}`, a same-flow reference to a declared phase id, never an unknown or foreign id — into `<issueCwd>/.taskflow-mvp/gate-verdict.json`. The phase MUST fail open: when the bound value is missing or unresolvable it writes nothing and exits successfully.

#### Scenario: Verdict persisted for both outcomes

- **WHEN** `work-review` finishes with verdict `pass` or `block`
- **THEN** its result JSON exists at `.taskflow-mvp/gate-verdict.json` inside the worktree and parses as the review's verdict object

#### Scenario: Missing value fails open

- **WHEN** the `{steps.work-review.json}` binding resolves to no value when `persist-verdict` runs
- **THEN** the phase exits without error, writes no file, and never blocks the flow

#### Scenario: Binding pinned by contract test

- **WHEN** `tests/agile-focus-worktree-contract.test.mjs` inspects the source flow
- **THEN** it asserts the phase exists after `work-review` and that its command binding contains `{steps.work-review.json}`, mirroring how other bindings are pinned