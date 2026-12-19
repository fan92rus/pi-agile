# workspace-pool Specification

## ADDED Requirements

### Requirement: Pool slots are shared across launches

A repository SHALL own exactly one pool root, and every campaign leaf SHALL acquire a slot from it
regardless of which campaign launched it. Slots are not campaign-private, and a slot released by
one campaign SHALL be reusable by the next.

#### Scenario: Two campaigns draw from one pool

- **WHEN** two campaigns run against the same repository
- **THEN** both acquire slots from the same pool root and never hold the same slot at once

#### Scenario: A released slot serves the next campaign

- **WHEN** a campaign releases a slot and a later campaign needs a workspace
- **THEN** the later campaign acquires that slot instead of creating a new worktree

### Requirement: A slot is identified by its lease, not by its branch

The reuse path SHALL accept a pool slot whose current branch differs from the leaf branch when the
slot is leased to this leaf. The repository-identity check SHALL still refuse a slot whose git
common directory is not the leaf repository.

#### Scenario: A slot carrying a previous leaf's branch is reused

- **WHEN** a leased slot sits on a branch left by an earlier leaf
- **THEN** acquisition re-points the slot at the new leaf branch instead of refusing

#### Scenario: A slot from another repository is refused

- **WHEN** the slot's git common directory differs from the leaf repository
- **THEN** acquisition refuses the slot and does not modify it

#### Scenario: An unleased slot keeps today's refusal

- **WHEN** a path outside the pool holds a branch that differs from the requested leaf branch
- **THEN** the existing refusal stands unchanged

### Requirement: Exhaustion grows the pool

When no unleased slot exists, the launcher SHALL create a new slot and lease it. A leaf SHALL NOT
be given a worktree path outside the pool.

#### Scenario: No free slot creates one

- **WHEN** every existing slot is leased
- **THEN** the launcher creates a new slot, leases it, and the leaf uses it

#### Scenario: Concurrent campaigns get distinct slots

- **WHEN** two launches request slots at the same moment
- **THEN** each receives a different slot, because leasing is atomic

### Requirement: The slot path and its lease are fixed before the def is built

The launcher SHALL lease the slot and record the assignment before the leaf def is built, because
every leaf phase takes the worktree path as an argument. Lease acquisition SHALL NOT live inside
the def builder, whose contract forbids materializing runtime artifacts, and re-running the launch
SHALL be idempotent for the same leaf rather than colliding with its own earlier lease.

#### Scenario: The path is baked before launch

- **WHEN** a campaign def is built
- **THEN** each leaf phase already carries its slot path

#### Scenario: A resumed launch does not orphan its lease

- **WHEN** a campaign is rebuilt or resumed for the same leaf
- **THEN** the existing lease is reused instead of a second one being minted

### Requirement: Ownership is re-verified before a slot is touched

A lease SHALL NOT be reassigned while its owner process is alive: an aged lease whose owner is
alive is quarantined, never handed to another leaf. Acquisition SHALL re-verify that the slot is
leased to the requesting leaf under the prepare lock, and fail the leaf cleanly on ownership loss.

#### Scenario: A live lease is never hijacked

- **WHEN** a lease is older than the staleness threshold but its owner process is alive
- **THEN** the slot is quarantined and no other leaf acquires it

#### Scenario: A dead owner's lease is reclaimed

- **WHEN** a lease names a process that no longer exists
- **THEN** the slot becomes available again

#### Scenario: Ownership loss fails the leaf

- **WHEN** a leaf reaches acquisition and the slot is no longer leased to it
- **THEN** the leaf fails with an ownership error and does not modify the slot

### Requirement: A released slot keeps only the declared dependency cache

Release SHALL reset tracked modifications, delete the leaf branch after switching the slot off it,
and remove git-ignored state except the dependency cache the repository declares. The slot
directory itself SHALL survive release.

#### Scenario: The dependency cache survives

- **WHEN** a repository declares a dependency cache path and a leaf releases its slot
- **THEN** that path remains and the next acquisition skips the cold dependency resolution

#### Scenario: Build output does not survive

- **WHEN** a slot holds ignored build output that the repository did not declare
- **THEN** release removes it, so the next leaf does not run on the previous leaf's build state

#### Scenario: An undeclared repository keeps nothing

- **WHEN** a repository declares no dependency cache
- **THEN** release resets the slot completely and the next acquisition pays the cold cost

### Requirement: Pool reuse does not salvage unmerged work

A pool slot SHALL NOT be salvaged. Unmerged changes in a slot are a leftover of a leaf that should
have been merged, so acquisition SHALL treat them as an anomaly and quarantine the slot instead of
writing a salvage patch into the pool root.

#### Scenario: Unmerged work quarantines the slot

- **WHEN** a slot holds unmerged changes at acquisition
- **THEN** the slot is quarantined and no salvage patch is written beside the pool

#### Scenario: Generated toolchain edits are not an anomaly

- **WHEN** the only modifications are generated files the dependency setup rewrites
- **THEN** release resets them and the slot is reusable

### Requirement: A slot left dirty or retained is quarantined

A slot whose state cannot be attributed, or whose worktree was retained for diagnostics, SHALL be
marked quarantine and SHALL NOT be leased again until reclaimed. Quarantine SHALL key on the
retention reason, not on the retention flag, so a successful retention is not quarantined.

#### Scenario: A diagnostic retention is quarantined

- **WHEN** a leaf retains its worktree for failure diagnostics
- **THEN** the slot is quarantined and kept for inspection

#### Scenario: A success retention is not quarantined

- **WHEN** a leaf retains its worktree because integration is still pending
- **THEN** the slot returns to the pool

#### Scenario: A quarantined slot is never leased

- **WHEN** acquisition scans the pool
- **THEN** quarantined slots are skipped

### Requirement: Idle slots past the threshold are deleted with their registration

Slots idle longer than the threshold, with no lease and no quarantine, SHALL be deregistered from
the owning repository and their directory and branch removed.

#### Scenario: An aged idle slot is deleted

- **WHEN** a slot has not been touched for longer than the threshold
- **THEN** the pool GC removes its directory, branch and git worktree registration

#### Scenario: A deleted slot does not poison the next acquisition

- **WHEN** a slot was deleted by the GC
- **THEN** the next acquisition starts from an unregistered path and creates a fresh workspace

#### Scenario: A leased slot survives

- **WHEN** a slot holds a lease
- **THEN** the GC leaves it alone regardless of age

### Requirement: The pool never changes a leaf's worktree path

Any anomaly SHALL destroy and recreate the slot at the same path, or fail the leaf. The pool SHALL
NOT substitute a different worktree path after the def is built.

#### Scenario: A corrupt slot is rebuilt in place

- **WHEN** a leased slot cannot be acquired
- **THEN** it is destroyed and recreated at the same path, or the leaf fails

#### Scenario: No silent path substitution

- **WHEN** a slot is unusable
- **THEN** the leaf does not silently run in a different directory