# Spec Delta

## Purpose

Defines the acceptance contract for a campaign milestone: which gate commands must be green on
the acceptance tree after a tooling change lands, what evidence makes a green trustworthy
(non-vacuous selection, recorded exit codes and summary lines), and how failures are recorded
instead of ignored.

## ADDED Requirements

### Requirement: Milestone acceptance requires three green gates with recorded evidence
A campaign milestone SHALL be accepted only if, on the acceptance tree, `npm run test:gate`,
`npm run test:integration`, and `node scripts/vendor-taskflow.mjs --check` each exit 0 with
zero failing tests, and the acceptance record contains for each command the exit code and its
key summary line (the `[run-gate]` audit line, pass/fail counts, `vendor-check OK`).

#### Scenario: All three gates green
- **WHEN** the three acceptance commands are run on the milestone tree and each exits 0 with
  zero failures
- **THEN** the milestone is accepted and the record contains all three exit codes and summary
  lines

#### Scenario: Any gate red blocks acceptance
- **WHEN** any of the three commands exits non-zero or reports a failing test
- **THEN** the milestone is not accepted, the failure is recorded with the command, exit code
  and failing-test names, and the command is not silently substituted with an equivalent one

### Requirement: Leaf-gate green must come from a non-empty selection
The acceptance evidence for `npm run test:gate` SHALL include the `[run-gate]` audit line; a
run that selects zero test files (the wrapper exits 0 without spawning) SHALL NOT be accepted
as evidence of a green gate. A run whose change set touches vendored infrastructure SHALL fail
open to the full gate file set, which is acceptable evidence.

#### Scenario: Full-mode run is valid evidence
- **WHEN** the audit line reports `mode=full` with `files` greater than 0 and the run exits 0
- **THEN** the leaf gate counts as green for acceptance

#### Scenario: Empty selection is rejected
- **WHEN** the audit line reports a selection of zero test files and the run exits 0 without
  spawning tests
- **THEN** the leaf gate does not count as green, and the milestone requires a gate run that
  executes at least one test file

### Requirement: Integration suite passes serially
`npm run test:integration` SHALL exit 0 on the acceptance tree. The suite runs the
`tests/pi-rpc-*` files serially (concurrency 1) because each spawns real `pi` processes; a
failure in any of them, including an environmental model-credential failure, SHALL be recorded
rather than skipped.

#### Scenario: Integration suite green
- **WHEN** `npm run test:integration` is run on the acceptance tree
- **THEN** it exits 0 with every `tests/pi-rpc-*` test passing

#### Scenario: Environmental failure is recorded, not skipped
- **WHEN** an integration test fails because a model credential or provider is unavailable in
  the environment
- **THEN** the failure is recorded as a blocker with the error text, and the milestone is not
  accepted until it is resolved or explicitly waived by the owner

### Requirement: Vendor freshness is proven without writes
`node scripts/vendor-taskflow.mjs --check` SHALL exit 0 and print `vendor-check OK`, proving
the committed `vendor/*.tgz` tarballs match a fresh pack of the current fork build and that
`package-lock.json` integrity matches the committed taskflow-core tarball. The check SHALL NOT
write to the repository.

#### Scenario: Vendor bundle fresh
- **WHEN** the vendor check is run with the fork present and its `dist` built
- **THEN** it exits 0 and prints `vendor-check OK: committed tarballs match a fresh build of
  the fork`

#### Scenario: Stale vendor blocks acceptance
- **WHEN** the check reports stale tarballs, a build-stamp drift with non-bookkeeping changes,
  or a lock-integrity mismatch
- **THEN** it exits non-zero, the milestone is not accepted, and the fork is rebuilt and
  re-vendored before the gate is re-run