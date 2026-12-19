# worktree-root-prune Specification

## Purpose

Keep campaign leaf worktrees on persistent, discoverable storage (the system SSD on win32) instead
of a volatile temp directory, and reclaim idle leaf directories automatically with an age rule that
cannot eat a running leaf, so neither an OS temp sweep nor manual cleanup can destroy work in
progress or retain-on-failure evidence.

## Requirements

### Requirement: Campaign worktree root lives on persistent storage

The campaign worktree root SHALL default to a persistent disk root inside a `worktrees` container on
the system drive (`C:\worktrees\pi-agile-worktrees-<repoHash12>` on win32, owner decision
2026-12-19 — the drive root itself stays clean) instead of `os.tmpdir()`, overridable by the
`worktreeRoot` input (the exact root) and by `TF_MVP_WORKTREE_ROOT` (the parent under which the
per-repo convention root is created); an unusable default parent SHALL fall back rather than fail.

#### Scenario: Windows default root

- **WHEN** a campaign is built on win32 with no overrides
- **THEN** leaf worktrees are derived under `C:\worktrees\pi-agile-worktrees-<repoHash12>`

#### Scenario: Unusable container falls back to the drive root

- **WHEN** the `worktrees` container on the system drive cannot be created or written
- **THEN** the drive root is used as the parent (the pre-2026-12-19 behavior) and the launch proceeds

#### Scenario: Unusable root falls back

- **WHEN** neither the container nor the drive root can be created or written
- **THEN** the root falls back to the tmpdir convention and the launch proceeds
#### Scenario: Explicit override wins

- **WHEN** `worktreeRoot` is set, that exact root is used; when `TF_MVP_WORKTREE_ROOT` is set, the
  per-repo convention root is created under it
- **THEN** the platform default is not consulted in either case

### Requirement: Leaf worktrees older than the max age are pruned

`scripts/prune-worktrees.mjs` SHALL delete leaf worktree directories whose newest inner file
mtime is older than the max age (default 24 hours, `--max-age-hours`), across the persistent
roots — the win32 `worktrees` container, the drive root (for convention roots created before the
2026-12-19 decision) and the legacy tmpdir — discovering them by the exact `pi-agile-worktrees-`
name prefix, and SHALL support `--dry-run` and `--roots`.

#### Scenario: Aged leaf is deleted

- **WHEN** a leaf directory's newest inner mtime is older than the max age
- **THEN** the script deletes it and reports it

#### Scenario: Fresh leaf survives

- **WHEN** a leaf directory was written within the max age
- **THEN** the script leaves it untouched

#### Scenario: Dry run changes nothing

- **WHEN** run with `--dry-run`
- **THEN** it reports the deletions it would make and deletes nothing

### Requirement: Prune removes the git worktree metadata

When a leaf is deleted the script SHALL prune its registration from the owning repository
(`git worktree prune` derived from the leaf `.git` pointer), so no stale worktree metadata
remains in the source checkout.

#### Scenario: Metadata pruned with the directory

- **WHEN** a leaf directory is deleted
- **THEN** the owning repository's worktree metadata for that leaf is pruned

### Requirement: Prune runs at launch and never blocks it

Campaign launch SHALL run the prune best-effort before leaves start; a prune failure or a
missing script SHALL NOT fail or delay the campaign launch.

#### Scenario: Prune failure is ignored

- **WHEN** the prune script exits nonzero or is absent
- **THEN** the campaign launch proceeds unchanged
