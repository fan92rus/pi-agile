# Spec Delta

## Purpose

The epic-prepare RESUME path verifies and repairs dependency state (node_modules) in the adopted epic worktree, ensuring post-merge gates can resolve packages.

## ADDED Requirements

### Requirement: Resume path verifies node_modules exists
When epic-prepare takes the RESUME branch (epic branch and worktree already exist), the script MUST verify that `node_modules` exists inside the epic worktree as either a real directory or a junction/symlink. The script MUST NOT proceed to return success without this check.

#### Scenario: node_modules present as directory
- **WHEN** epic-prepare resumes an existing epic worktree and `node_modules` exists as a real directory
- **THEN** the script prints `EPIC PREPARE RESUME` and exits 0 without running setup

#### Scenario: node_modules present as junction
- **WHEN** epic-prepare resumes an existing epic worktree and `node_modules` exists as a junction (Windows) or symlink
- **THEN** the script prints `EPIC PREPARE RESUME` and exits 0 without running setup

### Requirement: Resume path repairs missing node_modules
When the RESUME branch detects that `node_modules` is absent from the epic worktree, the script MUST execute the repository's `.taskflow/setup.sh` inside the epic worktree before printing the RESUME message. The setup script handles the junction-skip optimization internally.

#### Scenario: node_modules missing triggers setup
- **WHEN** epic-prepare resumes an existing epic worktree and `node_modules` does not exist
- **THEN** the script runs `.taskflow/setup.sh` in the epic worktree, then prints `EPIC PREPARE RESUME` and exits 0

#### Scenario: setup.sh failure propagates
- **WHEN** epic-prepare resumes an existing epic worktree, `node_modules` is missing, and `.taskflow/setup.sh` exits non-zero
- **THEN** the script prints `EPIC PREPARE FAIL` with the setup failure detail and exits 1

### Requirement: Setup script absence is tolerated
When the RESUME branch detects missing `node_modules` but the repository has no `.taskflow/setup.sh`, the script MUST NOT fail — it prints the RESUME message and exits 0. The dependency gap will surface at the gate phase, not at prepare.

#### Scenario: no setup.sh and no node_modules
- **WHEN** epic-prepare resumes an existing epic worktree, `node_modules` is missing, and `.taskflow/setup.sh` does not exist
- **THEN** the script prints `EPIC PREPARE RESUME` and exits 0 without attempting dependency setup