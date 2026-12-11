# Spec Delta

## Purpose

Defines the smoke artifact the direct-launch run must deliver: the content contract for `docs/direct-launch-smoke.md` on the trunk branch after merge, and the machine checks that prove it before the run counts as passed.

## ADDED Requirements

### Requirement: Smoke artifact exists on the trunk after merge

After the smoke run is merged, the repository SHALL contain `docs/direct-launch-smoke.md` on the trunk branch (`main`; the task acceptance text calls it `master`, but this repository has no `master` branch).

#### Scenario: File present on the trunk

- **WHEN** `git cat-file -e main:docs/direct-launch-smoke.md` runs after the merge
- **THEN** the command exits 0

#### Scenario: Missing file is rejected

- **WHEN** `docs/direct-launch-smoke.md` does not exist on the trunk branch
- **THEN** `git cat-file -e main:docs/direct-launch-smoke.md` exits non-zero

### Requirement: Smoke artifact is exactly one non-empty explanatory line

`docs/direct-launch-smoke.md` SHALL contain exactly one line with non-whitespace characters, describing this smoke run.

#### Scenario: Single non-empty line passes

- **WHEN** the file on the trunk contains exactly one line with non-whitespace characters
- **THEN** the non-empty line count is 1 and the check exits 0

#### Scenario: Empty file is rejected

- **WHEN** the file contains no non-empty line
- **THEN** the non-empty line count is 0 and the check exits non-zero

#### Scenario: Multiple non-empty lines are rejected

- **WHEN** the file contains two or more non-empty lines
- **THEN** the non-empty line count is at least 2 and the check exits non-zero