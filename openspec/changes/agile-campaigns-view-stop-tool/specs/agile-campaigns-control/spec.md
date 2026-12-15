# agile-campaigns-control — delta

## ADDED Requirements

### Requirement: Campaigns are listable from on-disk run state

The system MUST expose an `agile_campaigns` tool whose default action `list` scans `<cwd>/.pi/taskflows/runs/` for Taskflow run-state files — the per-flow layout `runs/<flow>/<runId>.json` and the legacy flat `runs/*.json` fallback the store still discovers — parses each readable file's run id, status, timestamps (`createdAt`/`updatedAt`; no `startedAt` exists in run state) and its first failed-or-running phase, and returns a compact table sorted newest-first by `updatedAt ?? createdAt`.

#### Scenario: Mixed fixtures listed newest-first

- **WHEN** `list` runs over a directory containing readable running, failed and completed run JSONs
- **THEN** the result contains one row per readable run, sorted newest-first by recency
- **AND** each row names the run id, status, timestamps and the failed-or-running phase when present

#### Scenario: One unreadable file never breaks the listing

- **WHEN** a run-state file in the scanned directories is missing content, malformed JSON or unreadable
- **THEN** that file is skipped with a named note in the result
- **AND** the remaining runs are still listed and no error is thrown

### Requirement: Listing parameters have fixed defaults and a fixed filter enum

The `list` action's optional `cwd` MUST default to the session cwd; its optional `status` filter MUST accept exactly `running|failed|completed|paused` (verbatim from the requirements source); its optional `limit` MUST default to 20.

#### Scenario: Status filter and limit cap

#### Scenario: Mixed fixtures listed newest-first

- **WHEN** `list` runs over a directory containing readable running, failed and completed run JSONs
- **THEN** the result contains one row per readable run, sorted newest-first by recency
- **AND** each row names the run id, status, timestamps and the failed-or-running phase when present

#### Scenario: One unreadable file never breaks the listing

- **WHEN** a run-state file in the scanned directories is missing content, malformed JSON or unreadable
- **THEN** that file is skipped with a named note in the result
- **AND** the remaining runs are still listed and no error is thrown

#### Scenario: Status filter and limit cap

- **WHEN** `list` is called with a `status` filter and/or a `limit`
- **THEN** only matching runs appear, capped at `limit` rows (default 20)
- **AND** an unfiltered listing still shows every status present on disk, including `blocked`, which the filter enum does not accept

### Requirement: Stop delegates to the existing host control channel

The tool's `stop` action MUST take a required `runId` and MUST stop the run through the same host control channel `agile_taskflow action=stop` uses — the shared Taskflow host resolved for the target cwd, whose `stop(runId)` is invoked — returning the resulting state. It MUST NOT introduce a new IPC path, and it MUST fail with an explicit error naming the missing `runId` without invoking any host method when `runId` is absent.

#### Scenario: Stop forwards runId to the host

- **WHEN** `stop` is called with a `runId` against a stub host that records calls
- **THEN** the host's `stop` is invoked exactly once with that `runId`
- **AND** the tool result carries the state the host returned

#### Scenario: Missing runId fails before any host call

- **WHEN** `stop` is called without `runId`
- **THEN** the call fails naming the missing `runId` and no host method is invoked