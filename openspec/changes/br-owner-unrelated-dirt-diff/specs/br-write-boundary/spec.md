# Spec Delta

## Purpose

The single boundary every br mutation passes through: argument validation, the quiescence wait, the `.beads`-only normalization commit, and the repository-dirt guard that polices the state around each br write.

## ADDED Requirements

### Requirement: The dirt guard fails only on paths newly introduced by the br write

The boundary SHALL compare the post-write dirty-path set (after quiescence) against a snapshot of dirty paths captured immediately before the br process spawns, and SHALL raise `UNRELATED_DIRT` only for paths outside `.beads/` absent from that snapshot. Paths already dirty before the write SHALL be ignored in every retry round. No path-scope fence or allowlist may be introduced for this purpose.

#### Scenario: Pre-existing dirt does not block a clean br write

- **GIVEN** a working tree that already contains unrelated dirty paths outside `.beads/` (e.g. `openspec/changes/**` specs, `.audit-*` directories) from a parallel session, and the br write itself touches only `.beads/**`
- **WHEN** the boundary normalizes the write
- **THEN** no `UNRELATED_DIRT` is raised, the `.beads` changes are committed, and the calling phase (e.g. br-owner close) proceeds to completion

#### Scenario: A br write that creates a non-.beads file still fails

- **GIVEN** a working tree whose pre-write snapshot contains no such path
- **WHEN** the br write itself creates a new file outside `.beads/` during the write window
- **THEN** the boundary raises `UNRELATED_DIRT`, the failure names exactly the newly appeared paths, and nothing is committed

#### Scenario: Pre-existing dirt surviving retry rounds stays ignored

- **GIVEN** pre-existing unrelated dirt present in the pre-write snapshot, and a dolt-server late write that forces additional normalization rounds
- **WHEN** the boundary re-checks dirt in each retry round
- **THEN** the pre-existing paths never trigger `UNRELATED_DIRT`, and only genuinely new non-`.beads` paths can fail the guard

### Requirement: Pre-write snapshot paths never drive normalization commits

Paths present in the pre-write snapshot SHALL be excluded from the commit-decision set of the normalization retry loop: they trigger no commit and do not block termination. `.beads/` paths remain committable even when present in the snapshot — the commit trigger stays `.beads`-driven. The final instability check (code `UNSTABLE`) SHALL exclude snapshot-derived paths from its decision and from its named path list.

#### Scenario: Pre-existing non-.beads dirt triggers no commit and no failure

- **GIVEN** a pre-write snapshot containing a modified non-`.beads` path and a br write that touches only `.beads/**`
- **WHEN** the normalization retry loop evaluates the post-write dirt set
- **THEN** the snapshot-derived path is excluded from the commit decision, the `.beads` change is committed, the loop terminates normally, and no empty commit, `GIT_FAILED`, or `UNRELATED_DIRT` occurs

#### Scenario: Pre-existing .beads churn remains committable

- **GIVEN** `.beads/issues.jsonl` already dirty at snapshot time
- **WHEN** the boundary normalizes the write
- **THEN** the `.beads` content is committed — the snapshot does not exempt `.beads` paths from the commit trigger

#### Scenario: The instability check tolerates leftover snapshot dirt

- **GIVEN** the retry rounds exhausted and the final dirty set still containing snapshot-derived non-`.beads` paths
- **WHEN** the final check runs
- **THEN** no `UNSTABLE` is raised for those paths and they are not named in any failure, while still-dirty `.beads` paths continue to raise `UNSTABLE` as before

### Requirement: Normalization without a pre-write snapshot keeps the absolute guard

When the boundary normalizes a write without a pre-write baseline — direct callers such as the preflight pre-check or the post-sync normalization in br-export — any dirty path outside `.beads/` SHALL still raise `UNRELATED_DIRT`, exactly as before this change. The narrowing applies only to write windows whose snapshot is established.

#### Scenario: Direct normalization on a dirty tree still refuses

- **GIVEN** a working tree with dirty paths outside `.beads/` and no pre-write snapshot supplied
- **WHEN** the boundary normalizes
- **THEN** it raises `UNRELATED_DIRT` naming those paths and commits nothing