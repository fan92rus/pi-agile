# Spec Delta

## ADDED Requirements

### Requirement: Compact phase output budget

Every phase prompt in `agile-focus` SHALL carry a compact-output rule: the phase's
final report MUST stay inside a compact budget of key numbers, file lists and
commands, with narrative prose kept out. The rule SHALL name length-truncation as
the reason, so an agent that is about to write a long narrative final understands
that its own report is the failure mode.

#### Scenario: Worker report contract

- **WHEN** `work-author` closes its increments and writes the worker report
- **THEN** the report gives changed files, red-then-green commands and pass/fail
  numbers inside the compact budget
- **AND** it carries no narrative prose section around them

#### Scenario: Plan authorship summary

- **WHEN** `plan-author` produces its plan summary
- **THEN** what and why, invariants, acceptance criteria, out-of-scope items and
  first-increment commands stay inside the same compact budget

#### Scenario: Compacting never drops required evidence

- **WHEN** the rule is applied to a report the existing contract already requires
- **THEN** every item that contract requires is still present
- **AND** only the narrative surrounding those items is removed

#### Scenario: Every prompt-bearing phase carries the rule

- **WHEN** the source flow and the saved user-scope flow are scanned
- **THEN** each phase that carries a prompt states the compact-output rule
- **AND** the two flows remain content-equal

### Requirement: Tool-surface pin matches the declared flow

Every test that pins an agent phase `tools` SHALL agree with the `tools` that
`docs/plans/taskflow-pilot/agile-focus.json` declares. Where a pin still asserts the
abandoned ctx-only surface, the pin SHALL be repaired to match the flow — the flow is
not bent back to satisfy a stale assertion — and the repair SHALL ship in this change
so the acceptance gate is provable.

#### Scenario: Stale ctx-only write assertion

- **WHEN** the work-review artifact pin asserts that native `write` is absent from
  the phase tools
- **THEN** it agrees with the declared `work-review` tools, which include native
  `write`
- **AND** the `ctx_write` verdict-artifact write and the stdout output contract are
  unchanged

#### Scenario: Acceptance gate reaches green

- **WHEN** the full unit gate runs after the wording and the pin repair land
- **THEN** it reports no failing tests
- **AND** the compact-output requirement above is exercised by the same run