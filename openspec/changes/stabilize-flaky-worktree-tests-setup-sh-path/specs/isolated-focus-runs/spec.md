# Spec Delta

## ADDED Requirements

### Requirement: Dependency setup execution is PATH-independent

The system MUST run the repo-declared `.taskflow/setup.sh` inside a fresh worktree without depending on the ambient `PATH` of the spawning campaign process, for both shell resolution and the script's own command lookup.

#### Scenario: Stripped-PATH prepare succeeds

- **GIVEN** a repository whose committed `.taskflow/setup.sh` installs a dependency (fixture pattern: `mkdir -p node_modules/dep` on line 3)
- **WHEN** `prepareWorkspace` runs with an explicitly stripped PATH environment, reproducing the host-spawned campaign condition
- **THEN** the setup script runs to completion (exit 0), the dependency resolves from the worktree, and the run logs that the repo setup script was executed

#### Scenario: Standalone and campaign behavior unchanged

- **WHEN** `prepareWorkspace` runs with a normal environment
- **THEN** the existing contract holds: absent `.taskflow/setup.sh` is skipped, present file runs in the worktree under `SETUP_TIMEOUT_MS`, dependency-tree check follows, base SHA is stamped, and a failing script fails the prepare with its output

#### Scenario: Cleanup spawns resolve through the absolute boundary

- **WHEN** cleanup rescues pending leaf work (`TF_MVP_KEEP_WORKTREE=1`) in an environment whose PATH lacks the git install directory
- **THEN** the rescue `git status`/`add`/`commit` steps still execute via the resolved absolute git binary (the existing boundary in `preflight.mjs`), with no bare-name spawn left in the workspace prepare/cleanup family
- **AND** shell resolution for setup execution goes through the absolute Git Bash probe already present in the boundary, mirroring the bare-bash pin in the test-command parser