# taskflow-pilot-incident-records Specification

## Purpose

The taskflow-pilot documentation directory keeps verified incident records that capture what happened, how it was recovered, and what was learned, so future operators can diagnose and avoid the same failure classes.

## Requirements

### Requirement: Pinned incident-record path

The taskflow-pilot documentation directory SHALL contain the verified incident record for the 2026-12-10 stale user-scope def incident at the exact path `docs/plans/taskflow-pilot/stale-def-incident-20261210.md`, attributed to br issue `pi-agile-2nqh`.

#### Scenario: Record file present

- **WHEN** the repository tree under `docs/plans/taskflow-pilot/` is listed
- **THEN** `stale-def-incident-20261210.md` exists as a Markdown document citing issue `pi-agile-2nqh`

### Requirement: Record documents the stale-def incident

The record SHALL cite as verified facts that the saved def `~/.pi/agent/taskflows/agile-focus-worktree.json` carried baked values from a prior dogfood run (branch `tf-focus/pi-agile-6rkv`, phase cwd `D:/Documents/Repositories/.tf-worktrees/dogfood-k2eg.10`) and that a launch for a different issue failed at `worktree-prepare`.

#### Scenario: Incident tokens present

- **WHEN** the record is searched for the pinned tokens `tf-focus/pi-agile-6rkv`, `dogfood-k2eg.10`, `belongs to different repository or branch expected`, and `worktree-prepare`
- **THEN** every token is found

### Requirement: Record documents the blocked save/verify gate

The record SHALL cite as verified facts that the sanctioned save/verify gate blocked the rebuilt def solely on an advisory (strict-interpolation: phase `focus` uses saved flow `agile-focus`, not statically resolvable) while runtime admission ran the same structure, making the documented verify+save recipe impossible, with the gate fix tracked by fork issue `taskflow-r0p`.

#### Scenario: Gate tokens present

- **WHEN** the record is searched for the pinned tokens `strict-interpolation` and `taskflow-r0p`
- **THEN** both tokens are found, with the advisory described as the sole blocker

### Requirement: Record documents the recovery procedure

The record SHALL cite as verified facts that recovery used a builder rebuild (`buildAgileFocusWorktreeDef` from input JSON via `docs/plans/taskflow-pilot/agile-focus-worktree.ts`) followed by a DIRECT store write via temp file plus atomic rename.

#### Scenario: Recovery tokens present

- **WHEN** the record is searched for the pinned tokens `buildAgileFocusWorktreeDef` and `agile-focus-worktree.ts`
- **THEN** both tokens are found, with the direct store write (temp + atomic rename) described

### Requirement: Record documents the backup-poisoning lesson

The record SHALL cite as verified facts that the backup `.bak-hspo.json` kept next to the def in the store dir was resolved by the loader as a second def and poisoned run `mxh8jtwu-211808` (wrong baked branch, nested resource-authority root-binding fail), that backups now live outside the store dir at `D:/tmp/taskflow-store-baks/`, and that loader robustness is tracked by fork issue `taskflow-m54`.

#### Scenario: Backup-poisoning tokens present

- **WHEN** the record is searched for the pinned tokens `.bak-hspo.json`, `mxh8jtwu-211808`, `D:/tmp/taskflow-store-baks/`, and `taskflow-m54`
- **THEN** every token is found

### Requirement: Record documents the manual cleanups

The record SHALL cite as verified facts: the stale `.git/info/exclude` marker `runId=unknown-run` from a manual prepare removed by hand; and the dead project-scope store — 494 test-debris def files in `pi-agile/.pi/taskflows/*.json`, 21 MB — archived to `D:/tmp/pi-agile-taskflows-archive-20261210/` under owner approval with 7-day retention, leaving only 2 live user flows.

#### Scenario: Cleanup tokens present

- **WHEN** the record is searched for the pinned tokens `runId=unknown-run`, `.git/info/exclude`, `494`, `21 MB` (or `21MB`), `D:/tmp/pi-agile-taskflows-archive-20261210/`, and `7-day`
- **THEN** every token is found

### Requirement: Record documents the second incident

The record SHALL cite as verified facts: a stale `.git/index.lock` from a killed merge child made `git stash push` fail silently (exit 1, EMPTY stderr) and focus-merge aborted with `WIP cannot be stashed:` (run `mxh8xk6a-0308f1`); lock removal plus a stash live-check fixed it.

#### Scenario: Second-incident tokens present

- **WHEN** the record is searched for the pinned tokens `index.lock`, `exit 1`, `WIP cannot be stashed`, and `mxh8xk6a-0308f1`
- **THEN** every token is found

### Requirement: Record documents the verification runs

The record SHALL cite as verified facts that the full recovery chain was verified by three healthy runs — `mxh66cix-31576e` (stage-visibility-demo), `mxh7l7m0-746dc6` (hspo), `mxh9qi0k-1a09aa` (phnm) — each merged to main as commits `18e3169`, `ac4aedc`, `28fbaed`.

#### Scenario: Verification tokens present

- **WHEN** the record is searched for the pinned tokens `mxh66cix-31576e`, `stage-visibility-demo`, `mxh7l7m0-746dc6`, `mxh9qi0k-1a09aa`, `18e3169`, `ac4aedc`, and `28fbaed`
- **THEN** every token is found

### Requirement: Record states the five numbered lessons

The record SHALL contain a Lessons section stating the five numbered lessons L1–L5 covering taskflow-store hygiene, per-issue def rebuilding, the blocked verify+save recipe, silent-git-failure diagnosis, and project-scope debris sweeps.

#### Scenario: Lesson rules stated

- **WHEN** the Lessons section is read
- **THEN** it states, for each of L1–L5:
  - L1: never keep `*.json` backups inside `~/.pi/agent/taskflows/` (the loader resolves every `*.json`)
  - L2: the per-issue def must be rebuilt from the builder before EVERY launch (the store def is a snapshot for one issue)
  - L3: the verify+save recipe stays blocked-on-`taskflow-r0p`; interim is a direct store write
  - L4: stale lock/`index.lock` from killed children must be checked before diagnosing silent git failures
  - L5: the project-scope taskflows dir needs periodic debris sweeps

### Requirement: Change touches no other file

This change SHALL modify only `docs/plans/taskflow-pilot/stale-def-incident-20261210.md` plus the OpenSpec artifacts of change `stale-def-incident-record`; it SHALL NOT touch product code, tests, flow definitions, taskflow store files, or git metadata.

#### Scenario: Scope preserved after implementation

- **WHEN** `git status --porcelain` is run in the repository after the record is written
- **THEN** the only new/modified paths are `docs/plans/taskflow-pilot/stale-def-incident-20261210.md` and files under `openspec/changes/stale-def-incident-record/`