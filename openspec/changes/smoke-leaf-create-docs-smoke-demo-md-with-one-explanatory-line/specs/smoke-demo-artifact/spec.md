# Spec Delta

## Purpose

Defines the demo artifact the smoke-campaign leaf must produce: the exact content contract for `docs/smoke-demo.md` and the exact-match targeted check that proves the leaf's output before the leaf may merge.

## ADDED Requirements

### Requirement: Smoke demo artifact content contract

The repository SHALL contain `docs/smoke-demo.md` whose entire content is exactly one line — `This file is a demo artifact of the campaign smoke run (task 6.3).` — followed by a single trailing newline (66-char line, 67-byte file).

#### Scenario: Exact content passes the targeted check

- **WHEN** the targeted check runs against a tree where `docs/smoke-demo.md` matches the contract line and trailing newline byte-for-byte
- **THEN** the check exits 0

### Requirement: Targeted check rejects deviations

The targeted check SHALL fail with a non-zero exit on any deviation from the contract content, so the leaf cannot merge on a mutated artifact.

#### Scenario: Extra line is rejected

- **WHEN** the file contains the contract line plus a second line
- **THEN** the check exits non-zero

#### Scenario: Wrong content is rejected

- **WHEN** the file contains different text
- **THEN** the check exits non-zero

#### Scenario: Missing trailing newline is rejected

- **WHEN** the file contains the contract line without the trailing newline
- **THEN** the check exits non-zero

#### Scenario: Missing file is rejected

- **WHEN** `docs/smoke-demo.md` does not exist
- **THEN** the check exits non-zero