# Spec Delta

## Purpose

The contract of the pre-pack decision that decides whether the Taskflow fork's current state may be vendored: which
fork changes count as build inputs, which are bookkeeping, what an unverifiable build stamp does, and how the verdict
is reported to the callers that key off the exit status.

## ADDED Requirements

### Requirement: The staleness gate judges the commit range by content, not by commit identity

When `taskflow-core`'s build stamp names a commit other than the fork's `HEAD`, the gate SHALL decide staleness from the
fork paths whose content differs between the stamped commit and `HEAD`. It SHALL refuse only when at least one differing
path can change the content of a packed dist file; a difference in commit identity alone SHALL NOT cause a refusal.

#### Scenario: A bookkeeping-only range passes the gate

- **GIVEN** a fork whose stamp trails `HEAD` and whose range changes only paths under `.beads/` (measured fork commit `5fea6ac`: 8 files, all `.beads/**`)
- **WHEN** the gate evaluates the range before packing
- **THEN** it raises no staleness refusal and the run continues to the packing and content-comparison stages

#### Scenario: A code-changing range still refuses

- **GIVEN** a fork whose range changes a source path under `packages/` (measured fork commit `ec57961`: `packages/pi-taskflow/src/detached-view.ts` and its test)
- **WHEN** the gate evaluates the range before packing
- **THEN** it exits non-zero, names the drift, and stops before anything is packed

#### Scenario: An edit reverted inside the range nets to no difference

- **GIVEN** a range that modifies a build input in one commit and restores its original content in a later commit
- **WHEN** the gate compares content between the stamped commit and `HEAD`
- **THEN** that path counts as unchanged and the gate does not refuse

#### Scenario: Fork build configuration outside bookkeeping is a build input

- **GIVEN** a range that changes fork workspace, compiler or build-script configuration outside `.beads/`
- **WHEN** the gate evaluates the range
- **THEN** it refuses, because the packed-content comparison cannot catch that case: both sides of it are packed from the same current `dist`

### Requirement: Bookkeeping is defined by exclusion from every packed tarball

A changed path SHALL count as bookkeeping only when it provably cannot appear in a tarball packed from `taskflow-core`,
`taskflow-mcp-core` or `pi-taskflow`. The initial bookkeeping set is `.beads/**`. Every other changed path SHALL be
treated as a build input; widening the set requires evidence that the path lies outside each package's packed file list.

#### Scenario: Packed package content is a build input

- **GIVEN** a range that changes a path under `packages/pi-taskflow/`, a package that packs `skills/` and whose build copies a README into the package
- **WHEN** the gate classifies the changed paths
- **THEN** the path is a build input and a code-drift refusal stands

#### Scenario: The fork root README is a build input

- **GIVEN** a range that changes the fork's root `README.md`, outside `packages/` and outside `.beads/`
- **WHEN** the gate classifies the changed paths
- **THEN** it is a build input, because the fork's build copies that README into every publishable package before packing

#### Scenario: An unclassified path defaults to drift

- **GIVEN** a range containing a changed path that matches no bookkeeping pattern
- **WHEN** the gate classifies the changed paths
- **THEN** it treats the path as a build input and refuses rather than passing silently

### Requirement: An unresolvable build stamp keeps refusing

When the stamp file is missing, carries no `gitCommit`, or names a commit the fork repository cannot resolve, the gate
SHALL exit non-zero with its rebuild instruction. It SHALL NOT treat an unrankable range as "no code change".

#### Scenario: A placeholder stamp on a synthetic fork

- **GIVEN** a fork whose stamp is `0000000000000000000000000000000000000000` while `HEAD` is a different commit
- **WHEN** the gate runs
- **THEN** it exits non-zero and its output still matches the existing pin's diagnostic shape (`dist was built from 0000000` or `not in the build`)

### Requirement: The gate adds no refusal when the fork HEAD cannot be read

When git cannot report the fork's `HEAD`, the gate SHALL keep today's behaviour and skip the stamp comparison instead of
inventing a new failure mode.

#### Scenario: A fork without a readable HEAD

- **GIVEN** a fork directory whose `HEAD` git cannot resolve
- **WHEN** the gate runs
- **THEN** no stamp-based refusal is raised, and the run reports only packing or vendor problems

### Requirement: The packed-content comparison stays the authority on tarball staleness

The per-file content comparison between a fresh pack and the committed tarballs, together with the `package-lock.json`
integrity check, SHALL remain unchanged and SHALL keep deciding whether `vendor/` matches a fresh build. The relaxation
changes only the pre-pack stamp decision.

#### Scenario: A corrupted tarball still fails the check

- **GIVEN** a vendor directory whose `pi-taskflow-1.0.0.tgz` is not a tarball
- **WHEN** the check runs against it
- **THEN** it exits non-zero with a message matching `stale`, `is not committed` or `cannot be read`

#### Scenario: Bookkeeping drift with a current vendor directory passes the check

- **GIVEN** a stamp that trails `HEAD` by bookkeeping-only commits and a `vendor/` that matches a fresh build
- **WHEN** the check runs
- **THEN** it prints `vendor-check OK` and exits 0

### Requirement: Callers keep keying off the exit status

A refusal SHALL exit non-zero and a pass SHALL exit 0, so the release gate — which runs the check and keys off the exit
status — needs no change to consume the relaxed verdict.

#### Scenario: The release gate consumes the relaxed verdict

- **GIVEN** a fork that moved only by bookkeeping commits and a `vendor/` that is current
- **WHEN** release layer 7 runs the vendor check
- **THEN** it records that `vendor/` matches a fresh build of the fork and the layer stays green