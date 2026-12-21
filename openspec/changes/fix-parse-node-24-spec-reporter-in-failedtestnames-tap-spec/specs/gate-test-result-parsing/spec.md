# Spec Delta

## Purpose

The merge gate's interpretation of `node --test` output into failing and passing test names,
across both reporter formats Node emits — TAP (pinned or older runtimes) and the spec reporter
(Node 24 piped runs) — which drive the `--known-flakes` targeted retry decision.

## ADDED Requirements

### Requirement: Test-result parsing recognizes both TAP and spec reporters
The merge gate's test-result parser SHALL extract failing and passing test names from TAP
output (`not ok <n> - <name>` / `ok <n> - <name>`) and from Node spec-reporter output
(`✖ <name> (<duration>)` / `✔ <name> (<duration>)`), regardless of which format a gate run
emitted. TAP parsing behavior that exists today (summary lines ignored, names deduplicated)
is preserved.

#### Scenario: Failing name from a TAP sample
- **WHEN** the parser is given a TAP sample containing `not ok 1 - leaf`
- **THEN** it reports `leaf` as a failing test name

#### Scenario: Failing name from a spec sample
- **WHEN** the parser is given a spec sample containing `✖ leaf (0.9ms)`
- **THEN** it reports `leaf` as a failing test name, without the duration suffix

#### Scenario: Passing name from either format
- **WHEN** the parser is given `ok 1 - leaf` (TAP) or `✔ leaf (1.2ms)` (spec)
- **THEN** it reports `leaf` as a passing test name

### Requirement: Extracted names match the runner's test names
Names extracted from spec output SHALL equal the test names the Node test runner matches
against `--test-name-pattern`, so the targeted flake retry reruns exactly the named tests
(E0.2: the retried name reaches `flakeRetried` and the journal verbatim).

#### Scenario: Spec name feeds the retry name pattern
- **WHEN** a red gate emits `✖ known flake (0.8763ms)` and the `--known-flakes` regex matches
  `known flake`
- **THEN** the extracted name is `known flake`, and the targeted retry command carries that
  name in `--test-name-pattern`

### Requirement: Suite-level results are not test results
Suite status lines SHALL NOT be reported as failing or passing test names. The TAP exclusion
of a suite whose subtests failed (`failureType: 'subtestsFailed'`) is preserved, and the
spec reporter's suite-level status lines are excluded with the same intent, so the retry
decision for nested tests is unchanged.

#### Scenario: Nested suite with a failing child (spec)
- **WHEN** a spec sample shows a suite header `▶ outer`, an indented `✖ inner-fail (0.2ms)`,
  and the suite-level `✖ outer (2.2ms)`
- **THEN** only `inner-fail` is reported as a failing test name

#### Scenario: TAP suite failure stays excluded
- **WHEN** a TAP sample has `not ok 1 - outer` whose YAML block carries
  `failureType: 'subtestsFailed'`
- **THEN** `outer` is not reported as a failing test name

### Requirement: Repeated failure entries are deduplicated
The spec reporter repeats each failing test under its "✖ failing tests:" detail section; the
parser SHALL report each failing name exactly once.

#### Scenario: Detail repetition does not duplicate names
- **WHEN** a spec sample contains `✖ beta (0.8952ms)` in the results list and again under
  the "✖ failing tests:" detail section
- **THEN** `beta` appears once in the failing test names

### Requirement: Gate-log contract is reporter-agnostic
The change-test gate log contract SHALL accept either reporter format: the proof that a
changed test ran accepts the TAP summary (`# pass <n>`) or the spec summary (`ℹ pass <n>`),
and the proof that the failing test is named in the log accepts `not ok <n> - <name>` or
`✖ <name>`.

#### Scenario: Spec-format gate log satisfies the pins
- **WHEN** the gate log carries `ℹ pass 1` and `✖ leaf (0.9ms)` from a piped Node 24 run
- **THEN** the gate contract tests pass