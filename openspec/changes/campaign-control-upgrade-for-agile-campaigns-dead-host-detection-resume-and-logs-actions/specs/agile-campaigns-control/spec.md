# agile-campaigns-control — delta (campaign control upgrade)

## Purpose

Read and control surface over the Taskflow/campaign run state of a repository: list runs with dead-host stale detection, stop a run, relaunch a dead or failed campaign for its br tasks, and read its merge-gate and result evidence — without hand-editing run-state JSON or inventing a second launch path.

## ADDED Requirements

### Requirement: Dead-host runs are reported as failed-stale

The `list` action MUST report a run whose recorded status is `running`, that is detached, that carries a recorded integer host pid of at least 1, and whose pid no longer answers the signal-0 probe — the same liveness semantics the duplicate-run guard uses, with EPERM counting as alive — with the reporting status `failed-stale` and the run's last reached (failed-or-running) phase. The liveness probe MUST be injectable so listing is testable deterministically without spawning real processes.

#### Scenario: Dead pid reported failed-stale with its last phase

- **WHEN** `list` runs over a fixture run JSON recording `status: running`, `detached: true`, a pid that the injected probe reports dead, and phases whose last reached phase is named
- **THEN** the row is reported with status `failed-stale`
- **AND** the row names the run's last reached (failed-or-running) phase

#### Scenario: Live pid and EPERM stay running

- **WHEN** a detached running run's pid answers the signal-0 probe, or the probe raises EPERM (pid owned by another user)
- **THEN** the row keeps its on-disk status `running`

#### Scenario: A pid-less or non-detached run is never stale

- **WHEN** a running run records no pid, a non-integer or non-positive pid, or is not detached
- **THEN** the row keeps its on-disk status `running`
- **AND** missing owner identity is never interpreted as proof that execution stopped

### Requirement: Campaign control never rewrites run state

Every action of `agile_campaigns` (list, stop, resume, logs) MUST NOT rewrite a run-state file under `.pi/taskflows/runs/`: stale detection is a read-only reporting overlay, and the run-state JSON files remain the engine's property.

#### Scenario: Listing leaves fixture files byte-identical

- **WHEN** `list` runs over fixture run JSONs including a dead-host run
- **THEN** every run-state file is byte-identical after the listing
- **AND** the dead-host run appears in the returned rows as `failed-stale`

### Requirement: The status filter enum is unchanged and matches on-disk status

The `list` action's `status` filter MUST stay exactly `running|failed|completed|paused` (verbatim from the requirements source) and MUST keep matching the on-disk status: a dead-host run still appears under `status=running`, now reported as `failed-stale`. No filter value is added for stale rows.

#### Scenario: Dead runs remain discoverable under status=running

- **WHEN** `list` is called with `status=running` over a fixture containing a dead-host run and a live run
- **THEN** both rows are returned (filter matches on-disk status)
- **AND** the dead-host row is reported as `failed-stale` while the live row stays `running`

### Requirement: Resume relaunches through the agile_run launch entry

The `resume` action MUST take a required `runId` and relaunch a stale-or-failed campaign run through the same launch entry `agile_run` uses, for the br task ids derived from the run's leaf phases, recovering launch parameters from the run's persisted def. It MUST NOT introduce a second launch path or a new IPC channel.

#### Scenario: Stale campaign run relaunches with its derived task ids

- **WHEN** `resume` is called with the runId of a fixture stale campaign run whose leaf phases are `leaf-<taskId>` phases, against a stubbed launch entry that records calls
- **THEN** the launch entry is invoked exactly once with the task ids derived from the leaf phases
- **AND** the result carries the launch outcome including the new run id

#### Scenario: Failed campaign run relaunches the same way

- **WHEN** `resume` is called with the runId of a fixture campaign run whose on-disk status is `failed`
- **THEN** the launch entry is invoked exactly once with the derived task ids

#### Scenario: A live run is rejected without launching

- **WHEN** `resume` is called with the runId of a fixture campaign run whose recorded pid is alive
- **THEN** the call fails naming that the run is still live
- **AND** the launch entry is not invoked

#### Scenario: Unusable targets fail by name without launching

- **WHEN** `resume` is called without `runId`, or with a runId that names no run, a non-campaign flow, or a completed, paused or blocked run
- **THEN** the call fails with an error naming the run id or the reason
- **AND** the launch entry is not invoked

#### Scenario: Unrecoverable launch parameters fail by name

- **WHEN** `resume` targets a stale-or-failed campaign run whose persisted def does not carry the launch parameters needed to relaunch it
- **THEN** the call fails naming the missing parameter
- **AND** the launch entry is not invoked

### Requirement: Logs return the tail of the run's evidence

The `logs` action MUST take a required `runId`, an optional `taskId` scoping to one leaf, and an optional `lines` count defaulting to 200, returning the tail of the run's evidence: the leaf worktree's `.taskflow-mvp/post-merge-gate.log` when present, else the per-task result JSON under `.pi/taskflows/results`, naming the source file. Missing evidence MUST fail with a named error listing the searched paths; evidence files MUST NOT be modified.

#### Scenario: Campaign-level evidence without a task id

- **WHEN** `logs` is called for a run without `taskId` and campaign-level result JSON evidence exists under `.pi/taskflows/results`
- **THEN** its tail is returned, naming the source file

#### Scenario: Merge-gate log tail with default and explicit line counts

- **WHEN** `logs` is called for a run whose leaf worktree carries a 300-line `post-merge-gate.log`, once without `lines` and once with `lines` 50
- **THEN** the default call returns the last 200 lines of that log, naming the source file
- **AND** the second call returns the last 50 lines of the same file

#### Scenario: Result JSON fallback when no merge-gate log exists

- **WHEN** `logs` is called for a task whose worktree has no `post-merge-gate.log` but whose result JSON exists under `.pi/taskflows/results`
- **THEN** the tail of the result JSON is returned, naming the result file as the source

#### Scenario: Missing evidence fails by name

- **WHEN** `logs` is called for a run with no merge-gate log and no result JSON in any searched path
- **THEN** the call fails with an error naming the searched paths
- **AND** no file is created or modified

#### Scenario: Evidence is read-only

- **WHEN** `logs` returns any evidence tail
- **THEN** the evidence files are byte-identical after the call