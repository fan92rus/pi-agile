# agile-run-orchestration Specification

## Purpose

Keeps epic campaigns as the batch entry point while making each leaf run through the isolated focus-and-merge path, preserving dependency order, merge serialization and the campaign verdict.

## Requirements

### Requirement: Epic leaves use isolated focus runs

The system MUST dispatch every eligible open leaf of a br epic through one isolated focus run per leaf and MUST NOT start the old inline leaf engine for those leaves.

#### Scenario: Campaign start

- **WHEN** `agile_run action=start` is called for an epic with open leaves
- **THEN** each selected leaf is represented by a worktree-backed run that composes the saved text-only `agile-focus` flow with exactly `taskText`, `issueCwd` (from `worktreeCwd`), `blockerDir`, `gateCommand`, `openspecSlug`, `flowSource` and `planSeed` bound from the caller-supplied task text

#### Scenario: Campaign plan

- **WHEN** `agile_run action=plan` is called
- **THEN** the dry-run snapshot lists the same leaf ids, acceptance and dependencies as the engine will use on start

### Requirement: Dependency order is preserved

The system MUST derive leaf order from br `blocks` dependencies and MUST NOT change today's handling of blockers outside the selected set or dependency cycles.

#### Scenario: Ordered leaves

- **WHEN** leaf B blocks on leaf A
- **THEN** B's isolated focus run starts only after A's merge and close have completed

#### Scenario: Outside blocker

- **WHEN** a selected leaf is blocked by an issue outside the selected set
- **THEN** the dependency remains a note and does not reorder or fail the launch

#### Scenario: Dependency cycle

- **WHEN** the selected leaves contain a br dependency cycle
- **THEN** the launch fails with the cycle chain naming the leaves involved

### Requirement: Merges are serialized per repository

The system MUST allow at most one locked merge phase to write master for a repository at a time, even when several leaf worktrees are active.

#### Scenario: Parallel leaves

- **WHEN** two isolated leaves finish their reviews at the same time
- **THEN** their merge phases enter the same per-repository merge lock and only one mutates master at a time

#### Scenario: Lock unavailable

- **WHEN** a merge phase cannot acquire the repository lock within its configured wait
- **THEN** its run fails without touching master and the other leaf's merge remains unaffected

### Requirement: Campaign verdict reflects isolated runs

The system MUST report a campaign as merged only when every selected leaf has a verified merge commit, a closed br issue and a green campaign integration; failures and skipped integration MUST be visible in the verdict.

#### Scenario: All leaves merged

- **WHEN** every selected leaf reports a merge commit and `brClosed: true`, and integration is green
- **THEN** the campaign result status is `merged`

#### Scenario: Leaf or integration failed

- **WHEN** any leaf fails to merge or campaign integration is not green
- **THEN** the campaign result status is not `merged` and names the failed leaf or integration

### Requirement: Public launch contract stays compatible

The system MUST keep the existing `agile_run` arguments and actions working for callers; removal of the legacy leaf engine is a later step and MUST NOT remove or alter existing launch arguments in this change. Additive optional arguments (such as `mergeModel`) are permitted and are validated before any launch work.

#### Scenario: Existing caller

- **WHEN** a caller uses the documented `agile_run` start arguments
- **THEN** the call succeeds and returns a run id, leaf ids and notes in the existing shape

### Requirement: Merge model is validated against the live registry at launch

The system MUST accept an optional `mergeModel` argument on the `agile_run` launch schema and MUST validate it against the live subagent registry exactly as the work and review models are validated, failing the launch before any worktree creation when the id is unknown.

#### Scenario: Unknown merge model

- **WHEN** `agile_run action=start` is called with a `mergeModel` id the live registry does not list
- **THEN** the launch fails with an error naming `mergeModel` and the missing id, before any br read and before the Taskflow host launch, so no worktree is created

#### Scenario: Known merge model

- **WHEN** the `mergeModel` id resolves in the live registry
- **THEN** the launch proceeds exactly as without it, and the merge agent phase receives that model

#### Scenario: Merge model absent

- **WHEN** no `mergeModel` is passed
- **THEN** the launch behaves as before this requirement and no registry probe failure is introduced
