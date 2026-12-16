# Spec Delta

## MODIFIED Requirements

### Requirement: Base focus flow stays unchanged

The system MUST keep the saved `agile-focus` definition and its six-phase, text-only contract unchanged; the isolated path composes it as a nested stage by reference rather than copying or editing its phases. The definition declares a `scriptCwd` argument (the flow-owning repo root) and its script phases resolve pipeline scripts through that argument; the phase structure, the text-only requirements contract and the reference composition are unchanged.

#### Scenario: Isolated path launches

- **WHEN** an isolated focus run is started
- **THEN** the saved `agile-focus` definition is unchanged by this path and is invoked by reference

#### Scenario: Direct focus run remains available

- **WHEN** a direct `agile-focus` run is started without the worktree option
- **THEN** it behaves as before: text-only input, no worktree, no commit, no push and no issue close, including its inherited log example

### Requirement: Focus stage is one composing unit

The system MUST invoke the unchanged saved `agile-focus` flow as one nested stage binding exactly the eight arguments declared by the current base flow: `taskText`, `issueCwd` (from `worktreeCwd`), `blockerDir`, `gateCommand`, `openspecSlug`, `flowSource`, `planSeed` and `scriptCwd` (the flow-owning repo root, from the outer def's `scriptCwd` argument).

#### Scenario: Stage arguments bound

- **WHEN** the outer flow starts its focus stage
- **THEN** the inner focus run reads the caller-supplied `taskText` as its only requirements source and sees the diff from the worktree as `issueCwd`, not from the invoking session's cwd
- **AND** `blockerDir`, `gateCommand`, `openspecSlug`, `flowSource`, `planSeed` and `scriptCwd` are bound to the same values as the outer run, with no other nested contract argument

#### Scenario: Gate execution location

- **WHEN** the focus stage runs its launch-bound gate command
- **THEN** the command executes with the worktree as its working directory and inherited log examples remain unchanged

#### Scenario: Stage verdict consumed

- **WHEN** the inner focus run finishes
- **THEN** its final report is available to the merge phase as the authoritative plan/work review evidence

## ADDED Requirements

### Requirement: Script phases resolve pipeline scripts from the flow-owning repo root

The nested flow's script phases (`persist-verdict`, `final`) MUST resolve `phase-runner.mjs` through the `scriptCwd` argument bound to the flow-owning repo root (the pi-agile install path), never through the target worktree (`issueCwd`). Agent and gate phases keep the worktree as cwd; script-phase artifacts (`gate-verdict.json`, final summary) stay under the worktree. A launch whose `scriptCwd` cannot resolve MUST fail at argument validation before the affected phase runs.

#### Scenario: External-repo campaign reaches persist-verdict and final

- **WHEN** an external-repo fixture campaign (a target worktree without `docs/plans/taskflow-pilot`) runs a leaf whose flow reaches `persist-verdict` and `final`
- **THEN** both script phases resolve `phase-runner.mjs` from the baked `scriptCwd` root, `persist-verdict` succeeds and writes `gate-verdict.json` under the worktree, and the final phase writes its summary artifact

#### Scenario: Script resolution never depends on the worktree

- **WHEN** the target worktree lacks the pipeline scripts (external repo checkout)
- **THEN** script-phase invocations resolve from `scriptCwd`, and no phase dies with `Cannot find module` naming a worktree path

#### Scenario: Missing binding fails at launch

- **WHEN** a launch omits `scriptCwd` or fails path validation for it
- **THEN** the launch fails at argument validation/interpolation before `persist-verdict` or `final` runs

### Requirement: Campaign merge-lock wait budget covers the longest lock hold with margin

Every campaign launch (task mode and epic mode) MUST bake `TF_MVP_TEST_LOCK_WAIT_MS` into every phase carrying `TF_MVP_MERGE_LOCK` at a value >= the longest timeout among phases that can hold the merge lock — including the gate-holding `post-merge-gate` mode's phase cap — plus a margin of at least 300,000 ms. The shared merge-lock defaults (`merge-lock.mjs` `WAIT_MS`, `DEFAULT_LOCK_WAIT_MS`) remain unchanged.

#### Scenario: Baked budget covers the longest hold

- **WHEN** a campaign def is built in task or epic mode
- **THEN** every phase carrying `TF_MVP_MERGE_LOCK` carries `TF_MVP_TEST_LOCK_WAIT_MS` at least the longest lock-holding phase timeout plus 300,000 ms

#### Scenario: A synthetic long holder does not starve the waiter

- **GIVEN** a fixture lock directory held by a live pid for a hold no longer than the baked budget
- **WHEN** a sibling phase waits for that lock with the baked budget
- **THEN** the waiter acquires the lock without `timed out waiting for merge lock`

### Requirement: Lock-wait budget stays observable within the waiter's phase cap

Every waiting lock-holding phase's timeout MUST be >= the baked wait budget, so the engine does not kill the phase before the wait can elapse. Where satisfying this raises a phase cap above the previously pinned engine script timeout ceiling, the ceiling's enforcement point MUST be verified and the resolution (raised ceiling or lowered holder cap) recorded with the implemented numbers.

#### Scenario: Phase cap fits the budget

- **WHEN** a campaign def is built and every lock-holding phase is inspected
- **THEN** each such phase's timeout is >= its baked `TF_MVP_TEST_LOCK_WAIT_MS` value

#### Scenario: Relation asserted from the built def

- **WHEN** the pin test inspects a built campaign def (task and epic mode)
- **THEN** it asserts budget >= longest lock-holding timeout + margin and phase timeout >= budget, derived from the built def's own constants