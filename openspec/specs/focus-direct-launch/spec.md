# focus-direct-launch Specification

## Purpose

Give a single (non-parallel) task the same one-call launch UX as `agile_run`, without the
campaign machinery: the saved `agile-focus` flow runs directly in the target repository
(hosted at its cwd, no worktree, no merge-agent, no br phases), with a single-writer guard
per repo, blocker mirrors kept outside the checkout, and hygiene warnings instead of
refusals. Prompts of the shared base flow stay mode-neutral so campaign leaves and direct
launches read the same contract.

## Requirements

### Requirement: single-task launch entry

The pi-agile extension SHALL expose a `agile_focus` launch entry that starts the saved
`agile-focus` flow for one task with caller-supplied `taskText` and `cwd`, assembling the
remaining flow args (`issueCwd`, `flowSource`, `scriptCwd`, `blockerDir`) itself, and SHALL
return the launched run id.

#### Scenario: one-call launch

- **WHEN** `agile_focus` is called with a non-empty `taskText` and a repository `cwd`
- **THEN** the saved `agile-focus` flow is launched detached hosted at that `cwd` (launch
  options carry the target cwd, and the persisted run state records it), `issueCwd` is set to
  the same value, `gateCommand` defaults to `npm run test:unit`, and the result carries the run
  id

#### Scenario: phases without explicit cwd resolve to the target

- **WHEN** a phase of the launched flow carries no `cwd` of its own
- **THEN** it executes in the target checkout, because the runtime resolves a missing phase
  cwd to the run cwd set by the launch options

#### Scenario: optional planning inputs pass through

- **WHEN** `planSeed` or `openspecSlug` is supplied
- **THEN** they reach the launched flow's args unchanged

### Requirement: single-writer guard per repository

The `agile_focus` entry SHALL refuse to launch while another live run whose flow name starts
with `agile-focus` or `agile-campaign-` exists for the same repository, naming the live run.
The guard lands on this entry only; other launch paths stay unguarded in this change.

#### Scenario: liveness and repository scoping

- **WHEN** the guard scans candidate runs
- **THEN** liveness follows the existing probe semantics (status running, signal-0 probe with
  EPERM counting alive, freeze-zombie predicate as tie-breaker) and repository scoping reads
  the run-state `cwd` field, falling back to the baked `repoCwd` argument for external-repo
  campaigns

#### Scenario: second base launch while live

- **WHEN** a launch is requested while an earlier `agile-focus` run is live for the same repo
- **THEN** the request is refused with an error naming the live run, and no run is created

#### Scenario: direct launch while a campaign is live

- **WHEN** a launch is requested while an `agile-campaign-*` run is live for the same repo
- **THEN** the request is refused with an error naming the live run

#### Scenario: dead or unrelated runs do not refuse

- **WHEN** the only matching runs are dead (probe dead and not freeze-zombie) or carry a
  foreign flow name, or belong to another repository
- **THEN** the launch proceeds

### Requirement: launch-time hygiene warnings

The `agile_focus` entry SHALL warn, without refusing, when the target tree is dirty — naming
the consequence that the work-review diff and the owner's landing would include pre-existing
changes — or when `.taskflow-mvp` or `.pi/taskflows` is not ignored by the target repository,
naming the cure.

#### Scenario: dirty tree

- **WHEN** the target tree has uncommitted changes at launch
- **THEN** the result carries a warning naming the consequence and the launch proceeds

#### Scenario: unignored state directories

- **WHEN** the target repository does not ignore `.taskflow-mvp` or `.pi` (the run state lives
  under `.pi/taskflows`, a subset of `.pi`)
- **THEN** the result carries a warning naming the cure and the launch proceeds

### Requirement: blocker mirror outside the target checkout

The `agile_focus` entry SHALL place `blockerDir` outside the target checkout, in a siblings
directory keyed by the target repository name, so agent-written blocker mirrors never enter
the tree the worker edits (campaign.ts:292 invariant).

#### Scenario: mirror placement

- **WHEN** the launch assembles its arguments
- **THEN** `blockerDir` resolves to a path that is not inside the target checkout, and a path
  pin asserts it

### Requirement: mode-neutral workspace prompts

Every phase prompt of the base `agile-focus` flow SHALL describe the working directory as the
issue workspace that is an isolated worktree in campaign leaves and the repository checkout
in direct launches, and SHALL keep the no-commit contract: landing is a separate step owned
by the orchestrator or the owner.

#### Scenario: campaign leaf reading the prompt

- **WHEN** a campaign leaf executes a rewritten phase prompt
- **THEN** the workspace sentence is true for its worktree cwd and the one shared no-commit
  sentence names the campaign merge stage as one landing step

#### Scenario: direct launch reading the prompt

- **WHEN** a direct launch executes a rewritten phase prompt
- **THEN** the workspace sentence is true for the repository checkout and the same shared
  no-commit sentence names the owner verdict as the other landing step

#### Scenario: saved copy follows the source

- **WHEN** the source flow prompts are rewritten
- **THEN** the saved user-scope copy equals the builder/source output and the drift pin is green

### Requirement: documentation surface

The `agile_focus` tool and its argument names SHALL be documented in `docs/CAMPAIGN.md` and
`skills/agile-solve/SKILL.md`.

#### Scenario: docs-drift pin

- **WHEN** the tool schema registers a new argument name
- **THEN** the docs-drift pin finds that name whole-word in both documents
