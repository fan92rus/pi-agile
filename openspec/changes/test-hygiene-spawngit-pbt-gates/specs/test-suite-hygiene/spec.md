# Spec Delta

## Purpose

Contract that this repo's own test gate proves what it claims: hardened boundaries are pinned by
tests that fail on regression, property assertions are falsifiable by the values their generators
draw, unit-gate files stay short enough not to flake under load, and no test is ever silently
dropped from a gate.

## ADDED Requirements

### Requirement: spawnGit hardening is pinned by a regression test

The suite SHALL contain a test that invokes the real `spawnGit` under a PATH that contains no
`git` executable. The test SHALL pass while `spawnGit` resolves an absolute git binary, and SHALL
fail if `spawnGit` regresses to spawning bare `git` through PATH lookup. The pin SHALL run inside
the `npm run test:unit` gate.

#### Scenario: hardened spawnGit survives a stripped PATH

- **GIVEN** the platform is win32 and an absolute git candidate exists
- **WHEN** the test replaces PATH with a directory containing no git and calls `spawnGit` for a git subcommand
- **THEN** the call succeeds with exit status 0 and no spawn error, because the binary was resolved by absolute path

#### Scenario: the pin goes red when d029de4 is reverted

- **WHEN** `spawnGit` is reverted to the bare `spawnSync('git', ...)` one-liner (revert of d029de4) and the pin runs under the same stripped PATH
- **THEN** the pin test fails with a non-zero exit, proving the regression is detected

#### Scenario: the stripped PATH is proven empty of git

- **WHEN** the pin sets up the stripped PATH
- **THEN** it first verifies that a direct bare spawn of `git` under that PATH fails with ENOENT, so a passing pin cannot be explained by PATH still containing git

### Requirement: the suite-env property draws real environment variable names

The suite-env property in the pipeline property tests SHALL generate keys that include real
leaf-prefixed names (TF_MVP_*, TASKFLOW_*, PI_TASKFLOW_* with random suffixes), lock-handshake
keys, runner-marker keys, and benign non-matching names. The property SHALL assert the full
behavior — lock keys survive, leaf and runner keys are stripped, everything else passes through
unchanged, input is not mutated — against the drawn keys, so no branch is dead.

#### Scenario: strip branches execute on drawn names

- **WHEN** the property generates keys from real prefixes with random suffixes
- **THEN** the assertions that leaf-prefixed and runner keys are removed, lock keys survive, and foreign keys pass through each execute against realistic names in the same run

#### Scenario: a mutant disabling stripping fails the property

- **WHEN** the leaf-prefix strip branch in the suite-env module is disabled (mutant) and the property runs
- **THEN** the property fails on the drawn leaf-prefixed keys, and the mutation run reports that mutant killed

### Requirement: property assertions are falsifiable by their generators

Every assertion in the pipeline property tests SHALL be falsifiable by values its own generator can
draw. An assertion whose falsifying branch is unreachable by the generator SHALL either gain a
generator that reaches the branch or be removed with a recorded justification that it killed no
mutant. This applies to the scoped-paths property's forbidden-bucket correlation
(`describeChangeSetProblem` vs `buckets.forbidden`).

#### Scenario: the forbidden bucket becomes reachable

- **WHEN** the scoped-paths property runs with its (possibly extended) generator
- **THEN** some generated change sets produce a non-empty forbidden bucket, so the correlation between the problem message and the forbidden bucket is exercised rather than vacuously true

#### Scenario: removal is recorded, not silent

- **WHEN** the vacuous correlation assertion is removed instead of strengthened
- **THEN** the change records that the assertion killed no mutant, the mutation score is unchanged by the removal, and no other assertion in the property is weakened

### Requirement: unit-gate files stay under a bounded runtime with no coverage loss

No single test file left in the `npm run test:unit` gate as a result of splitting
`tests/agile-focus-worktree-apply.test.mjs` or `tests/preflight-worktree.test.mjs` SHALL exceed
30 seconds when run standalone. Tests moved out of the unit gate SHALL still execute under
`npm run test:serial`, and the total test count of the suite SHALL not decrease relative to the
count recorded before the split.

#### Scenario: every resulting unit-gate file is fast

- **WHEN** each file resulting from the split is run standalone with `node --test <file>`
- **THEN** each finishes in under 30 seconds

#### Scenario: coverage is preserved through the move

- **WHEN** the full suite runs after the split or move
- **THEN** every test that existed before still executes (total count not below baseline) and the suite is green

### Requirement: the unit gate stays green with the new pin included

`npm run test:unit` SHALL exit 0 after the change, and the spawnGit pin SHALL appear among the
tests the gate runs (no manual invocation needed).

#### Scenario: the gate runs the pin

- **WHEN** `npm run test:unit` completes
- **THEN** the exit code is 0 and the run includes the spawnGit pin test

### Requirement: the mutation gate does not regress

After the change, `npm run mutation` SHALL exit 0 with a score at or above the break threshold of
80 and at or above the pre-change baseline measured on the unchanged tree.

#### Scenario: baseline recorded and final score compared

- **WHEN** the mutation baseline is measured before any change and the final mutation run completes after it
- **THEN** both scores are recorded in the change report and the final score is not below the baseline